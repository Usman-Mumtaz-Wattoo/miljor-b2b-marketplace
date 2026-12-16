'use strict';
// =============================================================================
// tests/final_combined_qa_closure_gate.js
// MilJor Final Combined QA & Remediation Verification Gate
// Strictly targets miljor_test_db. Never touches miljor_db or supplier_id=50.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const app = require('../server');
const poolRepo = require('../src/repositories/poolRepo');
const financialSettlementService = require('../src/services/financialSettlementService');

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
  const createdPoolIds = [];
  const createdOrderIds = [];
  const createdReqIds = [];

  try {
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[COMBINED QA GATE] Verified isolated database: ${dbRow.db_name}\n`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const uniq = Date.now();
    const pwd = 'QaClosure123!';

    // -------------------------------------------------------------------------
    // Issue #1: Supplier Signup buyer_trust_status & Commercial Action Guard
    // -------------------------------------------------------------------------
    await test('Issue #1: New Supplier signup has buyer_trust_status=NULL (not CONTACT_VERIFIED), can onboard, blocked on commercial listing', async () => {
      const supEmail = `qa_sup_${uniq}@miljor.test`;
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: `QA Supplier ${uniq}`,
          business_name: `QA Mill ${uniq}`,
          email: supEmail,
          phone: `+92341${String(uniq).slice(-7)}`,
          password: pwd,
          role: 'SUPPLIER',
          society_area: 'Gulberg',
          address: '12 Main Blvd Gulberg Lahore'
        })
      });
      assert.equal(regRes.status, 201, `Expected 201 on supplier register, got ${regRes.status}`);
      const regJson = await regRes.json();
      const supId = regJson.data.user.id;
      const supToken = regJson.data.token;
      createdUserIds.push(supId);

      assert.notEqual(regJson.data.user.buyer_trust_status, 'CONTACT_VERIFIED', 'Unverified supplier must not report CONTACT_VERIFIED');
      assert.equal(regJson.data.user.is_verified, false);
      assert.equal(regJson.data.user.verification_status, 'UNVERIFIED');

      const [[uRow]] = await db.query('SELECT buyer_trust_status, is_verified, verification_status FROM users WHERE id = ?', [supId]);
      assert.equal(uRow.buyer_trust_status, null);
      assert.equal(Number(uRow.is_verified), 0);

      // Onboarding profile access works
      const profRes = await fetch(`${baseUrl}/api/v1/supplier/profile`, {
        headers: { Authorization: `Bearer ${supToken}` }
      });
      assert.equal(profRes.status, 200);

      // Restricted commercial action (create listing) MUST be blocked (403)
      const listRes = await fetch(`${baseUrl}/api/v1/listings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${supToken}` },
        body: JSON.stringify({ product_spec_id: 1, base_unit_price: 1000, pricing_unit: 'kg', available_stock: 10 })
      });
      assert.equal(listRes.status, 403);
    });

    // -------------------------------------------------------------------------
    // Issue #3: Canonical Product Name Parity (Pool Repo + Admin Escrow)
    // -------------------------------------------------------------------------
    await test('Issue #3: poolRepo and Admin Escrow resolve canonical product_specifications title over legacy products.title', async () => {
      const [[spec]] = await db.query(
        `SELECT ps.id, COALESCE(NULLIF(TRIM(ps.variant_title), ''), NULLIF(TRIM(ps.title), '')) AS canonical_title
         FROM product_specifications ps
         WHERE COALESCE(NULLIF(TRIM(ps.variant_title), ''), NULLIF(TRIM(ps.title), '')) IS NOT NULL
         LIMIT 1`
      );
      assert.ok(spec && spec.canonical_title, 'Need a product_specifications row with title');

      const [[legacyProd]] = await db.query(
        'SELECT id, title FROM products WHERE title <> ? LIMIT 1',
        [spec.canonical_title]
      );
      assert.ok(legacyProd, 'Need a legacy products row with a different title');

      const hash = await bcrypt.hash(pwd, 10);
      const [sRes] = await db.query(
        `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES (?, ?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
        [`QA Sup3 ${uniq}`, `QA Biz3 ${uniq}`, `qa_sup3_${uniq}@miljor.test`, `+92342${String(uniq).slice(-7)}`, hash]
      );
      const supId = sRes.insertId;
      createdUserIds.push(supId);

      const [bRes] = await db.query(
        `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'EMAIL_VERIFIED')`,
        [`QA Buy3 ${uniq}`, `QA Kitchen3 ${uniq}`, `qa_buy3_${uniq}@miljor.test`, `+92343${String(uniq).slice(-7)}`, hash]
      );
      const buyId = bRes.insertId;
      createdUserIds.push(buyId);

      const pCode = `PQ3${String(uniq).slice(-7)}`;
      const [pRes] = await db.query(
        `INSERT INTO pools (pool_code, supplier_id, product_id, product_spec_id, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, current_price_per_unit, status, expires_at)
         VALUES (?, ?, ?, ?, 50.0000, 50.0000, 5.0000, 1.0000, 'kg', 250.00, 'ACTIVE', DATE_ADD(NOW(), INTERVAL 24 HOUR))`,
        [pCode, supId, legacyProd.id, spec.id]
      );
      const poolId = pRes.insertId;
      createdPoolIds.push(poolId);

      const [oRes] = await db.query(
        `INSERT INTO orders (order_code, buyer_id, supplier_id, pool_id, total_qty, unit_price, subtotal_amount, total_amount, payment_status, order_status, fulfillment_status)
         VALUES (?, ?, ?, ?, 5.0000, 250.00, 1250.00, 1250.00, 'PAID', 'PAID', 'AWAITING_SUPPLIER_ACKNOWLEDGEMENT')`,
        [`OQ3${String(uniq).slice(-7)}`, buyId, supId, poolId]
      );
      createdOrderIds.push(oRes.insertId);

      const byId = await poolRepo.findById(poolId);
      assert.equal(byId.product_title, spec.canonical_title);

      const bySupplier = await poolRepo.findBySupplier(supId);
      const foundSupp = bySupplier.find((r) => Number(r.id) === poolId);
      assert.ok(foundSupp);
      assert.equal(foundSupp.product_title, spec.canonical_title);

      const escrowOverview = await financialSettlementService.getAdminPoolEscrowOverview();
      const foundEscrow = (escrowOverview.pools || []).find((r) => Number(r.id) === poolId);
      assert.ok(foundEscrow, 'Pool must appear in Admin Escrow overview');
      assert.equal(foundEscrow.product_title, spec.canonical_title);
    });

    // -------------------------------------------------------------------------
    // Sourcing Hub Full Backend Lifecycle (Save Draft -> Reload -> Reject Past -> Publish)
    // -------------------------------------------------------------------------
    await test('Sourcing Hub HTTP lifecycle: Save Draft (empty deadline), reload, reject past deadline, update valid UTC ISO, and Publish', async () => {
      const hash = await bcrypt.hash(pwd, 10);
      const buyEmail = `qa_sourcing_${uniq}@miljor.test`;
      const [bRes] = await db.query(
        `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'EMAIL_VERIFIED')`,
        [`QA Buyer ${uniq}`, `QA Rest ${uniq}`, buyEmail, `+92344${String(uniq).slice(-7)}`, hash]
      );
      createdUserIds.push(bRes.insertId);

      const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: buyEmail, password: pwd, rememberMe: false })
      });
      assert.equal(loginRes.status, 200);
      const buyerToken = (await loginRes.json()).data.token;

      // Unauthenticated request rejected with 401
      const noAuth = await fetch(`${baseUrl}/api/v1/procurement/requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({})
      });
      assert.equal(noAuth.status, 401);

      const [[fam]] = await db.query(
        `SELECT f.id, f.allowed_purchasing_units, f.allowed_pack_units
         FROM catalog_product_families f
         JOIN catalog_categories c ON c.id = f.category_id
         WHERE f.is_active = 1 AND f.approval_status = 'APPROVED'
           AND c.is_active = 1 AND c.approval_status = 'APPROVED'
         LIMIT 1`
      );
      assert.ok(fam, 'Need an active approved product family');
      const rawUnits = fam.allowed_purchasing_units || fam.allowed_pack_units;
      const parsedUnits = typeof rawUnits === 'string' ? JSON.parse(rawUnits) : rawUnits;
      const validUnit = String(parsedUnits[0] || 'kg').toLowerCase();

      // 1. Save Draft with empty quote_deadline (null)
      const draftRes = await fetch(`${baseUrl}/api/v1/procurement/requests`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
          'X-Idempotency-Key': `qa-draft-${crypto.randomUUID()}`
        },
        body: JSON.stringify({
          ownership: 'SINGLE_BUYER',
          frequency: 'ONE_TIME',
          delivery_area: 'Johar Town, Lahore',
          quote_deadline: null,
          items: [{ family_id: fam.id, quantity: '300', unit: validUnit, target_price_pkr: '250' }]
        })
      });
      assert.equal(draftRes.status, 201, `Draft create failed: HTTP ${draftRes.status}`);
      const draft = (await draftRes.json()).data.request;
      createdReqIds.push(draft.id);
      assert.equal(draft.status, 'DRAFT');
      assert.ok(draft.quote_deadline, 'Backend assigns default quote_deadline when empty');

      // 2. Reload draft
      const getRes = await fetch(`${baseUrl}/api/v1/procurement/requests/${draft.id}`, {
        headers: { Authorization: `Bearer ${buyerToken}` }
      });
      assert.equal(getRes.status, 200);
      const reloaded = (await getRes.json()).data.request;
      assert.equal(reloaded.id, draft.id);

      // 3. Past deadline rejected (400 INVALID_PROCUREMENT_DEADLINE)
      const pastRes = await fetch(`${baseUrl}/api/v1/procurement/requests/${draft.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
          'X-Idempotency-Key': `qa-past-${crypto.randomUUID()}`
        },
        body: JSON.stringify({
          ownership: 'SINGLE_BUYER',
          frequency: 'ONE_TIME',
          delivery_area: 'Johar Town, Lahore',
          quote_deadline: '2020-01-01T10:00:00.000Z',
          version_number: reloaded.version_number,
          items: [{ family_id: fam.id, quantity: '300', unit: validUnit, target_price_pkr: '250' }]
        })
      });
      assert.equal(pastRes.status, 400);
      assert.equal((await pastRes.json()).error.code, 'INVALID_PROCUREMENT_DEADLINE');

      // 4. Update draft with valid future UTC ISO deadline
      const futureIso = new Date(Date.now() + 48 * 3600000).toISOString();
      const updRes = await fetch(`${baseUrl}/api/v1/procurement/requests/${draft.id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
          'X-Idempotency-Key': `qa-upd-${crypto.randomUUID()}`
        },
        body: JSON.stringify({
          ownership: 'SINGLE_BUYER',
          frequency: 'ONE_TIME',
          delivery_area: 'Johar Town, Lahore',
          quote_deadline: futureIso,
          version_number: reloaded.version_number,
          items: [{ family_id: fam.id, quantity: '300', unit: validUnit, target_price_pkr: '250' }]
        })
      });
      assert.equal(updRes.status, 200);
      const updated = (await updRes.json()).data.request;

      // 5. Publish draft
      const pubRes = await fetch(`${baseUrl}/api/v1/procurement/requests/${draft.id}/publish`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${buyerToken}`,
          'X-Idempotency-Key': `qa-pub-${crypto.randomUUID()}`
        },
        body: JSON.stringify({ version_number: updated.version_number })
      });
      assert.equal(pubRes.status, 200);
      const published = (await pubRes.json()).data.request;
      assert.equal(published.status, 'OPEN');

      const [[dbReq]] = await db.query('SELECT status FROM procurement_requests WHERE id = ?', [draft.id]);
      assert.equal(dbReq.status, 'OPEN');
    });

    console.log(`\n[COMBINED QA GATE] SUMMARY: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    try {
      if (createdReqIds.length) {
        await db.query('DELETE FROM procurement_request_mutations WHERE request_id IN (?)', [createdReqIds]);
        await db.query('DELETE FROM procurement_request_items WHERE request_id IN (?)', [createdReqIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'procurement_requests' AND entity_id IN (?)", [createdReqIds]);
        await db.query('DELETE FROM procurement_requests WHERE id IN (?)', [createdReqIds]);
      }
      if (createdOrderIds.length) await db.query('DELETE FROM orders WHERE id IN (?)', [createdOrderIds]);
      if (createdPoolIds.length) await db.query('DELETE FROM pools WHERE id IN (?)', [createdPoolIds]);
      if (createdUserIds.length) {
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM supplier_delivery_configurations WHERE supplier_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [createdUserIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'users' AND entity_id IN (?)", [createdUserIds]);
        await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]);
      }
    } catch (cleanErr) {
      console.error('[COMBINED QA GATE] Cleanup warning:', cleanErr.message);
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
})();
