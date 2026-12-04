# LinkForge

**A dependency-free URL shortener with click analytics, expiry, rate limiting, and optional bearer-token auth.**

![Node](https://img.shields.io/badge/node-%3E%3D22.5-339933?logo=node.js&logoColor=white)
![Runtime dependencies](https://img.shields.io/badge/runtime%20deps-0-2ea44f)
![Tests](https://img.shields.io/badge/tests-node%20--test-4c1)

LinkForge turns long URLs into short codes and records what happens next. Every redirect is logged with a hashed IP, referrer, and a lightweight user-agent breakdown, then surfaced through a JSON stats endpoint and a small dashboard. It runs on Node's standard library plus SQLite — no framework, no build step.

## Highlights

- Short codes from an unambiguous alphabet (`23456789abcdefghjkmnpqrstuvwxyz`) that omits `0`, `1`, `i`, `l`, and `o`
- Custom aliases with a reserved-word blocklist
- URL validation that allows only plain `http(s)` URLs and rejects embedded credentials
- Optional expiry (`expiresAt` or `expiresInDays`)
- Click analytics: totals, daily series, referrers, and browser/OS/device/bot breakdowns
- Per-IP fixed-window rate limiting with `X-RateLimit-Remaining` and `Retry-After`
- Optional `API_TOKEN` bearer auth for link creation
- Zero runtime dependencies — uses `node:http`, `node:sqlite`, and `node:crypto`

## Quick start

Requires **Node.js 22.5+** (for the built-in `node:sqlite` module).

```bash
# Populate demo links and click history
npm run seed

# Start the server
npm start
# LinkForge listening on http://localhost:3200
```

Open <http://localhost:3200> for the dashboard. No `npm install` is required.

Run the tests:

```bash
npm test
```

## API

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health, link count, and whether auth is enabled |
| `GET` | `/api/links?limit=50` | List recent links |
| `POST` | `/api/links` | Create a link |
| `GET` | `/api/links/:code/stats` | Click analytics for one code |
| `GET` | `/:code` | Redirect and record a click |

Create a link:

```bash
curl -X POST http://localhost:3200/api/links \
  -H 'content-type: application/json' \
  -d '{"url":"https://example.com/launch","alias":"launch","expiresInDays":30}'
```

| Field | Required | Notes |
| --- | --- | --- |
| `url` | yes | `http` or `https`, max 2048 characters, no credentials |
| `alias` | no | 3–32 chars of `A-Z a-z 0-9 _ -`, not reserved |
| `expiresAt` | no | ISO date in the future |
| `expiresInDays` | no | Positive number of days |

Responses use `201` on creation, `302` for redirects, and structured `{ "error": ..., "code": ... }` bodies on failure. When `API_TOKEN` is set, `POST /api/links` requires `Authorization: Bearer <token>`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3200` | HTTP port |
| `DB_PATH` | `data/linkforge.db` | SQLite database file |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate-limit window |
| `RATE_LIMIT_MAX` | `60` | Requests allowed per IP per window |
| `TRUST_PROXY` | off | Set to `1` to read the client IP from `X-Forwarded-For` |
| `API_TOKEN` | empty | Enables bearer-token auth for link creation when set |

## Project layout

```
linkforge/
├── src/
│   ├── server.js    # Listener, configuration, graceful shutdown
│   ├── app.js       # Routing, static files, redirect + click recording
│   ├── store.js     # SQLite schema and link/click queries
│   └── logic.js     # Pure code generation, URL validation, stats helpers
├── public/          # Dashboard (HTML/CSS/JS)
├── scripts/seed.js  # Demo links and synthetic click history
└── test/            # node --test suites for logic and HTTP API
```

## Design notes

- **No open redirects from credentials:** URLs containing a username or password are rejected.
- **Privacy-minded analytics:** IPs are hashed rather than stored raw.
- **Bounded retries:** code generation retries a fixed number of times and fails cleanly instead of looping forever.
- **Expired links** return `410 Gone` instead of redirecting, while their stats remain queryable.

## Limitations

- Fixed-window rate limiting is per process; it is not a distributed limiter.
- There is no user-account system — links are shared, and write access is either open or protected by one shared token.
- Analytics are aggregate; there is no individual visitor tracking.

---

Part of [@subhranshu28-tech](https://github.com/subhranshu28-tech)'s project collection.
