'use strict';
// =============================================================================
// tests/password_reset_reuse_prevention_gate.js
// MilJor Security Gate: Password Reset Same-Password Reuse Prevention
// Strictly targets miljor_test_db. Sends zero real emails. Never touches miljor_db.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const app = require('../server');
const emailService = require('../src/services/emailService');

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
  const createdUserIds = [];

  try {
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[PASSWORD RESET REUSE GATE] Verified isolated database: ${dbRow.db_name}\n`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const uniq = Date.now();
    const email = `pwd_reuse_${uniq}@miljor.test`;
    const initialPassword = 'OldPassword123!';
    const newPassword = 'NewPassword456!';
    const initialHash = await bcrypt.hash(initialPassword, 12);

    const [uRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'EMAIL_VERIFIED')`,
      [`Reset Test ${uniq}`, `Reset Biz ${uniq}`, email, `+92345${String(uniq).slice(-7)}`, initialHash]
    );
    const userId = uRes.insertId;
    createdUserIds.push(userId);

    const insertChallenge = async (otp, expiresSql) => {
      const otpHash = emailService.computeOtpHmac({
        otp,
        userId,
        email,
        purpose: 'PASSWORD_RESET'
      });
      const [cRes] = await db.query(
        `INSERT INTO email_verifications (user_id, email, purpose, otp_hash, expires_at, attempts_count)
         VALUES (?, ?, 'PASSWORD_RESET', ?, ${expiresSql}, 0)`,
        [userId, email, otpHash]
      );
      return cRes.insertId;
    };

    const callReset = async (otp, pwd) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp, new_password: pwd })
      });
      const text = await r.text();
      return { status: r.status, text, body: JSON.parse(text) };
    };

    // 1. Expired OTP rejected (410 OTP_EXPIRED)
    await test('1. Expired OTP is rejected with 410 OTP_EXPIRED', async () => {
      await insertChallenge('111222', 'DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)');
      const res = await callReset('111222', newPassword);
      assert.equal(res.status, 410);
      assert.equal(res.body.error.code, 'OTP_EXPIRED');
    });

    // Insert a fresh valid challenge for tests 2-6
    const validOtp = '654321';
    const validChallengeId = await insertChallenge(validOtp, 'DATE_ADD(UTC_TIMESTAMP(), INTERVAL 15 MINUTE)');

    // 2. Invalid OTP rejected (400 INVALID_OTP) even when submitting the same password (no oracle)
    await test('2. Invalid OTP with same password returns 400 INVALID_OTP (no password oracle)', async () => {
      const res = await callReset('000000', initialPassword);
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'INVALID_OTP');
      assert.ok(!res.text.includes(initialHash), 'Must never expose password hash');
    });

    // 3. Valid OTP + same current password rejected (400 SAME_PASSWORD_NOT_ALLOWED)
    await test('3. Valid OTP with same current password is rejected with 400 SAME_PASSWORD_NOT_ALLOWED', async () => {
      const res = await callReset(validOtp, initialPassword);
      assert.equal(res.status, 400);
      assert.equal(res.body.error.code, 'SAME_PASSWORD_NOT_ALLOWED');
      assert.ok(!res.text.includes(initialHash), 'Must never expose password hash');
      assert.ok(!res.text.includes(initialPassword), 'Must never echo password');
    });

    // 4. Password hash remains unchanged & valid OTP remains unconsumed/usable after same-password rejection
    await test('4. Password hash is unchanged and valid OTP remains unconsumed after same-password rejection', async () => {
      const [[uRow]] = await db.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
      assert.equal(uRow.password_hash, initialHash, 'Password hash must remain byte-for-byte unchanged');

      const [[cRow]] = await db.query('SELECT consumed_at FROM email_verifications WHERE id = ?', [validChallengeId]);
      assert.equal(cRow.consumed_at, null, 'Valid OTP must remain unconsumed for retry with a different password');
    });

    // 5. Same valid OTP + different password succeeds (200), updates hash, consumes OTP
    await test('5. Different password with same valid OTP succeeds (200), updates hash, and consumes OTP', async () => {
      const res = await callReset(validOtp, newPassword);
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.ok(!res.text.includes('password_hash'), 'Must never expose password hash');
      assert.ok(!res.text.includes(newPassword), 'Must never echo new password');

      const [[uRow]] = await db.query('SELECT password_hash FROM users WHERE id = ?', [userId]);
      assert.notEqual(uRow.password_hash, initialHash);
      assert.equal(await bcrypt.compare(newPassword, uRow.password_hash), true);

      const [[cRow]] = await db.query('SELECT consumed_at FROM email_verifications WHERE id = ?', [validChallengeId]);
      assert.ok(cRow.consumed_at !== null, 'OTP must be consumed after successful reset');
    });

    // 6. Existing login flow: old password rejected (401), new password succeeds (200)
    await test('6. Login rejects old password (401) and accepts new password (200)', async () => {
      const oldLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password: initialPassword, rememberMe: false })
      });
      assert.equal(oldLogin.status, 401);

      const newLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: email, password: newPassword, rememberMe: false })
      });
      assert.equal(newLogin.status, 200);
    });

    console.log(`\n[PASSWORD RESET REUSE GATE] SUMMARY: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    try {
      if (createdUserIds.length) {
        await db.query('DELETE FROM user_refresh_tokens WHERE session_id IN (SELECT session_id FROM user_sessions WHERE user_id IN (?))', [createdUserIds]);
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM email_verifications WHERE user_id IN (?)', [createdUserIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'users' AND entity_id IN (?)", [createdUserIds]);
        await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]);
      }
    } catch (cleanErr) {
      console.error('[PASSWORD RESET REUSE GATE] Cleanup warning:', cleanErr.message);
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
})();
