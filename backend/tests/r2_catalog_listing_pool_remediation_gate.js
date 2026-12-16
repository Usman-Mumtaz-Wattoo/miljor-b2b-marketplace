'use strict';
// =============================================================================
// tests/r2_catalog_listing_pool_remediation_gate.js
// MilJor Phase R2 Controlled Remediation Verification Gate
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
const catalogService = require('../src/services/catalogService');
const catalogController = require('../src/controllers/catalogController');
const listingController = require('../src/controllers/supplierListingController');
const listingRepo = require('../src/repositories/supplierListingRepo');
const listingMutationService = require('../src/services/supplierListingMutationService');
const poolController = require('../src/controllers/poolController');
const subscriptionEntitlementService = require('../src/services/subscriptionEntitlementService');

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

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
  return res;
}

(async () => {
  let server = null;
  const created = { users: [], products: [], skus: [], specs: [], listings: [], pools: [] };
  try {
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R2 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    // Create isolated verified supplier fixture (never supplier_id=50)
    const uniq = Date.now();
    const supplierEmail = `r2_sup_${uniq}@miljor.test`;
    const supplierPassword = 'R2TestPassword123!';
    const supplierPasswordHash = await bcrypt.hash(supplierPassword, 10);
    const [uRes] = await db.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
      [`R2 Test Supplier ${uniq}`, supplierEmail, `+92300${String(uniq).slice(-7)}`, supplierPasswordHash]
    );
    const supplierId = uRes.insertId;
    created.users.push(supplierId);
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 25)`,
      [supplierId]
    );

    // Find an active approved canonical family
    const [[family]] = await db.query(
      `SELECT f.id, f.name, f.category_id FROM catalog_product_families f
       JOIN catalog_categories c ON c.id = f.category_id
       WHERE f.is_active = 1 AND f.approval_status = 'APPROVED'
         AND c.is_active = 1 AND c.approval_status = 'APPROVED'
       ORDER BY f.id ASC LIMIT 1`
    );
    assert.ok(family, 'Active approved canonical family must exist in miljor_test_db');

    // Create isolated supplier product
    const prod = await catalogService.createSupplierProduct(supplierId, {
      family_id: family.id,
      brand: `R2Brand${String(uniq).slice(-4)}`,
      variety: `Super Kernel Long Variety Name ${uniq}`,
      quality_grade: 'Export Grade A+',
      is_unbranded: false
    });
    created.products.push(prod.id);

    // -------------------------------------------------------------------------
    // R2-A: Product specification and SKU publishing
    // -------------------------------------------------------------------------
    console.log('--- R2-A: Product Specification & SKU Publishing ---');

    await test('R2-A1: Rejects packaging_type > 50 chars before DB write (no partial rows)', async () => {
      const [[before]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_skus WHERE supplier_product_id = ?', [prod.id]);
      await assert.rejects(
        () => catalogService.createSupplierSku(supplierId, {
          supplier_product_id: prod.id,
          packaging_type: 'P'.repeat(51),
          pack_size: 25,
          pack_unit: 'kg',
          purchasing_unit: 'bag'
        }),
        (err) => err.status === 400 && err.code === 'INVALID_PACKAGING_TYPE'
      );
      const [[after]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_skus WHERE supplier_product_id = ?', [prod.id]);
      assert.equal(after.cnt, before.cnt);
    });

    await test('R2-A2: Rejects storage_requirements > 150 chars before DB write', async () => {
      await assert.rejects(
        () => catalogService.createSupplierSku(supplierId, {
          supplier_product_id: prod.id,
          packaging_type: 'PP Woven Bag',
          pack_size: 25,
          pack_unit: 'kg',
          purchasing_unit: 'bag',
          storage_requirements: 'S'.repeat(151)
        }),
        (err) => err.status === 400 && err.code === 'INVALID_STORAGE_REQUIREMENTS'
      );
    });

    let publishedSkuMax = null;
    await test('R2-A3: Maximum supported packaging_type (50) and storage_requirements (150) publish cleanly', async () => {
      const maxPack = 'P'.repeat(50);
      const maxStorage = 'S'.repeat(150);
      const sku = await catalogService.createSupplierSku(supplierId, {
        supplier_product_id: prod.id,
        packaging_type: maxPack,
        pack_size: 25,
        pack_unit: 'kg',
        purchasing_unit: 'bag',
        storage_requirements: maxStorage
      });
      created.skus.push(sku.id);
      const pub = await catalogService.publishSupplierSku(supplierId, sku.id);
      publishedSkuMax = pub;
      created.specs.push(pub.linked_spec_id);
      const [[specRow]] = await db.query('SELECT packaging_type, storage_requirements, title FROM product_specifications WHERE id = ?', [pub.linked_spec_id]);
      assert.equal(specRow.packaging_type.length, 50);
      assert.equal(specRow.storage_requirements.length, 150);
      assert.ok(specRow.title.length <= 200);
    });

    await test('R2-A4: Generated specification title beyond 200 chars is safely bounded preserving suffix', async () => {
      const title = catalogService._buildBoundedSpecTitle({
        prefix: `${'B'.repeat(90)} ${'F'.repeat(40)}`,
        middle: `${'V'.repeat(90)} (Extra Long Premium Export Grade)`,
        suffix: `50kg ${'P'.repeat(40)}`,
        maxLen: 200
      });
      assert.ok(title.length <= 200, `Expected <= 200, got ${title.length}`);
      assert.ok(title.endsWith(`50kg ${'P'.repeat(40)}`), 'Pack & packaging suffix must be preserved');
    });

    await test('R2-A5: catalogController._handleError sanitizes 500 SQL errors and preserves 4xx domain errors', async () => {
      const res500 = mockRes();
      const origErr = console.error;
      console.error = () => {};
      try {
        catalogController._handleError(res500, Object.assign(new Error("Data too long for column 'packaging_type' at row 1"), { code: 'ER_DATA_TOO_LONG', errno: 1406 }), 'test');
      } finally { console.error = origErr; }
      assert.equal(res500.statusCode, 500);
      assert.equal(res500.body.error.code, 'SERVER_ERROR');
      assert.ok(!/packaging_type|Data too long/i.test(res500.body.error.message));

      const res400 = mockRes();
      catalogController._handleError(res400, Object.assign(new Error('Packaging type must be 50 characters or fewer.'), { status: 400, code: 'INVALID_PACKAGING_TYPE' }), 'test');
      assert.equal(res400.statusCode, 400);
      assert.equal(res400.body.error.code, 'INVALID_PACKAGING_TYPE');
    });

    // -------------------------------------------------------------------------
    // R2-B: Supplier listing creation and listing-code collisions
    // -------------------------------------------------------------------------
    console.log('\n--- R2-B: Supplier Listing Creation & Listing-Code Collisions ---');

    let listingId = null;
    await test('R2-B1: Simulated listing_code ER_DUP_ENTRY retries cleanly and succeeds', async () => {
      const origCreate = listingRepo.create.bind(listingRepo);
      let calls = 0;
      listingRepo.create = async (data, conn) => {
        calls++;
        if (calls === 1) {
          const e = new Error("Duplicate entry 'LST-2026-AAAAAA' for key 'supplier_listings.listing_code'");
          e.code = 'ER_DUP_ENTRY';
          e.sqlMessage = e.message;
          throw e;
        }
        return origCreate(data, conn);
      };
      try {
        const res = mockRes();
        await listingController.createListing({
          user: { id: supplierId, role: 'SUPPLIER' },
          body: {
            supplier_sku_id: publishedSkuMax.id,
            available_stock: '100.00',
            base_unit_price: '5000.00',
            supplier_min_qty: '10.00',
            buyer_min_qty: '5.00'
          }
        }, res);
        assert.equal(res.statusCode, 201, JSON.stringify(res.body));
        assert.equal(calls, 2);
        listingId = res.body.data.listing.id;
        created.listings.push(listingId);
      } finally {
        listingRepo.create = origCreate;
      }
    });

    await test('R2-B2: Duplicate supplier/spec returns 409 LISTING_ALREADY_EXISTS', async () => {
      const res = mockRes();
      await listingController.createListing({
        user: { id: supplierId, role: 'SUPPLIER' },
        body: {
          supplier_sku_id: publishedSkuMax.id,
          available_stock: '100.00',
          base_unit_price: '5000.00',
          supplier_min_qty: '10.00',
          buyer_min_qty: '5.00'
        }
      }, res);
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.error.code, 'LISTING_ALREADY_EXISTS');
    });

    // Create a second SKU for collision exhaustion & unrelated SQL error tests
    const sku2 = await catalogService.createSupplierSku(supplierId, {
      supplier_product_id: prod.id,
      packaging_type: 'Jute Sack',
      pack_size: 50,
      pack_unit: 'kg',
      purchasing_unit: 'bag'
    });
    created.skus.push(sku2.id);
    const pubSku2 = await catalogService.publishSupplierSku(supplierId, sku2.id);
    created.specs.push(pubSku2.linked_spec_id);

    await test('R2-B3: Exhausted listing_code collisions stop after 5 attempts with 503 LISTING_CODE_COLLISION', async () => {
      const origCreate = listingRepo.create.bind(listingRepo);
      let calls = 0;
      listingRepo.create = async () => {
        calls++;
        const e = new Error("Duplicate entry 'LST-2026-BBBBBB' for key 'supplier_listings.listing_code'");
        e.code = 'ER_DUP_ENTRY';
        e.sqlMessage = e.message;
        throw e;
      };
      try {
        const res = mockRes();
        await listingController.createListing({
          user: { id: supplierId, role: 'SUPPLIER' },
          body: {
            supplier_sku_id: pubSku2.id,
            available_stock: '50.00',
            base_unit_price: '9000.00',
            supplier_min_qty: '5.00',
            buyer_min_qty: '2.00'
          }
        }, res);
        assert.equal(calls, 5);
        assert.equal(res.statusCode, 503);
        assert.equal(res.body.error.code, 'LISTING_CODE_COLLISION');
      } finally {
        listingRepo.create = origCreate;
      }
    });

    await test('R2-B4: Unrelated SQL error is NOT retried and returns sanitized 500', async () => {
      const origCreate = listingRepo.create.bind(listingRepo);
      const origErr = console.error;
      let calls = 0;
      let logged = false;
      console.error = () => { logged = true; };
      listingRepo.create = async () => {
        calls++;
        const e = new Error("Unknown column 'secret_col' in 'field list'");
        e.code = 'ER_BAD_FIELD_ERROR';
        throw e;
      };
      try {
        const res = mockRes();
        await listingController.createListing({
          user: { id: supplierId, role: 'SUPPLIER' },
          body: {
            supplier_sku_id: pubSku2.id,
            available_stock: '50.00',
            base_unit_price: '9000.00',
            supplier_min_qty: '5.00',
            buyer_min_qty: '2.00'
          }
        }, res);
        assert.equal(calls, 1);
        assert.equal(res.statusCode, 500);
        assert.equal(logged, true);
        assert.ok(!/secret_col|Unknown column/i.test(res.body.error.message));
      } finally {
        listingRepo.create = origCreate;
        console.error = origErr;
      }
    });

    // -------------------------------------------------------------------------
    // R6: Live Express HTTP POST /api/v1/listings route verification
    // -------------------------------------------------------------------------
    console.log('\n--- R6: Live Express HTTP POST /api/v1/listings Route Verification ---');

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: supplierEmail, password: supplierPassword, rememberMe: false })
    });
    assert.equal(loginRes.status, 200, 'Isolated supplier login must succeed');
    const loginBody = await loginRes.json();
    const supplierJwt = loginBody.data.token;

    await test('R6-HTTP1: Real Express POST /api/v1/listings (unbound route handler) creates listing (201) with LST-YYYY-XXXXXX code', async () => {
      const res = await fetch(`${baseUrl}/api/v1/listings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supplierJwt}`
        },
        body: JSON.stringify({
          supplier_sku_id: pubSku2.id,
          available_stock: '60.00',
          base_unit_price: '9200.00',
          supplier_min_qty: '5.00',
          buyer_min_qty: '2.00'
        })
      });
      const body = await res.json();
      assert.equal(res.status, 201, JSON.stringify(body));
      assert.equal(body.success, true);
      const createdListing = body.data?.listing;
      assert.ok(createdListing?.id, 'Listing ID must be returned');
      assert.match(createdListing.listing_code, /^LST-\d{4}-[0-9A-F]{6}$/);
      assert.equal(Number(createdListing.supplier_id), supplierId);
      assert.equal(Number(createdListing.product_spec_id), Number(pubSku2.linked_spec_id));
      created.listings.push(createdListing.id);
    });

    await test('R6-HTTP2: Duplicate Express POST /api/v1/listings returns 409 LISTING_ALREADY_EXISTS', async () => {
      const res = await fetch(`${baseUrl}/api/v1/listings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supplierJwt}`
        },
        body: JSON.stringify({
          supplier_sku_id: pubSku2.id,
          available_stock: '60.00',
          base_unit_price: '9200.00',
          supplier_min_qty: '5.00',
          buyer_min_qty: '2.00'
        })
      });
      const body = await res.json();
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(body.error?.code, 'LISTING_ALREADY_EXISTS');
    });

    await test('R6-HTTP3: Invalid commercial amount on Express POST /api/v1/listings returns 400 with zero partial rows', async () => {
      const [[before]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_listings WHERE supplier_id = ?', [supplierId]);
      const res = await fetch(`${baseUrl}/api/v1/listings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${supplierJwt}`
        },
        body: JSON.stringify({
          supplier_sku_id: pubSku2.id,
          available_stock: '60.00',
          base_unit_price: '-50.00',
          supplier_min_qty: '5.00',
          buyer_min_qty: '2.00'
        })
      });
      const body = await res.json();
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(body.error?.code, 'INVALID_COMMERCIAL_AMOUNT');
      const [[after]] = await db.query('SELECT COUNT(*) AS cnt FROM supplier_listings WHERE supplier_id = ?', [supplierId]);
      assert.equal(after.cnt, before.cnt);
    });

    // -------------------------------------------------------------------------
    // R2-C: Listing status changes and error observability
    // -------------------------------------------------------------------------
    console.log('\n--- R2-C: Listing Status Changes & Error Observability ---');

    await test('R2-C1: ACTIVE -> PAUSED -> ACTIVE transitions succeed on isolated fixture', async () => {
      const resPause = mockRes();
      await listingController.updateListingStatus({
        params: { id: String(listingId) },
        user: { id: supplierId, role: 'SUPPLIER' },
        body: { status: 'PAUSED' }
      }, resPause);
      assert.equal(resPause.statusCode, 200);
      assert.equal(resPause.body.data.status, 'PAUSED');

      const resActive = mockRes();
      await listingController.updateListingStatus({
        params: { id: String(listingId) },
        user: { id: supplierId, role: 'SUPPLIER' },
        body: { status: 'ACTIVE' }
      }, resActive);
      assert.equal(resActive.statusCode, 200);
      assert.equal(resActive.body.data.status, 'ACTIVE');
    });

    await test('R2-C2: Preserves err.status (not only err.statusCode) 4xx domain errors', async () => {
      const origMutate = listingMutationService.mutate;
      listingMutationService.mutate = async () => {
        const e = new Error('Plan family limit reached.');
        e.status = 403;
        e.code = 'FAMILY_QUOTA_EXCEEDED';
        throw e;
      };
      try {
        const res = mockRes();
        await listingController.updateListingStatus({
          params: { id: String(listingId) },
          user: { id: supplierId, role: 'SUPPLIER' },
          body: { status: 'ACTIVE' }
        }, res);
        assert.equal(res.statusCode, 403);
        assert.equal(res.body.error.code, 'FAMILY_QUOTA_EXCEEDED');
      } finally {
        listingMutationService.mutate = origMutate;
      }
    });

    await test('R2-C3: Unexpected SQL error logs server-side and returns sanitized 500', async () => {
      const origMutate = listingMutationService.mutate;
      const origErr = console.error;
      let loggedArgs = null;
      console.error = (...args) => { loggedArgs = args; };
      listingMutationService.mutate = async () => {
        const e = new Error('Deadlock found when trying to get lock');
        e.code = 'ER_LOCK_DEADLOCK';
        e.errno = 1213;
        throw e;
      };
      try {
        const res = mockRes();
        await listingController.updateListingStatus({
          params: { id: String(listingId) },
          user: { id: supplierId, role: 'SUPPLIER' },
          body: { status: 'PAUSED' }
        }, res);
        assert.equal(res.statusCode, 500);
        assert.equal(res.body.error.message, 'Failed to update listing status');
        assert.ok(loggedArgs && String(loggedArgs[0]).includes('updateListingStatus'));
      } finally {
        listingMutationService.mutate = origMutate;
        console.error = origErr;
      }
    });

    // -------------------------------------------------------------------------
    // R2-D: Regular Pool publishing and retry idempotency
    // -------------------------------------------------------------------------
    console.log('\n--- R2-D: Regular Pool Publishing & Retry Idempotency ---');

    // Insert isolated DRAFT regular pool with past expires_at
    const [[baseProd]] = await db.query('SELECT product_id FROM product_specifications WHERE id = ?', [publishedSkuMax.linked_spec_id]);
    const pastClose = new Date(Date.now() - 3600 * 1000);
    const pastDelivery = new Date(pastClose.getTime() + 48 * 3600 * 1000);
    const [pRes] = await db.query(
      `INSERT INTO pools (
        pool_code, supplier_id, product_id, product_spec_id, supplier_product_id, supplier_sku_id, supplier_listing_id,
        current_qty, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, purchase_increment,
        current_price_per_unit, status, expires_at, scheduled_close_at, promised_delivery_at,
        delivery_type, coverage_policy, delivery_fee_policy, fulfilment_lead_time_days, cancellation_cutoff_hours, is_terms_locked
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 50, 80, 20, 5, 'bag', 1, 4800.00, 'DRAFT', ?, ?, ?, 'DOORSTEP', 'EXPLICIT_CLUSTERS', 'INCLUDED_IN_PRICE', 2, 12, 0)`,
      [`PL-R2-${String(uniq).slice(-6)}`, supplierId, baseProd.product_id, publishedSkuMax.linked_spec_id, prod.id, publishedSkuMax.id, listingId, pastClose, pastClose, pastDelivery]
    );
    const poolId = pRes.insertId;
    created.pools.push(poolId);
    await db.query(
      `INSERT INTO pool_price_tiers (pool_id, min_qty, max_qty, price_per_unit, pricing_unit) VALUES (?, 20, 80, 4800.00, 'bag')`,
      [poolId]
    );
    const [[cluster]] = await db.query('SELECT id FROM geographic_clusters ORDER BY id ASC LIMIT 1');
    if (cluster) {
      await db.query('INSERT INTO pool_delivery_clusters (pool_id, cluster_id) VALUES (?, ?)', [poolId, cluster.id]);
    }

    await test('R2-D1: Expired draft pool returns 400 POOL_EXPIRED', async () => {
      const res = mockRes();
      await poolController.publishPool({ params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} }, res);
      assert.equal(res.statusCode, 400, JSON.stringify(res.body));
      assert.equal(res.body.error.code, 'POOL_EXPIRED');
    });

    await test('R2-D2: Entitlement 403/409 inside publishPool propagates as 4xx instead of generic 500', async () => {
      // Update draft expiry to future
      const futureClose = new Date(Date.now() + 72 * 3600 * 1000);
      const futureDelivery = new Date(futureClose.getTime() + 48 * 3600 * 1000);
      await db.query('UPDATE pools SET expires_at = ?, scheduled_close_at = ?, promised_delivery_at = ? WHERE id = ?', [futureClose, futureClose, futureDelivery, poolId]);

      const origAssert = subscriptionEntitlementService.assertCanPublishInFamily;
      subscriptionEntitlementService.assertCanPublishInFamily = async () => {
        const e = new Error('Active family quota exceeded for plan.');
        e.statusCode = 403;
        e.code = 'FAMILY_QUOTA_EXCEEDED';
        throw e;
      };
      try {
        const res = mockRes();
        await poolController.publishPool({ params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} }, res);
        assert.equal(res.statusCode, 403, JSON.stringify(res.body));
        assert.equal(res.body.error.code, 'FAMILY_QUOTA_EXCEEDED');
      } finally {
        subscriptionEntitlementService.assertCanPublishInFamily = origAssert;
      }
    });

    await test('R2-D3: Edited future-expiry draft publishes cleanly (200) and locks terms', async () => {
      const res = mockRes();
      await poolController.publishPool({ params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} }, res);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
      const [[pRow]] = await db.query('SELECT status, is_terms_locked FROM pools WHERE id = ?', [poolId]);
      assert.equal(pRow.status, 'ACTIVE');
      assert.equal(Number(pRow.is_terms_locked), 1);
    });

    await test('R2-D4: SupplierPoolsPage clears regularPublishIntents only on definitive 4xx/edit, preserving key on network/5xx', async () => {
      const uiSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'SupplierPoolsPage.jsx'), 'utf8');
      assert.ok(uiSrc.includes('e.response&&e.response.status>=400&&e.response.status<500'), 'Must clear publish key only on 4xx rejection');
      assert.ok(uiSrc.includes("if(edit?.id)delete regularPublishIntents.current['REGULAR:'+edit.id]"), 'Must clear publish key after draft edit save');
    });

    console.log(`\n[R2 GATE SUMMARY] PASSED=${passed} FAILED=${failed}\n`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('[R2 GATE FATAL]', err);
    process.exitCode = 1;
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    // Cleanup ONLY test-created rows in miljor_test_db
    try {
      if (created.users.length) {
        await db.query('DELETE rt FROM user_refresh_tokens rt JOIN user_sessions s ON rt.session_id = s.session_id WHERE s.user_id IN (?)', [created.users]);
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [created.users]);
      }
      if (created.pools.length) {
        await db.query('DELETE FROM system_audit_logs WHERE entity_name = "pools" AND entity_id IN (?)', [created.pools]);
        await db.query('DELETE FROM supplier_inventory_allocations WHERE allocation_type = "REGULAR_POOL" AND reference_id IN (?)', [created.pools]);
        await db.query('DELETE FROM pool_delivery_clusters WHERE pool_id IN (?)', [created.pools]);
        await db.query('DELETE FROM pool_price_tiers WHERE pool_id IN (?)', [created.pools]);
        await db.query('DELETE FROM pools WHERE id IN (?)', [created.pools]);
      }
      if (created.listings.length) {
        await db.query('DELETE FROM supplier_listings WHERE id IN (?)', [created.listings]);
      }
      if (created.skus.length) {
        await db.query('UPDATE supplier_skus SET linked_spec_id = NULL WHERE id IN (?)', [created.skus]);
      }
      if (created.specs.length) {
        await db.query('DELETE FROM product_specifications WHERE id IN (?)', [created.specs]);
      }
      if (created.skus.length) {
        await db.query('DELETE FROM supplier_skus WHERE id IN (?)', [created.skus]);
      }
      if (created.products.length) {
        await db.query('DELETE FROM supplier_products WHERE id IN (?)', [created.products]);
      }
      if (created.users.length) {
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [created.users]);
        await db.query('DELETE FROM users WHERE id IN (?)', [created.users]);
      }
    } catch (cleanErr) {
      console.error('[R2 CLEANUP WARN]', cleanErr.message);
    }
    await db.end();
  }
})();
