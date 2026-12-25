import { createNexusResults } from './nexus-results.mjs';
import { VolunteerAuth } from './auth.mjs';
import { companionPath, companionSettingsPath, createCompanionApi, createCompanionSettings } from './companion-api.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';
import { advanceCountdown, completeExpiredMatches, completeExpiredBreaks, setAnnouncerReady } from './src/event-state.mjs';
import { EventDatabase, StateError, validState } from './database.mjs';
import { MAX_EVENT_IMAGE_BYTES, audienceBackgroundPath, eventImageFilename, eventImageTypes, eventLogoFilename, eventLogoKeys, eventLogoPath, eventLogoTypes, legacyLogoTypes, validEventLogoReference } from './src/image-state.mjs';
import { imageSignatureMatches, migrateEventLogos } from './event-image-files.mjs';
import { serverTimedState } from './src/server-timing-state.mjs';
import { eventTimeZone } from './src/schedule-state.mjs';
import { handleEventFile } from './event-files.mjs';
import { createSnapshot } from './src/snapshot-state.mjs';
import { heartbeatIntervalMs } from './src/event-sync-state.mjs';
import { createSparkCloud, sparkCloudPath } from './spark-cloud.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const dist = join(root, 'dist');
const port = Number(process.env.PORT || 4173);
const clients = new Map();
const fieldDisplays = new Map();
const databasePath = resolve(process.env.SPARK_DB_PATH || join(root, 'data', 'spark.sqlite'));
const database = new EventDatabase(databasePath);
const eventIdentity = createHash('sha256').update(realpathSync(databasePath)).digest('hex');
if (process.env.SPARK_RESTORE_GENERATION === '1') database.renewGeneration();
const auth = new VolunteerAuth(database.db);
const soundDirectory = join(databasePath, '..', 'sounds');
const imageDirectories = new Map(['/api/sponsors', audienceBackgroundPath, eventLogoPath].map(path => [path, join(databasePath, '..', path.split('/').at(-1))]));
const normalizeLogos = state => migrateEventLogos(state, imageDirectories.get(eventLogoPath));
const audioTypes = { 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/flac': 'flac', 'audio/webm': 'webm' };
if (!database.read().state && process.env.SPARK_IMPORT_PATH) {
  const legacy = JSON.parse(readFileSync(process.env.SPARK_IMPORT_PATH, 'utf8'));
  if (legacy?.state) database.write({ state: legacy.state, clientId: 'sqlite-migration', baseRevision: 0 });
}
const existing = database.read();
if (existing.state) {
  let state = serverTimedState(existing.state, existing.state, Date.now(), { restore: true });
  // A restart is never permission to put a previous result back on air.
  if (state.audience.mode === 'results' || state.audience.result) {
    const { result, ...audience } = state.audience;
    state = { ...state, audience: { ...audience, mode: audience.mode === 'results' ? 'blank' : audience.mode } };
  }
  try { state = normalizeLogos(state); }
  catch (error) { console.error('Could not migrate event logos:', error.message); }
  if (JSON.stringify(state) !== JSON.stringify(existing.state)) {
    database.write({ state, clientId: 'event-server', baseRevision: existing.revision });
  }
}
// Experimental scoring must not prevent the local event server from starting.
let nexus;
function disableNexus(error) {
  console.error('Nexus unavailable. Local match control remains active.', error.message);
  nexus?.close();
  nexus = null;
}
try { nexus = createNexusResults(database); }
catch (error) { disableNexus(error); }
const displayKind = url => ['field', 'audience'].find(kind => kind === url.searchParams.get('display'));
function authorizedStream(response) {
  const stream = clients.get(response);
  if (!stream || response.destroyed || response.writableEnded) return;
  if (stream.role && auth.user(stream.request)?.role !== stream.role) {
    response.end();
    return;
  }
  return stream;
}
function sendSnapshot(response, snapshot) {
  const stream = authorizedStream(response);
  if (stream) response.write(`data: ${JSON.stringify(createSnapshot(snapshot, stream.role, stream.display))}\n\n`);
}
const broadcast = snapshot => {
  for (const response of clients.keys()) sendSnapshot(response, snapshot);
  try { nexus?.sync(snapshot); }
  catch (error) { disableNexus(error); }
};
let sparkCloud;
try { sparkCloud = createSparkCloud(database, broadcast); }
catch (error) { console.error('Spark Cloud unavailable. Local match control remains active.', error.message); }
const companionSettings = createCompanionSettings({ db: database.db, environmentToken: process.env.SPARK_COMPANION_TOKEN, auth });
const companionApi = createCompanionApi({ readToken: companionSettings.readToken, database, broadcast, fieldDisplays });

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2'
};

