'use strict';
// =============================================================================
// tests/r7_pool_cancellation_reliability_gate.js
// MilJor Phase R7: Pool Cancellation & Supplier Reliability Gate
// Strictly targets miljor_test_db. Never mutates miljor_db or supplier_id=50.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const app = require('../server');
const poolController = require('../src/controllers/poolController');
const supplierReliabilityService = require('../src/services/supplierReliabilityService');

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
  const createdFlashIds = [];
  const createdListingIds = [];
  const createdOrderIds = [];
  const createdPaymentIds = [];
  const createdRefundIds = [];
  const createdResIds = [];
  const createdHoldIds = [];
  const createdFlashHoldIds = [];
  const createdAllocIds = [];
  const createdIdempKeys = [];

  try {
    // -------------------------------------------------------------------------
    // 0. Mandatory DB isolation guard (FAIL CLOSED unless miljor_test_db)
    // -------------------------------------------------------------------------
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R7 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    // Ensure migration 125 is applied in miljor_test_db ONLY
    const migSql = fs.readFileSync(
      path.join(__dirname, '..', 'database', 'migrations', '125_supplier_reliability_events.sql'),
      'utf8'
    );
    await db.query(migSql);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const uniq = Date.now();
    const pwd = 'R7Password123!';
    const hash = await bcrypt.hash(pwd, 10);

    // Create isolated Supplier 1, Supplier 2 (non-owner), Buyer, and Admin fixtures
    const createUser = async (role, tag, phonePrefix) => {
      const email = `r7_${tag}_${uniq}@miljor.test`;
      const phone = `${phonePrefix}${String(uniq).slice(-7)}`;
      const [uRes] = await db.query(
        `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
        [`R7 ${tag} ${uniq}`, `R7 Biz ${tag}`, email, phone, hash, role, role === 'BUYER' ? 'EMAIL_VERIFIED' : 'VERIFIED']
      );
      const id = uRes.insertId;
      createdUserIds.push(id);
      if (role === 'SUPPLIER') {
        await db.query(
          `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
           VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 25)`,
          [id]
        );
      }
      return { id, email };
    };

    const supplier1 = await createUser('SUPPLIER', 'sup1', '+92331');
    const supplier2 = await createUser('SUPPLIER', 'sup2', '+92332');
    const buyer1 = await createUser('BUYER', 'buy1', '+92333');
    const admin1 = await createUser('ADMIN', 'adm1', '+92334');

    const login = async (identifier) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: pwd, rememberMe: false })
      });
      assert.equal(r.status, 200, `Login failed for ${identifier}: HTTP ${r.status}`);
      const j = await r.json();
      return j.data.token;
    };

    const sup1Token = await login(supplier1.email);
    const sup2Token = await login(supplier2.email);
    const adminToken = await login(admin1.email);

    // Find an existing product & product_spec in miljor_test_db for read-only reference
    const [[prodRow]] = await db.query('SELECT id FROM products LIMIT 1');
    assert.ok(prodRow, 'miljor_test_db must contain at least one product row');
    const productId = prodRow.id;

    const [[specRow]] = await db.query('SELECT id FROM product_specifications LIMIT 1');
    const productSpecId = specRow ? specRow.id : null;

    // Create an isolated supplier_listing for supplier1
    const [listRes] = await db.query(
      `INSERT INTO supplier_listings
         (supplier_id, product_spec_id, listing_code, base_unit_price, pricing_unit, available_stock, buyer_min_qty, supplier_min_qty, delivery_zones, status)
       VALUES (?, ?, ?, 1500.00, 'sack', 500.0000, 1.0000, 5.0000, '["Gulberg"]', 'ACTIVE')`,
      [supplier1.id, productSpecId, `LST-R7-${String(uniq).slice(-6)}`]
    );
    const listingId = listRes.insertId;
    createdListingIds.push(listingId);

    // Helpers to insert isolated pool, allocation, reservation, order, payment, refund, flash pool
    let seq = 1;
    const makePool = async ({ status = 'ACTIVE', supplierId = supplier1.id, withAlloc = 'COMMITTED' } = {}) => {
      const code = `PR7${String(uniq).slice(-6)}${seq++}`;
      const [pRes] = await db.query(
        `INSERT INTO pools
           (pool_code, supplier_id, product_id, supplier_listing_id, product_spec_id,
            target_qty, max_capacity, supplier_min_qty, buyer_min_qty,
            pool_unit, current_price_per_unit, status, expires_at)
         VALUES (?, ?, ?, ?, ?, 100.0000, 100.0000, 10.0000, 1.0000, 'sack', 1500.00, ?, DATE_ADD(NOW(), INTERVAL 48 HOUR))`,
        [code, supplierId, productId, listingId, productSpecId, status]
      );
      const poolId = pRes.insertId;
      createdPoolIds.push(poolId);

      let allocId = null;
      if (withAlloc) {
        const [aRes] = await db.query(
          `INSERT INTO supplier_inventory_allocations
             (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
           VALUES (?, 'REGULAR_POOL', ?, 100.0000, 'sack', ?)`,
          [listingId, poolId, withAlloc]
        );
        allocId = aRes.insertId;
        createdAllocIds.push(allocId);
      }
      return { poolId, code, allocId };
    };

    const makeReservation = async (poolId, { status = 'RESERVED', depositStatus = 'NOT_REQUIRED' } = {}) => {
      const rCode = `RR7${String(uniq).slice(-6)}${seq++}`;
      const [rRes] = await db.query(
        `INSERT INTO reservations
           (reservation_code, pool_id, buyer_id, quantity, unit_price, total_price, deposit_status, status)
         VALUES (?, ?, ?, 5.0000, 1500.00, 7500.00, ?, ?)`,
        [rCode, poolId, buyer1.id, depositStatus, status]
      );
      createdResIds.push(rRes.insertId);
      return rRes.insertId;
    };

    const makeOrder = async ({ poolId = null, reservationId = null, orderStatus = 'PAID', paymentStatus = 'PAID', fulfillmentStatus = 'AWAITING_SUPPLIER_ACKNOWLEDGEMENT' } = {}) => {
      const oCode = `OR7${String(uniq).slice(-6)}${seq++}`;
      const [oRes] = await db.query(
        `INSERT INTO orders
           (order_code, reservation_id, buyer_id, supplier_id, pool_id, total_qty, unit_price, subtotal_amount, total_amount, payment_status, order_status, fulfillment_status)
         VALUES (?, ?, ?, ?, ?, 5.0000, 1500.00, 7500.00, 7500.00, ?, ?, ?)`,
        [oCode, reservationId, buyer1.id, supplier1.id, poolId, paymentStatus, orderStatus, fulfillmentStatus]
      );
      createdOrderIds.push(oRes.insertId);
      return oRes.insertId;
    };

    const makePayment = async ({ orderId = null, reservationId = null, status = 'PAID', escrowStatus = 'HELD_IN_ESCROW' } = {}) => {
      const pCode = `PYR7${String(uniq).slice(-6)}${seq++}`;
      const [pyRes] = await db.query(
        `INSERT INTO payments
           (payment_code, order_id, reservation_id, buyer_id, amount, status, escrow_status)
         VALUES (?, ?, ?, ?, 7500.00, ?, ?)`,
        [pCode, orderId, reservationId, buyer1.id, status, escrowStatus]
      );
      createdPaymentIds.push(pyRes.insertId);
      return pyRes.insertId;
    };

    const makeFlashPool = async ({ status = 'ACTIVE', heldStock = '0.00', committedStock = '0.00', withAlloc = 'COMMITTED' } = {}) => {
      const fCode = `FR7${String(uniq).slice(-6)}${seq++}`;
      const [fRes] = await db.query(
        `INSERT INTO flash_pools
           (flash_code, supplier_id, product_id, supplier_listing_id, product_spec_id,
            total_stock, remaining_stock, held_stock, committed_stock,
            discounted_unit_price, original_unit_price, clearance_reason,
            expiry_time, status)
         VALUES (?, ?, ?, ?, ?, 50.00, 50.00, ?, ?, 1200.00, 1500.00, 'SURPLUS_STOCK', DATE_ADD(NOW(), INTERVAL 24 HOUR), ?)`,
        [fCode, supplier1.id, productId, listingId, productSpecId, heldStock, committedStock, status]
      );
      const flashId = fRes.insertId;
      createdFlashIds.push(flashId);
      let allocId = null;
      if (withAlloc) {
        const [aRes] = await db.query(
          `INSERT INTO supplier_inventory_allocations
             (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
           VALUES (?, 'FLASH_POOL', ?, 50.0000, 'sack', ?)`,
          [listingId, flashId, withAlloc]
        );
        allocId = aRes.insertId;
        createdAllocIds.push(allocId);
      }
      return { flashId, allocId };
    };

    const callCancelRegular = async (poolId, token, { reason = 'R7 test cancel', idempKey = null } = {}) => {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
      if (idempKey) {
        headers['X-Idempotency-Key'] = idempKey;
        createdIdempKeys.push(idempKey);
      }
      const r = await fetch(`${baseUrl}/api/v1/pools/${poolId}/cancel`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ reason })
      });
      return { status: r.status, body: await r.json() };
    };

    const callCancelFlash = async (flashId, token, { reason = 'R7 flash cancel', idempKey = null } = {}) => {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
      if (idempKey) {
        headers['X-Idempotency-Key'] = idempKey;
        createdIdempKeys.push(idempKey);
      }
      const r = await fetch(`${baseUrl}/api/v1/flash-pools/${flashId}/cancel`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ reason })
      });
      return { status: r.status, body: await r.json() };
    };

    const countReliabilityEvents = async (refType, refId) => {
      const [[row]] = await db.query(
        'SELECT COUNT(*) AS cnt FROM supplier_reliability_events WHERE reference_type = ? AND reference_id = ?',
        [refType, refId]
      );
      return Number(row.cnt);
    };

    // -------------------------------------------------------------------------
    // TESTS
    // -------------------------------------------------------------------------

    await test('DRAFT Regular Pool cancellation succeeds with ZERO reliability events', async () => {
      const { poolId } = await makePool({ status: 'DRAFT', withAlloc: null });
      const res = await callCancelRegular(poolId, sup1Token, { idempKey: `r7-draft-${uniq}-${poolId}` });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, 'CANCELLED');
      assert.equal(res.body.data.reliability_event_recorded, false);

      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'CANCELLED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario A: ACTIVE pool with zero reservations cancels, releases allocation, and records 1 reliability event', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const idempKey = `r7-scenA-${uniq}-${poolId}`;
      const res = await callCancelRegular(poolId, sup1Token, { idempKey });
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, 'CANCELLED');
      assert.equal(res.body.data.reliability_event_recorded, true);

      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'CANCELLED');
      const [[a]] = await db.query('SELECT status, allocated_qty, unit FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'RELEASED');
      assert.equal(Number(a.allocated_qty), 100);
      assert.equal(a.unit, 'sack');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);

      // Idempotent replay with same X-Idempotency-Key must NOT create a duplicate event
      const replay = await callCancelRegular(poolId, sup1Token, { idempKey });
      assert.equal(replay.status, 200);
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);

      // Repeated call without key must be blocked (already CANCELLED) and NOT create a duplicate event
      const repeat = await callCancelRegular(poolId, sup1Token);
      assert.equal(repeat.status, 422);
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);
    });

    await test('Scenario B: ACTIVE pool with ONLY CANCELLED reservations (clear obligations) cancels & records 1 event', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'NOT_REQUIRED' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, 'CANCELLED');
      assert.equal(res.body.data.reliability_event_recorded, true);

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'RELEASED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);
    });

    await test('Scenario C: ACTIVE pool with ONLY EXPIRED reservations (clear obligations) cancels & records 1 event', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      await makeReservation(poolId, { status: 'EXPIRED', depositStatus: 'FORFEITED' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.status, 'CANCELLED');
      assert.equal(res.body.data.reliability_event_recorded, true);

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'RELEASED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);
    });

    await test('Scenario D: ACTIVE pool with active RESERVED buyer reservation is blocked; no stock/event mutation', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      await makeReservation(poolId, { status: 'RESERVED', depositStatus: 'NOT_REQUIRED' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'RESERVED_POOL_CANCELLATION_BLOCKED');

      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'ACTIVE');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario E: Mixed active + CANCELLED/EXPIRED reservations is blocked', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'NOT_REQUIRED' });
      await makeReservation(poolId, { status: 'EXPIRED', depositStatus: 'NOT_REQUIRED' });
      await makeReservation(poolId, { status: 'PENDING_DEPOSIT', depositStatus: 'PENDING' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'RESERVED_POOL_CANCELLATION_BLOCKED');

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario F1: CANCELLED reservation with unresolved PAID deposit is blocked', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'PAID' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario F2: Active regular_pool_payment_holds blocks cancellation', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const resId = await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'NOT_REQUIRED' });
      const ordId = await makeOrder({ poolId, reservationId: resId, orderStatus: 'CANCELLED', paymentStatus: 'PAYMENT_FAILED', fulfillmentStatus: 'UNPAID' });
      const [hRes] = await db.query(
        `INSERT INTO regular_pool_payment_holds (order_id, reservation_id, pool_id, buyer_id, status, expires_at)
         VALUES (?, ?, ?, ?, 'HELD', DATE_ADD(NOW(), INTERVAL 30 MINUTE))`,
        [ordId, resId, poolId, buyer1.id]
      );
      createdHoldIds.push(hRes.insertId);

      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario F3: Pending refund_obligation blocks cancellation', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const resId = await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'REFUNDED' });
      const ordId = await makeOrder({ poolId, reservationId: resId, orderStatus: 'CANCELLED', paymentStatus: 'REFUNDED', fulfillmentStatus: 'UNPAID' });
      const payId = await makePayment({ orderId: ordId, reservationId: resId, status: 'REFUNDED', escrowStatus: 'REFUNDED' });
      const [rfRes] = await db.query(
        `INSERT INTO refund_obligations
           (refund_code, order_id, payment_id, buyer_id, assessed_refund_amount, total_refund_amount, refund_type, status)
         VALUES (?, ?, ?, ?, 7500.00, 7500.00, 'FULL', 'REQUESTED')`,
        [`RFR7${String(uniq).slice(-6)}${seq++}`, ordId, payId, buyer1.id]
      );
      createdRefundIds.push(rfRes.insertId);

      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario G: FULFILLING pool is blocked for BOTH Supplier and Admin', async () => {
      const { poolId, allocId } = await makePool({ status: 'FULFILLING', withAlloc: 'COMMITTED' });

      const supRes = await callCancelRegular(poolId, sup1Token);
      assert.equal(supRes.status, 422);
      assert.equal(supRes.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');

      const admRes = await callCancelRegular(poolId, adminToken);
      assert.equal(admRes.status, 422);
      assert.equal(admRes.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');

      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'FULFILLING');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario H: Two concurrent cancellation requests produce exactly 1 reliability event and 1 stock release', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const [r1, r2] = await Promise.all([
        callCancelRegular(poolId, sup1Token),
        callCancelRegular(poolId, sup1Token)
      ]);
      const statuses = [r1.status, r2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 422], `Expected one 200 and one 422, got ${statuses.join(',')}`);

      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'CANCELLED');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'RELEASED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 1);
    });

    await test('Non-owner supplier receives 403 FORBIDDEN', async () => {
      const { poolId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const res = await callCancelRegular(poolId, sup2Token);
      assert.equal(res.status, 403);
      assert.equal(res.body.error.code, 'FORBIDDEN');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Already FULFILLED allocation is never released and blocks cancellation', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'FULFILLED' });
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'FULFILLED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Already RELEASED allocation is NOT modified again when pool cancels', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'RELEASED' });
      await db.query("UPDATE supplier_inventory_allocations SET updated_at = '2025-01-01 00:00:00' WHERE id = ?", [allocId]);
      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.released_allocations, 0);

      const [[a]] = await db.query("SELECT status, DATE_FORMAT(updated_at, '%Y-%m-%d %H:%i:%s') AS uat FROM supplier_inventory_allocations WHERE id = ?", [allocId]);
      assert.equal(a.status, 'RELEASED');
      assert.equal(a.uat, '2025-01-01 00:00:00');
    });

    await test('Scenario K: Pool with paid buyer order & payment is blocked; order and payment remain unchanged', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const resId = await makeReservation(poolId, { status: 'CANCELLED', depositStatus: 'NOT_REQUIRED' });
      const ordId = await makeOrder({ poolId, reservationId: resId, orderStatus: 'PAID', paymentStatus: 'PAID', fulfillmentStatus: 'AWAITING_SUPPLIER_ACKNOWLEDGEMENT' });
      const payId = await makePayment({ orderId: ordId, reservationId: resId, status: 'PAID', escrowStatus: 'HELD_IN_ESCROW' });

      const res = await callCancelRegular(poolId, sup1Token);
      assert.equal(res.status, 422);
      assert.equal(res.body.error.code, 'PROTECTED_POOL_CANCELLATION_BLOCKED');

      const [[o]] = await db.query('SELECT order_status, payment_status, fulfillment_status FROM orders WHERE id = ?', [ordId]);
      assert.equal(o.order_status, 'PAID');
      assert.equal(o.payment_status, 'PAID');
      assert.equal(o.fulfillment_status, 'AWAITING_SUPPLIER_ACKNOWLEDGEMENT');

      const [[py]] = await db.query('SELECT status, escrow_status FROM payments WHERE id = ?', [payId]);
      assert.equal(py.status, 'PAID');
      assert.equal(py.escrow_status, 'HELD_IN_ESCROW');

      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Scenario I: Flash Pool DRAFT (0 events), active hold blocked (409), ACTIVE clear (1 event + idempotent)', async () => {
      // I1: DRAFT flash pool -> 0 reliability events
      const draftFlash = await makeFlashPool({ status: 'DRAFT', withAlloc: null });
      const rDraft = await callCancelFlash(draftFlash.flashId, sup1Token);
      assert.equal(rDraft.status, 200);
      assert.equal(rDraft.body.data.flash_pool.status, 'CANCELLED');
      assert.equal(rDraft.body.data.flash_pool.reliability_event_recorded, false);
      assert.equal(await countReliabilityEvents('FLASH_POOL', draftFlash.flashId), 0);

      // I2: ACTIVE flash pool with active flash_purchase_holds -> 409 blocked
      const heldFlash = await makeFlashPool({ status: 'ACTIVE', heldStock: '0.00', committedStock: '0.00', withAlloc: 'COMMITTED' });
      const [fhRes] = await db.query(
        `INSERT INTO flash_purchase_holds (flash_pool_id, buyer_id, quantity, locked_unit_price, status, expires_at, idempotency_key)
         VALUES (?, ?, 2.00, 1200.00, 'HELD', DATE_ADD(NOW(), INTERVAL 20 MINUTE), ?)`,
        [heldFlash.flashId, buyer1.id, `r7-fhold-${uniq}`]
      );
      createdFlashHoldIds.push(fhRes.insertId);
      const rHeld = await callCancelFlash(heldFlash.flashId, sup1Token);
      assert.equal(rHeld.status, 409);
      assert.equal(rHeld.body.error.code, 'FLASH_BUYER_OBLIGATIONS');
      assert.equal(await countReliabilityEvents('FLASH_POOL', heldFlash.flashId), 0);

      // I3: ACTIVE flash pool with clear obligations -> 200, allocation RELEASED, 1 event, repeat is idempotent
      const clearFlash = await makeFlashPool({ status: 'ACTIVE', heldStock: '0.00', committedStock: '0.00', withAlloc: 'COMMITTED' });
      const flashKey = `r7-flash-clear-${uniq}-${clearFlash.flashId}`;
      const rClear = await callCancelFlash(clearFlash.flashId, sup1Token, { idempKey: flashKey });
      assert.equal(rClear.status, 200);
      assert.equal(rClear.body.data.flash_pool.status, 'CANCELLED');
      assert.equal(rClear.body.data.flash_pool.reliability_event_recorded, true);

      const [[fa]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [clearFlash.allocId]);
      assert.equal(fa.status, 'RELEASED');
      assert.equal(await countReliabilityEvents('FLASH_POOL', clearFlash.flashId), 1);

      // Repeat without key -> idempotent return, still 1 event
      const rRepeat = await callCancelFlash(clearFlash.flashId, sup1Token);
      assert.equal(rRepeat.status, 200);
      assert.equal(rRepeat.body.data.flash_pool.already_cancelled, true);
      assert.equal(await countReliabilityEvents('FLASH_POOL', clearFlash.flashId), 1);
    });

    await test('Failed reliability-event write rolls back pool cancellation atomically', async () => {
      const { poolId, allocId } = await makePool({ status: 'ACTIVE', withAlloc: 'COMMITTED' });
      const origRecord = supplierReliabilityService.recordPublishedPoolCancellationEvent;
      supplierReliabilityService.recordPublishedPoolCancellationEvent = async () => {
        throw new Error('SIMULATED_RELIABILITY_WRITE_FAILURE');
      };
      try {
        const res = await callCancelRegular(poolId, sup1Token);
        assert.equal(res.status, 500);
        // Must be sanitized (must NOT leak internal simulated message)
        assert.equal(res.body.error.message, 'Unable to cancel pool at this time.');
      } finally {
        supplierReliabilityService.recordPublishedPoolCancellationEvent = origRecord;
      }

      // Pool and allocation must remain intact after rollback
      const [[p]] = await db.query('SELECT status FROM pools WHERE id = ?', [poolId]);
      assert.equal(p.status, 'ACTIVE');
      const [[a]] = await db.query('SELECT status FROM supplier_inventory_allocations WHERE id = ?', [allocId]);
      assert.equal(a.status, 'COMMITTED');
      assert.equal(await countReliabilityEvents('REGULAR_POOL', poolId), 0);
    });

    await test('Unknown/unrecognized reservation status fails closed and blocks cancellation', async () => {
      const origGetConn = db.getConnection;
      let rolledBack = false;
      const fakeConn = {
        beginTransaction: async () => {},
        rollback: async () => { rolledBack = true; },
        commit: async () => { throw new Error('Should not commit on unknown reservation status'); },
        release: () => {},
        query: async (sql) => {
          if (sql.includes('FROM pools WHERE id')) return [[{ id: 999999, supplier_id: supplier1.id, status: 'ACTIVE', pool_code: 'UNK-1' }]];
          if (sql.includes('FROM pool_commercial_snapshots')) return [[]];
          if (sql.includes('FROM supplier_inventory_allocations')) return [[]];
          if (sql.includes('FROM reservations WHERE pool_id')) return [[{ id: 1, status: 'UNRECOGNIZED_FUTURE_STATUS', deposit_status: 'NOT_REQUIRED' }]];
          return [[{ cnt: 0 }]];
        }
      };
      db.getConnection = async () => fakeConn;
      let statusCode = null;
      let payload = null;
      try {
        await poolController.cancelPool(
          { params: { id: '999999' }, body: {}, user: { id: supplier1.id, role: 'SUPPLIER' } },
          { status(c) { statusCode = c; return this; }, json(b) { payload = b; return this; } }
        );
      } finally {
        db.getConnection = origGetConn;
      }
      assert.equal(rolledBack, true);
      assert.equal(statusCode, 422);
      assert.equal(payload.error.code, 'RESERVED_POOL_CANCELLATION_BLOCKED');
    });

    await test('Scenario J: Authenticated & Public supplier profiles return accurate reliability metrics without private leaks', async () => {
      // Authenticated supplier profile
      const authRes = await fetch(`${baseUrl}/api/v1/supplier/profile`, {
        headers: { Authorization: `Bearer ${sup1Token}` }
      });
      assert.equal(authRes.status, 200);
      const authJson = await authRes.json();
      const authRel = authJson.data.profile.reliability;
      assert.ok(authRel, 'Authenticated profile must include reliability object');
      assert.equal(authRel.regular_pool_cancellations_count, 5, 'Expected 5 cancelled published regular pools (A, B, C, H, already-RELEASED)');
      assert.equal(authRel.flash_pool_cancellations_count, 1, 'Expected 1 cancelled published flash pool (I3)');
      assert.equal(authRel.published_cancellations_count, 6);
      assert.equal(authRel.has_cancellation_impact, true);
      assert.equal(authRel.denominator_definition, 'published_pools_total');
      assert.ok(authRel.total_published_pools_count >= 6);
      assert.ok(authRel.cancellation_rate_percent > 0 && authRel.cancellation_rate_percent <= 100);
      assert.ok(Array.isArray(authRel.recent_cancellations) && authRel.recent_cancellations.length === 6);
      assert.equal(authRel.score, undefined, 'Must not invent arbitrary numerical reliability score');

      // Public supplier profile
      const pubRes = await fetch(`${baseUrl}/api/v1/suppliers/${supplier1.id}`);
      assert.equal(pubRes.status, 200);
      const pubJson = await pubRes.json();
      const pubRel = pubJson.data.supplier.reliability;
      assert.ok(pubRel, 'Public supplier profile must include reliability object');
      assert.equal(pubRel.published_cancellations_count, 6);
      assert.equal(pubRel.cancellation_rate_percent, authRel.cancellation_rate_percent);
      assert.equal(pubRel.total_published_pools_count, authRel.total_published_pools_count);
      assert.equal(pubRel.has_cancellation_impact, true);
      assert.equal(pubRel.recent_cancellations, undefined, 'Public profile must NOT expose internal cancellation event list');
      assert.equal(pubRel.score, undefined, 'Public profile must NOT invent arbitrary numerical reliability score');
    });

    console.log(`\n[R7 GATE] SUMMARY: ${passed} passed, ${failed} failed\n`);
    if (failed > 0) process.exitCode = 1;
  } finally {
    // Clean up ONLY records created by this test run in miljor_test_db
    try {
      if (createdRefundIds.length) await db.query('DELETE FROM refund_obligations WHERE id IN (?)', [createdRefundIds]);
      if (createdHoldIds.length) await db.query('DELETE FROM regular_pool_payment_holds WHERE id IN (?)', [createdHoldIds]);
      if (createdFlashHoldIds.length) await db.query('DELETE FROM flash_purchase_holds WHERE id IN (?)', [createdFlashHoldIds]);
      if (createdPaymentIds.length) await db.query('DELETE FROM payments WHERE id IN (?)', [createdPaymentIds]);
      if (createdOrderIds.length) await db.query('DELETE FROM orders WHERE id IN (?)', [createdOrderIds]);
      if (createdResIds.length) await db.query('DELETE FROM reservations WHERE id IN (?)', [createdResIds]);
      if (createdAllocIds.length) await db.query('DELETE FROM supplier_inventory_allocations WHERE id IN (?)', [createdAllocIds]);
      if (createdPoolIds.length) {
        await db.query("DELETE FROM supplier_reliability_events WHERE reference_type = 'REGULAR_POOL' AND reference_id IN (?)", [createdPoolIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'pools' AND entity_id IN (?)", [createdPoolIds]);
        await db.query('DELETE FROM pools WHERE id IN (?)', [createdPoolIds]);
      }
      if (createdFlashIds.length) {
        await db.query("DELETE FROM supplier_reliability_events WHERE reference_type = 'FLASH_POOL' AND reference_id IN (?)", [createdFlashIds]);
        await db.query("DELETE FROM system_audit_logs WHERE entity_name = 'flash_pools' AND entity_id IN (?)", [createdFlashIds]);
        await db.query('DELETE FROM flash_pools WHERE id IN (?)', [createdFlashIds]);
      }
      if (createdListingIds.length) await db.query('DELETE FROM supplier_listings WHERE id IN (?)', [createdListingIds]);
      if (createdIdempKeys.length) await db.query('DELETE FROM idempotency_records WHERE idempotency_key IN (?)', [createdIdempKeys]);
      if (createdUserIds.length) {
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]);
      }
    } catch (cleanErr) {
      console.error('[R7 GATE] Cleanup warning:', cleanErr.message);
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.end();
  }
})();
