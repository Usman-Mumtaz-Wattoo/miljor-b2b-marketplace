'use strict';
// =============================================================================
// tests/r5_ui_business_rule_alignment_gate.js
// MilJor Phase R5: UI & Business Rule Alignment Verification Gate
// Strictly targets miljor_test_db. Never mutates miljor_db or supplier_id=50.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/config/db');
const catalogService = require('../src/services/catalogService');
const catalogController = require('../src/controllers/catalogController');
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
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; }
  };
}

(async () => {
  const created = { users: [], products: [], skus: [] };
  try {
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R5 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    const uniq = Date.now();
    const [uRes] = await db.query(
      `INSERT INTO users (full_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, 'hash_r5_test', 'SUPPLIER', 1, 'VERIFIED')`,
      [`R5 Supplier ${uniq}`, `r5_sup_${uniq}@miljor.test`, `+92331${String(uniq).slice(-7)}`]
    );
    const supplierId = uRes.insertId;
    created.users.push(supplierId);
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'STARTER', 'STARTER_ACTIVE', 4)`,
      [supplierId]
    );

    // -------------------------------------------------------------------------
    // Scope A: Supplier Fee Display Consistency
    // -------------------------------------------------------------------------
    console.log('--- Scope A: Supplier Fee Display Consistency ---');

    await test('R5-A1: Authoritative subscription entitlements enforce Starter 3% (4), Growth 2% (13), Business 1.5% (25)', async () => {
      const [plans] = await db.query('SELECT plan_code, transaction_fee_pct, max_active_families FROM subscription_plans WHERE plan_code IN ("STARTER","GROWTH","BUSINESS")');
      const byCode = Object.fromEntries(plans.map((p) => [p.plan_code, p]));
      assert.equal(Number(byCode.STARTER.transaction_fee_pct), 3);
      assert.equal(Number(byCode.STARTER.max_active_families), 4);
      assert.equal(Number(byCode.GROWTH.transaction_fee_pct), 2);
      assert.equal(Number(byCode.GROWTH.max_active_families), 13);
      assert.equal(Number(byCode.BUSINESS.transaction_fee_pct), 1.5);
      assert.equal(Number(byCode.BUSINESS.max_active_families), 25);

      const ent = await subscriptionEntitlementService.getSupplierEntitlements(supplierId);
      assert.equal(Number(ent.transaction_fee_pct), 3);
      assert.equal(Number(ent.max_allowed_families), 4);
    });

    await test('R5-A2: SupplierProfilePage uses authoritative /supplier/subscription fee and removes 2.5% fallback', async () => {
      const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'SupplierProfilePage.jsx'), 'utf8');
      assert.ok(src.includes("apiClient.get('/supplier/subscription')"), 'Must fetch authoritative entitlements');
      assert.ok(src.includes('resolveSupplierFeeDisplay('), 'Must resolve authoritative transaction_fee_pct via shared helper');
      assert.ok(!src.includes("?? '2.5'"), 'Must not fabricate 2.5% fallback');
      assert.ok(src.includes('`${plan.transaction_fee_pct}% supplier transaction fee`'), 'Must render authoritative plan transaction fee');
    });

    // -------------------------------------------------------------------------
    // Scope B: Supplier Receipt Navigation
    // -------------------------------------------------------------------------
    console.log('\n--- Scope B: Supplier Receipt Navigation ---');

    await test('R5-B1: OrdersPage restricts /payment/return receipt link to Buyers and routes Suppliers to /supplier/payouts', async () => {
      const ordersSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'OrdersPage.jsx'), 'utf8');
      assert.ok(ordersSrc.includes('{!isSupplier ? ('), 'Must branch receipt link by role');
      assert.ok(ordersSrc.includes('to={`/payment/return?order_id=${order.id}`}'), 'Buyer receipt link preserved');
      assert.ok(ordersSrc.includes('to="/supplier/payouts"'), 'Supplier routed to existing settlement page');
      assert.ok(ordersSrc.includes('Awaiting Buyer Payment'), 'Suppliers must not see Buyer checkout/return actions');

      const appSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'App.jsx'), 'utf8');
      assert.ok(appSrc.includes('<Route path="/payment/return" element={<PaymentReturnPage />} />'), 'Payment return callback route preserved');
    });

    // -------------------------------------------------------------------------
    // Scope C: Public Pool Navigation
    // -------------------------------------------------------------------------
    console.log('\n--- Scope C: Public Pool Navigation ---');

    await test('R5-C1: LandingPage navigates directly to public /pools without redirecting unauthenticated users to /login', async () => {
      const landingSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'LandingPage.jsx'), 'utf8');
      assert.ok(landingSrc.includes("onSelect={() => navigate('/pools')}"), 'Pool cards must navigate directly to /pools');
      assert.ok(!landingSrc.includes("navigate('/login', { state: { from: { pathname: '/pools' } } })"), 'No forced /login redirect on public pool cards');
    });

    // -------------------------------------------------------------------------
    // Scope D: Archived Product & Pack-Size Guidance
    // -------------------------------------------------------------------------
    console.log('\n--- Scope D: Archived Product & Pack-Size Guidance ---');

    const [[family]] = await db.query(
      `SELECT f.id FROM catalog_product_families f
       JOIN catalog_categories c ON c.id = f.category_id
       WHERE f.is_active = 1 AND f.approval_status = 'APPROVED'
         AND c.is_active = 1 AND c.approval_status = 'APPROVED'
       ORDER BY f.id ASC LIMIT 1`
    );
    const prod = await catalogService.createSupplierProduct(supplierId, {
      family_id: family.id,
      brand: `R5Brand${String(uniq).slice(-4)}`,
      variety: `R5 Variety ${uniq}`,
      is_unbranded: false
    });
    created.products.push(prod.id);

    const sku = await catalogService.createSupplierSku(supplierId, {
      supplier_product_id: prod.id,
      packaging_type: 'PP Woven Bag',
      pack_size: 25,
      pack_unit: 'kg',
      purchasing_unit: 'bag'
    });
    created.skus.push(sku.id);

    await test('R5-D1: Draft product with draft SKU gives truthful guidance (never suggests archiving to delete)', async () => {
      const res = mockRes();
      await catalogController.deleteSupplierProduct({ params: { id: String(prod.id) }, user: { id: supplierId } }, res);
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.error.code, 'PRODUCT_HAS_SKUS');
      assert.ok(/Delete its draft pack sizes first/i.test(res.body.error.message));
      assert.ok(!/archive its pack sizes first/i.test(res.body.error.message));
    });

    await test('R5-D2: Archived product with archived SKU explains it must remain archived (cannot be permanently deleted)', async () => {
      await db.query("UPDATE supplier_skus SET status = 'ARCHIVED' WHERE id = ?", [sku.id]);
      await db.query("UPDATE supplier_products SET status = 'ARCHIVED' WHERE id = ?", [prod.id]);
      const res = mockRes();
      await catalogController.deleteSupplierProduct({ params: { id: String(prod.id) }, user: { id: supplierId } }, res);
      assert.equal(res.statusCode, 409);
      assert.equal(res.body.error.code, 'PRODUCT_HAS_SKUS');
      assert.ok(/Keep the product archived instead/i.test(res.body.error.message));
    });

    // -------------------------------------------------------------------------
    // Scope E: Public Landing Page Copy
    // -------------------------------------------------------------------------
    console.log('\n--- Scope E: Public Landing Page Copy ---');

    await test('R5-E1: LandingPage contains zero Lahore references and preserves approved tagline', async () => {
      const landingSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'LandingPage.jsx'), 'utf8');
      assert.ok(!/\bLahore\b/i.test(landingSrc), 'Public LandingPage must not mention Lahore');
      assert.ok(landingSrc.includes('Mil Kar Khareedo, Behtar Pao'), 'Approved tagline must be preserved');
    });

    // -------------------------------------------------------------------------
    // Scope F: Product Family Slot Count Clarity
    // -------------------------------------------------------------------------
    console.log('\n--- Scope F: Product Family Slot Count Clarity ---');

    await test('R5-F1: SupplierCatalogPage clarifies distinct-family slot accounting', async () => {
      const catSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'SupplierCatalogPage.jsx'), 'utf8');
      assert.ok(catSrc.includes('distinct families — multiple pack sizes in one family use 1 slot'));
    });

    console.log(`\n[R5 GATE SUMMARY] PASSED=${passed} FAILED=${failed}\n`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('[R5 GATE FATAL]', err);
    process.exitCode = 1;
  } finally {
    try {
      if (created.skus.length) await db.query('DELETE FROM supplier_skus WHERE id IN (?)', [created.skus]);
      if (created.products.length) await db.query('DELETE FROM supplier_products WHERE id IN (?)', [created.products]);
      if (created.users.length) {
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [created.users]);
        await db.query('DELETE FROM users WHERE id IN (?)', [created.users]);
      }
    } catch (e) {
      console.error('[R5 CLEANUP WARN]', e.message);
    }
    await db.end();
  }
})();
