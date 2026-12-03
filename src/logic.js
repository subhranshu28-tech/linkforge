import { createHash, randomBytes } from 'node:crypto';

/** Pure rules and helpers: no database or HTTP dependencies. */

export const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyz'; // omits 0, 1, i, l, o
export const RESERVED_CODES = new Set(['api', 'health', 'admin', 'assets', 'docs', 'login', 'index']);
export const MAX_URL_LENGTH = 2048;

export class ForgeError extends Error {
  constructor(message, { status = 400, code = 'BAD_REQUEST' } = {}) {
    super(message);
    this.name = 'ForgeError';
    this.status = status;
    this.code = code;
  }
}

function randomUnit() {
  return randomBytes(4).readUInt32BE(0) / 4294967296;
}

export function generateCode(length = 6, random = randomUnit) {
  if (!Number.isInteger(length) || length < 4 || length > 16) {
    throw new RangeError('Code length must be between 4 and 16.');
  }
  let code = '';
  for (let i = 0; i < length; i += 1) {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError('random() must return [0, 1).');
    code += ALPHABET[Math.floor(value * ALPHABET.length)];
  }
  return code;
}

/** Tries `attempts` times with fresh randomness; never loops forever. */
export function generateUniqueCode(exists, { length = 6, random = randomUnit, attempts = 12 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    const code = generateCode(length, random);
    if (!exists(code)) return code;
  }
  throw new ForgeError('Could not generate a unique short code.', { status: 500, code: 'CODE_COLLISION' });
}

export function normalizeCode(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{3,32}$/.test(raw)) {
    throw new ForgeError('Invalid short code.', { code: 'INVALID_CODE' });
  }
  if (RESERVED_CODES.has(raw.toLowerCase())) {
    throw new ForgeError('That alias is reserved.', { code: 'RESERVED_CODE' });
  }
  return raw;
}

export function normalizeLinkInput(input, now = new Date()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ForgeError('A JSON object with a url is required.', { code: 'INVALID_BODY' });
  }
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  if (rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) {
    throw new ForgeError(`URL must be 1-${MAX_URL_LENGTH} characters.`, { code: 'INVALID_URL' });
  }
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ForgeError('URL is not valid.', { code: 'INVALID_URL' });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) {
    throw new ForgeError('Only plain http(s) URLs without credentials are allowed.', { code: 'INVALID_URL' });
  }

  const alias = input.alias === undefined || input.alias === null || input.alias === ''
    ? null
    : normalizeCode(String(input.alias));

  let expiresAt = null;
  if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt !== '') {
    const time = new Date(input.expiresAt).getTime();
    if (!Number.isFinite(time) || time <= now.getTime()) {
      throw new ForgeError('Expiry must be a date in the future.', { code: 'INVALID_EXPIRY' });
    }
    expiresAt = new Date(time).toISOString();
  } else if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== '') {
    const days = Number(input.expiresInDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new ForgeError('expiresInDays must be an integer from 1 to 365.', { code: 'INVALID_EXPIRY' });
    }
    expiresAt = new Date(now.getTime() + days * 86400000).toISOString();
  }
  return { url: parsed.toString(), alias, expiresAt };
}

export function isExpired(link, now = new Date()) {
  return Boolean(link.expiresAt) && new Date(link.expiresAt).getTime() <= now.getTime();
}

export function hashIp(ip, salt = 'linkforge') {
  return createHash('sha256').update(`${salt}:${ip}`).digest('hex').slice(0, 16);
}

export function summarizeUserAgent(ua = '') {
  const value = String(ua);
  const bot = /bot|crawler|spider|slurp|facebookexternalhit/i.test(value);
  const browser = /Edg\//.test(value) ? 'Edge'
    : /Chrome\//.test(value) ? 'Chrome'
      : /Firefox\//.test(value) ? 'Firefox'
        : /Safari\//.test(value) ? 'Safari' : 'Other';
  const os = /Android/i.test(value) ? 'Android'
    : /iPhone|iPad|iOS/i.test(value) ? 'iOS'
      : /Windows/i.test(value) ? 'Windows'
        : /Mac OS X/i.test(value) ? 'macOS'
          : /Linux/i.test(value) ? 'Linux' : 'Other';
  const device = bot ? 'bot' : /iPad|Tablet/i.test(value) ? 'tablet'
    : /Mobile|iPhone|Android/i.test(value) ? 'mobile' : 'desktop';
  return { browser, os, device, bot };
}

/** Sliding-window, per-key rate limiter. Time is injectable for unit tests. */
export function createRateLimiter({ windowMs = 60000, max = 60, now = () => Date.now() } = {}) {
  if (!Number.isInteger(windowMs) || windowMs <= 0) throw new RangeError('windowMs must be positive.');
  if (!Number.isInteger(max) || max < 1) throw new RangeError('max must be positive.');
  const hits = new Map();

  function prune(key, current) {
    const list = hits.get(key) || [];
    const cutoff = current - windowMs;
    const fresh = list.filter((time) => time > cutoff);
    if (fresh.length) hits.set(key, fresh);
    else hits.delete(key);
    return fresh;
  }

  return {
    check(key) {
      const current = now();
      const list = prune(key, current);
      const allowed = list.length < max;
      if (allowed) {
        list.push(current);
        hits.set(key, list);
      }
      return {
        allowed,
        limit: max,
        remaining: Math.max(0, max - list.length),
        resetAt: list.length ? list[0] + windowMs : current + windowMs,
      };
    },
    reset(key) { hits.delete(key); },
    get size() { return hits.size; },
  };
}

export function clientIp(req, trustProxy = false) {
  const socket = req.socket?.remoteAddress || 'unknown';
  if (trustProxy) {
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0 && forwarded.length < 256) {
      return forwarded.split(',')[0].trim() || socket;
    }
  }
  return socket.replace(/^::ffff:/, '');
}
