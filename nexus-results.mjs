import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { StateError } from './database.mjs';
import { createNexus } from './nexus.mjs';
import { matchTimeOrder, activeScheduleBreak, hasTbdTeam } from './src/schedule-state.mjs';
import { isActiveField } from './src/event-state.mjs';

const sides = ['A', 'B'];
const scoredSides = match => sides.filter(side => match[`wildcard${side}`] !== true);
function identity(match) {
  const pairing = [match.id, match.teamA, match.teamB];
  if (match.wildcardA === true || match.wildcardB === true) {
    pairing.push(match.wildcardA === true, match.wildcardB === true);
  }
  return JSON.stringify(pairing);
}
const scoreKey = (team, round) => JSON.stringify([String(team), round]);
const validRound = round => Number.isSafeInteger(round) && round > 0;

export function matchResults(state, source, mappings = new Map()) {
  const scores = new Map(source.scores.map(row => [scoreKey(row.team, row.round), row.score]));
  const counts = new Map(), pending = new Set(), used = new Map();
  const rows = [];
  const matches = state.matches.filter(match => match.type === 'Robot Round' && !hasTbdTeam(match))
    .sort((a, b) => matchTimeOrder(a) - matchTimeOrder(b));
  for (const match of matches) {
    const { teamA, teamB } = match;
    const wildcardA = match.wildcardA === true;
    const wildcardB = match.wildcardB === true;
    if (wildcardA && wildcardB) continue;
    const mapping = mappings.get(identity(match));
    const mappedRoundA = !wildcardA && validRound(mapping?.roundA) ? mapping.roundA : null;
    const mappedRoundB = !wildcardB && validRound(mapping?.roundB) ? mapping.roundB : null;
    const row = { matchId: match.id, teamA, teamB, reason: '', mappedRoundA, mappedRoundB,
      confirmed: (wildcardA || mappedRoundA !== null) && (wildcardB || mappedRoundB !== null) };
    for (const side of sides) {
      if (match[`wildcard${side}`] === true) {
        row[`wildcard${side}`] = true;
        row[`round${side}`] = null;
        row[`score${side}`] = null;
        continue;
      }
      const team = match['team' + side];
      const ordinal = (counts.get(team) || 0) + 1;
      counts.set(team, ordinal);
      if (match.status !== 'done') { pending.add(team); continue; }
      const explicit = row['mappedRound' + side];
      const round = explicit ?? ordinal;
      const key = scoreKey(team, round);
      row['round' + side] = round;
      row['score' + side] = scores.get(key) ?? null;
      if (!team || teamA === teamB) row.reason = 'Check the two teams in the schedule.';
      else if (!explicit && pending.has(team)) row.reason = 'An earlier match is unfinished. Confirm the scoring rounds.';
      if (explicit !== null) {
        if (used.has(key)) {
          used.get(key).reason = row.reason = 'This team and round appear twice. Confirm the scoring rounds.';
        }
        used.set(key, row);
      }
    }
    if (match.status === 'done') rows.push(row);
  }
  // Nexus exposes round scores without publication times. Resolve ties in schedule
  // order and avoid claiming a new record when an equal attempt is unaccounted for.
  const high = source.scores.reduce((best, row) => Math.max(best, row.score), -Infinity);
  const unknownTie = source.scores.some(row => row.score === high && !used.has(scoreKey(row.team, row.round)));
  const recordMatch = !unknownTie && rows.find(row => (row.mappedRoundA !== null && row.scoreA === high)
    || (row.mappedRoundB !== null && row.scoreB === high));
  return rows.reverse().map(row => {
    const participating = scoredSides(row);
    if (source.stale) row.reason ||= 'The Nexus scores are stale. Refresh before showing results.';
    if (participating.some(side => row[`score${side}`] == null)) row.reason ||= 'Waiting for published scores.';
    if (!row.confirmed) row.reason ||= participating.length === 2 ? 'Confirm both scoring rounds.' : 'Confirm the scoring round.';
    row.ready = !row.reason;
    row.highScoreA = row.ready && row === recordMatch && row.scoreA === high;
    row.highScoreB = row.ready && row === recordMatch && row.scoreB === high;
    row.version = createHash('sha256').update(JSON.stringify([source.generation, source.url, row])).digest('hex');
    return row;
  });
}