const server = createServer(async (req, res) => {
  const url = URL.parse(req.url || '/', 'http://localhost');
  if (!url) { res.writeHead(400); res.end('Invalid request URL'); return; }
  if (url.pathname.startsWith(sparkCloudPath + '/')) {
    if (sparkCloud) return await sparkCloud.handle(req, res, url.pathname.slice(sparkCloudPath.length), () => auth.user(req));
    req.resume();
    const status = auth.user(req)?.role === 'Scorekeeper' ? 503 : 403;
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: status === 503 ? 'Spark Cloud unavailable. Check the server console.' : 'Scorekeeper access required.' }));
    return;
  }
  if (url.pathname.startsWith('/api/nexus/')) {
    try {
      if (nexus) return await nexus.handle(req, res, url.pathname.slice('/api/nexus/'.length), () => auth.user(req));
    } catch (error) { disableNexus(error); }
    if (!res.headersSent) res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Nexus unavailable. Check the server console.' }));
    return;
  }
  if (url.pathname === '/api/event-files/database' || url.pathname === '/api/event-files/config') {
    await handleEventFile(req, res, url.pathname.split('/').at(-1), database, broadcast, () => auth.user(req), normalizeLogos);
    return;
  }
  if ([companionSettingsPath, `${companionSettingsPath}/token`].includes(url.pathname)) {
    await companionSettings.handle(req, res, url.pathname); return;
  }
  if (url.pathname === companionPath || url.pathname.startsWith(`${companionPath}/`)) {
    await companionApi(req, res, url.pathname); return;
  }
  if (url.pathname === '/api/field-displays' && req.method === 'GET') {
    const fieldId = url.searchParams.get('field');
    if (!fieldId) {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify([...fieldDisplays.entries()].filter(([, connections]) => connections.size).map(([id]) => id))); return;
    }
    if (!database.read().state?.fields.some(field => field.id === fieldId)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive' });
    if (!fieldDisplays.has(fieldId)) fieldDisplays.set(fieldId, new Set());
    fieldDisplays.get(fieldId).add(res);
    res.write('retry: 1500\ndata: connected\n\n');
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 5000);
    req.on('close', () => { clearInterval(heartbeat); const connections = fieldDisplays.get(fieldId); connections?.delete(res); if (!connections?.size) fieldDisplays.delete(fieldId); });
    return;
  }
  if (url.pathname === '/api/volunteers' || url.pathname === '/api/volunteers/replace-code' || url.pathname.startsWith('/api/auth')) {
    await auth.handle(req, res, url.pathname);
    if (req.method !== 'GET') for (const response of clients.keys()) authorizedStream(response);
    return;
  }
  if (['/api/announcer-ready', '/api/events/reconcile'].includes(url.pathname) && req.method === 'POST') {
    const initialUser = auth.user(req);
    const reply = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (!['Scorekeeper', 'Announcer'].includes(initialUser?.role)) { reply(403, { error: 'Sign in as an Announcer or Scorekeeper.' }); return; }
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) { raw += chunk; if (Buffer.byteLength(raw) > 4096) { reply(413, { error: 'Request too large.' }); return; } }
      const body = JSON.parse(raw);
      const user = auth.user(req);
      if (!['Scorekeeper', 'Announcer'].includes(user?.role)) { reply(403, { error: 'Sign in as an Announcer or Scorekeeper.' }); return; }
      if (!body || typeof body !== 'object') { reply(400, { error: 'Expected a request object.' }); return; }
      if (url.pathname.endsWith('/reconcile')) {
        reply(200, createSnapshot(database.reconcile(body, user.id), user.role));
        return;
      }
      if (typeof body.matchId !== 'string' || typeof body.ready !== 'boolean') { reply(400, { error: 'Provide a match and a readiness value.' }); return; }
      const { baseRevision, generation, clientId, operationId } = body;
      const snapshot = database.write({ baseRevision, generation, clientId, operationId }, {
        operationActor: user.id,
        updateState: current => {
          if (!current) throw new StateError('No event is loaded.', 409);
          const next = setAnnouncerReady(current, body.matchId, body.ready);
          if (next === current) throw new StateError('Announcer approval is only available for an Up Next or Ready match with Announcer OK enabled.', 409);
          return next;
        }
      });
      if (!snapshot.operation) broadcast(snapshot);
      reply(200, createSnapshot(snapshot, user.role));
    } catch (error) {
      const status = error instanceof SyntaxError ? 400 : error instanceof StateError ? error.status : 500;
      if (status === 500) console.error('Could not process event operation:', error.message);
      const user = auth.user(req);
      reply(status, { ...createSnapshot(database.read(), user?.role),
        error: error instanceof SyntaxError ? 'Invalid request.' : error instanceof StateError ? error.message : 'Could not confirm the event change.' });
    }
    return;
  }
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && url.pathname.startsWith('/api/') && auth.user(req)?.role !== 'Scorekeeper') {
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'Sign in as a Scorekeeper to make changes.' })); return;
  }
  const imageRoute = url.pathname.split('/').slice(0, 3).join('/');
  const imageDirectory = imageDirectories.get(imageRoute);
  const logoUpload = imageRoute === eventLogoPath;
  if (imageDirectory && url.pathname === imageRoute && req.method === 'POST') {
    const reject = (status, error) => {
      req.resume();
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error }));
    };
    const mime = (req.headers['content-type'] || '').split(';')[0];
    const uploadTypes = logoUpload ? eventLogoTypes : eventImageTypes;
    if (!Object.hasOwn(uploadTypes, mime)) return reject(415, logoUpload ? 'Choose a PNG, JPG, WebP, GIF, or SVG logo.' : 'Choose a PNG, JPG, WebP, or GIF image.');
    const imageLabel = logoUpload ? 'Logo images' : imageRoute === audienceBackgroundPath ? 'Background images' : 'Sponsor images';
    const sizeError = () => reject(413, `${imageLabel} must be 5 MB or smaller.`);
    if (Number(req.headers['content-length']) > MAX_EVENT_IMAGE_BYTES) return sizeError();
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        bytes += chunk.length;
        if (bytes > MAX_EVENT_IMAGE_BYTES) return sizeError();
        chunks.push(chunk);
      }
      if (!bytes) return reject(400, 'The image file is empty.');
      const image = Buffer.concat(chunks);
      if (!imageSignatureMatches(image, mime)) return reject(415, 'The file does not match the selected image format.');
      if (auth.user(req)?.role !== 'Scorekeeper') return reject(403, 'Sign in as a Scorekeeper to upload images.');
      await mkdir(imageDirectory, { recursive: true });
      const filename = `${randomUUID()}.${uploadTypes[mime]}`;
      await writeFile(join(imageDirectory, filename), image, { flag: 'wx', flush: true });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ url: `${imageRoute}/${filename}` }));
    } catch (error) {
      if (req.aborted) return;
      console.error('Image upload failed:', error.message);
      reject(500, 'Could not save the image. Try again.');
    }
    return;
  }
  if (imageDirectory && url.pathname.startsWith(imageRoute + '/') && ['GET', 'HEAD'].includes(req.method)) {
    const filename = url.pathname.slice(imageRoute.length + 1);
    if (!(logoUpload ? eventLogoFilename : eventImageFilename).test(filename)) { res.writeHead(404); res.end(); return; }
    const path = join(imageDirectory, filename);
    if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
    const formats = logoUpload ? legacyLogoTypes : eventImageTypes;
    const mime = Object.keys(formats).find(key => formats[key] === extname(path).slice(1));
    const logoHeaders = logoUpload ? { 'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'" } : {};
    res.writeHead(200, { 'content-type': mime, 'content-length': statSync(path).size, 'x-content-type-options': 'nosniff', 'cache-control': 'public, max-age=31536000, immutable', ...logoHeaders });
    if (req.method === 'HEAD') res.end(); else createReadStream(path).pipe(res);
    return;
  }
  if (url.pathname === '/api/sounds' && req.method === 'POST') {
    const mime = (req.headers['content-type'] || '').split(';')[0];
    if (!Object.hasOwn(audioTypes, mime)) { res.writeHead(415); res.end('Choose an MP3, WAV, OGG, M4A, AAC, FLAC, or WebM audio file.'); return; }
    try {
      const chunks = []; let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 10 * 1024 * 1024) { res.writeHead(413); res.end('Sound files must be 10 MB or smaller.'); return; }
        chunks.push(chunk);
      }
      if (!bytes) { res.writeHead(400); res.end('The audio file is empty.'); return; }
      if (auth.user(req)?.role !== 'Scorekeeper') { res.writeHead(403); res.end('Sign in as a Scorekeeper to upload sounds.'); return; }
      await mkdir(soundDirectory, { recursive: true });
      const filename = `${randomUUID()}.${audioTypes[mime]}`;
      await writeFile(join(soundDirectory, filename), Buffer.concat(chunks));
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ url: `/api/sounds/${filename}` }));
    } catch { res.writeHead(500); res.end('Could not save the sound. Try again.'); }
    return;
  }
  if (url.pathname.startsWith('/api/sounds/') && ['GET', 'HEAD'].includes(req.method)) {
    const filename = url.pathname.slice('/api/sounds/'.length);
    if (!/^[a-f0-9-]{36}\.(mp3|wav|ogg|m4a|aac|flac|webm)$/.test(filename)) { res.writeHead(404); res.end(); return; }
    const path = join(soundDirectory, filename);
    if (!existsSync(path)) { res.writeHead(404); res.end(); return; }
    const mime = Object.keys(audioTypes).find(key => audioTypes[key] === extname(path).slice(1));
    res.writeHead(200, { 'content-type': mime, 'content-length': statSync(path).size, 'cache-control': 'public, max-age=31536000, immutable' });
    if (req.method === 'HEAD') res.end(); else createReadStream(path).pipe(res);
    return;
  }
  if (url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, app: 'spark-event-ops', eventIdentity, clients: clients.size, fieldDisplays: [...fieldDisplays.values()].reduce((total, connections) => total + connections.size, 0), storage: 'sqlite', revision: database.read().revision, services: { frontend: existsSync(join(dist, 'index.html')) ? 'ready' : 'missing', database: 'ready', timing: 'ready' } }));
    return;
  }
  if (url.pathname === '/api/clock' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ time: Date.now(), timeZone: eventTimeZone() }));
    return;
  }
  if (url.pathname === '/api/state' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store', vary: 'Cookie', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(createSnapshot(database.read(), auth.user(req)?.role, displayKind(url))));
    return;
  }
  if (url.pathname === '/api/events' && req.method === 'GET') {
    const fieldId = url.searchParams.get('field');
    if (fieldId && !database.read().state?.fields.some(field => field.id === fieldId)) { res.writeHead(404); res.end(); return; }
    if (fieldId) {
      if (!fieldDisplays.has(fieldId)) fieldDisplays.set(fieldId, new Set());
      fieldDisplays.get(fieldId).add(res);
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream', 'cache-control': 'private, no-store, no-transform',
      connection: 'keep-alive', vary: 'Cookie', 'access-control-allow-origin': '*'
    });
    res.write('retry: 1500\n\n');
    clients.set(res, { request: req, display: displayKind(url), role: auth.user(req)?.role });
    sendSnapshot(res, database.read());
    res.on('close', () => {
      clients.delete(res);
      if (fieldId) {
        const connections = fieldDisplays.get(fieldId);
        connections?.delete(res);
        if (!connections?.size) fieldDisplays.delete(fieldId);
      }
    });
    return;
  }
  if (url.pathname === '/api/events' && req.method === 'POST') {
    const chunks = [];
    try {
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 1_000_000) {
          res.writeHead(413, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'Event state is too large.' }));
          return;
        }
        chunks.push(chunk);
      }
      const user = auth.user(req);
      if (user?.role !== 'Scorekeeper') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'Sign in as a Scorekeeper to make changes.' })); return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!body || typeof body !== 'object') throw new StateError('Expected an event write request.');
      const updateState = body.editMatch === undefined ? current => {
        if (!validState(body.state)) return body.state;
        const next = current ? body.state : normalizeLogos(body.state);
        if (eventLogoKeys.some(key => next.event[key] !== current?.event[key] && !validEventLogoReference(next.event[key]))) {
          throw new StateError('Upload event logos as image files before saving.');
        }
        if (next.audience.mode === 'results') {
          if (!nexus) throw new StateError('Nexus results are unavailable.', 503);
          nexus.validateReveal(current, next);
        }
        return next;
      } : undefined;
      const snapshot = database.write(body, { stampClientTimers: true, operationActor: user.id, updateState });
      // Only acknowledge and broadcast after SQLite has committed successfully.
      if (!snapshot.operation) broadcast(snapshot);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(snapshot));
    } catch (error) {
      const status = error instanceof StateError ? error.status : error instanceof SyntaxError ? 400 : 500;
      if (status === 500) console.error('Could not save event:', error.message);
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ ...createSnapshot(database.read(), auth.user(req)?.role), error: status === 500 ? 'Could not save to the event database. Please retry.' : error.message }));
    }
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(404); res.end('Not found'); return;
  }
  if (!existsSync(join(dist, 'index.html'))) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Build the app first with `npm run build`.');
    return;
  }
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { res.writeHead(400); res.end('Invalid path'); return; }
  let target = resolve(dist, `.${pathname}`);
  if (target !== dist && !target.startsWith(`${dist}${sep}`)) target = join(dist, 'index.html');
  if (!existsSync(target) || statSync(target).isDirectory()) target = join(dist, 'index.html');
  res.writeHead(200, { 'content-type': types[extname(target)] || 'application/octet-stream', 'cache-control': 'no-cache' });
  if (req.method === 'HEAD') res.end(); else createReadStream(target).pipe(res);
});

