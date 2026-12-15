import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { neon } from '@neondatabase/serverless';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const sessions = new Map();
const maxAgeMs = 40_000;
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml' };
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
const scrypt = promisify(scryptCallback);
let dbPromise;
const authAttempts = new Map();

function send(res, code, value, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
  res.end(typeof value === 'string' ? value : JSON.stringify(value));
}
function prune() {
  const now = Date.now();
  for (const [id, session] of sessions) if (now - session.updatedAt > maxAgeMs) sessions.delete(id);
}
async function body(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) throw new Error('Body too large');
  }
  return raw ? JSON.parse(raw) : {};
}
async function ensureDb() {
  if (!sql) return false;
  if (!dbPromise) dbPromise = (async () => {
    await sql`CREATE TABLE IF NOT EXISTS app_users (id BIGSERIAL PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')), created_at TIMESTAMPTZ NOT NULL DEFAULT now())`;
    await sql`CREATE TABLE IF NOT EXISTS app_sessions (token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)`;
    await sql`CREATE INDEX IF NOT EXISTS app_sessions_expiry_idx ON app_sessions (expires_at)`;
    await sql`CREATE TABLE IF NOT EXISTS daily_progress (user_id BIGINT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE, progress_day DATE NOT NULL, seconds INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, progress_day))`;
    await sql`ALTER TABLE daily_progress ADD COLUMN IF NOT EXISTS pomodoros INTEGER NOT NULL DEFAULT 0`;
    await sql`CREATE TABLE IF NOT EXISTS user_settings (user_id BIGINT PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE, pomodoro JSONB NOT NULL DEFAULT '{}'::jsonb)`;
    const owner = String(process.env.ADMIN_USERNAME || '').trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD || '';
    if (owner && password.length >= 12) {
      const existing = await sql`SELECT id,password_hash,role FROM app_users WHERE username = ${owner} LIMIT 1`;
      if (!existing.length) {
        const hash = await passwordHash(password);
        await sql`INSERT INTO app_users (username, password_hash, role) VALUES (${owner}, ${hash}, 'admin') ON CONFLICT (username) DO NOTHING`;
      } else if (existing[0].role !== 'admin' && await verifyPassword(password, existing[0].password_hash)) {
        await sql`UPDATE app_users SET role='admin' WHERE id=${existing[0].id}`;
      }
    }
    return true;
  })();
  return dbPromise;
}
async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  const derived = await scrypt(password, salt, 64);
  return `${salt}:${Buffer.from(derived).toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !/^[a-f0-9]{128}$/i.test(hash || '')) return false;
  const derived = Buffer.from(await scrypt(password, salt, 64));
  const expected = Buffer.from(hash, 'hex');
  return expected.length === derived.length && timingSafeEqual(expected, derived);
}
function cookieToken(req) {
  const raw = req.headers.cookie || '';
  const found = raw.split(';').map(v => v.trim()).find(v => v.startsWith('focus_session='));
  return found ? decodeURIComponent(found.slice('focus_session='.length)) : '';
}
const tokenDigest = token => createHash('sha256').update(token).digest('hex');
async function signedIn(req) {
  const token = cookieToken(req);
  if (!token || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  const rows = await sql`SELECT u.id, u.username, u.role FROM app_sessions s JOIN app_users u ON u.id=s.user_id WHERE s.token_hash=${tokenDigest(token)} AND s.expires_at > now() LIMIT 1`;
  return rows[0] || null;
}
function tooMany(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
  const now = Date.now(), old = authAttempts.get(ip) || [];
  const recent = old.filter(t => now - t < 15 * 60_000);
  recent.push(now); authAttempts.set(ip, recent);
  return recent.length > 12;
}
const streakMinSeconds = 300; // a day counts toward the streak after 5 minutes of study
const dayNumber = day => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
function calcStreak(days, today) {
  const nums = [...new Set(days.map(dayNumber))].sort((a, b) => b - a);
  const todayNum = dayNumber(today);
  const studiedToday = nums[0] === todayNum;
  // Today does not break the streak until the day is over, so start from yesterday if needed.
  let expected = studiedToday ? todayNum : todayNum - 1, current = 0;
  for (const n of nums) { if (n === expected) { current++; expected--; } else if (n < expected) break; }
  let best = 0, run = 0, prev = null;
  for (const n of [...nums].reverse()) { run = prev !== null && n === prev + 1 ? run + 1 : 1; best = Math.max(best, run); prev = n; }
  return { current, best, studiedToday, minSeconds: streakMinSeconds };
}
function cleanPomodoro(d) {
  d = d && typeof d === 'object' ? d : {};
  const int = (v, min, max, fallback) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback; };
  return {
    focus: int(d.focus, 1, 180, 25), shortBreak: int(d.shortBreak, 1, 60, 5), longBreak: int(d.longBreak, 1, 120, 15), rounds: int(d.rounds, 2, 12, 4),
    autoStart: d.autoStart === true, sound: d.sound !== false, label: String(d.label ?? '').normalize('NFKC').trim().slice(0, 60)
  };
}
function cookie(res, token, maxAge) {
  const secure = '; Secure';
  res.setHeader('Set-Cookie', `focus_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const path = url.pathname;
  try {
    if (path.startsWith('/api/account') || path.startsWith('/api/progress')) {
      if (!await ensureDb()) return send(res, 503, { error: 'Account and progress features are waiting for the database setup.' });
      if (req.method === 'GET' && path === '/api/account/me') {
        const user = await signedIn(req);
        return send(res, 200, { user: user ? { username: user.username, role: user.role } : null });
      }
      if (req.method === 'POST' && path === '/api/account/register') {
        if (tooMany(req)) return send(res, 429, { error: 'Too many attempts. Try again later.' });
        const data = await body(req), username = String(data.username || '').trim().toLowerCase(), password = String(data.password || '');
        if (data.consent !== true) return send(res, 400, { error: 'Please read and accept the data notice to create an account.' });
        if (!/^[a-z0-9_]{3,24}$/.test(username)) return send(res, 400, { error: 'Username must be 3–24 letters, numbers, or underscores.' });
        if (password.length < 12 || password.length > 200) return send(res, 400, { error: 'Use a password or passphrase with at least 12 characters.' });
        const hash = await passwordHash(password);
        const inserted = await sql`INSERT INTO app_users (username,password_hash) VALUES (${username},${hash}) ON CONFLICT (username) DO NOTHING RETURNING id`;
        if (!inserted.length) return send(res, 409, { error: 'That username is already taken.' });
        const token = randomBytes(32).toString('base64url');
        await sql`INSERT INTO app_sessions (token_hash,user_id,expires_at) VALUES (${tokenDigest(token)},${inserted[0].id},now()+interval '30 days')`;
        cookie(res, token, 30 * 24 * 60 * 60);
        return send(res, 201, { ok: true, username, role: 'user' });
      }
      if (req.method === 'POST' && path === '/api/account/login') {
        if (tooMany(req)) return send(res, 429, { error: 'Too many attempts. Try again later.' });
        const data = await body(req), username = String(data.username || '').trim().toLowerCase(), password = String(data.password || '');
        const rows = await sql`SELECT id,username,password_hash,role FROM app_users WHERE username=${username} LIMIT 1`;
        if (!rows.length || !await verifyPassword(password, rows[0].password_hash)) return send(res, 401, { error: 'Username or password is incorrect.' });
        if (data.asAdmin === true && rows[0].role !== 'admin') return send(res, 403, { error: 'This account is not an admin account. Use the Student sign-in instead.' });
        const token = randomBytes(32).toString('base64url');
        await sql`INSERT INTO app_sessions (token_hash,user_id,expires_at) VALUES (${tokenDigest(token)},${rows[0].id},now()+interval '30 days')`;
        cookie(res, token, 30 * 24 * 60 * 60);
        return send(res, 200, { ok: true, username: rows[0].username, role: rows[0].role });
      }
      if (req.method === 'POST' && path === '/api/account/logout') {
        const token = cookieToken(req);
        if (token) await sql`DELETE FROM app_sessions WHERE token_hash=${tokenDigest(token)}`;
        cookie(res, '', 0); return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/api/account/delete') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to delete your account.' });
        await sql`DELETE FROM app_users WHERE id=${user.id}`;
        cookie(res, '', 0); return send(res, 200, { ok: true });
      }
      if (path === '/api/progress' && req.method === 'GET') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to see progress.' });
        const rows = await sql`SELECT progress_day,seconds,pomodoros FROM daily_progress WHERE user_id=${user.id} AND progress_day >= CURRENT_DATE-29 ORDER BY progress_day DESC`;
        const studied = await sql`SELECT progress_day::text AS day FROM daily_progress WHERE user_id=${user.id} AND seconds >= ${streakMinSeconds} ORDER BY progress_day DESC`;
        const [{ today }] = await sql`SELECT CURRENT_DATE::text AS today`;
        return send(res, 200, { days: rows.map(r => ({ day: new Date(r.progress_day).toISOString().slice(0,10), seconds: r.seconds, pomodoros: r.pomodoros })), streak: calcStreak(studied.map(r => r.day), today) });
      }
      if (path === '/api/progress/add' && req.method === 'POST') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to save study progress.' });
        const seconds = Number((await body(req)).seconds);
        if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) return send(res, 400, { error: 'Progress updates must be 1–60 seconds.' });
        await sql`INSERT INTO daily_progress (user_id,progress_day,seconds) VALUES (${user.id},CURRENT_DATE,${seconds}) ON CONFLICT (user_id,progress_day) DO UPDATE SET seconds=LEAST(daily_progress.seconds+EXCLUDED.seconds,86400)`;
        return send(res, 200, { ok: true });
      }
      if (path === '/api/progress/pomodoro' && req.method === 'GET') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to load your saved Pomodoro settings.' });
        const saved = await sql`SELECT pomodoro FROM user_settings WHERE user_id=${user.id} LIMIT 1`;
        const today = await sql`SELECT pomodoros FROM daily_progress WHERE user_id=${user.id} AND progress_day=CURRENT_DATE LIMIT 1`;
        return send(res, 200, { settings: cleanPomodoro(saved[0]?.pomodoro), today: today[0]?.pomodoros || 0 });
      }
      if (path === '/api/progress/pomodoro' && req.method === 'POST') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to save Pomodoro settings.' });
        const settings = cleanPomodoro(await body(req));
        await sql`INSERT INTO user_settings (user_id,pomodoro) VALUES (${user.id},${JSON.stringify(settings)}::jsonb) ON CONFLICT (user_id) DO UPDATE SET pomodoro=EXCLUDED.pomodoro`;
        return send(res, 200, { ok: true, settings });
      }
      if (path === '/api/progress/pomodoro/done' && req.method === 'POST') {
        const user = await signedIn(req);
        if (!user) return send(res, 401, { error: 'Sign in to save finished Pomodoros.' });
        const rows = await sql`INSERT INTO daily_progress (user_id,progress_day,seconds,pomodoros) VALUES (${user.id},CURRENT_DATE,0,1) ON CONFLICT (user_id,progress_day) DO UPDATE SET pomodoros=LEAST(daily_progress.pomodoros+1,200) RETURNING pomodoros`;
        return send(res, 200, { ok: true, today: rows[0].pomodoros });
      }
      if (path === '/api/progress/admin' && req.method === 'GET') {
        const user = await signedIn(req);
        if (!user || user.role !== 'admin') return send(res, 403, { error: 'Owner access only.' });
        const rows = await sql`SELECT u.username,p.progress_day,p.seconds,p.pomodoros FROM daily_progress p JOIN app_users u ON u.id=p.user_id WHERE p.progress_day >= CURRENT_DATE-29 ORDER BY p.progress_day DESC,u.username LIMIT 1000`;
        const [{ students }] = await sql`SELECT count(*)::int AS students FROM app_users WHERE role='user'`;
        return send(res, 200, { students, rows: rows.map(r => ({ username: r.username, day: new Date(r.progress_day).toISOString().slice(0,10), seconds: r.seconds, pomodoros: r.pomodoros })) });
      }
      return send(res, 404, { error: 'Not found.' });
    }
    if (req.method === 'GET' && path === '/api/sessions') {
      prune(); const now = Date.now();
      return send(res, 200, [...sessions.values()].map(s => ({ name: s.name, status: s.status, duration: s.duration, remaining: s.status === 'studying' ? Math.max(0, s.remaining - Math.floor((now - s.updatedAt) / 1000)) : s.remaining })));
    }
    if (req.method === 'POST' && (path === '/api/heartbeat' || path === '/api/leave')) {
      const data = await body(req);
      if (!data.id || !/^[a-zA-Z0-9_-]{8,80}$/.test(String(data.id))) return send(res, 400, { error: 'Invalid session' });
      if (path === '/api/leave') { sessions.delete(String(data.id)); return send(res, 200, { ok: true }); }
      const name = String(data.name ?? '').normalize('NFKC').trim().slice(0, 30);
      const status = ['studying', 'paused', 'ready', 'finished'].includes(data.status) ? data.status : null;
      const duration = Number(data.duration), remaining = Number(data.remaining);
      if (!name || !status || !Number.isFinite(duration) || !Number.isFinite(remaining) || duration < 1 || duration > 999999 * 3600) return send(res, 400, { error: 'Invalid timer data' });
      sessions.set(String(data.id), { name, status, duration: Math.floor(duration), remaining: Math.max(0, Math.min(Math.floor(duration), Math.floor(remaining))), updatedAt: Date.now() });
      return send(res, 200, { ok: true });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
    let pathname;
    try { pathname = decodeURIComponent(path); } catch { return send(res, 400, 'Bad path', 'text/plain; charset=utf-8'); }
    if (pathname === '/') pathname = '/index.html';
    const file = resolve(root, `.${pathname}`);
    if (!file.startsWith(root + sep) || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const type = mime[extname(file).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': extname(file) === '.mp4' ? 'public, max-age=86400' : 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(file).pipe(res);
  } catch (error) {
    console.error('Request failed:', error?.message || 'unknown error');
    return send(res, 500, { error: 'Something went wrong. Please try again.' });
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => console.log(`Focus Room listening on port ${port}; database ${sql ? 'configured' : 'not configured'}`));
