import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { VolunteerAuth } from '../auth.mjs';

test('volunteer edits and deletion enforce roles and preserve a Scorekeeper', async () => {
  const db = new DatabaseSync(':memory:');
  const auth = new VolunteerAuth(db);
  let cookie = '';
  const call = async (method, path, body, authenticated = true) => {
    const req = Readable.from([JSON.stringify(body)]);
    req.method = method; req.headers = { cookie: authenticated ? cookie : '' };
    let status, result;
    const res = { setHeader(key, value) { if (key === 'Set-Cookie') cookie = value.split(';')[0]; }, writeHead(code) { status = code; }, end(value) { result = JSON.parse(value); } };
    await auth.handle(req, res, path);
    return { status, ...result };
  };
  try {
    assert.equal((await call('POST', '/api/auth/setup', { name: 'Alex Morgan' })).status, 400);
    const setup = await call('POST', '/api/auth/setup', { name: 'Alex m.' });
    assert.equal(setup.user.name, 'Alex M');
    assert.equal(setup.user.code, 'alexm');
    assert.equal((await call('POST', '/api/volunteers', { name: 'Sam Lee', role: 'Announcer' })).status, 400);
    const added = await call('POST', '/api/volunteers', { name: 'Sam L', role: 'Announcer' });
    assert.equal(added.user.code, 'saml');
    assert.equal((await call('PATCH', '/api/volunteers', { id: added.user.id, name: 'Sam R', role: 'Scorekeeper' }, false)).status, 403);
    assert.equal((await call('PATCH', '/api/volunteers', { id: added.user.id, name: 'Sam Lane', role: 'Scorekeeper' })).status, 400);
    const edited = await call('PATCH', '/api/volunteers', { id: added.user.id, name: 'Sam R', role: 'Scorekeeper' });
    assert.equal(edited.user.code, undefined);
    assert.equal(edited.user.name, 'Sam R');
    assert.equal(db.prepare('SELECT name FROM volunteers WHERE id=?').get(added.user.id).name, 'Sam R');
    assert.equal(edited.user.role, 'Scorekeeper');
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run('test-token', added.user.id, Date.now() + 10000);
    assert.equal((await call('DELETE', '/api/volunteers', { id: added.user.id })).status, 200);
    assert.equal(db.prepare('SELECT * FROM sessions WHERE user_id=?').all(added.user.id).length, 0);
    const readded = await call('POST', '/api/volunteers', { name: 'Sam L', role: 'Announcer' });
    assert.equal(readded.user.code, 'saml2');
    assert.notEqual(readded.user.code, added.user.code);
    assert.equal((await call('POST', '/api/auth/login', { code: added.user.code }, false)).status, 401);
    assert.equal((await call('DELETE', '/api/volunteers', { id: setup.user.id })).status, 409);
    assert.equal((await call('PATCH', '/api/volunteers', { id: setup.user.id, name: 'Alex M', role: 'Announcer' })).status, 409);

    db.prepare('UPDATE volunteers SET name=? WHERE id=?').run('Alex Quinn Morgan', setup.user.id);
    assert.equal(auth.list()[0].name, 'Alex M');
    const renamedLogin = await call('POST', '/api/auth/login', { code: setup.user.code }, false);
    assert.equal(renamedLogin.user.name, 'Alex M');
    assert.equal(renamedLogin.user.code, undefined);
    assert.equal((await call('GET', '/api/auth', {})).user.name, 'Alex M');
  } finally { db.close(); }
});
