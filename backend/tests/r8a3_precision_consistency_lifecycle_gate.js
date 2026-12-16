'use strict';
// =============================================================================
// tests/r8a3_precision_consistency_lifecycle_gate.js
// MilJor Phase R8-A3: Inventory Precision, Unit Consistency & Verification Gate
//
// Strictly targets miljor_test_db. Never mutates miljor_db, supplier_id=50,
// or historical allocation_id=4. Cleans up ONLY rows created by this test run.
// =============================================================================

process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
process.env.TEST_DB_NAME = 'miljor_test_db';
process.env.SAFEPAY_ENV = 'sandbox';
process.env.ALLOW_EXTERNAL_MONEY_MOVEMENT = 'false';

const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const db = require('../src/config/db');
const catalogService = require('../src/services/catalogService');
const listingRepo = require('../src/repositories/supplierListingRepo');
const inventoryAllocationService = require('../src/services/inventoryAllocationService');
const unitConversionService = require('../src/services/unitConversionService');
const poolController = require('../src/controllers/poolController');
const flashPoolService = require('../src/services/flashPoolService');
const procurementCollectiveApprovalService = require('../src/services/procurementCollectiveApprovalService');
const procurementCollectiveOrderService = require('../src/services/procurementCollectiveOrderService');
const fulfillmentService = require('../src/services/fulfillmentService');
const financialSettlementService = require('../src/services/financialSettlementService');
const disputeService = require('../src/services/disputeService');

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
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

