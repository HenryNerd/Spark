import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshEvent } from '../src/event-state.mjs';

test('Nexus scores stay on the Scorekeeper desk until a verified result is revealed', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'spark-nexus-'));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DB_PATH: join(directory, 'event.sqlite') };
  delete env.SPARK_IMPORT_PATH;
  delete env.SPARK_DISABLE_NEXUS;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: new URL('..', import.meta.url), env, stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = new Promise(resolve => child.once('exit', resolve));
  t.after(async () => {
    child.kill('SIGTERM');
    await exited;
    rmSync(directory, { recursive: true, force: true });
  });
  let output = '';
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 5000);
    child.once('error', error => { clearTimeout(timeout); reject(error); });
    child.once('exit', () => { clearTimeout(timeout); reject(new Error(`Server exited: ${output}`)); });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const ready = output.match(/running on (http:\/\/localhost:\d+)/);
      if (ready) { clearTimeout(timeout); resolve(ready[1]); }
    });
  });
  const request = (route, { cookie = '', body } = {}) => fetch(url + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  const json = async response => {
    assert.ok(response.ok, `Unexpected HTTP ${response.status} from ${response.url}`);
    return response.json();
  };
  const sessionCookie = response => {
    assert.ok(response.ok);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const cookie = sessionCookie(await request('/api/auth/setup', { body: { name: 'Sam K' } }));
  const { user: announcer } = await json(await request('/api/volunteers', {
    cookie, body: { name: 'Alex A', role: 'Announcer' }
  }));
  const announceCookie = sessionCookie(await request('/api/auth/login', { body: { code: announcer.code } }));
  const importBody = { text: 'Team\tRound 1\tRound 2\n101\t305\t0\n202\t210\t175\n303\t100\t105\n' };
  for (const unauthorizedCookie of ['', announceCookie]) {
    assert.equal((await request('/api/nexus/status', { cookie: unauthorizedCookie })).status, 403);
    assert.equal((await request('/api/nexus/import', { cookie: unauthorizedCookie, body: importBody })).status, 403);
  }
  const save = (base, state) => request('/api/events', {
    cookie, body: { state, generation: base.generation, baseRevision: base.revision, clientId: 'nexus-test', operationId: randomUUID() }
  });
  const streamResult = async () => {
    const response = await fetch(url + '/api/events?display=audience', { signal: AbortSignal.timeout(3000) });
    let data = '';
    for await (const chunk of response.body) {
      data += new TextDecoder().decode(chunk);
      const frame = data.match(/data: (.+)\n/);
      if (frame) return JSON.parse(frame[1]).state.audience.result;
    }
    assert.fail('Missing audience snapshot');
  };
  const read = display => request('/api/state?display=' + display).then(json);
  const event = freshEvent();
  event.teams = [{ number: '101', name: 'Spark' }, { number: '202', name: 'Circuit' }];
  event.matches = [{ id: 'first', name: 'Match 1', type: 'Robot Round', status: 'done', teamA: '101', teamB: '202' }];
  let base = await json(await save(await request('/api/state', { cookie }).then(json), event));
  const getStatus = () => request('/api/nexus/status', { cookie }).then(json);
  assert.equal((await getStatus()).enabled, false);
  assert.equal((await getStatus()).disabledByServer, false);
  assert.equal((await request('/api/nexus/import', { cookie, body: importBody })).status, 409);
  const setEnabled = enabled => save(base, { ...base.state, event: { ...base.state.event, nexusEnabled: enabled } }).then(json);
  base = await setEnabled(true);
  const initial = await json(await request('/api/nexus/import', { cookie, body: importBody }));
  assert.equal(initial.enabled, true);
  assert.deepEqual(initial.unmatchedTeams, ['303']);
  assert.equal(initial.results[0].ready, false);
  assert.equal(initial.results[0].confirmed, false);
  const show = result => ({
    ...base.state, audience: { ...base.state.audience, mode: 'results', scheduleView: false, result }
  });
  assert.equal((await save(base, show(initial.results[0]))).status, 409);
  const partial = await json(await request('/api/nexus/map', { cookie, body: {
    matchId: 'first', roundA: 2, roundB: null, version: initial.results[0].version
  } }));
  assert.equal(partial.results[0].ready, false);
  assert.equal(partial.results[0].confirmed, false);
  const mapping = { matchId: 'first', roundA: 2, roundB: 1, version: partial.results[0].version };
  assert.ok((await request('/api/nexus/map', { cookie, body: mapping })).ok);
  assert.equal((await request('/api/nexus/map', { cookie, body: mapping })).status, 409);
  const status = await getStatus();
  const result = status.results.find(row => row.matchId === 'first');
  assert.ok(result?.ready);
  assert.deepEqual([result.scoreA, result.scoreB], [0, 210]);
  assert.ok(status.scores.some(row => row.team === '101' && row.score === 305));
  assert.equal((await read('audience')).state.audience.result, undefined);
  base = await request('/api/state', { cookie }).then(json);
  assert.equal(await streamResult(), undefined);
  const wrong = await save(base, show({ ...result, version: 'stale-version' }));
  assert.equal(wrong.status, 409);
  base = await json(await save(base, show(result)));
  const exposed = (await read('audience')).state.audience.result;
  assert.deepEqual([exposed.matchId, exposed.scoreA, exposed.scoreB], ['first', 0, 210]);
  assert.deepEqual(await streamResult(), exposed);
  assert.equal(exposed.version, undefined);
  assert.equal(exposed.highScoreB, false);
  assert.equal((await save(base, show({ ...result, highScoreB: true }))).status, 409);
  assert.equal((await read('field')).state.audience.result, undefined);
  const corrected = await json(await request('/api/nexus/import', { cookie, body: { text: importBody.text.replace('210', '320') } }));
  assert.equal(corrected.results[0].scoreB, 320);
  assert.equal((await read('audience')).state.audience.result.scoreB, 210);
  assert.equal((await save(base, show({ ...corrected.results[0], version: result.version }))).status, 409);
  base = await json(await save(base, { ...base.state, event: { ...base.state.event, name: 'Updated while on air' } }));
  assert.equal((await read('audience')).state.audience.result.scoreB, 210);
  base = await json(await save(base, show(corrected.results[0])));
  assert.equal((await streamResult()).scoreB, 320);
  assert.equal((await streamResult()).highScoreB, true);
  assert.equal((await read('field')).state.audience.result, undefined);
  base = await setEnabled(false);
  assert.equal((await read('audience')).state.audience.result, undefined);
  assert.equal((await getStatus()).enabled, false);
  assert.equal((await request('/api/nexus/map', { cookie, body: mapping })).status, 409);
  assert.equal((await save(base, show(corrected.results[0]))).status, 409);
  base = await setEnabled(true);
  assert.equal((await read('audience')).state.audience.result, undefined);
  const restored = await getStatus();
  assert.equal(restored.enabled, true);
  assert.deepEqual(restored.results[0], corrected.results[0]);

  base = await json(await save(base, show(restored.results[0])));
  base = await json(await save(base, { ...base.state, matches: [{ ...base.state.matches[0], wildcardA: true }] }));
  assert.equal((await read('audience')).state.audience.result, undefined, 'The earlier reveal no longer applies');
  const wildcard = (await getStatus()).results[0];
  assert.equal(wildcard.wildcardA, true);
  assert.equal(wildcard.mappedRoundB, null);
  const oneRound = { matchId: wildcard.matchId, roundA: null, roundB: 1, version: wildcard.version };
  assert.equal((await request('/api/nexus/map', { cookie, body: { ...oneRound, roundA: 1 } })).status, 400);
  const confirmed = await request('/api/nexus/map', { cookie, body: oneRound }).then(json);
  const scored = confirmed.results[0];
  assert.equal(scored.ready, true);
  base = await json(await save(base, show(scored)));
  const wildcardReveal = await streamResult();
  assert.deepEqual([wildcardReveal.teamA, wildcardReveal.wildcardA, wildcardReveal.scoreA, wildcardReveal.scoreB],
    ['101', true, null, 320]);
});
