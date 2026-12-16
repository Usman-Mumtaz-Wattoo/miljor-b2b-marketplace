'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Provide synthetic test keys in-memory BEFORE requiring safepayAdapter (zero .env changes, zero network calls)
process.env.SAFEPAY_PUBLIC_KEY = process.env.SAFEPAY_PUBLIC_KEY || 'sp_pub_offline_unit_test_key';
process.env.SAFEPAY_SECRET_KEY = process.env.SAFEPAY_SECRET_KEY || 'sp_sec_offline_unit_test_key';
process.env.SAFEPAY_ENV = 'sandbox';

const safepayAdapter = require('../src/services/safepayAdapter');
const { validateEnvironment } = require('../src/config/envValidator');

function hasDoubleSlashInPath(urlStr) {
  return String(urlStr).replace(/^https?:\/\//i, '').includes('//');
}

test('Production URL without trailing slash is preserved cleanly', () => {
  const base = safepayAdapter.normalizeFrontendBaseUrl('https://app.miljor.pk');
  assert.equal(base, 'https://app.miljor.pk');
  const ret = `${base}/payment/return?order_id=42&beacon=track_abc`;
  assert.equal(ret, 'https://app.miljor.pk/payment/return?order_id=42&beacon=track_abc');
  assert.equal(hasDoubleSlashInPath(ret), false);
});

test('Production URL with one trailing slash is normalized without double slashes', () => {
  const base = safepayAdapter.normalizeFrontendBaseUrl('https://app.miljor.pk/');
  assert.equal(base, 'https://app.miljor.pk');
  const orderRet = `${base}/payment/return?order_id=42&beacon=track_abc`;
  const depositRet = `${base}/pools?deposit_reservation_id=7&beacon=track_dep`;
  const subRet = `${base}/supplier/subscription?payment_status=verify&tracker=${encodeURIComponent('track_sub+1')}`;
  assert.equal(orderRet, 'https://app.miljor.pk/payment/return?order_id=42&beacon=track_abc');
  assert.equal(depositRet, 'https://app.miljor.pk/pools?deposit_reservation_id=7&beacon=track_dep');
  assert.equal(subRet, 'https://app.miljor.pk/supplier/subscription?payment_status=verify&tracker=track_sub%2B1');
  assert.equal(hasDoubleSlashInPath(orderRet), false);
  assert.equal(hasDoubleSlashInPath(depositRet), false);
  assert.equal(hasDoubleSlashInPath(subRet), false);
});

test('Production URL with multiple trailing slashes and whitespace is normalized cleanly', () => {
  const base = safepayAdapter.normalizeFrontendBaseUrl('  https://app.miljor.pk///  ');
  assert.equal(base, 'https://app.miljor.pk');
  const cancelUrl = `${base}/payment/cancelled?order_id=42`;
  assert.equal(cancelUrl, 'https://app.miljor.pk/payment/cancelled?order_id=42');
  assert.equal(hasDoubleSlashInPath(cancelUrl), false);
});

test('Legitimate subpath with trailing slash preserves subpath and avoids double slash', () => {
  const base = safepayAdapter.normalizeFrontendBaseUrl('https://app.miljor.pk/b2b///');
  assert.equal(base, 'https://app.miljor.pk/b2b');
  const ret = `${base}/payment/return?order_id=9`;
  assert.equal(ret, 'https://app.miljor.pk/b2b/payment/return?order_id=9');
  assert.equal(hasDoubleSlashInPath(ret), false);
});

test('Localhost development fallback is preserved when FRONTEND_URL is unset or empty', () => {
  const saved = process.env.FRONTEND_URL;
  try {
    delete process.env.FRONTEND_URL;
    assert.equal(safepayAdapter.normalizeFrontendBaseUrl(), 'http://localhost:3000');
    assert.equal(safepayAdapter.normalizeFrontendBaseUrl(''), 'http://localhost:3000');
    assert.equal(safepayAdapter.normalizeFrontendBaseUrl('   '), 'http://localhost:3000');
  } finally {
    if (saved === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = saved;
  }
});

test('Safepay V3 checkout URL construction embeds normalized redirect_url and cancel_url', () => {
  const base = safepayAdapter.normalizeFrontendBaseUrl('https://app.miljor.pk/');
  const redirectUrl = `${base}/payment/return?order_id=101&beacon=track_xyz`;
  const cancelUrl = `${base}/payment/cancelled?order_id=101`;
  const v3Url = safepayAdapter.constructV3CheckoutUrl({
    trackerToken: 'track_xyz',
    orderCode: 'ORD-101',
    tbtToken: 'tbt_offline_123',
    redirectUrl,
    cancelUrl,
    webhooks: true,
  });
  const parsed = new URL(v3Url);
  assert.equal(parsed.origin, 'https://sandbox.api.getsafepay.com');
  assert.equal(parsed.searchParams.get('tracker'), 'track_xyz');
  assert.equal(parsed.searchParams.get('source'), 'hosted');
  assert.equal(parsed.searchParams.get('redirect_url'), 'https://app.miljor.pk/payment/return?order_id=101&beacon=track_xyz');
  assert.equal(parsed.searchParams.get('cancel_url'), 'https://app.miljor.pk/payment/cancelled?order_id=101');
  assert.equal(hasDoubleSlashInPath(parsed.searchParams.get('redirect_url')), false);
  assert.equal(hasDoubleSlashInPath(parsed.searchParams.get('cancel_url')), false);
});

test('Safepay V1 checkout remains hard-disabled with V1_CHECKOUT_DISABLED (503)', async () => {
  await assert.rejects(
    () => safepayAdapter.createTracker({ amount: 1000, currency: 'PKR', orderCode: 'ORD-V1-TEST' }),
    (err) => err && err.code === 'V1_CHECKOUT_DISABLED' && err.statusCode === 503
  );
});

test('Production envValidator still enforces HTTPS and rejects localhost FRONTEND_URL', () => {
  const baseProdEnv = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a'.repeat(40),
    DB_HOST: '10.0.0.5',
    DB_USER: 'miljor_prod',
    DB_PASSWORD: 'StrongProdPassword!123',
    DB_NAME: 'miljor_db',
    SAFEPAY_SECRET_KEY: 'sp_sec_test_1234567890abcdef',
    SAFEPAY_WEBHOOK_SECRET: 'sp_wh_test_1234567890abcdef',
    SAFEPAY_PUBLIC_KEY: 'sp_pub_test_1234567890abcdef',
    SAFEPAY_ENV: 'sandbox',
    ALLOWED_ORIGINS: 'https://app.miljor.pk',
    OTP_HMAC_SECRET: 'b'.repeat(64),
    BANK_ENCRYPTION_KEY: 'c'.repeat(64),
  };

  const missing = validateEnvironment({ ...baseProdEnv });
  assert.ok(missing.errors.some((e) => e.includes('FRONTEND_URL is required')));

  const localhostHttps = validateEnvironment({ ...baseProdEnv, FRONTEND_URL: 'https://localhost:3000' });
  assert.ok(localhostHttps.errors.some((e) => e.includes('cannot point to localhost')));

  const loopbackV4 = validateEnvironment({ ...baseProdEnv, FRONTEND_URL: 'https://127.0.0.1:3000' });
  assert.ok(loopbackV4.errors.some((e) => e.includes('cannot point to localhost')));

  const loopbackV6 = validateEnvironment({ ...baseProdEnv, FRONTEND_URL: 'https://[::1]:3000' });
  assert.ok(loopbackV6.errors.some((e) => e.includes('cannot point to localhost')));

  const nonHttps = validateEnvironment({ ...baseProdEnv, FRONTEND_URL: 'http://app.miljor.pk' });
  assert.ok(nonHttps.errors.some((e) => e.includes('must be a valid https:// URL')));

  const valid = validateEnvironment({ ...baseProdEnv, FRONTEND_URL: 'https://app.miljor.pk' });
  assert.equal(valid.errors.filter((e) => e.includes('FRONTEND_URL')).length, 0);
});

test('Production normalizeFrontendBaseUrl enforces explicit HTTPS canonical origin and rejects localhost/loopback', () => {
  const savedNodeEnv = process.env.NODE_ENV;
  const savedFrontendUrl = process.env.FRONTEND_URL;
  try {
    process.env.NODE_ENV = 'production';
    for (const bad of ['', 'http://app.miljor.pk', 'https://localhost:3000', 'https://127.0.0.1:3000', 'https://[::1]:3000', 'not-a-url']) {
      process.env.FRONTEND_URL = bad;
      assert.throws(
        () => safepayAdapter.normalizeFrontendBaseUrl(),
        (err) => err && err.code === 'INVALID_FRONTEND_URL' && err.statusCode === 500
      );
    }
    process.env.FRONTEND_URL = 'https://app.miljor.pk///';
    assert.equal(safepayAdapter.normalizeFrontendBaseUrl(), 'https://app.miljor.pk');
  } finally {
    if (savedNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = savedNodeEnv;
    if (savedFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = savedFrontendUrl;
  }
});

test('resolveSafeFrontendReturnUrl ignores malicious external/non-canonical return URL overrides', () => {
  const canonical = 'https://app.miljor.pk';
  const defaultRet = `${canonical}/payment/return?order_id=42&beacon=track_abc`;
  for (const evil of [
    'https://evil.example/phish',
    'http://app.miljor.pk/payment/return?order_id=42',
    'https://app.miljor.pk.evil.example/payment/return',
    '//evil.example/steal',
    'javascript:alert(1)',
    '   ',
  ]) {
    assert.equal(safepayAdapter.resolveSafeFrontendReturnUrl(evil, defaultRet, canonical), defaultRet);
  }
  const validSameOrigin = 'https://app.miljor.pk/payment/return?order_id=42&beacon=track_abc';
  assert.equal(safepayAdapter.resolveSafeFrontendReturnUrl(validSameOrigin, defaultRet, canonical), validSameOrigin);
});

test('All three Safepay URL builders delegate FRONTEND_URL normalization and canonical return URL resolution', () => {
  const services = [
    '../src/services/safepayCheckoutService.js',
    '../src/services/reservationDepositService.js',
    '../src/services/subscriptionBillingService.js',
  ];
  for (const rel of services) {
    const src = fs.readFileSync(path.resolve(__dirname, rel), 'utf8');
    assert.ok(src.includes('safepayAdapter.normalizeFrontendBaseUrl('), `${rel} must call normalizeFrontendBaseUrl()`);
    assert.ok(src.includes('safepayAdapter.resolveSafeFrontendReturnUrl('), `${rel} must call resolveSafeFrontendReturnUrl()`);
    assert.equal(src.includes("process.env.FRONTEND_URL || 'http://localhost:3000'"), false, `${rel} must not use raw unnormalized FRONTEND_URL fallback`);
  }
});
