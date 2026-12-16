'use strict';
// =============================================================================
// tests/r8a_inventory_allocation_lifecycle_gate.js
// MilJor Phase R8-A: Inventory Allocation Unit Normalization & Fulfillment Lifecycle Gate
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
const procurementAwardService = require('../src/services/procurementAwardService');
const flashPoolService = require('../src/services/flashPoolService');
const fulfillmentService = require('../src/services/fulfillmentService');
const poolController = require('../src/controllers/poolController');
const procurementRequestService = require('../src/services/procurementRequestService');
const procurementQuoteService = require('../src/services/procurementQuoteService');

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
    quotes: [],
    awards: [],
    orders: [],
    allocations: []
  };

  try {
    // 1. Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R8-A GATE] Verified isolated database: ${dbRow.db_name}\n`);

    const uniq = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const passHash = await bcrypt.hash('R8ATestPass123!', 10);

    // 2. Create isolated verified supplier & buyer fixtures (never supplier_id=50)
    const [supRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
      [`R8A Supplier ${uniq}`, `R8A Wholesale ${uniq}`, `r8a_sup_${uniq}@miljor.test`, `+92301${String(Date.now()).slice(-7)}`, passHash]
    );
    const supplierId = supRes.insertId;
    created.users.push(supplierId);
    assert.notEqual(supplierId, 50, 'Fixture supplier must never be supplier_id=50');

    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 25)`,
      [supplierId]
    );

    const [buyRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'VERIFIED')`,
      [`R8A Buyer ${uniq}`, `R8A Kitchen ${uniq}`, `r8a_buy_${uniq}@miljor.test`, `+92302${String(Date.now()).slice(-7)}`, passHash]
    );
    const buyerId = buyRes.insertId;
    created.users.push(buyerId);

    // Find an active approved canonical family, delivery cluster, and legacy product
    const [[family]] = await db.query(
      `SELECT f.id, f.name, f.category_id FROM catalog_product_families f
       JOIN catalog_categories c ON c.id = f.category_id
       WHERE f.is_active = 1 AND f.approval_status = 'APPROVED'
         AND c.is_active = 1 AND c.approval_status = 'APPROVED'
       ORDER BY f.id ASC LIMIT 1`
    );
    assert.ok(family, 'Active approved canonical family must exist in miljor_test_db');

    const [[cluster]] = await db.query(
      `SELECT id, district AS name FROM geographic_clusters WHERE is_active = 1 ORDER BY id ASC LIMIT 1`
    );
    assert.ok(cluster, 'Geographic cluster must exist in miljor_test_db');

    const [[legacyProduct]] = await db.query(
      `SELECT id FROM products ORDER BY id ASC LIMIT 1`
    );
    assert.ok(legacyProduct, 'Legacy products row must exist in miljor_test_db');

    // Create isolated supplier product
    const prod = await catalogService.createSupplierProduct(supplierId, {
      family_id: family.id,
      brand: `R8ABrand${String(Date.now()).slice(-4)}`,
      variety: `Basmati Rice ${uniq}`,
      quality_grade: 'Export Grade',
      is_unbranded: false
    });
    created.products.push(prod.id);

    // Helper to create an isolated published 25 kg/sack SKU + spec + ACTIVE listing priced in 'sack'
    let listingSeq = 0;
    async function createSackListing(stockSacks = 10, minQty = 1) {
      listingSeq += 1;
      await new Promise((r) => setTimeout(r, 10));
      const sku = await catalogService.createSupplierSku(supplierId, {
        supplier_product_id: prod.id,
        sku_code: `R8A-${Date.now().toString(36).toUpperCase()}-${listingSeq}`,
        packaging_type: `PP Woven Sack ${listingSeq}`,
        pack_size: 25,
        pack_unit: 'kg',
        purchasing_unit: 'sack',
        storage_requirements: 'Cool dry place'
      });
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
      const [[specRow]] = await db.query(
        `SELECT id, family_id, category_id, supplier_sku_id, pack_size, pack_unit, purchasing_unit
         FROM product_specifications WHERE id = ? LIMIT 1`,
        [pubSku.linked_spec_id]
      );
      assert.ok(specRow, 'Product specification must exist for published SKU');
      created.specs.push(specRow.id);

      const code = `R8A-${Date.now().toString(36).toUpperCase()}-${listingSeq}`;
      const listingId = await listingRepo.create({
        listing_code: code,
        supplier_id: supplierId,
        product_spec_id: specRow.id,
        supplier_product_id: prod.id,
        supplier_sku_id: sku.id,
        available_stock: stockSacks,
        base_unit_price: 7500.00,
        pricing_unit: 'sack',
        price_per_base_unit: 300.00,
        currency: 'PKR',
        supplier_min_qty: minQty,
        buyer_min_qty: minQty,
        delivery_zones: ['All Lahore', 'Gulberg'],
        delivery_fee_policy: 'FIXED_FEE',
        fulfilment_lead_time_days: 2,
        status: 'ACTIVE',
        notes: 'R8A test listing'
      });
      created.listings.push(listingId);
      return { listingId, sku, specRow };
    }

    // Helper to create an open procurement request + supplier quote for a listing in a given unit/qty
    let reqSeq = 0;
    async function createRequestAndQuote({ listingId, qty, unit, unitPrice = 300 }) {
      reqSeq += 1;
      const quoteDeadline = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const deliveryDate = new Date(Date.now() + 3 * 24 * 3600 * 1000).toISOString().slice(0, 10);
      const draftRes = await procurementRequestService.createDraft(
        buyerId,
        {
          ownership: 'SINGLE_BUYER',
          frequency: 'ONE_TIME',
          award_policy: 'FULL_BASKET',
          priority: 'BEST_VALUE',
          open_to_suppliers: true,
          delivery_area: 'Gulberg, Lahore',
          required_delivery_date: deliveryDate,
          quote_deadline: quoteDeadline,
          items: [{
            family_id: family.id,
            quantity: qty,
            unit
          }]
        },
        `r8a-req-draft-${uniq}-${reqSeq}`
      );
      const requestId = draftRes.request.id;
      created.requests.push(requestId);
      const requestItemId = draftRes.request.items[0].id;

      await procurementRequestService.publish(
        buyerId,
        requestId,
        draftRes.request.version_number || 1,
        `r8a-req-pub-${uniq}-${reqSeq}`
      );

      const quoteRes = await procurementQuoteService.submit(
        supplierId,
        requestId,
        {
          delivery_fee: 500,
          delivery_lead_days: 2,
          valid_until: quoteDeadline,
          lines: [{
            request_item_id: requestItemId,
            supplier_listing_id: listingId,
            unit_price: unitPrice,
            quantity: qty
          }]
        },
        `r8a-quote-sub-${uniq}-${reqSeq}`
      );
      created.quotes.push(quoteRes.quote_id);
      return {
        requestId,
        requestItemId,
        quoteId: quoteRes.quote_id,
        versionNumber: quoteRes.version_number || 1
      };
    }

    // =========================================================================
    // R8A-01: ORDER_DIRECT 50 kg on 25 kg/sack listing -> 2.0000 sack allocation
    //         while preserving original buyer/order quantity (50.0000 kg)
    // =========================================================================
    let r8a01Listing = null;
    let r8a01OrderId = null;

    await test('R8A-01: ORDER_DIRECT normalizes 50 kg -> 2.0000 sack and preserves original 50 kg award line', async () => {
      r8a01Listing = await createSackListing(10, 1);
      const { requestId, requestItemId, quoteId, versionNumber } = await createRequestAndQuote({
        listingId: r8a01Listing.listingId,
        qty: 50,
        unit: 'kg',
        unitPrice: 300
      });

      const selections = [{
        request_item_id: requestItemId,
        quote_id: quoteId,
        version_number: versionNumber,
        supplier_sku_id: r8a01Listing.sku.id,
        product_spec_id: r8a01Listing.specRow.id,
        physical_specifications_accepted: true
      }];
      const preview = await procurementAwardService.previewPayable(buyerId, requestId, selections);
      assert.ok(preview.total_payable, 'Award preview must return total_payable');

      const acceptRes = await procurementAwardService.accept(
        buyerId,
        requestId,
        {
          selections,
          accepted_total_payable: preview.total_payable,
          delivery_address: 'Plot 14-B, Gulberg III, Lahore, Pakistan',
          buyer_total_confirmed: true
        },
        `r8a01-accept-${uniq}`
      );
      assert.equal(acceptRes.is_replay, false);
      created.awards.push(acceptRes.award.award_id);
      r8a01OrderId = acceptRes.award.orders[0].order_id;
      created.orders.push(r8a01OrderId);

      const [allocRows] = await db.query(
        `SELECT id, allocated_qty, unit, status
         FROM supplier_inventory_allocations
         WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ?`,
        [r8a01OrderId]
      );
      assert.equal(allocRows.length, 1, 'Expected exactly 1 ORDER_DIRECT allocation');
      created.allocations.push(allocRows[0].id);
      assert.equal(allocRows[0].unit, 'sack', `Expected canonical unit 'sack', got '${allocRows[0].unit}'`);
      assert.equal(Number(allocRows[0].allocated_qty), 2, `Expected 2.0000 sack, got ${allocRows[0].allocated_qty}`);
      assert.equal(allocRows[0].status, 'PENDING');

      // Verify original buyer/order line quantity is untouched (50 kg)
      const [lineRows] = await db.query(
        `SELECT quantity, purchasing_unit FROM procurement_award_lines WHERE award_id = ?`,
        [acceptRes.award.award_id]
      );
      assert.equal(lineRows.length, 1);
      assert.equal(Number(lineRows[0].quantity), 50, 'Original award line quantity must remain 50');
      assert.equal(lineRows[0].purchasing_unit, 'kg', 'Original award line unit must remain kg');
    });

    // =========================================================================
    // R8A-02: Incompatible unit (L on kg/sack SKU) rejected with sanitized 4xx
    // =========================================================================
    await test('R8A-02: Incompatible unit (L on 25 kg/sack SKU) rejected with sanitized 4xx and zero DB writes', async () => {
      const listing = { id: r8a01Listing.listingId, pricing_unit: 'sack' };
      const spec = { supplier_sku_id: r8a01Listing.sku.id, pack_size: 25, pack_unit: 'kg', purchasing_unit: 'sack' };
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 50,
          sourceUnit: 'L',
          listing,
          spec
        }),
        (err) => err.statusCode >= 400 && err.statusCode < 500 && err.code === 'ALLOCATION_UNIT_INCOMPATIBLE' && !/SELECT|INSERT|SQL/i.test(err.message)
      );
    });

    // =========================================================================
    // R8A-03: Missing or ambiguous pack spec rejected with sanitized 4xx
    // =========================================================================
    await test('R8A-03: Missing/invalid pack spec (null/0 pack_size or missing pack_unit) rejected with 4xx', async () => {
      const listing = { id: r8a01Listing.listingId, pricing_unit: 'sack' };
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 50,
          sourceUnit: 'kg',
          listing,
          spec: { supplier_sku_id: r8a01Listing.sku.id, pack_size: null, pack_unit: 'kg', purchasing_unit: 'sack' }
        }),
        (err) => err.statusCode >= 400 && err.statusCode < 500 && err.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 50,
          sourceUnit: 'kg',
          listing,
          spec: { supplier_sku_id: r8a01Listing.sku.id, pack_size: 0, pack_unit: 'kg', purchasing_unit: 'sack' }
        }),
        (err) => err.statusCode >= 400 && err.statusCode < 500 && err.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
      assert.throws(
        () => inventoryAllocationService.normalizeAllocationQuantityToListingUnit({
          quantity: 50,
          sourceUnit: 'kg',
          listing,
          spec: { supplier_sku_id: r8a01Listing.sku.id, pack_size: 25, pack_unit: null, purchasing_unit: 'sack' }
        }),
        (err) => err.statusCode >= 400 && err.statusCode < 500 && err.code === 'ALLOCATION_UNIT_INCOMPATIBLE'
      );
    });

    // =========================================================================
    // R8A-04: REGULAR_POOL & FLASH_POOL allocations written in canonical listing unit
    // =========================================================================
    await test('R8A-04: REGULAR_POOL (50 kg -> 2 sack) and FLASH_POOL (3 sack) write canonical listing unit', async () => {
      const { listingId, sku, specRow } = await createSackListing(15, 1);

      // 1) REGULAR_POOL draft in kg (50 kg = 2 sack) -> publish via poolController.publishPool
      const poolCode = `R8AP-${Date.now().toString(36).toUpperCase()}`;
      const [pRes] = await db.query(
        `INSERT INTO pools (
          pool_code, supplier_id, product_id, product_spec_id, supplier_product_id, supplier_sku_id, supplier_listing_id,
          current_qty, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, purchase_increment,
          current_price_per_unit, status, expires_at, scheduled_close_at, promised_delivery_at,
          delivery_type, coverage_policy, delivery_fee_policy, fulfilment_lead_time_days, cancellation_cutoff_hours, is_terms_locked
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 50.0000, 50.0000, 25.0000, 25.0000, 'kg', 1, 300.00, 'DRAFT',
                  DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 5 DAY),
                  'DOORSTEP', 'EXPLICIT_CLUSTERS', 'INCLUDED_IN_PRICE', 2, 12, 0)`,
        [poolCode, supplierId, legacyProduct.id, specRow.id, prod.id, sku.id, listingId]
      );
      const poolId = pRes.insertId;
      created.pools.push(poolId);
      await db.query(
        `INSERT INTO pool_delivery_clusters (pool_id, cluster_id) VALUES (?, ?)`,
        [poolId, cluster.id]
      );
      await db.query(
        `INSERT INTO pool_price_tiers (pool_id, min_qty, max_qty, price_per_unit, pricing_unit) VALUES (?, 25.0000, 50.0000, 300.00, 'kg')`,
        [poolId]
      );

      const req = { params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} };
      const res = mockRes();
      await poolController.publishPool(req, res, (err) => { if (err) throw err; });
      assert.equal(res.statusCode, 200, `Expected 200 publishing regular pool, got ${res.statusCode}: ${JSON.stringify(res.body)}`);

      const [regAlloc] = await db.query(
        `SELECT id, allocated_qty, unit, status FROM supplier_inventory_allocations
         WHERE allocation_type = 'REGULAR_POOL' AND reference_id = ?`,
        [poolId]
      );
      assert.equal(regAlloc.length, 1);
      created.allocations.push(regAlloc[0].id);
      assert.equal(regAlloc[0].unit, 'sack');
      assert.equal(Number(regAlloc[0].allocated_qty), 2);
      assert.equal(regAlloc[0].status, 'COMMITTED');

      // 2) FLASH_POOL draft (3 sack) -> publish via flashPoolService.publish
      const futureExpiry = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
      const flashDraft = await flashPoolService.createDraft(supplierId, {
        supplier_listing_id: listingId,
        supplier_sku_id: sku.id,
        total_stock: '3.00',
        discounted_unit_price: '7000.00',
        original_unit_price: '7500.00',
        expiry_time: futureExpiry,
        selling_mode: 'MULTI_BUYER',
        min_quantity: '1.00',
        max_quantity_per_buyer: '3.00',
        purchase_increment: '1.00',
        clearance_reason: 'R8A canonical unit verification'
      });
      created.flashPools.push(flashDraft.id);

      const publishedFlash = await flashPoolService.publish(supplierId, flashDraft.id);
      assert.equal(publishedFlash.status, 'ACTIVE');

      const [flashAlloc] = await db.query(
        `SELECT id, allocated_qty, unit, status FROM supplier_inventory_allocations
         WHERE allocation_type = 'FLASH_POOL' AND reference_id = ?`,
        [flashDraft.id]
      );
      assert.equal(flashAlloc.length, 1);
      created.allocations.push(flashAlloc[0].id);
      assert.equal(flashAlloc[0].unit, 'sack');
      assert.equal(Number(flashAlloc[0].allocated_qty), 3);
      assert.equal(flashAlloc[0].status, 'COMMITTED');
    });

    // =========================================================================
    // R8A-05: ORDER_DIRECT fulfillment transitions COMMITTED -> FULFILLED
    //         without releasing stock back to available_stock
    // =========================================================================
    await test('R8A-05: ORDER_DIRECT fulfillment transitions COMMITTED -> FULFILLED atomically without mutating available_stock', async () => {
      assert.ok(r8a01OrderId, 'R8A-01 order must exist');
      const [[listingBefore]] = await db.query(
        `SELECT available_stock FROM supplier_listings WHERE id = ?`,
        [r8a01Listing.listingId]
      );

      // Simulate verified PAID order (with confirmed test payment record) that supplier has delivered
      const [[ordRow]] = await db.query(`SELECT total_amount, buyer_platform_fee FROM orders WHERE id = ?`, [r8a01OrderId]);
      await db.query(
        `INSERT INTO payments (
          payment_code, order_id, reservation_id, buyer_id, amount,
          buyer_fee, payment_method, status, escrow_status,
          transaction_ref, provider_response, paid_at, created_at
        ) VALUES (?, ?, NULL, ?, ?, ?, 'CARD', 'PAID', 'HELD_IN_ESCROW', ?, '{}', NOW(), NOW())`,
        [`R8APAY-${String(Date.now()).slice(-8)}`, r8a01OrderId, buyerId, ordRow.total_amount, ordRow.buyer_platform_fee || 0, `r8a_ref_${uniq}`]
      );
      await db.query(
        `UPDATE orders
         SET payment_status = 'PAID', order_status = 'PAID',
             fulfillment_status = 'SUPPLIER_DELIVERED', supplier_delivered_at = NOW()
         WHERE id = ?`,
        [r8a01OrderId]
      );
      await db.query(
        `UPDATE supplier_inventory_allocations
         SET status = 'COMMITTED'
         WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ? AND status = 'PENDING'`,
        [r8a01OrderId]
      );

      const receipt = await fulfillmentService.confirmBuyerReceipt({
        orderId: r8a01OrderId,
        actor: { id: buyerId, role: 'BUYER' },
        notes: 'Received 50 kg (2 sacks) in good condition',
        idempotencyKey: `r8a05-confirm-${uniq}`
      });
      assert.equal(receipt.is_replay, false);
      assert.equal(receipt.fulfillment_status, 'BUYER_CONFIRMED');

      const [[allocAfter]] = await db.query(
        `SELECT allocated_qty, unit, status FROM supplier_inventory_allocations
         WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ?`,
        [r8a01OrderId]
      );
      assert.equal(allocAfter.status, 'FULFILLED', `Expected FULFILLED, got ${allocAfter.status}`);
      assert.equal(Number(allocAfter.allocated_qty), 2, 'allocated_qty must remain 2.0000');
      assert.equal(allocAfter.unit, 'sack', 'unit must remain sack');

      const [[listingAfter]] = await db.query(
        `SELECT available_stock FROM supplier_listings WHERE id = ?`,
        [r8a01Listing.listingId]
      );
      assert.equal(Number(listingAfter.available_stock), Number(listingBefore.available_stock), 'Fulfillment must not alter available_stock');
    });

    // =========================================================================
    // R8A-06: Idempotent fulfillment confirmation replay
    // =========================================================================
    await test('R8A-06: Idempotent fulfillment replay keeps allocation FULFILLED and affects 0 rows on repeat', async () => {
      const replay = await fulfillmentService.confirmBuyerReceipt({
        orderId: r8a01OrderId,
        actor: { id: buyerId, role: 'BUYER' },
        notes: 'Replay confirmation',
        idempotencyKey: `r8a05-confirm-${uniq}`
      });
      assert.equal(replay.is_replay, true);

      const conn = await db.getConnection();
      try {
        const res = await inventoryAllocationService.fulfillOrderDirectAllocations(conn, r8a01OrderId);
        assert.equal(res.affectedRows, 0, 'Repeat transition on FULFILLED allocation must affect 0 rows');
      } finally {
        conn.release();
      }

      const [[allocAfter]] = await db.query(
        `SELECT status, allocated_qty, unit FROM supplier_inventory_allocations
         WHERE allocation_type = 'ORDER_DIRECT' AND reference_id = ?`,
        [r8a01OrderId]
      );
      assert.equal(allocAfter.status, 'FULFILLED');
      assert.equal(Number(allocAfter.allocated_qty), 2);
      assert.equal(allocAfter.unit, 'sack');
    });

    // =========================================================================
    // R8A-07: Failed fulfillment confirmation does NOT transition allocation
    // =========================================================================
    await test('R8A-07: Failed fulfillment (PREREQUISITE_NOT_MET) leaves ORDER_DIRECT allocation COMMITTED', async () => {
      const { listingId } = await createSackListing(10, 1);
      const orderCode = `R8A7-${String(Date.now()).slice(-8)}`;
      const [ordRes] = await db.query(
        `INSERT INTO orders
          (order_code, buyer_id, supplier_id, total_qty, unit_price,
           subtotal_amount, delivery_fee, buyer_platform_fee, total_amount,
           currency, delivery_type, delivery_address, payment_status, order_status, fulfillment_status)
         VALUES (?, ?, ?, 1.0000, 7500.00, 7500.00, 0.00, 0.00, 7500.00,
                 'PKR', 'DOORSTEP', 'Lahore Test Address', 'PAID', 'PAID', 'DISPATCHED')`,
        [orderCode, buyerId, supplierId]
      );
      const orderId = ordRes.insertId;
      created.orders.push(orderId);

      const [aRes] = await db.query(
        `INSERT INTO supplier_inventory_allocations
          (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'ORDER_DIRECT', ?, 1.0000, 'sack', 'COMMITTED')`,
        [listingId, orderId]
      );
      created.allocations.push(aRes.insertId);

      await assert.rejects(
        () => fulfillmentService.confirmBuyerReceipt({
          orderId,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `r8a07-fail-${uniq}`
        }),
        (err) => err.statusCode === 422 && err.code === 'PREREQUISITE_NOT_MET'
      );

      const [[allocRow]] = await db.query(
        `SELECT status FROM supplier_inventory_allocations WHERE id = ?`,
        [aRes.insertId]
      );
      assert.equal(allocRow.status, 'COMMITTED', 'Failed fulfillment must leave allocation COMMITTED');
    });

    // =========================================================================
    // R8A-08: Concurrent allocation over-allocation guard
    // =========================================================================
    await test('R8A-08: Concurrent ORDER_DIRECT awards competing for 3 sacks (2+2=4 > 3) allow 1 and reject 1 with 409', async () => {
      const { listingId, sku, specRow } = await createSackListing(3, 1);

      const q1 = await createRequestAndQuote({ listingId, qty: 50, unit: 'kg', unitPrice: 300 }); // 2 sacks
      const q2 = await createRequestAndQuote({ listingId, qty: 50, unit: 'kg', unitPrice: 300 }); // 2 sacks

      const sel1 = [{
        request_item_id: q1.requestItemId,
        quote_id: q1.quoteId,
        version_number: q1.versionNumber,
        supplier_sku_id: sku.id,
        product_spec_id: specRow.id,
        physical_specifications_accepted: true
      }];
      const sel2 = [{
        request_item_id: q2.requestItemId,
        quote_id: q2.quoteId,
        version_number: q2.versionNumber,
        supplier_sku_id: sku.id,
        product_spec_id: specRow.id,
        physical_specifications_accepted: true
      }];

      const [prev1, prev2] = await Promise.all([
        procurementAwardService.previewPayable(buyerId, q1.requestId, sel1),
        procurementAwardService.previewPayable(buyerId, q2.requestId, sel2)
      ]);

      const results = await Promise.allSettled([
        procurementAwardService.accept(buyerId, q1.requestId, {
          selections: sel1,
          accepted_total_payable: prev1.total_payable,
          delivery_address: 'Concurrent Test Address 1, Lahore',
          buyer_total_confirmed: true
        }, `r8a08-conc-1-${uniq}`),
        procurementAwardService.accept(buyerId, q2.requestId, {
          selections: sel2,
          accepted_total_payable: prev2.total_payable,
          delivery_address: 'Concurrent Test Address 2, Lahore',
          buyer_total_confirmed: true
        }, `r8a08-conc-2-${uniq}`)
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');

      for (const f of fulfilled) {
        created.awards.push(f.value.award.award_id);
        for (const o of f.value.award.orders) created.orders.push(o.order_id);
      }

      assert.equal(fulfilled.length, 1, `Expected exactly 1 concurrent award to succeed, got ${fulfilled.length}`);
      assert.equal(rejected.length, 1, `Expected exactly 1 concurrent award to fail, got ${rejected.length}`);
      const rejErr = rejected[0].reason;
      const isExpectedContention =
        (rejErr.statusCode === 409 && rejErr.code === 'SHARED_INVENTORY_EXHAUSTED') ||
        rejErr.code === 'ER_LOCK_DEADLOCK';
      assert.ok(isExpectedContention, `Unexpected concurrent rejection: status=${rejErr.statusCode} code=${rejErr.code} msg=${rejErr.message}`);

      const [allocs] = await db.query(
        `SELECT id, allocated_qty, unit FROM supplier_inventory_allocations
         WHERE supplier_listing_id = ? AND status IN ('PENDING', 'COMMITTED')`,
        [listingId]
      );
      for (const a of allocs) created.allocations.push(a.id);
      assert.equal(allocs.length, 1);
      assert.equal(allocs[0].unit, 'sack');
      assert.equal(Number(allocs[0].allocated_qty), 2);
    });

    // =========================================================================
    // R8A-09: Existing fail-closed 409 ALLOCATION_UNIT_MISMATCH gate intact
    // =========================================================================
    await test('R8A-09: poolController.publishPool still fails closed with 409 ALLOCATION_UNIT_MISMATCH on legacy mismatched allocation', async () => {
      const { listingId, sku, specRow } = await createSackListing(10, 1);

      // Insert a synthetic legacy incompatible-unit COMMITTED allocation ('kg' on 'sack' listing)
      const [legacyAlloc] = await db.query(
        `INSERT INTO supplier_inventory_allocations
          (supplier_listing_id, allocation_type, reference_id, allocated_qty, unit, status)
         VALUES (?, 'ORDER_DIRECT', 999999, 50.0000, 'kg', 'COMMITTED')`,
        [listingId]
      );
      created.allocations.push(legacyAlloc.insertId);

      const poolCode = `R8A9-${Date.now().toString(36).toUpperCase()}`;
      const [pRes] = await db.query(
        `INSERT INTO pools (
          pool_code, supplier_id, product_id, product_spec_id, supplier_product_id, supplier_sku_id, supplier_listing_id,
          current_qty, target_qty, max_capacity, supplier_min_qty, buyer_min_qty, pool_unit, purchase_increment,
          current_price_per_unit, status, expires_at, scheduled_close_at, promised_delivery_at,
          delivery_type, coverage_policy, delivery_fee_policy, fulfilment_lead_time_days, cancellation_cutoff_hours, is_terms_locked
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 2.0000, 2.0000, 1.0000, 1.0000, 'sack', 1, 7500.00, 'DRAFT',
                  DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 3 DAY), DATE_ADD(NOW(), INTERVAL 5 DAY),
                  'DOORSTEP', 'EXPLICIT_CLUSTERS', 'INCLUDED_IN_PRICE', 2, 12, 0)`,
        [poolCode, supplierId, legacyProduct.id, specRow.id, prod.id, sku.id, listingId]
      );
      const poolId = pRes.insertId;
      created.pools.push(poolId);
      await db.query(
        `INSERT INTO pool_delivery_clusters (pool_id, cluster_id) VALUES (?, ?)`,
        [poolId, cluster.id]
      );
      await db.query(
        `INSERT INTO pool_price_tiers (pool_id, min_qty, max_qty, price_per_unit, pricing_unit) VALUES (?, 1.0000, 2.0000, 7500.00, 'sack')`,
        [poolId]
      );

      const req = { params: { id: String(poolId) }, user: { id: supplierId, role: 'SUPPLIER' }, body: {} };
      const res = mockRes();
      await poolController.publishPool(req, res, (err) => { if (err) throw err; });

      assert.equal(res.statusCode, 409, `Expected 409 ALLOCATION_UNIT_MISMATCH, got ${res.statusCode}`);
      assert.equal(res.body?.error?.code, 'ALLOCATION_UNIT_MISMATCH');
    });

  } finally {
    // Cleanup ONLY rows created by this test run (reverse FK order)
    try {
      const [[dbCheck]] = await db.query('SELECT DATABASE() AS db_name');
      if (dbCheck?.db_name === 'miljor_test_db') {
        if (created.allocations.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE id IN (?)`, [created.allocations]);
        }
        if (created.orders.length) {
          await db.query(`DELETE FROM supplier_inventory_allocations WHERE allocation_type = 'ORDER_DIRECT' AND reference_id IN (?)`, [created.orders]);
          await db.query(`DELETE FROM supplier_payables WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM payments WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM order_fulfillment_events WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM procurement_award_lines WHERE award_id IN (?)`, [created.awards.length ? created.awards : [-1]]).catch(() => {});
          await db.query(`DELETE FROM procurement_award_orders WHERE order_id IN (?)`, [created.orders]).catch(() => {});
          await db.query(`DELETE FROM orders WHERE id IN (?)`, [created.orders]).catch(() => {});
        }
        if (created.awards.length) {
          await db.query(`DELETE FROM procurement_awards WHERE id IN (?)`, [created.awards]).catch(() => {});
        }
        if (created.quotes.length) {
          await db.query(`DELETE FROM procurement_quote_items WHERE quote_id IN (?)`, [created.quotes]).catch(() => {});
          await db.query(`DELETE FROM procurement_quote_versions WHERE quote_id IN (?)`, [created.quotes]).catch(() => {});
          await db.query(`DELETE FROM procurement_quotes WHERE id IN (?)`, [created.quotes]).catch(() => {});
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

  console.log(`\n[R8-A GATE] Summary: ${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
