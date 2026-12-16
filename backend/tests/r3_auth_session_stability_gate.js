'use strict';
// =============================================================================
// tests/r3_auth_session_stability_gate.js
// MilJor Phase R3: Authentication & Session Stability Regression Gate
// Strictly targets miljor_test_db. Never mutates miljor_db or supplier_id=50.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
process.env.ENFORCE_STRICT_SESSION_SID = 'true';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../src/config/db');
const app = require('../server');
const authController = require('../src/controllers/authController');
const sessionService = require('../src/services/sessionService');

let passed = 0;
let failed = 0;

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

(async () => {
  let server = null;
  let testUserId = null;
  try {
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R3 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    // Create isolated verified supplier fixture (never supplier_id=50)
    const uniq = Date.now();
    const email = `r3_auth_${uniq}@miljor.test`;
    const password = 'R3Password123!';
    const passwordHash = await bcrypt.hash(password, 10);
    const [uRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
      [`R3 Auth Supplier ${uniq}`, `R3 Mill ${uniq}`, email, `+92311${String(uniq).slice(-7)}`, passwordHash]
    );
    testUserId = uRes.insertId;
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 25)`,
      [testUserId]
    );

    let nonPersistCookie = null;
    let nonPersistToken = null;
    let nonPersistSid = null;

    await test('R3-01: Remember Me unchecked issues 15m JWT + non-persistent session cookie (no Max-Age)', async () => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, rememberMe: false })
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      nonPersistToken = body.data.token;
      const decoded = jwt.decode(nonPersistToken);
      assert.equal(decoded.exp - decoded.iat, 900);
      nonPersistSid = decoded.sid;
      const setCookie = res.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('miljor_refresh='));
      assert.ok(setCookie.includes('HttpOnly'));
      assert.ok(!setCookie.includes('Max-Age='));
      nonPersistCookie = setCookie.split(';')[0];

      const [[sess]] = await db.query('SELECT is_persistent, revoked_at FROM user_sessions WHERE session_id = ?', [nonPersistSid]);
      assert.equal(Number(sess.is_persistent), 0);
      assert.equal(sess.revoked_at, null);
    });

    await test('R3-02: Remember Me checked issues persistent cookie (with Max-Age) and is_persistent=1', async () => {
      const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, rememberMe: true })
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      const decoded = jwt.decode(body.data.token);
      const setCookie = res.headers.get('set-cookie') || '';
      assert.ok(setCookie.includes('Max-Age='));
      const [[sess]] = await db.query('SELECT is_persistent FROM user_sessions WHERE session_id = ?', [decoded.sid]);
      assert.equal(Number(sess.is_persistent), 1);
    });

    await test('R3-03: Expired access token rejected (401); valid refresh cookie rotates token & restores access', async () => {
      const expiredJwt = jwt.sign(
        { id: testUserId, email, role: 'SUPPLIER', sid: nonPersistSid },
        process.env.JWT_SECRET,
        { expiresIn: -10, issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256' }
      );
      const res401 = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${expiredJwt}` }
      });
      assert.equal(res401.status, 401);

      const refRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { Cookie: nonPersistCookie }
      });
      assert.equal(refRes.status, 200);
      const refBody = await refRes.json();
      assert.equal(refBody.success, true);
      assert.ok(refBody.data.token);
      const newSetCookie = refRes.headers.get('set-cookie') || '';
      assert.ok(newSetCookie.includes('miljor_refresh='));
      nonPersistCookie = newSetCookie.split(';')[0];
      nonPersistToken = refBody.data.token;

      const resOk = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${nonPersistToken}` }
      });
      assert.equal(resOk.status, 200);
    });

    await test('R3-04: Atomic concurrent refresh race allows 1 rotation (200) and 1 grace conflict (409) without clearing cookie', async () => {
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: nonPersistCookie } }),
        fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: nonPersistCookie } })
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 409], `Expected [200, 409], got ${JSON.stringify(statuses)}`);
      const winner = r1.status === 200 ? r1 : r2;
      const loser = r1.status === 409 ? r1 : r2;
      const loserBody = await loser.json();
      assert.equal(loserBody.error.code, 'TOKEN_ALREADY_ROTATED');
      const loserSetCookie = loser.headers.get('set-cookie') || '';
      assert.ok(!loserSetCookie.includes('Expires=Thu, 01 Jan 1970'), '409 grace response must not clear refresh cookie');
      nonPersistCookie = (winner.headers.get('set-cookie') || '').split(';')[0];
      const winnerBody = await winner.json();
      nonPersistToken = winnerBody.data.token;
    });

    await test('R3-05: Missing refresh cookie returns 401 NO_REFRESH_TOKEN', async () => {
      const res = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST' });
      assert.equal(res.status, 401);
      const body = await res.json();
      assert.equal(body.error.code, 'NO_REFRESH_TOKEN');
    });

    await test('R3-06: Transient 500 error in authController.refresh does NOT clear miljor_refresh cookie', async () => {
      const origRotate = sessionService.rotateRefreshToken;
      const origClear = sessionService.clearRefreshCookie;
      const origErr = console.error;
      let cleared = false;
      console.error = () => {};
      sessionService.clearRefreshCookie = () => { cleared = true; };
      sessionService.rotateRefreshToken = async () => {
        const e = new Error('Simulated transient DB disconnect');
        e.code = 'PROTOCOL_CONNECTION_LOST';
        throw e;
      };
      try {
        let statusCode = 200;
        let payload = null;
        const res = {
          status(c) { statusCode = c; return this; },
          json(p) { payload = p; return this; }
        };
        await authController.refresh({ headers: { cookie: nonPersistCookie }, ip: '127.0.0.1' }, res);
        assert.equal(statusCode, 500);
        assert.equal(payload.error.code, 'SERVER_ERROR');
        assert.equal(cleared, false, 'Transient 500 must NOT wipe valid refresh cookie');
      } finally {
        sessionService.rotateRefreshToken = origRotate;
        sessionService.clearRefreshCookie = origClear;
        console.error = origErr;
      }
    });

    await test('R3-07: Logout revokes session & clears cookie; old access JWT immediately rejected (401)', async () => {
      const res = await fetch(`${baseUrl}/api/v1/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${nonPersistToken}`, Cookie: nonPersistCookie }
      });
      assert.equal(res.status, 200);
      const resAfter = await fetch(`${baseUrl}/api/v1/auth/me`, {
        headers: { Authorization: `Bearer ${nonPersistToken}` }
      });
      assert.equal(resAfter.status, 401);
    });

    await test('R3-08: Frontend client.js syncs token to AuthContext, handles 409 grace, and prevents retry loops', async () => {
      const clientSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'api', 'client.js'), 'utf8');
      assert.ok(clientSrc.includes("new CustomEvent('miljor:token-refreshed'"), 'Must emit miljor:token-refreshed');
      assert.ok(clientSrc.includes("TOKEN_ALREADY_ROTATED"), 'Must handle 409 TOKEN_ALREADY_ROTATED grace');
      assert.ok(clientSrc.includes('if (originalRequest._retry)'), 'Must guard against infinite retry loops');
    });

    await test('R3-09: Frontend AuthContext.jsx listens for miljor:token-refreshed and syncs BroadcastChannel tokens', async () => {
      const ctxSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'context', 'AuthContext.jsx'), 'utf8');
      assert.ok(ctxSrc.includes("addEventListener('miljor:token-refreshed'"), 'Must listen for miljor:token-refreshed');
      assert.ok(ctxSrc.includes("type: 'TOKEN_REFRESHED'"), 'Must broadcast refreshed token to peer tabs');
    });

    await test('R3-10: RfqPage.jsx contains zero raw fetch() calls sending Authorization: Bearer token', async () => {
      const rfqSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'RfqPage.jsx'), 'utf8');
      assert.ok(!/fetch\([^)]*Authorization:\s*`Bearer \$\{token\}`/s.test(rfqSrc), 'RfqPage must not send raw fetch with stale Authorization header');
      assert.ok(!/headers:\s*\{\s*Authorization:\s*`Bearer \$\{token\}`/.test(rfqSrc), 'All authenticated RfqPage calls must route through apiClient');
    });

    await test('R3-11: Idle expiry (2h/7d) is enforced on refresh and revokes session without revival', async () => {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, rememberMe: false })
      });
      assert.equal(loginRes.status, 200);
      const loginBody = await loginRes.json();
      const sid = jwt.decode(loginBody.data.token).sid;
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

      // Simulate session idle past 2h limit
      await db.query('UPDATE user_sessions SET idle_expires_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE session_id = ?', [sid]);

      const refRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });
      assert.equal(refRes.status, 401);
      const refBody = await refRes.json();
      assert.equal(refBody.error.code, 'SESSION_IDLE_EXPIRED');
      const [[sess]] = await db.query('SELECT revoked_at, revocation_reason FROM user_sessions WHERE session_id = ?', [sid]);
      assert.ok(sess.revoked_at !== null);
      assert.equal(sess.revocation_reason, 'IDLE_TIMEOUT_EXPIRED');

      // Cannot revive after revocation
      const reviveRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });
      assert.equal(reviveRes.status, 401);
    });

    await test('R3-12: Absolute expiry (8h/30d) is enforced on refresh and revokes session', async () => {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, rememberMe: true })
      });
      assert.equal(loginRes.status, 200);
      const loginBody = await loginRes.json();
      const sid = jwt.decode(loginBody.data.token).sid;
      const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

      await db.query('UPDATE user_sessions SET absolute_expires_at = DATE_SUB(NOW(), INTERVAL 5 MINUTE) WHERE session_id = ?', [sid]);
      const refRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: cookie } });
      assert.equal(refRes.status, 401);
      const refBody = await refRes.json();
      assert.equal(refBody.error.code, 'SESSION_EXPIRED');
    });

    await test('R3-13: Consumed token replay outside 15s grace window revokes entire session family (TOKEN_REUSE_DETECTED)', async () => {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password, rememberMe: false })
      });
      assert.equal(loginRes.status, 200);
      const loginBody = await loginRes.json();
      const sid = jwt.decode(loginBody.data.token).sid;
      const oldCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

      // Rotate once legitimately
      const rotRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: oldCookie } });
      assert.equal(rotRes.status, 200);
      const newCookie = (rotRes.headers.get('set-cookie') || '').split(';')[0];

      // Age consumed_at past 15s grace window and replay old token
      await db.query('UPDATE user_refresh_tokens SET consumed_at = DATE_SUB(NOW(), INTERVAL 60 SECOND) WHERE session_id = ? AND consumed_at IS NOT NULL', [sid]);
      const replayRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: oldCookie } });
      assert.equal(replayRes.status, 401);
      const replayBody = await replayRes.json();
      assert.equal(replayBody.error.code, 'TOKEN_REUSE_DETECTED');

      // Winner's replacement token is also revoked as part of family compromise response
      const afterCompromise = await fetch(`${baseUrl}/api/v1/auth/refresh`, { method: 'POST', headers: { Cookie: newCookie } });
      assert.equal(afterCompromise.status, 401);
    });

    await test('R3-14: Expired JWT on POST /api/v1/flash-pools fails at authGuard (401) before route execution with zero DB rows created', async () => {
      const [[beforeCnt]] = await db.query('SELECT COUNT(*) AS cnt FROM flash_pools WHERE supplier_id = ?', [testUserId]);
      const expiredJwt = jwt.sign(
        { id: testUserId, email, role: 'SUPPLIER', sid: 'expired-sid-check' },
        process.env.JWT_SECRET,
        { expiresIn: -10, issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256' }
      );
      const fpRes = await fetch(`${baseUrl}/api/v1/flash-pools`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${expiredJwt}` },
        body: JSON.stringify({ total_stock: 10, discounted_unit_price: 100 })
      });
      assert.equal(fpRes.status, 401);
      const [[afterCnt]] = await db.query('SELECT COUNT(*) AS cnt FROM flash_pools WHERE supplier_id = ?', [testUserId]);
      assert.equal(afterCnt.cnt, beforeCnt.cnt);
    });

    await test('R3-15: AuthContext.jsx enforces deterministic (jwtIat, issuedAt, seq) ordering so stale/equal-timestamp cross-tab messages never overwrite newer tokens', async () => {
      const ctxSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'context', 'AuthContext.jsx'), 'utf8');
      assert.ok(ctxSrc.includes('shouldAcceptTokenUpdate'), 'Must use deterministic shouldAcceptTokenUpdate comparator');
      assert.ok(ctxSrc.includes('nextTokenOrderMeta'), 'Must generate monotonic (issuedAt, seq) metadata');
    });

    console.log(`\n[R3 GATE SUMMARY] PASSED=${passed} FAILED=${failed}\n`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('[R3 GATE FATAL]', err);
    process.exitCode = 1;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (testUserId) {
      try {
        await db.query('DELETE rt FROM user_refresh_tokens rt JOIN user_sessions s ON rt.session_id = s.session_id WHERE s.user_id = ?', [testUserId]);
        await db.query('DELETE FROM user_sessions WHERE user_id = ?', [testUserId]);
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id = ?', [testUserId]);
        await db.query('DELETE FROM users WHERE id = ?', [testUserId]);
      } catch (e) {
        console.error('[R3 CLEANUP WARN]', e.message);
      }
    }
    await db.end();
  }
})();
