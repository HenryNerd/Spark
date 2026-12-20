import assert from 'node:assert/strict';
import test from 'node:test';
import { EventDatabase } from '../database.mjs';
import { createNexus, parseNexusTable } from '../nexus.mjs';

const url = 'https://fll.nexus/region/us/event/demo/leaderboard';
const upstream = 'https://nexus-fll-prod-default-rtdb.firebaseio.com/regions/us/events/demo/teams.json';
const teams = { 123: { scores: [null, 0, null, 240], practiceScores: [200] }, 124: { scores: { 2: 190 } } };
const table = 'Rank\tTeam #\tRound 1\tRound 2\tRound 3\n1\t123 Example\t0\t—\t240';
const scores = [{ team: '123', round: 1, score: 0 }, { team: '123', round: 3, score: 240 }];

test('reads round scores from copied tables', () => {
  assert.deepEqual(parseNexusTable(table), scores);
  assert.throws(() => parseNexusTable('Team\tRound 1\n123\t'), /No published scores/);
  assert.throws(() => parseNexusTable(table + '\n2\t123\t55'), /duplicate/);
  assert.throws(() => parseNexusTable('sign in'), /No Nexus leaderboard table/);
});

test('coalesces refreshes, retains cached scores after failure and isolates event generations', async () => {
  const db = new EventDatabase(':memory:');
  let calls = 0;
  const nexus = createNexus({ db, fetchImpl: async (target, options) => {
    assert.equal(target, upstream);
    assert.equal(options.redirect, 'error');
    calls += 1;
    return calls === 1 ? Response.json(teams) : new Response(null, { status: 503 });
  } });
  try {
    const first = nexus.connect(url);
    assert.equal(nexus.refresh(), first);
    assert.equal(nexus.status().stale, true);
    assert.deepEqual((await first).scores, [...scores, { team: '124', round: 2, score: 190 }]);
    const before = nexus.status();
    assert.equal(before.stale, false);
    const failed = await nexus.refresh();
    assert.deepEqual(failed.scores, before.scores);
    assert.equal(failed.updatedAt, before.updatedAt);
    assert.match(failed.error, /503/);
    assert.equal(failed.stale, true);
    assert.equal(db.head().revision, 0);
    assert.throws(() => nexus.connect('https://fll.nexus.example/region/us/event/demo/leaderboard'), /public Nexus/);
    db.renewGeneration();
    assert.deepEqual(nexus.status(), { url: null, updatedAt: null, error: null, stale: false, scores: [] });
    assert.deepEqual(nexus.importTable(table).scores, scores);
    assert.deepEqual(nexus.disconnect().scores, []);
  } finally {
    nexus.close();
    db.close();
  }
});

test('discards remote results after disconnect even when the transport resolves', async () => {
  const db = new EventDatabase(':memory:');
  let resolveResponse;
  const nexus = createNexus({ db, fetchImpl: () => new Promise(resolve => { resolveResponse = resolve; }) });
  try {
    const pending = nexus.connect(url);
    await Promise.resolve();
    nexus.disconnect();
    resolveResponse(Response.json(teams));
    assert.deepEqual((await pending).scores, []);
  } finally {
    nexus.close();
    db.close();
  }
});

test('reports malformed, missing, and forbidden upstream data and pasting disconnects', async () => {
  const db = new EventDatabase(':memory:');
  const responses = [
    new Response('bad json'),
    Response.json(null),
    Response.json({ error: 'Permission denied' }, { status: 401 })
  ];
  const nexus = createNexus({ db, fetchImpl: async () => responses.shift() });
  try {
    assert.match((await nexus.connect(url)).error, /invalid leaderboard data/);
    assert.match((await nexus.refresh()).error, /did not find teams/);
    assert.match((await nexus.refresh()).error, /401/);
    const pasted = nexus.importTable(table);
    assert.equal(pasted.url, null);
    assert.equal(pasted.error, null);
    assert.equal(pasted.stale, false);
    assert.deepEqual((await nexus.refresh()).scores, scores);
  } finally {
    nexus.close();
    db.close();
  }
});

test('rejects changed schemas and missing rounds while allowing corrections and newly published scores', async t => {
  const db = new EventDatabase(':memory:');
  let payload = teams;
  const nexus = createNexus({ db, fetchImpl: async () => Response.json(payload) });
  t.after(() => { nexus.close(); db.close(); });
  const cached = await nexus.connect(url);

  for (payload of [{ data: teams }, {}, { ...teams, 124: { scores: { 2: '190' } } }, { ...teams, 124: { scores: 'invalid' } }]) {
    const failed = await nexus.refresh();
    assert.match(failed.error, /invalid leaderboard/);
    assert.equal(failed.stale, true);
    assert.equal(failed.updatedAt, cached.updatedAt);
    assert.deepEqual(failed.scores, cached.scores);
  }
  payload = { ...teams, 124: { scores: { 3: 190 } } };
  const partial = await nexus.refresh();
  assert.match(partial.error, /omitted previously published scores/);
  assert.equal(partial.updatedAt, cached.updatedAt);
  assert.deepEqual(partial.scores, cached.scores);

  payload = { 123: {}, 124: {} };
  const empty = await nexus.refresh();
  assert.match(empty.error, /omitted previously published scores/);
  assert.deepEqual(empty.scores, cached.scores);

  payload = { ...teams, 124: { scores: { 2: 200, 3: 210 } }, 125: { name: 'Awaiting their first attempt' } };
  const recovered = await nexus.refresh();
  assert.equal(recovered.stale, false);
  assert.equal(recovered.error, null);
  assert.deepEqual(recovered.scores, [...scores, { team: '124', round: 2, score: 200 }, { team: '124', round: 3, score: 210 }]);
});

