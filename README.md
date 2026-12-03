# LinkForge

A URL shortener with click analytics, per-IP rate limiting and optional bearer-token auth. Node built-ins only; SQLite for persistence; a small static admin UI for creating links and exploring stats.

## Problem it solves

Short-link demos usually stop at redirecting. LinkForge records every click with privacy-conscious metadata, exposes useful analytics (timeline, referrers, browsers, recent events), and includes the operational guardrails you would want on a public write endpoint: validation, collision retries, expiry, rate limits and optional auth.

## Features

- `POST /api/links` with an optional custom alias (3–32 chars) and optional expiry (`expiresAt` ISO date or `expiresInDays` 1–365).
- `GET /:code` → 302 redirect; records a click with a salted SHA-256 hash of the IP (never the raw IP), referrer and summarised user-agent (browser/OS/device/bot).
- `GET /api/links/:code/stats`: exact click counter plus per-day timeline, top referrers, browsers and 10 most recent events.
- Expired links return 410 on redirect while keeping their stats; duplicate aliases return 409; invalid URLs/aliases return 400.
- Collision-resistant code generation (31-character unambiguous alphabet) with bounded retry, plus unit tests for the retry path.
- Per-IP sliding-window rate limiter on API traffic (except health) with `X-RateLimit-Remaining` and `Retry-After` headers.
- Optional `API_TOKEN`: when set, `POST /api/links` requires `Authorization: Bearer <token>`; reads stay public.
- Static admin page: create links, copy short URLs, browse all links, inspect stats. Paths are guarded against traversal.

## Stack

Node 26 built-ins: `node:http`, `node:sqlite`, `node:crypto`, `node:fs`. Plain HTML/CSS/JS UI. Zero dependencies, no build step.

## Quickstart

```bash
cd linkforge
npm run seed      # 4 demo links and deterministic click history
npm start         # http://localhost:3200
npm test
```

With auth and tighter limits:

```bash
API_TOKEN=s3cret RATE_LIMIT_MAX=10 RATE_LIMIT_WINDOW_MS=60000 PORT=3300 npm start
TRUST_PROXY=1 npm start   # only if behind a proxy you control
```

The admin page stores the token you type in `localStorage` on that browser only.

## Architecture / file map

```
linkforge/
├── package.json            # scripts: start, seed, test
├── src/
│   ├── logic.js            # pure code generation, validation, hashing, UA summary, rate limiter
│   ├── store.js            # SQLite schema, links/clicks queries, atomic click recording
│   ├── app.js              # HTTP routing, auth, rate limiting, redirects, static files
│   └── server.js           # env config + listener
├── scripts/seed.js         # deterministic demo links and click events (idempotent)
├── public/
│   ├── index.html          # admin UI shell
│   ├── styles.css          # dark admin styling
│   └── app.js              # fetch helpers, link list, stats visualisation
└── test/
    ├── logic.test.js       # generator, validation, hashing, rate limiter unit tests
    └── api.test.js         # API smoke, redirect, stats, auth, limits, traversal tests
```

Pure logic is separate from SQL and HTTP, so all rules are testable without a server.

## API examples

```bash
curl -X POST -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com/long/path","alias":"spring","expiresInDays":7}' \
  http://localhost:3200/api/links

curl -i http://localhost:3200/spring                 # 302 + click recorded
curl http://localhost:3200/api/links/spring/stats
curl http://localhost:3200/api/links
curl http://localhost:3200/api/health

# With API_TOKEN set:
curl -X POST -H 'Authorization: Bearer s3cret' -H 'Content-Type: application/json' \
  -d '{"url":"https://example.com"}' http://localhost:3200/api/links
```

Example stats response (abbreviated):

```json
{
  "link": { "code": "spring", "url": "https://example.com/long/path", "clicks": 2 },
  "totalClicks": 2,
  "timeline": [{ "day": "2026-12-03", "count": 2 }],
  "topReferrers": [{ "referrer": "(direct)", "count": 2 }],
  "browsers": [{ "browser": "Chrome", "count": 1 }],
  "recent": [{ "ts": "2026-12-03T10:00:00.000Z", "browser": "Chrome", "os": "macOS", "device": "desktop", "referrer": "(direct)" }]
}
```

## Tests

```bash
npm test
```

Runs `node --test` with `node:assert/strict`: unit tests for code generation/collision retries, URL and alias validation, expiry, IP hashing, user-agent summaries and the rate limiter; API tests on a temporary `DB_PATH` covering creation, redirects, click recording, stats, expiry, token auth, 429 responses and static traversal. Port 0 avoids collisions.

## Next steps

1. Add link deletion and rotation with an audit log.
2. Add per-link click goals, UTM parameter templates and campaign grouping.
3. Use a persistent token table with scoped keys instead of one shared env token.
4. Add geo/country analytics from a local IP database (no external network call at runtime).
5. Add a queue-based redirect writer for very high traffic instead of synchronous inserts.
