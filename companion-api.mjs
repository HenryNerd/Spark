import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { StateError } from './database.mjs';
import { audienceDisplayMode, audienceSourceBlocker, selectAudienceSource } from './src/audience-state.mjs';
import { activeScheduleBreak } from './src/schedule-state.mjs';
import { matchDuration, matchSecondsRemaining, secondsRemaining } from './src/timing-state.mjs';
import { abortMatch, audienceField, currentMatch, hideMatch, isActiveField, loadMatch, matchBreakBlocker, matchReadyBlockers, matchStartWarnings, nextUpMatch, readyMatch, startMatch, unreadyMatch } from './src/event-state.mjs';

export const companionPath = '/api/companion/v1';
export const companionSettingsPath = '/api/companion/settings';
const digest = value => createHash('sha256').update(value).digest();
const modes = ['live', 'prematch', 'schedule', 'sponsors', 'awards', 'blank', 'break'];
const fieldActions = new Map([
  ['up-next', currentMatch], ['on-deck', nextUpMatch], ['hide', hideMatch],
  ['ready', readyMatch], ['unready', unreadyMatch], ['start', startMatch], ['stop', abortMatch]
]);

async function readBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 4096) throw new StateError('Request body is too large.', 413);
    chunks.push(chunk);
  }
  if (!bytes) return {};
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new StateError('Use application/json.', 415);
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new StateError('Send a JSON object.');
  return body;
}

function connectionUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) throw new StateError('Enter a valid HTTP or HTTPS Spark URL.');
  const input = value.trim();
  if (!input) return null;
  const url = URL.parse(input);
  if (!url || !/^https?:\/\//i.test(input) || /[?#\s]/.test(input) || url.username || url.password) {
    throw new StateError('Enter an HTTP or HTTPS Spark URL without credentials, a query, or a fragment.');
  }
  return url.href.replace(/\/+$/, '');
}

