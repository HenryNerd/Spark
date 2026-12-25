import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { activeScheduleBreak } from './src/schedule-state.mjs';
import { isActiveField, applyMatchEdit, transitionError } from './src/event-state.mjs';
import { validSponsors } from './src/sponsor-state.mjs';
import { validAudienceBackground } from './src/image-state.mjs';
import { validAudienceAccentColor } from './src/audience-state.mjs';
import { validMatchDuration } from './src/timing-state.mjs';
import { serverTimedState } from './src/server-timing-state.mjs';

export class StateError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const generationPattern = /^[a-f0-9-]{36}$/;
const operationPattern = /^[a-zA-Z0-9-]{16,128}$/;
const validOperation = (generation, operationId) => typeof generation === 'string' && generationPattern.test(generation)
  && typeof operationId === 'string' && operationPattern.test(operationId);

function databaseFileIdentity(path) {
  if (path === ':memory:') return null;
  const { dev, ino, birthtimeNs } = statSync(path, { bigint: true });
  return createHash('sha256').update(JSON.stringify([realpathSync(path), `${dev}:${ino}:${birthtimeNs}`])).digest('hex');
}

export function validState(state) {
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const records = items => Array.isArray(items) && items.every(record);
  return state?.schema === 3 && record(state.event) && typeof state.event.name === 'string'
    && record(state.audience) && validAudienceBackground(state.audience.backgroundImage) && validAudienceAccentColor(state.audience.accentColor)
    && (state.event.nexusEnabled === undefined || typeof state.event.nexusEnabled === 'boolean')
    && record(state.sounds) && validSponsors(state.sponsors)
    && ['fields', 'teams', 'matches', 'awards'].every(key => records(state[key]))
    && (state.breaks === undefined || records(state.breaks));
}

