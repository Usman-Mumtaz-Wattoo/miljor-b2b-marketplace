'use strict';
// =============================================================================
// tests/r4_payouts_orders_sourcing_gate.js
// MilJor Phase R4: Payouts, Orders & Sourcing Hub Regression Gate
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
const financialSettlementController = require('../src/controllers/financialSettlementController');
const financialSettlementService = require('../src/services/financialSettlementService');
const procurementController = require('../src/controllers/procurementController');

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
    // Mandatory DB isolation guard
    const [[dbRow]] = await db.query('SELECT DATABASE() AS db_name');
    assert.equal(dbRow.db_name, 'miljor_test_db', `ABORT: Expected miljor_test_db, got ${dbRow.db_name}`);
    console.log(`\n[R4 GATE] Verified isolated database: ${dbRow.db_name}\n`);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const uniq = Date.now();
    const pwd = 'R4Password123!';
    const hash = await bcrypt.hash(pwd, 10);

    // Create isolated Supplier & Buyer fixtures (never supplier_id=50)
    const supEmail = `r4_sup_${uniq}@miljor.test`;
    const buyEmail = `r4_buy_${uniq}@miljor.test`;
    const [sRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'SUPPLIER', 1, 'VERIFIED')`,
      [`R4 Supplier ${uniq}`, `R4 Mill ${uniq}`, supEmail, `+92321${String(uniq).slice(-7)}`, hash]
    );
    const supplierId = sRes.insertId;
    createdUserIds.push(supplierId);
    await db.query(
      `INSERT INTO supplier_profiles (supplier_id, verification_status, subscription_plan, subscription_status, max_active_listings)
       VALUES (?, 'VERIFIED', 'BUSINESS', 'ACTIVE', 25)`,
      [supplierId]
    );

    const [bRes] = await db.query(
      `INSERT INTO users (full_name, business_name, email, phone, password_hash, role, is_verified, verification_status)
       VALUES (?, ?, ?, ?, ?, 'BUYER', 1, 'VERIFIED')`,
      [`R4 Buyer ${uniq}`, `R4 Kitchen ${uniq}`, buyEmail, `+92322${String(uniq).slice(-7)}`, hash]
    );
    const buyerId = bRes.insertId;
    createdUserIds.push(buyerId);

    // Obtain valid isolated test tokens via login
    const login = async (identifier) => {
      const r = await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: pwd, rememberMe: false })
      });
      assert.equal(r.status, 200);
      const j = await r.json();
      return j.data.token;
    };
    const supToken = await login(supEmail);
    const buyToken = await login(buyEmail);

    // -------------------------------------------------------------------------
    // Scope A: Supplier Payouts
    // -------------------------------------------------------------------------
    console.log('--- Scope A: Supplier Payouts ---');

    await test('R4-A1: GET /settlements/payables/supplier enforces SUPPLIER role (401 unauth, 403 Buyer)', async () => {
      const rUnauth = await fetch(`${baseUrl}/api/v1/settlements/payables/supplier`);
      assert.equal(rUnauth.status, 401);
      const rBuyer = await fetch(`${baseUrl}/api/v1/settlements/payables/supplier`, {
        headers: { Authorization: `Bearer ${buyToken}` }
      });
      assert.equal(rBuyer.status, 403);
    });

    await test('R4-A2: Genuine zero payable balance returns 200 with structured summary zeros', async () => {
      const res = await fetch(`${baseUrl}/api/v1/settlements/payables/supplier`, {
        headers: { Authorization: `Bearer ${supToken}` }
      });
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.deepEqual(body.data.payables, []);
      assert.deepEqual(body.data.summary, {
        total_net_payable_pkr: 0,
        approved_payout_pkr: 0,
        held_pkr: 0,
        available_pkr: 0
      });
    });

    await test('R4-A3: financialSettlementController.getSupplierPayables sanitizes 500 SQL errors and logs server-side', async () => {
      const origFn = financialSettlementService.getSupplierPayables;
      const origErr = console.error;
      let logged = false;
      console.error = () => { logged = true; };
      financialSettlementService.getSupplierPayables = async () => {
        const e = new Error("Unknown column 'secret_settlement_col' in 'field list'");
        e.code = 'ER_BAD_FIELD_ERROR';
        e.errno = 1054;
        throw e;
      };
      try {
        let code = 200;
        let payload = null;
        await financialSettlementController.getSupplierPayables(
          { user: { id: supplierId }, query: {}, originalUrl: '/api/v1/settlements/payables/supplier' },
          { status(c) { code = c; return this; }, json(p) { payload = p; return this; } }
        );
        assert.equal(code, 500);
        assert.equal(logged, true);
        assert.ok(!/secret_settlement_col|Unknown column/i.test(payload.error.message));
      } finally {
        financialSettlementService.getSupplierPayables = origFn;
        console.error = origErr;
      }
    });

    await test('R4-A4: SupplierPayoutsPage distinguishes API failure (Unavailable) from genuine zero balance', async () => {
      const uiSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'SupplierPayoutsPage.jsx'), 'utf8');
      assert.ok(uiSrc.includes('useState(null)'), 'summary must start null before load');
      assert.ok(uiSrc.includes('setSummary(null)'), 'catch block must reset summary to null on error');
      assert.ok(uiSrc.includes("error || !summary ? (loading ? 'Loading…' : 'Unavailable')"), 'KPI cards must show Unavailable on failure instead of PKR 0');
    });

    // -------------------------------------------------------------------------
    // Scope B: Orders & Grouped Delivery Runs
    // -------------------------------------------------------------------------
    console.log('\n--- Scope B: Orders & Grouped Delivery Runs ---');

    await test('R4-B1: GET /orders enforces auth (401) and returns 200 for Buyer & Supplier', async () => {
      assert.equal((await fetch(`${baseUrl}/api/v1/orders`)).status, 401);
      assert.equal((await fetch(`${baseUrl}/api/v1/orders`, { headers: { Authorization: `Bearer ${supToken}` } })).status, 200);
      assert.equal((await fetch(`${baseUrl}/api/v1/orders`, { headers: { Authorization: `Bearer ${buyToken}` } })).status, 200);
    });

    await test('R4-B2: Supplier delivery-run endpoints enforce SUPPLIER role and return 200 cleanly', async () => {
      const rEligBuy = await fetch(`${baseUrl}/api/v1/procurement/supplier/delivery-runs/eligible-orders`, {
        headers: { Authorization: `Bearer ${buyToken}` }
      });
      assert.equal(rEligBuy.status, 403);

      const rEligSup = await fetch(`${baseUrl}/api/v1/procurement/supplier/delivery-runs/eligible-orders`, {
        headers: { Authorization: `Bearer ${supToken}` }
      });
      assert.equal(rEligSup.status, 200);

      const rRunsSup = await fetch(`${baseUrl}/api/v1/procurement/supplier/delivery-runs`, {
        headers: { Authorization: `Bearer ${supToken}` }
      });
      assert.equal(rRunsSup.status, 200);
    });

    await test('R4-B3: Buyer order delivery-stop endpoint enforces BUYER role and returns 404 (not 500) when unassigned', async () => {
      const rSup = await fetch(`${baseUrl}/api/v1/procurement/orders/999999/delivery-stop`, {
        headers: { Authorization: `Bearer ${supToken}` }
      });
      assert.equal(rSup.status, 403);

      const rBuy = await fetch(`${baseUrl}/api/v1/procurement/orders/999999/delivery-stop`, {
        headers: { Authorization: `Bearer ${buyToken}` }
      });
      assert.equal(rBuy.status, 404);
      const b = await rBuy.json();
      assert.equal(b.error.code, 'DELIVERY_STOP_NOT_FOUND');
    });

    // -------------------------------------------------------------------------
    // Scope C: Sourcing Hub
    // -------------------------------------------------------------------------
    console.log('\n--- Scope C: Sourcing Hub ---');

    await test('R4-C1: Supplier Sourcing Hub endpoints return 200 for Supplier and 403 for Buyer', async () => {
      for (const ep of [
        '/api/v1/procurement/supplier/invitations',
        '/api/v1/procurement/supplier/quotes',
        '/api/v1/procurement/supplier/counteroffers'
      ]) {
        const rSup = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${supToken}` } });
        assert.equal(rSup.status, 200, `${ep} should return 200 for supplier`);
        const rBuy = await fetch(`${baseUrl}${ep}`, { headers: { Authorization: `Bearer ${buyToken}` } });
        assert.equal(rBuy.status, 403, `${ep} should return 403 for buyer`);
      }
    });

    await test('R4-C2: procurementController._smartError preserves err.status 4xx and logs 5xx server-side', async () => {
      const origErr = console.error;
      let logged = false;
      console.error = () => { logged = true; };
      try {
        let s4 = 200, p4 = null;
        procurementController._smartError(
          { status(c) { s4 = c; return this; }, json(p) { p4 = p; return this; } },
          Object.assign(new Error('Invalid quote deadline'), { status: 400, code: 'INVALID_DEADLINE' })
        );
        assert.equal(s4, 400);
        assert.equal(p4.error.code, 'INVALID_DEADLINE');
        assert.equal(logged, false);

        let s5 = 200, p5 = null;
        procurementController._smartError(
          { status(c) { s5 = c; return this; }, json(p) { p5 = p; return this; } },
          Object.assign(new Error("Table 'x' doesn't exist"), { code: 'ER_NO_SUCH_TABLE', errno: 1146 })
        );
        assert.equal(s5, 500);
        assert.equal(p5.error.message, 'Procurement request could not be processed.');
        assert.equal(logged, true);
      } finally {
        console.error = origErr;
      }
    });

    await test('R4-C3: RfqPage.jsx consolidates supplier mount hydration into a single useEffect (no duplicate mount calls)', async () => {
      const rfqSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'src', 'pages', 'RfqPage.jsx'), 'utf8');
      const effectSnippets = rfqSrc.split('useEffect(').slice(1).map((part) => {
        const end = part.indexOf(']);');
        return end > 0 ? part.slice(0, end) : part.slice(0, 400);
      });
      const counterofferMountEffects = effectSnippets.filter((b) => b.includes('refreshSupplierCounteroffers('));
      const inboxMountEffects = effectSnippets.filter((b) => b.includes('refreshSupplierInbox('));
      const quotesMountEffects = effectSnippets.filter((b) => b.includes('refreshMySmartQuotes('));
      assert.equal(counterofferMountEffects.length, 1, `Expected 1 mount effect calling refreshSupplierCounteroffers, found ${counterofferMountEffects.length}`);
      assert.equal(inboxMountEffects.length, 1, `Expected 1 mount effect calling refreshSupplierInbox, found ${inboxMountEffects.length}`);
      assert.equal(quotesMountEffects.length, 1, `Expected 1 mount effect calling refreshMySmartQuotes, found ${quotesMountEffects.length}`);
    });

    console.log(`\n[R4 GATE SUMMARY] PASSED=${passed} FAILED=${failed}\n`);
    if (failed > 0) process.exitCode = 1;
  } catch (err) {
    console.error('[R4 GATE FATAL]', err);
    process.exitCode = 1;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (createdUserIds.length) {
      try {
        await db.query('DELETE rt FROM user_refresh_tokens rt JOIN user_sessions s ON rt.session_id = s.session_id WHERE s.user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM user_sessions WHERE user_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM supplier_profiles WHERE supplier_id IN (?)', [createdUserIds]);
        await db.query('DELETE FROM users WHERE id IN (?)', [createdUserIds]);
      } catch (e) {
        console.error('[R4 CLEANUP WARN]', e.message);
      }
    }
    await db.end();
  }
})();
