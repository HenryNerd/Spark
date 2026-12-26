import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { EventDatabase } from '../database.mjs';
import { createSparkCloud } from '../spark-cloud.mjs';
import { currentMatch, loadMatch, newEvent, readyMatch, startMatch } from '../src/event-state.mjs';
import { saveTeam } from '../src/roster-state.mjs';

const plan = {
  event: { name: 'Volunteer Invitational', date: '2026-12-26', timeZone: 'America/Chicago', matchLength: 150 },
  fields: [{ id: 'blue', name: 'Blue', color: '#2860cc' }],
  teams: [{ number: '12', name: 'Sprockets' }, { number: '34', name: 'Couplers' }],
  matches: [{ id: 'match-one', name: 'Round 1', type: 'Robot Round', time: '9:00 AM', fieldId: 'blue', teamA: '12', teamB: '34' }],
  breaks: [],
};

async function serve(t, handle) {
  const server = createServer(handle);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  });
  return 'http://127.0.0.1:' + server.address().port;
}

async function waitFor(check, timeout = 6000) {
  const end = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(20);
  } while (Date.now() < end);
  assert.fail('Spark Cloud did not reach the expected state.');
}

test('downloads once, recovers a lost activation, and publishes committed roster changes without changing match state', async t => {
  const database = new EventDatabase(':memory:');
  t.after(() => database.close());
  const seed = database.write({ state: newEvent(), clientId: 'test', baseRevision: 0 });
  let claimCredential;
  let activationAttempts = 0;
  let cloudRevision;
  const { promise: activatedOutOfBand, resolve: cloudDidActivate } = Promise.withResolvers();
  const { promise: holdPoll, resolve: releasePoll } = Promise.withResolvers();
  t.after(releasePoll);
  const outbound = [];
  const cloudUrl = await serve(t, async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    outbound.push({ path: request.url, body });
    let result;
    if (request.url === '/api/bridge/claim') {
      assert.equal(body.code, 'venue-test-code');
      assert.equal(body.supportsMatchSlots, true);
      assert.match(body.credential, /^[\w-]{43}$/);
      claimCredential = body.credential;
      result = { eventId: 'cloud-event', plan, draftRevision: 4 };
    } else {
      assert.equal(request.headers.authorization, 'Bearer ' + claimCredential);
      assert.equal(body.eventId, 'cloud-event');
      assert.equal(body.generation, seed.generation);
      if (request.url === '/api/bridge/queue' && body.stage === 'on-field') {
        response.writeHead(409, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'Another match is already on the field.' }));
        return;
      }
      if (request.url !== '/api/bridge/queue') cloudRevision = body.revision;
      if (request.url === '/api/bridge/activate' && ++activationAttempts === 1) {
        // The cloud committed activation but the response never reached the venue.
        response.destroy();
        cloudDidActivate();
        return;
      }
      result = {
        eventId: 'cloud-event', revision: cloudRevision,
        queue: [
          { matchId: 'match-one', teamNumber: '34', present: true, updatedAt: 12345, extra: 'ignored' },
          { matchId: 'match-one', teamNumber: '12', present: true, updatedAt: 12345 },
          { matchId: 'missing', teamNumber: '34', present: true, updatedAt: 12345 },
        ],
      };
      if (request.url === '/api/bridge/sync') {
        await holdPoll;
        result.queueStages = [{ matchId: 'match-one', stage: 'queuing' }];
        result.queueTasks = [{ matchId: 'match-one', teamNumber: '12', status: 'on-the-way' }];
      } else if (request.url === '/api/bridge/queue') {
        result.queueStages = [{ matchId: 'match-one', stage: body.stage }, { matchId: 'missing', stage: 'on-field' }];
        result.queueTasks = [{ matchId: 'match-one', teamNumber: '34', status: 'not-found' }];
      }
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(result));
  });
  const broadcasts = [];
  let bridge = createSparkCloud(database, snapshot => broadcasts.push(snapshot));
  t.after(() => bridge.close());
  const localUrl = await serve(t, (req, res) => bridge.handle(req, res, req.url,
    () => ({ role: req.headers['test-role'], id: 'scorekeeper-id' })));
  const call = (route, { role = 'Scorekeeper', ...options } = {}) => fetch(localUrl + route, {
    ...options, headers: { ...options.headers, 'test-role': role },
  });
  const setup = (revision, role) => call('/setup', {
    role, method: 'POST',
    headers: { 'content-type': 'application/json', 'if-match': '"' + revision + '"', 'x-spark-generation': seed.generation },
    body: JSON.stringify({ setupCode: 'venue-test-code', cloudUrl }),
  });
  const setQueue = (payload, role) => call('/queue', {
    role, method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
  });

  assert.equal((await call('/status', { role: 'Announcer' })).status, 403);
  assert.equal((await setQueue({ kind: 'stage', matchId: 'match-one', stage: 'on-deck' }, 'Announcer')).status, 403);
  assert.equal((await setup(seed.revision, 'Announcer')).status, 403);
  assert.equal((await setup(seed.revision - 1)).status, 409);
  assert.equal(outbound.length, 0);
  const downloaded = await setup(seed.revision);
  const result = await downloaded.json();
  assert.equal(downloaded.status, 200, result.error);
  assert.equal(result.configured, true);
  assert.equal(result.canSetup, false);
  assert.equal(result.canDisconnect, false);
  assert.equal(result.eventUrl, cloudUrl + '/event/cloud-event');
  assert.equal(result.snapshot.state.setup, undefined);
  assert.equal(result.snapshot.state.event.name, plan.event.name);
  assert.deepEqual(result.snapshot.state.teams, plan.teams);
  assert.equal(result.snapshot.state.matches[0].status, 'scheduled');
  assert.equal(broadcasts.length, 1);
  assert.ok(!JSON.stringify(result).includes(claimCredential));

  await activatedOutOfBand;
  const current = database.read();
  const renumbered = database.write({
    state: saveTeam({ ...current.state, sounds: { start: 'Private cue choice' } }, { number: '99', name: 'Sprockets' }, '12'),
    baseRevision: current.revision, clientId: 'scorekeeper',
  });
  bridge.close();
  bridge = createSparkCloud(database, snapshot => broadcasts.push(snapshot));
  const online = await waitFor(async () => {
    const value = await (await call('/status')).json();
    return value.status === 'online' && value;
  });
  assert.equal(activationAttempts, 2);
  assert.equal(cloudRevision, renumbered.revision);
  assert.deepEqual(outbound.at(-1).body.plan.teams.map(team => team.number), ['99', '34']);
  assert.equal(outbound.at(-1).body.plan.matches[0].teamA, '99');
  assert.deepEqual(outbound.at(-1).body.liveFields, [{ fieldId: 'blue', matchId: null, status: 'empty', deadlineAt: null }]);
  assert.ok(!JSON.stringify(outbound.at(-1)).includes('Private cue choice'));
  assert.deepEqual(online.checkIns, [{ matchId: 'match-one', teamNumber: '34', present: true, updatedAt: 12345 }]);
  assert.equal(online.queueSupported, false, 'Older Spark Cloud responses still serve check-ins');
  assert.equal(database.read().revision, renumbered.revision);
  assert.equal(database.read().state.matches[0].status, 'scheduled');
  assert.equal(broadcasts.length, 1);

  const renamed = database.write({
    state: { ...renumbered.state, event: { ...renumbered.state.event, name: 'Updated Invitational' } },
    baseRevision: renumbered.revision, clientId: 'scorekeeper',
  });
  const changeMatch = (current, state) => database.write({ state, baseRevision: current.revision, clientId: 'scorekeeper' });
  const loaded = changeMatch(renamed, loadMatch(renamed.state, 'match-one', 'blue'));
  const upNext = changeMatch(loaded, currentMatch(loaded.state, 'blue'));
  const ready = changeMatch(upNext, readyMatch(upNext.state, 'blue'));
  const running = changeMatch(ready, startMatch(ready.state, 'blue', 20_000));
  const update = await waitFor(() => outbound.find(entry => entry.path === '/api/bridge/sync'));
  assert.equal(update.body.revision, running.revision);
  assert.equal(update.body.plan.event.name, 'Updated Invitational');
  assert.deepEqual(update.body.liveFields, [{ fieldId: 'blue', matchId: 'match-one', status: 'running', deadlineAt: 170_000 }]);
  assert.equal(update.body.plan.matches[0].status, undefined);

  const queued = setQueue({ kind: 'stage', matchId: 'match-one', stage: 'on-deck', ifStage: 'queuing' });
  // Give the local request a turn while the earlier poll still has no response.
  await delay(35);
  assert.equal(outbound.some(entry => entry.path === '/api/bridge/queue'), false);
  releasePoll();
  const saved = await queued;
  assert.equal(saved.status, 200);
  const localQueue = await saved.json();
  assert.equal(localQueue.queueSupported, true);
  assert.deepEqual(localQueue.queueStages, [{ matchId: 'match-one', stage: 'on-deck' }]);
  assert.deepEqual(localQueue.queueTasks, [{ matchId: 'match-one', teamNumber: '34', status: 'not-found' }]);
  assert.deepEqual(outbound.at(-1).body, {
    eventId: 'cloud-event', generation: seed.generation, kind: 'stage', matchId: 'match-one', stage: 'on-deck', ifStage: 'queuing',
    expectedMatch: { type: 'Robot Round', fieldId: 'blue', teamA: '99', teamB: '34' },
  });
  assert.equal(database.read().revision, running.revision, 'Queue writes never edit the venue event');
  assert.equal(database.read().state.matches[0].status, 'running');
  assert.equal(broadcasts.length, 1);
  const rejected = await setQueue({ kind: 'stage', matchId: 'match-one', stage: 'on-field' });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).error, 'Another match is already on the field.');
  assert.deepEqual((await (await call('/status')).json()).queueStages, localQueue.queueStages);

  const disconnect = () => call('/disconnect', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal((await disconnect()).status, 409);
  database.renewGeneration();
  const stale = await (await call('/status')).json();
  assert.equal(stale.status, 'needs-attention');
  assert.deepEqual(stale.checkIns, []);
  assert.deepEqual(stale.queueStages, []);
  assert.deepEqual(stale.queueTasks, []);
  assert.equal(stale.configured, false);
  assert.equal(stale.canDisconnect, true);
  assert.equal((await disconnect()).status, 200);
});

test('refuses to replace a configured event before contacting the cloud', async t => {
  const database = new EventDatabase(':memory:');
  t.after(() => database.close());
  const state = newEvent();
  state.teams = [{ number: '120', name: 'Existing Team' }];
  const saved = database.write({ state, clientId: 'test', baseRevision: 0 });
  const bridge = createSparkCloud(database, () => assert.fail('Rejected setup must never broadcast.'));
  t.after(() => bridge.close());
  const localUrl = await serve(t, (req, res) => bridge.handle(req, res, req.url, () => ({ id: 's', role: 'Scorekeeper' })));
  const response = await fetch(localUrl + '/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'if-match': '"' + saved.revision + '"', 'x-spark-generation': saved.generation },
    body: JSON.stringify({ cloudUrl: 'http://127.0.0.1:1', setupCode: 'test-setup-code' }),
  });
  assert.equal(response.status, 409);
  assert.deepEqual(database.read().state.teams, state.teams);
});
