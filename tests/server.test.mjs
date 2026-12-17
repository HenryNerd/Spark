import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { abortMatch, currentMatch, freshEvent, loadMatch, readyMatch, setBreakStatus, startMatch } from '../src/event-state.mjs';
import { saveTeam } from '../src/roster-state.mjs';
import { DatabaseSync } from 'node:sqlite';
import { EventDatabase } from '../database.mjs';
import { MAX_EVENT_IMAGE_BYTES } from '../src/image-state.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const savedCookies = new Map();

async function start(path, companionToken = '', { setup = true, restoreGeneration = false, clockFile } = {}) {
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DB_PATH: path };
  delete env.SPARK_IMPORT_PATH;
  if (restoreGeneration) env.SPARK_RESTORE_GENERATION = '1';
  else delete env.SPARK_RESTORE_GENERATION;
  env.SPARK_COMPANION_TOKEN = companionToken;
  const clock = clockFile ? ['--import', `data:text/javascript,${encodeURIComponent(
    `import { readFileSync } from 'node:fs'; Date.now = () => Number(readFileSync(${JSON.stringify(clockFile)}, 'utf8'));`
  )}`] : [];
  const child = spawn(process.execPath, [...clock, 'server.mjs'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const exited = new Promise(resolve => child.once('exit', resolve));
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`Server did not start: ${output}`)); }, 5000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(`Server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const ready = output.match(/running on (http:\/\/localhost:\d+)/);
      if (ready) { clearTimeout(timeout); resolve(ready[1]); }
    });
  });
  let cookie = savedCookies.get(path);
  if (!cookie && setup) {
    const signedIn = await fetch(`${url}/api/auth/setup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Henry V' }) });
    assert.ok(signedIn.ok);
    cookie = signedIn.headers.get('set-cookie').split(';')[0];
    savedCookies.set(path, cookie);
  }
  return { url, cookie, stop: async () => { child.kill('SIGTERM'); await exited; } };
}

