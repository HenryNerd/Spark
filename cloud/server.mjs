import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { cloudPlanFor, validateCloudPlan } from '../src/cloud-state.mjs';
import { freshEvent } from '../src/event-state.mjs';

const derivePassword = promisify(scrypt);
const sessionAge = 24 * 60 * 60 * 1000;
const inviteAge = 7 * sessionAge;
const setupAge = 30 * 60 * 1000;
const loginWindow = 5 * 60 * 1000;
const publicRoot = fileURLToPath(new URL('public/', import.meta.url));
const credentialPattern = /^[A-Za-z0-9_-]{43}$/;
const validCredential = value => typeof value === 'string' && credentialPattern.test(value);
const cookieName = 'spark_cloud_session';
const roles = ['scorekeeper', 'queueLead', 'queuer', 'volunteer'];
const inviters = ['organizer', 'scorekeeper', 'queueLead'];
const canInvite = (role, target) => role === 'organizer' ||
  role === 'scorekeeper' && ['queueLead', 'queuer', 'volunteer'].includes(target) ||
  role === 'queueLead' && target === 'queuer';
const canManage = (user, row) => row.role !== 'organizer' && row.id !== user.id &&
  (user.role === 'organizer' || row.invited_by === user.id && canInvite(user.role, row.role));
const queueRoles = ['queueLead', 'queuer'];
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const cookieValue = req => req.headers.cookie?.split(';').map(part => part.trim())
  .find(part => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
const bearerValue = req => req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
const actor = user => user ? { id: user.id, email: user.email, role: user.role } : null;
const validPassword = value => typeof value === 'string' && value.length >= 12 && value.length <= 256;
const normalizeEmail = value => typeof value === 'string' && value.length <= 254 &&
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim()) ? value.trim().toLowerCase() : null;
const validRevision = value => Number.isSafeInteger(value) && value >= 0;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const refuse = (status, message) => { throw new RequestError(status, message); };

async function passwordRecord(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: (await derivePassword(password, salt, 32)).toString('hex') };
}

