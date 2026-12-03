import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { createRateLimiter } from '../src/logic.js';
import { createStore, openDb } from '../src/store.js';

async function makeServer(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'linkforge-test-'));
  const db = openDb(join(dir, 'links.db'));
  const store = createStore(db);
  const limiter = options.limiter || createRateLimiter({ max: 100 });
  const server = createServer(createApp({ store, limiter, apiToken: options.apiToken || '' }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { base, db, store };
}

async function request(base, path, options = {}) {
  const { method = 'GET', body, token, headers = {} } = options;
  const allHeaders = { ...headers };
  if (body !== undefined) allHeaders['content-type'] = 'application/json';
  if (token) allHeaders.authorization = `Bearer ${token}`;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: allHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await response.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { status: response.status, headers: response.headers, body: parsed };
}

test('health, link creation and validation', async (t) => {
  const { base } = await makeServer(t);
  const health = await request(base, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.links, 0);
  assert.equal(health.body.authEnabled, false);

  const created = await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.com/deep/path', alias: 'launch' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.link.code, 'launch');
  assert.equal(created.body.link.custom, true);

  const generated = await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.org', expiresInDays: 5 },
  });
  assert.equal(generated.status, 201);
  assert.match(generated.body.link.code, /^[2-9a-km-z]{6}$/);
  assert.ok(generated.body.link.expiresAt);

  assert.equal((await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.com', alias: 'launch' },
  })).status, 409);
  assert.equal((await request(base, '/api/links', {
    method: 'POST', body: { url: 'javascript:alert(1)' },
  })).status, 400);
  assert.equal((await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.com', expiresAt: '2020-01-01' },
  })).status, 400);
  assert.equal((await request(base, '/api/links', { method: 'POST', body: 'nope' })).body.error.code, 'INVALID_JSON');
  assert.equal((await request(base, '/api/links/nope/stats')).status, 404);
});

test('redirect records a click and stats aggregate it', async (t) => {
  const { base, db } = await makeServer(t);
  await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.com/article', alias: 'read' },
  });
  const first = await request(base, '/read', {
    headers: {
      referer: 'https://news.example.org/story',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0',
      'x-forwarded-for': '198.51.100.1',
    },
  });
  assert.equal(first.status, 302);
  assert.equal(first.headers.get('location'), 'https://example.com/article');
  await request(base, '/read', { headers: { 'user-agent': 'curl/8.0' } });

  const stats = await request(base, '/api/links/read/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body.totalClicks, 2);
  assert.equal(stats.body.timeline[0].count, 2);
  assert.deepEqual(stats.body.topReferrers, [{ referrer: '(direct)', count: 1 }, { referrer: 'https://news.example.org/story', count: 1 }]);
  assert.ok(stats.body.browsers.some((b) => b.browser === 'Chrome'));
  assert.equal(stats.body.recent.length, 2);

  const rows = db.prepare('SELECT ip_hash FROM clicks').all();
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => /^[0-9a-f]{16}$/.test(row.ip_hash)));
  assert.equal((await request(base, '/missing-code')).status, 404);
});

test('expired links return 410 but keep their stats', async (t) => {
  const { base, db } = await makeServer(t);
  await request(base, '/api/links', {
    method: 'POST', body: { url: 'https://example.com', alias: 'old', expiresInDays: 1 },
  });
  db.prepare('UPDATE links SET expires_at = ? WHERE code = ?').run('2020-01-01T00:00:00.000Z', 'old');
  const response = await request(base, '/old');
  assert.equal(response.status, 410);
  assert.equal((await request(base, '/api/links/old/stats')).status, 200);
});

test('API token auth protects writes only when configured', async (t) => {
  const { base } = await makeServer(t, { apiToken: 's3cret' });
  const payload = { url: 'https://example.com/secure', alias: 'secure' };
  assert.equal((await request(base, '/api/links', { method: 'POST', body: payload })).status, 401);
  assert.equal((await request(base, '/api/links', { method: 'POST', body: payload, token: 'wrong' })).status, 401);
  assert.equal((await request(base, '/api/links', { method: 'POST', body: payload, token: 's3cret' })).status, 201);
  assert.equal((await request(base, '/api/links/secure/stats')).status, 200);
  assert.equal((await request(base, '/api/health')).body.authEnabled, true);
});

test('per-IP rate limiting returns 429 and health stays available', async (t) => {
  const limiter = createRateLimiter({ windowMs: 60000, max: 2 });
  const { base } = await makeServer(t, { limiter });
  assert.equal((await request(base, '/api/links')).status, 200);
  assert.equal((await request(base, '/api/links')).status, 200);
  const blocked = await request(base, '/api/links');
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal((await request(base, '/api/health')).status, 200);
});

test('static admin page is served and traversal is blocked', async (t) => {
  const { base } = await makeServer(t);
  const html = await fetch(`${base}/`);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /LinkForge/);
  const script = await fetch(`${base}/app.js`);
  assert.match(script.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(`${base}/%2e%2e%2f%2e%2e%2fpackage.json`)).status, 403);
  assert.equal((await fetch(`${base}/missing.css`)).status, 404);
  assert.equal((await fetch(`${base}/`, { method: 'POST' })).status, 405);
});
