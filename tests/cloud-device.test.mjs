import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createCloudServer } from '../cloud/server.mjs';

const password = 'test-only-device-password';
const organizerEmail = 'organizer@example.test';
const redField = { id: 'red', name: 'Red Field', color: '#c44133' };
const blueField = { id: 'blue', name: 'Blue Field', color: '#2456aa' };
const eventIdFrom = event => `/events/${event}`;

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'spark-device-test-'));
  const dbPath = join(directory, 'event.sqlite');
  const server = await createCloudServer({ dbPath, organizerEmail, organizerPassword: password });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(path, { method = 'GET', json, cookie, status } = {}) {
    const response = await fetch(origin + '/api' + path, {
      method,
      headers: { ...(json === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}) },
      body: json === undefined ? undefined : JSON.stringify(json)
    });
    const data = await response.json();
    if (status !== undefined) assert.equal(response.status, status, JSON.stringify(data));
    const cookies = response.headers.getSetCookie();
    return { data, status: response.status, cookies, cookie: cookies[0]?.split(';')[0] };
  }
  const organizer = (await request('/login', { method: 'POST', json: { email: organizerEmail, password }, status: 200 })).cookie;
  const { eventId, plan, draftRevision } = (await request('/event', { cookie: organizer, status: 200 })).data;
  const prefix = eventIdFrom(eventId);
  await request(prefix + '/event', {
    method: 'PUT', cookie: organizer, json: { draftRevision, plan: { ...plan, fields: [redField, blueField] } }, status: 200
  });
  async function invite(email, role, fieldId) {
    const { data } = await request(prefix + '/invites', { method: 'POST', cookie: organizer,
      json: { email, role, fieldId }, status: 201 });
    return request('/invites/accept', { method: 'POST', json: { token: data.token, password }, status: 200 });
  }
  return { request, organizer, eventId, prefix, invite, dbPath };
}

test('device requests remain private and can only be approved within a lead’s role and field', async t => {
  const { request, organizer, eventId, prefix, invite } = await setup(t);
  const { cookie: lead } = await invite('lead@example.test', 'queueLead', 'red');
  const { cookie: queued } = await invite('queuer@example.test', 'queuer', 'red');

  const { data: { request: highRequest } } = await request('/device-requests', { method: 'POST',
    json: { eventId, firstName: 'Morgan', role: 'queueLead' }, status: 201 });
  await request('/device-requests', { method: 'POST', json: { eventId, firstName: 'Morgan', role: 'organizer' }, status: 400 });
  const entry = await request('/device-requests', { method: 'POST',
    json: { eventId, firstName: '  Alex  ', role: 'queuer' }, status: 201 });
  assert.match(entry.cookies[0], /^spark_cloud_device_request=[\w-]{43}; Path=\/api; HttpOnly; SameSite=Strict;/);
  const appRequest = entry.data.request;
  assert.equal(appRequest.firstName, 'Alex');
  assert.equal(appRequest.status, 'pending');
  assert.match(appRequest.code, /^[A-F0-9]{6}$/);
  assert.deepEqual((await request('/device-requests', { status: 200 })).data, { request: null });
  assert.deepEqual((await request('/device-requests', { cookie: entry.cookie, status: 200 })).data.request, appRequest);
  await request(prefix + '/event', { cookie: entry.cookie, status: 401 });
  await request('/device-requests/claim', { method: 'POST', cookie: entry.cookie, json: {}, status: 409 });
  await request(prefix + '/device-requests', { cookie: queued, status: 403 });
  const visible = await request(prefix + '/device-requests', { cookie: lead, status: 200 });
  assert.deepEqual(visible.data.requests, [appRequest]);

  const approve = (id, fieldId) => request(prefix + '/device-requests/' + id,
    { method: 'PUT', cookie: lead, json: { action: 'approve', fieldId } });
  assert.equal((await approve(highRequest.id, 'red')).status, 404);
  assert.equal((await approve(appRequest.id, 'blue')).status, 403);
  assert.equal((await approve(appRequest.id, null)).status, 403);
  const other = (await request('/events', { method: 'POST', cookie: organizer, json: { name: 'Other event' }, status: 201 })).data.eventId;
  await request(eventIdFrom(other) + '/device-requests/' + appRequest.id,
    { method: 'PUT', cookie: organizer, json: { action: 'approve' }, status: 404 });
  assert.equal((await approve(appRequest.id, 'red')).data.request.status, 'approved');
  await request(prefix + '/event', { cookie: entry.cookie, status: 401 });

  const session = await request('/device-requests/claim', { method: 'POST', json: {}, cookie: entry.cookie, status: 200 });
  assert.equal(session.data.eventId, eventId);
  assert.deepEqual(session.data.user, { id: session.data.user.id, email: null, role: 'volunteer', device: true });
  assert.match(session.cookies[1], /Max-Age=0/);
  await request('/device-requests/claim', { method: 'POST', json: {}, cookie: entry.cookie, status: 409 });
  const view = (await request(prefix + '/event', { cookie: session.cookie, status: 200 })).data;
  assert.equal(view.role, 'queuer');
  assert.deepEqual(view.assignment, { firstName: 'Alex', fieldId: 'red' });
  await request(eventIdFrom(other) + '/event', { cookie: session.cookie, status: 404 });
  const list = (await request(prefix + '/invites', { cookie: lead, status: 200 })).data.users;
  assert.deepEqual(list.find(row => row.id === session.data.user.id), { id: session.data.user.id, email: null,
    role: 'queuer', device: true, firstName: 'Alex', fieldId: 'red' });
  await request(prefix + '/volunteers/' + session.data.user.id, { method: 'DELETE', cookie: lead, status: 200 });
  await request(prefix + '/event', { cookie: session.cookie, status: 401 });
});

