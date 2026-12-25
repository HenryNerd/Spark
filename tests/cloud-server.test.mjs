import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
