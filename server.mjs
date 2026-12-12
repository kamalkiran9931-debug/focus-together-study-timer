import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)));
const sessions = new Map();
const maxAgeMs = 40_000;
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mp4': 'video/mp4', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml; charset=utf-8' };

function send(res, code, value, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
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

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && url.pathname === '/api/sessions') {
    prune();
    const now = Date.now();
    const active = [...sessions.values()].map(s => ({
      name: s.name, status: s.status, duration: s.duration,
      remaining: s.status === 'studying' ? Math.max(0, s.remaining - Math.floor((now - s.updatedAt) / 1000)) : s.remaining
    }));
    return send(res, 200, active);
  }
  if (req.method === 'POST' && (url.pathname === '/api/heartbeat' || url.pathname === '/api/leave')) {
    try {
      const data = await body(req);
      if (!data.id || !/^[a-zA-Z0-9_-]{8,80}$/.test(String(data.id))) return send(res, 400, { error: 'Invalid session' });
      if (url.pathname === '/api/leave') { sessions.delete(String(data.id)); return send(res, 200, { ok: true }); }
      const name = String(data.name ?? '').normalize('NFKC').trim().slice(0, 30);
      const status = ['studying', 'paused', 'ready', 'finished'].includes(data.status) ? data.status : null;
      const duration = Number(data.duration), remaining = Number(data.remaining);
      if (!name || !status || !Number.isFinite(duration) || !Number.isFinite(remaining) || duration < 1 || duration > 999999 * 3600) return send(res, 400, { error: 'Invalid timer data' });
      sessions.set(String(data.id), { name, status, duration: Math.floor(duration), remaining: Math.max(0, Math.min(Math.floor(duration), Math.floor(remaining))), updatedAt: Date.now() });
      return send(res, 200, { ok: true });
    } catch { return send(res, 400, { error: 'Invalid request' }); }
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain; charset=utf-8');
  let pathname;
  try { pathname = decodeURIComponent(url.pathname); } catch { return send(res, 400, 'Bad path', 'text/plain; charset=utf-8'); }
  if (pathname === '/') pathname = '/index.html';
  const file = resolve(root, `.${pathname}`);
  if (!file.startsWith(root + sep) || !existsSync(file)) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  const type = mime[extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': extname(file) === '.mp4' ? 'public, max-age=86400' : 'no-cache' });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
});

const port = Number(process.env.PORT || 3000);
server.listen(port, '0.0.0.0', () => console.log(`Focus Room listening on port ${port}`));

