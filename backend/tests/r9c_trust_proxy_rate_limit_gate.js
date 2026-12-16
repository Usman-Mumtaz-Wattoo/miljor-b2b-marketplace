'use strict';
// =============================================================================
// tests/r9c_trust_proxy_rate_limit_gate.js
// MilJor R9-C Trust Proxy & express-rate-limit Security Verification Gate
// Zero database writes — tests config parser, Express 5 + express-rate-limit v8
// proxy resolution, spoof resistance, rate limiting, and server.js wiring.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
delete process.env.TRUST_PROXY;
delete process.env.TRUSTED_PROXY;
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
delete process.env.TRUST_PROXY;
delete process.env.TRUSTED_PROXY;

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const { resolveTrustProxyConfig } = require('../src/config/trustProxyConfig');
const db = require('../src/config/db');
const app = require('../server');

let passed = 0;
let failed = 0;
let skipped = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err.message}`);
  }
}

function httpReq(port, method, reqPath, headers = {}, hostname = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname, port, method, path: reqPath, headers },
      (res) => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(body); } catch (_) {}
          resolve({ statusCode: res.statusCode, headers: res.headers, body, json });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

(async () => {
  const servers = [];
  try {
    console.log('\n--- R9-C.1: Trust Proxy Configuration Parser & Validation ---');

    await test('Non-production default resolves to loopback without warning', async () => {
      const warnings = [];
      const devRes = resolveTrustProxyConfig({ NODE_ENV: 'development' }, { warn: m => warnings.push(m) });
      const testRes = resolveTrustProxyConfig({ NODE_ENV: 'test' }, { warn: m => warnings.push(m) });
      assert.equal(devRes.value, 'loopback');
      assert.equal(testRes.value, 'loopback');
      assert.equal(warnings.length, 0);
    });

    await test('Production default fails closed to false without warning', async () => {
      const warnings = [];
      const res = resolveTrustProxyConfig({ NODE_ENV: 'production' }, { warn: m => warnings.push(m) });
      assert.equal(res.value, false);
      assert.equal(warnings.length, 0);
    });

    await test('Unrestricted TRUST_PROXY=true and TRUSTED_PROXY=true are rejected safely', async () => {
      const w1 = [];
      const r1 = resolveTrustProxyConfig({ NODE_ENV: 'production', TRUST_PROXY: 'true' }, { warn: m => w1.push(m) });
      assert.equal(r1.value, false);
      assert.ok(w1.some(m => m.includes('ERR_ERL_PERMISSIVE_TRUST_PROXY')));

      const w2 = [];
      const r2 = resolveTrustProxyConfig({ NODE_ENV: 'development', TRUSTED_PROXY: 'true' }, { warn: m => w2.push(m) });
      assert.equal(r2.value, 'loopback');
      assert.notEqual(r2.value, true);
      assert.equal(w2.length, 1);
    });

    await test('Valid numeric hop counts, presets, IPs, and CIDRs are parsed strictly', async () => {
      const w = [];
      const opts = { warn: m => w.push(m) };
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '1' }, opts).value, 1);
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '2' }, opts).value, 2);
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: 'false' }, opts).value, false);
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '0' }, opts).value, false);
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: 'loopback' }, opts).value, 'loopback');
      assert.equal(resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '10.0.0.0/8' }, opts).value, '10.0.0.0/8');
      assert.deepEqual(
        resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: 'loopback, 10.0.0.0/8' }, opts).value,
        ['loopback', '10.0.0.0/8']
      );
      assert.equal(w.length, 0);
    });

    await test('Malformed or unsafe proxy values fall back safely with warning', async () => {
      for (const bad of ['*', 'all', '-1', '99', '1.5', '999.999.999.999', '10.0.0.0/99', 'invalid-subnet']) {
        const w = [];
        const res = resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: bad }, { warn: m => w.push(m) });
        assert.equal(res.value, false, `Expected false fallback for '${bad}', got ${res.value}`);
        assert.equal(w.length, 1, `Expected warning for '${bad}'`);
      }
    });

    console.log('\n--- R9-C.2: Express 5 + express-rate-limit v8 Proxy & Spoof Resistance ---');

    // Ephemeral Express app with 'loopback' trust proxy and strict rateLimit (max: 2)
    const testApp = express();
    testApp.set('trust proxy', resolveTrustProxyConfig({ NODE_ENV: 'development' }).value);
    const erlErrors = [];
    const origError = console.error;
    const limiter = rateLimit({
      windowMs: 60 * 1000,
      max: 2,
      standardHeaders: true,
      legacyHeaders: false,
      message: { success: false, error: { code: 'RATE_LIMITED' } }
    });
    testApp.use('/api', limiter);
    testApp.get('/api/ping', (req, res) => {
      res.status(200).json({ ip: req.ip, ips: req.ips });
    });

    const testServer = await new Promise((resolve) => {
      const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(testServer);
    const testPort = testServer.address().port;

    await test('Direct local request without X-Forwarded-For resolves to 127.0.0.1 with no ERL error', async () => {
      console.error = (...args) => erlErrors.push(args.join(' '));
      let res;
      try {
        res = await httpReq(testPort, 'GET', '/api/ping');
      } finally {
        console.error = origError;
      }
      assert.equal(res.statusCode, 200);
      assert.equal(res.json.ip, '127.0.0.1');
      assert.equal(erlErrors.filter(e => e.includes('ERR_ERL_')).length, 0);
    });

    await test('Trusted loopback proxy extracts client IP and ignores spoofed leftmost X-Forwarded-For', async () => {
      // Single-hop cloudflared -> Express
      const r1 = await httpReq(testPort, 'GET', '/api/ping', { 'X-Forwarded-For': '198.51.100.10' });
      assert.equal(r1.statusCode, 200);
      assert.equal(r1.json.ip, '198.51.100.10');

      // Attacker spoofs leftmost IP; Cloudflare appends real client IP; Vite appends 127.0.0.1
      const r2 = await httpReq(testPort, 'GET', '/api/ping', {
        'X-Forwarded-For': '203.0.113.99, 198.51.100.10, 127.0.0.1'
      });
      assert.equal(r2.statusCode, 200);
      assert.equal(r2.json.ip, '198.51.100.10', 'Must resolve rightmost non-loopback IP and ignore spoofed leftmost IP');
    });

    await test('Rate limiter enforces limit per real client IP even when spoofed leftmost IP changes', async () => {
      // Client 198.51.100.10 already made 2 requests above; 3rd with different spoofed leftmost IP must be 429!
      const rBlocked = await httpReq(testPort, 'GET', '/api/ping', {
        'X-Forwarded-For': '192.0.2.77, 198.51.100.10'
      });
      assert.equal(rBlocked.statusCode, 429, `Expected 429 RATE_LIMITED, got ${rBlocked.statusCode}`);
      assert.equal(rBlocked.json.error.code, 'RATE_LIMITED');

      // Distinct client 198.51.100.20 is unaffected and gets 200
      const rOther = await httpReq(testPort, 'GET', '/api/ping', {
        'X-Forwarded-For': '198.51.100.20'
      });
      assert.equal(rOther.statusCode, 200);
      assert.equal(rOther.json.ip, '198.51.100.20');
    });

    await test('Untrusted proxy peer cannot spoof X-Forwarded-For', async () => {
      const restrictedApp = express();
      // Only trust 10.0.0.0/8, NOT 127.0.0.1
      restrictedApp.set('trust proxy', resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '10.0.0.0/8' }).value);
      restrictedApp.get('/ip', (req, res) => res.json({ ip: req.ip }));

      const rServer = await new Promise((resolve) => {
        const s = restrictedApp.listen(0, '127.0.0.1', () => resolve(s));
      });
      servers.push(rServer);

      const res = await httpReq(rServer.address().port, 'GET', '/ip', {
        'X-Forwarded-For': '198.51.100.55'
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.json.ip, '127.0.0.1', 'Untrusted peer X-Forwarded-For must be ignored');
    });

    console.log('\n--- R9-C.3: Live backend/server.js Integration Check (Zero DB Writes) ---');

    await test('backend/server.js sets trust proxy to loopback in test/dev and handles proxied /api requests cleanly', async () => {
      assert.equal(app.get('trust proxy'), 'loopback');

      const appServer = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      servers.push(appServer);
      const appPort = appServer.address().port;

      const capturedErrors = [];
      const savedErr = console.error;
      const savedWarn = console.warn;
      console.error = (...args) => capturedErrors.push(args.join(' '));
      console.warn = (...args) => capturedErrors.push(args.join(' '));

      let liveRes;
      let refreshRes;
      try {
        liveRes = await httpReq(appPort, 'GET', '/health/live', {
          'X-Forwarded-For': '198.51.100.42'
        });
        refreshRes = await httpReq(appPort, 'POST', '/api/v1/auth/refresh', {
          'X-Forwarded-For': '198.51.100.42'
        });
      } finally {
        console.error = savedErr;
        console.warn = savedWarn;
      }

      assert.equal(liveRes.statusCode, 200);
      assert.equal(refreshRes.statusCode, 401);
      assert.equal(refreshRes.json?.error?.code, 'NO_REFRESH_TOKEN');
      const erlHits = capturedErrors.filter(e =>
        e.includes('ERR_ERL_UNEXPECTED_X_FORWARDED_FOR') || e.includes('ERR_ERL_PERMISSIVE_TRUST_PROXY')
      );
      assert.equal(erlHits.length, 0, `Unexpected ERL errors: ${erlHits.join(' | ')}`);
    });

    await test('authLimiter query-string exemptions work for /auth/me and /auth/refresh while limiting unrelated auth routes', async () => {
      const appServer = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });
      servers.push(appServer);
      const appPort = appServer.address().port;

      // /auth/refresh?ts=1 and /auth/me?ts=1 must be skipped by authLimiter (max 500)
      // and therefore carry generalLimiter's limit (5000 in non-production)
      const refreshQs = await httpReq(appPort, 'POST', '/api/v1/auth/refresh?ts=1', {
        'X-Forwarded-For': '198.51.100.61'
      });
      assert.equal(refreshQs.statusCode, 401);
      assert.equal(String(refreshQs.headers['ratelimit-limit']), '5000', 'Expected /auth/refresh?ts=1 to bypass authLimiter');

      const meQs = await httpReq(appPort, 'GET', '/api/v1/auth/me?ts=1', {
        'X-Forwarded-For': '198.51.100.61'
      });
      assert.equal(meQs.statusCode, 401);
      assert.equal(String(meQs.headers['ratelimit-limit']), '5000', 'Expected /auth/me?ts=1 to bypass authLimiter');

      // Unrelated auth endpoint (/auth/register with empty body -> fails validation before any DB access)
      // must NOT be skipped by authLimiter (limit 500 overrides generalLimiter's 5000)
      const regRes = await httpReq(appPort, 'POST', '/api/v1/auth/register', {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.62'
      });
      assert.equal(regRes.statusCode, 400);
      assert.equal(String(regRes.headers['ratelimit-limit']), '500', 'Expected /auth/register to be enforced by authLimiter');
    });

    console.log('\n--- R9-C.4: IPv6 Loopback (::1) Socket & .env.example Consistency ---');

    await (async () => {
      const testName = 'IPv6 loopback (::1) trusts X-Forwarded-For, resists spoofing, and rejects untrusted peer';
      let v6Server = null;
      let v6UntrustedServer = null;
      try {
        const v6App = express();
        v6App.set('trust proxy', resolveTrustProxyConfig({ NODE_ENV: 'development' }).value);
        v6App.use('/api', rateLimit({ windowMs: 60 * 1000, max: 5, standardHeaders: true, legacyHeaders: false }));
        v6App.get('/api/ping', (req, res) => res.status(200).json({ ip: req.ip }));

        v6Server = await new Promise((resolve, reject) => {
          const s = v6App.listen(0, '::1', () => resolve(s));
          s.on('error', reject);
        });
        servers.push(v6Server);

        const v6Untrusted = express();
        v6Untrusted.set('trust proxy', resolveTrustProxyConfig({ NODE_ENV: 'production', TRUSTED_PROXY: '10.0.0.0/8' }).value);
        v6Untrusted.get('/ip', (req, res) => res.status(200).json({ ip: req.ip }));
        v6UntrustedServer = await new Promise((resolve, reject) => {
          const s = v6Untrusted.listen(0, '::1', () => resolve(s));
          s.on('error', reject);
        });
        servers.push(v6UntrustedServer);
      } catch (bindErr) {
        if (['EADDRNOTAVAIL', 'EAFNOSUPPORT', 'EACCES', 'EINVAL'].includes(bindErr.code)) {
          skipped++;
          console.log(`  SKIP  ${testName} (IPv6 ::1 unavailable: ${bindErr.code})`);
          return;
        }
        failed++;
        console.error(`  FAIL  ${testName}: ${bindErr.message}`);
        return;
      }

      await test(testName, async () => {
        const v6Errs = [];
        const savedE = console.error;
        console.error = (...args) => v6Errs.push(args.join(' '));
        let rValid;
        let rSpoof;
        let rUntrusted;
        try {
          rValid = await httpReq(v6Server.address().port, 'GET', '/api/ping', {
            'X-Forwarded-For': '198.51.100.88'
          }, '::1');
          rSpoof = await httpReq(v6Server.address().port, 'GET', '/api/ping', {
            'X-Forwarded-For': '203.0.113.77, 198.51.100.88'
          }, '::1');
          rUntrusted = await httpReq(v6UntrustedServer.address().port, 'GET', '/ip', {
            'X-Forwarded-For': '198.51.100.88'
          }, '::1');
        } finally {
          console.error = savedE;
        }
        assert.equal(rValid.statusCode, 200);
        assert.equal(rValid.json.ip, '198.51.100.88');
        assert.equal(rSpoof.statusCode, 200);
        assert.equal(rSpoof.json.ip, '198.51.100.88');
        assert.equal(rUntrusted.statusCode, 200);
        assert.equal(rUntrusted.json.ip, '::1', 'Untrusted IPv6 peer must not be able to spoof X-Forwarded-For');
        assert.equal(v6Errs.filter(e => e.includes('ERR_ERL_')).length, 0);
      });
    })();

    await test('.env.example documents TRUSTED_PROXY accurately and does not recommend TRUST_PROXY=true', async () => {
      const envEx = fs.readFileSync(path.join(__dirname, '..', '.env.example'), 'utf8');
      assert.equal(/Set to true/i.test(envEx), false, '.env.example must not recommend setting TRUST_PROXY=true');
      assert.ok(envEx.includes('TRUSTED_PROXY='), '.env.example should document TRUSTED_PROXY');
      assert.ok(envEx.includes('loopback'), '.env.example should document loopback default');
      assert.ok(envEx.includes('ERR_ERL_PERMISSIVE_TRUST_PROXY'), '.env.example should warn that TRUST_PROXY=true is rejected');
    });
  } catch (fatalErr) {
    failed++;
    console.error('  FATAL ERROR:', fatalErr.message);
  } finally {
    for (const s of servers) {
      await new Promise((resolve) => s.close(() => resolve()));
    }
    await db.end().catch(() => {});
    console.log(`\n[R9-C GATE] Summary: ${passed} passed, ${failed} failed, ${skipped} skipped\n`);
    process.exit(failed > 0 ? 1 : 0);
  }
})();
