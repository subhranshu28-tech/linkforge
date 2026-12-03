import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  ForgeError,
  generateUniqueCode,
  hashIp,
  isExpired,
  normalizeCode,
  normalizeLinkInput,
  summarizeUserAgent,
} from './logic.js';

export const DEFAULT_DB_PATH = resolve('data/linkforge.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS links (
  code        TEXT PRIMARY KEY,
  url         TEXT NOT NULL,
  custom      INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  expires_at  TEXT,
  clicks      INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS clicks (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  code      TEXT NOT NULL REFERENCES links(code) ON DELETE CASCADE,
  ts        TEXT NOT NULL,
  day       TEXT NOT NULL,
  ip_hash   TEXT NOT NULL,
  referrer  TEXT NOT NULL DEFAULT '',
  browser   TEXT NOT NULL,
  os        TEXT NOT NULL,
  device    TEXT NOT NULL,
  bot       INTEGER NOT NULL DEFAULT 0,
  source    TEXT NOT NULL DEFAULT 'live'
);
CREATE INDEX IF NOT EXISTS idx_clicks_code_ts ON clicks(code, ts DESC);
CREATE INDEX IF NOT EXISTS idx_clicks_code_day ON clicks(code, day);
`;

export function openDb(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  mkdirSync(dirname(resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(resolve(dbPath));
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');
  if (dbPath !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

function publicLink(row) {
  return {
    code: row.code,
    url: row.url,
    custom: Boolean(row.custom),
    clicks: row.clicks,
    createdAt: row.created_at,
    expiresAt: row.expires_at || null,
  };
}

export function createStore(db) {
  const selectLink = db.prepare('SELECT * FROM links WHERE code = ?');
  const exists = (code) => Boolean(selectLink.get(code));

  function getLink(code) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{3,32}$/.test(code)) return null;
    const row = selectLink.get(code);
    return row ? publicLink(row) : null;
  }

  function createLink(input, now = new Date()) {
    const { url, alias, expiresAt } = normalizeLinkInput(input, now);
    if (alias && exists(alias)) {
      throw new ForgeError('That custom alias is already taken.', { status: 409, code: 'ALIAS_TAKEN' });
    }
    const code = alias || generateUniqueCode((candidate) => exists(candidate));
    const createdAt = now.toISOString();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (exists(code)) {
        throw new ForgeError('That short code is already taken.', { status: 409, code: 'ALIAS_TAKEN' });
      }
      db.prepare(`INSERT INTO links (code, url, custom, created_at, expires_at)
                  VALUES (?, ?, ?, ?, ?)`)
        .run(code, url, alias ? 1 : 0, createdAt, expiresAt);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* keep original error */ }
      throw error;
    }
    return getLink(code);
  }

  function recordClick(code, {
    ip = 'unknown', referrer = '', userAgent = '', now = new Date(), source = 'live',
  } = {}) {
    const link = getLink(code);
    if (!link) throw new ForgeError('Short link not found.', { status: 404, code: 'LINK_NOT_FOUND' });
    if (isExpired(link, now)) throw new ForgeError('This short link has expired.', { status: 410, code: 'LINK_EXPIRED' });

    const summary = summarizeUserAgent(userAgent);
    const ts = now.toISOString();
    const cleanReferrer = String(referrer || '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 300);
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = selectLink.get(code);
      if (!current) throw new ForgeError('Short link not found.', { status: 404, code: 'LINK_NOT_FOUND' });
      if (isExpired(publicLink(current), now)) {
        throw new ForgeError('This short link has expired.', { status: 410, code: 'LINK_EXPIRED' });
      }
      db.prepare(`
        INSERT INTO clicks (code, ts, day, ip_hash, referrer, browser, os, device, bot, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(code, ts, ts.slice(0, 10), hashIp(ip), cleanReferrer,
        summary.browser, summary.os, summary.device, summary.bot ? 1 : 0, source);
      db.prepare('UPDATE links SET clicks = clicks + 1 WHERE code = ?').run(code);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* keep original error */ }
      throw error;
    }
    return link.url;
  }

  function stats(code) {
    const link = getLink(normalizeCode(code));
    if (!link) throw new ForgeError('Short link not found.', { status: 404, code: 'LINK_NOT_FOUND' });
    const timeline = db.prepare(`
      SELECT day, COUNT(*) AS count FROM clicks WHERE code = ?
      GROUP BY day ORDER BY day DESC LIMIT 14
    `).all(code).reverse();
    const topReferrers = db.prepare(`
      SELECT CASE WHEN referrer = '' THEN '(direct)' ELSE referrer END AS referrer,
             COUNT(*) AS count FROM clicks WHERE code = ?
      GROUP BY 1 ORDER BY count DESC, referrer ASC LIMIT 5
    `).all(code);
    const browsers = db.prepare(`
      SELECT browser, COUNT(*) AS count FROM clicks WHERE code = ?
      GROUP BY browser ORDER BY count DESC LIMIT 5
    `).all(code);
    const recent = db.prepare(`
      SELECT ts, browser, os, device, referrer FROM clicks WHERE code = ?
      ORDER BY ts DESC LIMIT 10
    `).all(code).map((row) => ({
      ts: row.ts,
      browser: row.browser,
      os: row.os,
      device: row.device,
      referrer: row.referrer || '(direct)',
    }));
    return { link, totalClicks: link.clicks, timeline, topReferrers, browsers, recent };
  }

  function listLinks(limit = 50) {
    const size = Math.min(Math.max(Number.parseInt(limit, 10) || 50, 1), 200);
    return db.prepare(`
      SELECT code, url, custom, clicks, created_at AS createdAt, expires_at AS expiresAt
      FROM links ORDER BY created_at DESC, code ASC LIMIT ?
    `).all(size).map(publicLink);
  }

  function countLinks() {
    return db.prepare('SELECT COUNT(*) AS n FROM links').get().n;
  }

  return { getLink, createLink, recordClick, stats, listLinks, countLinks };
}
