import { validMatchDuration } from './src/timing-state.mjs';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { EventDatabase, StateError, validState } from './database.mjs';
import { abortMatch, freshEvent, isActiveField } from './src/event-state.mjs';
import { activeScheduleBreak } from './src/schedule-state.mjs';
import { serverTimedState } from './src/server-timing-state.mjs';
import { validAudienceBackground, validEventLogo } from './src/image-state.mjs';
import { validAudienceAccentColor } from './src/audience-state.mjs';

const sqliteHeader = Buffer.from('SQLite format 3\0');
const defaults = freshEvent();
const configKind = 'spark-event-config';
const eventKeys = [...Object.keys(defaults.event), 'timeZone'];
const audienceKeys = ['sponsorSeconds', 'backgroundImage', 'accentColor'];
const color = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const pick = (source, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));

function configFor(state) {
  return {
    kind: configKind, version: 1,
    event: pick(state.event, eventKeys),
    fields: state.fields.map(({ id, name, color }) => ({ id, name, color })),
    sounds: pick(state.sounds, Object.keys(defaults.sounds)),
    audience: pick(state.audience, audienceKeys)
  };
}

function applyConfig(state, config) {
  if (config?.kind !== configKind || config.version !== 1 || !object(config.event) || !object(config.sounds) || !object(config.audience) ||
      !Array.isArray(config.fields) || config.fields.some(field => !object(field) || typeof field.id !== 'string' || !field.id ||
        typeof field.name !== 'string' || !color(field.color)) || new Set(config.fields.map(field => field.id)).size !== config.fields.length) {
    throw new StateError('Choose a valid Spark event config JSON file.');
  }
  const event = pick(config.event, eventKeys);
  const validEvent = Object.entries(event).every(([key, value]) => {
    if (key === 'chroma') return color(value);
    if (key === 'seasonLogo' || key === 'awardsLogo') return validEventLogo(value);
    if (key === 'matchLength') return validMatchDuration(value);
    if (['startCountdown', 'timeErrorLimit', 'volume'].includes(key)) return Number.isFinite(value) && value >= 0;
    return typeof value === (key === 'timeZone' ? 'string' : typeof defaults.event[key]);
  });
  const sounds = pick(config.sounds, Object.keys(defaults.sounds));
  const validSounds = Object.values(sounds).every(value => typeof value === 'string' ||
    object(value) && typeof value.name === 'string' && typeof value.url === 'string' && /^\/api\/sounds\/[\w.-]+$/.test(value.url));
  const { sponsorSeconds, backgroundImage, accentColor } = config.audience;
  if (!validEvent || !validSounds || !validAudienceBackground(backgroundImage) || !validAudienceAccentColor(accentColor)
      || (sponsorSeconds !== undefined && !(Number.isFinite(sponsorSeconds) && sponsorSeconds > 0))) {
    throw new StateError('The event config contains invalid settings.');
  }
  const fields = new Map(state.fields.map(field => [field.id, field]));
  for (const { id, name, color } of config.fields) fields.set(id, {
    ...(fields.get(id) ?? { status: 'empty', mode: 'matches', currentMatch: null }), id, name, color
  });
  return { ...state, fields: [...fields.values()], event: { ...state.event, ...event }, sounds: { ...state.sounds, ...sounds },
    audience: { ...state.audience, ...pick(config.audience, audienceKeys) } };
}

