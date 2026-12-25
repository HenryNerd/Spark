import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCloudServer } from '../cloud/server.mjs';
import { saveTeam } from '../src/roster-state.mjs';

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
      matches: [{ id: 'm1', name: 'Robot Round 1', type: 'Robot Round', time: '9:00 AM', teamA: '123', teamB: '456', fieldId: 'blue' }],
      breaks: [],
    };
    await json(cloudUrl, '/api/event', { method: 'PUT', cookie: organizer,
      payload: { draftRevision: draft.draftRevision, plan } });
    const { data: { code } } = await json(cloudUrl, '/api/setup-code', { method: 'POST', cookie: organizer, payload: {} });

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
    assert.equal(connection.snapshot.state.setup, undefined);
    assert.equal((await fetch(connection.eventUrl)).status, 200, 'Volunteer link serves the sign-in shell');

    const online = () => json(venue.url, '/api/cloud/status', { cookie: keeper }).then(result => result.data);
    await until(online, result => result.status === 'online', 'cloud activation');
    await json(cloudUrl, '/api/event', { method: 'PUT', cookie: organizer,
      payload: { draftRevision: draft.draftRevision + 1, plan }, status: 409 });

    async function enroll(cookie, email, role) {
      const invite = await json(cloudUrl, '/api/invites', { method: 'POST', cookie, payload: { email, role }, status: 201 });
      return (await json(cloudUrl, '/api/invites/accept', { method: 'POST',
        payload: { token: invite.data.token, password: testPassword } })).cookie;
    }

    const cloudKeeper = await enroll(organizer, 'desk@example.test', 'scorekeeper');
    const lead = await enroll(cloudKeeper, 'lead@example.test', 'queueLead');
    await json(cloudUrl, '/api/invites', { method: 'POST', cookie: lead, status: 403,
      payload: { email: 'other@example.test', role: 'queueLead' } });
    const queuer = await enroll(lead, 'queuer@example.test', 'queuer');
    const view = () => json(cloudUrl, '/api/event', { cookie: queuer }).then(result => result.data);
    assert.equal((await view()).plan.teams[0].number, '123');
    await json(cloudUrl, '/api/queue', { method: 'PUT', cookie: queuer,
      payload: { matchId: 'm1', teamNumber: '123', present: true } });
    await until(online, result => result.checkIns.some(item => item.teamNumber === '123'), 'queue check-in delivery');
    const { data: before } = await json(venue.url, '/api/state', { cookie: keeper });
    assert.equal(before.revision, connection.snapshot.revision, 'Queue status does not mutate the event revision');

    await stopCloud();
    const state = saveTeam(before.state, { number: '321', name: 'Gearcats' }, '123');
    const { data: updated } = await json(venue.url, '/api/events', { method: 'POST', cookie: keeper,
      payload: { state, generation: before.generation, baseRevision: before.revision, clientId: 'handoff-test', operationId: randomUUID() } });
    assert.equal(updated.state.matches[0].teamA, '321');
    assert.equal((await online()).checkIns.length, 0, 'Desk excludes a check-in for the previous lineup');
    await startCloud();
    const synced = await until(view, result => result.plan.teams[0].number === '321', 'renumbering to sync after restart');
    assert.equal(synced.plan.matches[0].teamA, '321');
    assert.equal(synced.queue.length, 0);

    await venue.stop();
    venue = null;
    assert.equal((await view()).plan.matches[0].teamA, '321', 'Volunteer browser can read the cloud copy with the venue server stopped');
  } finally {
    await venue?.stop();
    await stopCloud();
    await rm(directory, { recursive: true, force: true });
  }
});
