import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'spark package-'));
const prefix = join(work, 'install');
const data = join(work, 'event data');
const run = join(data, 'run');
const windows = process.platform === 'win32';
const installed = join(prefix, ...(windows ? [] : ['lib']), 'node_modules', 'spark-event-ops');
const shim = join(prefix, ...(windows ? ['spark.cmd'] : ['bin', 'spark']));
const env = { ...process.env, HOST: '127.0.0.1', PORT: '0', SPARK_DATA_DIR: data, NO_COLOR: '1' };
delete env.SPARK_DB_PATH;
delete env.SPARK_IMPORT_PATH;
delete env.SPARK_COMPANION_TOKEN;
const servers = new Set();

function spark(args, port = '0', overrides = {}) {
  const options = { cwd: work, env: { ...env, PORT: port, ...overrides }, timeout: 15_000 };
  if (!windows) return exec(shim, args, options);
  const command = [shim, ...args].map(value => `"${value}"`).join(' ');
  return exec(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], { ...options, windowsVerbatimArguments: true });
}

async function start(args, overrides = {}) {
  const processHandle = spawn(process.execPath, [join(installed, 'bin', 'spark.mjs'), ...args], {
    cwd: work,
    env: { ...env, ...overrides },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const closed = once(processHandle, 'close');
  servers.add(processHandle);
  closed.then(() => servers.delete(processHandle), () => servers.delete(processHandle));
  let output = '';
  processHandle.stdout.on('data', chunk => { output += chunk; });
  processHandle.stderr.on('data', chunk => { output += chunk; });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && processHandle.exitCode === null && processHandle.signalCode === null) {
    const address = output.match(/Web UI: http:\/\/localhost:(\d+)\//);
    if (address) {
      const [, port] = address;
      return { processHandle, closed, port, url: `http://127.0.0.1:${port}`, id: output.match(/Event ID: (\S+)/)?.[1] };
    }
    await delay(30);
  }
  throw new Error(`Spark did not start:\n${output}`);
}

async function stop(event) {
  assert.match((await spark(['stop', 'event'], event.port)).stdout, /Spark event stopped/);
  assert.deepEqual(await event.closed, [0, null]);
  assert.match((await spark(['status'], event.port)).stdout, /Event server \/ API\s+STOPPED/);
}

async function authStatus(event) {
  return (await fetch(`${event.url}/api/auth`)).json();
}

try {
  const npm = process.env.npm_execpath;
  assert.ok(npm, 'Run this check with npm run test:package.');
  const cache = join(work, 'npm-cache');
  const providedArchive = process.argv[2];
  let archive = providedArchive && resolve(providedArchive);
  if (!archive) {
    await exec(process.execPath, [npm, 'pack', '--cache', cache, '--pack-destination', work], { cwd: root });
    const archives = (await readdir(work)).filter(filename => filename.endsWith('.tgz'));
    assert.equal(archives.length, 1);
    archive = join(work, archives[0]);
  }
  await exec(process.execPath, [npm, 'install', '--global', '--prefix', prefix, '--cache', cache, '--offline', '--no-audit', '--no-fund', archive], { cwd: work });
  const files = await readdir(installed);
  const expectedFiles = [
    'README.md', 'auth.mjs', 'bin', 'companion-api.mjs', 'database.mjs', 'dist', 'event-files.mjs',
    'event-image-files.mjs', 'package.json', 'server.mjs', 'spark-control.mjs', 'spark.mjs', 'src'
  ];
  // npm includes the repository license automatically. Older archives may predate it.
  if (!providedArchive || files.includes('LICENSE')) expectedFiles.unshift('LICENSE');
  const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
  if (!providedArchive || manifest.files.includes('nexus.mjs')) expectedFiles.push('nexus.mjs', 'nexus-results.mjs');
  if (manifest.files.includes('SETUP.md')) expectedFiles.push('SETUP.md');
  if (manifest.files.includes('spark-cloud.mjs')) expectedFiles.push('spark-cloud.mjs');
  if (manifest.files.includes('cloud/server.mjs')) {
    expectedFiles.push('cloud');
    for (const file of ['cloud/server.mjs', 'cloud/public/index.html', 'cloud/public/app.js', 'cloud/public/styles.css', 'src/cloud-state.mjs']) {
      assert.ok(existsSync(join(installed, file)), `Installed Spark package includes ${file}`);
    }
    if (!providedArchive) {
      for (const file of ['cloud/public/device-qr.js', 'cloud/public/uqr.js']) {
        assert.ok(existsSync(join(installed, file)), `Installed Spark package includes ${file}`);
      }
    }
    const cloud = await import(pathToFileURL(join(installed, 'cloud/server.mjs')));
    assert.equal(typeof cloud.createCloudServer, 'function');
  }
  assert.deepEqual(files.sort(), expectedFiles.sort());
  assert.match((await spark(['--help'])).stdout, /Usage: spark/);
  if (Number(manifest.version.split('.')[0]) >= 2) {
    assert.equal((await spark(['--version'])).stdout.trim(), manifest.version);
  }
  await assert.rejects(spark(['run', 'event']), /No saved events/);
  assert.equal(existsSync(data), false);

  const first = await start(['new', 'event']);
  assert.ok(first.id);
  const blankEvent = await (await fetch(`${first.url}/api/state`)).json();
  assert.deepEqual(blankEvent.state.fields, []);
  assert.equal(blankEvent.state.setup, undefined);
  await assert.rejects(spark(['delete', 'event', first.id, '--yes']), /is in use/);
  const html = await (await fetch(first.url)).text();
  const [, uiScript] = html.match(/src="(\/assets\/[^"]+\.js)"/);
  assert.ok((await fetch(first.url + uiScript)).ok);
  const user = await fetch(`${first.url}/api/auth/setup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Test S' })
  });
  assert.equal(user.status, 201);
  const cookie = user.headers.get('set-cookie').split(';')[0];
  const keeperState = await (await fetch(`${first.url}/api/state`, { headers: { cookie } })).json();
  assert.equal(keeperState.state.setup.status, 'pending');
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2sAAAAASUVORK5CYII=', 'base64');
  const upload = await fetch(`${first.url}/api/audience-backgrounds`, {
    method: 'POST',
    headers: { cookie, 'content-type': 'image/png' },
    body: image
  });
  assert.equal(upload.status, 201, 'Installed server accepts audience-background uploads.');
  const { url: mediaUrl } = await upload.json();
  assert.match(mediaUrl, /^\/api\/audience-backgrounds\/[a-f0-9-]+\.png$/);
  const servedImage = await fetch(first.url + mediaUrl);
  assert.equal(servedImage.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await servedImage.arrayBuffer()), image);
  assert.match((await spark(['status'], first.port)).stdout, /Web UI\s+READY/);
  assert.match((await spark(['run', 'event'], first.port)).stdout, /already running/);
  await assert.rejects(spark(['new', 'event'], first.port), /already in use/);
  const recordFile = (await readdir(run)).find(name => name.startsWith(`${first.port}-`));
  const control = await readFile(join(run, recordFile), 'utf8');
  const response = await fetch(`http://127.0.0.1:${JSON.parse(control).port}/spark/stop`, { method: 'POST' });
  assert.equal(response.status, 404);
  const live = (await fetch(`${first.url}/api/events`)).body.getReader();
  await live.read();
  await stop(first);
  while (!(await live.read()).done) { /* Wait for the server to close the live stream. */ }
  assert.deepEqual(await readdir(run), []);
  const stale = join(run, `${first.port}-stale.json`);
  await writeFile(stale, control);
  await assert.rejects(spark(['stop', 'event'], first.port), /No CLI-managed Spark event/);
  assert.equal(existsSync(stale), false);

  const only = await start(['run', 'event'], { PORT: first.port });
  assert.equal(only.id, first.id);
  assert.equal((await authStatus(only)).setup, false);
  if (windows) await stop(only);
  else {
    only.processHandle.kill('SIGINT');
    assert.deepEqual(await only.closed, [0, null]);
  }

  const second = await start(['new', 'event']);
  assert.notEqual(first.id, second.id);
  assert.equal((await authStatus(second)).setup, true);
  await stop(second);
  const { stdout: list } = await spark(['list', 'events']);
  assert.deepEqual(list.trim().split(/\r?\n/).map(line => line.split('\t')[0]).sort(), [first.id, second.id].sort());
  await assert.rejects(spark(['run', 'event']), /Choose a saved event/);
  await assert.rejects(spark(['run', 'event', 'unknown']), /was not found/);
  const firstAgain = await start(['run', 'event', first.id]);
  const originalIdentity = (await (await fetch(firstAgain.url + '/api/health')).json()).eventIdentity;
  await assert.rejects(spark(['run', 'event'], firstAgain.port), /Choose a saved event/);
  await assert.rejects(spark(['run', 'event', 'unknown'], firstAgain.port), /was not found/);
  await assert.rejects(spark(['run', 'event', second.id], firstAgain.port), /different or unidentified Spark event is already running/);
  assert.match((await spark(['run', 'event', first.id], firstAgain.port)).stdout, /already running this event/);
  assert.equal((await (await fetch(firstAgain.url + '/api/health')).json()).eventIdentity, originalIdentity);
  await stop(firstAgain);
  for (const event of [first, second]) {
    const reopened = await start(['run', 'event', event.id]);
    assert.equal(reopened.id, event.id);
    assert.equal((await authStatus(reopened)).setup, event.id === second.id);
    await stop(reopened);
  }
  const external = await start(['run', 'event'], { SPARK_DB_PATH: join(data, 'events', first.id, 'spark.sqlite') });
  assert.equal((await authStatus(external)).setup, false);
  await stop(external);

  const other = createServer((request, response) => response.end('unrelated service'));
  try {
    other.listen(0, '127.0.0.1');
    await once(other, 'listening');
    const otherPort = String(other.address().port);
    await assert.rejects(spark(['run', 'event', first.id], otherPort), /already in use/);
    await assert.rejects(spark(['stop', 'event'], otherPort), /No CLI-managed Spark event/);
    assert.equal(await (await fetch(`http://127.0.0.1:${otherPort}`)).text(), 'unrelated service');
  } finally {
    other.close();
  }

  const firstDir = join(data, 'events', first.id);
  for (const media of ['sounds', 'sponsors']) {
    await mkdir(join(firstDir, media));
    await writeFile(join(firstDir, media, 'test-upload'), 'test upload');
  }
  await assert.rejects(spark(['delete', 'event']), /Usage: spark delete event/);
  await assert.rejects(spark(['delete', 'event', '../run', '--yes']), /was not found/);
  await assert.rejects(spark(['delete', 'event', first.id]), /Use --yes to confirm/);
  assert.ok(existsSync(join(firstDir, 'spark.sqlite')));
  const running = await start(['run', 'event', second.id]);
  const otherDatabase = join(data, 'events', second.id, 'spark.sqlite');
  const deleted = await spark(['delete', 'event', first.id, '--yes'], running.port, { SPARK_DB_PATH: otherDatabase });
  assert.match(deleted.stdout, /Deleted event/);
  assert.equal(existsSync(firstDir), false);
  const remaining = (await spark(['list', 'events'])).stdout.trim().split('\t');
  assert.deepEqual(remaining, [second.id, otherDatabase]);
  assert.equal((await authStatus(running)).setup, true);
  await assert.rejects(spark(['delete', 'event', first.id, '--yes']), /was not found/);
  await stop(running);
  console.log(`Spark package smoke test passed on ${process.platform}.`);
} finally {
  await Promise.all([...servers].map(async server => {
    const closed = once(server, 'close');
    server.kill();
    await closed;
  }));
  await rm(work, { recursive: true, force: true, maxRetries: 5 });
}
