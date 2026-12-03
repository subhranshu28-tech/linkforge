import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALPHABET,
  ForgeError,
  clientIp,
  createRateLimiter,
  generateCode,
  generateUniqueCode,
  hashIp,
  isExpired,
  normalizeCode,
  normalizeLinkInput,
  summarizeUserAgent,
} from '../src/logic.js';

const NOW = new Date('2026-06-01T12:00:00.000Z');

test('short codes use a safe alphabet and valid length', () => {
  const code = generateCode(6, () => 0);
  assert.equal(code, '2'.repeat(6));
  assert.ok([...code].every((char) => ALPHABET.includes(char)));
  assert.equal(generateCode(8).length, 8);
  assert.throws(() => generateCode(3), RangeError);
  assert.throws(() => generateCode(17), RangeError);
});

test('unique code generation retries collisions and gives up eventually', () => {
  let calls = 0;
  let draw = 0;
  const code = generateUniqueCode((candidate) => {
    calls += 1;
    return candidate === '222222';
  }, { random: () => (draw++ < 6 ? 0 : 0.5), attempts: 3 });
  assert.equal(code, generateCode(6, () => 0.5));
  assert.equal(calls, 2);
  assert.throws(
    () => generateUniqueCode(() => true, { random: () => 0, attempts: 2 }),
    (error) => error instanceof ForgeError && error.code === 'CODE_COLLISION',
  );
});

test('custom aliases are validated and reserved names rejected', () => {
  assert.equal(normalizeCode('spring-launch'), 'spring-launch');
  assert.equal(normalizeCode('Ab_C12'), 'Ab_C12');
  for (const bad of ['ab', 'has space', 'x'.repeat(33), 'a/b', 'api', 'HEALTH']) {
    assert.throws(() => normalizeCode(bad), ForgeError, `should reject ${bad}`);
  }
});

test('link input validation normalises URLs and expiry', () => {
  const basic = normalizeLinkInput({ url: '  https://Example.com/path  ' }, NOW);
  assert.equal(basic.url, 'https://example.com/path');
  assert.equal(basic.alias, null);
  assert.equal(basic.expiresAt, null);
  const full = normalizeLinkInput({ url: 'https://example.com', alias: 'notes', expiresInDays: 7 }, NOW);
  assert.equal(full.alias, 'notes');
  assert.equal(full.expiresAt, new Date(NOW.getTime() + 7 * 86400000).toISOString());
  const iso = normalizeLinkInput({ url: 'https://example.com', expiresAt: '2026-07-01T00:00:00Z' }, NOW);
  assert.equal(iso.expiresAt, '2026-07-01T00:00:00.000Z');

  for (const url of ['not a url', 'javascript:alert(1)', 'ftp://example.com', 'https://u:p@example.com', 'x'.repeat(2100)]) {
    assert.throws(() => normalizeLinkInput({ url }, NOW), (error) => error.code === 'INVALID_URL', url);
  }
  assert.throws(() => normalizeLinkInput({ url: 'https://example.com', alias: 'bad alias' }, NOW), (e) => e.code === 'INVALID_CODE');
  assert.throws(() => normalizeLinkInput({ url: 'https://example.com', expiresInDays: 0 }, NOW), (e) => e.code === 'INVALID_EXPIRY');
  assert.throws(() => normalizeLinkInput({ url: 'https://example.com', expiresAt: '2020-01-01' }, NOW), (e) => e.code === 'INVALID_EXPIRY');
});

test('expiry check, IP hashing and user-agent summaries', () => {
  const link = { expiresAt: '2026-06-02T00:00:00.000Z' };
  assert.equal(isExpired(link, NOW), false);
  assert.equal(isExpired(link, new Date('2026-06-02T00:00:00.000Z')), true);
  assert.equal(isExpired({ expiresAt: null }, NOW), false);

  const hash = hashIp('192.0.2.44');
  assert.match(hash, /^[0-9a-f]{16}$/);
  assert.equal(hash, hashIp('192.0.2.44'));
  assert.notEqual(hash, hashIp('192.0.2.45'));
  assert.ok(!hash.includes('192'));

  assert.deepEqual(summarizeUserAgent('Mozilla/5.0 (Windows NT 10.0) Chrome/120.0'), {
    browser: 'Chrome', os: 'Windows', device: 'desktop', bot: false,
  });
  const mobile = summarizeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1');
  assert.equal(mobile.browser, 'Safari');
  assert.equal(mobile.os, 'iOS');
  assert.equal(mobile.device, 'mobile');
  assert.equal(summarizeUserAgent('Googlebot/2.1').bot, true);
});

test('rate limiter uses a sliding window and isolates keys', () => {
  let current = 1000;
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => current });
  assert.deepEqual(
    [limiter.check('a').allowed, limiter.check('a').allowed, limiter.check('a').allowed],
    [true, true, false],
  );
  assert.equal(limiter.check('a').remaining, 0);
  assert.equal(limiter.check('b').allowed, true);
  current = 2001;
  assert.equal(limiter.check('a').allowed, true);
  limiter.reset('a');
  assert.equal(limiter.check('a').remaining, 1);
  assert.throws(() => createRateLimiter({ max: 0 }), RangeError);
  assert.throws(() => createRateLimiter({ windowMs: 0 }), RangeError);
});

test('client IP extraction ignores forwarded headers unless trusted', () => {
  const req = {
    socket: { remoteAddress: '::ffff:203.0.113.7' },
    headers: { 'x-forwarded-for': '198.51.100.9, 10.0.0.1' },
  };
  assert.equal(clientIp(req), '203.0.113.7');
  assert.equal(clientIp(req, true), '198.51.100.9');
  assert.equal(clientIp({ socket: {}, headers: {} }), 'unknown');
});
