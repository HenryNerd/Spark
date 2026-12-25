import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudServer } from '../cloud/server.mjs';
import { cloudPlanFor, eventFromCloudPlan } from '../src/cloud-state.mjs';

const accountPassword = 'integration-test-password';

async function cloud(t, dbPath = ':memory:', bootstrap = true) {
  const server = await createCloudServer({
    dbPath,
    ...(bootstrap ? { organizerEmail: 'organizer@example.test', organizerPassword: accountPassword } : {})
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    const closed = once(server, 'close');
    server.close();
    await closed;
  };
  t.after(close);
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, { status = 200, json, method, headers = {} } = {}) => {
    const response = await fetch(base + '/api' + path, {
      method: method || (json === undefined ? 'GET' : 'POST'),
      headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: json === undefined ? undefined : JSON.stringify(json)
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
  return { request, close };
}

const plan = {
  event: { name: 'Spark Scrimmage', date: '2026-12-28', timeZone: 'America/Chicago', matchLength: 150 },
  fields: [{ id: 'field', name: 'Field 1', color: '#227799' }],
  teams: [{ number: '101', name: 'One' }, { number: '102', name: 'Two' }, { number: '103', name: 'Three' }],
  matches: [{ id: 'match', name: 'Robot Round 1', type: 'Robot Round', time: '9:00 AM', fieldId: 'field', teamA: '101', teamB: '102' }],
  breaks: []
};

test('cloud setup is resumable and committed revisions fence off different databases', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-cloud-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'cloud.sqlite');
  const instance = await cloud(t, dbPath);
  const { request } = instance;
  await request('/event', { status: 401 });
  const organizer = { cookie: (await request('/login', { json: { email: 'organizer@example.test', password: accountPassword } })).cookie };
  await request('/setup-code', { json: {}, headers: organizer, status: 409 });
  await request('/event', { method: 'PUT', json: { draftRevision: 0, plan }, headers: { ...organizer, origin: 'https://example.test' }, status: 403 });
  const saved = await request('/event', { method: 'PUT', json: { draftRevision: 0, plan: { ...plan, secrets: ['discard me'] } }, headers: organizer });
  assert.deepEqual(saved.data.plan, plan);
  const { code } = (await request('/setup-code', { json: {}, headers: organizer })).data;
  const credential = randomBytes(32).toString('base64url');
  const headers = { authorization: `Bearer ${credential}` };
  const claimed = (await request('/bridge/claim', { json: { code, credential } })).data;
  assert.deepEqual(claimed, { eventId: saved.data.eventId, plan, draftRevision: 1 });
  await request('/bridge/claim', { json: { code, credential: randomBytes(32).toString('base64url') }, status: 409 });
  await request('/event', { method: 'PUT', json: { draftRevision: 1, plan }, headers: organizer, status: 409 });
  await instance.close();

  const restarted = await cloud(t, dbPath, false);
  assert.deepEqual((await restarted.request('/bridge/claim', { json: { code, credential } })).data, claimed);
  const base = { eventId: claimed.eventId, generation: 'venue-generation', revision: 1 };
  await restarted.request('/bridge/activate', { json: { ...base, plan }, status: 401 });
  await restarted.request('/bridge/activate', { json: { ...base, plan }, headers });
  const renumbered = { ...plan, teams: [{ number: '201', name: 'One' }, ...plan.teams.slice(1)],
    matches: [{ ...plan.matches[0], teamA: '201' }] };
  await restarted.request('/bridge/activate', { json: { ...base, revision: 2, plan: renumbered }, headers });
  await restarted.request('/bridge/sync', { json: base, headers, status: 409 });
  await restarted.request('/bridge/sync', { json: { ...base, revision: 2, generation: 'copied-database' }, headers, status: 409 });
  await restarted.request('/bridge/sync', { json: { ...base, revision: 3 }, headers, status: 400 });
  await restarted.request('/bridge/sync', { json: { ...base, revision: 2 }, headers });
  const view = (await restarted.request('/event', { headers: organizer })).data;
  assert.deepEqual(view.plan, renumbered);
  assert.equal(view.phase, 'live');
  assert.equal(typeof view.lastSyncedAt, 'number');
});

test('scorekeepers can delegate queue leads and each lead manages only their own queuers', async t => {
  const { request } = await cloud(t);
  const organizer = { cookie: (await request('/login', { json: { email: 'organizer@example.test', password: accountPassword } })).cookie };
  async function invite(headers, role, email) {
    return (await request('/invites', { json: { email, role }, headers, status: 201 })).data.token;
  }
  async function accept(invitation) {
    return { cookie: (await request('/invites/accept', { json: { token: invitation, password: accountPassword } })).cookie };
  }
  const scorekeeper = await accept(await invite(organizer, 'scorekeeper', 'desk@example.test'));
  const leadInvitation = await invite(scorekeeper, 'queueLead', 'lead@example.test');
  const lead = await accept(leadInvitation);
  await request('/invites/accept', { json: { token: leadInvitation, password: accountPassword }, status: 404 });
  await request('/invites', { json: { email: 'higher@example.test', role: 'scorekeeper' }, headers: lead, status: 403 });
  await request('/setup-code', { json: {}, headers: scorekeeper, status: 403 });
  const queued = await accept(await invite(lead, 'queuer', 'queue@example.test'));
  const other = await accept(await invite(organizer, 'queuer', 'other@example.test'));
  await request('/invites', { headers: queued, status: 403 });
  const otherId = (await request('/session', { headers: other })).data.user.id;
  await request(`/volunteers/${otherId}`, { method: 'DELETE', headers: lead, status: 404 });
  assert.equal((await request('/invites', { headers: lead })).data.users.length, 1);

  await request('/event', { method: 'PUT', json: { draftRevision: 0, plan }, headers: organizer });
  const { code } = (await request('/setup-code', { json: {}, headers: organizer })).data;
  const credential = randomBytes(32).toString('base64url');
  const bridge = { authorization: `Bearer ${credential}` };
  const { eventId } = (await request('/bridge/claim', { json: { code, credential } })).data;
  const base = { eventId, generation: 'venue-generation', revision: 1 };
  await request('/bridge/activate', { json: { ...base, plan }, headers: bridge });
  const checkIn = { matchId: 'match', teamNumber: '101', present: true };
  await request('/queue', { method: 'PUT', json: checkIn, headers: scorekeeper, status: 403 });
  await request('/queue', { method: 'PUT', json: { ...checkIn, teamNumber: '103' }, headers: queued, status: 409 });
  await request('/queue', { method: 'PUT', json: checkIn, headers: queued });
  await request('/queue', { method: 'PUT', json: checkIn, headers: queued });
  const sync = await request('/bridge/sync', { json: base, headers: bridge });
  assert.equal(sync.data.queue.length, 1);
  assert.equal(sync.data.queue[0].teamNumber, '101');
  assert.equal(typeof sync.data.queue[0].updatedAt, 'number');
  const replaced = { ...plan, matches: [{ ...plan.matches[0], teamB: '103' }] };
  const next = await request('/bridge/sync', { json: { ...base, revision: 2, plan: replaced }, headers: bridge });
  assert.deepEqual(next.data.queue, []);
  assert.deepEqual((await request('/event', { headers: queued })).data.plan, replaced);
  const queuedId = (await request('/session', { headers: queued })).data.user.id;
  await request(`/volunteers/${queuedId}`, { method: 'DELETE', headers: lead });
  await request('/event', { headers: queued, status: 401 });
  await request('/event', { headers: other });
});

test('materializing an event leaves timers and production assets local', () => {
  const materialized = eventFromCloudPlan({
    ...plan,
    event: { ...plan.event, seasonLogo: '/api/private', volume: 1000 },
    fields: [{ ...plan.fields[0], status: 'running', currentMatch: 'match' }],
    matches: [{ ...plan.matches[0], status: 'running', countdownDeadlineAt: 10 }]
  });
  assert.equal(materialized.fields[0].status, 'empty');
  assert.equal(materialized.fields[0].currentMatch, null);
  assert.equal(materialized.matches[0].status, 'scheduled');
  assert.equal(materialized.matches[0].countdownDeadlineAt, undefined);
  assert.deepEqual(cloudPlanFor(materialized), plan);
});

test('upgrading a single-event database preserves its venue pairing, check-ins, sessions and invitations', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'spark-cloud-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dbPath = join(directory, 'cloud.sqlite');
  const eventId = randomUUID();
  const organizerId = randomUUID();
  const queuerId = randomUUID();
  const oldSession = randomBytes(32).toString('base64url');
  const oldInvite = randomBytes(32).toString('base64url');
  const credential = randomBytes(32).toString('base64url');
  const code = '1A2B3C4D5E6F7A8B9C0D';
  const now = Date.now();
  const generation = 'original-venue';
  const revision = 14;
  const digest = value => createHash('sha256').update(value).digest('hex');
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(accountPassword, salt, 32).toString('hex');
  const legacy = new DatabaseSync(dbPath);
  try {
    // This intentionally uses the schema shipped before multiple events.
    legacy.exec(`
      CREATE TABLE cloud_event (
        slot INTEGER PRIMARY KEY CHECK (slot = 1), id TEXT NOT NULL UNIQUE,
        draft_revision INTEGER NOT NULL, draft_json TEXT NOT NULL,
        setup_hash TEXT, setup_expires_at INTEGER, credential_hash TEXT,
        generation TEXT, revision INTEGER, plan_json TEXT, last_synced_at INTEGER
      ) STRICT;
      CREATE TABLE cloud_users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
        salt TEXT NOT NULL, password_hash TEXT NOT NULL, invited_by TEXT, disabled_at INTEGER
      ) STRICT;
      CREATE TABLE cloud_sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES cloud_users(id), expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE cloud_invites (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, role TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, invited_by TEXT NOT NULL REFERENCES cloud_users(id), expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE cloud_queue (
        match_id TEXT NOT NULL, team_number TEXT NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (match_id, team_number)
      ) STRICT;
    `);
    legacy.prepare('INSERT INTO cloud_event VALUES (1,?,?,?,?,?,?,?,?,?,?)')
      .run(eventId, 2, JSON.stringify(plan), digest(code), now + 60_000, digest(credential),
        generation, revision, JSON.stringify(plan), now);
    const insertUser = legacy.prepare('INSERT INTO cloud_users VALUES (?,?,?,?,?,?,NULL)');
    insertUser.run(organizerId, 'organizer@example.test', 'organizer', salt, hash, null);
    insertUser.run(queuerId, 'queue@example.test', 'queuer', salt, hash, organizerId);
    legacy.prepare('INSERT INTO cloud_sessions VALUES (?,?,?)').run(digest(oldSession), queuerId, now + 60_000);
    legacy.prepare('INSERT INTO cloud_invites VALUES (?,?,?,?,?,?)')
      .run(randomUUID(), 'incoming@example.test', 'volunteer', digest(oldInvite), organizerId, now + 60_000);
    legacy.prepare('INSERT INTO cloud_queue VALUES (?,?,?)').run('match', '101', now);
  } finally { legacy.close(); }

  const upgraded = await cloud(t, dbPath, false);
  const { request } = upgraded;
  const scoped = '/events/' + eventId;
  const queuer = { cookie: 'spark_cloud_session=' + oldSession };
  const listed = (await request('/events', { headers: queuer })).data.events;
  assert.deepEqual(listed, [{ eventId, name: plan.event.name, date: plan.event.date, phase: 'live', role: 'queuer' }]);
  const migrated = (await request(scoped + '/event', { headers: queuer })).data;
  assert.deepEqual(migrated.plan, plan);
  assert.deepEqual(migrated.queue, [{ matchId: 'match', teamNumber: '101', present: true, updatedAt: now }]);
  assert.equal((await request('/bridge/claim', { json: { code, credential } })).data.eventId, eventId);
  const published = (await request('/bridge/sync', { json: { eventId, generation, revision },
    headers: { authorization: 'Bearer ' + credential } })).data;
  assert.deepEqual(published.queue, migrated.queue);
  const accepted = await request('/invites/accept', { json: { token: oldInvite, password: accountPassword } });
  assert.equal(accepted.data.eventId, eventId);
  const organizer = { cookie: (await request('/login', { json: { email: 'organizer@example.test', password: accountPassword } })).cookie };
  const second = (await request('/events', { json: { name: 'Second event' }, headers: organizer, status: 201 })).data;
  assert.notEqual(second.eventId, eventId);
  assert.equal((await request('/events', { headers: organizer })).data.events.length, 2);
  await upgraded.close();
  const reopened = await cloud(t, dbPath, false);
  assert.equal((await reopened.request('/events', { headers: organizer })).data.events.length, 2);
  assert.deepEqual((await reopened.request(scoped + '/event', { headers: queuer })).data.queue, migrated.queue);
});