const signIn = (server, code) => fetch(`${server.url}/api/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code })
});
const readSnapshot = (server, cookie = '') => fetch(`${server.url}/api/state`, { headers: { cookie } }).then(response => response.json());
async function writeEvent(server, route, payload, cookie = server.cookie) {
  const { generation, revision } = await readSnapshot(server);
  const readiness = route === '/api/announcer-ready' ? { baseRevision: revision } : {};
  return fetch(server.url + route, { method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ clientId: 'test-desk', generation, operationId: randomUUID(), ...readiness, ...payload }) });
}

async function uploadEventFile(server, route, body, revision) {
  const { generation } = await readSnapshot(server);
  return fetch(server.url + route, { method: 'POST', headers: { cookie: server.cookie, 'if-match': `"${revision}"`,
    'x-spark-generation': generation, 'x-spark-client': 'test-desk', 'x-spark-operation': randomUUID() }, body });
}

function setClock(path, now) {
  writeFileSync(path + '.tmp', String(now));
  renameSync(path + '.tmp', path);
}
const writeSnapshot = ({ url, cookie }, base, state) => fetch(`${url}/api/events`, {
  method: 'POST', headers: { 'content-type': 'application/json', cookie },
  body: JSON.stringify({ generation: base.generation, baseRevision: base.revision, state, clientId: 'access-test', operationId: randomUUID() })
});

test('Companion API is disabled unless a token is configured', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-companion-disabled-'));
  let server;
  try {
    server = await start(join(dir, 'event.sqlite'));
    assert.equal((await fetch(`${server.url}/api/companion/v1/status`)).status, 404);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('Scorekeepers can round-trip event files without replacing accounts or importing active timers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-event-files-'));
  let server;
  try {
    server = await start(join(dir, 'event.sqlite'));
    const state = freshEvent();
    state.event.name = 'Round Trip';
    state.event.startCountdown = 0;
    state.teams = [{ number: '1', name: 'Team One' }];
    state.fields = [{ id: 'blue', name: 'Blue', color: '#2860cc', status: 'empty' }];
    const get = route => fetch(server.url + route, { headers: { cookie: server.cookie } });
    const save = (state, baseRevision) => writeEvent(server, '/api/events', { clientId: 'test', baseRevision, state });
    const upload = (route, body, revision) => uploadEventFile(server, route, body, revision);
    const dbRoute = '/api/event-files/database';
    const configRoute = '/api/event-files/config';
    for (const [key, color] of [['seasonLogo', 'blue'], ['awardsLogo', 'red']]) {
      const image = `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1" fill="${color}"/></svg>`;
      const uploaded = await fetch(server.url + '/api/event-logos', {
        method: 'POST', headers: { cookie: server.cookie, 'content-type': 'image/svg+xml' }, body: image
      });
      assert.equal(uploaded.status, 201);
      state.event[key] = (await uploaded.json()).url;
    }
    assert.ok((await save(state, 0)).ok);
    for (const route of [dbRoute, configRoute]) {
      assert.equal((await fetch(server.url + route)).status, 403);
      assert.equal((await fetch(server.url + route, { method: 'POST', body: '{}' })).status, 403);
    }
    const databaseDownload = await get(dbRoute);
    assert.match(databaseDownload.headers.get('content-disposition'), /Round-Trip\.sqlite/);
    const databaseBytes = Buffer.from(await databaseDownload.arrayBuffer());
    const copyPath = join(dir, 'downloaded.sqlite');
    writeFileSync(copyPath, databaseBytes);
    const copy = new DatabaseSync(copyPath, { readOnly: true });
    try {
      assert.equal(copy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'volunteers'").get(), undefined);
      assert.equal(JSON.parse(copy.prepare('SELECT state_json FROM event_state').get().state_json).event.name, 'Round Trip');
    } finally { copy.close(); }

    const configDownload = await get(configRoute);
    assert.match(configDownload.headers.get('content-disposition'), /Round-Trip-config\.json/);
    const config = await configDownload.json();
    assert.equal(config.teams, undefined);
    assert.equal(config.event.seasonLogo, state.event.seasonLogo);
    assert.equal(config.event.awardsLogo, state.event.awardsLogo);
    config.event.name = 'Updated settings';
    config.event.awardsLogo = '';
    config.fields[0].name = 'Renamed field';
    assert.equal((await upload(configRoute, JSON.stringify(config), 0)).status, 409);
    assert.equal((await upload(configRoute, '{invalid', 1)).status, 400);
    for (const matchLength of [29, 600.5, 601, '30']) {
      assert.equal((await upload(configRoute, JSON.stringify({ ...config, event: { ...config.event, matchLength } }), 1)).status, 400);
    }
    assert.equal((await upload(dbRoute, 'not SQLite', 1)).status, 400);
    assert.ok((await upload(configRoute, JSON.stringify(config), 1)).ok);
    const updated = await (await get('/api/state')).json();
    assert.equal(updated.state.event.name, 'Updated settings');
    assert.equal(updated.state.event.seasonLogo, state.event.seasonLogo);
    assert.equal(updated.state.event.awardsLogo, '');
    assert.equal(updated.state.fields[0].name, 'Renamed field');
    assert.deepEqual(updated.state.teams, state.teams);
    assert.ok((await upload(dbRoute, databaseBytes, updated.revision)).ok);
    const restored = await (await get('/api/state')).json();
    assert.notEqual(restored.generation, updated.generation);
    const stale = await writeEvent(server, '/api/events', { generation: updated.generation, baseRevision: restored.revision, state: updated.state });
    assert.equal(stale.status, 409);
    assert.equal(restored.state.event.name, 'Round Trip');
    assert.equal(restored.state.event.awardsLogo, state.event.awardsLogo);
    assert.equal(restored.state.fields[0].name, 'Blue');
    assert.ok((await get('/api/volunteers')).ok);

    const planned = { ...restored.state, matches: [{ id: 'm1', name: 'Practice', status: 'scheduled', type: 'Practice' }] };
    const loaded = loadMatch(planned, 'm1', 'blue');
    const hidden = await (await save(loaded, restored.revision)).json();
    assert.equal((await save(readyMatch(loaded, 'blue'), hidden.revision)).status, 409);
    const selected = await (await save(currentMatch(loaded, 'blue'), hidden.revision)).json();
    const staged = await (await save(readyMatch(selected.state, 'blue'), selected.revision)).json();
    const live = await (await save(startMatch(staged.state, 'blue'), staged.revision)).json();
    assert.equal(live.state.fields[0].status, 'running');
    assert.equal((await upload(dbRoute, databaseBytes, live.revision)).status, 409);
    const duringMatch = Buffer.from(await (await get(dbRoute)).arrayBuffer());
    const stopped = await (await save(abortMatch(live.state, 'blue'), live.revision)).json();
    assert.ok((await upload(dbRoute, duringMatch, stopped.revision)).ok);
    const fromRunningBackup = await (await get('/api/state')).json();
    assert.equal(fromRunningBackup.state.fields[0].status, 'stopped');
    assert.equal(fromRunningBackup.state.fields[0].startAt, null);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('browser starts are stamped once and use the captured duration through restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-server-timing-'));
  const path = join(dir, 'event.sqlite');
  const clockFile = join(dir, 'clock.txt');
  let server;
  try {
    setClock(clockFile, Date.UTC(2026, 2, 1, 16));
    server = await start(path, '', { clockFile });
    const read = async route => (await fetch(server.url + route)).json();
    const post = (state, baseRevision) => writeEvent(server, '/api/events', { clientId: 'desk', state, baseRevision });
    const expectField = async expected => {
      for (let i = 0; i < 40; i++) {
        const snapshot = await read('/api/state');
        if (snapshot.state.fields[0].status === expected) return snapshot;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`Field did not enter ${expected}`);
    };
    const state = freshEvent();
    state.event = { ...state.event, startCountdown: 1, matchLength: 30 };
    state.fields = [{ id: 'field', name: 'Blue', currentMatch: 'match', status: 'ready' }];
    state.matches = [{ id: 'match', name: 'Practice', status: 'ready' }];
    assert.equal((await post(state, 0)).status, 200);
    const before = await read('/api/clock');
    state.fields[0] = { ...state.fields[0], status: 'countdown', countdownUntil: 1 };
    state.matches[0].status = 'loaded';
    const results = await Promise.all([post(state, 1), post(state, 1)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
    const stamped = await results.find(response => response.ok).json();
    const deadline = stamped.state.fields[0].countdownUntil;
    assert.equal(stamped.state.event.timeZone, before.timeZone);
    assert.equal(stamped.sentAt, before.time);
    assert.equal(deadline, stamped.sentAt + 1000);
    const longer = { ...stamped.state, event: { ...stamped.state.event, matchLength: 600 } };
    assert.equal((await post(longer, stamped.revision)).status, 200);
    setClock(clockFile, deadline + 500);
    const running = await expectField('running');
    assert.equal(running.state.fields[0].startAt, deadline);
    assert.equal(running.state.fields[0].runDuration, 30);
    const oldClientState = structuredClone(running.state);
    oldClientState.fields[0].status = 'loaded';
    oldClientState.matches[0].status = 'done';
    assert.equal((await post(oldClientState, running.revision)).status, 409);
    await server.stop();
    server = null;
    setClock(clockFile, deadline + 30_000);
    server = await start(path, '', { clockFile });
    for (let i = 0; i < 40; i++) {
      if ((await read('/api/state')).state.matches[0].status === 'done') break;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal((await read('/api/state')).state.matches[0].status, 'done');
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('Scorekeepers can manage Companion credentials outside public event state', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-companion-settings-'));
  const path = join(dir, 'event.sqlite');
  let server;
  const settingsPath = '/api/companion/settings';
  const tokenPath = `${settingsPath}/token`;
  const get = (route, cookie = server.cookie) => fetch(server.url + route, { headers: { cookie } });
  const send = (route, body, method = 'POST', cookie = server.cookie) => fetch(server.url + route, {
    method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body)
  });
  const patch = body => send(settingsPath, body, 'PATCH');
  const companionStatus = token => fetch(`${server.url}/api/companion/v1/status`, {
    headers: { authorization: `Bearer ${token}` }
  });
  try {
    server = await start(path);
    assert.deepEqual(await (await get(settingsPath)).json(), { enabled: false, urlOverride: null, usesEnvironmentToken: false });
    assert.equal((await get(tokenPath)).status, 409);
    const event = await writeEvent(server, '/api/events', { state: freshEvent(), clientId: 'test', baseRevision: 0 });
    const original = await event.json();
    assert.equal(event.status, 200);
    const added = await send('/api/volunteers', { name: 'Alex A', role: 'Announcer' });
    assert.equal(added.status, 201);
    const { user: { code } } = await added.json();
    const signedIn = await send('/api/auth/login', { code });
    assert.equal(signedIn.status, 200);
    const announcer = signedIn.headers.get('set-cookie').split(';')[0];
    for (const cookie of ['', announcer]) {
      for (const route of [settingsPath, tokenPath]) {
        const blocked = await get(route, cookie);
        assert.equal(blocked.status, 403);
        assert.equal(blocked.headers.get('cache-control'), 'no-store');
      }
      assert.equal((await send(settingsPath, { action: 'enable' }, 'PATCH', cookie)).status, 403);
    }
    assert.equal((await patch({ urlOverride: 'https://operator:password@spark.example/' })).status, 400);
    const updatedUrl = await patch({ urlOverride: ' https://spark.example/event/ ' });
    assert.equal((await updatedUrl.json()).urlOverride, 'https://spark.example/event');

    const enabled = await patch({ action: 'enable' });
    assert.deepEqual(await enabled.json(), { enabled: true, urlOverride: 'https://spark.example/event', usesEnvironmentToken: false });
    const reveal = await get(tokenPath);
    assert.equal(reveal.headers.get('cache-control'), 'no-store');
    const { token } = await reveal.json();
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal((await companionStatus(token)).status, 200);
    await patch({ action: 'enable' });
    assert.equal((await (await get(tokenPath)).json()).token, token);
    assert.equal((await (await get('/api/state', '')).json()).revision, original.revision);
    const live = await fetch(`${server.url}/api/events`, { signal: AbortSignal.timeout(2000) });
    const reader = live.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      let frames = '';
      while (!/data: .*\n\n/.test(frames)) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        frames += value;
      }
      const snapshot = JSON.parse(/^data: (.+)$/m.exec(frames)[1]);
      assert.equal(snapshot.revision, original.revision);
      assert.ok(!frames.includes(token));
    } finally { await reader.cancel(); }
    assert.equal((await get(tokenPath, announcer)).status, 403);

    const rotated = await patch({ action: 'rotate' });
    assert.equal(rotated.status, 200);
    const { token: replacement } = await (await get(tokenPath)).json();
    assert.notEqual(replacement, token);
    assert.equal((await companionStatus(token)).status, 401);
    assert.equal((await companionStatus(replacement)).status, 200);
    await server.stop(); server = null;
    server = await start(path);
    assert.equal((await (await get(tokenPath)).json()).token, replacement);
    assert.equal((await companionStatus(replacement)).status, 200);
    assert.equal((await (await get(settingsPath)).json()).urlOverride, 'https://spark.example/event');
    assert.equal((await (await patch({ urlOverride: '' })).json()).urlOverride, null);
    assert.equal((await (await patch({ action: 'disable' })).json()).enabled, false);
    assert.equal((await get(tokenPath)).status, 409);
    assert.equal((await companionStatus(replacement)).status, 404);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('an explicit disable overrides an environment token across restarts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-companion-env-'));
  const path = join(dir, 'event.sqlite');
  const token = 'legacy-companion-test-token-not-for-production';
  const settingsPath = '/api/companion/settings';
  let server;
  const get = route => fetch(server.url + route, { headers: { cookie: server.cookie } });
  const patch = body => fetch(server.url + settingsPath, {
    method: 'PATCH',
    headers: { cookie: server.cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  try {
    server = await start(path, token);
    assert.deepEqual(await (await get(settingsPath)).json(), { enabled: true, urlOverride: null, usesEnvironmentToken: true });
    assert.equal((await (await patch({ urlOverride: 'http://spark.local:4173' })).json()).usesEnvironmentToken, true);
    assert.equal((await (await get(`${settingsPath}/token`)).json()).token, token);
    assert.equal((await (await patch({ action: 'disable' })).json()).enabled, false);
    await server.stop(); server = null;
    server = await start(path, token);
    assert.deepEqual(await (await get(settingsPath)).json(), { enabled: false, urlOverride: 'http://spark.local:4173', usesEnvironmentToken: false });
    assert.equal((await get(`${settingsPath}/token`)).status, 409);
    const check = await fetch(`${server.url}/api/companion/v1/status`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(check.status, 404);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('Companion controls reuse match rules and persist through the shared event API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-companion-'));
  const token = 'companion-test-token-not-for-production';
  let server;
  try {
    server = await start(join(dir, 'event.sqlite'), token);
    const base = `${server.url}/api/companion/v1`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const post = (path, body = {}) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await fetch(`${base}/status`, { headers: { cookie: server.cookie } })).status, 401);
    assert.equal((await fetch(`${base}/status`, { headers })).status, 409);
    assert.equal((await fetch(`${server.url}/api/events`, { method: 'POST', headers })).status, 403);

    const state = freshEvent();
    state.event.startCountdown = 30;
    state.fields = [{ id: 'f1', name: 'Field 1', status: 'empty' }, { id: 'f2', name: 'Field 2', status: 'empty' }];
    state.matches = [{ id: 'm1', name: 'Match 1', status: 'scheduled' }, { id: 'm2', name: 'Match 2', status: 'scheduled' }];
    const saved = await writeEvent(server, '/api/events', { state, clientId: 'setup', baseRevision: 0 });
    assert.equal(saved.status, 200);
    assert.equal((await fetch(`${base}/fields/missing`, { headers })).status, 404);
    assert.equal((await fetch(`${base}/fields/f1/ready`, { headers })).status, 405);
    const matches = await (await fetch(`${base}/matches`, { headers })).json();
    assert.deepEqual(matches.matches.map(match => match.id), ['m1', 'm2']);
    assert.equal((await post('/fields/f1/load', { matchId: 'm1' })).status, 200);
    assert.equal((await post('/fields/f2/load', { matchId: 'm2' })).status, 200);
    assert.equal((await post('/fields/f1/up-next')).status, 200);
    assert.equal((await post('/fields/f2/up-next')).status, 409);
    const noDisplay = await post('/fields/f1/ready');
    assert.equal(noDisplay.status, 409);
    assert.deepEqual((await noDisplay.json()).warnings, ['No Field Display is connected.']);
    assert.equal((await post('/fields/f1/start', { acceptWarnings: true })).status, 409);
    assert.equal((await post('/fields/f1/ready', { matchId: 'm2', acceptWarnings: true })).status, 409);
    assert.equal((await post('/fields/f1/ready', { matchId: 'm1', acceptWarnings: true })).status, 200);
    assert.equal((await post('/audience', { mode: 'schedule' })).status, 200);
    assert.equal((await post('/fields/f1/start')).status, 409);
    assert.equal((await post('/fields/f1/start', { acceptWarnings: true })).status, 200);
    const field = await (await fetch(`${base}/fields/f1`, { headers })).json();
    assert.equal(field.status, 'countdown');
    assert.equal(field.displayConnected, false);
    assert.ok(field.remainingSeconds > 0 && field.remainingSeconds <= 30);
    assert.equal((await post('/fields/f2/ready', { acceptWarnings: true })).status, 409);
    assert.equal((await post('/audience', { mode: 'blank' })).status, 409);
    const running = await readSnapshot(server, server.cookie);
    assert.equal(running.state.audience.mode, 'live');
    assert.equal(running.state.audience.scheduleView, false);
    assert.equal((await post('/audience', { mode: 'schedule' })).status, 409);
    running.state.audience.mode = 'schedule';
    running.state.audience.scheduleView = true;
    const directSchedule = await writeEvent(server, '/api/events', { state: running.state, clientId: 'desk', baseRevision: running.revision });
    assert.equal(directSchedule.status, 409);
    assert.equal((await post('/fields/f1/stop')).status, 200);
    assert.equal((await post('/audience', { mode: 'schedule' })).status, 200);
    const blank = await post('/audience', { mode: 'blank' });
    assert.equal(blank.status, 200);
    assert.equal((await blank.json()).audience.mode, 'blank');
    const snapshot = await readSnapshot(server, server.cookie);
    assert.equal(snapshot.clientId, 'companion');
    assert.equal(snapshot.state.fields[0].status, 'stopped');
    assert.equal(snapshot.state.audience.mode, 'blank');
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('HTTP writes persist across server restarts and reject stale browser writes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-http-'));
  const path = join(dir, 'event.sqlite');
  let server;
  try {
    server = await start(path);
    assert.equal((await (await fetch(`${server.url}/api/health`)).json()).storage, 'sqlite');
    const empty = await readSnapshot(server);
    assert.match(empty.generation, /^[a-f\d-]{36}$/);
    assert.deepEqual(empty, { generation: empty.generation, revision: 0, state: null });
    const state = { schema: 3, event: { name: 'Persistence Check' }, fields: [], teams: [{ number: '1', name: 'SQL Team' }], matches: [], awards: [], sounds: {}, audience: { mode: 'blank' } };
    const post = payload => writeEvent(server, '/api/events', payload);
    const saved = await post({ state, clientId: 'desk-a', baseRevision: 0 });
    assert.equal(saved.status, 200);
    const snapshot = await saved.json();
    const conflict = await post({ state: { ...state, teams: [] }, clientId: 'desk-b', baseRevision: 0 });
    assert.equal(conflict.status, 409);
    assert.deepEqual((await conflict.json()).state.teams, state.teams);
    await server.stop(); server = null;
    server = await start(path);
    assert.deepEqual(await (await fetch(`${server.url}/api/state`, { headers: { cookie: server.cookie } })).json(), snapshot);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('uploaded audio persists across server restarts and rejects invalid uploads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-audio-'));
  let server;
  try {
    const path = join(dir, 'event.sqlite');
    server = await start(path);
    const audio = Buffer.from('RIFF-test-audio');
    const uploaded = await fetch(`${server.url}/api/sounds`, { method: 'POST', headers: { 'content-type': 'audio/wav', cookie: server.cookie }, body: audio });
    assert.equal(uploaded.status, 201);
    const { url } = await uploaded.json();
    const received = await fetch(`${server.url}${url}`);
    assert.equal(received.headers.get('content-type'), 'audio/wav');
    assert.deepEqual(Buffer.from(await received.arrayBuffer()), audio);
    assert.equal((await fetch(`${server.url}/api/sounds`, { method: 'POST', headers: { 'content-type': 'text/html', cookie: server.cookie }, body: '<script>' })).status, 415);
    assert.equal((await fetch(`${server.url}/api/sounds`, { method: 'POST', headers: { 'content-type': 'audio/wav', cookie: server.cookie }, body: '' })).status, 400);
    await server.stop(); server = await start(path);
    assert.equal((await fetch(`${server.url}${url}`)).status, 200);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});


test('sponsor uploads are protected, publicly readable, bounded, and persistent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-sponsors-'));
  let server;
  try {
    const path = join(dir, 'event.sqlite');
    server = await start(path);
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const upload = (body, mime = 'image/png', cookie = server.cookie) => fetch(`${server.url}/api/sponsors`, { method: 'POST', headers: { 'content-type': mime, cookie }, body });
    assert.equal((await upload(image, 'image/png', '')).status, 403);
    const volunteer = await fetch(`${server.url}/api/volunteers`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: server.cookie }, body: JSON.stringify({ name: 'Alex S', role: 'Announcer' }) });
    const { user } = await volunteer.json();
    const login = await fetch(`${server.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: user.code }) });
    assert.equal((await upload(image, 'image/png', login.headers.get('set-cookie').split(';')[0])).status, 403);
    assert.equal((await upload('', 'image/png')).status, 400);
    assert.equal((await upload('<script>', 'image/svg+xml')).status, 415);
    assert.equal((await upload('<script>', 'image/png')).status, 415);
    assert.equal((await upload(Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
    const uploaded = await upload(image);
    assert.equal(uploaded.status, 201);
    const { url } = await uploaded.json();
    const read = await fetch(`${server.url}${url}`);
    assert.equal(read.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), image);
    const head = await fetch(`${server.url}${url}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(image.length));
    assert.equal((await fetch(`${server.url}/api/sponsors/not-an-image.png`)).status, 404);
    const state = { schema: 3, event: { name: 'Sponsors' }, fields: [], teams: [], matches: [], awards: [], sounds: {}, sponsors: [{ id: 'one', name: 'Sponsor', image: url }], audience: { mode: 'sponsors' } };
    assert.equal((await writeEvent(server, '/api/events', { state, clientId: 'desk', baseRevision: 0 })).status, 200);
    await server.stop(); server = await start(path);
    assert.deepEqual(Buffer.from(await (await fetch(`${server.url}${url}`)).arrayBuffer()), image);
    assert.deepEqual((await (await fetch(`${server.url}/api/state`)).json()).state.sponsors, state.sponsors);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('audience backgrounds and accent colors persist and round-trip through event config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-audience-background-'));
  let server;
  try {
    const path = join(dir, 'event.sqlite');
    server = await start(path);
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const upload = (body, cookie = server.cookie) => fetch(`${server.url}/api/audience-backgrounds`, {
      method: 'POST', headers: { 'content-type': 'image/png', cookie }, body
    });
    assert.equal((await upload(image, '')).status, 403);
    assert.equal((await upload('invalid image')).status, 415);
    const uploaded = await upload(image);
    assert.equal(uploaded.status, 201);
    const { url } = await uploaded.json();
    assert.match(url, /^\/api\/audience-backgrounds\/[^/]+\.png$/);
    const save = (baseRevision, backgroundImage, accentColor) => {
      const state = freshEvent();
      state.audience = { ...state.audience, backgroundImage, accentColor };
      return writeEvent(server, '/api/events', { state, baseRevision, clientId: 'settings' });
    };
    assert.equal((await save(0, 'https://example.com/image.png')).status, 400);
    assert.equal((await save(0, url, 'red')).status, 400);
    assert.equal((await save(0, url, '#7254ab')).status, 200);
    await server.stop();
    server = await start(path);
    const readState = async () => (await fetch(`${server.url}/api/state`)).json();
    const stored = await readState();
    assert.equal(stored.state.audience.backgroundImage, url);
    assert.equal(stored.state.audience.accentColor, '#7254ab');
    const readImage = await fetch(server.url + url);
    assert.equal(readImage.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await readImage.arrayBuffer()), image);
    const configUrl = `${server.url}/api/event-files/config`;
    const config = await (await fetch(configUrl, { headers: { cookie: server.cookie } })).json();
    assert.equal(config.audience.backgroundImage, url);
    assert.equal(config.audience.accentColor, '#7254ab');
    assert.equal((await save(stored.revision, '', '')).status, 200);
    const cleared = await readState();
    assert.equal(cleared.state.audience.backgroundImage, '');
    assert.equal(cleared.state.audience.accentColor, '');
    const importConfig = audience => uploadEventFile(server, '/api/event-files/config', JSON.stringify({ ...config, audience }), cleared.revision);
    assert.equal((await importConfig({ ...config.audience, accentColor: '#abc' })).status, 400);
    assert.equal((await importConfig(config.audience)).status, 200);
    const restored = await readState();
    assert.equal(restored.state.audience.backgroundImage, url);
    assert.equal(restored.state.audience.accentColor, '#7254ab');
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('volunteer roles, unique codes, sessions, and public display reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-auth-'));
  let server;
  try {
    server = await start(join(dir, 'event.sqlite'));
    const post = (path, body, cookie = '') => ['/api/events', '/api/announcer-ready'].includes(path)
      ? writeEvent(server, path, body, cookie)
      : fetch(`${server.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
    assert.equal((await post('/api/events', {})).status, 403);
    assert.equal((await post('/api/sounds', {})).status, 403);
    assert.equal((await fetch(`${server.url}/api/volunteers`)).status, 403);
    assert.equal((await fetch(`${server.url}/api/state`)).status, 200);
    assert.equal((await fetch(`${server.url}/?screen=audience`)).status, 200);
    assert.equal((await fetch(`${server.url}/?screen=field`)).status, 200);
    assert.equal((await fetch(`${server.url}/login`)).status, 200);
    assert.equal((await post('/api/auth/setup', { name: 'Other U' })).status, 409);
    assert.equal((await post('/api/auth/login', { code: 'unknown' })).status, 401);
    assert.equal((await post('/api/volunteers', { name: 'One', role: 'Announcer' }, server.cookie)).status, 400);
    assert.equal((await post('/api/volunteers', { name: 'Other U', role: 'Admin' }, server.cookie)).status, 400);
    const added = await post('/api/volunteers', { name: 'Henry V', role: 'Announcer' }, server.cookie);
    assert.equal(added.status, 201);
    const { user: { code } } = await added.json();
    assert.equal(code, 'henryv2');
    const original = await signIn(server, 'henryv');
    assert.equal((await original.json()).user.role, 'Scorekeeper');
    const login = await post('/api/auth/login', { code: ` ${code.toUpperCase()} ` });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal((await login.json()).user.role, 'Announcer');
    assert.equal((await post('/api/events', {}, cookie)).status, 403);
    assert.equal((await post('/api/sounds', {}, cookie)).status, 403);
    assert.equal((await post('/api/volunteers', { name: 'Other U', role: 'Scorekeeper' }, cookie)).status, 403);
    assert.equal((await fetch(`${server.url}/api/volunteers`, { headers: { cookie } })).status, 403);
    assert.equal((await (await fetch(`${server.url}/api/auth`, { headers: { cookie } })).json()).user.name, 'Henry V');
    const state = { schema: 3, event: { name: 'Announcer approval', announcerOK: true, matchLength: 150 }, fields: [{ id: 'f1', name: 'Blue', status: 'loaded', currentMatch: 'm1' }], matches: [{ id: 'm1', name: 'Practice 1', type: 'Practice', status: 'loaded' }], teams: [], awards: [], sounds: {}, audience: { currentFieldId: 'f1', mode: 'prematch' } };
    assert.equal((await post('/api/events', { state, clientId: 'test', baseRevision: 0 }, server.cookie)).status, 200);
    assert.equal((await post('/api/announcer-ready', { matchId: 'm1', ready: true })).status, 403);
    assert.equal((await post('/api/announcer-ready', { matchId: 'm1', ready: 'yes' }, cookie)).status, 400);
    assert.equal((await post('/api/announcer-ready', { matchId: 'missing', ready: true }, cookie)).status, 409);
    const approval = await post('/api/announcer-ready', { matchId: 'm1', ready: true, event: { name: 'Disallowed edit' } }, cookie);
    assert.equal(approval.status, 200);
    const approved = await approval.json();
    assert.equal(approved.state.matches[0].announcerReady, true);
    assert.equal(approved.state.event.name, 'Announcer approval');
    const desk = await readSnapshot(server, server.cookie);
    const stagedResponse = await post('/api/events', { state: readyMatch(desk.state, 'f1'), clientId: 'test', baseRevision: desk.revision }, server.cookie);
    assert.equal(stagedResponse.status, 200);
    const staged = await stagedResponse.json();
    assert.equal(staged.state.matches[0].announcerReady, true);
    assert.equal((await post('/api/announcer-ready', { matchId: 'm1', ready: false }, cookie)).status, 200);
    const latest = await (await fetch(`${server.url}/api/state`, { headers: { cookie: server.cookie } })).json();
    assert.equal((await post('/api/events', { state: startMatch(latest.state, 'f1'), clientId: 'test', baseRevision: latest.revision }, server.cookie)).status, 200);
    assert.equal((await post('/api/announcer-ready', { matchId: 'm1', ready: true }, cookie)).status, 409);
    await post('/api/auth/logout', {}, cookie);
    assert.equal((await (await fetch(`${server.url}/api/auth`, { headers: { cookie } })).json()).user, null);
    const keeperCookie = server.cookie;
    await server.stop(); server = await start(join(dir, 'event.sqlite'));
    const persisted = await fetch(`${server.url}/api/volunteers`, { headers: { cookie: keeperCookie } });
    assert.equal(persisted.status, 200);
    assert.equal((await persisted.json()).length, 2);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('field display presence tracks multiple screens and disconnects', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-presence-'));
  let server;
  const first = new AbortController(), second = new AbortController();
  try {
    server = await start(join(dir, 'event.sqlite'));
    const state = { schema: 3, event: { name: 'Presence' }, fields: [{ id: 'f1', name: 'Blue', status: 'empty', currentMatch: null }], teams: [], matches: [], awards: [], sounds: {}, audience: { mode: 'blank' } };
    const saved = await writeEvent(server, '/api/events', { state, clientId: 'test', baseRevision: 0 });
    assert.equal(saved.status, 200);
    const presence = async () => (await fetch(`${server.url}/api/field-displays`)).json();
    assert.deepEqual(await presence(), []);
    assert.equal((await fetch(`${server.url}/api/field-displays?field=missing`)).status, 404);
    const stream = await fetch(`${server.url}/api/events?field=f1`, { signal: first.signal });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream');
    assert.equal((await fetch(`${server.url}/api/events?field=missing`)).status, 404);
    const secondStream = await fetch(`${server.url}/api/field-displays?field=f1`, { signal: second.signal });
    assert.deepEqual(await presence(), ['f1']);
    await stream.body.cancel();
    assert.deepEqual(await presence(), ['f1']);
    await secondStream.body.cancel();
    for (let attempt = 0; attempt < 20 && (await presence()).length; attempt++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(await presence(), []);
  } finally { first.abort(); second.abort(); if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('legacy volunteer recovery preserves accounts and revokes codes and sessions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-legacy-access-'));
  let server;
  try {
    const original = join(dir, 'legacy.sqlite');
    const path = join(dir, 'copy.sqlite');
    const legacy = new EventDatabase(original);
    const legacyToken = 'legacy-test-session';
    const legacyAnnouncerToken = 'legacy-announcer-session';
    const savedCode = 'abcd-1234-ef56-7890-a1b2';
    try {
      legacy.write({ state: freshEvent(), clientId: 'legacy-backup', baseRevision: 0 });
      legacy.db.exec(`
        CREATE TABLE volunteers (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL, code TEXT NOT NULL UNIQUE);
        CREATE TABLE sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
        INSERT INTO volunteers VALUES ('keeper-id', 'Alex Quinn Morgan', 'Scorekeeper', 'alexm');
        INSERT INTO volunteers VALUES ('announcer-id', 'Sam L', 'Announcer', 'saml');
      `);
      const savedHash = createHash('sha256').update(savedCode.replaceAll('-', '')).digest('hex');
      legacy.db.prepare('INSERT INTO volunteers VALUES (?, ?, ?, ?)').run('existing-id', 'Riley S', 'Announcer', `sha256:${savedHash}`);
      legacy.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(legacyToken).digest('hex'), 'keeper-id', Date.now() + 60_000);
      legacy.db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(createHash('sha256').update(legacyAnnouncerToken).digest('hex'), 'announcer-id', Date.now() + 60_000);
    } finally { legacy.close(); }
    copyFileSync(original, path);
    const recovery = execFileSync(process.execPath, ['spark.mjs', 'recover', 'access'], {
      cwd: root, env: { ...process.env, SPARK_DB_PATH: path }, encoding: 'utf8'
    });
    const newCode = /New login code for Alex M: (alexm2)\b/.exec(recovery)?.[1];
    assert.ok(newCode);
    const restoredOriginal = new DatabaseSync(original, { readOnly: true });
    try { assert.equal(restoredOriginal.prepare("SELECT code FROM volunteers WHERE id = 'keeper-id'").get().code, 'alexm'); }
    finally { restoredOriginal.close(); }

    server = await start(path, '', { setup: false });
    assert.equal((await signIn(server, 'alexm')).status, 401);
    assert.equal((await signIn(server, 'saml')).status, 401);
    assert.equal((await signIn(server, savedCode)).status, 200);
    const oldSession = await fetch(server.url + '/api/auth', { headers: { cookie: `spark_session=${legacyToken}` } }).then(response => response.json());
    assert.deepEqual(oldSession, { user: null, setup: false });
    const legacyAnnouncer = await fetch(server.url + '/api/auth', { headers: { cookie: `spark_session=${legacyAnnouncerToken}` } }).then(response => response.json());
    assert.deepEqual(legacyAnnouncer.user, { id: 'announcer-id', name: 'Sam L', role: 'Announcer' });
    const keeper = await signIn(server, newCode);
    assert.equal(keeper.status, 200);
    assert.deepEqual((await keeper.json()).user, { id: 'keeper-id', name: 'Alex M', role: 'Scorekeeper' });
    const cookie = keeper.headers.get('set-cookie').split(';')[0];
    const roster = await fetch(server.url + '/api/volunteers', { headers: { cookie } }).then(response => response.json());
    assert.deepEqual(roster, [
      { id: 'keeper-id', name: 'Alex M', role: 'Scorekeeper' },
      { id: 'existing-id', name: 'Riley S', role: 'Announcer' },
      { id: 'announcer-id', name: 'Sam L', role: 'Announcer' }
    ]);
    const replace = (id, cookie = '') => fetch(server.url + '/api/volunteers/replace-code', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ id })
    });
    assert.equal((await replace('announcer-id')).status, 403);
    const updatedCode = (await (await replace('existing-id', cookie)).json()).user.code;
    assert.equal(updatedCode, 'rileys');
    assert.equal((await signIn(server, savedCode)).status, 401);
    assert.equal((await signIn(server, updatedCode)).status, 200);
    const announcerCode = (await (await replace('announcer-id', cookie)).json()).user.code;
    assert.equal(announcerCode, 'saml2');
    const announcerLogin = await signIn(server, announcerCode);
    assert.equal(announcerLogin.status, 200);
    const announcerCookie = announcerLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await replace('keeper-id', announcerCookie)).status, 403);
    const replacement = (await (await replace('announcer-id', cookie)).json()).user.code;
    assert.equal(replacement, 'saml3');
    assert.equal((await signIn(server, announcerCode)).status, 401);
    assert.deepEqual(await fetch(server.url + '/api/auth', { headers: { cookie: announcerCookie } }).then(response => response.json()), { user: null, setup: false });
    assert.equal((await signIn(server, replacement)).status, 200);

    for (let i = 0; i < 5; i++) assert.equal((await signIn(server, 'invalid-fixture-code')).status, 401);
    const throttled = await signIn(server, newCode);
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('retry-after')) > 0);
    const verify = new DatabaseSync(path, { readOnly: true });
    try { assert.match(verify.prepare("SELECT code FROM volunteers WHERE id = 'keeper-id'").get().code, /^sha256:[a-f0-9]{64}$/); }
    finally { verify.close(); }
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

async function openSnapshots(server, cookie = '') {
  const response = await fetch(server.url + '/api/events', { headers: { cookie }, signal: AbortSignal.timeout(7000) });
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = '';
  return {
    async next() {
      while (true) {
        const end = buffered.indexOf('\n\n');
        if (end >= 0) {
          const frame = buffered.slice(0, end);
          buffered = buffered.slice(end + 2);
          if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6));
        } else {
          const { done, value } = await reader.read();
          if (done) return null;
          buffered += value;
        }
      }
    },
    close: () => reader.cancel()
  };
}

test('award disclosure and schedule access are scoped on snapshots and live streams', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-award-privacy-'));
  let server;
  const streams = [];
  try {
    const path = join(dir, 'event.sqlite');
    server = await start(path);
    const add = name => fetch(server.url + '/api/volunteers', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: server.cookie },
      body: JSON.stringify({ name, role: 'Announcer' })
    }).then(response => response.json());
    const announcer = (await add('Sam L')).user;
    const announceCookie = (await signIn(server, announcer.code)).headers.get('set-cookie').split(';')[0];
    const state = freshEvent();
    state.event.announcerOK = true;
    state.event.privateSettings = 'private-event-data';
    state.teams = [{ number: '007', name: 'Sparks' }, { number: '008', name: 'Arcs' }];
    state.matches = [{ id: 'm1', name: 'A scheduled match', status: 'scheduled', announcerReady: true, score: 'private-result' }];
    state.awards = [
      { id: 'main', name: 'Inspire Award', team: '007', person: 'Winner kept private' },
      { id: 'next', name: 'Hidden Award Title', person: 'Other private winner' },
      { id: 'ranked', name: 'Robot Design', team: '007', secondTeam: '008' }
    ];
    state.audience = { ...state.audience, mode: 'awards', awardId: 'main', awardPresentation: 'hidden' };
    let snapshot = await (await writeSnapshot(server, await readSnapshot(server), state)).json();
    assert.deepEqual(snapshot.state.awards, state.awards);
    const publicStream = await openSnapshots(server);
    const announcerStream = await openSnapshots(server, announceCookie);
    const keeperStream = await openSnapshots(server, server.cookie);
    streams.push(publicStream, announcerStream, keeperStream);
    assert.deepEqual((await readSnapshot(server)).state, (await publicStream.next()).state);
    const announceRead = (await readSnapshot(server, announceCookie)).state;
    assert.deepEqual(announceRead, (await announcerStream.next()).state);
    assert.deepEqual(announceRead.awards, []);
    assert.equal(announceRead.matches[0].announcerReady, true);
    assert.equal(announceRead.sounds, undefined);
    assert.deepEqual((await keeperStream.next()).state.awards, state.awards);
    const hidden = (await readSnapshot(server)).state;
    assert.deepEqual(hidden.awards, []);
    assert.equal(hidden.audience.awardId, undefined);
    assert.equal(hidden.event.privateSettings, undefined);
    assert.equal(hidden.matches[0].announcerReady, undefined);
    assert.equal(hidden.matches[0].score, undefined);
    assert.equal(hidden.matches[0].name, 'A scheduled match');

    for (const [awardId, awardPresentation, awards] of [
      ['main', 'title', [{ id: 'main', name: 'Inspire Award' }]],
      ['main', 'recipient', [state.awards[0]]],
      ['ranked', 'title', [{ id: 'ranked', name: 'Robot Design', titleRank: 'second' }]],
      ['ranked', 'second', [{ id: 'ranked', name: 'Robot Design', secondTeam: '008' }]],
      ['ranked', 'first', [{ id: 'ranked', name: 'Robot Design', team: '007' }]],
      ['ranked', 'hidden', []]
    ]) {
      state.audience.awardId = awardId;
      state.audience.awardPresentation = awardPresentation;
      snapshot = await (await writeSnapshot(server, snapshot, state)).json();
      const publicState = (await readSnapshot(server)).state;
      assert.equal(publicState.audience.awardPresentation, awardPresentation);
      assert.deepEqual(publicState.awards, awards);
      assert.deepEqual((await publicStream.next()).state, publicState);
      assert.deepEqual((await announcerStream.next()).state.awards, []);
      assert.deepEqual((await keeperStream.next()).state.awards, state.awards);
      if (awardId === 'ranked' && awardPresentation === 'title') {
        for (const premature of ['first', 'recipient']) {
          const response = await writeSnapshot(server, snapshot, { ...state, audience: { ...state.audience, awardPresentation: premature } });
          assert.equal(response.status, 409);
        }
        assert.deepEqual((await readSnapshot(server)).state.awards, awards);
      }
    }

    const promoted = await fetch(server.url + '/api/volunteers', {
      method: 'PATCH', headers: { 'content-type': 'application/json', cookie: server.cookie },
      body: JSON.stringify({ id: announcer.id, name: 'Sam L', role: 'Scorekeeper' })
    });
    assert.equal(promoted.status, 200);
    assert.equal(await announcerStream.next(), null);
    assert.deepEqual((await readSnapshot(server, announceCookie)).state.awards, state.awards);
    const db = new DatabaseSync(path);
    try { db.prepare('UPDATE sessions SET expires = 0 WHERE token = ?').run(createHash('sha256').update(server.cookie.split('=')[1]).digest('hex')); }
    finally { db.close(); }
    assert.equal(await keeperStream.next(), null, 'heartbeat closes an expired privileged stream');
    assert.deepEqual((await readSnapshot(server, server.cookie)).state.awards, []);
  } finally {
    await Promise.allSettled(streams.map(stream => stream.close()));
    if (server) await server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('event logos migrate after a safe file write and reject bad uploads without interrupting live reads', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-logo-media-'));
  let server;
  try {
    const databasePath = join(dir, 'event.sqlite');
    const mediaDirectory = join(dir, 'event-logos');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>');
    const state = freshEvent();
    state.event.seasonLogo = `data:image/png;base64,${png.toString('base64')}`;
    state.event.awardsLogo = `data:image/svg+xml;base64,${svg.toString('base64')}`;
    const original = new EventDatabase(databasePath);
    try { original.write({ state, clientId: 'legacy-event', baseRevision: 0 }); }
    finally { original.close(); }

    writeFileSync(mediaDirectory, 'temporary path obstruction');
    server = await start(databasePath);
    const before = await readSnapshot(server, server.cookie);
    assert.equal(before.state.event.seasonLogo, state.event.seasonLogo);
    await server.stop();
    server = null;
    rmSync(mediaDirectory);
    mkdirSync(mediaDirectory);

    server = await start(databasePath);
    const migrated = await readSnapshot(server, server.cookie);
    assert.match(migrated.state.event.seasonLogo, /^\/api\/event-logos\//);
    assert.match(migrated.state.event.awardsLogo, /^\/api\/event-logos\//);
    for (const [url, bytes] of [[migrated.state.event.seasonLogo, png], [migrated.state.event.awardsLogo, svg]]) {
      assert.deepEqual(readFileSync(join(mediaDirectory, url.split('/').at(-1))), bytes);
      const file = await fetch(server.url + url);
      assert.match(file.headers.get('content-security-policy'), /sandbox/);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
    }

    const stream = await openSnapshots(server);
    try {
      assert.equal((await stream.next()).revision, migrated.revision);
      const upload = (body, mime = 'image/png', cookie = server.cookie) => fetch(server.url + '/api/event-logos', {
        method: 'POST', headers: { 'content-type': mime, cookie }, body
      });
      assert.equal((await upload(png, 'image/png', '')).status, 403);
      for (const [body, mime, status] of [
        [Buffer.alloc(MAX_EVENT_IMAGE_BYTES + 1), 'image/png', 413],
        ['wrong bytes', 'image/png', 415],
        [png, 'text/html', 415],
        ['', 'image/png', 400]
      ]) {
        const response = await upload(body, mime);
        assert.equal(response.status, status);
        assert.match((await response.json()).error, /image|logo|file/i);
      }
      assert.equal((await readSnapshot(server)).revision, migrated.revision);
      const uploadResponse = await upload(png);
      assert.equal(uploadResponse.status, 201);
      const { url } = await uploadResponse.json();
      assert.match(url, /\.png$/);
      const updated = structuredClone(migrated.state);
      updated.event.seasonLogo = url;
      assert.equal((await writeSnapshot(server, migrated, updated)).status, 200);
      assert.equal((await stream.next()).state.event.seasonLogo, url);
    } finally { await stream.close(); }
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('snapshot and heartbeat generations agree, survive restart, and fence a different event', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-generation-'));
  const path = join(dir, 'first.sqlite');
  let server;
  try {
    server = await start(path);
    const state = freshEvent();
    const original = await (await writeEvent(server, '/api/events', { state, baseRevision: 0 })).json();
    const stream = await fetch(`${server.url}/api/events`, { signal: AbortSignal.timeout(7000) });
    const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
    try {
      let frames = '';
      while (!/event: heartbeat\ndata: .+\n\n/.test(frames)) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        frames += value;
      }
      const [initial, heartbeat] = [...frames.matchAll(/^data: (.+)$/gm)].map(match => JSON.parse(match[1]));
      assert.equal(initial.generation, original.generation);
      assert.deepEqual(heartbeat, { generation: original.generation, revision: original.revision });
    } finally { await reader.cancel(); }
    await server.stop();
    const clone = join(dir, 'copy.sqlite');
    copyFileSync(path, clone);
    server = await start(path);
    assert.equal((await readSnapshot(server)).generation, original.generation);
    await server.stop();
    server = await start(path, '', { restoreGeneration: true });
    assert.notEqual((await readSnapshot(server)).generation, original.generation);
    await server.stop();
    server = await start(clone, '', { setup: false });
    const copied = await readSnapshot(server);
    assert.notEqual(copied.generation, original.generation);
    assert.equal(copied.revision, original.revision);
    await server.stop();
    server = await start(join(dir, 'second.sqlite'));
    const empty = await readSnapshot(server);
    assert.equal(empty.revision, 0);
    assert.notEqual(empty.generation, original.generation);
    const stale = await writeEvent(server, '/api/events', { state, baseRevision: 0, generation: original.generation });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json().then(({ error, ...head }) => head), empty);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('write receipts survive a missed acknowledgment, and a reconciled missing write cannot arrive late', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-write-receipt-'));
  const path = join(dir, 'event.sqlite');
  let server;
  try {
    server = await start(path);
    const state = freshEvent();
    const { generation } = await readSnapshot(server);
    const accepted = { generation, operationId: randomUUID(), baseRevision: 0, state };
    const lost = await writeEvent(server, '/api/events', accepted);
    assert.equal(lost.status, 200);
    await lost.body.cancel();
    await server.stop();
    server = await start(path);
    const resolve = operationId => writeEvent(server, '/api/events/reconcile', { generation, operationId });
    const saved = await (await resolve(accepted.operationId)).json();
    assert.equal(saved.generation, generation);
    assert.deepEqual(saved.operation, { status: 'committed', revision: 1 });
    assert.equal(saved.state.event.name, state.event.name);

    const duplicate = await writeEvent(server, '/api/events', accepted);
    assert.equal(duplicate.status, 200);
    assert.equal((await duplicate.json()).revision, saved.revision);

    const missing = { generation, operationId: randomUUID(), baseRevision: saved.revision,
      state: { ...state, event: { ...state.event, name: 'Late write' } } };
    const cancelled = await (await resolve(missing.operationId)).json();
    assert.deepEqual(cancelled.operation, { status: 'cancelled' });
    assert.equal((await writeEvent(server, '/api/events', missing)).status, 409);
    assert.equal((await readSnapshot(server)).revision, saved.revision);
    assert.equal((await readSnapshot(server)).state.event.name, state.event.name);
    assert.equal((await writeEvent(server, '/api/events', { state, baseRevision: saved.revision, generation: null })).status, 428);
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('a revised break expires on the server after a restart across its deadline', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-break-timer-'));
  const path = join(dir, 'event.sqlite');
  const clockFile = join(dir, 'clock');
  const startAt = Date.parse('2026-12-02T18:35:00Z');
  const extendedEnd = Date.parse('2026-12-02T19:05:00Z');
  let server;
  try {
    setClock(clockFile, startAt);
    server = await start(path, '', { clockFile });
    const write = (state, base) => writeSnapshot(server, base, state);
    const event = freshEvent();
    event.event = { ...event.event, date: '2026-12-02', timeZone: 'America/Chicago' };
    event.fields = [{ id: 'blue', name: 'Blue', mode: 'break', status: 'empty', loadedBreakId: 'lunch' }];
    event.matches = [{ id: 'ceremony', name: 'Closing', type: 'Non Break Item', status: 'scheduled', time: '1:00 PM' }];
    event.breaks = [{ id: 'lunch', title: 'Lunch', status: 'next', startTime: '12:00 PM', endTime: '12:30 PM' }];
    const seeded = await write(event, await readSnapshot(server));
    assert.equal(seeded.status, 200);
    const base = await seeded.json();
    const rejected = await write(setBreakStatus(base.state, 'lunch', 'running', 1), base);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).error, /Set a new end time/);

    const next = structuredClone(base.state);
    next.breaks[0].endTime = '12:45 PM';
    next.matches[0].countdownStartedAt = 1;
    const started = await write(setBreakStatus(next, 'lunch', 'running', 1), base);
    assert.equal(started.status, 200);
    const original = await started.json();
    assert.equal(original.state.breaks[0].startedAt, startAt);
    assert.equal(original.state.breaks[0].endDeadlineAt, Date.parse('2026-12-02T18:45:00Z'));

    const changed = structuredClone(original.state);
    changed.breaks[0].endTime = '1:05 PM';
    changed.matches[0].time = '1:15 PM';
    const edited = await write(changed, original);
    assert.equal(edited.status, 200);
    const extended = await edited.json();
    assert.equal(extended.state.breaks[0].startedAt, startAt);
    assert.equal(extended.state.breaks[0].endDeadlineAt, extendedEnd);
    assert.equal(extended.state.matches[0].countdownDeadlineAt, Date.parse('2026-12-02T19:15:00Z'));

    await server.stop();
    server = null;
    setClock(clockFile, extendedEnd);
    server = await start(path, '', { clockFile });
    for (let attempt = 0; attempt < 40; attempt++) {
      const snapshot = await readSnapshot(server, server.cookie);
      if (snapshot.state.breaks[0].status === 'done') {
        assert.equal(snapshot.state.breaks[0].endedAt, extendedEnd);
        assert.equal(snapshot.state.fields[0].loadedBreakId, null);
        assert.equal(snapshot.state.fields[0].mode, 'matches');
        assert.equal(snapshot.state.audience.mode, 'blank');
        assert.equal(snapshot.state.matches[0].countdownDeadlineAt, extended.state.matches[0].countdownDeadlineAt);
        assert.equal(snapshot.revision, extended.revision + 1);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.fail('The server did not complete the break at its persisted deadline.');
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test('renumbering commits the roster and every assignment together and rejects duplicates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-team-renumber-'));
  let server;
  try {
    server = await start(join(dir, 'event.sqlite'));
    const event = freshEvent();
    event.teams = [{ number: '007', name: 'Spark' }, { number: '7', name: 'Circuit' }];
    event.matches = [
      { id: 'first', name: 'Round 1', status: 'done', teamA: '007', teamB: '7' },
      { id: 'second', name: 'Round 2', status: 'scheduled', teamA: '7', teamB: '007' },
    ];
    event.awards = [{ id: 'award', name: 'Robot Design', team: '007' },
      { id: 'performance', name: 'Robot Performance', team: '7', secondTeam: '007' }];
    const seeded = await writeSnapshot(server, await readSnapshot(server), event);
    assert.equal(seeded.status, 200);
    const base = await seeded.json();
    assert.throws(() => saveTeam(base.state, { number: '7', name: 'Spark' }, '007'), /already exists/);
    const duplicate = structuredClone(base.state);
    duplicate.teams[0].number = '7';
    assert.equal((await writeSnapshot(server, base, duplicate)).status, 409);
    assert.deepEqual(await readSnapshot(server, server.cookie), base);

    const renamed = saveTeam(base.state, { number: '0007', name: 'Spark' }, '007');
    const saved = await writeSnapshot(server, base, renamed);
    assert.equal(saved.status, 200);
    const snapshot = await readSnapshot(server, server.cookie);
    assert.equal(snapshot.revision, base.revision + 1);
    assert.deepEqual(snapshot.state.teams.map(team => team.number), ['0007', '7']);
    assert.deepEqual(snapshot.state.matches.map(({ teamA, teamB, status }) => [teamA, teamB, status]), [
      ['0007', '7', 'done'], ['7', '0007', 'scheduled'],
    ]);
    assert.equal(snapshot.state.awards[0].team, '0007');
    assert.equal(snapshot.state.awards[1].secondTeam, '0007');
  } finally { if (server) await server.stop(); rmSync(dir, { recursive: true, force: true }); }
});
