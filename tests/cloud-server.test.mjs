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
  await request('/queue', { method: 'PUT', json: checkIn, headers: scorekeeper });
  await request('/queue', { method: 'PUT', json: { ...checkIn, teamNumber: '103' }, headers: queued, status: 409 });
  await request('/queue', { method: 'PUT', json: checkIn, headers: organizer });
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

test('live queuing is field-scoped and the venue bridge carries only queue and live-field status', async t => {
  const { request } = await cloud(t);
  const { cookie } = await request('/login', { json: { email: 'organizer@example.test', password: accountPassword } });
  const organizer = { cookie };
  const first = plan.matches[0];
  const nextPlan = {
    ...plan,
    fields: [...plan.fields, { id: 'blue', name: 'Blue Field', color: '#2277cc' }],
    matches: [
      first,
      { ...first, id: 'next', name: 'Next match' },
      { ...first, id: 'other', name: 'Blue match', fieldId: 'blue' },
      { ...first, id: 'tbd', name: 'Unassigned match', teamB: 'TBD' }
    ]
  };
  const { data: { eventId } } = await request('/event', {
    method: 'PUT', json: { draftRevision: 0, plan: nextPlan }, headers: organizer
  });
  const scoped = '/events/' + eventId;
  async function invite(headers, input) {
    const { data: { token } } = await request(scoped + '/invites', { json: input, headers, status: 201 });
    const accepted = await request('/invites/accept', { json: { token, password: accountPassword } });
    return { id: accepted.data.user.id, headers: { cookie: accepted.cookie } };
  }
  const lead = await invite(organizer, {
    email: 'lead@example.test', role: 'queueLead', firstName: 'Lead', fieldId: 'field'
  });
  const queuer = await invite(lead.headers, {
    email: 'runner@example.test', role: 'queuer', firstName: ' Alex '
  });
  await request(scoped + '/invites', { json: {
    email: 'blue@example.test', role: 'queuer', firstName: 'Blue', fieldId: 'blue'
  }, headers: lead.headers, status: 403 });
  await request(scoped + '/invites', { json: {
    email: 'all@example.test', role: 'queuer', firstName: 'All', fieldId: null
  }, headers: lead.headers, status: 403 });
  const assignment = (await request(scoped + '/event', { headers: queuer.headers })).data.assignment;
  assert.deepEqual(assignment, { firstName: 'Alex', fieldId: 'field' });
  const volunteers = (await request(scoped + '/invites', { headers: lead.headers })).data;
  assert.deepEqual(volunteers.users, [{
    id: queuer.id, role: 'queuer', email: 'runner@example.test', firstName: 'Alex', fieldId: 'field'
  }]);
  await request(scoped + '/volunteers/' + queuer.id, {
    method: 'PUT', json: { fieldId: 'blue' }, headers: lead.headers, status: 403
  });
  const renamed = await request(scoped + '/volunteers/' + queuer.id, {
    method: 'PUT', json: { firstName: 'Al' }, headers: organizer
  });
  assert.deepEqual(renamed.data, { firstName: 'Al', fieldId: 'field' });

  const { code } = (await request(scoped + '/setup-code', { json: {}, headers: organizer })).data;
  const credential = randomBytes(32).toString('base64url');
  const bridge = { authorization: 'Bearer ' + credential };
  await request('/bridge/claim', { json: { code, credential, supportsMatchSlots: true } });
  const live = { eventId, generation: 'venue-generation', revision: 1 };
  const telemetry = [{ fieldId: 'field', matchId: 'match', status: 'running', deadlineAt: Date.now() + 90_000 }];
  await request('/bridge/activate', { json: { ...live, plan: nextPlan, liveFields: telemetry }, headers: bridge });
  assert.deepEqual((await request(scoped + '/event', { headers: queuer.headers })).data.liveFields, telemetry);
  const stage = (matchId, next, headers = lead.headers, status = 200) =>
    request(scoped + '/queue-stage', { method: 'PUT', json: { matchId, stage: next }, headers, status });
  await stage('match', 'queuing', queuer.headers, 403);
  await stage('other', 'queuing', lead.headers, 403);
  await stage('other', 'queuing', organizer);
  await stage('match', 'queuing');
  const collision = await stage('next', 'queuing', lead.headers, 409);
  assert.match(collision.data.error, /already has a match/i);
  await stage('next', 'on-deck');
  const active = await stage('next', 'on-field', lead.headers, 409);
  assert.match(active.data.error, /running another match/i);
  await stage('match', 'on-field');

  const side = { matchId: 'next', teamNumber: '101' };
  await request(scoped + '/queue-task', { method: 'PUT', json: { ...side, matchId: 'other', status: 'on-the-way' },
    headers: queuer.headers, status: 403 });
  const task = await request(scoped + '/queue-task', {
    method: 'PUT', json: { ...side, status: 'on-the-way' }, headers: queuer.headers
  });
  assert.deepEqual(task.data.queueTasks, [{ ...side, status: 'on-the-way' }]);
  assert.equal(task.data.assignment.firstName, 'Al');
  await request('/bridge/queue', { json: {
    ...side, ...live, kind: 'presence', present: true, expectedMatch: { ...first, teamA: '102' }
  }, headers: bridge, status: 409 });
  const bridgeArrival = await request('/bridge/queue', { json: {
    ...side, ...live, kind: 'presence', present: true, expectedMatch: first
  }, headers: bridge });
  assert.deepEqual(bridgeArrival.data.queueTasks, []);
  assert.deepEqual(bridgeArrival.data.queue.map(({ matchId, teamNumber }) => ({ matchId, teamNumber })), [side]);
  assert.equal(bridgeArrival.data.revision, live.revision);
  assert.deepEqual(bridgeArrival.data.queueStages.map(({ matchId, stage }) => [matchId, stage]),
    [['match', 'on-field'], ['next', 'on-deck'], ['other', 'queuing']]);
  await request(scoped + '/queue-task', { method: 'PUT', json: { ...side, status: 'not-found' },
    headers: queuer.headers, status: 409 });
  await request('/bridge/queue', { json: {
    ...live, generation: 'other-generation', kind: 'stage', matchId: 'match', stage: 'complete'
  }, headers: bridge, status: 409 });
  await request(scoped + '/queue-stage', {
    method: 'PUT', json: { matchId: 'match', ifStage: 'on-deck', stage: 'complete' }, headers: lead.headers, status: 409
  });
  const updatedPlan = { ...nextPlan, matches: nextPlan.matches.map(match => match.id === 'next' ? { ...match, teamA: '103' } : match) };
  const persisted = await request('/bridge/sync', { json: {
    ...live, revision: 2, plan: updatedPlan, liveFields: [{ fieldId: 'field', matchId: null, status: 'empty', deadlineAt: null }]
  }, headers: bridge });
  assert.deepEqual(persisted.data.queue, []);
  assert.equal(persisted.data.queueStages.some(item => item.matchId === 'next'), false);
  await stage('match', 'complete');
  const tbd = await stage('tbd', 'on-field', lead.headers, 409);
  assert.match(tbd.data.error, /TBD/);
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
  assert.deepEqual(migrated.assignment, { firstName: '', fieldId: null });
  assert.deepEqual(migrated.queueStages, []);
  assert.deepEqual(migrated.queueTasks, []);
  assert.deepEqual(migrated.liveFields, []);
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

test('draft CSV import saves valid teams and schedule items together and leaves failed imports untouched', async t => {
  const { request } = await cloud(t);
  const organizer = { cookie: (await request('/login', {
    json: { email: 'organizer@example.test', password: accountPassword }
  })).cookie };
  const first = (await request('/events', { headers: organizer })).data.events[0].eventId;
  const other = (await request('/events', { json: { name: 'Other event' }, headers: organizer, status: 201 })).data;
  const event = id => '/events/' + id + '/event';
  const importCsv = (kind, csv, draftRevision, { id = first, headers = organizer, status = 200 } = {}) =>
    request('/events/' + id + '/import-csv', { json: { kind, csv, draftRevision }, headers, status });
  await request(event(first), { method: 'PUT', json: { draftRevision: 0, plan }, headers: organizer });

  const teams = (await importCsv('teams', '\uFEFFTeam Number,Team Name\r\n0104,"Gears, Inc."\r\n101,New Name', 1)).data;
  assert.equal(teams.imported, 2);
  assert.equal(teams.draftRevision, 2);
  assert.deepEqual(teams.plan.teams, [
    { number: '101', name: 'New Name' }, ...plan.teams.slice(1), { number: '0104', name: 'Gears, Inc.' }
  ]);
  assert.deepEqual(teams.plan.matches, plan.matches);

  const schedule = (await importCsv('schedule', [
    'Name,Type,Time,Field,Team A,Team B',
    '"Practice 1, extra",Practice,9:15 am,field 1,0104,101',
    'Introductions,Non Break Item,9:10 AM,,,'
  ].join('\n'), 2)).data;
  assert.equal(schedule.imported, 2);
  assert.equal(schedule.draftRevision, 3);
  assert.deepEqual(schedule.plan.matches[0], plan.matches[0]);
  assert.deepEqual(schedule.plan.matches.slice(1).map(({ id, ...match }) => match), [
    { name: 'Practice 1, extra', type: 'Practice', time: '9:15 AM', fieldId: 'field', teamA: '0104', teamB: '101' },
    { name: 'Introductions', type: 'Non Break Item', time: '9:10 AM', fieldId: '', teamA: '', teamB: '' }
  ]);
  assert.equal(new Set(schedule.plan.matches.map(match => match.id)).size, 3);

  const invalidTeams = await importCsv('teams', 'Number,Name\n105,"Two\nlines"\n105,Duplicate', 3, { status: 400 });
  assert.match(invalidTeams.data.error, /^Row 4: Team 105/);
  const invalidSchedule = await importCsv('schedule',
    'Check-in,Non Break Item,9:00 AM,,,\nUnknown,Practice,10:00 AM,Field 1,999,101', 3, { status: 400 });
  assert.match(invalidSchedule.data.error, /^Row 2: Choose Team A/);
  const testMatch = await importCsv('schedule', 'Test,Test Match,10:00 AM,Field 1,101,102', 3, { status: 400 });
  assert.match(testMatch.data.error, /^Row 1: Use Robot Round/);
  await importCsv('teams', '555,Stale', 2, { status: 409 });
  await importCsv('teams', '101,' + 'é'.repeat(262145), 3, { status: 413 });
  await importCsv('teams', '555,Anonymous', 3, { headers: {}, status: 401 });

  const invitation = (await request('/events/' + first + '/invites', {
    json: { email: 'volunteer@example.test', role: 'volunteer' }, headers: organizer, status: 201
  })).data;
  const volunteer = { cookie: (await request('/invites/accept', {
    json: { token: invitation.token, password: accountPassword }
  })).cookie };
  await importCsv('teams', '555,Volunteer', 3, { headers: volunteer, status: 403 });
  await importCsv('teams', '555,Other event', 0, { id: other.eventId, headers: volunteer, status: 404 });
  assert.deepEqual((await request(event(other.eventId), { headers: organizer })).data, other);
  const { imported, ...beforeFailures } = schedule;
  assert.deepEqual((await request(event(first), { headers: organizer })).data, beforeFailures);

  const { code } = (await request('/events/' + first + '/setup-code', { json: {}, headers: organizer })).data;
  await request('/bridge/claim', { json: { code, credential: randomBytes(32).toString('base64url') } });
  await importCsv('teams', '555,Locked draft', 3, { status: 409 });
  const locked = (await request(event(first), { headers: organizer })).data;
  assert.equal(locked.phase, 'paired');
  assert.equal(locked.draftRevision, 3);
  assert.deepEqual(locked.plan, schedule.plan);
});
