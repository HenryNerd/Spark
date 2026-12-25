#!/usr/bin/env node
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { homedir, networkInterfaces } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { newEvent } from './src/event-state.mjs';
import { openControl, stopEvent } from './spark-control.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const exec = promisify(execFile);
const port = Number(process.env.PORT || 4173);
const host = !process.env.HOST || ['0.0.0.0', '::'].includes(process.env.HOST) ? '127.0.0.1' : process.env.HOST;
const urlHost = host.includes(':') ? `[${host}]` : host;
let serverPort = port;
const useColor = !('NO_COLOR' in process.env) && (process.env.FORCE_COLOR ? process.env.FORCE_COLOR !== '0' : process.stdout.isTTY);
const bannerArt = String.raw`
  .          *                      .                                      *
                    .       /\                         .
                           /  \
                      ____/    \____
                      ----\    /----             *
                           \  /
             /\             \/
            /  \                    _____  _____    ___    _____   _  __
           /    \                  |  ___||  _  |  / _ \  |  _  | | |/ /
       ___/      \___              | |___ | |_| | | |_| | | |_| | |   /
 _____/              \_____        |___  ||  ___| |  _  | |  _  / |   \
 -----\              /-----         ___| || |     | | | | | \ \ | |\ \
       ---\      /---              |_____||_|     |_| |_| |_|  \_\|_| \_\
           \    /
            \  /                *                               .
             \/          .                         *
    *                                    .                              *
                .                *                          .
`;
const banner = useColor
  ? `\x1b[33m${bannerArt.replace(/[.*]/g, star => `\x1b[97m${star}\x1b[33m`)}\x1b[0m`
  : bannerArt;

function help(packaged) {
  console.log(banner);
  if (packaged) {
    console.log(`Usage: spark <command>

  new event                        Create and start a fresh event.
  run event [event-id]             Reopen a saved event.
  stop event                       Stop the Spark event on PORT from another terminal.
  list events                      List saved event IDs and database paths.
  recover access [event-id] [--volunteer <name-or-id>]
                                   Issue a new code for an existing Scorekeeper.
  delete event <event-id> [--yes]  Permanently delete a saved event and its uploads.
  status                           Show service statuses on PORT.
  --version                        Show the installed Spark version.
  --help                           Show this help.

Keep the dashboard open while running an event. Press Ctrl+C to stop it.
PORT defaults to 4173. SPARK_DATA_DIR defaults to .spark in your home directory.
Set SPARK_DB_PATH to open an existing database with spark run event.
HOST, SPARK_IMPORT_PATH, and SPARK_COMPANION_TOKEN are passed to the server.`);
    return;
  }
  console.log(`Usage: node spark.mjs [start|status|help] [--no-build]

  start       Build the app, start the event server, and show live statuses.
  status      Show service statuses without starting anything.
  --no-build  Start using the existing production build.
  --version   Show the Spark version.

  npm run event             Start everything needed for an event.
  npm run new event         Check npm for updates, install dependencies, and start a fresh event.
  npm run spark -- status   Check services.
  npm run spark -- recover access [event-id] [--volunteer <name-or-id>]
                            Issue a new code for an existing Scorekeeper.

Keep the terminal open. Ctrl+C stops the server started by this tool.
PORT, HOST, SPARK_DB_PATH, SPARK_IMPORT_PATH, and SPARK_COMPANION_TOKEN are passed to the server.`);
}

async function probe(url, json = false) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    const body = json ? await response.json().catch(() => null) : await response.text();
    return { reachable: true, ok: response.ok, body };
  } catch { return { reachable: false, ok: false, body: null }; }
}

async function status() {
  const event = await probe(`http://${urlHost}:${serverPort}/api/health`, true);
  const health = event.ok && event.body?.app === 'spark-event-ops' ? event.body : null;
  const services = health?.services;
  const rows = [
    ['Event server / API', health ? 'RUNNING' : event.reachable ? 'PORT IN USE' : 'STOPPED'],
    ['Web UI', services?.frontend === 'ready' ? 'READY' : health ? 'MISSING BUILD' : 'OFFLINE'],
    ['SQLite database', services?.database === 'ready' ? 'READY' : 'OFFLINE'],
    ['Live updates', health ? 'READY' : 'OFFLINE'],
    ['Match timer service', services?.timing === 'ready' ? 'READY' : 'OFFLINE'],
    ['Field displays', health ? 'READY' : 'OFFLINE']
  ];
  return { health, event, rows };
}