async function body(req, limit = 32 * 1024) {
  if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') {
    refuse(415, 'Send JSON with Content-Type application/json.');
  }
  if (Number(req.headers['content-length']) > limit) refuse(413, 'This update is too large.');
  let length = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) { req.resume(); refuse(413, 'This update is too large.'); }
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { refuse(400, 'Send a valid JSON object.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) refuse(400, 'Send a valid JSON object.');
  return value;
}

function readPlan(value, options) {
  try { return validateCloudPlan(value, options); }
  catch (error) { refuse(400, error.message); }
}

function transaction(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    db.exec('COMMIT');
    return result;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

function createTables(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS cloud_event (
      slot INTEGER PRIMARY KEY CHECK (slot = 1),
      id TEXT NOT NULL UNIQUE,
      draft_revision INTEGER NOT NULL DEFAULT 0,
      draft_json TEXT NOT NULL CHECK (json_valid(draft_json)),
      setup_hash TEXT,
      setup_expires_at INTEGER,
      credential_hash TEXT,
      generation TEXT,
      revision INTEGER,
      plan_json TEXT CHECK (plan_json IS NULL OR json_valid(plan_json)),
      last_synced_at INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS cloud_users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('organizer','scorekeeper','queueLead','queuer','volunteer')),
      salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      invited_by TEXT,
      disabled_at INTEGER
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS cloud_one_organizer ON cloud_users(role) WHERE role = 'organizer';
    CREATE TABLE IF NOT EXISTS cloud_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES cloud_users(id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS cloud_invites (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      role TEXT NOT NULL CHECK (role IN ('scorekeeper','queueLead','queuer','volunteer')),
      token_hash TEXT NOT NULL UNIQUE,
      invited_by TEXT NOT NULL REFERENCES cloud_users(id),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS cloud_queue (
      match_id TEXT NOT NULL,
      team_number TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (match_id, team_number)
    ) STRICT;
  `);
}

export async function createCloudServer({ dbPath, organizerEmail, organizerPassword, origin } = {}) {
  if (!dbPath) throw new Error('Choose a Spark Cloud database path.');
  const configured = origin ? new URL(origin) : null;
  if (configured && (configured.origin !== origin || !['https:', 'http:'].includes(configured.protocol) ||
      configured.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(configured.hostname))) {
    throw new Error('SPARK_CLOUD_ORIGIN must be an HTTPS origin, or a local HTTP origin for development.');
  }
  const secureCookie = configured?.protocol === 'https:' ? '; Secure' : '';
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(dbPath);
  try {
    createTables(db);
    db.prepare('INSERT OR IGNORE INTO cloud_event (slot,id,draft_json) VALUES (1,?,?)')
      .run(randomUUID(), JSON.stringify(cloudPlanFor(freshEvent())));
    if (!db.prepare("SELECT 1 FROM cloud_users WHERE role = 'organizer'").get()) {
      const email = normalizeEmail(organizerEmail);
      if (!email || !validPassword(organizerPassword)) {
        throw new Error('Set SPARK_CLOUD_ORGANIZER and SPARK_CLOUD_PASSWORD (12 or more characters) to create the first organizer.');
      }
      const { salt, hash } = await passwordRecord(organizerPassword);
      db.prepare("INSERT OR IGNORE INTO cloud_users (id,email,role,salt,password_hash) VALUES (?,?,'organizer',?,?)")
        .run(randomUUID(), email, salt, hash);
    }
  } catch (error) { db.close(); throw error; }

  const head = db.prepare('SELECT * FROM cloud_event WHERE slot = 1');
  const selectQueue = db.prepare('SELECT match_id AS matchId, team_number AS teamNumber, 1 AS present, updated_at AS updatedAt FROM cloud_queue ORDER BY match_id,team_number');
  const deleteQueue = db.prepare('DELETE FROM cloud_queue WHERE match_id = ? AND team_number = ?');
  const sessionUser = db.prepare(`SELECT u.* FROM cloud_users u JOIN cloud_sessions s ON s.user_id = u.id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`);
  const getUser = req => {
    const value = cookieValue(req);
    return validCredential(value) ? sessionUser.get(digest(value), Date.now()) : null;
  };
  const requireUser = (req, allowed) => {
    const user = getUser(req);
    if (!user) refuse(401, 'Sign in to use Spark Cloud.');
    if (allowed && !allowed.includes(user.role)) refuse(403, 'Your volunteer role does not have access.');
    return user;
  };
  const sessionCookie = (value, maxAge) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookie}`;
  const createSession = user => {
    const value = token();
    db.prepare('DELETE FROM cloud_sessions WHERE expires_at <= ?').run(Date.now());
    db.prepare('INSERT INTO cloud_sessions VALUES (?,?,?)').run(digest(value), user.id, Date.now() + sessionAge);
    return sessionCookie(value, sessionAge / 1000);
  };
  function reply(res, data, status = 200, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
      'x-content-type-options': 'nosniff', ...headers });
    res.end(JSON.stringify(data));
  }
  const activePlan = current => JSON.parse(current.plan_json || current.draft_json);
  const queue = () => selectQueue.all().map(item => ({ ...item, present: true }));
  const view = current => ({
    eventId: current.id, phase: current.generation ? 'live' : current.credential_hash ? 'paired' : 'draft',
    draftRevision: current.draft_revision, plan: activePlan(current), queue: queue(),
    lastSyncedAt: current.last_synced_at
  });
  const queueMatchHasTeam = (match, teamNumber) => match && ['Robot Round', 'Practice'].includes(match.type) &&
    (match.teamA === teamNumber || match.teamB === teamNumber);
  const knownQueueMatch = (plan, matchId, teamNumber) => plan.teams.some(team => team.number === teamNumber) &&
    queueMatchHasTeam(plan.matches.find(match => match.id === matchId), teamNumber);
  function clearChangedQueue(previous, next) {
    const oldMatches = new Map(previous.matches.map(match => [match.id, match]));
    const newMatches = new Map(next.matches.map(match => [match.id, match]));
    const newTeams = new Set(next.teams.map(team => team.number));
    for (const item of selectQueue.all()) {
      const before = oldMatches.get(item.matchId);
      const after = newMatches.get(item.matchId);
      if (!newTeams.has(item.teamNumber) || !queueMatchHasTeam(after, item.teamNumber) || !before ||
          ['teamA', 'teamB', 'fieldId', 'type'].some(key => before[key] !== after[key])) {
        deleteQueue.run(item.matchId, item.teamNumber);
      }
    }
  }
  function setupPlan(current) {
    const plan = JSON.parse(current.draft_json);
    if (!plan.event.date || !plan.event.timeZone || !plan.fields.length) {
      refuse(409, 'Set the event date, time zone, and at least one field before connecting Spark.');
    }
    return plan;
  }
  const attempts = new Map();
  let activePasswordChecks = 0;
  function throttle(req, category, limit = 60) {
    const now = Date.now();
    for (const [key, entry] of attempts) if (entry.deadline <= now) attempts.delete(key);
    const address = req.socket.remoteAddress || 'unknown';
    const key = `${category}:${address}`;
    const entry = attempts.get(key) || { deadline: now + loginWindow, count: 0 };
    if (entry.count >= limit || attempts.size > 5000) refuse(429, 'Too many attempts. Try again in a few minutes.');
    entry.count++;
    attempts.set(key, entry);
  }
  async function usePasswordCheck(operation) {
    if (activePasswordChecks >= 6) refuse(429, 'Too many sign-ins in progress. Try again shortly.');
    activePasswordChecks++;
    try { return await operation(); }
    finally { activePasswordChecks--; }
  }
  const expectedOrigin = req => configured?.origin || `http://${req.headers.host}`;
  function browserMutation(req) {
    if (req.headers['sec-fetch-site'] === 'cross-site' ||
        req.headers.origin && req.headers.origin !== expectedOrigin(req)) {
      refuse(403, 'Open Spark Cloud directly to make changes.');
    }
  }

  async function handleBridge(req, res, route) {
    if (req.method !== 'POST') refuse(405, 'Use POST for Spark sync.');
    if (route === '/claim') {
      throttle(req, 'setup');
      const { code, credential } = await body(req);
      if (typeof code !== 'string' || !/^[A-F0-9]{20}$/.test(code) || !validCredential(credential)) {
        refuse(400, 'Enter the setup code and a valid Spark connection credential.');
      }
      const result = transaction(db, () => {
        const current = head.get();
        const codeHash = digest(code);
        const connectionHash = digest(credential);
        if (codeHash !== current.setup_hash || (!current.credential_hash && Date.now() >= current.setup_expires_at)) {
          refuse(401, 'The setup code is invalid or expired. Ask the organizer for a new code.');
        }
        if (current.credential_hash && connectionHash !== current.credential_hash) {
          refuse(409, 'This setup code was already claimed by another Spark server.');
        }
        if (!current.credential_hash) db.prepare('UPDATE cloud_event SET credential_hash=? WHERE slot=1').run(connectionHash);
        return { eventId: current.id, plan: setupPlan(current), draftRevision: current.draft_revision };
      });
      return reply(res, result);
    }
    if (!['/activate', '/sync'].includes(route)) refuse(404, 'Spark sync route not found.');
    const credential = bearerValue(req);
    if (!credential || digest(credential) !== head.get().credential_hash) refuse(401, 'Spark is not connected to this event.');
    const { eventId, generation, revision, plan } = await body(req, 2 * 1024 * 1024);
    if (typeof generation !== 'string' || !generation || generation.length > 128 || !validRevision(revision)) {
      refuse(400, 'Send a valid event generation and confirmed revision.');
    }
    const result = transaction(db, () => {
      const current = head.get();
      if (digest(credential) !== current.credential_hash) refuse(401, 'Spark is not connected to this event.');
      if (eventId !== current.id || current.generation && current.generation !== generation) {
        refuse(409, 'This Spark database does not match the online event.');
      }
      if (route === '/sync' && !current.generation) refuse(409, 'Finish Spark setup before syncing.');
      if (current.generation && revision < current.revision) refuse(409, 'This Spark revision is older than the online copy.');
      const now = Date.now();
      if (!current.generation || revision > current.revision) {
        const next = readPlan(plan, { live: true });
        clearChangedQueue(activePlan(current), next);
        db.prepare('UPDATE cloud_event SET generation=?,revision=?,plan_json=?,last_synced_at=? WHERE slot=1')
          .run(generation, revision, JSON.stringify(next), now);
      } else db.prepare('UPDATE cloud_event SET last_synced_at=? WHERE slot=1').run(now);
      return { eventId: current.id, revision, queue: queue() };
    });
    return reply(res, result);
  }

  async function handleApi(req, res, path) {
    const method = req.method;
    if (path.startsWith('/api/bridge/')) return handleBridge(req, res, path.slice('/api/bridge'.length));
    if (!['GET', 'HEAD'].includes(method)) browserMutation(req);
    if (path === '/api/health' && method === 'GET') return reply(res, { ok: true });
    if (path === '/api/session' && method === 'GET') return reply(res, { user: actor(getUser(req)) });
    if (path === '/api/login' && method === 'POST') {
      throttle(req, 'login', 600);
      const input = await body(req);
      const email = normalizeEmail(input.email);
      if (email) throttle(req, `login:${digest(email)}`, 15);
      if (!email || !validPassword(input.password)) refuse(401, 'The email or password is incorrect.');
      const user = db.prepare('SELECT * FROM cloud_users WHERE email=? AND disabled_at IS NULL').get(email);
      const work = await usePasswordCheck(() => derivePassword(input.password, user?.salt || '00000000000000000000000000000000', 32));
      if (!user || !timingSafeEqual(work, Buffer.from(user.password_hash, 'hex')) ||
          !db.prepare('SELECT id FROM cloud_users WHERE id=? AND disabled_at IS NULL').get(user.id)) {
        refuse(401, 'The email or password is incorrect.');
      }
      return reply(res, { user: actor(user) }, 200, { 'set-cookie': createSession(user) });
    }
    if (path === '/api/logout' && method === 'POST') {
      const value = cookieValue(req);
      if (validCredential(value)) db.prepare('DELETE FROM cloud_sessions WHERE token_hash=?').run(digest(value));
      return reply(res, { user: null }, 200, { 'set-cookie': sessionCookie('', 0) });
    }
    if (path === '/api/invites/accept' && method === 'POST') {
      throttle(req, 'invite');
      const input = await body(req);
      if (!validCredential(input.token) || !validPassword(input.password)) {
        refuse(400, 'Use a valid invitation and a password of 12 to 256 characters.');
      }
      const find = db.prepare(`SELECT i.* FROM cloud_invites i JOIN cloud_users u ON i.invited_by = u.id
        WHERE i.token_hash=? AND i.expires_at>? AND u.disabled_at IS NULL`);
      const hashValue = digest(input.token);
      if (!find.get(hashValue, Date.now())) refuse(404, 'This invitation is unavailable. Ask for a new invitation.');
      const { salt, hash } = await usePasswordCheck(() => passwordRecord(input.password));
      const user = transaction(db, () => {
        const invite = find.get(hashValue, Date.now());
        if (!invite) refuse(404, 'This invitation is unavailable. Ask for a new invitation.');
        const previous = db.prepare('SELECT * FROM cloud_users WHERE email=?').get(invite.email);
        if (previous && !previous.disabled_at) refuse(409, 'This email already has a Spark Cloud account.');
        const record = { id: previous?.id || randomUUID(), email: invite.email, role: invite.role };
        db.prepare(`INSERT INTO cloud_users (id,email,role,salt,password_hash,invited_by)
          VALUES (?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET role=excluded.role, salt=excluded.salt,
          password_hash=excluded.password_hash, invited_by=excluded.invited_by, disabled_at=NULL`)
          .run(record.id, record.email, record.role, salt, hash, invite.invited_by);
        db.prepare('DELETE FROM cloud_invites WHERE id=?').run(invite.id);
        return record;
      });
      return reply(res, { user: actor(user) }, 200, { 'set-cookie': createSession(user) });
    }
    if (path === '/api/event' && method === 'GET') {
      requireUser(req);
      return reply(res, view(head.get()));
    }
    if (path === '/api/event' && method === 'PUT') {
      requireUser(req, ['organizer']);
      const input = await body(req, 2 * 1024 * 1024);
      requireUser(req, ['organizer']);
      const plan = readPlan(input.plan);
      const saved = transaction(db, () => {
        const current = head.get();
        if (current.credential_hash) refuse(409, 'Spark has already claimed this event. Make changes on the local server after setup.');
        if (input.draftRevision !== current.draft_revision) refuse(409, 'The draft changed. Reload it before saving.');
        db.prepare('UPDATE cloud_event SET draft_json=?,draft_revision=draft_revision+1 WHERE slot=1').run(JSON.stringify(plan));
        return head.get();
      });
      return reply(res, view(saved));
    }
    if (path === '/api/setup-code' && ['POST', 'DELETE'].includes(method)) {
      requireUser(req, ['organizer']);
      const result = transaction(db, () => {
        const current = head.get();
        if (current.generation) refuse(409, 'Setup is complete. Event edits happen on the local Spark server.');
        if (method === 'DELETE') {
          db.prepare('UPDATE cloud_event SET setup_hash=NULL,setup_expires_at=NULL,credential_hash=NULL WHERE slot=1').run();
          return { cancelled: true };
        }
        if (current.credential_hash) refuse(409, 'A Spark server has claimed setup. Cancel it before creating a new code.');
        setupPlan(current);
        const code = randomBytes(10).toString('hex').toUpperCase();
        const expiresAt = Date.now() + setupAge;
        db.prepare('UPDATE cloud_event SET setup_hash=?,setup_expires_at=? WHERE slot=1').run(digest(code), expiresAt);
        return { code, expiresAt };
      });
      return reply(res, result);
    }
    if (path === '/api/queue' && method === 'PUT') {
      requireUser(req, queueRoles);
      const { matchId, teamNumber, present } = await body(req);
      requireUser(req, queueRoles);
      if (typeof matchId !== 'string' || typeof teamNumber !== 'string' || typeof present !== 'boolean') {
        refuse(400, 'Choose a team in this match and its queue status.');
      }
      const saved = transaction(db, () => {
        const current = head.get();
        if (!current.generation) refuse(409, 'Connect local Spark before confirming arrivals.');
        if (!knownQueueMatch(activePlan(current), matchId, teamNumber)) refuse(409, 'This team is no longer assigned to the match.');
        if (present) db.prepare('INSERT OR IGNORE INTO cloud_queue VALUES (?,?,?)').run(matchId, teamNumber, Date.now());
        else deleteQueue.run(matchId, teamNumber);
        return view(current);
      });
      return reply(res, saved);
    }
    if (path === '/api/invites' && ['GET', 'POST'].includes(method)) {
      let user = requireUser(req, inviters);
      if (method === 'GET') {
        const users = db.prepare("SELECT id,email,role,invited_by FROM cloud_users WHERE disabled_at IS NULL AND role != 'organizer' ORDER BY email")
          .all().filter(row => canManage(user, row)).map(actor);
        const invites = db.prepare('SELECT id,email,role,invited_by,expires_at AS expiresAt FROM cloud_invites WHERE expires_at > ? ORDER BY email')
          .all(Date.now()).filter(row => canManage(user, row)).map(({ invited_by, ...row }) => row);
        return reply(res, { users, invites });
      }
      const input = await body(req);
      user = requireUser(req, inviters);
      const email = normalizeEmail(input.email);
      const role = input.role;
      if (!email || !roles.includes(role)) refuse(400, 'Choose a volunteer email and role.');
      if (!canInvite(user.role, role)) refuse(403, 'Your volunteer role cannot grant this access.');
      const result = transaction(db, () => {
        db.prepare('DELETE FROM cloud_invites WHERE expires_at<=?').run(Date.now());
        if (db.prepare('SELECT 1 FROM cloud_users WHERE email=? AND disabled_at IS NULL').get(email)) {
          refuse(409, 'This email already has a Spark Cloud account.');
        }
        const existing = db.prepare('SELECT * FROM cloud_invites WHERE email=?').get(email);
        if (existing && user.role !== 'organizer' && existing.invited_by !== user.id) {
          refuse(409, 'This email already has an invitation.');
        }
        const inviteToken = token();
        const expiresAt = Date.now() + inviteAge;
        db.prepare(`INSERT INTO cloud_invites VALUES (?,?,?,?,?,?) ON CONFLICT(email)
          DO UPDATE SET role=excluded.role,token_hash=excluded.token_hash,invited_by=excluded.invited_by,expires_at=excluded.expires_at`)
          .run(randomUUID(), email, role, digest(inviteToken), user.id, expiresAt);
        return { token: inviteToken, expiresAt };
      });
      return reply(res, result, 201);
    }
    const revoke = path.match(/^\/api\/(invites|volunteers)\/([\da-f-]{36})$/);
    if (revoke && method === 'DELETE') {
      const user = requireUser(req, inviters);
      const [, kind, id] = revoke;
      transaction(db, () => {
        const row = (kind === 'invites' ? db.prepare('SELECT * FROM cloud_invites WHERE id=?')
          : db.prepare('SELECT * FROM cloud_users WHERE id=? AND disabled_at IS NULL')).get(id);
        if (!row || !canManage(user, row)) {
          refuse(404, 'This volunteer or invitation is unavailable.');
        }
        if (kind === 'invites') db.prepare('DELETE FROM cloud_invites WHERE id=?').run(id);
        else {
          db.prepare('UPDATE cloud_users SET disabled_at=? WHERE id=?').run(Date.now(), id);
          db.prepare('DELETE FROM cloud_sessions WHERE user_id=?').run(id);
          db.prepare('DELETE FROM cloud_invites WHERE invited_by=?').run(id);
        }
      });
      return reply(res, { revoked: true });
    }
    refuse(404, 'Spark Cloud route not found.');
  }

  async function respond(req, res) {
    const parsed = new URL(req.url, 'http://spark-cloud.invalid');
    if (parsed.pathname.startsWith('/api/')) return handleApi(req, res, parsed.pathname);
    if (!['GET', 'HEAD'].includes(req.method)) refuse(405, 'Use GET to open Spark Cloud.');
    const eventPath = parsed.pathname.match(/^\/event\/([\da-f-]{36})$/);
    if (eventPath && eventPath[1] !== head.get().id) refuse(404, 'This event link is no longer available.');
    const name = parsed.pathname === '/' || eventPath ? 'index.html' : parsed.pathname.slice(1);
    const type = types[extname(name)];
    if (!/^[a-z0-9_-]+\.[a-z0-9]+$/i.test(name) || !type) refuse(404, 'Page not found.');
    let content;
    try { content = await readFile(join(publicRoot, name)); }
    catch (error) {
      if (error.code === 'ENOENT') refuse(404, 'Page not found.');
      throw error;
    }
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    res.end(req.method === 'HEAD' ? undefined : content);
  }
  const server = createServer((req, res) => {
    respond(req, res).catch(error => {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof RequestError) return reply(res, { error: error.message }, error.status);
      console.error('Spark Cloud request failed:', error.message);
      reply(res, { error: 'Spark Cloud could not complete this request.' }, 500);
    });
  });
  server.on('close', () => db.close());
  return server;
}

async function start() {
  process.umask(0o077);
  const host = process.env.SPARK_CLOUD_HOST || '127.0.0.1';
  const port = Number(process.env.SPARK_CLOUD_PORT || 4183);
  const origin = process.env.SPARK_CLOUD_ORIGIN;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && (!origin || new URL(origin).protocol !== 'https:')) {
    throw new Error('Set SPARK_CLOUD_ORIGIN to your public HTTPS origin before listening on a network interface.');
  }
  const server = await createCloudServer({
    dbPath: process.env.SPARK_CLOUD_DB_PATH || resolve('data/spark-cloud.sqlite'),
    organizerEmail: process.env.SPARK_CLOUD_ORGANIZER,
    organizerPassword: process.env.SPARK_CLOUD_PASSWORD,
    origin
  });
  server.listen(port, host, () => console.log(`Spark Cloud listening on ${origin || `http://${host}:${server.address().port}`}`));
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  start().catch(error => { console.error(error.message); process.exitCode = 1; });
}