export function createCompanionSettings({ db, environmentToken, auth }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS companion_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      url_override TEXT,
      manages_token INTEGER NOT NULL DEFAULT 0 CHECK (manages_token IN (0, 1)),
      token TEXT
    ) STRICT;
  `);
  const read = db.prepare('SELECT url_override, manages_token, token FROM companion_settings WHERE id = 1');
  const saveUrl = db.prepare(`
    INSERT INTO companion_settings (id, url_override) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET url_override = excluded.url_override
  `);
  const saveToken = db.prepare(`
    INSERT INTO companion_settings (id, manages_token, token) VALUES (1, 1, ?)
    ON CONFLICT(id) DO UPDATE SET manages_token = 1, token = excluded.token
  `);
  const startupToken = /^\S{32,}$/.test(environmentToken ?? '') ? environmentToken : null;
  const activeToken = row => row?.manages_token ? row.token : startupToken;
  const readToken = () => activeToken(read.get());
  const metadata = () => {
    const row = read.get();
    const enabled = Boolean(activeToken(row));
    return { enabled, urlOverride: row?.url_override ?? null, usesEnvironmentToken: enabled && !row?.manages_token };
  };

  return {
    readToken,
    async handle(req, res, path) {
      const reply = (status, body, headers = {}) => {
        res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
        res.end(JSON.stringify(body));
      };
      if (auth.user(req)?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
      const tokenRequest = path === `${companionSettingsPath}/token`;
      if (req.method === 'GET') {
        if (!tokenRequest) return reply(200, metadata());
        const token = readToken();
        return token ? reply(200, { token }) : reply(409, { error: 'Companion access is disabled.' });
      }
      if (tokenRequest || req.method !== 'PATCH') {
        return reply(405, { error: 'Method not allowed.' }, { allow: tokenRequest ? 'GET' : 'GET, PATCH' });
      }
      try {
        const body = await readBody(req);
        if (auth.user(req)?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
        if (Object.keys(body).length !== 1) throw new StateError('Send one Companion settings change at a time.');
        if (Object.hasOwn(body, 'urlOverride')) saveUrl.run(connectionUrl(body.urlOverride));
        else if (body.action === 'disable') saveToken.run(null);
        else if (body.action === 'enable') {
          if (!readToken()) saveToken.run(randomBytes(32).toString('hex'));
        } else if (body.action === 'rotate') {
          if (!readToken()) throw new StateError('Enable Companion access before rotating its token.', 409);
          saveToken.run(randomBytes(32).toString('hex'));
        } else throw new StateError('Unknown Companion settings change.');
        return reply(200, metadata());
      } catch (error) {
        if (error instanceof StateError) return reply(error.status, { error: error.message });
        if (error instanceof SyntaxError) return reply(400, { error: 'Invalid JSON.' });
        return reply(500, { error: 'Could not save Companion settings.' });
      }
    }
  };
}

const matchStatus = match => match ? { id: match.id, name: match.name, status: match.status,
  type: match.type, time: match.time, fieldId: match.fieldId ?? null, announcerReady: !!match.announcerReady } : null;

function status(snapshot, now, connected) {
  const { state, revision } = snapshot;
  const activeField = state.fields.find(isActiveField);
  const activeBreak = activeScheduleBreak(state, now);
  const displayField = audienceField(state);
  return { revision, serverTime: now, eventName: state.event.name,
    audience: { mode: audienceDisplayMode(state, activeField, activeBreak), selectedMode: state.audience.mode,
      fieldId: displayField?.id ?? null, activeBreakId: activeBreak?.id ?? null },
    fields: state.fields.map(field => {
      const match = state.matches.find(item => item.id === field.currentMatch);
      const remainingSeconds = field.status === 'countdown' ? secondsRemaining(field.countdownUntil, now)
        : field.status === 'running' ? matchSecondsRemaining(field.startAt, matchDuration(field, state.event), now)
          : field.status === 'ready' ? state.event.matchLength : null;
      return { id: field.id, name: field.name, mode: field.mode ?? 'matches', status: field.status,
        displayConnected: connected.includes(field.id), remainingSeconds, match: matchStatus(match) };
    }) };
}

export function createCompanionApi({ readToken, database, broadcast, fieldDisplays }) {
  return async (req, res, pathname) => {
    const reply = (code, body, headers = {}) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
      res.end(JSON.stringify(body));
    };
    const token = readToken();
    if (!token) return reply(404, { error: 'Companion API is disabled.' });
    const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization || '')?.[1];
    const rejectToken = () => reply(401, { error: 'A valid Companion API token is required.' }, { 'www-authenticate': 'Bearer' });
    if (!bearer || !timingSafeEqual(digest(token), digest(bearer))) return rejectToken();

    const path = pathname.slice(companionPath.length);
    const fieldRoute = /^\/fields\/([^/]+)(?:\/([^/]+))?$/.exec(path);
    const action = fieldRoute?.[2];
    const method = path === '/audience' || action ? 'POST' : 'GET';
    if ((!fieldRoute && !['/status', '/matches', '/audience'].includes(path)) || (action && action !== 'load' && !fieldActions.has(action))) {
      return reply(404, { error: 'Unknown Companion endpoint.' });
    }
    if (req.method !== method) return reply(405, { error: `Use ${method} for this endpoint.` }, { allow: method });

    try {
      const fieldId = fieldRoute ? decodeURIComponent(fieldRoute[1]) : null;
      const body = method === 'POST' ? await readBody(req) : {};
      if (method === 'POST' && readToken() !== token) return rejectToken();
      const snapshot = database.read();
      const { revision, state } = snapshot;
      if (!state) throw new StateError('No event is loaded.', 409);
      const field = fieldRoute && state.fields.find(item => item.id === fieldId);
      if (fieldRoute && !field) throw new StateError('Unknown field.', 404);
      const now = Date.now();
      const connected = [...fieldDisplays.keys()];
      if (path === '/matches') return reply(200, { revision, matches: state.matches.map(matchStatus) });
      if (method === 'GET') {
        const current = status(snapshot, now, connected);
        return reply(200, field ? { revision, serverTime: now, ...current.fields.find(item => item.id === fieldId) } : current);
      }

      let next;
      if (path === '/audience') {
        if (!modes.includes(body.mode)) throw new StateError(`Mode must be one of: ${modes.join(', ')}.`);
        const activeField = state.fields.find(isActiveField);
        const activeBreak = activeScheduleBreak(state, now);
        const displayMatch = state.matches.find(item => item.id === audienceField(state)?.currentMatch);
        const blocker = audienceSourceBlocker(state, body.mode, displayMatch, activeField, activeBreak);
        if (blocker) throw new StateError(blocker, 409);
        next = selectAudienceSource(state, body.mode, now);
      } else if (action === 'load') {
        if (typeof body.matchId !== 'string' || !body.matchId) throw new StateError('Provide a matchId.');
        const match = state.matches.find(item => item.id === body.matchId);
        if (!match) throw new StateError('Unknown match.', 404);
        if (['done', 'cancelled'].includes(match.status)) throw new StateError('That match is already completed or cancelled.', 409);
        next = loadMatch(state, match.id, fieldId);
      } else {
        if (body.matchId !== undefined && typeof body.matchId !== 'string') throw new StateError('matchId must be a string.');
        if (body.matchId !== undefined && body.matchId !== field.currentMatch) throw new StateError('That match is no longer loaded on this field.', 409);
        if (body.acceptWarnings !== undefined && typeof body.acceptWarnings !== 'boolean') throw new StateError('acceptWarnings must be a boolean.');
        if (action === 'start') {
          const blocker = matchBreakBlocker(state);
          if (blocker) throw new StateError(blocker, 409);
        }
        next = fieldActions.get(action)(state, fieldId, now);
        if (next === state && action === 'ready') throw new StateError(matchReadyBlockers(state, fieldId).join(' ') || 'Cannot ready this match right now.', 409);
        const match = state.matches.find(item => item.id === field.currentMatch);
        if (next !== state && ['ready', 'start'].includes(action) && match?.type !== 'Test Match' && body.acceptWarnings !== true) {
          const warnings = matchStartWarnings(state, fieldId, connected);
          if (warnings.length) return reply(409, { error: 'Match warnings require confirmation.', warnings });
        }
      }

      if (next === state) throw new StateError(`Cannot ${action} on this field right now.`, 409);
      const saved = database.write({ state: next, baseRevision: revision, clientId: 'companion' });
      broadcast(saved);
      return reply(200, status(saved, now, connected));
    } catch (error) {
      if (error instanceof StateError) return reply(error.status, { error: error.message });
      if (error instanceof SyntaxError || error instanceof URIError) return reply(400, { error: 'Invalid JSON or path.' });
      console.error('Companion API error:', error.message);
      return reply(500, { error: 'Could not process the Companion request.' });
    }
  };
}
