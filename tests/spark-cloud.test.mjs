import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { EventDatabase } from '../database.mjs';
import { createSparkCloud } from '../spark-cloud.mjs';
import { newEvent } from '../src/event-state.mjs';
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
      cloudRevision = body.revision;
      if (request.url === '/api/bridge/activate' && ++activationAttempts === 1) {
        // The cloud committed activation but the response never reached the venue.
        response.destroy();
        cloudDidActivate();
        return;
      }
      result = {
        eventId: 'cloud-event', revision: body.revision,
        queue: [
          { matchId: 'match-one', teamNumber: '34', present: true, updatedAt: 12345, extra: 'ignored' },
          { matchId: 'match-one', teamNumber: '12', present: true, updatedAt: 12345 },
          { matchId: 'missing', teamNumber: '34', present: true, updatedAt: 12345 },
        ],
      };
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

  assert.equal((await call('/status', { role: 'Announcer' })).status, 403);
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
  assert.ok(!JSON.stringify(outbound.at(-1)).includes('Private cue choice'));
  assert.deepEqual(online.checkIns, [{ matchId: 'match-one', teamNumber: '34', present: true, updatedAt: 12345 }]);
  assert.equal(database.read().revision, renumbered.revision);
  assert.equal(database.read().state.matches[0].status, 'scheduled');
  assert.equal(broadcasts.length, 1);

  const renamed = database.write({
    state: { ...renumbered.state, event: { ...renumbered.state.event, name: 'Updated Invitational' } },
    baseRevision: renumbered.revision, clientId: 'scorekeeper',
  });
  const update = await waitFor(() => outbound.find(entry => entry.path === '/api/bridge/sync'));
  assert.equal(update.body.revision, renamed.revision);
  assert.equal(update.body.plan.event.name, 'Updated Invitational');

  const disconnect = () => call('/disconnect', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal((await disconnect()).status, 409);
  database.renewGeneration();
  const stale = await (await call('/status')).json();
  assert.equal(stale.status, 'needs-attention');
  assert.deepEqual(stale.checkIns, []);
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