function colorStatus(state) {
  if (!useColor) return state;
  return `\x1b[${['READY', 'RUNNING'].includes(state) ? 32 : 31}m${state}\x1b[0m`;
}

let lastPanel = '';
function render(snapshot, live = false, eventInfo) {
  const lines = [banner, ...snapshot.rows.map(([name, state]) => `  ${name.padEnd(24)} ${colorStatus(state)}`), ''];
  if (snapshot.health) {
    lines.push(`  Web UI: http://${host === '127.0.0.1' ? 'localhost' : urlHost}:${serverPort}/`);
    if (!process.env.HOST || ['0.0.0.0', '::'].includes(process.env.HOST)) {
      const addresses = new Set(Object.values(networkInterfaces()).flat().filter(item => item?.family === 'IPv4' && !item.internal).map(item => item.address));
      for (const address of addresses) lines.push(`  Web UI (network): http://${address}:${serverPort}/`);
    }
  }
  if (eventInfo && snapshot.health) {
    lines.push(`  Event database: ${eventInfo.databasePath}`);
    if (eventInfo.id) lines.push(`  Event ID: ${eventInfo.id}`, `  To reopen it: spark run event ${eventInfo.id}`);
    if (port === 0) lines.push(`  To stop from another terminal, set PORT=${serverPort} and run spark stop event.`);
  }

  const panel = lines.join('\n');
  if (panel === lastPanel) return;
  lastPanel = panel;
  if (live && process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[H');
  console.log(panel);
}

let child;
let stopping = false;
function stop(signal) {
  if (stopping) return;
  stopping = true;
  if (child?.connected) child.send({ type: 'shutdown' }, () => {});
  else if (child && !child.channel) child.kill(signal || 'SIGTERM');
}

function runStep(args) {
  return new Promise((resolve, reject) => {
    child = spawn(process.execPath, args, { cwd: root, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => resolve(code ?? 1));
  }).finally(() => { child = undefined; });
}

async function updateNpm(npm) {
  console.log('\n  Checking for a compatible npm update…\n');
  let installer = npm;
  const registryOptions = ['--no-update-notifier', '--fetch-retries=0', '--fetch-timeout=10000'];
  try {
    const { stdout: globalRoot } = await exec(process.execPath, [npm, 'root', '--global'], { cwd: root });
    const globalNpm = join(globalRoot.trim(), 'npm', 'bin', 'npm-cli.js');
    if (existsSync(globalNpm)) installer = globalNpm;
    if (stopping) return installer;
    const { stdout: versionOutput } = await exec(process.execPath, [installer, '--version'], { cwd: root });
    const version = versionOutput.trim();
    const current = version.match(/^(\d+\.\d+\.\d+)(-[\w.-]+)?$/);
    if (!current) throw new Error('Could not determine the npm version.');
    if (stopping) return installer;
    const { stdout } = await exec(process.execPath, [
      installer, 'view', 'npm@latest', 'version', '--no-json', ...registryOptions
    ], { cwd: root });
    const latest = stdout.trim();
    if (!/^\d+\.\d+\.\d+$/.test(latest)) {
      throw new Error('Could not determine the latest stable npm version.');
    }
    const order = latest.localeCompare(current[1], 'en', { numeric: true });
    if (stopping || order < 0 || (order === 0 && !current[2])) return installer;
    const code = await runStep([
      installer, 'install', '--global', '--tag=latest', '--engine-strict', '--no-force',
      '--no-audit', '--no-fund', ...registryOptions, `npm@>${version} <=${latest}`
    ]);
    if (stopping) return installer;
    if (code !== 0) throw new Error('npm could not install an update.');
    return globalNpm;
  } catch (error) {
    if (!stopping) console.warn(`  ${error.message} Continuing with the existing npm.\n`);
    return installer;
  }
}

async function createEvent(eventsDir) {
  const { EventDatabase } = await import('./database.mjs');
  if (stopping) return;
  const date = new Date().toISOString().slice(0, 10);
  mkdirSync(eventsDir, { recursive: true, mode: 0o700 });
  const eventDir = mkdtempSync(join(eventsDir, `event-${date}-`));
  const databasePath = join(eventDir, 'spark.sqlite');
  const database = new EventDatabase(databasePath);
  try {
    database.write({ state: newEvent(), clientId: 'spark-cli', baseRevision: 0 });
  } finally {
    database.close();
  }
  return { id: basename(eventDir), databasePath };
}

function savedEvents(eventsDir) {
  if (!existsSync(eventsDir)) return [];
  return readdirSync(eventsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && /^[\w-]+$/.test(entry.name))
    .map(entry => ({ id: entry.name, databasePath: join(eventsDir, entry.name, 'spark.sqlite') }))
    .filter(event => statSync(event.databasePath, { throwIfNoEntry: false })?.isFile())
    .sort((left, right) => left.id.localeCompare(right.id));
}

function findSavedEvent(events, id) {
  const event = events.find(candidate => candidate.id === id);
  if (!event) throw new Error(`Event "${id}" was not found. Run spark list events for saved IDs.`);
  return event;
}

function selectEvent(eventsDir, id) {
  if (process.env.SPARK_DB_PATH) {
    if (id) throw new Error('Use an event ID or SPARK_DB_PATH to select a database.');
    const databasePath = resolve(process.env.SPARK_DB_PATH);
    if (!statSync(databasePath, { throwIfNoEntry: false })?.isFile()) throw new Error(`Event database not found: ${databasePath}`);
    return { databasePath };
  }
  const events = savedEvents(eventsDir);
  if (id) return findSavedEvent(events, id);
  if (events.length === 1) return events[0];
  if (!events.length) throw new Error('No saved events. Run spark new event to create one.');
  throw new Error(`Choose a saved event by running one of these commands:\n${events.map(event => `  spark run event ${event.id}`).join('\n')}`);
}

async function recoverAccess(args, dataDir) {
  const argsWithoutCommand = args.slice(2);
  const eventId = argsWithoutCommand[0]?.startsWith('--') ? undefined : argsWithoutCommand.shift();
  const [option, volunteer] = argsWithoutCommand;
  if (argsWithoutCommand.length && (argsWithoutCommand.length !== 2 || option !== '--volunteer' || !volunteer)) {
    throw new Error('Usage: spark recover access [event-id] [--volunteer <name-or-id>]');
  }
  const eventsDir = join(dataDir || join(root, 'data'), 'events');
  const databasePath = dataDir || eventId || process.env.SPARK_DB_PATH
    ? selectEvent(eventsDir, eventId).databasePath : join(root, 'data', 'spark.sqlite');
  if (!statSync(databasePath, { throwIfNoEntry: false })?.isFile()) throw new Error(`Event database not found: ${databasePath}`);
  const { DatabaseSync } = await import('node:sqlite');
  const { VolunteerAuth } = await import('./auth.mjs');
  const databaseUrl = pathToFileURL(databasePath);
  databaseUrl.searchParams.set('mode', 'rw');
  const database = new DatabaseSync(databaseUrl.href);
  try {
    database.exec('PRAGMA busy_timeout = 5000');
    if (!database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'volunteers'").get()) {
      throw new Error('No Scorekeeper has been created for this event. Open Spark to set up the first Scorekeeper.');
    }
    const keepers = database.prepare("SELECT id, name FROM volunteers WHERE role = 'Scorekeeper' ORDER BY name").all();
    if (!keepers.length) throw new Error('No Scorekeeper has been created for this event. Open Spark to set up the first Scorekeeper.');
    const choices = volunteer ? keepers.filter(user => user.id === volunteer || user.name.toLowerCase() === volunteer.toLowerCase()) : keepers;
    if (choices.length !== 1) throw new Error(`Use --volunteer to select an existing Scorekeeper by ID:\n${keepers.map(user => `  ${user.name}\t${user.id}`).join('\n')}`);
    const recovered = new VolunteerAuth(database).replaceCode(choices[0].id, 'Scorekeeper');
    if (!recovered) throw new Error('The account changed. Run recovery again to select an existing Scorekeeper.');
    console.log(`New login code for ${recovered.name}: ${recovered.code}`);
  } finally {
    database.close();
  }
}

async function confirmEventDeletion(eventDir) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    throw new Error('Use --yes to confirm permanent deletion outside an interactive terminal.');
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const close = () => prompt.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  try {
    return await new Promise(resolve => {
      prompt.once('close', () => resolve(false));
      prompt.question(`Permanently delete ${eventDir} and all its contents? [y/N] `, answer => {
        resolve(/^y(?:es)?$/i.test(answer.trim()));
      });
    });
  } finally {
    close();
    process.off('SIGINT', close);
    process.off('SIGTERM', close);
  }
}

async function deleteEvent(eventsDir, id, confirmed) {
  const { databasePath } = findSavedEvent(savedEvents(eventsDir), id);
  const eventDir = dirname(databasePath);
  if (!confirmed && !await confirmEventDeletion(eventDir)) {
    console.log('Deletion cancelled.');
    return;
  }

  const { DatabaseSync } = await import('node:sqlite');
  if (stopping) return;
  if (!lstatSync(eventDir, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(databasePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Event "${id}" must have a regular database file in its saved event folder.`);
  }
  const databaseUrl = pathToFileURL(databasePath);
  databaseUrl.searchParams.set('mode', 'rw');
  const database = new DatabaseSync(databaseUrl.href);
  try {
    // Exclusive locking mode also checks for idle WAL connections on other ports.
    database.exec('PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;');
  } catch (error) {
    if (error.errcode === 5) throw new Error(`Event "${id}" is in use. Stop its server before deleting it.`);
    throw error;
  } finally {
    database.close();
  }

  const removedDir = join(eventsDir, `.deleting-${id}-${randomUUID()}`);
  renameSync(eventDir, removedDir);
  try {
    rmSync(removedDir, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    throw new Error(`Could not finish deleting "${id}". Remaining files are in ${removedDir}. ${error.message}`);
  }
  console.log(`Deleted event "${id}".`);
}

async function start({ newEvent = false, noBuild = false, dataDir, eventId } = {}) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 13)) {
    throw new Error(`Spark requires Node.js 22.13 or later for built-in SQLite. This command is using Node.js ${process.version} (${process.execPath}). Upgrade Node in this terminal and retry.`);
  }
  if (!isBuiltin('node:sqlite')) {
    throw new Error(`Built-in SQLite is unavailable in Node.js ${process.version}. Remove --no-experimental-sqlite from NODE_OPTIONS if set, or use an official Node.js release.`);
  }
  const eventsDir = join(dataDir || join(root, 'data'), 'events');
  const requested = !newEvent && dataDir ? selectEvent(eventsDir, eventId) : undefined;
  const requestedPath = requested?.databasePath || resolve(process.env.SPARK_DB_PATH || join(root, 'data', 'spark.sqlite'));
  const before = await status();
  if (stopping) return;
  if (before.health && !newEvent) {
    const canonicalPath = existsSync(requestedPath) ? realpathSync(requestedPath) : requestedPath;
    const identity = createHash('sha256').update(canonicalPath).digest('hex');
    if (before.health.eventIdentity !== identity) {
      throw new Error(`A different or unidentified Spark event is already running on port ${port}. Requested event: ${requested?.id || requestedPath}. Use another PORT to run it separately.`);
    }
    render(before, false, requested);
    console.log('\n  Spark is already running this event.');
    return;
  }
  if (before.event.reachable) throw new Error(`Port ${port} is already in use. Stop that service or choose a different PORT.`);
  if (newEvent && !dataDir) {
    const npm = process.env.npm_execpath;
    if (!npm) throw new Error('Run npm run new event to set up a new event.');
    const installer = await updateNpm(npm);
    if (stopping) return;
    console.log('\n  Installing Spark dependencies…\n');
    const code = await runStep([installer, 'ci', '--no-audit', '--no-fund']);
    if (stopping) return;
    if (code !== 0) throw new Error('Dependency installation failed. No event was created.');
  }
  if (!noBuild && !dataDir) {
    if (!existsSync(join(root, 'node_modules/vite/bin/vite.js'))) throw new Error('Dependencies are missing. Run npm install first.');
    console.log(banner, '\n  Building the production website…\n');
    const code = await runStep([join(root, 'node_modules/vite/bin/vite.js'), 'build']);
    if (stopping) return;
    if (code !== 0) throw new Error('Build failed. The event server was not started.');
  }
  if (!existsSync(join(root, 'dist/index.html'))) {
    throw new Error(dataDir ? 'The installed package is missing the web UI. Reinstall Spark.' : 'No production build found. Run npm run build or omit --no-build.');
  }
  const eventInfo = newEvent ? await createEvent(eventsDir) : requested;
  if (stopping) return;
  if (newEvent && !dataDir) {
    const location = relative(root, eventInfo.databasePath);
    console.log(`\n  New event database: ${location}`);
    console.log(`  To reopen it: SPARK_DB_PATH="${location}" npm run event\n`);
  }
  const env = eventInfo ? { ...process.env, SPARK_DB_PATH: eventInfo.databasePath } : process.env;
  await runServer(env, dataDir, eventInfo);
}

async function runServer(env, dataDir, eventInfo) {
  let output = '';
  let exited = false;
  let exitCode = 0;
  let listening = false;
  child = spawn(process.execPath, [join(root, 'server.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const closed = new Promise(resolve => {
    child.once('close', code => {
      exited = true;
      exitCode = code ?? (stopping ? 0 : 1);
      child = undefined;
      resolve();
    });
  });
  child.on('error', error => { output += error.message; });
  child.on('message', message => {
    if (message?.type !== 'listening') return;
    serverPort = message.port;
    listening = true;
  });
  child.stdout.on('data', chunk => { output = (output + chunk).slice(-12000); });
  child.stderr.on('data', chunk => { output = (output + chunk).slice(-12000); });
  const deadline = Date.now() + 10000;
  let ready = false;
  let closeControl;
  try {
    while (!exited && !stopping) {
      if (listening) {
        const snapshot = await status();
        if (exited || stopping) break;
        if (!ready && snapshot.health) {
          if (dataDir) {
            closeControl = await openControl(dataDir, serverPort, async () => {
              stop();
              await closed;
              if (exitCode !== 0) throw new Error('Event server did not stop cleanly.');
            });
          }
          ready = true;
        }
        render(snapshot, true, dataDir ? eventInfo : undefined);
      }
      if (!ready && Date.now() > deadline) throw new Error(`Server did not become healthy.\n${output}`);
      await new Promise(resolve => setTimeout(resolve, ready ? 1000 : 100));
    }
    await closed;
  } finally {
    if (!exited) { stop(); await closed; }
    await closeControl?.();
  }
  if (stopping && exitCode === 0) console.log('\n  Spark event server stopped.');
  else { console.error(`\n  Event server exited (code ${exitCode}).\n${output}`); process.exitCode = exitCode || 1; }
}

async function runPackaged(args) {
  const [command, subject, eventId, option] = args;
  const dataDir = resolve(process.env.SPARK_DATA_DIR || join(homedir(), '.spark'));
  if (command === 'status' && args.length === 1) return render(await status());
  if (command === 'list' && subject === 'events' && args.length === 2) {
    const events = savedEvents(join(dataDir, 'events'));
    if (!events.length) console.log('No saved events. Run spark new event to create one.');
    for (const event of events) console.log(`${event.id}\t${event.databasePath}`);
    return;
  }
  if (command === 'new' && subject === 'event' && args.length === 2) return start({ dataDir, newEvent: true });
  if (command === 'recover' && subject === 'access') return recoverAccess(args, dataDir);
  if (command === 'run' && subject === 'event' && args.length <= 3) return start({ dataDir, eventId });
  if (command === 'delete' && subject === 'event') {
    if (!eventId || eventId.startsWith('--') || !(args.length === 3 || (args.length === 4 && option === '--yes'))) {
      throw new Error('Usage: spark delete event <event-id> [--yes]');
    }
    return deleteEvent(join(dataDir, 'events'), eventId, option === '--yes');
  }
  if (command === 'stop' && subject === 'event' && args.length === 2) {
    if (port === 0) throw new Error('Set PORT to the actual port shown in the event dashboard.');
    await stopEvent(dataDir, port);
    console.log(`Spark event stopped on port ${port}.`);
    return;
  }
  throw new Error('Unknown command. Run spark --help for usage.');
}

export async function runCli({ packaged = false } = {}) {
  const args = process.argv.slice(2);
  const onInterrupt = () => stop('SIGINT');
  const onTerminate = () => stop('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  try {
    if (args.length === 1 && ['--version', '-v'].includes(args[0])) {
      console.log(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version);
      return;
    }
    const command = args.find(arg => !arg.startsWith('-')) || 'start';
    if (args.includes('--help') || args.includes('-h') || command === 'help' || (packaged && !args.length)) return help(packaged);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer between 0 and 65535.');
    if (packaged) return await runPackaged(args);
    if (args[0] === 'recover' && args[1] === 'access') return await recoverAccess(args);
    if (command === 'new') {
      if (args.length === 2 && args[0] === 'new' && args[1] === 'event') await start({ newEvent: true });
      else throw new Error('Use npm run new event to set up a new event.');
    } else {
      const unknown = args.find(arg => !['start', 'status', '--no-build'].includes(arg));
      if (unknown) throw new Error(`Unknown argument: ${unknown}. Use --help for usage.`);
      if (command === 'status') render(await status());
      else await start({ noBuild: args.includes('--no-build') });
    }
  } catch (error) {
    console.error(`\n  Spark: ${error.message}`);
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await runCli();
