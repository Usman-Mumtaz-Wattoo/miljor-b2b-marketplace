'use strict';
// =============================================================================
// tests/bug8_public_supplier_directory_gate.js
// MilJor Bug 8: Server-Side Verified-Only Public Supplier Directory Gate
// Strictly targets miljor_test_db. Never touches miljor_db or supplier_id=50.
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
    console.log(`\n[BUG 8 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const uniq = Date.now();
    const pwd = 'Bug8GatePassword!123';
    const hash = await bcrypt.hash(pwd, 10);

    const insertSupplier = async (suffix, { businessName, userVerif = 'UNVERIFIED', isVerif = 0, profileVerif = null }) => {
      const [uRes] = await db.query(
        `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES (?, ?, ?, ?, ?, 'SUPPLIER', ?, ?)`,
        [
          `Bug8 ${suffix} ${uniq}`,
          businessName,
          `bug8_${suffix}_${uniq}@miljor.test`,
          `+9235${String(createdUserIds.length + 1).padStart(2, '0')}${String(uniq).slice(-6)}`,
          hash,
          isVerif,
          userVerif,
        ]
      );
      const uid = uRes.insertId;
      createdUserIds.push(uid);
      if (profileVerif !== null) {
        await db.query(
          `INSERT INTO supplier_profiles (supplier_id, verification_status, business_type, lahore_service_area)
           VALUES (?, ?, 'Wholesale Supplier', 'Badami Bagh, Lahore')`,
          [uid, profileVerif]
        );
      }
      return uid;
    };

    const verifiedId = await insertSupplier('ver', {
      businessName: `Bug8 Verified Mill ${uniq}`,
      userVerif: 'VERIFIED',
      isVerif: 1,
      profileVerif: 'VERIFIED',
    });
    const unverifiedNoProfileId = await insertSupplier('unv', {
      businessName: `Bug8 Unverified Mill ${uniq}`,
      userVerif: 'UNVERIFIED',
      isVerif: 0,
      profileVerif: null,
    });
    const pendingId = await insertSupplier('pen', {
      businessName: `Bug8 Pending Mill ${uniq}`,
      userVerif: 'UNVERIFIED',
      isVerif: 0,
      profileVerif: 'PENDING_REVIEW',
    });
    const rejectedId = await insertSupplier('rej', {
      businessName: `Bug8 Rejected Mill ${uniq}`,
      userVerif: 'UNVERIFIED',
      isVerif: 0,
      profileVerif: 'REJECTED',
    });
    const blockedVerifiedProfileId = await insertSupplier('blk', {
      businessName: `Bug8 Blocked Mill ${uniq}`,
      userVerif: 'BLOCKED',
      isVerif: 0,
      profileVerif: 'VERIFIED',
    });

    // Isolated Admin user for Admin API regression check
    const adminEmail = `bug8_admin_${uniq}@miljor.test`;
    const [aRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'ADMIN', 1, 'VERIFIED')`,
      [`Bug8 Admin ${uniq}`, 'MilJor Admin', adminEmail, `+92359${String(uniq).slice(-7)}`, hash]
    );
    createdUserIds.push(aRes.insertId);

    await test('1-3. GET /api/v1/suppliers returns VERIFIED supplier and excludes UNVERIFIED, PENDING_REVIEW, REJECTED, and BLOCKED', async () => {
      const res = await fetch(`${baseUrl}/api/v1/suppliers`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.ok(Array.isArray(body.data?.suppliers));

      const ids = new Set(body.data.suppliers.map((s) => Number(s.supplier_id)));
      assert.equal(ids.has(verifiedId), true, 'VERIFIED supplier must appear');
      assert.equal(ids.has(unverifiedNoProfileId), false, 'UNVERIFIED supplier must NOT appear');
      assert.equal(ids.has(pendingId), false, 'PENDING_REVIEW supplier must NOT appear');
      assert.equal(ids.has(rejectedId), false, 'REJECTED supplier must NOT appear');
      assert.equal(ids.has(blockedVerifiedProfileId), false, 'BLOCKED supplier must NOT appear');
      for (const s of body.data.suppliers) {
        assert.equal(s.verification_status, 'VERIFIED', 'Every returned directory supplier must be VERIFIED');
      }
    });

    await test('4. Query parameters (?verified_only=false, 0, include_unverified=true) cannot bypass verified-only filtering', async () => {
      for (const qs of ['?verified_only=false', '?verified_only=0', '?include_unverified=true']) {
        const res = await fetch(`${baseUrl}/api/v1/suppliers${qs}`);
        assert.equal(res.status, 200);
        const body = await res.json();
        const ids = new Set(body.data.suppliers.map((s) => Number(s.supplier_id)));
        assert.equal(ids.has(verifiedId), true);
        assert.equal(ids.has(unverifiedNoProfileId), false, `Bypassed with ${qs}`);
        assert.equal(ids.has(pendingId), false, `Bypassed with ${qs}`);
        assert.equal(ids.has(rejectedId), false, `Bypassed with ${qs}`);
        assert.equal(ids.has(blockedVerifiedProfileId), false, `Bypassed with ${qs}`);
      }
    });

    await test('5. Search (?q=...) works for verified suppliers and never leaks matching non-verified suppliers', async () => {
      const res = await fetch(`${baseUrl}/api/v1/suppliers?q=${encodeURIComponent(String(uniq))}`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.data.suppliers.length, 1);
      assert.equal(Number(body.data.suppliers[0].supplier_id), verifiedId);
      assert.equal(body.data.suppliers[0].business_name, `Bug8 Verified Mill ${uniq}`);
    });

    await test('6. GET /api/v1/suppliers/:id returns VERIFIED profile and 404 for unverified/pending/rejected/blocked', async () => {
      const okRes = await fetch(`${baseUrl}/api/v1/suppliers/${verifiedId}`);
      assert.equal(okRes.status, 200);
      const okBody = await okRes.json();
      assert.equal(Number(okBody.data?.supplier?.supplier_id), verifiedId);
      assert.equal(okBody.data?.supplier?.verification_status, 'VERIFIED');

      for (const badId of [unverifiedNoProfileId, pendingId, rejectedId, blockedVerifiedProfileId]) {
        const badRes = await fetch(`${baseUrl}/api/v1/suppliers/${badId}`);
        assert.equal(badRes.status, 404, `Expected 404 for non-verified/blocked supplier ${badId}, got ${badRes.status}`);
      }
    });

    await test('7. Authorized Admin supplier-management API (/api/v1/admin/suppliers/pending) remains unaffected', async () => {
      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: adminEmail, password: pwd, rememberMe: false }),
      });
      assert.equal(loginRes.status, 200);
      const adminToken = (await loginRes.json()).data.token;

      const adminRes = await fetch(`${baseUrl}/api/v1/admin/suppliers/pending`, {
        headers: { Authorization: `Bearer ${adminToken}` },
      });
      assert.equal(adminRes.status, 200);
      const adminBody = await adminRes.json();
      const pendingList = adminBody.data?.suppliers || [];
      assert.ok(
        pendingList.some((s) => Number(s.supplier_id || s.id) === pendingId),
        'Admin pending suppliers endpoint must still include PENDING_REVIEW supplier'
      );
    });

    console.log(`\n[BUG 8 GATE] SUMMARY: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    try {
      if (createdUserIds.length) {
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [createdUserIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'users' AND entity_id IN (?)", [createdUserIds]);
        await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]);
      }
    } catch (cleanErr) {
      console.error('[BUG 8 GATE] Cleanup warning:', cleanErr.message);
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
})();