const heartbeat = setInterval(() => {
  if (!clients.size) return;
  const frame = `event: heartbeat\ndata: ${JSON.stringify(database.head())}\n\n`;
  for (const response of clients.keys()) if (authorizedStream(response)) response.write(frame);
}, heartbeatIntervalMs);

const eventTimer = setInterval(() => {
  const current = database.read();
  if (!current.state) return;
  const now = Date.now();
  const next = completeExpiredBreaks(completeExpiredMatches(advanceCountdown(current.state, now), now), now);
  if (next === current.state) return;
  try { broadcast(database.write({ state: next, clientId: 'event-server', baseRevision: current.revision })); }
  catch (error) { console.error('Could not advance event timers:', error.message); }
}, 250);

server.listen(port, process.env.HOST || '0.0.0.0', () => {
  const actualPort = server.address().port;
  process.send?.({ type: 'listening', port: actualPort }, () => {});
  console.log(`Spark event server is running on http://localhost:${actualPort}`);
  const addresses = Object.values(networkInterfaces()).flat().filter(item => item && item.family === 'IPv4' && !item.internal).map(item => item.address);
  for (const address of addresses) console.log(`On other devices, open http://${address}:${actualPort}`);
  console.log(`SQLite database: ${databasePath}`);
  console.log('Keep this server running while the event is in progress.');
});

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  nexus?.close();
  sparkCloud?.close();
  clearInterval(eventTimer);
  clearInterval(heartbeat);
  for (const client of clients.keys()) client.end();
  for (const connections of fieldDisplays.values()) for (const display of connections) if (!display.writableEnded) display.end();
  server.close(() => { database.close(); process.exit(0); });
  setTimeout(() => server.closeAllConnections(), 5000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
if (process.channel) {
  process.on('message', message => { if (message?.type === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
}
