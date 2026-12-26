import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCloudServer } from '../cloud/server.mjs';
import { saveTeam } from '../src/roster-state.mjs';
import { currentMatch, loadMatch, matchReadyBlockers, readyMatch, startMatch } from '../src/event-state.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const organizerEmail = 'organizer@example.test';
const testPassword = 'Example staff login 2027';

async function json(url, path, { method = 'GET', cookie, headers = {}, payload, status = 200 } = {}) {
  const response = await fetch(url + path, {
    method,
    headers: { ...(cookie && { cookie }), ...(payload && { 'content-type': 'application/json' }), ...headers },
    body: payload && JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  });
  const data = await response.json();
  assert.equal(response.status, status, JSON.stringify(data));
  return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function until(read, predicate, description) {
  const deadline = Date.now() + 18_000;
  let last;
  do {
    last = await read();
    if (predicate(last)) return last;
    await delay(80);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${description}: ${JSON.stringify(last)}`);
}

async function startVenue(path) {
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DB_PATH: path };
  delete env.SPARK_IMPORT_PATH;
  delete env.SPARK_RESTORE_GENERATION;
  const child = spawn(process.execPath, ['server.mjs'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = new Promise(resolve => child.once('exit', resolve));
  let log = '';
  child.stdout.on('data', chunk => { log += chunk; });
  child.stderr.on('data', chunk => { log += chunk; });
  const stop = async () => { child.kill('SIGTERM'); await exited; };
  try {
    const url = await until(() => log.match(/running on http:\/\/localhost:(\d+)/)?.[1], Boolean, 'venue server startup');
    return { url: `http://127.0.0.1:${url}`, stop };
  } catch (error) { await stop(); throw error; }
}

test('organizer hands a draft to Spark and delegates queue access while Spark owns event edits', { timeout: 48_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-cloud-handoff-'));
  const cloudPath = join(directory, 'cloud.sqlite');
  let cloud, venue, port = 0;
  async function startCloud() {
    const server = await createCloudServer({ dbPath: cloudPath, organizerEmail, organizerPassword: testPassword });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    port = server.address().port;
    cloud = server;
    return `http://127.0.0.1:${port}`;
  }
  async function stopCloud() {
    if (!cloud) return;
    const server = cloud;
    cloud = null;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
  try {
    const cloudUrl = await startCloud();
    const { cookie: organizer } = await json(cloudUrl, '/api/login', { method: 'POST',
      payload: { email: organizerEmail, password: testPassword } });
    await json(cloudUrl, '/api/event', { status: 401 });
    const { data: draft } = await json(cloudUrl, '/api/event', { cookie: organizer });
    const plan = {
      event: { name: 'Robot Rally', date: '2027-01-17', timeZone: 'America/Chicago', matchLength: 150 },
      fields: [{ id: 'blue', name: 'Blue', color: '#2860cc' }],
      teams: [{ number: '123', name: 'Gearcats' }, { number: '456', name: 'Robo Owls' }],
      matches: [{ id: 'm1', name: 'Robot Round 1', type: 'Robot Round', time: '9:00 AM', teamA: '123', teamB: 'TBD', fieldId: 'blue' }],
      breaks: [],
    };
    await json(cloudUrl, '/api/event', { method: 'PUT', cookie: organizer,
      payload: { draftRevision: draft.draftRevision, plan } });
    const eventPath = '/api/events/' + draft.eventId;
    const imported = await json(cloudUrl, eventPath + '/import-csv', { method: 'POST', cookie: organizer,
      payload: { kind: 'schedule', csv: 'Practice 1,Practice,10:00 AM,Blue,tbd,TBD', draftRevision: draft.draftRevision + 1 } });
    assert.deepEqual(imported.data.plan.matches.slice(1).map(match => [match.teamA, match.teamB]), [['TBD', 'TBD']]);
    const { data: { code } } = await json(cloudUrl, '/api/setup-code', { method: 'POST', cookie: organizer, payload: {} });
    const legacy = await json(cloudUrl, '/api/bridge/claim', { method: 'POST', status: 409,
      payload: { code, credential: randomBytes(32).toString('base64url') } });
    assert.match(legacy.data.error, /update local spark/i);
    assert.equal((await json(cloudUrl, '/api/event', { cookie: organizer })).data.phase, 'draft');

    venue = await startVenue(join(directory, 'venue.sqlite'));
    const { cookie: keeper } = await json(venue.url, '/api/auth/setup', {
      method: 'POST', payload: { name: 'Casey S' }, status: 201,
    });
    const { data: base } = await json(venue.url, '/api/state', { cookie: keeper });
    const { data: connection } = await json(venue.url, '/api/cloud/setup', {
      method: 'POST', cookie: keeper, headers: { 'if-match': `"${base.revision}"`, 'x-spark-generation': base.generation },
      payload: { cloudUrl, setupCode: code },
    });
    assert.equal(connection.snapshot.state.event.name, 'Robot Rally');
    assert.equal(connection.snapshot.state.matches[0].status, 'scheduled');
    assert.equal(connection.snapshot.state.matches[0].teamB, 'TBD');
    assert.equal(connection.snapshot.state.matches[1].teamA, 'TBD');
    const staged = loadMatch(connection.snapshot.state, 'm1', 'blue');
    assert.match(matchReadyBlockers(staged, 'blue').join(' '), /TBD/);
    assert.equal(connection.snapshot.state.setup, undefined);
    assert.equal((await fetch(connection.eventUrl)).status, 200, 'Volunteer link serves the sign-in shell');

    const online = () => json(venue.url, '/api/cloud/status', { cookie: keeper }).then(result => result.data);
    await until(online, result => result.status === 'online', 'cloud activation');
    await json(cloudUrl, '/api/event', { method: 'PUT', cookie: organizer,
      payload: { draftRevision: draft.draftRevision + 1, plan }, status: 409 });

    async function enroll(cookie, email, role, assignment = {}) {
      const invite = await json(cloudUrl, '/api/invites', { method: 'POST', cookie, payload: { email, role, ...assignment }, status: 201 });
      return (await json(cloudUrl, '/api/invites/accept', { method: 'POST',
        payload: { token: invite.data.token, password: testPassword } })).cookie;
    }

    const cloudKeeper = await enroll(organizer, 'desk@example.test', 'scorekeeper');
    const lead = await enroll(cloudKeeper, 'lead@example.test', 'queueLead');
    await json(cloudUrl, '/api/invites', { method: 'POST', cookie: lead, status: 403,
      payload: { email: 'other@example.test', role: 'queueLead' } });
    const queuer = await enroll(lead, 'queuer@example.test', 'queuer', { firstName: 'Casey', fieldId: 'blue' });
    const view = () => json(cloudUrl, '/api/event', { cookie: queuer }).then(result => result.data);
    const beforeQueue = await view();
    assert.equal(beforeQueue.plan.teams[0].number, '123');
    assert.deepEqual(beforeQueue.assignment, { firstName: 'Casey', fieldId: 'blue' });
    assert.equal((await online()).queueSupported, true);
    const deskQueue = payload => json(venue.url, '/api/cloud/queue', {
      method: 'POST', cookie: keeper, payload,
    }).then(result => result.data);
    const queued = await deskQueue({ kind: 'stage', matchId: 'm1', stage: 'queuing', ifStage: 'soon' });
    assert.ok(queued.queueStages.some(item => item.matchId === 'm1' && item.stage === 'queuing'));
    assert.ok((await view()).queueStages.some(item => item.matchId === 'm1' && item.stage === 'queuing'));
    await json(cloudUrl, eventPath + '/queue-task', { method: 'PUT', cookie: queuer,
      payload: { matchId: 'm1', teamNumber: '123', status: 'on-the-way' } });
    await until(online, result => result.queueTasks.some(item => item.teamNumber === '123' && item.status === 'on-the-way'),
      'field-scoped volunteer task status');
    await json(venue.url, '/api/cloud/queue', { method: 'POST', cookie: keeper, status: 409,
      payload: { kind: 'stage', matchId: 'm1', stage: 'on-field', ifStage: 'queuing' } });
    await json(cloudUrl, '/api/queue', { method: 'PUT', cookie: queuer, status: 409,
      payload: { matchId: 'm1', teamNumber: 'TBD', present: true } });
    await json(cloudUrl, '/api/queue', { method: 'PUT', cookie: queuer,
      payload: { matchId: 'm1', teamNumber: '123', present: true } });
    await until(online, result => result.checkIns.some(item => item.teamNumber === '123'), 'queue check-in delivery');
    const { data: before } = await json(venue.url, '/api/state', { cookie: keeper });
    assert.equal(before.revision, connection.snapshot.revision, 'Queue status does not mutate the event revision');

    await stopCloud();
    const state = saveTeam(before.state, { number: '321', name: 'Gearcats' }, '123');
    state.matches = state.matches.map(match => match.id === 'm1' ? { ...match, teamB: '456', wildcardB: true } : match);
    const { data: updated } = await json(venue.url, '/api/events', { method: 'POST', cookie: keeper,
      payload: { state, generation: before.generation, baseRevision: before.revision, clientId: 'handoff-test', operationId: randomUUID() } });
    assert.equal(updated.state.matches[0].teamA, '321');
    assert.equal((await online()).checkIns.length, 0, 'Desk excludes a check-in for the previous lineup');
    await startCloud();
    const synced = await until(view, result => result.plan.teams[0].number === '321', 'renumbering to sync after restart');
    assert.equal(synced.plan.matches[0].teamA, '321');
    assert.equal(synced.plan.matches[0].teamB, '456');
    assert.equal(synced.plan.matches[0].wildcardB, true);
    assert.equal(synced.queue.length, 0);
    assert.equal(synced.queueStages.length, 0, 'A changed lineup clears the old queue stage');

    let live = updated;
    for (const transition of [
      state => loadMatch(state, 'm1', 'blue'),
      state => currentMatch(state, 'blue'),
      state => readyMatch(state, 'blue'),
      state => startMatch(state, 'blue')
    ]) {
      const state = transition(live.state);
      assert.notEqual(state, live.state, 'The local match transition is available');
      ({ data: live } = await json(venue.url, '/api/events', { method: 'POST', cookie: keeper,
        payload: { state, generation: live.generation, baseRevision: live.revision, clientId: 'handoff-test', operationId: randomUUID() } }));
    }
    const fieldView = await until(view, result => result.liveFields.some(item =>
      item.fieldId === 'blue' && item.matchId === 'm1' && ['running', 'countdown'].includes(item.status)),
    'read-only live field telemetry');
    assert.ok(Number.isFinite(fieldView.liveFields.find(item => item.fieldId === 'blue').deadlineAt));

    await venue.stop();
    venue = null;
    assert.equal((await view()).plan.matches[0].teamA, '321', 'Volunteer browser can read the cloud copy with the venue server stopped');
  } finally {
    await venue?.stop();
    await stopCloud();
    await rm(directory, { recursive: true, force: true });
  }
});

test('two venue servers share one cloud site while sync, queues, and volunteer roles stay scoped', { timeout: 45_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-cloud-multiple-'));
  const venues = [];
  let cloud;
  t.after(async () => {
    await Promise.all(venues.map(venue => venue.stop()));
    if (cloud?.listening) {
      await new Promise((resolve, reject) => cloud.close(error => error ? reject(error) : resolve()));
    }
    await rm(directory, { recursive: true, force: true });
  });
  cloud = await createCloudServer({
    dbPath: join(directory, 'cloud.sqlite'), organizerEmail, organizerPassword: testPassword,
  });
  await new Promise((resolve, reject) => {
    cloud.once('error', reject);
    cloud.listen(0, '127.0.0.1', resolve);
  });
  const cloudUrl = `http://127.0.0.1:${cloud.address().port}`;
  const { cookie: organizer } = await json(cloudUrl, '/api/login', {
    method: 'POST', payload: { email: organizerEmail, password: testPassword },
  });
  const { data: index } = await json(cloudUrl, '/api/events', { cookie: organizer });
  const [initialEvent] = index.events;
  const { data: secondEvent } = await json(cloudUrl, '/api/events', {
    method: 'POST', cookie: organizer, payload: { name: 'West Qualifier' }, status: 201,
  });
  assert.notEqual(initialEvent.eventId, secondEvent.eventId);

  async function venueFor(eventId, name, teamName) {
    const route = `/api/events/${eventId}`;
    const { data: draft } = await json(cloudUrl, route + '/event', { cookie: organizer });
    const plan = {
      event: { name, date: '2027-01-17', timeZone: 'America/Chicago', matchLength: 150 },
      fields: [{ id: 'blue', name: 'Blue', color: '#2860cc' }],
      teams: [{ number: '101', name: teamName }, { number: '102', name: 'Gearcats' }],
      matches: [{ id: 'm1', name: 'Robot Round 1', type: 'Robot Round', time: '9:00 AM', teamA: '101', teamB: '102', fieldId: 'blue' }],
      breaks: [],
    };
    await json(cloudUrl, route + '/event', {
      method: 'PUT', cookie: organizer, payload: { draftRevision: draft.draftRevision, plan },
    });
    const { data: { code } } = await json(cloudUrl, route + '/setup-code', {
      method: 'POST', cookie: organizer, payload: {},
    });
    const venue = await startVenue(join(directory, eventId + '.sqlite'));
    venues.push(venue);
    const { cookie } = await json(venue.url, '/api/auth/setup', {
      method: 'POST', payload: { name: 'Casey S' }, status: 201,
    });
    const { data: base } = await json(venue.url, '/api/state', { cookie });
    const { data: connection } = await json(venue.url, '/api/cloud/setup', {
      method: 'POST', cookie, headers: { 'if-match': `"${base.revision}"`, 'x-spark-generation': base.generation },
      payload: { cloudUrl, setupCode: code },
    });
    assert.equal(connection.snapshot.state.event.name, name);
    assert.equal(new URL(connection.eventUrl).pathname, `/event/${eventId}`);
    const status = () => json(venue.url, '/api/cloud/status', { cookie }).then(result => result.data);
    await until(status, result => result.status === 'online', `${name} activation`);
    return { ...venue, cookie, route, status, snapshot: connection.snapshot };
  }

  const [east, west] = await Promise.all([
    venueFor(initialEvent.eventId, 'East Qualifier', 'East Owls'),
    venueFor(secondEvent.eventId, 'West Qualifier', 'West Owls'),
  ]);
  const email = 'shared-volunteer@example.test';
  async function invite(venue, role) {
    const { data: { token } } = await json(cloudUrl, venue.route + '/invites', {
      method: 'POST', cookie: organizer, payload: { email, role }, status: 201,
    });
    return json(cloudUrl, '/api/invites/accept', {
      method: 'POST', payload: { token, password: testPassword },
    });
  }

  const { cookie: eastSession, data: eastAccount } = await invite(east, 'queuer');
  assert.equal(eastAccount.eventId, initialEvent.eventId);
  const { data: eastOnly } = await json(cloudUrl, '/api/events', { cookie: eastSession });
  assert.deepEqual(eastOnly.events.map(event => event.eventId), [initialEvent.eventId]);
  await json(cloudUrl, west.route + '/event', { cookie: eastSession, status: 404 });

  const { cookie: both, data: westAccount } = await invite(west, 'volunteer');
  assert.equal(westAccount.user.id, eastAccount.user.id);
  const { data: assignments } = await json(cloudUrl, '/api/events', { cookie: both });
  assert.deepEqual(new Map(assignments.events.map(event => [event.eventId, event.role])),
    new Map([[initialEvent.eventId, 'queuer'], [secondEvent.eventId, 'volunteer']]));
  const checkIn = { matchId: 'm1', teamNumber: '101', present: true };
  await json(cloudUrl, west.route + '/queue', { method: 'PUT', cookie: both, payload: checkIn, status: 403 });
  await json(cloudUrl, east.route + '/queue', { method: 'PUT', cookie: both, payload: checkIn });
  await until(east.status, result => result.checkIns.length === 1, 'East queue status');
  assert.deepEqual((await west.status()).checkIns, []);
  assert.equal((await json(cloudUrl, west.route + '/event', { cookie: both })).data.queue.length, 0);

  const base = west.snapshot;
  const state = saveTeam(base.state, { number: '201', name: 'West Owls' }, '101');
  await json(west.url, '/api/events', { method: 'POST', cookie: west.cookie,
    payload: { state, generation: base.generation, baseRevision: base.revision, clientId: 'west-test', operationId: randomUUID() } });
  const cloudEvent = venue => json(cloudUrl, venue.route + '/event', { cookie: both }).then(result => result.data);
  await until(() => cloudEvent(west), result => result.plan.matches[0].teamA === '201', 'West roster sync');
  const eastView = await cloudEvent(east);
  assert.equal(eastView.plan.matches[0].teamA, '101');
  assert.equal(eastView.plan.teams[0].name, 'East Owls');
  assert.equal(eastView.queue.length, 1);

  await json(cloudUrl, east.route + '/volunteers/' + eastAccount.user.id, { method: 'DELETE', cookie: organizer });
  await json(cloudUrl, east.route + '/event', { cookie: both, status: 404 });
  const { data: westOnly } = await json(cloudUrl, '/api/events', { cookie: both });
  assert.deepEqual(westOnly.events.map(event => event.eventId), [secondEvent.eventId]);
  assert.equal((await cloudEvent(west)).plan.event.name, 'West Qualifier');
});