test('keeps status responsive through a slow request and ages out an unrefreshed cache', async t => {
  const db = new EventDatabase(':memory:');
  let now = 1000;
  let slow = false;
  let timeout;
  const pendingResponse = Promise.withResolvers();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(AbortSignal, 'timeout', () => {
    timeout = new AbortController();
    return timeout.signal;
  });
  const nexus = createNexus({ db, fetchImpl: () => slow ? pendingResponse.promise : Promise.resolve(Response.json(teams)) });
  t.after(() => { nexus.close(); db.close(); });
  const cached = await nexus.connect(url);
  slow = true;
  const refresh = nexus.refresh();
  await Promise.resolve();
  now = 31_000;
  assert.equal(nexus.status().stale, false);
  now++;
  assert.deepEqual(nexus.status(), { ...cached, stale: true });
  timeout.abort();
  const failed = await refresh;
  assert.deepEqual(failed, { ...cached, stale: true, error: 'The Nexus request timed out.' });
  pendingResponse.resolve(Response.json({ ...teams, 999: { scores: { 1: 100 } } }));
  await Promise.resolve();
  assert.deepEqual(nexus.status(), failed);
});

test('resumes a saved connection after startup or disable without losing its cache', async t => {
  const db = new EventDatabase(':memory:');
  const first = createNexus({ db, fetchImpl: async () => Response.json(teams) });
  const cached = await first.connect(url);
  first.close();

  let calls = 0;
  let secondRequest;
  const obsolete = Promise.withResolvers();
  const resumed = Promise.withResolvers();
  const nexus = createNexus({ db, enabled: false, fetchImpl: async (target, { signal }) => {
    calls++;
    if (calls === 1) {
      secondRequest = signal;
      return obsolete.promise;
    }
    return resumed.promise;
  } });
  t.after(() => { nexus.close(); db.close(); });
  assert.deepEqual(nexus.status(), { ...cached, stale: true });
  assert.deepEqual(await nexus.refresh(), nexus.status());
  assert.equal(calls, 0);

  nexus.setEnabled(true);
  const pending = nexus.refresh();
  await Promise.resolve();
  assert.equal(calls, 1);
  nexus.setEnabled(false);
  assert.equal(secondRequest.aborted, true);
  assert.deepEqual(await pending, { ...cached, stale: true });
  obsolete.resolve(Response.json({ ...teams, 999: { scores: { 1: 100 } } }));

  nexus.setEnabled(true);
  assert.equal(nexus.status().stale, true);
  // A caller can await the first refresh without triggering a second request.
  await new Promise(resolve => setTimeout(resolve, 0));
  const recovering = nexus.refresh();
  resumed.resolve(Response.json(teams));
  const recovered = await recovering;
  assert.equal(calls, 2);
  assert.equal(recovered.stale, false);
  assert.deepEqual(recovered.scores, cached.scores);

  nexus.setEnabled(false);
  const pasted = nexus.importTable(table);
  assert.equal(pasted.stale, false);
  assert.equal(pasted.url, null);
  assert.deepEqual(pasted.scores, scores);
  assert.equal(calls, 2);
});

test('a local error in a scheduled refresh preserves the cache and surfaces the failure', async t => {
  const db = new EventDatabase(':memory:');
  const first = createNexus({ db, fetchImpl: async () => Response.json(teams) });
  const cached = await first.connect(url);
  first.close();
  const nexus = createNexus({ db, fetchImpl: async () => Response.json(teams) });
  t.after(() => { nexus.close(); db.close(); });
  assert.deepEqual(nexus.status(), { ...cached, stale: true });

  const head = db.head.bind(db);
  const log = t.mock.method(console, 'error', () => {});
  let readingFailed = false;
  t.mock.method(db, 'head', () => {
    if (readingFailed) return head();
    readingFailed = true;
    throw new Error('Temporary database failure');
  });

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(nexus.status(), { ...cached, stale: true, error: 'Could not update the cached Nexus scores.' });
  const recovered = await nexus.refresh();
  assert.equal(recovered.stale, false);
  assert.equal(recovered.error, null);
});
