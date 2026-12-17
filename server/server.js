'use strict';
/* Muhiim Facility Services: static site + staff API on one server. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleApi, parseCookie, HttpError } = require('./api');
const { startBackupSchedule } = require('./backup');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT) || 8099;
const HOST = process.env.HOST || '127.0.0.1';
const COOKIE_SECURE = (process.env.COOKIE_SECURE || 'auto').toLowerCase();
const MAX_BODY = 1 * 1024 * 1024;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
};

const PUBLIC_PAGES = new Set(['/index.html', '/staff.html', '/doc.html']);

function sendJson(res, status, data, extraHeaders){
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function readBody(req){
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY){
        reject(new HttpError(413, 'Request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'The request is not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function serveFile(req, res, pathname){
  const rel = pathname === '/' ? '/index.html' : pathname;
  const target = path.join(ROOT, path.normalize(rel));
  if (!target.startsWith(ROOT + path.sep) || !target.startsWith(ROOT)) return notFound(res);
  const normalized = path.posix.normalize(rel);
  if (!PUBLIC_PAGES.has(normalized) && !normalized.startsWith('/assets/')) return notFound(res);
  if (rel.includes('\\') || normalized !== rel || rel.split('/').some(part => part.startsWith('.'))) return notFound(res);
  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) return notFound(res);
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(target).pipe(res);
  });
}

function notFound(res){
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

function isSecureRequest(req){
  if (COOKIE_SECURE === '1' || COOKIE_SECURE === 'true') return true;
  if (COOKIE_SECURE === '0' || COOKIE_SECURE === 'false') return false;
  // auto: mark the cookie Secure on HTTPS, including behind a proxy.
  if (req.socket && req.socket.encrypted) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function cookieHeader(sid, secure){
  return 'sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + 60 * 60 * 12 + (secure ? '; Secure' : '');
}

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch {
    return sendJson(res, 400, { error: 'Bad request.' });
  }

  let pathname;
  try { pathname = decodeURIComponent(url.pathname); }
  catch { return sendJson(res, 400, { error: 'Bad request.' }); }

  if (pathname.startsWith('/api/')){
    let body;
    try {
      body = (req.method === 'POST' || req.method === 'PATCH') ? await readBody(req) : {};
      const { status, data } = await handleApi(req, res, url, body);
      const headers = {};
      if (data && data.cookie){
        headers['Set-Cookie'] = cookieHeader(data.cookie, isSecureRequest(req));
        delete data.cookie;
      }
      if (data && data.clearCookie){
        headers['Set-Cookie'] = 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (isSecureRequest(req) ? '; Secure' : '');
        delete data.clearCookie;
      }
      return sendJson(res, status || 200, data, headers);
    } catch (err){
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.message, ...(err.data || {}) });
      console.error('[api]', req.method, pathname, err);
      return sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  }

  if (req.method !== 'GET' && req.method !== 'HEAD'){
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }
  serveFile(req, res, pathname);
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') console.error('Port ' + PORT + ' is already in use. Set PORT to a free port.');
  else console.error('Server error:', err.message);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('Muhiim server: http://' + HOST + ':' + PORT + '/index.html');
  console.log('Staff desk:   http://' + HOST + ':' + PORT + '/staff.html');
  if (COOKIE_SECURE !== 'auto') console.log('Session cookie Secure: ' + COOKIE_SECURE);
  startBackupSchedule();
});

process.on('SIGINT', () => server.close(() => process.exit(0)));