export class EventDatabase {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS event_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        revision INTEGER NOT NULL,
        client_id TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        state_json TEXT NOT NULL CHECK (json_valid(state_json))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS event_generation (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        generation TEXT NOT NULL,
        file_identity TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS event_operations (
        generation TEXT NOT NULL,
        actor TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        revision INTEGER,
        PRIMARY KEY (generation, actor, operation_id)
      ) STRICT;
      PRAGMA user_version = 1;
    `);
    // Query individual records in SQL while committing the whole event atomically.
    for (const [name, key] of [['fields', 'id'], ['teams', 'number'], ['matches', 'id'], ['awards', 'id'], ['sponsors', 'id']]) {
      this.db.exec(`CREATE VIEW IF NOT EXISTS ${name} AS
        SELECT json_extract(item.value, '$.${key}') AS id, item.value AS data
        FROM event_state, json_each(state_json, '$.${name}') AS item;`);
    }
    // A copied or atomically replaced database may carry the original generation.
    // Bind it to the opened file once, without changing it during an ordinary restart.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.db.prepare('PRAGMA table_info(event_generation)').all().some(column => column.name === 'file_identity')) {
        this.db.exec('ALTER TABLE event_generation ADD COLUMN file_identity TEXT');
      }
      this.db.prepare(`INSERT INTO event_generation VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          generation = CASE WHEN event_generation.file_identity IS NULL THEN event_generation.generation ELSE excluded.generation END,
          file_identity = excluded.file_identity
        WHERE event_generation.file_identity IS NOT excluded.file_identity`).run(randomUUID(), databaseFileIdentity(path));
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
    const head = 'FROM event_generation AS g LEFT JOIN event_state AS e ON e.id = g.id WHERE g.id = 1';
    this.selectHead = this.db.prepare(`SELECT g.generation, coalesce(e.revision, 0) AS revision ${head}`);
    this.select = this.db.prepare(`SELECT g.generation, coalesce(e.revision, 0) AS revision, e.client_id, e.updated_at, e.state_json ${head}`);
    this.setGeneration = this.db.prepare('UPDATE event_generation SET generation = ? WHERE id = 1');
    this.selectOperation = this.db.prepare('SELECT revision FROM event_operations WHERE generation = ? AND actor = ? AND operation_id = ?');
    this.recordOperation = this.db.prepare('INSERT INTO event_operations VALUES (?, ?, ?, ?)');
    this.upsert = this.db.prepare(`INSERT INTO event_state VALUES (1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, client_id = excluded.client_id,
        updated_at = excluded.updated_at, state_json = excluded.state_json`);
  }

  read() {
    const row = this.select.get();
    const { generation, revision } = row;
    return row.state_json !== null ? { generation, revision, clientId: row.client_id, sentAt: row.updated_at, state: JSON.parse(row.state_json) }
      : { generation, revision, state: null };
  }

  head() {
    const { generation, revision } = this.selectHead.get();
    return { generation, revision };
  }

  renewGeneration() {
    this.setGeneration.run(randomUUID());
  }

  reconcile({ generation, operationId }, actor) {
    if (!validOperation(generation, operationId)) {
      throw new StateError('Expected an event generation and operation ID.');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.read();
      const receipt = this.selectOperation.get(generation, actor, operationId);
      if (!receipt && generation === current.generation) this.recordOperation.run(generation, actor, operationId, null);
      const operation = receipt?.revision != null ? { status: 'committed', revision: receipt.revision }
        : { status: generation === current.generation ? 'cancelled' : 'obsolete' };
      this.db.exec('COMMIT');
      return { ...current, operation };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  write({ state, clientId, baseRevision, generation, operationId, editMatch }, {
    stampClientTimers = false, replaceEvent = false, operationActor, updateState
  } = {}) {
    if (typeof clientId !== 'string' || !clientId.length || clientId.length > 128) throw new StateError('Expected a valid client ID.');
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) {
      throw new StateError('Refresh this screen to use the SQLite event server.', 428);
    }
    if (operationActor && !validOperation(generation, operationId)) {
      throw new StateError('Refresh this screen before saving changes to the event.', 428);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.read();
      const receipt = operationActor ? this.selectOperation.get(generation, operationActor, operationId) : undefined;
      if (receipt?.revision != null) {
        this.db.exec('COMMIT');
        return { ...current, operation: { status: 'committed', revision: receipt.revision } };
      }
      if (generation !== undefined && current.generation !== generation) throw new StateError('A different event is open. Review it before making changes.', 409);
      if (receipt) {
        throw new StateError('This unconfirmed change was cancelled. Review the current event before retrying.', 409);
      }
      if (editMatch === undefined && current.revision !== baseRevision) throw new StateError('The event changed on another screen. The latest version has been loaded; please retry your change.', 409);
      const now = Date.now();
      if (editMatch !== undefined) {
        try { state = applyMatchEdit(current.state, editMatch, now); }
        catch (error) {
          if (error instanceof RangeError || error.status === 409) throw new StateError(error.message, error.status || 400);
          throw error;
        }
      }
      if (updateState) state = updateState(current.state);
      if (!validState(state)) throw new StateError('Expected a valid event state.');
      if (!validMatchDuration(state.event.matchLength) && (!replaceEvent && current.state?.event.matchLength !== state.event.matchLength)) {
        throw new StateError('Match length must be a whole number from 30 through 600 seconds.');
      }
      if (stampClientTimers) {
        const oldClientCompletion = current.state?.fields.some(field => field.status === 'running' &&
          state.fields.some(next => next.id === field.id && next.currentMatch === field.currentMatch && next.status === 'loaded') &&
          state.matches.some(match => match.id === field.currentMatch && match.status === 'done'));
        if (oldClientCompletion) throw new StateError('The server completes timed matches. Refresh this screen to get the latest timer.', 409);
        try { state = serverTimedState(current.state, state, now); }
        catch (error) { if (error instanceof RangeError) throw new StateError(error.message); throw error; }
      }
      // A result belongs to one explicit presentation. Never resume it after preemption.
      if (state.audience.result !== undefined || state.audience.mode === 'results') {
        const { result, ...audience } = state.audience;
        const visible = audience.mode === 'results' && state.event.nexusEnabled === true
          && process.env.SPARK_DISABLE_NEXUS !== '1' && !replaceEvent && !audience.scheduleView && !audience.awardsMode
          && !state.fields.some(isActiveField) && !activeScheduleBreak(state, now)
          && state.matches.some(match => match.id === result?.matchId && match.type === 'Robot Round'
            && match.status === 'done' && match.teamA === result?.teamA && match.teamB === result?.teamB
            && (match.wildcardA === true) === (result?.wildcardA === true)
            && (match.wildcardB === true) === (result?.wildcardB === true));
        if (!visible) state = { ...state, audience: { ...audience, mode: audience.mode === 'results' ? 'blank' : audience.mode } };
      }
      const error = transitionError(replaceEvent ? null : current.state, state);
      if (error) throw new StateError(error, 409);
      const snapshot = { generation: replaceEvent ? randomUUID() : current.generation, state, clientId, sentAt: now, revision: current.revision + 1 };
      this.upsert.run(snapshot.revision, clientId, snapshot.sentAt, JSON.stringify(state));
      if (replaceEvent) this.setGeneration.run(snapshot.generation);
      if (operationActor) this.recordOperation.run(generation, operationActor, operationId, snapshot.revision);
      this.db.exec('COMMIT');
      return snapshot;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  close() { this.db.close(); }
}
