'use strict';
// =============================================================================
// tests/r9ab_pool_progress_and_catalog_delete_gate.js
// MilJor R9-A (PoolProgressService PENDING_DEPOSIT) &
//        R9-B (CatalogController canonical table references)
// Focused regression gate — strictly isolated to miljor_test_db.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'miljor_test_db';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/config/db');
const poolProgressService = require('../src/services/poolProgressService');
const catalogController = require('../src/controllers/catalogController');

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
  const created = {
    reservations: [],
    pools: [],
    specs: [],
    families: [],
    categories: [],
    products: [],
    users: []
  };

  try {
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R9-A / R9-B GATE] Verified isolated database: ${dbRow.db_name}\n`);

    // -------------------------------------------------------------------------
    // Setup isolated fixtures in miljor_test_db for R9-A
    // -------------------------------------------------------------------------
    const uniq = Date.now();

    const [supRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, 'test_hash', 'SUPPLIER', 1, 'VERIFIED')`,
      [`R9A Supplier ${uniq}`, `R9A Traders ${uniq}`, `r9a_sup_${uniq}@miljor.test`, `+92311${String(uniq).slice(-7)}`]
    );
    const supplierId = supRes.insertId;
    created.users.push(supplierId);

    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status) VALUES (?, 'VERIFIED')`,
      [supplierId]
    );

    const [buyRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, 'test_hash', 'BUYER', 1, 'VERIFIED')`,
      [`R9A Buyer ${uniq}`, `R9A Kitchen ${uniq}`, `r9a_buy_${uniq}@miljor.test`, `+92322${String(uniq).slice(-7)}`]
    );
    const buyerId = buyRes.insertId;
    created.users.push(buyerId);

    const [prodRes] = await db.query(
      `INSERT INTO products (title, category, brand, variety, processing_type, grade, pack_size, unit)
       VALUES (?, 'Grains & Rice', 'R9A Brand', 'Super Basmati', 'Steam', 'A', 25.00, 'kg')`,
      [`R9A Basmati ${uniq}`]
    );
    const productId = prodRes.insertId;
    created.products.push(productId);

    const [poolRes] = await db.query(
      `INSERT INTO pools (
         pool_code, supplier_id, product_id, status,
         target_qty, supplier_min_qty, buyer_min_qty, max_capacity,
         current_qty, current_price_per_unit, pool_unit, purchase_increment,
         expires_at
       ) VALUES (?, ?, ?, 'ACTIVE', 60.0000, 50.0000, 5.0000, 100.0000, 0.0000, 300.00, 'kg', 1.0000, DATE_ADD(NOW(), INTERVAL 5 DAY))`,
      [`R9A-${String(uniq).slice(-8)}`, supplierId, productId]
    );
    const poolId = poolRes.insertId;
    created.pools.push(poolId);

    // Insert PENDING_DEPOSIT reservation (qty = 5)
    const shortUniq = String(uniq).slice(-6);
    const [rPend] = await db.query(
      `INSERT INTO reservations (reservation_code, pool_id, buyer_id, quantity, unit_price, total_price, status)
       VALUES (?, ?, ?, 5.0000, 300.00, 1500.00, 'PENDING_DEPOSIT')`,
      [`R9A-P-${shortUniq}`, poolId, buyerId]
    );
    created.reservations.push(rPend.insertId);

    console.log('--- R9-A: PoolProgressService PENDING_DEPOSIT & Fail-Closed Tests ---');

    await test('R9-A.1: PENDING_DEPOSIT is excluded from eligible demand without warning or drift', async () => {
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(' '));
      let snap;
      try {
        snap = await poolProgressService.getPoolSnapshot(poolId);
      } finally {
        console.warn = origWarn;
      }

      assert.ok(snap, 'Snapshot should be returned');
      assert.equal(snap.eligible_quantity, 0, 'PENDING_DEPOSIT must contribute 0 eligible demand');
      assert.equal(snap.current_qty, 0, 'current_qty must remain 0');
      assert.equal(snap.remaining_capacity, 100, 'remaining_capacity must remain 100');
      assert.equal(snap.has_quantity_drift, false, 'Must not flag false quantity drift');
      assert.equal(
        warnings.filter(w => w.includes('PENDING_DEPOSIT') || w.includes('Drift detected')).length,
        0,
        `Unexpected warnings: ${warnings.join(' | ')}`
      );
    });

    await test('R9-A.2: enrichPoolsList and getPoolSnapshot are consistent for PENDING_DEPOSIT-only pool', async () => {
      const [[rawPool]] = await db.query('SELECT * FROM pools WHERE id = ?', [poolId]);
      const [enriched] = await poolProgressService.enrichPoolsList([rawPool]);
      const snap = await poolProgressService.getPoolSnapshot(poolId);

      assert.equal(enriched.eligible_quantity, 0);
      assert.equal(enriched.eligible_quantity, snap.eligible_quantity);
      assert.equal(enriched.remaining_capacity, snap.remaining_capacity);
    });

    await test('R9-A.3: RESERVED, CONFIRMED, PAID count toward demand; CANCELLED, EXPIRED, PENDING_DEPOSIT do not', async () => {
      const extras = [
        ['RESERVED', 10.0],
        ['CONFIRMED', 15.0],
        ['PAID', 20.0],
        ['CANCELLED', 12.0],
        ['EXPIRED', 8.0]
      ];
      let idx = 0;
      for (const [status, qty] of extras) {
        idx++;
        const [bIns] = await db.query(
          `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
           VALUES (?, ?, ?, ?, 'test_hash', 'BUYER', 1, 'VERIFIED')`,
          [`R9A Buyer ${idx} ${uniq}`, `R9A Biz ${idx}`, `r9a_b${idx}_${uniq}@miljor.test`, `+9233${idx}${String(uniq).slice(-7)}`]
        );
        created.users.push(bIns.insertId);
        const [ins] = await db.query(
          `INSERT INTO reservations (reservation_code, pool_id, buyer_id, quantity, unit_price, total_price, status)
           VALUES (?, ?, ?, ?, 300.00, ?, ?)`,
          [`R9A-${idx}-${shortUniq}`, poolId, bIns.insertId, qty, qty * 300, status]
        );
        created.reservations.push(ins.insertId);
      }
      // Keep cached current_qty synced to eligible demand (10 + 15 + 20 = 45)
      await db.query('UPDATE pools SET current_qty = 45.0000 WHERE id = ?', [poolId]);

      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(' '));
      let snap;
      let enriched;
      try {
        snap = await poolProgressService.getPoolSnapshot(poolId);
        const [[rawPool]] = await db.query('SELECT * FROM pools WHERE id = ?', [poolId]);
        [enriched] = await poolProgressService.enrichPoolsList([rawPool]);
      } finally {
        console.warn = origWarn;
      }

      assert.equal(snap.eligible_quantity, 45, 'Expected RESERVED(10)+CONFIRMED(15)+PAID(20) = 45');
      assert.equal(snap.active_reservations_count, 3, 'Expected 3 active reservations (RESERVED, CONFIRMED, PAID)');
      assert.equal(snap.current_qty, 45);
      assert.equal(snap.remaining_capacity, 55);
      assert.equal(snap.has_quantity_drift, false);
      assert.equal(enriched.eligible_quantity, 45, 'List enrichment must match detail snapshot (45)');
      assert.equal(enriched.remaining_capacity, 55);
      assert.equal(
        warnings.filter(w => w.includes('Unknown reservation status')).length,
        0,
        `Unexpected unknown-status warnings: ${warnings.join(' | ')}`
      );

      const ppsSrc = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'services', 'poolProgressService.js'),
        'utf8'
      );
      assert.equal(
        /IN\s*\(\s*'RESERVED'/.test(ppsSrc),
        false,
        'poolProgressService.js must not contain hardcoded SQL status list'
      );
    });

    await test('R9-A.4: Genuinely unknown status still triggers fail-closed capacity protection & warning', async () => {
      const warnings = [];
      const origWarn = console.warn;
      console.warn = (...args) => warnings.push(args.join(' '));
      let audit;
      try {
        audit = poolProgressService.auditStatusBreakdown(
          [
            { status: 'PENDING_DEPOSIT', status_qty: '5.0000' },
            { status: 'RESERVED', status_qty: '10.0000' },
            { status: 'CANCELLED', status_qty: '4.0000' },
            { status: 'MYSTERY_CORRUPT_STATUS', status_qty: '7.5000' }
          ],
          poolId
        );
      } finally {
        console.warn = origWarn;
      }

      assert.equal(audit.eligibleDemandQty, 10);
      assert.equal(audit.unknownDemandAdjustment, 7.5);
      assert.equal(audit.safeDemandQty, 17.5, 'Fail-closed must add unknown status qty to safeDemandQty');
      assert.deepEqual(audit.unknownStatuses, ['MYSTERY_CORRUPT_STATUS']);
      assert.ok(
        warnings.some(w => w.includes("Unknown reservation status 'MYSTERY_CORRUPT_STATUS'")),
        'Expected fail-closed warning for genuinely unknown status'
      );
    });

    // -------------------------------------------------------------------------
    // R9-B: Catalog controller category & family deletion tests
    // -------------------------------------------------------------------------
    console.log('\n--- R9-B: CatalogController Canonical Table Reference Tests ---');

    await test('R9-B.1: Source guard — zero legacy product_families or product_categories references in catalogController.js', async () => {
      const src = fs.readFileSync(
        path.join(__dirname, '..', 'src', 'controllers', 'catalogController.js'),
        'utf8'
      );
      assert.equal(/(?<!catalog_)product_families/.test(src), false, 'Found legacy product_families reference');
      assert.equal(/(?<!catalog_)product_categories/.test(src), false, 'Found legacy product_categories reference');
    });

    await test('R9-B.2: Deleting an unused category succeeds (200) against catalog_categories', async () => {
      const [catIns] = await db.query(
        `INSERT INTO catalog_categories (category_code, name, slug, is_active)
         VALUES (?, ?, ?, 1)`,
        [`R9B-CAT-DEL-${uniq}`, `R9B Unused Cat ${uniq}`, `r9b-unused-cat-${uniq}`]
      );
      const catId = catIns.insertId;
      created.categories.push(catId);

      const res = mockRes();
      await catalogController.adminDeleteCategory({ params: { id: String(catId) } }, res);
      assert.equal(res.statusCode, 200, `Expected 200, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.success, true);

      const [check] = await db.query('SELECT id FROM catalog_categories WHERE id = ?', [catId]);
      assert.equal(check.length, 0, 'Category row should be deleted from catalog_categories');
    });

    await test('R9-B.3: Deleting an in-use category returns 409 CATEGORY_IN_USE', async () => {
      const [catIns] = await db.query(
        `INSERT INTO catalog_categories (category_code, name, slug, is_active)
         VALUES (?, ?, ?, 1)`,
        [`R9B-CAT-USE-${uniq}`, `R9B InUse Cat ${uniq}`, `r9b-inuse-cat-${uniq}`]
      );
      const catId = catIns.insertId;
      created.categories.push(catId);

      const [famIns] = await db.query(
        `INSERT INTO catalog_product_families (family_code, category_id, name, slug, allowed_pack_units, allowed_purchasing_units, is_active)
         VALUES (?, ?, ?, ?, '["kg"]', '["bag"]', 1)`,
        [`R9B-FAM-HOLD-${uniq}`, catId, `R9B Hold Family ${uniq}`, `r9b-hold-fam-${uniq}`]
      );
      const famId = famIns.insertId;
      created.families.push(famId);

      const res = mockRes();
      await catalogController.adminDeleteCategory({ params: { id: String(catId) } }, res);
      assert.equal(res.statusCode, 409, `Expected 409, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, 'CATEGORY_IN_USE');

      const [check] = await db.query('SELECT id FROM catalog_categories WHERE id = ?', [catId]);
      assert.equal(check.length, 1, 'In-use category must remain intact');
    });

    await test('R9-B.4: Deleting an unused family succeeds (200) against catalog_product_families', async () => {
      const catId = created.categories[created.categories.length - 1];
      const [famIns] = await db.query(
        `INSERT INTO catalog_product_families (family_code, category_id, name, slug, allowed_pack_units, allowed_purchasing_units, is_active)
         VALUES (?, ?, ?, ?, '["kg"]', '["bag"]', 1)`,
        [`R9B-FAM-DEL-${uniq}`, catId, `R9B Unused Family ${uniq}`, `r9b-unused-fam-${uniq}`]
      );
      const famId = famIns.insertId;
      created.families.push(famId);

      const res = mockRes();
      await catalogController.adminDeleteFamily({ params: { id: String(famId) } }, res);
      assert.equal(res.statusCode, 200, `Expected 200, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.success, true);

      const [check] = await db.query('SELECT id FROM catalog_product_families WHERE id = ?', [famId]);
      assert.equal(check.length, 0, 'Family row should be deleted from catalog_product_families');
    });

    await test('R9-B.5: Deleting an in-use family returns 409 FAMILY_IN_USE', async () => {
      const catId = created.categories[created.categories.length - 1];
      const famId = created.families[0];

      const [specIns] = await db.query(
        `INSERT INTO product_specifications (
           product_id, category_id, family_id, spec_code, title, variety,
           quality_grade, packaging_type, pack_size, pack_unit, purchasing_unit, spec_hash
         ) VALUES (?, ?, ?, ?, ?, 'Super Basmati', 'A', 'Bag', 25.00, 'kg', 'bag', ?)`,
        [productId, catId, famId, `R9B-SPEC-${shortUniq}`, `R9B Spec ${uniq}`, `r9b_hash_${uniq}`]
      );
      created.specs.push(specIns.insertId);

      const res = mockRes();
      await catalogController.adminDeleteFamily({ params: { id: String(famId) } }, res);
      assert.equal(res.statusCode, 409, `Expected 409, got ${res.statusCode}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error.code, 'FAMILY_IN_USE');

      const [check] = await db.query('SELECT id FROM catalog_product_families WHERE id = ?', [famId]);
      assert.equal(check.length, 1, 'In-use family must remain intact');
    });
  } catch (setupErr) {
    failed++;
    console.error('  FATAL SETUP ERROR:', setupErr.message);
  } finally {
    // Cleanup all test fixtures in reverse dependency order
    for (const id of created.reservations) {
      await db.query('DELETE FROM reservations WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.pools) {
      await db.query('DELETE FROM pools WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.specs) {
      await db.query('DELETE FROM product_specifications WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.families) {
      await db.query('DELETE FROM catalog_product_families WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.categories) {
      await db.query('DELETE FROM catalog_categories WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.products) {
      await db.query('DELETE FROM products WHERE id = ?', [id]).catch(() => {});
    }
    for (const id of created.users) {
      await db.query('DELETE FROM supplier_profiles WHERE supplier_id = ?', [id]).catch(() => {});
      await db.query('DELETE FROM users WHERE id = ?', [id]).catch(() => {});
    }

    console.log(`\n[R9-A / R9-B GATE] Summary: ${passed} passed, ${failed} failed\n`);
    await db.end().catch(() => {});
    process.exit(failed > 0 ? 1 : 0);
  }
})();
