import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL, fileURLToPath } from 'node:url';
import test from 'node:test';
import { EventDatabase } from '../../database.mjs';
import { freshEvent } from '../../src/event-state.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { default: SparkInstance } = await import(process.env.SPARK_MODULE_ENTRYPOINT
  ? pathToFileURL(resolve(process.env.SPARK_MODULE_ENTRYPOINT)).href
  : '../src/main.js');

async function waitFor(predicate) {
  for (let tries = 0; tries < 100; tries++) {
    if (predicate()) return;
    await pause(50);
  }
  assert.fail('Timed out waiting for Spark status or Companion definitions.');
}

test('Companion controls a temporary Spark event and reports its status', { timeout: 15_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-module-'));
  const path = join(dir, 'event.sqlite');
  const state = freshEvent();
  state.event.name = 'Practice Event';
  state.event.startCountdown = 30;
  state.fields = [{ id: 'field-1', name: 'Practice Field', status: 'empty' }];
  state.matches = [
    { id: 'm1', name: 'First Match', status: 'scheduled' },
    { id: 'm2', name: 'Second Match', status: 'scheduled' }
  ];
  const database = new EventDatabase(path);
  try {
    database.write({ state, clientId: 'module-test', baseRevision: 0 });
  } finally {
    database.close();
  }

  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DB_PATH: path, SPARK_COMPANION_TOKEN: '' },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc']
  });
  const close = once(server, 'close');
  let output = '';
  server.stderr.on('data', chunk => { output += chunk; });
  const companion = {};
  const instance = new SparkInstance({
    _isInstanceContext: true,
    id: 'spark-test',
    updateStatus: status => { companion.status = status; },
    setVariableValues: values => { companion.values = values; },
    setActionDefinitions: actions => { companion.actions = actions; },
    setFeedbackDefinitions: feedback => { companion.feedback = feedback; },
    setPresetDefinitions: (_sections, presets) => { companion.presets = presets; },
    setVariableDefinitions: () => {},
    checkFeedbacks: () => {}
  });
  try {
    const [{ port }] = await Promise.race([
      once(server, 'message'),
      close.then(() => { throw new Error(`Spark did not start: ${output}`); })
    ]);
    const base = `http://127.0.0.1:${port}`;
    const signIn = await fetch(`${base}/api/auth/setup`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Test S' })
    });
    assert.equal(signIn.status, 201);
    const cookie = signIn.headers.get('set-cookie').split(';')[0];
    const settings = `${base}/api/companion/settings`;
    const patchSettings = body => fetch(settings, {
      method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(body)
    });
    assert.equal((await patchSettings({ action: 'enable' })).status, 200);
    const savedUrl = await patchSettings({ urlOverride: base });
    const { urlOverride: url } = await savedUrl.json();
    const tokenResponse = await fetch(`${settings}/token`, { headers: { cookie } });
    const { token } = await tokenResponse.json();
    const api = `${url}/api/companion/v1`;
    const post = (route, body) => fetch(api + route, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(instance.getConfigFields().find(field => field.id === 'token').type, 'secret-text');
    await instance.init({ url }, true, { token: 'wrong-token-of-sufficient-length' });
    await waitFor(() => companion.status === 'authentication_failure');
    await instance.configUpdated({ url }, { token });
    await waitFor(() => companion.actions?.load.options[1].choices.some(choice => choice.id === 'm1'));
    assert.equal(companion.status, 'ok');
    assert.equal(companion.values.event_name, 'Practice Event');
    assert.ok(companion.presets.field_field_1_start);

    const field = 'field-1';
    const action = (id, options = {}) => companion.actions[id].callback({ options: { field, ...options } });
    await action('load', { match: 'm1' });
    assert.equal(companion.values.field_field_1_match, 'First Match');
    await action('up-next');
    assert.equal(companion.values.field_field_1_status, 'current');
    await action('ready');
    assert.equal(companion.values.field_field_1_status, 'current');
    const replaced = await post(`/fields/${field}/load`, { matchId: 'm2' });
    assert.equal(replaced.status, 200);
    await replaced.json();
    await action('ready', { acceptWarnings: true });
    const current = await fetch(`${api}/fields/${field}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal((await current.json()).status, 'loaded', 'a stale button state cannot ready the replacement match');
    await waitFor(() => companion.values.field_field_1_match === 'Second Match');
    await action('up-next');
    await action('ready', { acceptWarnings: true });
    assert.equal(companion.feedback.field_status.callback({ options: { field, status: 'ready' } }), true);
    await action('start', { acceptWarnings: true });
    assert.equal(companion.values.field_field_1_status, 'countdown');
    assert.ok(companion.values.field_field_1_seconds > 0);
    await action('stop');
    assert.equal(companion.values.field_field_1_status, 'stopped');
    await action('audience', { mode: 'schedule' });
    assert.equal(companion.feedback.audience_source.callback({ options: { mode: 'schedule' } }), true);
    server.send({ type: 'shutdown' });
    await close;
    await waitFor(() => companion.status === 'connection_failure');
    assert.equal(companion.values.field_field_1_match, '');
  } finally {
    await instance.destroy();
    if (server.connected) server.send({ type: 'shutdown' }, () => {});
    await close;
    await rm(dir, { recursive: true, force: true });
  }
});