export function createNexusResults(db) {
  const disabledByServer = process.env.SPARK_DISABLE_NEXUS === '1';
  const initial = db.read();
  let generation = initial.generation;
  const isEnabled = state => !disabledByServer && state?.event.nexusEnabled === true;
  let enabled = isEnabled(initial.state);
  const connector = createNexus({ db, enabled });
  db.db.exec('CREATE TABLE IF NOT EXISTS nexus_rounds (generation TEXT, source TEXT, pairing TEXT, roundA INTEGER, roundB INTEGER, PRIMARY KEY(generation,source,pairing))');
  const list = db.db.prepare('SELECT * FROM nexus_rounds WHERE generation=? AND source=?');
  const map = db.db.prepare('INSERT OR REPLACE INTO nexus_rounds VALUES (?,?,?,?,?)');
  const clear = db.db.prepare('DELETE FROM nexus_rounds WHERE generation=? AND source=?');

  function sync(snapshot = db.read()) {
    const nextEnabled = isEnabled(snapshot.state);
    if (enabled !== nextEnabled || generation !== snapshot.generation) {
      enabled = nextEnabled;
      generation = snapshot.generation;
      connector.setEnabled(enabled);
    }
  }

  function status(snapshot = db.read()) {
    sync(snapshot);
    const empty = { enabled, disabledByServer, matched: 0, scored: 0, unmatchedTeams: [], results: [] };
    if (!enabled) return { ...empty, url: null, updatedAt: null, error: null, stale: false, scores: [] };
    const source = connector.status();
    if (!source.url && source.updatedAt === null) return { ...source, ...empty };
    const { state, generation } = snapshot;
    const mappings = new Map(list.all(generation, source.url || '').map(row => [row.pairing, row]));
    const roster = new Set(state?.teams.map(team => String(team.number)));
    const scored = new Set(source.scores.map(score => String(score.team)));
    const unmatchedTeams = [...scored].filter(team => !roster.has(team));
    return { ...source, ...empty, matched: scored.size - unmatchedTeams.length, scored: scored.size, unmatchedTeams,
      results: state ? matchResults(state, { ...source, generation }, mappings) : [] };
  }

  function validateReveal(current, next) {
    if (next.audience.mode !== 'results') return;
    const result = next.audience.result;
    if (current?.audience.mode === 'results' && isDeepStrictEqual(result, current.audience.result)) return;
    if (!isEnabled(current) || !isEnabled(next)) throw new StateError('Enable Nexus results before showing scores.', 409);
    const expected = status().results.find(row => row.matchId === result?.matchId);
    if (!expected?.ready || !isDeepStrictEqual(expected, result)) {
      throw new StateError('Scores or rounds changed. Review the latest results before showing them.', 409);
    }
    if (next.fields.some(isActiveField) || activeScheduleBreak(next, Date.now()) || next.audience.scheduleView || next.audience.awardsMode) {
      throw new StateError('Finish the current presentation before showing results.', 409);
    }
  }

  async function handle(req, res, action, user) {
    const reply = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const denied = () => reply(403, { error: 'Sign in as a Scorekeeper to manage results.' });
    if (user()?.role !== 'Scorekeeper') return denied();
    try {
      if (action === 'status' && req.method === 'GET') return reply(200, status());
      if (req.method !== 'POST') return reply(405, { error: 'Expected a POST request.' });
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 1_000_000) return reply(413, { error: 'Leaderboard too large.' });
        chunks.push(chunk);
      }
      if (user()?.role !== 'Scorekeeper') return denied();
      const snapshot = db.read();
      sync(snapshot);
      if (!enabled) throw new StateError(disabledByServer ? 'Nexus results are disabled on this server.' : 'Enable Nexus results in event settings first.', 409);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new StateError('Expected a JSON object.');
      if (action === 'map') {
        const { matchId, roundA, roundB } = body;
        const { state, generation } = snapshot;
        const match = state?.matches.find(m => m.id === matchId && m.type === 'Robot Round' && m.status === 'done');
        if (!match || ![roundA, roundB].every(n => n === null || validRound(n))) {
          throw new StateError('Select a completed Robot Round and valid scoring rounds.');
        }
        if (match.wildcardA === true && roundA !== null || match.wildcardB === true && roundB !== null) {
          throw new StateError('Wildcard teams do not have a scoring round.');
        }
        const source = status(snapshot);
        if (!source.results.some(row => row.matchId === matchId && row.version === body.version)) {
          throw new StateError('Scores or rounds changed. Refresh and review this match.', 409);
        }
        map.run(generation, source.url || '', identity(match), roundA, roundB);
      } else if (action === 'connect') await connector.connect(body.url);
      else if (action === 'refresh') await connector.refresh();
      else if (action === 'disconnect') {
        const { url } = connector.status();
        connector.disconnect();
        clear.run(snapshot.generation, url || '');
      }
      else if (action === 'import') connector.importTable(body.text);
      else return reply(404, { error: 'Unknown Nexus action.' });
      if (user()?.role !== 'Scorekeeper') return denied();
      return reply(200, status());
    } catch (error) {
      if (error instanceof SyntaxError) return reply(400, { error: 'Invalid JSON.' });
      if (error.code || error instanceof TypeError) {
        console.error('Nexus operation failed:', error.message);
        return reply(500, { error: 'Could not update Nexus scores.' });
      }
      return reply(error.status || 400, { error: error.message });
    }
  }
  return { handle, sync, validateReveal, close: connector.close };
}
