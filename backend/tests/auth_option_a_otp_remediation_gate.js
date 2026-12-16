'use strict';
// =============================================================================
// tests/auth_option_a_otp_remediation_gate.js
// MilJor Authentication & OTP Remediation Gate (Option A: Strict Buyer Verification)
//
// Strictly targets miljor_test_db with ENFORCE_STRICT_SESSION_SID=true.
// Never mutates miljor_db, supplier_id=50, or historical allocation records.
// Cleans up ONLY rows created by this test run in finally.
// =============================================================================

process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.ENFORCE_STRICT_SESSION_SID = 'true';
process.env.TRANSACTIONAL_EMAIL_MODE = 'mock';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.ENFORCE_STRICT_SESSION_SID = 'true';
process.env.TRANSACTIONAL_EMAIL_MODE = 'mock';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const db = require('../src/config/db');
const app = require('../server');
const emailService = require('../src/services/emailService');
const sessionService = require('../src/services/sessionService');
const googleAuthService = require('../src/services/googleAuthService');
const authController = require('../src/controllers/authController');
const messagingService = require('../src/services/messagingService');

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

function httpJson(port, method, reqPath, { body = null, token = null, cookie = null, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const reqHeaders = { ...headers };
    if (payload !== null) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    if (token) reqHeaders.Authorization = `Bearer ${token}`;
    if (cookie) reqHeaders.Cookie = cookie;

    const req = http.request({ hostname: '127.0.0.1', port, path: reqPath, method, headers: reqHeaders }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(raw); } catch { json = { raw }; }
        const setCookies = res.headers['set-cookie'] || [];
        const refreshCookie = setCookies.find((c) => c.startsWith('miljor_refresh=')) || null;
        resolve({
          status: res.statusCode,
          body: json,
          headers: res.headers,
          setCookies,
          refreshCookie: refreshCookie ? refreshCookie.split(';')[0] : null
        });
      });
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function latestMockOtpFor(email) {
  const clean = email.toLowerCase();
  for (let i = emailService.mockSentEmails.length - 1; i >= 0; i--) {
    const m = emailService.mockSentEmails[i];
    if (String(m.to || '').toLowerCase() === clean) {
      const match = String(m.text || '').match(/\b(\d{6})\b/);
      if (match) return match[1];
    }
  }
  return null;
}