(async () => {
  const created = {
    users: [],
    products: [],
    skus: [],
    specs: [],
    listings: [],
    pools: [],
    flashPools: [],
    requests: [],
    groups: [],
    bids: [],
    bidVersions: [],
    orders: [],
    disputes: [],
    allocations: []
  };

  try {
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R8-A3 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const passHash = await bcrypt.hash('R8A3TestPass123!', 10);

    // Create isolated verified supplier, 2 buyers, and 1 admin (never supplier_id=50)
    const [supRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
      [`R8A3 Supplier ${uniq}`, `R8A3 Wholesale ${uniq}`, `r8a3_sup_${uniq}@miljor.test`, `+92311${String(Date.now()).slice(-7)}`, passHash]
    );
    const supplierId = supRes.insertId;
    created.users.push(supplierId);
    assert.notEqual(supplierId, 50, 'Fixture supplier must never be supplier_id=50');
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 50)`,
      [supplierId]
    );

    const [b1Res] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'VERIFIED')`,
      [`R8A3 Buyer1 ${uniq}`, `R8A3 Kitchen1 ${uniq}`, `r8a3_b1_${uniq}@miljor.test`, `+92312${String(Date.now()).slice(-7)}`, passHash]
    );
    const buyer1Id = b1Res.insertId;
    created.users.push(buyer1Id);

    const [b2Res] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'VERIFIED')`,
      [`R8A3 Buyer2 ${uniq}`, `R8A3 Kitchen2 ${uniq}`, `r8a3_b2_${uniq}@miljor.test`, `+92313${String(Date.now()).slice(-7)}`, passHash]
    );
    const buyer2Id = b2Res.insertId;
    created.users.push(buyer2Id);

    const [admRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'ADMIN', 1, 'VERIFIED')`,
      [`R8A3 Admin ${uniq}`, `MilJor Ops ${uniq}`, `r8a3_adm_${uniq}@miljor.test`, `+92314${String(Date.now()).slice(-7)}`, passHash]
    );
    const adminId = admRes.insertId;
    created.users.push(adminId);

    const [[family]] = await db.query(
      `SELECT f.id, f.name, f.category_id FROM catalog_product_families f
       JOIN catalog_categories c ON c.id = f.category_id
       WHERE f.is_active = 1 AND f.approval_status = 'APPROVED'
         AND c.is_active = 1 AND c.approval_status = 'APPROVED'
       ORDER BY f.id ASC LIMIT 1`
    );
    const [[cluster]] = await db.query(`SELECT id, district FROM geographic_clusters WHERE is_active = 1 ORDER BY id ASC LIMIT 1`);
    const [[legacyProduct]] = await db.query(`SELECT id FROM products ORDER BY id ASC LIMIT 1`);
    assert.ok(family && cluster && legacyProduct, 'Reference rows must exist in miljor_test_db');

    const prod = await catalogService.createSupplierProduct(supplierId, {
      family_id: family.id,
      brand: `R8A3B${String(Date.now()).slice(-4)}`,
      variety: `Precision Rice ${uniq}`,
      quality_grade: 'Export Grade',
      is_unbranded: false
    });
    created.products.push(prod.id);

    let seq = 0;
    async function createListing({ pricingUnit = 'sack', packSize = 25, packUnit = 'kg', purchasingUnit = 'sack', stock = 10, minQty = 1 } = {}) {
      seq += 1;
      await new Promise((r) => setTimeout(r, 12));
      let sku = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          sku = await catalogService.createSupplierSku(supplierId, {
            supplier_product_id: prod.id,
            packaging_type: `R8A3 Pack ${seq}`,
            pack_size: packSize,
            pack_unit: packUnit,
            purchasing_unit: purchasingUnit,
            storage_requirements: 'Dry warehouse'
          });
          break;
        } catch (err) {
          if (err.code === 'ER_DUP_ENTRY' && attempt < 4) {
            await new Promise((r) => setTimeout(r, 15));
            continue;
          }
          throw err;
        }
      }
      created.skus.push(sku.id);

      let pubSku = null;
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          pubSku = await catalogService.publishSupplierSku(supplierId, sku.id);
          break;
        } catch (err) {
          if (err.code === 'ER_DUP_ENTRY' && attempt < 4) {
            await new Promise((r) => setTimeout(r, 15));
            continue;
          }
          throw err;
        }
      }
      const [[specRow]] = await db.query(`SELECT * FROM product_specifications WHERE id = ?`, [pubSku.linked_spec_id]);
      created.specs.push(specRow.id);

      const listingId = await listingRepo.create({
        listing_code: `R8A3-${Date.now().toString(36).toUpperCase()}-${seq}`,
        supplier_id: supplierId,
        product_spec_id: specRow.id,
        supplier_product_id: prod.id,
        supplier_sku_id: sku.id,
        available_stock: stock,
        base_unit_price: 7500.00,
        pricing_unit: pricingUnit,
        price_per_base_unit: 300.00,
        currency: 'PKR',
        supplier_min_qty: minQty,
        buyer_min_qty: minQty,
        delivery_zones: ['All Lahore', 'Gulberg'],
        delivery_fee_policy: 'FIXED_FEE',
        fulfilment_lead_time_days: 2,
        status: 'ACTIVE',
        notes: 'R8A3 test listing'
      });
      created.listings.push(listingId);
      return { listingId, sku, specRow };
    }

    // =========================================================================
    // SCOPE A — Exact BigInt Decimal Conversion Precision
    // =========================================================================
    console.log('--- Scope A: Exact-Decimal Unit Conversion ---');

    await test('R8A3-A1: 50 kg / 25 kg/sack = 2.0000 sacks', async () => {
      const res = inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
        quantity: '50',
        sourceUnit: 'kg',
        listing: { pricing_unit: 'sack' },
        spec: { supplier_sku_id: 1, pack_size: 25, pack_unit: 'kg', purchasing_unit: 'sack' }
      });
      assert.equal(res.allocatedQty, '2.0000');
      assert.equal(res.unit, 'sack');
      assert.equal(res.converted, true);
    });

    await test('R8A3-A2: Fractional pack ratios eliminate IEEE-754 drift (0.3/0.1, 0.6/0.2, 3*0.1)', async () => {
      const r1 = inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
        quantity: 0.3,
        sourceUnit: 'kg',
        listing: { pricing_unit: 'pack' },
        spec: { supplier_sku_id: 2, pack_size: 0.1, pack_unit: 'kg', purchasing_unit: 'pack' }
      });
      assert.equal(r1.allocatedQty, '3.0000');
      assert.equal(r1.unit, 'pack');

      const r2 = inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
        quantity: '0.6',
        sourceUnit: 'kg',
        listing: { pricing_unit: 'pack' },
        spec: { supplier_sku_id: 2, pack_size: '0.2', pack_unit: 'kg', purchasing_unit: 'pack' }
      });
      assert.equal(r2.allocatedQty, '3.0000');

      const r3 = inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
        quantity: 3,
        sourceUnit: 'pack',
        listing: { pricing_unit: 'kg' },
        spec: { supplier_sku_id: 2, pack_size: 0.1, pack_unit: 'kg', purchasing_unit: 'pack' }
      });
      assert.equal(r3.allocatedQty, '0.3000');
      assert.equal(r3.unit, 'kg');
    });

    await test('R8A3-A3: Non-exact 1/3, tiny/scientific, neg/zero/NaN/Infinity/invalid pack rejected fail-closed', async () => {
      const pack3 = { supplier_sku_id: 3, pack_size: 3, pack_unit: 'kg', purchasing_unit: 'sack' };
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 1, sourceUnit: 'kg', listing: { pricing_unit: 'sack' }, spec: pack3
        }),
        (e) => e.statusCode === 400 && e.code === 'INVALID_INVENTORY_PRECISION'
      );

      for (const badQty of [0, -5, NaN, Infinity, -Infinity, '1e-7', 1e-7, '1e5', 'abc', null, '']) {
        assert.throws(
          () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
            quantity: badQty, sourceUnit: 'kg', listing: { pricing_unit: 'kg' }, spec: null
          }),
          (e) => e.statusCode === 400 && e.code === 'INVALID_ALLOCATION_QUANTITY'
        );
      }

      // Very small exact decimal exceeding 4 fractional places after conversion (0.01 g -> 0.00001 kg)
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: '0.01', sourceUnit: 'g', listing: { pricing_unit: 'kg' }, spec: null
        }),
        (e) => e.statusCode === 400 && e.code === 'INVALID_INVENTORY_PRECISION'
      );

      // Invalid pack spec (negative / zero / NaN)
      for (const badPack of [0, -25, NaN, Infinity, null]) {
        assert.throws(
          () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
            quantity: 50, sourceUnit: 'kg', listing: { pricing_unit: 'sack' },
            spec: { supplier_sku_id: 3, pack_size: badPack, pack_unit: 'kg', purchasing_unit: 'sack' }
          }),
          (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
        );
      }
    });

    await test('R8A3-A4: kg<->g and L<->mL exact; mass<->volume and unsupported units (ton) rejected', async () => {
      assert.equal(unitConversionService.convertQuantityExact('0.29', 'kg', 'g'), '290.0000');
      assert.equal(unitConversionService.convertQuantityExact('250', 'g', 'kg'), '0.2500');
      assert.equal(unitConversionService.convertQuantityExact('1.5', 'L', 'mL'), '1500.0000');
      assert.equal(unitConversionService.convertQuantityExact('500', 'mL', 'L'), '0.5000');

      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 10, sourceUnit: 'L', listing: { pricing_unit: 'kg' }, spec: null
        }),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 1, sourceUnit: 'ton', listing: { pricing_unit: 'kg' }, spec: null
        }),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
    });

    // =========================================================================
    // SCOPE B — DECIMAL(12,4) Bounds Enforcement Before DB Writes
    // =========================================================================
    console.log('\n--- Scope B: DECIMAL(12,4) Bounds Validation ---');

    await test('R8A3-B1: Validates 99999999.9999 max valid, rejects 100000000.0000, >4 decimals, zero/neg/invalid', async () => {
      assert.equal(inventoryAllocationService.validateAllocationDecimal12_4('99999999.9999'), '99999999.9999');
      assert.equal(inventoryAllocationService.validateAllocationDecimal12_4('0.0001'), '0.0001');

      assert.throws(
        () => inventoryAllocationService.validateAllocationDecimal12_4('100000000.0000'),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_QUANTITY_OUT_OF_RANGE'
      );
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: '100000', sourceUnit: 'kg', listing: { pricing_unit: 'g' }, spec: null
        }),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_QUANTITY_OUT_OF_RANGE'
      );
      assert.throws(
        () => inventoryAllocationService.validateAllocationDecimal12_4('1.00001'),
        (e) => e.statusCode === 400 && e.code === 'INVALID_INVENTORY_PRECISION'
      );
      for (const v of ['0', '0.0000', '-1', 'NaN', Infinity]) {
        assert.throws(
          () => inventoryAllocationService.validateAllocationDecimal12_4(v),
          (e) => e.statusCode === 400 && e.code === 'INVALID_ALLOCATION_QUANTITY'
        );
      }
    });

    await test('R8A3-B2: Live poolController.publishPool rejects DECIMAL(12,4) overflow with 400 and zero DB writes', async () => {
      const { listingId, sku, specRow } = await createListing({ pricingUnit: 'g', packSize: 1, packUnit: 'kg', purchasingUnit: 'kg', stock: 99999999 });
      const [pRes] = await db.query(
        `INSERT INTO pools (
          pool_code, supplier_id, product_id, product_spec_id, supplier_product_id, supplier_sku_id, supplier_listing_id,
          current_qty, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, purchase_increment,
          current_price_per_unit, status, expires_at, scheduled_close_at, promised_delivery_at,
          delivery_type, coverage_policy, delivery_fee_policy, fulfilment_lead_time_days, cancellation_cutoff_hours, is_terms_locked
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 100000.0000, 100000.0000, 1.0000, 1.0000, 'kg', 1, 10.00, 'DRAFT',
                  DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 5 DAY),
                  'DOORSTEP', 'EXPLICIT_CLUSTERS', 'INCLUDED_IN_PRICE', 2, 12, 0)`,
        [`R8A3B-${Date.now().toString(36).toUpperCase()}`, supplierId, legacyProduct.id, specRow.id, prod.id, sku.id, listingId]
      );
      const poolId = pRes.insertId;
      created.pools.push(poolId);
      await db.query(`INSERT INTO pool_delivery_clusters (pool_id, cluster_id) VALUES (?, ?)`, [poolId, cluster.id]);
      await db.query(`INSERT INTO pool_price_tiers (pool_id, min_qty, max_qty, price_per_unit, pricing_unit) VALUES (?, 1.0000, 100000.0000, 10.00, 'kg')`, [poolId]);

      const res = mockRes();
      await poolController.publishPool({ params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} }, res, (e) => { if (e) throw e; });
      assert.equal(res.statusCode, 400);
      assert.equal(res.body?.error?.code, 'ALLOCATION_QUANTITY_OUT_OF_RANGE');

      const [allocs] = await db.query(`SELECT id FROM supplier_inventory_allocations WHERE supplier_listing_id = ?`, [listingId]);
      assert.equal(allocs.length, 0, 'No allocation row may be written on DECIMAL(12,4) overflow');
    });

    // =========================================================================
    // Helper for Collective Group Fixtures (Scopes C1 & D1)
    // =========================================================================
    let grpSeq = 0;
    async function createCollectiveFixture({ listingId, skuId, specId, lineUnit, aggregateQty, buyer1Qty, buyer2Qty, qualified = false }) {
      grpSeq += 1;
      const [reqRes] = await db.query(
        `INSERT INTO procurement_requests
          (buyer_id, request_code, ownership, frequency, award_policy, priority, status, open_to_suppliers,
           delivery_area, required_delivery_date, quote_deadline, join_deadline, idempotency_key, request_hash)
         VALUES (?, ?, 'COLLECTIVE', 'ONE_TIME', 'FULL_BASKET', 'BEST_VALUE', 'OPEN', 1,
                 'Gulberg, Lahore', DATE_ADD(CURDATE(), INTERVAL 5 DAY),
                 DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR), ?, ?)`,
        [buyer1Id, `MJ-R8A3-CG-${uniq}-${grpSeq}`, `r8a3-cg-req-${uniq}-${grpSeq}`, `hash-${uniq}-${grpSeq}`]
      );
      const requestId = reqRes.insertId;
      created.requests.push(requestId);

      const [riRes] = await db.query(
        `INSERT INTO procurement_request_items (request_id, line_number, family_id, quantity, unit, allow_substitutions)
         VALUES (?, 1, ?, ?, ?, 0)`,
        [requestId, family.id, aggregateQty, lineUnit]
      );
      const requestItemId = riRes.insertId;

      const [gRes] = await db.query(
        `INSERT INTO procurement_collective_groups
          (request_id, organizer_buyer_id, visibility, status, minimum_buyers, join_deadline)
         VALUES (?, ?, 'PRIVATE_INVITE', ?, 2, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR))`,
        [requestId, buyer1Id, qualified ? 'QUALIFIED' : 'QUOTING']
      );
      const groupId = gRes.insertId;
      created.groups.push(groupId);

      const pStatus = qualified ? 'LOCKED' : 'JOINED';
      const [p1Res] = await db.query(
        `INSERT INTO procurement_collective_participants (group_id, buyer_id, status) VALUES (?, ?, ?)`,
        [groupId, buyer1Id, pStatus]
      );
      const [p2Res] = await db.query(
        `INSERT INTO procurement_collective_participants (group_id, buyer_id, status) VALUES (?, ?, ?)`,
        [groupId, buyer2Id, pStatus]
      );
      const p1Id = p1Res.insertId;
      const p2Id = p2Res.insertId;

      const [bidRes] = await db.query(
        `INSERT INTO procurement_collective_bids (group_id, supplier_id, status, current_version)
         VALUES (?, ?, 'ACTIVE', 1)`,
        [groupId, supplierId]
      );
      const bidId = bidRes.insertId;
      created.bids.push(bidId);

      const fullSnapshot = {
        coverage: 'FULL_BASKET',
        lines: [{
          request_item_id: requestItemId,
          supplier_listing_id: listingId,
          supplier_sku_id: skuId,
          product_spec_id: specId,
          aggregate_quantity: String(aggregateQty),
          min_aggregate_quantity: '1.0000',
          purchasing_unit: lineUnit,
          unit_price: '300.00'
        }]
      };

      const aggSubtotal = (Number(aggregateQty) * 300).toFixed(2);
      const [bvRes] = await db.query(
        `INSERT INTO procurement_collective_bid_versions
          (bid_id, version_number, valid_until, consent_deadline, min_group_buyers,
           delivery_fee_per_buyer, item_subtotal, full_snapshot, idempotency_key, payload_hash)
         VALUES (?, 1, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR),
                 2, 250.00, ?, ?, ?, ?)`,
        [bidId, aggSubtotal, JSON.stringify(fullSnapshot), `r8a3-bv-${uniq}-${grpSeq}`, `bvhash-${uniq}-${grpSeq}`]
      );
      const bidVersionId = bvRes.insertId;
      created.bidVersions.push(bidVersionId);

      await db.query(
        `INSERT INTO procurement_collective_bid_lines
          (bid_version_id, request_item_id, supplier_listing_id, supplier_sku_id, product_spec_id,
           aggregate_quantity, min_aggregate_quantity, purchasing_unit, unit_price, subtotal, physical_snapshot)
         VALUES (?, ?, ?, ?, ?, ?, 1.0000, ?, 300.00, ?, '{}')`,
        [bidVersionId, requestItemId, listingId, skuId, specId, aggregateQty, lineUnit, aggSubtotal]
      );

      const snap1 = {
        items: [{
          request_item_id: requestItemId,
          supplier_listing_id: listingId,
          quantity: String(buyer1Qty),
          purchasing_unit: lineUnit,
          unit_price: '300.00'
        }]
      };
      const snap2 = {
        items: [{
          request_item_id: requestItemId,
          supplier_listing_id: listingId,
          quantity: String(buyer2Qty),
          purchasing_unit: lineUnit,
          unit_price: '300.00'
        }]
      };

      const sub1 = (Number(buyer1Qty) * 300).toFixed(2);
      const sub2 = (Number(buyer2Qty) * 300).toFixed(2);
      const tot1 = (Number(sub1) + 250 + 100).toFixed(2);
      const tot2 = (Number(sub2) + 250 + 100).toFixed(2);

      await db.query(
        `INSERT INTO procurement_collective_buyer_approvals
          (group_id, participant_id, buyer_id, bid_version_id, status, item_subtotal, delivery_fee,
           buyer_fee_preview, total_preview, consent_snapshot, idempotency_key, request_hash)
         VALUES (?, ?, ?, ?, 'CONSENTED_NOT_PAYABLE', ?, 250.00, 100.00, ?, ?, ?, ?),
                (?, ?, ?, ?, 'CONSENTED_NOT_PAYABLE', ?, 250.00, 100.00, ?, ?, ?, ?)`,
        [
          groupId, p1Id, buyer1Id, bidVersionId, sub1, tot1, JSON.stringify(snap1), `r8a3-ap1-${uniq}-${grpSeq}`, `h1-${uniq}-${grpSeq}`,
          groupId, p2Id, buyer2Id, bidVersionId, sub2, tot2, JSON.stringify(snap2), `r8a3-ap2-${uniq}-${grpSeq}`, `h2-${uniq}-${grpSeq}`
        ]
      );

      if (qualified) {
        await db.query(
          `UPDATE procurement_collective_groups SET qualification_snapshot = ? WHERE id = ?`,
          [JSON.stringify({ group_id: groupId, bid_version_id: bidVersionId, supplier_id: supplierId, orders_created: false }), groupId]
        );
      }

      return { requestId, groupId, bidId, bidVersionId, p1Id, p2Id, snap1, snap2 };
    }

    // =========================================================================
    // SCOPE C1 — Collective Qualification Stock Pre-Check
    // =========================================================================
    console.log('\n--- Scope C1: Collective Qualification Stock Pre-Check ---');

    await test('R8A3-C1: Same-unit & convertible non-canonical qualify (0 allocation writes); incompatible/missing-pack/insufficient fail closed', async () => {
      // 1) Same unit (2 sack on 3 sack listing) -> QUALIFIED, 0 allocations
      const lSame = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 3 });
      const cgSame = await createCollectiveFixture({
        listingId: lSame.listingId, skuId: lSame.sku.id, specId: lSame.specRow.id,
        lineUnit: 'sack', aggregateQty: 2, buyer1Qty: 1, buyer2Qty: 1
      });
      const qSame = await procurementCollectiveApprovalService.qualifyGroup(buyer1Id, cgSame.groupId, cgSame.bidVersionId);
      assert.equal(qSame.is_replay, false);
      assert.equal(qSame.qualification.stock_reserved, false);
      const [sameAllocs] = await db.query(`SELECT id FROM supplier_inventory_allocations WHERE supplier_listing_id = ?`, [lSame.listingId]);
      assert.equal(sameAllocs.length, 0, 'Qualification must not write inventory allocations');

      // 2) Convertible non-canonical unit (50 kg = 2 sack on 3 sack listing) -> QUALIFIED, 0 allocations, snapshots untouched
      const lConv = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 3 });
      const cgConv = await createCollectiveFixture({
        listingId: lConv.listingId, skuId: lConv.sku.id, specId: lConv.specRow.id,
        lineUnit: 'kg', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25
      });
      const qConv = await procurementCollectiveApprovalService.qualifyGroup(buyer1Id, cgConv.groupId, cgConv.bidVersionId);
      assert.equal(qConv.qualification.status, 'QUALIFIED_AWAITING_INDIVIDUAL_PAYMENT');
      const [convAllocs] = await db.query(`SELECT id FROM supplier_inventory_allocations WHERE supplier_listing_id = ?`, [lConv.listingId]);
      assert.equal(convAllocs.length, 0);
      const [apRows] = await db.query(`SELECT consent_snapshot FROM procurement_collective_buyer_approvals WHERE group_id = ?`, [cgConv.groupId]);
      assert.equal(JSON.parse(typeof apRows[0].consent_snapshot === 'string' ? apRows[0].consent_snapshot : JSON.stringify(apRows[0].consent_snapshot)).items[0].quantity, '25');

      // 3) Incompatible unit (L on kg/sack SKU) -> 400 ALLOCATION_UNIT_INCOMPATIBLE
      const cgIncomp = await createCollectiveFixture({
        listingId: lConv.listingId, skuId: lConv.sku.id, specId: lConv.specRow.id,
        lineUnit: 'L', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25
      });
      await assert.rejects(
        () => procurementCollectiveApprovalService.qualifyGroup(buyer1Id, cgIncomp.groupId, cgIncomp.bidVersionId),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );

      // 4) Missing/invalid pack spec -> 400 ALLOCATION_UNIT_INCOMPATIBLE
      const lBadPack = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 10 });
      await db.query(`UPDATE supplier_skus SET pack_size = 0 WHERE id = ?`, [lBadPack.sku.id]);
      const cgBadPack = await createCollectiveFixture({
        listingId: lBadPack.listingId, skuId: lBadPack.sku.id, specId: lBadPack.specRow.id,
        lineUnit: 'kg', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25
      });
      await assert.rejects(
        () => procurementCollectiveApprovalService.qualifyGroup(buyer1Id, cgBadPack.groupId, cgBadPack.bidVersionId),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );

      // 5) Insufficient stock after conversion (100 kg = 4 sack > 3 sack stock) -> 409 GROUP_STOCK_UNAVAILABLE
      const cgLow = await createCollectiveFixture({
        listingId: lConv.listingId, skuId: lConv.sku.id, specId: lConv.specRow.id,
        lineUnit: 'kg', aggregateQty: 100, buyer1Qty: 50, buyer2Qty: 50
      });
      await assert.rejects(
        () => procurementCollectiveApprovalService.qualifyGroup(buyer1Id, cgLow.groupId, cgLow.bidVersionId),
        (e) => e.statusCode === 409 && e.code === 'GROUP_STOCK_UNAVAILABLE'
      );
    });

    // =========================================================================
    // SCOPE C2 — Flash Pool Expiry Allocation Update
    // =========================================================================
    console.log('\n--- Scope C2: Flash Pool Expiry Unit Consistency ---');

    await test('R8A3-C2: Flash expiry preserves canonical listing unit, handles non-canonical SKU unit, is idempotent, leaves unrelated allocations untouched', async () => {
      // Canonical scenario (sack listing, sack SKU, 5 sack offer, 2 sack committed -> expiry keeps 2.0000 sack)
      const lFlash1 = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 10 });
      const [unrelated] = await db.query(
        `INSERT INTO supplier_inventory_allocations (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'ORDER_DIRECT', 888881, 1.0000, 'sack', 'COMMITTED')`,
        [lFlash1.listingId]
      );
      created.allocations.push(unrelated.insertId);

      const futureExpiry = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
      const draft1 = await flashPoolService.createDraft(supplierId, {
        supplier_listing_id: lFlash1.listingId,
        supplier_sku_id: lFlash1.sku.id,
        total_stock: '5.00',
        discounted_unit_price: '7000.00',
        original_unit_price: '7500.00',
        expiry_time: futureExpiry,
        selling_mode: 'MULTI_BUYER',
        min_quantity: '1.00',
        max_quantity_per_buyer: '5.00',
        purchase_increment: '1.00',
        clearance_reason: 'R8A3 canonical expiry test'
      });
      created.flashPools.push(draft1.id);
      await flashPoolService.publish(supplierId, draft1.id);

      // Simulate expiry with 2 sacks committed
      await db.query(
        `UPDATE flash_pools SET expiry_time = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE), committed_stock = 2.00, remaining_stock = 3.00 WHERE id = ?`,
        [draft1.id]
      );
      const exp1 = await flashPoolService.closeExpiredOffer(supplierId, draft1.id);
      assert.equal(exp1.status, 'EXPIRED');
      const [[fa1]] = await db.query(
        `SELECT allocated_qty, unit, status FROM supplier_inventory_allocations WHERE allocation_type = 'FLASH_POOL' AND reference_id = ?`,
        [draft1.id]
      );
      assert.equal(fa1.unit, 'sack');
      assert.equal(Number(fa1.allocated_qty), 2);
      assert.equal(fa1.status, 'COMMITTED');

      // Idempotent replay
      const exp1Replay = await flashPoolService.closeExpiredOffer(supplierId, draft1.id);
      assert.equal(exp1Replay.status, 'EXPIRED');

      // Unrelated allocation untouched
      const [[unrelAfter]] = await db.query(`SELECT allocated_qty, unit, status FROM supplier_inventory_allocations WHERE id = ?`, [unrelated.insertId]);
      assert.equal(Number(unrelAfter.allocated_qty), 1);
      assert.equal(unrelAfter.unit, 'sack');
      assert.equal(unrelAfter.status, 'COMMITTED');

      // Non-canonical listing vs SKU unit scenario (SKU purchasing_unit='kg' pack_size=25 kg/sack, listing.pricing_unit='sack'):
      // 50 kg committed -> expiry normalizes to 2.0000 sack!
      const lFlash2 = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 10 });
      const draft2 = await flashPoolService.createDraft(supplierId, {
        supplier_listing_id: lFlash2.listingId,
        supplier_sku_id: lFlash2.sku.id,
        total_stock: '4.00',
        discounted_unit_price: '7000.00',
        original_unit_price: '7500.00',
        expiry_time: futureExpiry,
        selling_mode: 'MULTI_BUYER',
        min_quantity: '1.00',
        max_quantity_per_buyer: '4.00',
        purchase_increment: '1.00',
        clearance_reason: 'R8A3 non-canonical expiry test'
      });
      created.flashPools.push(draft2.id);
      await flashPoolService.publish(supplierId, draft2.id);
      // Set SKU pack_unit='kg', purchasing_unit='kg' (Wait: convertQuantityExact needs discrete purchasing_unit='sack' -> use kg->g conversion: listing.pricing_unit='kg', sku purchasing_unit='g')
      await db.query(`UPDATE supplier_listings SET pricing_unit = 'kg' WHERE id = ?`, [lFlash2.listingId]);
      await db.query(`UPDATE supplier_skus SET purchasing_unit = 'g' WHERE id = ?`, [lFlash2.sku.id]);
      await db.query(`UPDATE supplier_inventory_allocations SET unit = 'kg' WHERE allocation_type = 'FLASH_POOL' AND reference_id = ?`, [draft2.id]);
      await db.query(
        `UPDATE flash_pools SET expiry_time = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE), total_stock = 500.00, committed_stock = 500.00, remaining_stock = 0.00 WHERE id = ?`,
        [draft2.id]
      );
      const exp2 = await flashPoolService.closeExpiredOffer(supplierId, draft2.id);
      assert.equal(exp2.status, 'EXPIRED');
      const [[fa2]] = await db.query(
        `SELECT allocated_qty, unit, status FROM supplier_inventory_allocations WHERE allocation_type = 'FLASH_POOL' AND reference_id = ?`,
        [draft2.id]
      );
      assert.equal(fa2.unit, 'kg', `Expected canonical unit 'kg', got '${fa2.unit}'`);
      assert.equal(Number(fa2.allocated_qty), 0.5, `Expected 500 g -> 0.5000 kg, got ${fa2.allocated_qty}`);
    });

    // =========================================================================
    // SCOPE D1 — Real procurementCollectiveOrderService.convertQualifiedGroupToOrders
    // =========================================================================
    console.log('\n--- Scope D1: Collective Order Conversion ---');

    await test('R8A3-D1: Real convertQualifiedGroupToOrders normalizes 25kg+25kg -> 1+1 sack, preserves consent snapshots, idempotent replay, rejects insufficient/incompatible cleanly', async () => {
      const lColl = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 3 });
      const cg = await createCollectiveFixture({
        listingId: lColl.listingId, skuId: lColl.sku.id, specId: lColl.specRow.id,
        lineUnit: 'kg', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25, qualified: true
      });

      const convRes = await procurementCollectiveOrderService.convertQualifiedGroupToOrders(
        buyer1Id, cg.groupId, { delivery_addresses: { [buyer1Id]: 'Gulberg III Lahore', [buyer2Id]: 'DHA Phase 5 Lahore' } },
        `r8a3-conv-${uniq}`
      );
      assert.equal(convRes.is_replay, false);
      assert.equal(convRes.total_group_orders, 2);
      for (const o of convRes.orders) created.orders.push(o.order_id);

      const [allocs] = await db.query(
        `SELECT id, reference_id, allocated_qty, unit, status FROM supplier_inventory_allocations
         WHERE supplier_listing_id = ? AND allocation_type = 'ORDER_DIRECT' ORDER BY id ASC`,
        [lColl.listingId]
      );
      assert.equal(allocs.length, 2, 'Expected 2 ORDER_DIRECT allocations (1 per buyer)');
      for (const a of allocs) {
        created.allocations.push(a.id);
        assert.equal(a.unit, 'sack');
        assert.equal(Number(a.allocated_qty), 1);
        assert.equal(a.status, 'PENDING');
      }

      // Verify original consent snapshots untouched (still 25 kg)
      const [snaps] = await db.query(`SELECT consent_snapshot FROM procurement_collective_buyer_approvals WHERE group_id = ?`, [cg.groupId]);
      for (const s of snaps) {
        const parsed = typeof s.consent_snapshot === 'string' ? JSON.parse(s.consent_snapshot) : s.consent_snapshot;
        assert.equal(parsed.items[0].quantity, '25');
        assert.equal(parsed.items[0].purchasing_unit, 'kg');
      }

      // Idempotent replay creates zero duplicate allocations
      const replayRes = await procurementCollectiveOrderService.convertQualifiedGroupToOrders(
        buyer1Id, cg.groupId, {}, `r8a3-conv-${uniq}`
      );
      assert.equal(replayRes.is_replay, true);
      const [allocsAfterReplay] = await db.query(
        `SELECT id FROM supplier_inventory_allocations WHERE supplier_listing_id = ?`, [lColl.listingId]
      );
      assert.equal(allocsAfterReplay.length, 2);

      // Insufficient stock (50 kg = 2 sack needed, only 1 sack remains out of 3) -> 409 SHARED_INVENTORY_EXHAUSTED, 0 new orders/allocs
      const cgLow = await createCollectiveFixture({
        listingId: lColl.listingId, skuId: lColl.sku.id, specId: lColl.specRow.id,
        lineUnit: 'kg', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25, qualified: true
      });
      await assert.rejects(
        () => procurementCollectiveOrderService.convertQualifiedGroupToOrders(buyer1Id, cgLow.groupId, {}, `r8a3-conv-low-${uniq}`),
        (e) => e.statusCode === 409 && e.code === 'SHARED_INVENTORY_EXHAUSTED'
      );
      const [lowOrders] = await db.query(`SELECT id FROM procurement_collective_orders WHERE group_id = ?`, [cgLow.groupId]);
      assert.equal(lowOrders.length, 0);

      // Incompatible unit (L on kg/sack listing) -> 400 ALLOCATION_UNIT_INCOMPATIBLE, 0 partial orders/allocs
      const cgBadUnit = await createCollectiveFixture({
        listingId: lColl.listingId, skuId: lColl.sku.id, specId: lColl.specRow.id,
        lineUnit: 'L', aggregateQty: 50, buyer1Qty: 25, buyer2Qty: 25, qualified: true
      });
      await assert.rejects(
        () => procurementCollectiveOrderService.convertQualifiedGroupToOrders(buyer1Id, cgBadUnit.groupId, {}, `r8a3-conv-bad-${uniq}`),
        (e) => e.statusCode === 400 && e.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
      const [badOrders] = await db.query(`SELECT id FROM procurement_collective_orders WHERE group_id = ?`, [cgBadUnit.groupId]);
      assert.equal(badOrders.length, 0);
    });

    // =========================================================================
    // SCOPE D2 — Real disputeService Resumption Paths
    // =========================================================================
    console.log('\n--- Scope D2: Dispute Resumption Fulfillment Paths ---');

    async function createDisputedOrder({ listingId, orderTag, disputeStatus, remediationStatus = 'NOT_APPLICABLE' }) {
      const [ordRes] = await db.query(
        `INSERT INTO orders
          (order_code, buyer_id, supplier_id, total_qty, unit_price, subtotal_amount,
           delivery_fee, buyer_platform_fee, total_amount, supplier_commission_percent,
           currency, delivery_type, delivery_address, payment_status, order_status,
           fulfillment_status, supplier_delivered_at)
         VALUES (?, ?, ?, 2.0000, 7500.00, 15000.00, 0.00, 0.00, 15000.00, 2.00,
                 'PKR', 'DOORSTEP', 'Lahore Dispute Test', 'PAID', 'DISPUTED', 'EXCEPTION', NOW())`,
        [`R8D-${orderTag}-${String(Date.now()).slice(-5)}`, buyer1Id, supplierId]
      );
      const orderId = ordRes.insertId;
      created.orders.push(orderId);

      const [aRes] = await db.query(
        `INSERT INTO supplier_inventory_allocations
          (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'ORDER_DIRECT', ?, 2.0000, 'sack', 'COMMITTED')`,
        [listingId, orderId]
      );
      created.allocations.push(aRes.insertId);

      const [dRes] = await db.query(
        `INSERT INTO order_disputes
          (dispute_code, order_id, buyer_id, supplier_id, reason, dispute_category, reporting_actor_role,
           status, remediation_status, expected_quantity, reported_quantity, disputed_quantity,
           claimed_amount, currency, description, idempotency_key)
         VALUES (?, ?, ?, ?, 'SHORTAGE_IN_QUANTITY', 'SHORT_QUANTITY', 'BUYER',
                 ?, ?, 2.0000, 1.0000, 1.0000, 7500.00, 'PKR', 'R8A3 test dispute', ?)`,
        [`DSP-${orderTag}-${String(Date.now()).slice(-6)}`, orderId, buyer1Id, supplierId, disputeStatus, remediationStatus, `r8a3-dsp-${orderTag}-${uniq}`]
      );
      created.disputes.push(dRes.insertId);
      return { orderId, allocId: aRes.insertId, disputeId: dRes.insertId };
    }

    await test('R8A3-D2: confirmBuyerRemediationReceipt, recordAdminDecision(resumeFulfillment), and closeDispute transition ONLY target ORDER_DIRECT COMMITTED->FULFILLED', async () => {
      const lDisp = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 20 });
      const [[stockBefore]] = await db.query(`SELECT available_stock FROM supplier_listings WHERE id = ?`, [lDisp.listingId]);

      // Unrelated REGULAR_POOL allocation on same listing (must remain COMMITTED)
      const [poolAlloc] = await db.query(
        `INSERT INTO supplier_inventory_allocations (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'REGULAR_POOL', 777771, 3.0000, 'sack', 'COMMITTED')`,
        [lDisp.listingId]
      );
      created.allocations.push(poolAlloc.insertId);

      // 1) confirmBuyerRemediationReceipt
      const d1 = await createDisputedOrder({ listingId: lDisp.listingId, orderTag: 'REM', disputeStatus: 'SUPPLIER_REMEDIATION_IN_PROGRESS', remediationStatus: 'IN_PROGRESS' });
      const r1 = await disputeService.confirmBuyerRemediationReceipt({
        disputeId: d1.disputeId, actor: { id: buyer1Id, role: 'BUYER' },
        notes: 'Replacement received', idempotencyKey: `r8a3-rem-ok-${uniq}`
      });
      assert.equal(r1.order_resumed, true);
      const [[a1]] = await db.query(`SELECT allocated_qty, unit, status FROM supplier_inventory_allocations WHERE id = ?`, [d1.allocId]);
      assert.equal(a1.status, 'FULFILLED');
      assert.equal(Number(a1.allocated_qty), 2);
      assert.equal(a1.unit, 'sack');

      // 2) recordAdminDecision with resumeFulfillment: true
      const d2 = await createDisputedOrder({ listingId: lDisp.listingId, orderTag: 'ADM', disputeStatus: 'UNDER_ADMIN_REVIEW', remediationStatus: 'NOT_APPLICABLE' });
      const r2 = await disputeService.recordAdminDecision({
        disputeId: d2.disputeId, actor: { id: adminId, role: 'ADMIN' },
        decision: 'BUYER_CLAIM_REJECTED', decisionReason: 'Delivery proof verified by operations team',
        resumeFulfillment: true, idempotencyKey: `r8a3-adm-ok-${uniq}`
      });
      assert.equal(r2.order_resumed, true);
      const [[a2]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE id = ?`, [d2.allocId]);
      assert.equal(a2.status, 'FULFILLED');

      // 3) closeDispute resuming EXCEPTION order (with supplier_delivered_at set) + idempotent replay
      const d3 = await createDisputedOrder({ listingId: lDisp.listingId, orderTag: 'CLS', disputeStatus: 'RESOLUTION_RECORDED', remediationStatus: 'NOT_APPLICABLE' });
      const r3 = await disputeService.closeDispute({
        disputeId: d3.disputeId, actor: { id: adminId, role: 'ADMIN' },
        closureReason: 'Resolved and closing dispute cleanly', idempotencyKey: `r8a3-cls-ok-${uniq}`
      });
      assert.equal(r3.order_resumed, true);
      const [[a3]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE id = ?`, [d3.allocId]);
      assert.equal(a3.status, 'FULFILLED');

      const r3Replay = await disputeService.closeDispute({
        disputeId: d3.disputeId, actor: { id: adminId, role: 'ADMIN' },
        closureReason: 'Resolved and closing dispute cleanly', idempotencyKey: `r8a3-cls-ok-${uniq}`
      });
      assert.equal(r3Replay.is_replay, true);

      // 4) Failed dispute closure (remediation still IN_PROGRESS -> 422) leaves order EXCEPTION and allocation COMMITTED
      const d4 = await createDisputedOrder({ listingId: lDisp.listingId, orderTag: 'FAIL', disputeStatus: 'SUPPLIER_REMEDIATION_IN_PROGRESS', remediationStatus: 'IN_PROGRESS' });
      await assert.rejects(
        () => disputeService.closeDispute({
          disputeId: d4.disputeId, actor: { id: adminId, role: 'ADMIN' },
          closureReason: 'Attempt premature close', idempotencyKey: `r8a3-cls-fail-${uniq}`
        }),
        (e) => e.statusCode === 422 && e.code === 'REMEDIATION_INCOMPLETE'
      );
      const [[a4]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE id = ?`, [d4.allocId]);
      assert.equal(a4.status, 'COMMITTED');

      // Unrelated REGULAR_POOL allocation & listing available_stock untouched
      const [[pAllocAfter]] = await db.query(`SELECT status, allocated_qty FROM supplier_inventory_allocations WHERE id = ?`, [poolAlloc.insertId]);
      assert.equal(pAllocAfter.status, 'COMMITTED');
      assert.equal(Number(pAllocAfter.allocated_qty), 3);
      const [[stockAfter]] = await db.query(`SELECT available_stock FROM supplier_listings WHERE id = ?`, [lDisp.listingId]);
      assert.equal(Number(stockAfter.available_stock), Number(stockBefore.available_stock));
    });

    // =========================================================================
    // SCOPE D3 — Genuine Post-UPDATE Transaction Rollback
    // =========================================================================
    console.log('\n--- Scope D3: Post-UPDATE Transaction Rollback ---');

    await test('R8A3-D3: Failure inside accrueSupplierPayable AFTER UPDATE orders + fulfillOrderDirectAllocations rolls back both cleanly; retry succeeds', async () => {
      const lRoll = await createListing({ pricingUnit: 'sack', packSize: 25, packUnit: 'kg', purchasingUnit: 'sack', stock: 10 });
      const [ordRes] = await db.query(
        `INSERT INTO orders
          (order_code, buyer_id, supplier_id, total_qty, unit_price, subtotal_amount,
           delivery_fee, buyer_platform_fee, total_amount, supplier_commission_percent,
           currency, delivery_type, delivery_address, payment_status, order_status,
           fulfillment_status, supplier_delivered_at)
         VALUES (?, ?, ?, 2.0000, 7500.00, 15000.00, 0.00, 0.00, 15000.00, 2.00,
                 'PKR', 'DOORSTEP', 'Lahore Rollback Test', 'PAID', 'PAID', 'SUPPLIER_DELIVERED', NOW())`,
        [`R8R-${String(Date.now()).slice(-8)}`, buyer1Id, supplierId]
      );
      const orderId = ordRes.insertId;
      created.orders.push(orderId);

      await db.query(
        `INSERT INTO payments (
          payment_code, order_id, reservation_id, buyer_id, amount,
          buyer_fee, payment_method, status, escrow_status,
          transaction_ref, provider_response, paid_at, created_at
        ) VALUES (?, ?, NULL, ?, 15000.00, 0.00, 'CARD', 'PAID', 'HELD_IN_ESCROW', ?, '{}', NOW(), NOW())`,
        [`R8RPAY-${String(Date.now()).slice(-7)}`, orderId, buyer1Id, `r8a3_roll_ref_${uniq}`]
      );

      const [aRes] = await db.query(
        `INSERT INTO supplier_inventory_allocations
          (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'ORDER_DIRECT', ?, 2.0000, 'sack', 'COMMITTED')`,
        [lRoll.listingId, orderId]
      );
      created.allocations.push(aRes.insertId);

      // Stub accrueSupplierPayable to fail AFTER UPDATE orders + fulfillOrderDirectAllocations ran in the TX
      const origAccrue = financialSettlementService.accrueSupplierPayable.bind(financialSettlementService);
      financialSettlementService.accrueSupplierPayable = async () => {
        const err = new Error('Simulated post-UPDATE payable failure');
        err.code = 'SIMULATED_PAYABLE_FAILURE';
        err.statusCode = 500;
        throw err;
      };

      try {
        await assert.rejects(
          () => fulfillmentService.confirmBuyerReceipt({
            orderId, actor: { id: buyer1Id, role: 'BUYER' },
            notes: 'Should roll back', idempotencyKey: `r8a3-roll-1-${uniq}`
          }),
          (e) => e.code === 'SIMULATED_PAYABLE_FAILURE'
        );
      } finally {
        financialSettlementService.accrueSupplierPayable = origAccrue;
      }

      // Verify full rollback: order still SUPPLIER_DELIVERED, allocation still COMMITTED, 0 events, 0 payables
      const [[ordAfterFail]] = await db.query(`SELECT fulfillment_status, order_status FROM orders WHERE id = ?`, [orderId]);
      assert.equal(ordAfterFail.fulfillment_status, 'SUPPLIER_DELIVERED');
      const [[allocAfterFail]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE id = ?`, [aRes.insertId]);
      assert.equal(allocAfterFail.status, 'COMMITTED');
      const [evAfterFail] = await db.query(`SELECT id FROM order_fulfillment_events WHERE order_id = ?`, [orderId]);
      assert.equal(evAfterFail.length, 0);
      const [payAfterFail] = await db.query(`SELECT id FROM supplier_payables WHERE order_id = ?`, [orderId]);
      assert.equal(payAfterFail.length, 0);

      // Subsequent valid retry succeeds cleanly
      const retryRes = await fulfillmentService.confirmBuyerReceipt({
        orderId, actor: { id: buyer1Id, role: 'BUYER' },
        notes: 'Valid retry after rollback', idempotencyKey: `r8a3-roll-2-${uniq}`
      });
      assert.equal(retryRes.fulfillment_status, 'BUYER_CONFIRMED');
      const [[allocAfterRetry]] = await db.query(`SELECT status FROM supplier_inventory_allocations WHERE id = ?`, [aRes.insertId]);
      assert.equal(allocAfterRetry.status, 'FULFILLED');
    });

  } finally {
    // Cleanup ONLY test-created rows in reverse FK order
    try {
      const [[dbCheck]] = await db.query('SELECT DATABASE() AS db_name');
      if (dbCheck?.db_name === 'miljor_test_db') {
        if (created.allocations.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE id IN (?)`, [created.allocations]).catch(() => {});
        }
        if (created.disputes.length) {
          await db.query(`DELETE FROM order_dispute_events WHERE dispute_id IN (?)`, [created.disputes]).catch(() => {});
          await db.query(`DELETE FROM order_disputes WHERE id IN (?)`, [created.disputes]).catch(() => {});
        }
        if (created.orders.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE allocation_type = 'ORDER_DIRECT' AND reference_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM supplier_payables WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM payments WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM order_fulfillment_events WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM procurement_collective_orders WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM orders WHERE id IN (?)`, [created.orders]).catch(() => {});
        }
        if (created.groups.length) {
          await db.query(`DELETE FROM procurement_collective_orders WHERE group_id IN (?)`, [created.groups]).catch(() => {});
          await db.query(`DELETE FROM procurement_collective_buyer_approvals WHERE group_id IN (?)`, [created.groups]).catch(() => {});
        }
        if (created.bidVersions.length) {
          await db.query(`DELETE FROM procurement_collective_bid_lines WHERE bid_version_id IN (?)`, [created.bidVersions]).catch(() => {});
          await db.query(`DELETE FROM procurement_collective_bid_versions WHERE id IN (?)`, [created.bidVersions]).catch(() => {});
        }
        if (created.bids.length) {
          await db.query(`DELETE FROM procurement_collective_bids WHERE id IN (?)`, [created.bids]).catch(() => {});
        }
        if (created.groups.length) {
          await db.query(`DELETE FROM procurement_collective_participants WHERE group_id IN (?)`, [created.groups]).catch(() => {});
          await db.query(`DELETE FROM procurement_collective_groups WHERE id IN (?)`, [created.groups]).catch(() => {});
        }
        if (created.requests.length) {
          await db.query(`DELETE FROM procurement_request_items WHERE request_id IN (?)`, [created.requests]).catch(() => {});
          await db.query(`DELETE FROM procurement_requests WHERE id IN (?)`, [created.requests]).catch(() => {});
        }
        if (created.flashPools.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE allocation_type = 'FLASH_POOL' AND reference_id IN (?)`, [created.flashPools]).catch(() => {});
          await db.query(`DELETE FROM flash_pools WHERE id IN (?)`, [created.flashPools]).catch(() => {});
        }
        if (created.pools.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE allocation_type = 'REGULAR_POOL' AND reference_id IN (?)`, [created.pools]).catch(() => {});
          await db.query(`DELETE FROM pool_price_tiers WHERE pool_id IN (?)`, [created.pools]).catch(() => {});
          await db.query(`DELETE FROM pool_delivery_clusters WHERE pool_id IN (?)`, [created.pools]).catch(() => {});
          await db.query(`DELETE FROM pools WHERE id IN (?)`, [created.pools]).catch(() => {});
        }
        if (created.listings.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE supplier_listing_id IN (?)`, [created.listings]).catch(() => {});
          await db.query(`DELETE FROM supplier_listings WHERE id IN (?)`, [created.listings]).catch(() => {});
        }
        if (created.specs.length) {
          await db.query(`DELETE FROM product_specifications WHERE id IN (?)`, [created.specs]).catch(() => {});
        }
        if (created.skus.length) {
          await db.query(`DELETE FROM supplier_skus WHERE id IN (?)`, [created.skus]).catch(() => {});
        }
        if (created.products.length) {
          await db.query(`DELETE FROM supplier_products WHERE id IN (?)`, [created.products]).catch(() => {});
        }
        if (created.users.length) {
          await db.query(`DELETE FROM supplier_profiles WHERE supplier_id IN (?)`, [created.users]).catch(() => {});
          await db.query(`DELETE FROM users WHERE id IN (?)`, [created.users]).catch(() => {});
        }
      }
    } catch (cleanErr) {
      console.error('Cleanup warning:', cleanErr.message);
    }
    await db.end();
  }

  console.log(`\n[R8-A3 GATE] Summary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
