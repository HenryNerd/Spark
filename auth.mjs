import { randomBytes, createHash } from 'node:crypto';

const roles = ['Scorekeeper', 'Announcer'];
const loginWindowMs = 60_000;
const failedLoginLimit = 5;
const digest = value => createHash('sha256').update(value).digest('hex');
const normalizeCode = code => code.replaceAll('-', '').trim().normalize('NFC').toLowerCase().normalize('NFC');
const codeHash = code => `sha256:${digest(normalizeCode(code))}`;
const cookieToken = req => req.headers.cookie?.split(';').map(value => value.trim())
  .find(value => value.startsWith('spark_session='))?.slice('spark_session='.length);

function volunteerName(value) {
  const name = typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
  if (name.length > 100) throw new Error('Name must be 100 characters or fewer.');
  const match = /^(\S+) (\p{L}\p{M}*)\.?$/u.exec(name);
  if (!match) throw new Error('Enter a first name and a single letter for the last initial.');
  const [, firstName, initial] = match;
  const uppercase = initial.toUpperCase();
  return `${firstName} ${/^\p{L}\p{M}*$/u.test(uppercase) ? uppercase : initial}`;
}

function publicVolunteer({ id, name, role }) {
  const parts = name.normalize('NFC').trim().split(/\s+/);
  if (parts.length < 2) return { id, name, role };
  const last = parts.at(-1);
  const initial = last.match(/^\p{L}\p{M}*/u)?.[0] ?? [...last][0];
  return { id, name: `${parts[0]} ${initial}`, role };
}

