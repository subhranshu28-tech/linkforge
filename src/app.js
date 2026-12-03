import { readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ForgeError, clientIp, createRateLimiter } from './logic.js';

const DEFAULT_PUBLIC_ROOT = fileURLToPath(new URL('../public/', import.meta.url));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function sendText(res, status, message) {
  const body = `${message}\n`;
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, error, isApi) {
  if (!(error instanceof ForgeError)) console.error('[linkforge]', error);
  const status = error instanceof ForgeError ? error.status : 500;
  const code = error instanceof ForgeError ? error.code : 'INTERNAL_ERROR';
  const message = status === 500 ? 'Unexpected server error.' : error.message;
  if (isApi) sendJson(res, status, { error: { code, message } });
  else sendText(res, status, message);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 32 * 1024) throw new ForgeError('Request body is too large.', { status: 413, code: 'BODY_TOO_LARGE' });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new ForgeError('Body must be a JSON object.', { code: 'INVALID_JSON' });
  }
}

function serveStatic(pathname, method, res, root) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new ForgeError('Malformed URL.', { code: 'MALFORMED_URL' });
  }
  if (decoded.includes('\0')) throw new ForgeError('Malformed URL.', { code: 'MALFORMED_URL' });
  if (decoded === '/' || decoded === '') decoded = '/index.html';
  const base = resolve(root);
  const filePath = resolve(base, `.${decoded}`);
  if (filePath !== base && !filePath.startsWith(base + sep)) {
    throw new ForgeError('Forbidden.', { status: 403, code: 'FORBIDDEN' });
  }
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    throw new ForgeError('Not found.', { status: 404, code: 'NOT_FOUND' });
  }
  if (!stat.isFile()) throw new ForgeError('Not found.', { status: 404, code: 'NOT_FOUND' });
  res.writeHead(200, {
    'Content-Type': MIME[extname(filePath).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(method === 'HEAD' ? undefined : readFileSync(filePath));
}

export function createApp({
  store,
  apiToken = process.env.API_TOKEN || '',
  limiter = createRateLimiter(),
  trustProxy = false,
  publicRoot = DEFAULT_PUBLIC_ROOT,
}) {
  return async function app(req, res) {
    let isApi = false;
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      const path = url.pathname;
      const method = req.method || 'GET';
      isApi = path.startsWith('/api/');
      const ip = clientIp(req, trustProxy);

      if (isApi && path !== '/api/health') {
        const decision = limiter.check(ip);
        if (!decision.allowed) {
          throw Object.assign(new ForgeError('Too many requests.', {
            status: 429,
            code: 'RATE_LIMITED',
          }), {
            headers: {
              'Retry-After': String(Math.max(1, Math.ceil((decision.resetAt - Date.now()) / 1000))),
              'X-RateLimit-Remaining': '0',
            },
          });
        }
        res.setHeader('X-RateLimit-Remaining', String(decision.remaining));
      }

      if (path === '/api/health' && method === 'GET') {
        return sendJson(res, 200, {
          status: 'ok', service: 'linkforge', links: store.countLinks(), authEnabled: Boolean(apiToken),
        });
      }
      if (path === '/api/links' && method === 'GET') {
        return sendJson(res, 200, { links: store.listLinks(url.searchParams.get('limit') || 50) });
      }
      if (path === '/api/links' && method === 'POST') {
        if (apiToken && req.headers.authorization !== `Bearer ${apiToken}`) {
          throw new ForgeError('A valid bearer token is required.', { status: 401, code: 'UNAUTHORIZED' });
        }
        const link = store.createLink(await readJson(req));
        return sendJson(res, 201, { link });
      }
      const statsMatch = /^\/api\/links\/([A-Za-z0-9_-]{3,32})\/stats$/.exec(path);
      if (statsMatch && method === 'GET') {
        return sendJson(res, 200, store.stats(statsMatch[1]));
      }
      if (isApi) throw new ForgeError('API endpoint not found.', { status: 404, code: 'NOT_FOUND' });

      if (method === 'GET' || method === 'HEAD') {
        // Serve known static files (and encoded paths, which may be traversal
        // attempts) before treating any other path as a short code.
        const staticCandidates = ['/', '/index.html', '/styles.css', '/app.js', '/favicon.ico'];
        const fileLikePath = path.includes('%') || path.includes('.');
        if (staticCandidates.includes(path) || fileLikePath) return serveStatic(path, method, res, publicRoot);
        if (/^\/[A-Za-z0-9_-]{3,32}\/?$/.test(path)) {
          const code = path.replace(/^\//, '').replace(/\/$/, '');
          const target = store.recordClick(code, {
            ip,
            referrer: req.headers.referer || req.headers.referrer || '',
            userAgent: req.headers['user-agent'] || '',
          });
          res.writeHead(302, {
            Location: target,
            'Cache-Control': 'no-store',
            'Referrer-Policy': 'no-referrer-when-downgrade',
          });
          return res.end(method === 'HEAD' ? undefined : `Redirecting to ${target}\n`);
        }
        throw new ForgeError('Not found.', { status: 404, code: 'NOT_FOUND' });
      }
      throw new ForgeError('Method not allowed.', { status: 405, code: 'METHOD_NOT_ALLOWED' });
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error.headers) for (const [name, value] of Object.entries(error.headers)) res.setHeader(name, value);
      sendError(res, error, isApi);
    }
  };
}
