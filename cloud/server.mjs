import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { cloudPlanFor, importCloudCsv, validateCloudPlan } from '../src/cloud-state.mjs';
import { freshEvent } from '../src/event-state.mjs';
import { hasTbdTeam, matchSideIsWildcard, tbdTeam } from '../src/schedule-state.mjs';

const derivePassword = promisify(scrypt);
const sessionAge = 24 * 60 * 60 * 1000;
const inviteAge = 7 * sessionAge;
const deviceRequestAge = 30 * 60 * 1000;
const devicePassAge = 5 * 60 * 1000;
const pendingDeviceLimit = 200;
const setupAge = 30 * 60 * 1000;
const loginWindow = 5 * 60 * 1000;
const csvLimit = 512 * 1024;
const publicRoot = fileURLToPath(new URL('public/', import.meta.url));
const credentialPattern = /^[A-Za-z0-9_-]{43}$/;
const validCredential = value => typeof value === 'string' && credentialPattern.test(value);
const cookieName = 'spark_cloud_session';
const deviceCookieName = 'spark_cloud_device_request';
const deviceRequestPath = '/api/device-requests';
const roles = ['scorekeeper', 'queueLead', 'queuer', 'volunteer'];
const inviters = ['organizer', 'scorekeeper', 'queueLead'];
const canInvite = (role, target) => role === 'organizer' ||
  role === 'scorekeeper' && ['queueLead', 'queuer', 'volunteer'].includes(target) ||
  role === 'queueLead' && target === 'queuer';
const canManage = (user, row) => row.role !== 'organizer' && row.id !== user.id &&
  (user.role === 'organizer' || row.invited_by === user.id && canInvite(user.role, row.role) &&
    (user.fieldId == null || row.fieldId === user.fieldId));
const queueRoles = ['scorekeeper', 'queueLead', 'queuer'];
const queueStageRoles = ['scorekeeper', 'queueLead'];
const queueStages = ['soon', 'queuing', 'on-deck', 'on-field', 'complete'];
const queueTaskStatuses = ['waiting', 'on-the-way', 'not-found'];
const fieldStatuses = ['empty', 'loaded', 'current', 'next', 'ready', 'countdown', 'running', 'stopped', 'done', 'error'];
const lineupKeys = ['teamA', 'teamB', 'fieldId', 'type'];
const digest = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const cookieValue = (req, name = cookieName) => req.headers.cookie?.split(';').map(part => part.trim())
  .find(part => part.startsWith(`${name}=`))?.slice(name.length + 1);
const bearerValue = req => req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
const actor = user => user ? { id: user.id, email: user.device_account ? null : user.email, role: user.role,
  ...(user.device_account ? { device: true } : {}) } : null;