export class VolunteerAuth {
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
    this.failures = new Map();
    this.nextFailureCleanup = 0;
    db.exec(`CREATE TABLE IF NOT EXISTS volunteers (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('Scorekeeper','Announcer')), code TEXT NOT NULL UNIQUE);
      CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS retired_volunteer_codes (code TEXT PRIMARY KEY);`);
    this.transaction(() => {
      const legacy = db.prepare("SELECT id, code FROM volunteers WHERE code NOT LIKE 'sha256:%' AND code NOT LIKE 'revoked:%'").all();
      const revoke = db.prepare("UPDATE volunteers SET code='revoked:' || id WHERE id=?");
      for (const { id, code } of legacy) {
        this.retireCode(codeHash(code));
        revoke.run(id);
      }
    });
  }

  list() { return this.db.prepare('SELECT id, name, role FROM volunteers ORDER BY name').all().map(publicVolunteer); }

  user(req) {
    const token = cookieToken(req);
    if (!token) return null;
    const user = this.db.prepare(`SELECT v.id, v.name, v.role FROM volunteers v
      JOIN sessions s ON s.user_id=v.id WHERE s.token=? AND s.expires>?`).get(digest(token), this.now());
    return user ? publicVolunteer(user) : null;
  }

  session(user, res) {
    const token = randomBytes(32).toString('hex');
    const now = this.now();
    this.db.prepare('DELETE FROM sessions WHERE expires<=?').run(now);
    this.db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token), user.id, now + 7 * 86400000);
    res.setHeader('Set-Cookie', `spark_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`);
  }

  transaction(work) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  retireCode(hash) {
    if (hash.startsWith('sha256:')) this.db.prepare('INSERT OR IGNORE INTO retired_volunteer_codes VALUES (?)').run(hash);
  }

  issueCode(name) {
    const base = normalizeCode(name.replaceAll(' ', ''));
    const used = this.db.prepare(`SELECT 1 FROM volunteers WHERE code=?
      UNION ALL SELECT 1 FROM retired_volunteer_codes WHERE code=?`);
    for (let number = 1; ; number++) {
      const code = number === 1 ? base : `${base}${number}`;
      const hash = codeHash(code);
      if (!used.get(hash, hash)) return { code, hash };
    }
  }

  replaceCode(id, requiredRole) {
    return this.transaction(() => {
      const existing = this.db.prepare('SELECT id, name, role, code FROM volunteers WHERE id=?').get(id);
      if (!existing || requiredRole && existing.role !== requiredRole) return null;
      const user = publicVolunteer(existing);
      const { code, hash } = this.issueCode(user.name);
      this.retireCode(existing.code);
      this.db.prepare('UPDATE volunteers SET code=? WHERE id=?').run(hash, id);
      this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
      return { ...user, code };
    });
  }

  login(req, res, body, reply) {
    const now = this.now();
    if (now >= this.nextFailureCleanup) {
      for (const [address, attempts] of this.failures) if (attempts.until <= now) this.failures.delete(address);
      this.nextFailureCleanup = now + loginWindowMs;
    }
    const address = req.socket?.remoteAddress || '';
    const previous = this.failures.get(address);
    const attempts = previous?.until > now ? previous : { count: 0, until: now + loginWindowMs };
    if (attempts.count >= failedLoginLimit) {
      res.setHeader('Retry-After', Math.ceil((attempts.until - now) / 1000));
      return reply(429, { error: 'Too many sign-in attempts. Wait a minute and try again.' });
    }
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const found = this.db.prepare('SELECT id, name, role FROM volunteers WHERE code=?').get(codeHash(code));
    if (!found) {
      attempts.count++;
      this.failures.set(address, attempts);
      return reply(401, { error: 'Login code not recognized. Ask your Scorekeeper for a current code.' });
    }
    this.failures.delete(address);
    this.session(found, res);
    return reply(200, { user: publicVolunteer(found) });
  }

  async handle(req, res, path) {
    const reply = (status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
    const managing = path === '/api/volunteers' || path === '/api/volunteers/replace-code';
    if (path === '/api/auth' && req.method === 'GET') {
      return reply(200, { user: this.user(req), setup: this.list().length === 0 });
    }
    if (path === '/api/auth/logout' && req.method === 'POST') {
      const token = cookieToken(req);
      if (token) this.db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token));
      res.setHeader('Set-Cookie', 'spark_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      return reply(200, { ok: true });
    }
    if (managing && this.user(req)?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
    if (path === '/api/volunteers' && req.method === 'GET') return reply(200, this.list());
    const methods = path === '/api/volunteers' ? ['POST', 'PATCH', 'DELETE'] : ['POST'];
    if (!['/api/auth/login', '/api/auth/setup', '/api/volunteers', '/api/volunteers/replace-code'].includes(path) || !methods.includes(req.method)) {
      return reply(404, { error: 'Not found.' });
    }
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 10000) return reply(413, { error: 'Request too large.' });
      }
      const body = JSON.parse(raw);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { error: 'Invalid request.' });
      if (path === '/api/auth/login') return this.login(req, res, body, reply);
      if (managing && this.user(req)?.role !== 'Scorekeeper') return reply(403, { error: 'Scorekeeper access required.' });
      if (path === '/api/volunteers/replace-code') {
        const signedIn = this.user(req);
        const user = this.replaceCode(String(body.id || ''));
        if (user?.id === signedIn.id) this.session(user, res);
        return user ? reply(200, { user }) : reply(404, { error: 'Volunteer not found.' });
      }
      if (path === '/api/volunteers' && ['PATCH', 'DELETE'].includes(req.method)) {
        const existing = this.db.prepare('SELECT id, name, role FROM volunteers WHERE id=?').get(String(body.id || ''));
        if (!existing) return reply(404, { error: 'Volunteer not found.' });
        if (existing.role === 'Scorekeeper' && (req.method === 'DELETE' || body.role !== 'Scorekeeper') &&
            this.list().filter(volunteer => volunteer.role === 'Scorekeeper').length <= 1) {
          return reply(409, { error: 'Keep at least one Scorekeeper.' });
        }
        if (req.method === 'DELETE') {
          this.transaction(() => {
            this.retireCode(this.db.prepare('SELECT code FROM volunteers WHERE id=?').get(existing.id).code);
            this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(existing.id);
            this.db.prepare('DELETE FROM volunteers WHERE id=?').run(existing.id);
          });
          return reply(200, { ok: true });
        }
        const name = volunteerName(body.name);
        if (!roles.includes(body.role)) throw new Error('Choose Scorekeeper or Announcer.');
        this.db.prepare('UPDATE volunteers SET name=?, role=? WHERE id=?').run(name, body.role, existing.id);
        return reply(200, { user: { ...existing, name, role: body.role } });
      }
      const name = volunteerName(body.name);
      const setup = path === '/api/auth/setup';
      const role = setup ? 'Scorekeeper' : body.role;
      if (!roles.includes(role)) throw new Error('Choose Scorekeeper or Announcer.');
      const created = this.transaction(() => {
        if (setup && this.list().length) return null;
        const { code, hash } = this.issueCode(name);
        const user = { id: randomBytes(16).toString('hex'), name, role, code };
        this.db.prepare('INSERT INTO volunteers VALUES (?,?,?,?)').run(user.id, name, role, hash);
        return user;
      });
      if (!created) return reply(409, { error: 'The first Scorekeeper has already been created.' });
      if (setup) this.session(created, res);
      return reply(201, { user: created });
    } catch (error) {
      return reply(400, { error: error instanceof SyntaxError ? 'Invalid request.' : error.message });
    }
  }
}