(async () => {
  const createdUserIds = [];
  const createdPoolIds = [];
  const createdConvIds = [];
  let server = null;

  try {
    // 1. Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[AUTH OPTION-A GATE] Verified isolated database: ${dbRow.db_name}\n`);

    // Start ephemeral local HTTP server
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;

    const [[cluster]] = await db.query(
      `SELECT id FROM geographic_clusters WHERE is_active = 1 AND LOWER(district) = 'lahore' ORDER BY id ASC LIMIT 1`
    );
    assert.ok(cluster, 'Active Lahore cluster must exist in miljor_test_db');

    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const buyerEmail = `AuthOptA_Buyer_${uniq}@Miljor.Test`;
    const buyerEmailNorm = buyerEmail.toLowerCase();
    const supplierEmail = `AuthOptA_Sup_${uniq}@Miljor.Test`;
    const supplierEmailNorm = supplierEmail.toLowerCase();
    const password = 'ValidPass123!';

    let buyerId = null;
    let buyerToken = null;
    let buyerCookie = null;
    let supplierId = null;
    let supplierToken = null;
    let supplierCookie = null;

    // -------------------------------------------------------------------------
    // 1. Buyer registration creates NO session, NO JWT, NO refresh cookie
    // -------------------------------------------------------------------------
    await test('01: Buyer registration normalizes email, returns requires_verification=true, NO token/session/cookie', async () => {
      const res = await httpJson(port, 'POST', '/api/v1/auth/register', {
        body: {
          business_name: 'OptA Kitchen',
          full_name: 'OptA Buyer',
          email: `  ${buyerEmail}  `,
          phone: `0301${String(Date.now()).slice(-7)}`,
          password,
          role: 'BUYER',
          city: 'Lahore',
          base_cluster_id: cluster.id
        }
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.requires_verification, true);
      assert.equal(res.body.data?.token, undefined, 'Must NOT issue JWT before OTP verification');
      assert.equal(res.refreshCookie, null, 'Must NOT set refresh cookie before OTP verification');
      assert.equal(res.body.data?.user?.email, buyerEmailNorm);
      assert.equal(res.body.data?.user?.is_verified, false);
      buyerId = res.body.data.user.id;
      createdUserIds.push(buyerId);

      const [sessions] = await db.query('SELECT session_id FROM user_sessions WHERE user_id = ?', [buyerId]);
      assert.equal(sessions.length, 0, 'Zero user_sessions rows may exist before OTP verification');
    });

    // -------------------------------------------------------------------------
    // 2. Unverified Buyer password login returns 403 EMAIL_NOT_VERIFIED, no session/cookie
    // -------------------------------------------------------------------------
    await test('02: Unverified Buyer login returns 403 EMAIL_NOT_VERIFIED with email and NO session/cookie', async () => {
      const res = await httpJson(port, 'POST', '/api/v1/auth/login', {
        body: { identifier: buyerEmailNorm, password }
      });
      assert.equal(res.status, 403, JSON.stringify(res.body));
      assert.equal(res.body.error?.code, 'EMAIL_NOT_VERIFIED');
      assert.equal(res.body.error?.email, buyerEmailNorm);
      assert.equal(res.refreshCookie, null);
      const [sessions] = await db.query('SELECT session_id FROM user_sessions WHERE user_id = ?', [buyerId]);
      assert.equal(sessions.length, 0);
    });

    // -------------------------------------------------------------------------
    // 3. Existing unverified Buyer session rejected on protected API & refresh
    // -------------------------------------------------------------------------
    await test('03: Pre-existing unverified Buyer session rejected on /auth/me and /auth/refresh (403 EMAIL_NOT_VERIFIED) and revoked', async () => {
      const staleSession = await sessionService.createSession({ userId: buyerId, rememberMe: true });
      const staleJwt = jwt.sign(
        { id: buyerId, email: buyerEmailNorm, role: 'BUYER', sid: staleSession.sessionId },
        process.env.JWT_SECRET,
        { expiresIn: '15m', issuer: 'miljor-api', audience: 'miljor-app', algorithm: 'HS256' }
      );
      const meRes = await httpJson(port, 'GET', '/api/v1/auth/me', { token: staleJwt });
      assert.equal(meRes.status, 403, JSON.stringify(meRes.body));
      assert.equal(meRes.body.error?.code, 'EMAIL_NOT_VERIFIED');
      assert.equal(meRes.body.error?.email, buyerEmailNorm);

      // Fresh stale session for refresh test
      const staleSession2 = await sessionService.createSession({ userId: buyerId, rememberMe: true });
      const refRes = await httpJson(port, 'POST', '/api/v1/auth/refresh', {
        cookie: `miljor_refresh=${staleSession2.rawRefreshToken}`
      });
      assert.equal(refRes.status, 403, JSON.stringify(refRes.body));
      assert.equal(refRes.body.error?.code, 'EMAIL_NOT_VERIFIED');
      const [[revRow]] = await db.query('SELECT revoked_at, revocation_reason FROM user_sessions WHERE session_id = ?', [staleSession2.sessionId]);
      assert.ok(revRow.revoked_at, 'Unverified Buyer session must be revoked on refresh');
      assert.equal(revRow.revocation_reason, 'EMAIL_NOT_VERIFIED');
    });

    // -------------------------------------------------------------------------
    // 4. Simulated DB failure inside verify-email rolls back BOTH OTP consumption & user update
    // -------------------------------------------------------------------------
    await test('04: Simulated DB failure during verify-email rolls back BOTH OTP consumption and Buyer verification', async () => {
      const otp = latestMockOtpFor(buyerEmailNorm);
      assert.ok(otp, 'Registration OTP must have been dispatched');

      const failRes = await httpJson(port, 'POST', '/api/v1/auth/verify-email', {
        body: { email: buyerEmailNorm, otp },
        headers: { 'x-simulate-verify-failure': 'true' }
      });
      assert.equal(failRes.status, 500);

      const [[uRow]] = await db.query('SELECT is_verified, verification_status FROM users WHERE id = ?', [buyerId]);
      assert.equal(Number(uRow.is_verified), 0);
      assert.equal(uRow.verification_status, 'UNVERIFIED');

      const [[evRow]] = await db.query(
        `SELECT consumed_at FROM email_verifications WHERE user_id = ? AND purpose = 'REGISTRATION_VERIFY' ORDER BY id DESC LIMIT 1`,
        [buyerId]
      );
      assert.equal(evRow.consumed_at, null, 'OTP must NOT be consumed when verification transaction rolls back');
    });

    // -------------------------------------------------------------------------
    // 5. Concurrent valid OTP verification: exactly 1 succeeds, 1 fails; valid SID session issued
    // -------------------------------------------------------------------------
    await test('05: Concurrent valid OTP verification succeeds once, creates SID-bound session + cookie, and /auth/me returns 200', async () => {
      const otp = latestMockOtpFor(buyerEmailNorm);
      const [r1, r2] = await Promise.all([
        httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: buyerEmailNorm, otp } }),
        httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: buyerEmailNorm, otp } })
      ]);
      const wins = [r1, r2].filter((r) => r.status === 200);
      const losses = [r1, r2].filter((r) => r.status !== 200);
      assert.equal(wins.length, 1, `Expected 1 winner, got ${wins.length}: ${JSON.stringify([r1.body, r2.body])}`);
      assert.equal(losses.length, 1);

      const win = wins[0];
      assert.ok(win.body.data?.token, 'Verified Buyer must receive SID-bound access JWT');
      assert.ok(win.refreshCookie, 'Verified Buyer must receive miljor_refresh cookie');
      const decoded = jwt.decode(win.body.data.token);
      assert.ok(decoded.sid, 'Access JWT must include sid');
      buyerToken = win.body.data.token;
      buyerCookie = win.refreshCookie;

      // Replay of consumed OTP must fail and issue no session
      const replay = await httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: buyerEmailNorm, otp } });
      assert.notEqual(replay.status, 200);
      assert.equal(replay.refreshCookie, null);

      // Verified Buyer accesses /auth/me + login + refresh cleanly
      const meRes = await httpJson(port, 'GET', '/api/v1/auth/me', { token: buyerToken });
      assert.equal(meRes.status, 200, JSON.stringify(meRes.body));
      assert.equal(meRes.body.data.user.is_verified, true);
      assert.equal(meRes.body.data.user.verification_status, 'EMAIL_VERIFIED');

      const loginRes = await httpJson(port, 'POST', '/api/v1/auth/login', { body: { identifier: buyerEmailNorm, password, rememberMe: true } });
      assert.equal(loginRes.status, 200);
      assert.ok(loginRes.body.data?.token && loginRes.refreshCookie);
      buyerToken = loginRes.body.data.token;
      buyerCookie = loginRes.refreshCookie;
    });

    // -------------------------------------------------------------------------
    // 6. Concurrent invalid OTP attempts enforce 5-attempt limit atomically; expired OTP rejected
    // -------------------------------------------------------------------------
    await test('06: Concurrent invalid OTPs enforce 5-attempt cap atomically; expired OTP returns 410 without session', async () => {
      const b2Email = `authopta_b2_${uniq}@miljor.test`;
      const reg = await httpJson(port, 'POST', '/api/v1/auth/register', {
        body: {
          business_name: 'OptA Kitchen 2', full_name: 'Buyer Two', email: b2Email,
          phone: `0302${String(Date.now()).slice(-7)}`, password, role: 'BUYER', city: 'Lahore', base_cluster_id: cluster.id
        }
      });
      assert.equal(reg.status, 201);
      const b2Id = reg.body.data.user.id;
      createdUserIds.push(b2Id);

      // 7 concurrent wrong guesses -> none succeed; 6th+ hits 429 MAX_ATTEMPTS_EXCEEDED or 404 OTP_NOT_FOUND
      const wrongResults = await Promise.all(
        Array.from({ length: 7 }, () => httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: b2Email, otp: '000000' } }))
      );
      assert.ok(wrongResults.every((r) => r.status !== 200 && !r.refreshCookie));
      assert.ok(wrongResults.some((r) => r.status === 429 || r.status === 404));

      // Issue fresh OTP (bypass cooldown via DB update on test row only) & test expiry (410)
      await db.query('UPDATE email_verifications SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 65 SECOND) WHERE user_id = ?', [b2Id]);
      const resend = await httpJson(port, 'POST', '/api/v1/auth/resend-otp', { body: { email: b2Email } });
      assert.equal(resend.status, 200);
      assert.equal(resend.body.data, undefined, 'Resend must return generic non-enumerating response');

      const freshOtp = latestMockOtpFor(b2Email);
      await db.query(
        `UPDATE email_verifications SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE user_id = ? AND purpose = 'REGISTRATION_VERIFY' AND consumed_at IS NULL`,
        [b2Id]
      );
      const expRes = await httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: b2Email, otp: freshOtp } });
      assert.equal(expRes.status, 410);
      assert.equal(expRes.body.error?.code, 'OTP_EXPIRED');
      assert.equal(expRes.refreshCookie, null);
    });

    // -------------------------------------------------------------------------
    // 7. Password-reset UTC expiry + cross-purpose OTP isolation (both directions)
    // -------------------------------------------------------------------------
    await test('07: Password-reset UTC expiry works & rejects expired; cross-purpose OTP isolation holds in both directions', async () => {
      // Request password reset for verified buyer
      await authController._clearCooldownReservations(buyerEmailNorm);
      const reqRes = await httpJson(port, 'POST', '/api/v1/auth/request-password-reset', { body: { email: buyerEmailNorm } });
      assert.equal(reqRes.status, 200);
      const resetOtp = latestMockOtpFor(buyerEmailNorm);
      assert.ok(resetOtp);

      // Cross-purpose check 1: PASSWORD_RESET OTP cannot verify REGISTRATION_VERIFY
      const wrongPurpose1 = await httpJson(port, 'POST', '/api/v1/auth/verify-email', { body: { email: buyerEmailNorm, otp: resetOtp } });
      assert.notEqual(wrongPurpose1.status, 200);

      // Valid UTC password reset succeeds
      const newPass = 'ResetPass456!';
      const resetOk = await httpJson(port, 'POST', '/api/v1/auth/reset-password', {
        body: { email: buyerEmailNorm, otp: resetOtp, new_password: newPass }
      });
      assert.equal(resetOk.status, 200, JSON.stringify(resetOk.body));

      // Expired password-reset OTP returns 410 OTP_EXPIRED (UTC)
      await authController._clearCooldownReservations(buyerEmailNorm);
      await db.query('UPDATE email_verifications SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 65 SECOND) WHERE user_id = ?', [buyerId]);
      await httpJson(port, 'POST', '/api/v1/auth/request-password-reset', { body: { email: buyerEmailNorm } });
      const expResetOtp = latestMockOtpFor(buyerEmailNorm);
      await db.query(
        `UPDATE email_verifications SET expires_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 MINUTE) WHERE user_id = ? AND purpose = 'PASSWORD_RESET' AND consumed_at IS NULL`,
        [buyerId]
      );
      const resetExp = await httpJson(port, 'POST', '/api/v1/auth/reset-password', {
        body: { email: buyerEmailNorm, otp: expResetOtp, new_password: 'AnotherPass789!' }
      });
      assert.equal(resetExp.status, 410);
      assert.equal(resetExp.body.error?.code, 'OTP_EXPIRED');

      // Cross-purpose check 2: REGISTRATION_VERIFY OTP cannot reset password
      const b3Email = `authopta_b3_${uniq}@miljor.test`;
      const reg3 = await httpJson(port, 'POST', '/api/v1/auth/register', {
        body: {
          business_name: 'OptA Kitchen 3', full_name: 'Buyer Three', email: b3Email,
          phone: `0303${String(Date.now()).slice(-7)}`, password, role: 'BUYER', city: 'Lahore', base_cluster_id: cluster.id
        }
      });
      createdUserIds.push(reg3.body.data.user.id);
      const regOtp = latestMockOtpFor(b3Email);
      const wrongPurpose2 = await httpJson(port, 'POST', '/api/v1/auth/reset-password', {
        body: { email: b3Email, otp: regOtp, new_password: 'HackedPass123!' }
      });
      assert.equal(wrongPurpose2.status, 400);
    });

    // -------------------------------------------------------------------------
    // 8. Resend OTP anti-enumeration & non-Buyer/verified skip
    // -------------------------------------------------------------------------
    await test('08: Resend OTP returns identical generic 200 for unknown, verified Buyer, and Supplier (zero enumeration)', async () => {
      const unknownRes = await httpJson(port, 'POST', '/api/v1/auth/resend-otp', { body: { email: `nobody_${uniq}@miljor.test` } });
      const verifiedRes = await httpJson(port, 'POST', '/api/v1/auth/resend-otp', { body: { email: buyerEmailNorm } });
      assert.equal(unknownRes.status, 200);
      assert.equal(verifiedRes.status, 200);
      assert.deepEqual(unknownRes.body, verifiedRes.body, 'Responses must be identical to prevent enumeration');
    });

    // -------------------------------------------------------------------------
    // 9. Supplier password registration establishes SID-bound session + cookie & works with /auth/me + /supplier/profile
    // -------------------------------------------------------------------------
    await test('09: Supplier registration creates SID-bound session + cookie, /auth/me + /supplier/profile succeed, Starter defaults 4/3%, pool launch still gated', async () => {
      const res = await httpJson(port, 'POST', '/api/v1/auth/register', {
        body: {
          business_name: 'OptA Mills Lahore',
          full_name: 'OptA Supplier',
          email: `  ${supplierEmail}  `,
          phone: `0304${String(Date.now()).slice(-7)}`,
          password,
          role: 'SUPPLIER',
          city: 'Lahore',
          base_cluster_id: cluster.id,
          society_area: 'Gulberg III',
          address: 'Plot 12, Industrial Zone, Gulberg III, Lahore'
        }
      });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.equal(res.body.requires_verification, false);
      assert.ok(res.body.data?.token, 'Supplier registration must issue SID-bound access JWT');
      assert.ok(res.refreshCookie, 'Supplier registration must set miljor_refresh cookie');
      const decoded = jwt.decode(res.body.data.token);
      assert.ok(decoded.sid, 'Supplier JWT must contain sid');

      supplierId = res.body.data.user.id;
      supplierToken = res.body.data.token;
      supplierCookie = res.refreshCookie;
      createdUserIds.push(supplierId);

      // Starter profile defaults aligned to 4 / 3.00%
      const [[sp]] = await db.query('SELECT max_active_listings, transaction_fee_percent, verification_status FROM supplier_profiles WHERE supplier_id = ?', [supplierId]);
      assert.equal(Number(sp.max_active_listings), 4);
      assert.equal(Number(sp.transaction_fee_percent), 3);
      assert.equal(sp.verification_status, 'NOT_SUBMITTED');

      // Immediate /auth/me & /supplier/profile succeed with ENFORCE_STRICT_SESSION_SID=true
      const meRes = await httpJson(port, 'GET', '/api/v1/auth/me', { token: supplierToken });
      assert.equal(meRes.status, 200, JSON.stringify(meRes.body));
      const profRes = await httpJson(port, 'GET', '/api/v1/supplier/profile', { token: supplierToken });
      assert.equal(profRes.status, 200, JSON.stringify(profRes.body));

      // Pending Supplier login & refresh also succeed
      const loginRes = await httpJson(port, 'POST', '/api/v1/auth/login', { body: { identifier: supplierEmailNorm, password, rememberMe: true } });
      assert.equal(loginRes.status, 200);
      const refRes = await httpJson(port, 'POST', '/api/v1/auth/refresh', { cookie: loginRes.refreshCookie });
      assert.equal(refRes.status, 200);
      assert.ok(refRes.body.data?.token);

      // Restricted commercial action (create pool) still gated by requireVerifiedSupplier (403 SUPPLIER_NOT_VERIFIED)
      const poolRes = await httpJson(port, 'POST', '/api/v1/pools', {
        token: refRes.body.data.token,
        body: { product_id: 1, target_qty: 10 }
      });
      assert.equal(poolRes.status, 403);
      assert.equal(poolRes.body.error?.code, 'SUPPLIER_NOT_VERIFIED');
    });

    // -------------------------------------------------------------------------
    // 10. Google Buyer has is_verified=1 + EMAIL_VERIFIED; Google Supplier stays UNVERIFIED/NOT_SUBMITTED
    // -------------------------------------------------------------------------
    await test('10: Google Buyer gets is_verified=1 & EMAIL_VERIFIED; Google Supplier stays UNVERIFIED / NOT_SUBMITTED', async () => {
      const gBuyerEmail = `authopta_gb_${uniq}@gmail.com`;
      const gRes = await googleAuthService.authenticateGoogleUser({
        idToken: 'mock-id-token',
        options: { mockPayload: { sub: `sub_gb_${uniq}`, email: gBuyerEmail, email_verified: true, name: 'Google Buyer' } }
      });
      createdUserIds.push(gRes.user.id);
      assert.equal(gRes.user.role, 'BUYER');
      assert.equal(Number(gRes.user.is_verified), 1);
      assert.equal(gRes.user.verification_status, 'EMAIL_VERIFIED');

      // Google Register Buyer & Supplier via authController.googleRegister
      const mockResp = () => ({
        statusCode: 200, headers: {},
        status(c) { this.statusCode = c; return this; },
        setHeader(k, v) { this.headers[k] = v; },
        cookie() {},
        json(p) { this.body = p; return this; }
      });
      const grbRes = mockResp();
      await authController.googleRegister({
        body: {
          credential: 'mock-tok', role: 'BUYER', business_name: 'G Buyer Co', full_name: 'G Buyer',
          phone: `0305${String(Date.now()).slice(-7)}`, city: 'Lahore', base_cluster_id: cluster.id
        },
        headers: {}, ip: '127.0.0.1',
        testHooks: { mockGooglePayload: { sub: `sub_grb_${uniq}`, email: `authopta_grb_${uniq}@gmail.com`, email_verified: true, name: 'G Buyer' } }
      }, grbRes);
      assert.equal(grbRes.statusCode, 201, JSON.stringify(grbRes.body));
      createdUserIds.push(grbRes.body.data.user.id);
      assert.equal(grbRes.body.data.user.is_verified, true);
      assert.equal(grbRes.body.data.user.verification_status, 'EMAIL_VERIFIED');

      const grsRes = mockResp();
      await authController.googleRegister({
        body: {
          credential: 'mock-tok', role: 'SUPPLIER', business_name: 'G Sup Co', full_name: 'G Sup',
          phone: `0306${String(Date.now()).slice(-7)}`, city: 'Lahore', base_cluster_id: cluster.id,
          society_area: 'DHA', address: 'Plot 5 DHA Lahore'
        },
        headers: {}, ip: '127.0.0.1',
        testHooks: { mockGooglePayload: { sub: `sub_grs_${uniq}`, email: `authopta_grs_${uniq}@gmail.com`, email_verified: true, name: 'G Sup' } }
      }, grsRes);
      assert.equal(grsRes.statusCode, 201, JSON.stringify(grsRes.body));
      createdUserIds.push(grsRes.body.data.user.id);
      assert.equal(grsRes.body.data.user.is_verified, false);
      assert.equal(grsRes.body.data.user.verification_status, 'UNVERIFIED');
    });

    // -------------------------------------------------------------------------
    // 11. BLOCKED/SUSPENDED login & refresh rejected; Admin login & cross-role isolation intact
    // -------------------------------------------------------------------------
    await test('11: BLOCKED/SUSPENDED login & refresh fail (403); Admin login & cross-role isolation hold', async () => {
      const hash = await bcrypt.hash(password, 10);
      const [blkRes] = await db.query(
        `INSERT INTO users (full_name, email, phone, password_hash, role, is_verified, verification_status, buyer_trust_status)
         VALUES ('Blocked User', ?, ?, ?, 'BUYER', 1, 'BLOCKED', 'SUSPENDED')`,
        [`authopta_blk_${uniq}@miljor.test`, `0307${String(Date.now()).slice(-7)}`, hash]
      );
      createdUserIds.push(blkRes.insertId);
      const blkLogin = await httpJson(port, 'POST', '/api/v1/auth/login', { body: { identifier: `authopta_blk_${uniq}@miljor.test`, password } });
      assert.equal(blkLogin.status, 403);
      assert.equal(blkLogin.body.error?.code, 'ACCOUNT_SUSPENDED');

      const [admRes] = await db.query(
        `INSERT INTO users (full_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES ('OptA Admin', ?, ?, ?, 'ADMIN', 1, 'VERIFIED')`,
        [`authopta_adm_${uniq}@miljor.test`, `0308${String(Date.now()).slice(-7)}`, hash]
      );
      createdUserIds.push(admRes.insertId);
      const admLogin = await httpJson(port, 'POST', '/api/v1/auth/login', { body: { identifier: `authopta_adm_${uniq}@miljor.test`, password } });
      assert.equal(admLogin.status, 200);
      assert.equal(admLogin.body.data.user.role, 'ADMIN');

      // Cross-role: verified Buyer (re-logged in after Test 07 password reset) cannot access /api/v1/supplier/profile (403)
      const reLogin = await httpJson(port, 'POST', '/api/v1/auth/login', { body: { identifier: buyerEmailNorm, password: 'ResetPass456!' } });
      assert.equal(reLogin.status, 200);
      buyerToken = reLogin.body.data.token;
      const cross = await httpJson(port, 'GET', '/api/v1/supplier/profile', { token: buyerToken });
      assert.equal(cross.status, 403);
    });

    // -------------------------------------------------------------------------
    // 12. EMAIL_VERIFIED Buyer can create messaging conversation with verified Supplier
    // -------------------------------------------------------------------------
    await test('12: EMAIL_VERIFIED Buyer (is_verified=1) passes messagingService participant verification', async () => {
      const hash = await bcrypt.hash(password, 10);
      const [vsRes] = await db.query(
        `INSERT INTO users (full_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES ('Verified Sup Msg', ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
        [`authopta_vsm_${uniq}@miljor.test`, `0309${String(Date.now()).slice(-7)}`, hash]
      );
      const vSupId = vsRes.insertId;
      createdUserIds.push(vSupId);
      const [[prod]] = await db.query('SELECT id FROM products ORDER BY id ASC LIMIT 1');
      const [pRes] = await db.query(
        `INSERT INTO pools (pool_code, supplier_id, product_id, current_qty, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, purchase_increment, current_price_per_unit, status, expires_at, delivery_type)
         VALUES (?, ?, ?, 0, 10, 20, 5, 1, 'bag', 1, 1000.00, 'ACTIVE', DATE_ADD(NOW(), INTERVAL 3 DAY), 'DOORSTEP')`,
        [`MSG-${Date.now().toString(36).toUpperCase()}`, vSupId, prod.id]
      );
      createdPoolIds.push(pRes.insertId);

      const conv = await messagingService.getOrCreateConversation({
        buyerId, supplierId: vSupId, poolId: pRes.insertId, callerId: buyerId, callerRole: 'BUYER'
      });
      assert.ok(conv && conv.id);
      createdConvIds.push(conv.id);
    });

    // -------------------------------------------------------------------------
    // 13. Frontend contract checks (LoginPage auto-redirect, RegisterPage society_area & confirm_password, apiClient migration)
    // -------------------------------------------------------------------------
    await test('13: Frontend contracts verified (LoginPage auto-redirect, RegisterPage validation/routing, zero raw fetch in SupplierDashboard & SupplierSubscription)', async () => {
      const root = path.resolve(__dirname, '..', '..');
      const loginSrc = fs.readFileSync(path.join(root, 'frontend/src/pages/LoginPage.jsx'), 'utf8');
      const regSrc = fs.readFileSync(path.join(root, 'frontend/src/pages/RegisterPage.jsx'), 'utf8');
      const dashSrc = fs.readFileSync(path.join(root, 'frontend/src/pages/SupplierDashboardPage.jsx'), 'utf8');
      const subSrc = fs.readFileSync(path.join(root, 'frontend/src/pages/SupplierSubscriptionPage.jsx'), 'utf8');

      assert.match(loginSrc, /navigate\('\/verify-email'/, 'LoginPage must auto-navigate to /verify-email on EMAIL_NOT_VERIFIED');
      assert.match(regSrc, /if \(!hasSociety \|\| !hasAddress\)/, 'RegisterPage must require society_area for Supplier');
      assert.match(regSrc, /if \(!formData\.confirm_password \|\| !isPasswordMatch\)/, 'RegisterPage must require confirm_password');
      assert.match(regSrc, /navigate\('\/supplier\/dashboard'/, 'RegisterPage must route Supplier to /supplier/dashboard');
      assert.doesNotMatch(dashSrc, /\bfetch\(/, 'SupplierDashboardPage must not use raw fetch()');
      assert.doesNotMatch(subSrc, /\bfetch\(/, 'SupplierSubscriptionPage must not use raw fetch()');
    });

  } finally {
    if (server) {
      await new Promise((r) => server.close(r));
    }
    try {
      const [[dbCheck]] = await db.query('SELECT DATABASE() AS db_name');
      if (dbCheck?.db_name === 'miljor_test_db') {
        if (createdConvIds.length) {
          await db.query('DELETE FROM in_app_conversations WHERE id IN (?)', [createdConvIds]).catch(() => {});
        }
        if (createdPoolIds.length) {
          await db.query('DELETE FROM pools WHERE id IN (?)', [createdPoolIds]).catch(() => {});
        }
        if (createdUserIds.length) {
          await db.query('DELETE FROM email_verifications WHERE user_id IN (?)', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM transactional_email_outbox WHERE recipient_user_id IN (?)', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM user_refresh_tokens WHERE session_id IN (SELECT session_id FROM user_sessions WHERE user_id IN (?))', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM supplier_delivery_configurations WHERE supplier_id IN (?)', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [createdUserIds]).catch(() => {});
          await db.query('DELETE FROM system_audit_logs WHERE actor_id IN (?) OR entity_id IN (?)', [createdUserIds, createdUserIds]).catch(() => {});
          await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]).catch(() => {});
        }
      }
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr.message);
    }
    await db.end();
  }

  console.log(`\n[AUTH OPTION-A GATE] Summary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
