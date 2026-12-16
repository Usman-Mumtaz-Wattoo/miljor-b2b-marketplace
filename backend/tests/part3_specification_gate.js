// =============================================================================
// tests/part3_specification_gate.js
// MilJor Part 3 — Product Specification & Supplier Listing Engine Gate Suite
// Tests 15 required specification, listing, and isolation scenarios
// =============================================================================
process.env.NODE_ENV = 'test';
const assert = require('assert');
const http = require('http');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const app = require('../server');
const unitService = require('../src/services/unitConversionService');
const catalogService = require('../src/services/catalogService');

const JWT_SECRET = process.env.JWT_SECRET || 'miljor_jwt_super_secret_for_local_testing_min_32_bytes_long';
const JWT_ISSUER = 'miljor-api';
const JWT_AUDIENCE = 'miljor-app';

async function runPart3Gate() {
  console.log('🌾 Starting MilJor Part 3 Specification & Listing Gate Suite...\n');

  // 1. Verify Database Isolation
  const [dbRow] = await db.query('SELECT DATABASE() as current_db');
  const activeDb = dbRow[0].current_db;
  console.log(`🔒 Test Suite Environment Verified: Active Database = '${activeDb}'`);
  assert.strictEqual(activeDb, 'miljor_test_db', 'SECURITY VIOLATION: Test suite MUST run strictly against miljor_test_db!');

  // Snapshot development database state before tests
  const [devUsersBefore] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.users');
  const [devProductsBefore] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.products');
  const [devPoolsBefore] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.pools');
  const devSnapshot = {
    users: devUsersBefore[0].cnt,
    products: devProductsBefore[0].cnt,
    pools: devPoolsBefore[0].cnt
  };

  // Start ephemeral HTTP test server
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;

  let passed = 0;
  let total = 0;

  async function test(name, fn) {
    total++;
    try {
      await fn();
      console.log(`✅ [PASS] ${name}`);
      passed++;
    } catch (err) {
      console.error(`❌ [FAIL] ${name}: ${err.message}`);
    }
  }

  // Helper for HTTP requests
  async function api(path, options = {}) {
    const url = `${baseUrl}${path}`;
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const res = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  // Tracking arrays for clean teardown
  const cleanupPoolIds = [];
  const cleanupListingIds = [];
  const cleanupSupplierSkuIds = [];
  const cleanupSupplierProductIds = [];
  const cleanupSpecIds = [];
  const cleanupUserIds = [];

  const testPassword = 'Password123';
  const testPasswordHash = await bcrypt.hash(testPassword, 10);

  async function createTestUser({ email, role, is_verified = 1, verification_status = 'VERIFIED' }) {
    const [res] = await db.query(
      `INSERT INTO users (full_name, email, password_hash, role, is_verified, verification_status, city, area)
       VALUES (?, ?, ?, ?, ?, ?, 'Lahore', 'Gulberg')`,
      [`Test ${role}`, email, testPasswordHash, role, is_verified, verification_status]
    );
    cleanupUserIds.push(res.insertId);
    return res.insertId;
  }

  try {
    // Clean any leftover p3_* fixtures from a prior aborted run in miljor_test_db
    const [staleUsers] = await db.query("SELECT id FROM users WHERE email LIKE 'p3_%@miljor.com'");
    if (staleUsers.length) {
      const sIds = staleUsers.map(u => u.id);
      await db.query(`DELETE FROM supplier_listing_price_history WHERE changed_by IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM supplier_listings WHERE supplier_id IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM pools WHERE supplier_id IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM supplier_skus WHERE supplier_id IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM supplier_products WHERE supplier_id IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM supplier_profiles WHERE supplier_id IN (${sIds.join(',')})`);
      await db.query(`DELETE FROM users WHERE id IN (${sIds.join(',')})`);
    }
    // Seed isolated test users
    const adminId = await createTestUser({ email: 'p3_admin@miljor.com', role: 'SUPER_ADMIN' });
    const verifiedSupp1Id = await createTestUser({ email: 'p3_supp1@miljor.com', role: 'SUPPLIER', is_verified: 1, verification_status: 'VERIFIED' });
    const verifiedSupp2Id = await createTestUser({ email: 'p3_supp2@miljor.com', role: 'SUPPLIER', is_verified: 1, verification_status: 'VERIFIED' });
    const verifiedSupp3Id = await createTestUser({ email: 'p3_supp3@miljor.com', role: 'SUPPLIER', is_verified: 1, verification_status: 'VERIFIED' });
    const unverifiedSuppId = await createTestUser({ email: 'p3_unverified_supp@miljor.com', role: 'SUPPLIER', is_verified: 0, verification_status: 'PENDING_SUPPLIER_VERIFICATION' });
    const buyerId = await createTestUser({ email: 'p3_buyer@miljor.com', role: 'BUYER' });

    // Seed supplier profiles
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_level, verification_status, subscription_plan)
       VALUES (?, 'LEVEL_2_BUSINESS', 'VERIFIED', 'GROWTH'),
              (?, 'LEVEL_2_BUSINESS', 'VERIFIED', 'GROWTH'),
              (?, 'LEVEL_2_BUSINESS', 'VERIFIED', 'GROWTH'),
              (?, 'LEVEL_1_CONTACT', 'PENDING_REVIEW', 'STARTER')`,
      [verifiedSupp1Id, verifiedSupp2Id, verifiedSupp3Id, unverifiedSuppId]
    );

    // Auth tokens
    const adminToken = jwt.sign({ id: adminId, email: 'p3_admin@miljor.com', role: 'SUPER_ADMIN' }, JWT_SECRET, { expiresIn: '1h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
    const supp1Token = jwt.sign({ id: verifiedSupp1Id, email: 'p3_supp1@miljor.com', role: 'SUPPLIER' }, JWT_SECRET, { expiresIn: '1h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
    const supp2Token = jwt.sign({ id: verifiedSupp2Id, email: 'p3_supp2@miljor.com', role: 'SUPPLIER' }, JWT_SECRET, { expiresIn: '1h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
    const unverifiedSuppToken = jwt.sign({ id: unverifiedSuppId, email: 'p3_unverified_supp@miljor.com', role: 'SUPPLIER' }, JWT_SECRET, { expiresIn: '1h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
    const buyerToken = jwt.sign({ id: buyerId, email: 'p3_buyer@miljor.com', role: 'BUYER' }, JWT_SECRET, { expiresIn: '1h', issuer: JWT_ISSUER, audience: JWT_AUDIENCE });

    let createdSpecId = null;
    let createdSku1Id = null;
    let createdListing1Id = null;
    let createdListing2Id = null;
    const specRepo = require('../src/repositories/productSpecificationRepo');

    // ---------------------------------------------------------------------------
    // 1. Exact specification normalization & supplier-owned SKU bridge creation
    // ---------------------------------------------------------------------------
    await test('1. Exact specification creation succeeds with normalized attributes', async () => {
      const uniq1 = Date.now();
      const p = await catalogService.createSupplierProduct(verifiedSupp1Id, {
        family_id: 1,
        brand: `Al-Madina ${uniq1}`,
        variety: `Super Kernel Basmati ${uniq1}`,
        quality_grade: 'Export Grade A',
        is_unbranded: false
      });
      cleanupSupplierProductIds.push(p.id);
      const sku = await catalogService.createSupplierSku(verifiedSupp1Id, {
        supplier_product_id: p.id,
        packaging_type: 'PP Bag',
        pack_size: 25.0,
        pack_unit: 'kg',
        purchasing_unit: 'bag',
        storage_requirements: 'Dry warehouse',
        shelf_life_days: 730
      });
      cleanupSupplierSkuIds.push(sku.id);
      await catalogService.publishSupplierProduct(verifiedSupp1Id, p.id);
      await catalogService.publishSupplierSku(verifiedSupp1Id, sku.id);
      const [[bridge1]] = await db.query('SELECT id, spec_hash FROM product_specifications WHERE supplier_sku_id = ?', [sku.id]);
      assert.ok(bridge1 && bridge1.id);
      createdSpecId = bridge1.id;
      cleanupSpecIds.push(createdSpecId);
      assert.ok(bridge1.spec_hash && bridge1.spec_hash.length === 64);

      // Admin direct global spec creation remains retired (409 SUPPLIER_OWNED_VARIANTS)
      const legacyAdminRes = await api('/api/v1/specifications', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { product_id: 1, brand: 'Legacy', variety: 'Basmati', packaging_type: 'PP Bag', pack_size: 25, pack_unit: 'kg' }
      });
      assert.strictEqual(legacyAdminRes.status, 409);
      assert.strictEqual(legacyAdminRes.data.error.code, 'SUPPLIER_OWNED_VARIANTS');
    });

    // ---------------------------------------------------------------------------
    // 2. Duplicate supplier SKU pack-size under same product is rejected (409)
    // ---------------------------------------------------------------------------
    await test('2. Duplicate specification creation is rejected with 409 Conflict', async () => {
      const uniq2 = Date.now() + 1;
      const pDup = await catalogService.createSupplierProduct(verifiedSupp1Id, {
        family_id: 1,
        brand: `DupBrand ${uniq2}`,
        variety: `Basmati Dup ${uniq2}`,
        is_unbranded: false
      });
      cleanupSupplierProductIds.push(pDup.id);
      const s1 = await catalogService.createSupplierSku(verifiedSupp1Id, {
        supplier_product_id: pDup.id,
        packaging_type: 'PP Bag',
        pack_size: 25.0,
        pack_unit: 'kg',
        purchasing_unit: 'bag'
      });
      cleanupSupplierSkuIds.push(s1.id);
      await assert.rejects(
        () => catalogService.createSupplierSku(verifiedSupp1Id, {
          supplier_product_id: pDup.id,
          packaging_type: '  PP Bag  ',
          pack_size: 25.0,
          pack_unit: 'kg',
          purchasing_unit: 'bag'
        }),
        (err) => err && (err.statusCode === 409 || err.status === 409 || /already exists|duplicate/i.test(err.message))
      );
    });

    // ---------------------------------------------------------------------------
    // 3. Different rice grades are not treated as equivalent
    // ---------------------------------------------------------------------------
    await test('3. Different rice grades are distinct specifications with different hashes', async () => {
      const uniq3 = Date.now() + 2;
      const pB = await catalogService.createSupplierProduct(verifiedSupp1Id, {
        family_id: 1,
        brand: `GradeB ${uniq3}`,
        variety: `Grade B Variety ${uniq3}`,
        quality_grade: 'Grade B Commercial',
        is_unbranded: false
      });
      cleanupSupplierProductIds.push(pB.id);
      const skuB = await catalogService.createSupplierSku(verifiedSupp1Id, {
        supplier_product_id: pB.id,
        packaging_type: 'PP Bag',
        pack_size: 25.0,
        pack_unit: 'kg',
        purchasing_unit: 'bag'
      });
      cleanupSupplierSkuIds.push(skuB.id);
      await catalogService.publishSupplierProduct(verifiedSupp1Id, pB.id);
      await catalogService.publishSupplierSku(verifiedSupp1Id, skuB.id);
      const [[bridgeB]] = await db.query('SELECT id, spec_hash FROM product_specifications WHERE supplier_sku_id = ?', [skuB.id]);
      assert.ok(bridgeB && bridgeB.id);
      cleanupSpecIds.push(bridgeB.id);
      const specA = await specRepo.findById(createdSpecId);
      assert.notStrictEqual(specA.id, bridgeB.id);
      assert.notStrictEqual(specA.spec_hash, bridgeB.spec_hash);
    });

    // ---------------------------------------------------------------------------
    // 4. 16L and 16kg products are not merged (unit dimension separation)
    // ---------------------------------------------------------------------------
    await test('4. Mass (kg) and Volume (L) are strictly dimensionally separated', async () => {
      // 1. Service-level physical dimension separation
      assert.strictEqual(unitService.areUnitsCompatible('kg', 'L'), false);
      assert.strictEqual(unitService.areUnitsCompatible('16L', '16kg'), false);

      assert.throws(() => {
        unitService.convertQuantity(16, 'L', 'kg');
      }, /Incompatible unit dimensions/);

      assert.throws(() => {
        unitService.convertQuantity(16, 'kg', 'L');
      }, /Incompatible unit dimensions/);

      // 2. Compatible conversion works
      assert.strictEqual(unitService.convertQuantity(1, 'kg', 'g'), 1000);
      assert.strictEqual(unitService.convertQuantity(16, 'L', 'mL'), 16000);
    });

    // ---------------------------------------------------------------------------
    // 5. Two suppliers can publish separate offers using supplier-owned physical SKUs
    // ---------------------------------------------------------------------------
    await test('5. Two verified suppliers can publish separate offers using supplier-owned physical SKUs', async () => {
      const uniq = Date.now();
      const p1 = await catalogService.createSupplierProduct(verifiedSupp1Id, {
        family_id: 1,
        brand: `P3Brand1_${uniq}`,
        variety: 'Super Kernel Basmati',
        is_unbranded: false
      });
      cleanupSupplierProductIds.push(p1.id);
      const sku1 = await catalogService.createSupplierSku(verifiedSupp1Id, {
        supplier_product_id: p1.id,
        packaging_type: 'PP Woven Bag',
        pack_size: 25,
        pack_unit: 'kg',
        purchasing_unit: 'bag'
      });
      cleanupSupplierSkuIds.push(sku1.id);
      await catalogService.publishSupplierProduct(verifiedSupp1Id, p1.id);
      const pubSku1 = await catalogService.publishSupplierSku(verifiedSupp1Id, sku1.id);
      if (pubSku1?.product_spec_id) cleanupSpecIds.push(pubSku1.product_spec_id);
      createdSku1Id = sku1.id;

      const res1 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          supplier_sku_id: sku1.id,
          available_stock: 500,
          base_unit_price: 5200.0,
          supplier_min_qty: 20,
          buyer_min_qty: 1,
          delivery_zones: ['Gulberg', 'Model Town'],
          fulfilment_lead_time_days: 1
        }
      });

      assert.strictEqual(res1.status, 201, JSON.stringify(res1.data));
      createdListing1Id = res1.data.data.listing.id;
      cleanupListingIds.push(createdListing1Id);

      const p2 = await catalogService.createSupplierProduct(verifiedSupp2Id, {
        family_id: 1,
        brand: `P3Brand2_${uniq}`,
        variety: `Kainat 1121 Steam ${uniq}`,
        is_unbranded: false
      });
      cleanupSupplierProductIds.push(p2.id);
      const sku2 = await catalogService.createSupplierSku(verifiedSupp2Id, {
        supplier_product_id: p2.id,
        packaging_type: 'PP Woven Bag',
        pack_size: 25,
        pack_unit: 'kg',
        purchasing_unit: 'bag'
      });
      cleanupSupplierSkuIds.push(sku2.id);
      await catalogService.publishSupplierProduct(verifiedSupp2Id, p2.id);
      const pubSku2 = await catalogService.publishSupplierSku(verifiedSupp2Id, sku2.id);
      if (pubSku2?.product_spec_id) cleanupSpecIds.push(pubSku2.product_spec_id);

      const res2 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp2Token}` },
        body: {
          supplier_sku_id: sku2.id,
          available_stock: 250,
          base_unit_price: 5100.0,
          supplier_min_qty: 10,
          buyer_min_qty: 2,
          delivery_zones: ['Gulberg'],
          delivery_fee_policy: 'FLAT_500_PER_DELIVERY',
          fulfilment_lead_time_days: 2
        }
      });

      assert.strictEqual(res2.status, 201, JSON.stringify(res2.data));
      createdListing2Id = res2.data.data.listing.id;
      cleanupListingIds.push(createdListing2Id);

      // Out-of-stock listing must NEVER appear in public buyer catalog
      const oosRes = await db.query(
        `INSERT INTO supplier_listings (listing_code, supplier_id, product_spec_id, available_stock, base_unit_price, pricing_unit, price_per_base_unit, delivery_zones, status)
         VALUES (?, ?, ?, 0.00, 4900.00, 'bag', 196.0000, '["Gulberg"]', 'ACTIVE')`,
        [`LST-OOS-${uniq}`, verifiedSupp3Id, createdSpecId]
      );
      const oosId = oosRes[0].insertId;
      cleanupListingIds.push(oosId);

      const listRes = await api('/api/v1/listings');
      assert.strictEqual(listRes.status, 200);
      const ids = (listRes.data.data?.listings || []).map(l => l.id);
      assert.ok(ids.includes(createdListing1Id), 'Active Listing 1 must appear');
      assert.ok(ids.includes(createdListing2Id), 'Active Listing 2 must appear');
      assert.ok(!ids.includes(oosId), 'Out-of-stock offer must be excluded!');
    });

    // ---------------------------------------------------------------------------
    // 6. Supplier cannot edit another supplier's listing (ownership check)
    // ---------------------------------------------------------------------------
    await test('6. Supplier 2 cannot edit Supplier 1 listing (403 Forbidden)', async () => {
      const res = await api(`/api/v1/listings/${createdListing1Id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${supp2Token}` }, // Supp 2 attempting to modify Supp 1
        body: {
          base_unit_price: 3000.0
        }
      });

      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.data.error.code, 'FORBIDDEN');
    });

    // ---------------------------------------------------------------------------
    // 7. Unverified supplier cannot publish listings
    // ---------------------------------------------------------------------------
    await test('7. Unverified supplier cannot publish listing (403 SUPPLIER_NOT_VERIFIED)', async () => {
      const res = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${unverifiedSuppToken}` },
        body: {
          product_spec_id: createdSpecId,
          available_stock: 100,
          base_unit_price: 5000.0,
          supplier_min_qty: 10,
          buyer_min_qty: 1
        }
      });

      assert.strictEqual(res.status, 403);
      assert.strictEqual(res.data.error.code, 'SUPPLIER_NOT_VERIFIED');
    });

    // ---------------------------------------------------------------------------
    // 8. Minimum quantity validation
    // ---------------------------------------------------------------------------
    await test('8. Minimum quantity validation rejects zero, negative, or invalid quantities', async () => {
      const res1 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          supplier_sku_id: createdSku1Id,
          available_stock: 100,
          base_unit_price: 4500.0,
          supplier_min_qty: 0, // Invalid: 0
          buyer_min_qty: 1
        }
      });
      assert.strictEqual(res1.status, 400);

      const res2 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          supplier_sku_id: createdSku1Id,
          available_stock: -5, // Invalid: negative stock
          base_unit_price: 4500.0,
          supplier_min_qty: 10,
          buyer_min_qty: 1
        }
      });
      assert.strictEqual(res2.status, 400);
      assert.ok(['INVALID_STOCK', 'INVALID_COMMERCIAL_AMOUNT'].includes(res2.data.error.code));
    });

    // ---------------------------------------------------------------------------
    // 9. Negative/zero price rejection
    // ---------------------------------------------------------------------------
    await test('9. Negative or zero price is rejected with 400 INVALID_PRICE', async () => {
      const res1 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          supplier_sku_id: createdSku1Id,
          available_stock: 100,
          base_unit_price: 0.0,
          supplier_min_qty: 10,
          buyer_min_qty: 1
        }
      });
      assert.strictEqual(res1.status, 400);
      assert.ok(['INVALID_PRICE', 'INVALID_COMMERCIAL_AMOUNT'].includes(res1.data.error.code));

      const res2 = await api('/api/v1/listings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          supplier_sku_id: createdSku1Id,
          available_stock: 100,
          base_unit_price: -450.0,
          supplier_min_qty: 10,
          buyer_min_qty: 1
        }
      });
      assert.strictEqual(res2.status, 400);
      assert.ok(['INVALID_PRICE', 'INVALID_COMMERCIAL_AMOUNT'].includes(res2.data.error.code));
    });

    // ---------------------------------------------------------------------------
    // 10. Search returns matching specifications
    // ---------------------------------------------------------------------------
    await test('10. Search and filter returns exact matching specifications', async () => {
      // Search by keyword "Sella"
      const res1 = await api('/api/v1/specifications?search=Sella');
      assert.strictEqual(res1.status, 200);
      assert.ok(res1.data.data.specifications.length > 0);
      assert.ok(res1.data.data.specifications.every(s => s.title.includes('Sella') || s.processing_method.includes('Sella')));

      // Filter by category "Oils & Fats"
      const res2 = await api('/api/v1/specifications?category=Oils%20%26%20Fats');
      assert.strictEqual(res2.status, 200);
      assert.ok(res2.data.data.specifications.every(s => s.product_category === 'Oils & Fats'));

      // Filter by pack_size and unit
      const res3 = await api('/api/v1/specifications?pack_size=16.00&pack_unit=L');
      assert.strictEqual(res3.status, 200);
      assert.strictEqual(res3.data.data.specifications[0].pack_unit, 'L');
      assert.strictEqual(Number(res3.data.data.specifications[0].pack_size), 16);
    });

    // ---------------------------------------------------------------------------
    // 11. Inactive listing is handled correctly
    // ---------------------------------------------------------------------------
    await test('11. Inactive / paused listing is excluded from buyer catalog and comparison', async () => {
      // Pause Listing 2
      const pauseRes = await api(`/api/v1/listings/${createdListing2Id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${supp2Token}` },
        body: { status: 'PAUSED' }
      });
      assert.strictEqual(pauseRes.status, 200);
      assert.strictEqual(pauseRes.data.data.status, 'PAUSED');

      // Now public buyer catalog should include Listing 1 and exclude paused Listing 2
      const listRes = await api('/api/v1/listings');
      assert.strictEqual(listRes.status, 200);
      const ids = (listRes.data.data?.listings || []).map(l => l.id);
      assert.ok(ids.includes(createdListing1Id), 'Active Listing 1 must remain visible');
      assert.ok(!ids.includes(createdListing2Id), 'Paused Listing 2 must be excluded');

      // Reactivate Listing 2
      const resumeRes = await api(`/api/v1/listings/${createdListing2Id}/status`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${supp2Token}` },
        body: { status: 'ACTIVE' }
      });
      assert.strictEqual(resumeRes.status, 200);
    });

    // ---------------------------------------------------------------------------
    // 12. Existing Regular Pool product relationships remain valid
    // ---------------------------------------------------------------------------
    await test('12. Historical Regular Pools retain original product references and have unassigned product_spec_id', async () => {
      // Verify additive product_spec_id column exists on pools
      const [poolCols] = await db.query(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'pools' AND COLUMN_NAME = 'product_spec_id'"
      );
      assert.strictEqual(poolCols.length, 1, 'pools table must have additive product_spec_id column');

      // Create an isolated historical Regular Pool fixture (product_id=1, product_spec_id=NULL)
      const histCode = `MJ-H-${String(Date.now()).slice(-6)}`;
      const [insPool] = await db.query(
        `INSERT INTO pools (pool_code, supplier_id, product_id, product_spec_id, current_qty, target_qty, supplier_min_qty, buyer_min_qty, current_price_per_unit, status, expires_at)
         VALUES (?, ?, 1, NULL, 0, 50, 20, 5, 5200.00, 'ACTIVE', DATE_ADD(NOW(), INTERVAL 7 DAY))`,
        [histCode, verifiedSupp1Id]
      );
      const histPoolId = insPool.insertId;
      cleanupPoolIds.push(histPoolId);

      const res = await api(`/api/v1/pools/${histPoolId}`);
      assert.strictEqual(res.status, 200, JSON.stringify(res.data));
      const poolApi = res.data.data.pool;
      assert.strictEqual(Number(poolApi.product_id), 1);
      assert.strictEqual(poolApi.pool_code, histCode);

      const [[poolRow]] = await db.query('SELECT id, product_id, product_spec_id FROM pools WHERE id = ?', [histPoolId]);
      assert.strictEqual(Number(poolRow.product_id), 1);
      assert.strictEqual(poolRow.product_spec_id, null, 'Historical pool product_spec_id must remain null');
    });

    // ---------------------------------------------------------------------------
    // 13. Price change recording test (price history)
    // ---------------------------------------------------------------------------
    await test('13. Updating listing price automatically writes to price history audit log', async () => {
      const updateRes = await api(`/api/v1/listings/${createdListing1Id}`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${supp1Token}` },
        body: {
          base_unit_price: 5350.0,
          price_change_reason: 'Mandi price increased'
        }
      });
      assert.strictEqual(updateRes.status, 200);

      // Check price history (supplier-private endpoint)
      const histRes = await api(`/api/v1/listings/${createdListing1Id}/price-history`, {
        headers: { Authorization: `Bearer ${supp1Token}` }
      });
      assert.strictEqual(histRes.status, 200);
      assert.ok(histRes.data.data.history.length > 0);
      assert.strictEqual(Number(histRes.data.data.history[0].previous_price), 5200.0);
      assert.strictEqual(Number(histRes.data.data.history[0].new_price), 5350.0);
      assert.strictEqual(histRes.data.data.history[0].change_reason, 'Mandi price increased');
    });

    // ---------------------------------------------------------------------------
    // 14. 8 Representative Catalog Specifications Verified
    // ---------------------------------------------------------------------------
    await test('14. All 8 representative catalog specifications are present in database', async () => {
      const [rows] = await db.query('SELECT spec_code, title, pack_size, pack_unit FROM product_specifications ORDER BY id ASC');
      assert.ok(rows.length >= 8, 'At least 8 specifications must exist');

      const titles = rows.map(r => r.title);
      assert.ok(titles.some(t => t.includes('Super Kernel Basmati Old Crop Sella')), 'Super Kernel Old Crop Sella missing');
      assert.ok(titles.some(t => t.includes('Super Kernel Steam New Crop')), 'Super Kernel Steam New Crop missing');
      assert.ok(titles.some(t => t.includes('Kainat 1121 Steam')), 'Kainat 1121 Steam missing');
      assert.ok(titles.some(t => t.includes('PK-386 Non-Basmati')), 'PK-386 missing');
      assert.ok(titles.some(t => t.includes('Commercial Cooking Oil') && t.includes('16L')), 'Commercial Cooking Oil 16L missing');
      assert.ok(titles.some(t => t.includes('Chakki Flour') && t.includes('20kg')), 'Chakki Flour 20kg missing');
      assert.ok(titles.some(t => t.includes('Sugar') && t.includes('50kg')), 'Sugar 50kg missing');
      assert.ok(titles.some(t => t.includes('Chana Dal') && t.includes('25kg')), 'Chana Dal 25kg missing');
    });

    // ---------------------------------------------------------------------------
    // 15. Real development database immutability check
    // ---------------------------------------------------------------------------
    await test('15. Test suite runs in complete isolation and does not modify miljor_db', async () => {
      const [devUsersAfter] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.users');
      const [devProductsAfter] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.products');
      const [devPoolsAfter] = await db.query('SELECT COUNT(*) as cnt FROM miljor_db.pools');

      assert.strictEqual(devSnapshot.users, devUsersAfter[0].cnt, 'miljor_db.users was polluted!');
      assert.strictEqual(devSnapshot.products, devProductsAfter[0].cnt, 'miljor_db.products was polluted!');
      assert.strictEqual(devSnapshot.pools, devPoolsAfter[0].cnt, 'miljor_db.pools was polluted!');
    });

    // ---------------------------------------------------------------------------
    // 16. Invalid listing route IDs rejected with HTTP 400 (never 500 NaN SQL)
    // ---------------------------------------------------------------------------
    await test('16. Invalid listing route IDs (null, non-numeric, zero, negative) return 400 INVALID_ID on PATCH and PUT', async () => {
      for (const badId of ['null', 'abc', '0', '-5']) {
        const patchRes = await api(`/api/v1/listings/${badId}/status`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${supp1Token}` },
          body: { status: 'PAUSED' }
        });
        assert.strictEqual(patchRes.status, 400, `PATCH /listings/${badId}/status expected 400, got ${patchRes.status}`);
        assert.strictEqual(patchRes.data.error.code, 'INVALID_ID');

        const putRes = await api(`/api/v1/listings/${badId}`, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${supp1Token}` },
          body: { base_unit_price: 5300 }
        });
        assert.strictEqual(putRes.status, 400, `PUT /listings/${badId} expected 400, got ${putRes.status}`);
        assert.strictEqual(putRes.data.error.code, 'INVALID_ID');
      }
    });

  } finally {
    // Teardown test fixtures
    console.log('\n🧹 Cleaning up test fixtures from miljor_test_db...');
    if (cleanupPoolIds.length) {
      await db.query(`DELETE FROM pools WHERE id IN (${cleanupPoolIds.join(',')})`);
    }
    if (cleanupListingIds.length) {
      await db.query(`DELETE FROM supplier_listing_price_history WHERE listing_id IN (${cleanupListingIds.join(',')})`);
      await db.query(`DELETE FROM supplier_listings WHERE id IN (${cleanupListingIds.join(',')})`);
    }
    if (cleanupSupplierSkuIds.length) {
      await db.query(`DELETE FROM supplier_skus WHERE id IN (${cleanupSupplierSkuIds.join(',')})`);
    }
    if (cleanupSupplierProductIds.length) {
      await db.query(`DELETE FROM supplier_products WHERE id IN (${cleanupSupplierProductIds.join(',')})`);
    }
    const cleanSpecs = cleanupSpecIds.filter(Boolean);
    if (cleanSpecs.length) {
      await db.query(`DELETE FROM product_specifications WHERE id IN (${cleanSpecs.join(',')})`);
    }
    if (cleanupUserIds.length) {
      await db.query(`DELETE FROM supplier_listing_price_history WHERE changed_by IN (${cleanupUserIds.join(',')})`);
      await db.query(`DELETE FROM supplier_listings WHERE supplier_id IN (${cleanupUserIds.join(',')})`);
      await db.query(`DELETE FROM supplier_profiles WHERE supplier_id IN (${cleanupUserIds.join(',')})`);
      await db.query(`DELETE FROM users WHERE id IN (${cleanupUserIds.join(',')})`);
    }

    server.close();
  }

  console.log(`\n==================================================`);
  console.log(`Part 3 Specification Gate: ${passed}/${total} assertions passed`);
  console.log(`Status: ${passed === total ? 'PASS' : 'FAIL'}`);
  console.log(`==================================================\n`);

  process.exit(passed === total ? 0 : 1);
}

runPart3Gate().catch(err => {
  console.error('Fatal test execution error:', err);
  process.exit(1);
});
