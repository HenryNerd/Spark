import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshEvent, matchEditPatch, readyMatch, startMatch } from '../src/event-state.mjs';
import { EventDatabase } from '../database.mjs';

const event = () => ({ schema: 3, event: { name: 'SQLite Event' }, audience: { mode: 'live' }, sounds: {},
  fields: [{ id: 'f1', name: 'Field 1', currentMatch: 'm1', status: 'ready' }],
  teams: [{ number: '12034', name: 'Circuit Breakers' }], matches: [{ id: 'm1', status: 'loaded' }], awards: [] });

test('SQLite retains the full event and revision after the database is closed and reopened', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-db-'));
  const path = join(dir, 'spark.sqlite');
  let store;
  try {
    store = new EventDatabase(path);
    assert.equal(store.read().state, null);
    const saved = store.write({ state: event(), clientId: 'desk', baseRevision: 0 });
    store.close();
    store = new EventDatabase(path);
    assert.deepEqual(store.read(), saved);
    assert.equal(readFileSync(path).subarray(0, 15).toString(), 'SQLite format 3');
    assert.equal(store.db.prepare("SELECT json_extract(data, '$.name') AS name FROM teams WHERE id = ?").get('12034').name, 'Circuit Breakers');
  } finally { store?.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('stale browser snapshots cannot overwrite a committed event', () => {
  const store = new EventDatabase(':memory:');
  try {
    const original = store.write({ state: event(), clientId: 'desk', baseRevision: 0 });
    const changed = structuredClone(original.state); changed.event.name = 'Saved by desk A';
    const accepted = store.write({ state: changed, clientId: 'desk-a', baseRevision: 1 });
    assert.throws(() => store.write({ state: event(), clientId: 'desk-b', baseRevision: 1 }), error => error.status === 409);
    assert.deepEqual(store.read(), accepted);
    assert.throws(() => store.write({ state: event(), clientId: 'old-browser' }), error => error.status === 428);
  } finally { store.close(); }
});

test('invalid record collections are rejected before timer processing or persistence', () => {
  const store = new EventDatabase(':memory:');
  try {
    const saved = store.write({ state: event(), clientId: 'desk', baseRevision: 0 });
    for (const key of ['fields', 'teams', 'matches', 'awards', 'breaks']) {
      const state = { ...saved.state, [key]: [null] };
      assert.throws(() => store.write({ state, clientId: 'desk', baseRevision: saved.revision },
        { stampClientTimers: true }), error => error.status === 400);
    }
    assert.deepEqual(store.read(), saved);
  } finally { store.close(); }
});

test('invalid field transitions roll back without changing the event or its revision', () => {
  const store = new EventDatabase(':memory:');
  try {
    const state = event(); state.fields[0].status = 'running';
    const original = store.write({ state, clientId: 'desk', baseRevision: 0 });
    const invalid = structuredClone(state); invalid.fields[0].currentMatch = null;
    assert.throws(() => store.write({ state: invalid, clientId: 'desk', baseRevision: 1 }), error => error.status === 409);
    assert.deepEqual(store.read(), original);
  } finally { store.close(); }
});


test('changed-field match edits merge across revisions and conflict only on fields another desk changed', () => {
  const store = new EventDatabase(':memory:');
  try {
    const state = freshEvent();
    state.fields = [{ id: 'f1', name: 'Field 1', currentMatch: 'm1', status: 'loaded' }];
    state.matches = [{ id: 'm1', name: 'R1', type: 'Robot Round', status: 'loaded', fieldId: 'f1', time: '10:00 AM', teamA: '', teamB: '' }];
    state.audience.currentFieldId = 'f1';
    const original = store.write({ state, clientId: 'desk-a', baseRevision: 0 });
    const draft = matchEditPatch(state.matches[0], { ...state.matches[0], name: 'Round 1' });
    assert.deepEqual(draft, { changes: { name: 'Round 1' }, originals: { name: 'R1' } });
    const staged = store.write({ state: readyMatch(state, 'f1'), clientId: 'desk-a', baseRevision: original.revision });
    const running = store.write({ state: startMatch(staged.state, 'f1', 1000), clientId: 'desk-a', baseRevision: staged.revision });
    const edit = { editMatch: { matchId: 'm1', ...draft }, generation: original.generation, baseRevision: original.revision, clientId: 'desk-b' };
    const saved = store.write(edit, { stampClientTimers: true });
    assert.equal(saved.state.matches[0].name, 'Round 1');
    assert.equal(saved.state.matches[0].status, 'running');
    assert.equal(saved.state.fields[0].startAt, running.state.fields[0].startAt);
    assert.throws(() => store.write(edit), error => error.status === 409 && /Round 1/.test(error.message));
    assert.deepEqual(store.read(), saved);
  } finally { store.close(); }
});

test('match duration settings enforce inclusive integer bounds in the database', () => {
  const store = new EventDatabase(':memory:');
  try {
    const state = freshEvent();
    const original = store.write({ state, clientId: 'desk', baseRevision: 0 });
    for (const duration of [null, '', 29, 600.1, 601, 61.5, '150']) {
      const invalid = { ...state, event: { ...state.event, matchLength: duration } };
      assert.throws(() => store.write({ state: invalid, clientId: 'desk', baseRevision: original.revision }), /30 through 600/);
    }
    assert.deepEqual(store.read(), original);
    for (const duration of [30, 600]) {
      const valid = { ...state, event: { ...state.event, matchLength: duration } };
      assert.equal(store.write({ state: valid, clientId: 'desk', baseRevision: store.read().revision }).state.event.matchLength, duration);
    }
  } finally { store.close(); }
});
