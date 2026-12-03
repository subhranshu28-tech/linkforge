import { fileURLToPath } from 'node:url';
import { hashIp, summarizeUserAgent } from '../src/logic.js';
import { openDb } from '../src/store.js';

export const DEMO_LINKS = [
  { code: 'launch', url: 'https://example.com/product/launch-week', custom: true },
  { code: 'docs', url: 'https://example.com/docs/getting-started', custom: true },
  { code: 'k7m3qa', url: 'https://example.org/blog/designing-small-tools', custom: false },
  { code: 'p4w9tx', url: 'https://example.net/events/meetup', custom: false },
];

const REFERRERS = ['', '', 'https://news.ycombinator.com/', 'https://example.com/team', 'https://www.google.com/'];
const AGENTS = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:121.0) Gecko/20100101 Firefox/121.0',
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
];

export function seed(db, now = new Date()) {
  const anchor = new Date(now);
  anchor.setUTCHours(12, 0, 0, 0);
  const insertLink = db.prepare(`
    INSERT INTO links (code, url, custom, created_at, expires_at, clicks) VALUES (?, ?, ?, ?, NULL, 0)
    ON CONFLICT(code) DO UPDATE SET url = excluded.url, custom = excluded.custom
  `);
  const insertClick = db.prepare(`
    INSERT INTO clicks (code, ts, day, ip_hash, referrer, browser, os, device, bot, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed')
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare("DELETE FROM clicks WHERE source = 'seed'").run();
    for (const link of DEMO_LINKS) {
      insertLink.run(link.code, link.url, link.custom ? 1 : 0, anchor.toISOString());
      db.prepare('UPDATE links SET clicks = 0 WHERE code = ?').run(link.code);
    }
    DEMO_LINKS.forEach((link, linkIndex) => {
      const clickCount = 12 - linkIndex * 2;
      for (let i = 0; i < clickCount; i += 1) {
        const ts = new Date(anchor.getTime() - (6 - (i % 7)) * 86400000 + i * 3600000).toISOString();
        const ua = AGENTS[(i + linkIndex) % AGENTS.length];
        const summary = summarizeUserAgent(ua);
        const referrer = REFERRERS[(i + linkIndex) % REFERRERS.length];
        insertClick.run(link.code, ts, ts.slice(0, 10), hashIp(`demo-ip-${i % 5}`), referrer,
          summary.browser, summary.os, summary.device, summary.bot ? 1 : 0);
        db.prepare('UPDATE links SET clicks = clicks + 1 WHERE code = ?').run(link.code);
      }
    });
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* keep original error */ }
    throw error;
  }
  return DEMO_LINKS.reduce((sum, link, index) => sum + 12 - index * 2, 0);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const db = openDb();
  const clicks = seed(db);
  console.log(`Seeded ${DEMO_LINKS.length} links and ${clicks} deterministic click events.`);
  db.close();
}
