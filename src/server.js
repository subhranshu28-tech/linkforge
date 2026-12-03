import { createServer } from 'node:http';
import { createApp } from './app.js';
import { createRateLimiter } from './logic.js';
import { createStore, openDb } from './store.js';

const port = Number(process.env.PORT) || 3200;
const windowMs = Math.max(1000, Number(process.env.RATE_LIMIT_WINDOW_MS) || 60000);
const max = Math.max(1, Number(process.env.RATE_LIMIT_MAX) || 60);
const trustProxy = (process.env.TRUST_PROXY || '').toLowerCase() === '1';

const db = openDb();
const store = createStore(db);
const limiter = createRateLimiter({ windowMs, max });
const app = createApp({ store, limiter, trustProxy, apiToken: process.env.API_TOKEN || '' });
const server = createServer(app);

server.listen(port, () => {
  console.log(`LinkForge listening on http://localhost:${port}`);
  console.log(`Rate limit: ${max} requests / ${windowMs} ms per IP${process.env.API_TOKEN ? ' · API token auth enabled' : ''}`);
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