const deviceRequestView = row => row ? {
  id: row.id, eventId: row.event_id, firstName: row.first_name, role: row.role,
  status: row.status, code: row.code, expiresAt: row.expires_at,
} : null;
const deviceFirstName = value => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80 || /[\x00-\x1f\x7f]/.test(name)) refuse(400, 'Enter your first name, up to 80 characters.');
  return name;
};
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
  `);
  transaction(db, () => {
    const legacy = db.prepare("SELECT 1 FROM pragma_table_info('cloud_event') WHERE name = 'slot'").get();
    if (legacy) db.exec(`
      ALTER TABLE cloud_event RENAME TO cloud_event_single;
      ALTER TABLE cloud_invites RENAME TO cloud_invites_single;
      ALTER TABLE cloud_queue RENAME TO cloud_queue_single;
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_event (
        id TEXT PRIMARY KEY,
        draft_revision INTEGER NOT NULL DEFAULT 0,
        draft_json TEXT NOT NULL CHECK (json_valid(draft_json)),
        setup_hash TEXT UNIQUE,
        setup_expires_at INTEGER,
        credential_hash TEXT UNIQUE,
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
      CREATE TABLE IF NOT EXISTS cloud_memberships (
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        user_id TEXT NOT NULL REFERENCES cloud_users(id),
        role TEXT NOT NULL CHECK (role IN ('scorekeeper','queueLead','queuer','volunteer')),
        invited_by TEXT REFERENCES cloud_users(id),
        PRIMARY KEY (event_id, user_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cloud_memberships_by_user ON cloud_memberships(user_id, event_id);
      CREATE TABLE IF NOT EXISTS cloud_invites (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        email TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('scorekeeper','queueLead','queuer','volunteer')),
        token_hash TEXT NOT NULL UNIQUE,
        invited_by TEXT NOT NULL REFERENCES cloud_users(id),
        expires_at INTEGER NOT NULL,
        UNIQUE (event_id, email)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cloud_queue (
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        match_id TEXT NOT NULL,
        team_number TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (event_id, match_id, team_number)
      ) STRICT;
    `);
    if (legacy) db.exec(`
      INSERT INTO cloud_event SELECT id,draft_revision,draft_json,setup_hash,setup_expires_at,
        credential_hash,generation,revision,plan_json,last_synced_at FROM cloud_event_single;
      INSERT INTO cloud_memberships SELECT e.id,u.id,u.role,u.invited_by
        FROM cloud_event_single e CROSS JOIN cloud_users u
        WHERE u.role != 'organizer' AND u.disabled_at IS NULL;
      INSERT INTO cloud_invites SELECT i.id,e.id,i.email,i.role,i.token_hash,i.invited_by,i.expires_at
        FROM cloud_event_single e CROSS JOIN cloud_invites_single i;
      INSERT INTO cloud_queue SELECT e.id,q.match_id,q.team_number,q.updated_at
        FROM cloud_event_single e CROSS JOIN cloud_queue_single q;
      DROP TABLE cloud_queue_single;
      DROP TABLE cloud_invites_single;
      DROP TABLE cloud_event_single;
    `);
    // Add columns after copying the original singleton tables. Existing multi-event
    // databases retain their memberships, credentials, invites, and check-ins.
    const addColumn = (table, column, definition) => {
      if (!db.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
      }
    };
    addColumn('cloud_users', 'device_account', 'INTEGER NOT NULL DEFAULT 0 CHECK (device_account IN (0,1))');
    addColumn('cloud_event', 'live_fields_json', "TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(live_fields_json))");
    for (const table of ['cloud_memberships', 'cloud_invites']) {
      addColumn(table, 'first_name', "TEXT NOT NULL DEFAULT ''");
      addColumn(table, 'field_id', 'TEXT');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_device_requests (
        id TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        token_hash TEXT NOT NULL UNIQUE,
        first_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('scorekeeper','queueLead','queuer','volunteer')),
        code TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending','approved','denied')),
        approved_by TEXT REFERENCES cloud_users(id),
        field_id TEXT,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cloud_device_requests_event ON cloud_device_requests(event_id,status,expires_at);
      CREATE TABLE IF NOT EXISTS cloud_device_passes (
        token_hash TEXT PRIMARY KEY,
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        role TEXT NOT NULL CHECK (role IN ('scorekeeper','queueLead','queuer','volunteer')),
        issued_by TEXT NOT NULL REFERENCES cloud_users(id),
        field_id TEXT,
        expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cloud_device_passes_event ON cloud_device_passes(event_id,expires_at);
      CREATE TABLE IF NOT EXISTS cloud_queue_stages (
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        match_id TEXT NOT NULL,
        stage TEXT NOT NULL CHECK (stage IN ('queuing','on-deck','on-field','complete')),
        PRIMARY KEY (event_id, match_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS cloud_queue_tasks (
        event_id TEXT NOT NULL REFERENCES cloud_event(id),
        match_id TEXT NOT NULL,
        team_number TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('on-the-way','not-found')),
        PRIMARY KEY (event_id, match_id, team_number)
      ) STRICT;
    `);
    db.prepare(`INSERT INTO cloud_event (id,draft_json) SELECT ?,?
      WHERE NOT EXISTS (SELECT 1 FROM cloud_event)`)
      .run(randomUUID(), JSON.stringify(cloudPlanFor(freshEvent())));
  });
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

  const eventById = db.prepare('SELECT * FROM cloud_event WHERE id = ?');
  const eventByCode = db.prepare('SELECT * FROM cloud_event WHERE setup_hash = ?');
  const eventByCredential = db.prepare('SELECT id FROM cloud_event WHERE credential_hash = ?');
  const selectQueue = db.prepare(`SELECT match_id AS matchId, team_number AS teamNumber, 1 AS present,
    updated_at AS updatedAt FROM cloud_queue WHERE event_id = ? ORDER BY match_id,team_number`);
  const deleteQueue = db.prepare('DELETE FROM cloud_queue WHERE event_id = ? AND match_id = ? AND team_number = ?');
  const selectStages = db.prepare('SELECT match_id AS matchId, stage FROM cloud_queue_stages WHERE event_id=? ORDER BY match_id');
  const selectTasks = db.prepare(`SELECT match_id AS matchId, team_number AS teamNumber, status FROM cloud_queue_tasks
    WHERE event_id=? ORDER BY match_id,team_number`);
  const selectStage = db.prepare('SELECT stage FROM cloud_queue_stages WHERE event_id=? AND match_id=?');
  const deleteStage = db.prepare('DELETE FROM cloud_queue_stages WHERE event_id=? AND match_id=?');
  const deleteTask = db.prepare('DELETE FROM cloud_queue_tasks WHERE event_id=? AND match_id=? AND team_number=?');
  const memberRole = db.prepare(`SELECT role,first_name AS firstName,field_id AS fieldId FROM cloud_memberships
    WHERE event_id=? AND user_id=?`);
  const sessionUser = db.prepare(`SELECT u.* FROM cloud_users u JOIN cloud_sessions s ON s.user_id = u.id
    WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled_at IS NULL`);
  const eventSummaryColumns = `e.id AS eventId,
    json_extract(coalesce(e.plan_json,e.draft_json),'$.event.name') AS name,
    json_extract(coalesce(e.plan_json,e.draft_json),'$.event.date') AS date,
    CASE WHEN e.generation IS NOT NULL THEN 'live'
      WHEN e.credential_hash IS NOT NULL THEN 'paired' ELSE 'draft' END AS phase`;
  const allEvents = db.prepare(`SELECT ${eventSummaryColumns}, 'organizer' AS role FROM cloud_event e`);
  const memberEvents = db.prepare(`SELECT ${eventSummaryColumns}, m.role
    FROM cloud_memberships m JOIN cloud_event e ON e.id = m.event_id WHERE m.user_id = ?`);
  const getUser = req => {
    const value = cookieValue(req);
    return validCredential(value) ? sessionUser.get(digest(value), Date.now()) : null;
  };
  const requireUser = req => {
    const user = getUser(req);
    if (!user) refuse(401, 'Sign in to use Spark Cloud.');
    return user;
  };
  const identity = user => user && actor({ ...user, role: user.role === 'organizer' ? 'organizer' : 'volunteer' });
  const roleForEvent = (user, eventId) => user.role === 'organizer' ? 'organizer' : memberRole.get(eventId, user.id)?.role;
  const eventsForUser = user => user.role === 'organizer' ? allEvents.all() : memberEvents.all(user.id);
  function requireEvent(req, eventId, allowed) {
    const account = requireUser(req);
    if (!eventId) {
      const accessible = eventsForUser(account);
      if (accessible.length > 1) refuse(409, 'Choose an event first.');
      if (!accessible.length) refuse(404, 'This event is unavailable.');
      eventId = accessible[0].eventId;
    }
    const current = eventById.get(eventId);
    const membership = current && account.role !== 'organizer' ? memberRole.get(eventId, account.id) : null;
    const role = current && (account.role === 'organizer' ? 'organizer' : membership?.role);
    if (!role) refuse(404, 'This event is unavailable.');
    if (allowed && role !== 'organizer' && !allowed.includes(role)) refuse(403, 'Your volunteer role does not have access.');
    return { current, user: { ...account, ...membership, role }, eventId };
  }
  const privateCookie = (name, value, path, maxAge) =>
    `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secureCookie}`;
  const sessionCookie = (value, maxAge) => privateCookie(cookieName, value, '/', maxAge);
  const requestCookie = (value, maxAge) => privateCookie(deviceCookieName, value, '/api', maxAge);
  const deviceGrantor = db.prepare('SELECT id,role FROM cloud_users WHERE id=? AND disabled_at IS NULL');
  const findDeviceRequest = db.prepare('SELECT * FROM cloud_device_requests WHERE token_hash=? AND expires_at>?');
  const deleteDeviceRequest = db.prepare('DELETE FROM cloud_device_requests WHERE id=?');
  const deviceRequest = req => {
    const value = cookieValue(req, deviceCookieName);
    return validCredential(value) ? findDeviceRequest.get(digest(value), Date.now()) ?? null : null;
  };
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
  const queueView = eventId => ({
    queue: selectQueue.all(eventId).map(item => ({ ...item, present: true })),
    queueStages: selectStages.all(eventId),
    queueTasks: selectTasks.all(eventId)
  });
  const liveFields = current => JSON.parse(current.live_fields_json);
  const phase = current => current.generation ? 'live' : current.credential_hash ? 'paired' : 'draft';
  const view = (current, user) => ({
    eventId: current.id, phase: phase(current), role: user.role,
    assignment: { firstName: user.firstName ?? '', fieldId: user.fieldId ?? null },
    draftRevision: current.draft_revision, revision: current.revision, plan: activePlan(current),
    ...queueView(current.id), liveFields: liveFields(current),
    lastSyncedAt: current.last_synced_at
  });
  const queueableMatch = match => match && ['Robot Round', 'Practice'].includes(match.type);
  const queueMatchHasTeam = (match, teamNumber) => teamNumber !== tbdTeam && queueableMatch(match) &&
    (match.teamA === teamNumber || match.teamB === teamNumber);
  function clearChangedQueue(eventId, previous, next) {
    const oldMatches = new Map(previous.matches.map(match => [match.id, match]));
    const newMatches = new Map(next.matches.map(match => [match.id, match]));
    const newTeams = new Set(next.teams.map(team => team.number));
    const changed = matchId => {
      const before = oldMatches.get(matchId);
      const after = newMatches.get(matchId);
      return !before || !queueableMatch(after) || lineupKeys.some(key => before[key] !== after[key]);
    };
    for (const [select, remove] of [[selectQueue, deleteQueue], [selectTasks, deleteTask]]) {
      for (const item of select.all(eventId)) {
        if (changed(item.matchId) || !newTeams.has(item.teamNumber) ||
            !queueMatchHasTeam(newMatches.get(item.matchId), item.teamNumber)) {
          remove.run(eventId, item.matchId, item.teamNumber);
        }
      }
    }
    for (const item of selectStages.all(eventId)) {
      if (changed(item.matchId)) deleteStage.run(eventId, item.matchId);
    }
  }
  function normalizeLiveFields(input, plan) {
    if (input === undefined) return [];
    if (!Array.isArray(input) || input.length > 100) refuse(400, 'Send valid live field status.');
    const knownFields = new Set(plan.fields.map(field => field.id));
    const knownMatches = new Set(plan.matches.map(match => match.id));
    const seen = new Set();
    return input.map(item => {
      if (!item || !knownFields.has(item.fieldId) || seen.has(item.fieldId) || !fieldStatuses.includes(item.status) ||
          item.matchId !== null && (typeof item.matchId !== 'string' || item.matchId.length > 128) ||
          item.deadlineAt !== null && (!Number.isSafeInteger(item.deadlineAt) || item.deadlineAt <= 0)) {
        refuse(400, 'Send valid live field status.');
      }
      seen.add(item.fieldId);
      return { fieldId: item.fieldId, matchId: knownMatches.has(item.matchId) ? item.matchId : null,
        status: item.status, deadlineAt: item.deadlineAt };
    });
  }
  function queueChange(current, user, input) {
    if (!current.generation) refuse(409, 'Connect local Spark before using live queuing.');
    const { kind, matchId, revision, expectedMatch } = input;
    if (typeof matchId !== 'string') refuse(400, 'Choose a match for this queue update.');
    if (revision !== undefined && revision !== current.revision) refuse(409, 'The event schedule changed. Refresh and try again.');
    const plan = activePlan(current);
    const match = plan.matches.find(item => item.id === matchId);
    if (!queueableMatch(match)) refuse(409, 'This match is no longer available for queuing.');
    if (expectedMatch !== undefined && (!expectedMatch || typeof expectedMatch !== 'object' ||
        lineupKeys.some(key => (expectedMatch[key] ?? null) !== (match[key] ?? null)))) {
      refuse(409, 'The match lineup changed. Wait for Spark to sync and try again.');
    }
    if (user?.fieldId != null && user.fieldId !== match.fieldId) refuse(403, 'This match is outside your assigned field.');
    const eventId = current.id;
    const stage = selectStage.get(eventId, matchId)?.stage ?? 'soon';
    if (kind === 'stage') {
      const { stage: next, ifStage } = input;
      if (!queueStages.includes(next) || ifStage !== undefined && !queueStages.includes(ifStage)) {
        refuse(400, 'Choose a valid queue stage.');
      }
      if (ifStage !== undefined && ifStage !== stage) refuse(409, 'This match moved in the queue. Refresh and try again.');
      if (stage === next) return;
      if (next === 'soon') deleteStage.run(eventId, matchId);
      else {
        const field = plan.fields.find(item => item.id === match.fieldId);
        if (!field) refuse(409, 'Assign this match to a field in Spark first.');
        if (next !== 'complete') {
          const sameField = new Set(plan.matches.filter(item => item.fieldId === field.id).map(item => item.id));
          if (selectStages.all(eventId).some(item => item.matchId !== matchId && item.stage === next && sameField.has(item.matchId))) {
            refuse(409, `${field.name} already has a match in that queue stage.`);
          }
        }
        if (next === 'on-field' && liveFields(current).some(item => item.fieldId === field.id &&
            ['running', 'countdown'].includes(item.status) && item.matchId !== matchId)) {
          refuse(409, `${field.name} is running another match. Wait before sending this match to the field.`);
        }
        if (next === 'on-field' && hasTbdTeam(match)) {
          refuse(409, 'Assign a team to each TBD slot before sending this match to the field.');
        }
        db.prepare(`INSERT INTO cloud_queue_stages VALUES (?,?,?) ON CONFLICT(event_id,match_id)
          DO UPDATE SET stage=excluded.stage`).run(eventId, matchId, next);
      }
      if (next === 'soon' || next === 'complete') {
        db.prepare('DELETE FROM cloud_queue_tasks WHERE event_id=? AND match_id=?').run(eventId, matchId);
      }
      return;
    }
    const { teamNumber, present, status } = input;
    if (kind !== 'presence' && kind !== 'task' || typeof teamNumber !== 'string' ||
        (kind === 'presence' ? typeof present !== 'boolean' : !queueTaskStatuses.includes(status))) {
      refuse(400, 'Choose a team in this match and its queue status.');
    }
    if (!plan.teams.some(team => team.number === teamNumber) || !queueMatchHasTeam(match, teamNumber)) {
      refuse(409, 'This team is no longer assigned to the match.');
    }
    if (stage === 'complete') refuse(409, 'This match has completed queuing.');
    if (kind === 'presence') {
      if (present) db.prepare('INSERT OR IGNORE INTO cloud_queue VALUES (?,?,?,?)').run(eventId, matchId, teamNumber, Date.now());
      else deleteQueue.run(eventId, matchId, teamNumber);
      deleteTask.run(eventId, matchId, teamNumber);
    } else if (status === 'waiting') deleteTask.run(eventId, matchId, teamNumber);
    else {
      if (db.prepare('SELECT 1 FROM cloud_queue WHERE event_id=? AND match_id=? AND team_number=?')
        .get(eventId, matchId, teamNumber)) refuse(409, 'This team is already here.');
      db.prepare(`INSERT INTO cloud_queue_tasks VALUES (?,?,?,?) ON CONFLICT(event_id,match_id,team_number)
        DO UPDATE SET status=excluded.status`).run(eventId, matchId, teamNumber, status);
    }
  }
  function setupPlan(current) {
    const plan = JSON.parse(current.draft_json);
    if (!plan.event.date || !plan.event.timeZone || !plan.fields.length) {
      refuse(409, 'Set the event date, time zone, and at least one field before connecting Spark.');
    }
    return plan;
  }
  function volunteerAssignment(current, user, input, defaults = {}) {
    const rawFirstName = Object.hasOwn(input, 'firstName') ? input.firstName : defaults.firstName ?? '';
    const firstName = typeof rawFirstName === 'string' ? rawFirstName.trim() : rawFirstName;
    const selectedField = Object.hasOwn(input, 'fieldId') ? input.fieldId : defaults.fieldId ?? user.fieldId ?? null;
    const fieldId = selectedField === '' ? null : selectedField;
    if (typeof firstName !== 'string' || firstName.length > 80 || /[\x00-\x1f\x7f]/.test(firstName)) {
      refuse(400, 'Enter a first name of up to 80 characters.');
    }
    if (fieldId !== null && !activePlan(current).fields.some(field => field.id === fieldId)) {
      refuse(400, 'Choose a field from this event.');
    }
    if (user.fieldId != null && fieldId !== user.fieldId) refuse(403, 'Choose your assigned field.');
    return { firstName, fieldId };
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
      const { code, credential, supportsMatchSlots } = await body(req);
      if (typeof code !== 'string' || !/^[A-F0-9]{20}$/.test(code) || !validCredential(credential)) {
        refuse(400, 'Enter the setup code and a valid Spark connection credential.');
      }
      const result = transaction(db, () => {
        const current = eventByCode.get(digest(code));
        const connectionHash = digest(credential);
        if (!current || (!current.credential_hash && Date.now() >= current.setup_expires_at)) {
          refuse(401, 'The setup code is invalid or expired. Ask the organizer for a new code.');
        }
        if (current.credential_hash && connectionHash !== current.credential_hash) {
          refuse(409, 'This setup code was already claimed by another Spark server.');
        }
        const other = eventByCredential.get(connectionHash);
        if (other && other.id !== current.id) refuse(409, 'This Spark connection is already linked to another event.');
        const plan = setupPlan(current);
        if (supportsMatchSlots !== true && plan.matches.some(match =>
          hasTbdTeam(match) || matchSideIsWildcard(match, 'A') || matchSideIsWildcard(match, 'B'))) {
          refuse(409, 'Update local Spark to download an event with TBD or Wildcard slots.');
        }
        if (!current.credential_hash) {
          db.prepare('UPDATE cloud_event SET credential_hash=? WHERE id=?').run(connectionHash, current.id);
        }
        return { eventId: current.id, plan, draftRevision: current.draft_revision };
      });
      return reply(res, result);
    }
    if (!['/activate', '/sync', '/queue'].includes(route)) refuse(404, 'Spark sync route not found.');
    const credential = bearerValue(req);
    const connectionHash = credential && digest(credential);
    const connection = connectionHash && eventByCredential.get(connectionHash);
    if (!connection) refuse(401, 'Spark is not connected to this event.');
    const input = route === '/queue' ? await body(req) : await body(req, 2 * 1024 * 1024);
    const { eventId, generation, revision, plan } = input;
    if (typeof generation !== 'string' || !generation || generation.length > 128 ||
        route !== '/queue' && !validRevision(revision)) {
      refuse(400, 'Send a valid event generation and confirmed revision.');
    }
    const result = transaction(db, () => {
      const current = eventById.get(connection.id);
      if (connectionHash !== current?.credential_hash) refuse(401, 'Spark is not connected to this event.');
      if (eventId !== current.id || current.generation && current.generation !== generation) {
        refuse(409, 'This Spark database does not match the online event.');
      }
      if (route === '/queue') {
        queueChange(current, null, input);
        return { eventId: current.id, revision: current.revision, ...queueView(current.id) };
      }
      if (route === '/sync' && !current.generation) refuse(409, 'Finish Spark setup before syncing.');
      if (current.generation && revision < current.revision) refuse(409, 'This Spark revision is older than the online copy.');
      const now = Date.now();
      if (!current.generation || revision > current.revision) {
        const next = readPlan(plan, { live: true });
        const fields = JSON.stringify(normalizeLiveFields(input.liveFields, next));
        clearChangedQueue(current.id, activePlan(current), next);
        db.prepare('UPDATE cloud_event SET generation=?,revision=?,plan_json=?,last_synced_at=?,live_fields_json=? WHERE id=?')
          .run(generation, revision, JSON.stringify(next), now, fields, current.id);
      } else {
        const fields = JSON.stringify(normalizeLiveFields(input.liveFields, activePlan(current)));
        db.prepare('UPDATE cloud_event SET last_synced_at=?,live_fields_json=? WHERE id=?').run(now, fields, current.id);
      }
      return { eventId: current.id, revision, ...queueView(current.id) };
    });
    return reply(res, result);
  }

  function ensureBrowserSignedOut(req) {
    if (getUser(req)) refuse(409, 'Sign out before signing this device in as someone else.');
  }
  function grantDeviceSession(current, issuerId, role, fieldId, firstName) {
    const issuer = deviceGrantor.get(issuerId);
    const membership = issuer && issuer.role !== 'organizer' ? memberRole.get(current.id, issuerId) : null;
    const issuerRole = issuer?.role === 'organizer' ? 'organizer' : membership?.role;
    if (!roles.includes(role) || !canInvite(issuerRole, role) || membership?.fieldId != null && membership.fieldId !== fieldId ||
        fieldId != null && !activePlan(current).fields.some(field => field.id === fieldId)) {
      refuse(409, 'This device sign-in is no longer available. Ask a lead for access again.');
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO cloud_users (id,email,role,salt,password_hash,device_account) VALUES (?,?,'volunteer','','',1)`)
      .run(id, 'device:' + id);
    db.prepare(`INSERT INTO cloud_memberships (event_id,user_id,role,invited_by,first_name,field_id) VALUES (?,?,?,?,?,?)`)
      .run(current.id, id, role, issuerId, firstName, fieldId);
    const user = { id, role: 'volunteer', device_account: 1 };
    return { user: identity(user), eventId: current.id, cookie: createSession(user) };
  }

  async function startDeviceRequest(req, res) {
    ensureBrowserSignedOut(req);
    throttle(req, 'device-request', 120);
    const { eventId, firstName: rawName, role } = await body(req, 4096);
    ensureBrowserSignedOut(req);
    const firstName = deviceFirstName(rawName);
    if (!roles.includes(role)) refuse(400, 'Choose a volunteer role.');
    if (typeof eventId !== 'string' || !eventById.get(eventId)) refuse(404, 'Open the event link to request access.');
    const { row, credential, keep } = transaction(db, () => {
      const previous = deviceRequest(req);
      if (previous && previous.status !== 'denied') {
        if (previous.event_id === eventId && previous.first_name === firstName && previous.role === role) {
          return { row: previous, keep: true };
        }
        refuse(409, 'Cancel your current device request before starting another one.');
      }
      const now = Date.now();
      db.prepare('DELETE FROM cloud_device_requests WHERE expires_at<=?').run(now);
      if (db.prepare("SELECT count(*) AS total FROM cloud_device_requests WHERE event_id=? AND status='pending'")
        .get(eventId).total >= pendingDeviceLimit) refuse(429, 'This event has too many pending requests. Ask a lead for a QR pass.');
      const credential = token();
      const row = {
        id: randomUUID(), event_id: eventId, first_name: firstName, role,
        code: randomBytes(3).toString('hex').toUpperCase(), status: 'pending', expires_at: now + deviceRequestAge
      };
      if (previous) deleteDeviceRequest.run(previous.id);
      db.prepare(`INSERT INTO cloud_device_requests (id,event_id,token_hash,first_name,role,code,status,expires_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(row.id, eventId, digest(credential), firstName, role, row.code, row.status, row.expires_at);
      return { row, credential };
    });
    const headers = keep ? {} : { 'set-cookie': requestCookie(credential, deviceRequestAge / 1000) };
    return reply(res, { request: deviceRequestView(row) }, keep ? 200 : 201, headers);
  }

  async function claimDeviceRequest(req, res) {
    ensureBrowserSignedOut(req);
    await body(req, 4096);
    ensureBrowserSignedOut(req);
    const result = transaction(db, () => {
      const request = deviceRequest(req);
      if (!request || request.status !== 'approved') refuse(409, 'Wait for your device request to be approved.');
      const session = grantDeviceSession(eventById.get(request.event_id), request.approved_by, request.role,
        request.field_id, request.first_name);
      deleteDeviceRequest.run(request.id);
      return session;
    });
    const { cookie, ...response } = result;
    return reply(res, response, 200, { 'set-cookie': [cookie, requestCookie('', 0)] });
  }

  async function redeemDevicePass(req, res) {
    ensureBrowserSignedOut(req);
    throttle(req, 'device-redeem', 120);
    const { token: credential, firstName: rawName } = await body(req, 4096);
    ensureBrowserSignedOut(req);
    const firstName = deviceFirstName(rawName);
    const result = transaction(db, () => {
      const pass = validCredential(credential) && db.prepare('SELECT * FROM cloud_device_passes WHERE token_hash=? AND expires_at>?')
        .get(digest(credential), Date.now());
      if (!pass) refuse(404, 'This QR pass has expired or been used. Ask a lead for a new one.');
      const result = grantDeviceSession(eventById.get(pass.event_id), pass.issued_by, pass.role, pass.field_id, firstName);
      db.prepare('DELETE FROM cloud_device_passes WHERE token_hash=?').run(pass.token_hash);
      const previous = deviceRequest(req);
      if (previous) deleteDeviceRequest.run(previous.id);
      return result;
    });
    const { cookie, ...response } = result;
    return reply(res, response, 200, { 'set-cookie': [cookie, requestCookie('', 0)] });
  }

  async function manageDeviceAccess(req, res, requestedId, route) {
    const { method } = req;
    const match = route.match(/^\/device-requests\/([\da-f-]{36})$/);
    if (!requestedId) refuse(404, 'Choose an event for device sign-in.');
    if (route === '/device-requests' && method === 'GET') {
      const { eventId, user } = requireEvent(req, requestedId, inviters);
      const pending = db.prepare(`SELECT * FROM cloud_device_requests WHERE event_id=? AND status='pending' AND expires_at>?
        ORDER BY expires_at,id`).all(eventId, Date.now());
      return reply(res, { requests: pending.filter(row => canInvite(user.role, row.role)).map(deviceRequestView) });
    }
    if (match && method === 'PUT') {
      requireEvent(req, requestedId, inviters);
      const input = await body(req, 4096);
      const { request } = transaction(db, () => {
        const { current, user, eventId } = requireEvent(req, requestedId, inviters);
        const row = db.prepare(`SELECT * FROM cloud_device_requests WHERE event_id=? AND id=? AND status='pending' AND expires_at>?`)
          .get(eventId, match[1], Date.now());
        if (!row || !canInvite(user.role, row.role)) refuse(404, 'This device request is unavailable.');
        if (!['approve', 'deny'].includes(input.action)) refuse(400, 'Approve or deny this device request.');
        const approved = input.action === 'approve';
        const { fieldId } = approved ? volunteerAssignment(current, user, input) : { fieldId: null };
        const status = approved ? 'approved' : 'denied';
        db.prepare('UPDATE cloud_device_requests SET status=?,approved_by=?,field_id=? WHERE id=?')
          .run(status, approved ? user.id : null, fieldId, row.id);
        return { request: deviceRequestView({ ...row, status }) };
      });
      return reply(res, { request });
    }
    if (route === '/device-pass' && method === 'POST') {
      requireEvent(req, requestedId, inviters);
      const input = await body(req, 4096);
      const result = transaction(db, () => {
        const { current, user, eventId } = requireEvent(req, requestedId, inviters);
        const { role } = input;
        if (!roles.includes(role)) refuse(400, 'Choose a volunteer role.');
        if (!canInvite(user.role, role)) refuse(403, 'Your volunteer role cannot grant this access.');
        const { fieldId } = volunteerAssignment(current, user, input);
        const now = Date.now();
        db.prepare('DELETE FROM cloud_device_passes WHERE expires_at<=?').run(now);
        if (db.prepare('SELECT count(*) AS total FROM cloud_device_passes WHERE event_id=?').get(eventId).total >= pendingDeviceLimit) {
          refuse(429, 'This event has too many active QR passes. Try again in a few minutes.');
        }
        const credential = token();
        const expiresAt = now + devicePassAge;
        db.prepare('INSERT INTO cloud_device_passes VALUES (?,?,?,?,?,?)')
          .run(digest(credential), eventId, role, user.id, fieldId, expiresAt);
        return { token: credential, expiresAt, eventId };
      });
      return reply(res, result, 201);
    }
    refuse(405, 'Choose a valid action for device sign-in.');
  }

  async function handleApi(req, res, path) {
    const method = req.method;
    if (path.startsWith('/api/bridge/')) return handleBridge(req, res, path.slice('/api/bridge'.length));
    if (!['GET', 'HEAD'].includes(method)) browserMutation(req);
    if (path === '/api/health' && method === 'GET') return reply(res, { ok: true });
    if (path === '/api/session' && method === 'GET') return reply(res, { user: identity(getUser(req)) });
    if (path === deviceRequestPath) {
      if (method === 'GET') return reply(res, { request: deviceRequestView(deviceRequest(req)) });
      if (method === 'POST') return startDeviceRequest(req, res);
      if (method === 'DELETE') {
        const request = deviceRequest(req);
        if (request) deleteDeviceRequest.run(request.id);
        return reply(res, { request: null }, 200, { 'set-cookie': requestCookie('', 0) });
      }
    }
    if (path === deviceRequestPath + '/claim' && method === 'POST') return claimDeviceRequest(req, res);
    if (path === '/api/device-pass/redeem' && method === 'POST') return redeemDevicePass(req, res);
    if (path === '/api/login' && method === 'POST') {
      throttle(req, 'login', 600);
      const input = await body(req);
      const email = normalizeEmail(input.email);
      if (email) throttle(req, `login:${digest(email)}`, 15);
      if (!email || !validPassword(input.password)) refuse(401, 'The email or password is incorrect.');
      const user = db.prepare('SELECT * FROM cloud_users WHERE email=? AND device_account=0 AND disabled_at IS NULL').get(email);
      const work = await usePasswordCheck(() => derivePassword(input.password, user?.salt || '00000000000000000000000000000000', 32));
      if (!user || !timingSafeEqual(work, Buffer.from(user.password_hash, 'hex')) ||
          !db.prepare('SELECT id FROM cloud_users WHERE id=? AND disabled_at IS NULL').get(user.id)) {
        refuse(401, 'The email or password is incorrect.');
      }
      return reply(res, { user: identity(user) }, 200, { 'set-cookie': createSession(user) });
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
      const find = db.prepare(`SELECT i.*, u.role AS account_role FROM cloud_invites i
        JOIN cloud_users u ON i.invited_by = u.id
        WHERE i.token_hash=? AND i.expires_at>? AND u.disabled_at IS NULL`);
      const hashValue = digest(input.token);
      function pendingInvite() {
        const invite = find.get(hashValue, Date.now());
        if (!invite || !canInvite(roleForEvent({ id: invite.invited_by, role: invite.account_role }, invite.event_id), invite.role)) {
          refuse(404, 'This invitation is unavailable. Ask for a new invitation.');
        }
        const inviter = invite.account_role === 'organizer' ? null : memberRole.get(invite.event_id, invite.invited_by);
        if (inviter?.fieldId != null && inviter.fieldId !== invite.field_id) {
          refuse(404, 'This invitation is unavailable. Ask for a new invitation.');
        }
        if (invite.field_id != null && !activePlan(eventById.get(invite.event_id)).fields.some(field => field.id === invite.field_id)) {
          refuse(409, 'This invitation’s field is no longer available. Ask for a new invitation.');
        }
        return invite;
      }
      const invitation = pendingInvite();
      const accountByEmail = db.prepare('SELECT * FROM cloud_users WHERE email=?');
      const account = accountByEmail.get(invitation.email);
      let record;
      if (account && !account.disabled_at) {
        const work = await usePasswordCheck(() => derivePassword(input.password, account.salt, 32));
        if (!timingSafeEqual(work, Buffer.from(account.password_hash, 'hex'))) {
          refuse(401, 'Enter the password for your existing Spark Cloud account.');
        }
      } else record = await usePasswordCheck(() => passwordRecord(input.password));
      const result = transaction(db, () => {
        const invite = pendingInvite();
        const previous = accountByEmail.get(invite.email);
        if (previous?.id !== account?.id || previous?.password_hash !== account?.password_hash ||
            previous?.disabled_at !== account?.disabled_at) {
          refuse(409, 'The account changed. Open the invitation and try again.');
        }
        if (previous?.role === 'organizer' || previous && memberRole.get(invite.event_id, previous.id)) {
          refuse(409, 'This account already has access to this event.');
        }
        const user = { id: previous?.id || randomUUID(), email: invite.email, role: invite.role };
        if (record) db.prepare(`INSERT INTO cloud_users (id,email,role,salt,password_hash)
          VALUES (?,?,'volunteer',?,?) ON CONFLICT(email) DO UPDATE SET role='volunteer', salt=excluded.salt,
          password_hash=excluded.password_hash, invited_by=NULL, disabled_at=NULL`)
          .run(user.id, user.email, record.salt, record.hash);
        db.prepare('INSERT INTO cloud_memberships (event_id,user_id,role,invited_by,first_name,field_id) VALUES (?,?,?,?,?,?)')
          .run(invite.event_id, user.id, invite.role, invite.invited_by, invite.first_name, invite.field_id);
        db.prepare('DELETE FROM cloud_invites WHERE id=?').run(invite.id);
        return { user, eventId: invite.event_id };
      });
      return reply(res, { user: actor(result.user), eventId: result.eventId }, 200, { 'set-cookie': createSession(result.user) });
    }
    if (path === '/api/events' && method === 'GET') {
      const user = requireUser(req);
      return reply(res, { events: eventsForUser(user).sort((a, b) =>
        b.date.localeCompare(a.date) || a.name.localeCompare(b.name) || a.eventId.localeCompare(b.eventId)) });
    }
    if (path === '/api/events' && method === 'POST') {
      const user = requireUser(req);
      if (user.role !== 'organizer') refuse(403, 'Only an organizer can create events.');
      const input = await body(req);
      if (requireUser(req).role !== 'organizer') refuse(403, 'Only an organizer can create events.');
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (!name || name.length > 160) refuse(400, 'Enter an event name up to 160 characters.');
      const plan = cloudPlanFor(freshEvent());
      plan.event.name = name;
      const id = randomUUID();
      db.prepare('INSERT INTO cloud_event (id,draft_json) VALUES (?,?)').run(id, JSON.stringify(plan));
      return reply(res, view(eventById.get(id), user), 201);
    }
    const scoped = path.match(/^\/api\/events\/([\da-f-]{36})(\/.*)$/);
    if (path.startsWith('/api/events/') && !scoped) refuse(404, 'Spark Cloud route not found.');
    const requestedId = scoped?.[1];
    const route = scoped ? scoped[2] : path.slice('/api'.length);
    if (scoped && (route === '/device-pass' || route === '/device-requests' || route.startsWith('/device-requests/'))) {
      return manageDeviceAccess(req, res, requestedId, route);
    }
    if (route === '/event' && method === 'GET') {
      const { current, user } = requireEvent(req, requestedId);
      return reply(res, view(current, user));
    }
    if (route === '/event' && method === 'PUT') {
      const { eventId } = requireEvent(req, requestedId, ['organizer']);
      const input = await body(req, 2 * 1024 * 1024);
      const { current, user } = requireEvent(req, eventId, ['organizer']);
      const plan = readPlan(input.plan);
      if (current.credential_hash) refuse(409, 'Spark has already claimed this event. Make changes on the local server after setup.');
      if (input.draftRevision !== current.draft_revision) refuse(409, 'The draft changed. Reload it before saving.');
      db.prepare('UPDATE cloud_event SET draft_json=?,draft_revision=draft_revision+1 WHERE id=?')
        .run(JSON.stringify(plan), eventId);
      return reply(res, view(eventById.get(eventId), user));
    }
    if (route === '/import-csv' && method === 'POST') {
      const { eventId } = requireEvent(req, requestedId, ['organizer']);
      // A JSON-escaped byte can occupy up to six bytes in the request.
      const { kind, csv, draftRevision } = await body(req, 6 * csvLimit + 1024);
      if (kind !== 'teams' && kind !== 'schedule') refuse(400, 'Choose teams or schedule for this CSV import.');
      if (typeof csv !== 'string') refuse(400, 'Paste CSV text or choose a CSV file.');
      if (Buffer.byteLength(csv) > csvLimit) refuse(413, 'Use a CSV no larger than 512 KiB.');
      const saved = transaction(db, () => {
        const { current, user } = requireEvent(req, eventId, ['organizer']);
        if (current.credential_hash) refuse(409, 'Spark has already claimed this event. Make changes on the local server after setup.');
        if (draftRevision !== current.draft_revision) refuse(409, 'The draft changed. Reload it before importing.');
        let result;
        try { result = importCloudCsv(activePlan(current), kind, csv, randomUUID); }
        catch (error) { refuse(400, error.message); }
        const draft = JSON.stringify(readPlan(result.plan));
        if (Buffer.byteLength(draft) > 2_000_000 - 1024) refuse(413, 'The event is too large to sync after this import.');
        db.prepare('UPDATE cloud_event SET draft_json=?,draft_revision=draft_revision+1 WHERE id=?').run(draft, eventId);
        return { ...view(eventById.get(eventId), user), imported: result.imported };
      });
      return reply(res, saved);
    }
    if (route === '/setup-code' && ['POST', 'DELETE'].includes(method)) {
      const { current } = requireEvent(req, requestedId, ['organizer']);
      const result = transaction(db, () => {
        if (current.generation) refuse(409, 'Setup is complete. Event edits happen on the local Spark server.');
        if (method === 'DELETE') {
          db.prepare('UPDATE cloud_event SET setup_hash=NULL,setup_expires_at=NULL,credential_hash=NULL WHERE id=?').run(current.id);
          return { cancelled: true };
        }
        if (current.credential_hash) refuse(409, 'A Spark server has claimed setup. Cancel it before creating a new code.');
        setupPlan(current);
        const code = randomBytes(10).toString('hex').toUpperCase();
        const expiresAt = Date.now() + setupAge;
        db.prepare('UPDATE cloud_event SET setup_hash=?,setup_expires_at=? WHERE id=?').run(digest(code), expiresAt, current.id);
        return { code, expiresAt };
      });
      return reply(res, result);
    }
    if (['/queue', '/queue-stage', '/queue-task'].includes(route) && method === 'PUT') {
      const kind = route === '/queue-stage' ? 'stage' : route === '/queue-task' ? 'task' : 'presence';
      const allowed = kind === 'stage' ? queueStageRoles : queueRoles;
      const { eventId } = requireEvent(req, requestedId, allowed);
      const input = await body(req);
      const saved = transaction(db, () => {
        const { current, user } = requireEvent(req, eventId, allowed);
        queueChange(current, user, { ...input, kind });
        return view(current, user);
      });
      return reply(res, saved);
    }
    if (route === '/invites' && ['GET', 'POST'].includes(method)) {
      const { eventId, user } = requireEvent(req, requestedId, inviters);
      if (method === 'GET') {
        const users = db.prepare(`SELECT u.id,u.email,u.device_account,m.role,m.invited_by,m.first_name AS firstName,m.field_id AS fieldId FROM cloud_memberships m
          JOIN cloud_users u ON u.id = m.user_id WHERE m.event_id=? AND u.disabled_at IS NULL ORDER BY u.email`)
          .all(eventId).filter(row => canManage(user, row)).map(row => ({ ...actor(row), firstName: row.firstName, fieldId: row.fieldId }));
        const invites = db.prepare(`SELECT id,email,role,invited_by,expires_at AS expiresAt,first_name AS firstName,field_id AS fieldId
          FROM cloud_invites WHERE event_id=? AND expires_at>? ORDER BY email`)
          .all(eventId, Date.now()).filter(row => canManage(user, row)).map(({ invited_by, ...row }) => row);
        return reply(res, { users, invites });
      }
      const input = await body(req);
      const { current, user: inviter } = requireEvent(req, eventId, inviters);
      const email = normalizeEmail(input.email);
      const role = input.role;
      if (!email || !roles.includes(role)) refuse(400, 'Choose a volunteer email and role.');
      if (!canInvite(inviter.role, role)) refuse(403, 'Your volunteer role cannot grant this access.');
      const { firstName, fieldId } = volunteerAssignment(current, inviter, input);
      const result = transaction(db, () => {
        db.prepare('DELETE FROM cloud_invites WHERE expires_at<=?').run(Date.now());
        const account = db.prepare('SELECT id,role FROM cloud_users WHERE email=? AND disabled_at IS NULL').get(email);
        if (account && roleForEvent(account, eventId)) {
          refuse(409, 'This account already has access to this event.');
        }
        const existing = db.prepare('SELECT * FROM cloud_invites WHERE event_id=? AND email=?').get(eventId, email);
        if (existing && !canManage(inviter, { ...existing, fieldId: existing.field_id })) {
          refuse(409, 'This email already has an invitation for this event.');
        }
        const inviteToken = token();
        const expiresAt = Date.now() + inviteAge;
        db.prepare(`INSERT INTO cloud_invites (id,event_id,email,role,token_hash,invited_by,expires_at,first_name,field_id)
          VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(event_id,email) DO UPDATE SET role=excluded.role,token_hash=excluded.token_hash,
          invited_by=excluded.invited_by,expires_at=excluded.expires_at,first_name=excluded.first_name,field_id=excluded.field_id`)
          .run(randomUUID(), eventId, email, role, digest(inviteToken), inviter.id, expiresAt, firstName, fieldId);
        return { token: inviteToken, expiresAt, eventId };
      });
      return reply(res, result, 201);
    }
    const revoke = route.match(/^\/(invites|volunteers)\/([\da-f-]{36})$/);
    if (revoke?.[1] === 'volunteers' && method === 'PUT') {
      const { eventId } = requireEvent(req, requestedId, inviters);
      const input = await body(req);
      const saved = transaction(db, () => {
        const { current, user } = requireEvent(req, eventId, inviters);
        const row = db.prepare(`SELECT user_id AS id,role,invited_by,first_name AS firstName,field_id AS fieldId
          FROM cloud_memberships WHERE event_id=? AND user_id=?`).get(eventId, revoke[2]);
        if (!row || !canManage(user, row)) refuse(404, 'This volunteer is unavailable.');
        const { firstName, fieldId } = volunteerAssignment(current, user, input, row);
        db.prepare('UPDATE cloud_memberships SET first_name=?,field_id=? WHERE event_id=? AND user_id=?')
          .run(firstName, fieldId, eventId, row.id);
        return { firstName, fieldId };
      });
      return reply(res, saved);
    }
    if (revoke && method === 'DELETE') {
      const { eventId, user } = requireEvent(req, requestedId, inviters);
      const [, kind, id] = revoke;
      transaction(db, () => {
        const row = (kind === 'invites' ? db.prepare('SELECT id,role,invited_by,field_id AS fieldId FROM cloud_invites WHERE event_id=? AND id=?')
          : db.prepare('SELECT user_id AS id,role,invited_by,field_id AS fieldId FROM cloud_memberships WHERE event_id=? AND user_id=?')).get(eventId, id);
        if (!row || !canManage(user, row)) refuse(404, 'This volunteer or invitation is unavailable.');
        if (kind === 'invites') db.prepare('DELETE FROM cloud_invites WHERE event_id=? AND id=?').run(eventId, id);
        else {
          db.prepare('DELETE FROM cloud_memberships WHERE event_id=? AND user_id=?').run(eventId, id);
          db.prepare('DELETE FROM cloud_invites WHERE event_id=? AND invited_by=?').run(eventId, id);
          if (!db.prepare('SELECT 1 FROM cloud_memberships WHERE user_id=?').get(id)) {
            db.prepare('DELETE FROM cloud_sessions WHERE user_id=?').run(id);
          }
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
