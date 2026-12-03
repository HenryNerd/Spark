import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('..', import.meta.url));
const exec = promisify(execFile);

test('CLI help and invalid arguments do not start services', async () => {
  const env = { ...process.env, FORCE_COLOR: '1' };
  delete env.NO_COLOR;
  const help = await exec(process.execPath, ['spark.mjs', '--help'], { cwd: root, env: { ...env, NO_COLOR: '1' } });
  assert.match(help.stdout, /_____  _____    ___    _____   _  __/);
  assert.match(help.stdout, /npm run event/);
  assert.doesNotMatch(help.stdout, /\x1b\[/);
  const colored = await exec(process.execPath, ['spark.mjs', '--help'], { cwd: root, env });
  assert.match(colored.stdout, /\x1b\[97m\.\x1b\[33m/);
  assert.match(colored.stdout, /\x1b\[97m\*\x1b\[33m/);
  assert.equal(colored.stdout.replace(/\x1b\[\d+m/g, ''), help.stdout);
  await assert.rejects(exec(process.execPath, ['spark.mjs', 'launch'], { cwd: root }), error => error.code === 1 && error.stderr.includes('Unknown argument'));
});

test('CLI builds, reports services, avoids duplicate servers, and shuts down its child', { timeout: 30000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spark-cli-'));
  const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DB_PATH: join(dir, 'event.sqlite') };
  delete env.SPARK_IMPORT_PATH;
  const child = spawn(process.execPath, ['spark.mjs', 'start'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  const exited = new Promise(resolve => child.once('exit', code => resolve(code)));
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  try {
    const url = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { clearInterval(poll); reject(new Error(`CLI did not become ready: ${output}`)); }, 15000);
      const poll = setInterval(() => {
        const match = output.match(/Web UI:\s+(http:\/\/localhost:\d+)\//);
        if (match) { clearTimeout(timeout); clearInterval(poll); resolve(match[1]); }
        else if (child.exitCode !== null) { clearTimeout(timeout); clearInterval(poll); reject(new Error(output)); }
      }, 30);
    });
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.app, 'spark-event-ops');
    assert.equal(health.services.database, 'ready');
    assert.equal(health.services.frontend, 'ready');
    assert.match(output, /Building the production website/);
    assert.match(output, /Match timer service\s+READY/);
    const runningEnv = { ...env, PORT: new URL(url).port };
    const status = await exec(process.execPath, ['spark.mjs', 'status'], { cwd: root, env: runningEnv });
    assert.match(status.stdout, /Event server \/ API\s+RUNNING/);
    assert.doesNotMatch(status.stdout, /Vite dev server|Control desk:|Audience:|Field setup:|served by|revision|connected screens|runs inside/);
    const colorEnv = { ...runningEnv, FORCE_COLOR: '1' };
    delete colorEnv.NO_COLOR;
    const colored = await exec(process.execPath, ['spark.mjs', 'status'], { cwd: root, env: colorEnv });
    assert.ok(colored.stdout.includes('\x1b[32mRUNNING\x1b[0m'));
    assert.ok(colored.stdout.includes('\x1b[32mREADY\x1b[0m'));
    const duplicate = await exec(process.execPath, ['spark.mjs', 'start', '--no-build'], { cwd: root, env: runningEnv });
    assert.match(duplicate.stdout, /already running this event/);
    const different = join(dir, 'other-event.sqlite');
    await assert.rejects(exec(process.execPath, ['spark.mjs', 'start', '--no-build'], {
      cwd: root, env: { ...runningEnv, SPARK_DB_PATH: different }
    }), /different or unidentified Spark event is already running/);
    assert.equal(existsSync(different), false);
    assert.equal((await (await fetch(`${url}/api/health`)).json()).eventIdentity, health.eventIdentity);
    assert.equal((await fetch(`${url}/api/health`)).status, 200);
    const updates = await fetch(`${url}/api/events`);
    const reader = updates.body.getReader();
    await reader.read();
    child.kill('SIGTERM');
    assert.equal(await exited, 0);
    while (!(await reader.read()).done) { /* Drain the closed event stream. */ }
    assert.match(output, /event server stopped/);
    await assert.rejects(fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) }));
    assert.ok(existsSync(env.SPARK_DB_PATH));
    const stopped = await exec(process.execPath, ['spark.mjs', 'status'], { cwd: root, env: { ...colorEnv, PORT: '0' } });
    assert.ok(stopped.stdout.includes('\x1b[31mSTOPPED\x1b[0m'));
    assert.ok(stopped.stdout.includes('\x1b[31mOFFLINE\x1b[0m'));
  } finally {
    if (child.exitCode === null) { child.kill('SIGTERM'); await exited; }
    rmSync(dir, { recursive: true, force: true });
  }
});