test('QR passes are short lived, single use, and scoped to the issuing lead’s role and field', async t => {
  const { request, invite, organizer, eventId, prefix, dbPath } = await setup(t);
  const lead = await invite('lead@example.test', 'queueLead', 'red');
  const issue = (role, fieldId, status) => request(prefix + '/device-pass',
    { method: 'POST', cookie: lead.cookie, json: { role, fieldId }, status });
  await issue('scorekeeper', 'red', 403);
  await issue('queuer', 'blue', 403);
  await issue('queuer', null, 403);
  const { data: pass } = await issue('queuer', 'red', 201);
  assert.equal(pass.eventId, eventId);
  assert.ok(pass.expiresAt > Date.now() && pass.expiresAt - Date.now() <= 5 * 60 * 1000);
  const redeem = (token, firstName = 'Casey', cookie) => request('/device-pass/redeem',
    { method: 'POST', json: { token, firstName }, cookie });
  assert.equal((await redeem(pass.token, 'Casey', organizer)).status, 409);
  assert.equal((await redeem(pass.token, '')).status, 400);
  const concurrent = await Promise.all([redeem(pass.token), redeem(pass.token)]);
  assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 404]);
  const device = concurrent.find(result => result.status === 200);
  assert.equal(device.data.user.device, true);
  assert.equal(device.data.user.email, null);
  const view = (await request(prefix + '/event', { cookie: device.cookie, status: 200 })).data;
  assert.equal(view.role, 'queuer');
  assert.deepEqual(view.assignment, { firstName: 'Casey', fieldId: 'red' });

  const { data: expired } = await issue('queuer', 'red', 201);
  const db = new DatabaseSync(dbPath);
  try {
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM cloud_device_passes').all()).includes(expired.token));
    db.exec('UPDATE cloud_device_passes SET expires_at=1');
  } finally { db.close(); }
  assert.equal((await redeem(expired.token)).status, 404);

  const { data: revoked } = await issue('queuer', 'red', 201);
  await request(prefix + '/volunteers/' + lead.data.user.id, { method: 'DELETE', cookie: organizer, status: 200 });
  assert.equal((await redeem(revoked.token)).status, 409);
});

test('a browser can cancel its own request, and a denied request cannot sign in', async t => {
  const { request, organizer, eventId, prefix, dbPath } = await setup(t);
  const submit = () => request('/device-requests', { method: 'POST', json: { eventId, firstName: 'Jordan', role: 'volunteer' }, status: 201 });
  const cancelled = await submit();
  await request('/device-requests', { method: 'DELETE', cookie: cancelled.cookie, status: 200 });
  await request(prefix + '/device-requests/' + cancelled.data.request.id,
    { method: 'PUT', cookie: organizer, json: { action: 'approve' }, status: 404 });
  const denied = await submit();
  await request(prefix + '/device-requests/' + denied.data.request.id,
    { method: 'PUT', cookie: organizer, json: { action: 'deny' }, status: 200 });
  assert.equal((await request('/device-requests', { cookie: denied.cookie, status: 200 })).data.request.status, 'denied');
  await request('/device-requests/claim', { method: 'POST', cookie: denied.cookie, json: {}, status: 409 });
  await request(prefix + '/event', { cookie: denied.cookie, status: 401 });

  const expired = await submit();
  const db = new DatabaseSync(dbPath);
  try {
    db.prepare('UPDATE cloud_device_requests SET expires_at=1 WHERE id=?').run(expired.data.request.id);
  } finally { db.close(); }
  assert.deepEqual((await request('/device-requests', { cookie: expired.cookie, status: 200 })).data, { request: null });
  await request(prefix + '/device-requests/' + expired.data.request.id,
    { method: 'PUT', cookie: organizer, json: { action: 'approve' }, status: 404 });
});