async function temporaryDatabase(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'spark-event-file-'));
  try { return await callback(join(directory, 'event.sqlite')); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

async function exportDatabase(state) {
  return temporaryDatabase(async path => {
    const copy = new EventDatabase(path);
    try { copy.write({ state, clientId: 'event-export', baseRevision: 0 }); }
    finally { copy.close(); }
    return readFile(path);
  });
}

async function importDatabase(bytes) {
  if (!bytes.subarray(0, sqliteHeader.length).equals(sqliteHeader)) throw new StateError('Choose a Spark SQLite database file.');
  return temporaryDatabase(async path => {
    await writeFile(path, bytes, { mode: 0o600 });
    let copy;
    try {
      copy = new DatabaseSync(path, { readOnly: true });
      copy.exec('PRAGMA trusted_schema = OFF');
      if (!copy.prepare('PRAGMA main.table_list').all().some(table => table.name === 'event_state' && table.type === 'table')) {
        throw new Error('Missing event table');
      }
      const row = copy.prepare('SELECT state_json FROM main.event_state WHERE id = 1').get();
      const state = JSON.parse(row?.state_json);
      if (!validState(state) || !object(state.event) || !object(state.sounds) || !object(state.audience) ||
          [['fields', 'id', 'name'], ['matches', 'id', 'name'], ['teams', 'number', 'name'], ['awards', 'id', 'name'], ['breaks', 'id', 'title']]
            .some(([key, id, name]) => state[key] !== undefined && (!Array.isArray(state[key]) ||
              state[key].some(item => !object(item) || typeof item[id] !== 'string' || typeof item[name] !== 'string') ||
              new Set(state[key].map(item => item[id])).size !== state[key].length))) throw new Error('Invalid Spark state');
      const restored = state.fields.filter(isActiveField).reduce((event, field) => abortMatch(event, field.id), state);
      const runningBreaks = new Set((restored.breaks || []).filter(item => item.startedAt && !item.endedAt).map(item => item.id));
      return { ...restored, event: { ...defaults.event, ...restored.event }, sounds: { ...defaults.sounds, ...restored.sounds },
        audience: { ...restored.audience, mode: 'blank', scheduleView: false, awardsMode: false, awardPresentation: 'hidden' },
        fields: restored.fields.map(field => runningBreaks.has(field.loadedBreakId) ? { ...field, loadedBreakId: null, mode: 'matches' } : field),
        matches: restored.matches.map(match => match.countdownStartedAt ? { ...match, countdownStartedAt: null, countdownDeadlineAt: null } : match),
        breaks: (restored.breaks || []).map(item => runningBreaks.has(item.id)
          ? { ...item, status: 'scheduled', startedAt: null, endDeadlineAt: null } : item) };
    } catch {
      throw new StateError('The file does not contain a readable Spark event.');
    } finally { copy?.close(); }
  });
}

async function uploadBytes(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new StateError('This event file is too large.', 413);
    }
    chunks.push(chunk);
  }
  if (!size) throw new StateError('Choose an event file to upload.');
  return Buffer.concat(chunks, size);
}

export async function handleEventFile(request, response, kind, database, broadcast, readUser, normalizeLogos) {
  const reply = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify(body));
  };
  if (readUser()?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
  const sqlite = kind === 'database';
  try {
    if (request.method === 'GET') {
      const { state } = database.read();
      if (!state) throw new StateError('No event is loaded.', 404);
      const content = sqlite ? await exportDatabase(state) : JSON.stringify(configFor(state), null, 2) + '\n';
      const eventName = state.event.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 64) || 'spark-event';
      response.writeHead(200, {
        'content-type': sqlite ? 'application/vnd.sqlite3' : 'application/json',
        'content-disposition': `attachment; filename="${eventName}${sqlite ? '.sqlite' : '-config.json'}"`,
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff'
      });
      response.end(content);
      return;
    }
    if (request.method !== 'POST') return reply(405, { error: 'Use GET or POST for event files.' });
    const revision = request.headers['if-match'];
    const generation = request.headers['x-spark-generation'];
    const clientId = request.headers['x-spark-client'];
    const operationId = request.headers['x-spark-operation'];
    if (!/^"\d+"$/.test(revision || '') || !generation || !operationId || !clientId) {
      throw new StateError('Refresh Settings before uploading an event file.', 428);
    }
    const bytes = await uploadBytes(request, (sqlite ? 16 : 2) * 1024 * 1024);
    const imported = sqlite ? await importDatabase(bytes) : JSON.parse(bytes.toString('utf8'));
    const user = readUser();
    if (user?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
    const current = database.read();
    if (!current.state || current.generation !== generation || current.revision !== Number(revision.slice(1, -1))) {
      throw new StateError('The event changed. Review the current event and try the upload again.', 409);
    }
    if (current.state.fields.some(isActiveField) || activeScheduleBreak(current.state, Date.now())) {
      throw new StateError('Stop the current match or break before uploading an event file.', 409);
    }
    const state = sqlite ? serverTimedState(imported, imported, Date.now(), { restore: true }) : applyConfig(current.state, imported);
    const saved = database.write({ state: normalizeLogos(state), baseRevision: current.revision, generation, clientId, operationId },
      { stampClientTimers: !sqlite, replaceEvent: sqlite, operationActor: user.id });
    if (!saved.operation) broadcast(saved);
    reply(200, saved);
  } catch (error) {
    if (error instanceof StateError) return reply(error.status, { error: error.message });
    if (error instanceof SyntaxError) return reply(400, { error: 'Choose a valid Spark event config JSON file.' });
    console.error('Event file operation failed:', error.message);
    reply(500, { error: 'Could not process the event file.' });
  }
}
