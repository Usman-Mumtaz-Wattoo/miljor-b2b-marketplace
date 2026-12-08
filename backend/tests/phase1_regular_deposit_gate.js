// =============================================================================
// tests/phase1_regular_deposit_gate.js
// Phase 1 Verification Gate: 20% Regular Pool Commitment Deposit & Freeze Window
// Runs strictly against miljor_test_db with mock Safepay V3 client (zero live money).
// =============================================================================
process.env.DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
process.env.DB_NAME = 'miljor_test_db';

const assert = require('assert');
const db = require('../src/config/db');
const {
  ReservationDepositService,
  computeDepositSummary,
  isInsideCancellationFreezeWindow
} = require('../src/services/reservationDepositService');
const {
  isValidStatus,
  isDemandEligible,
  isTerminal
} = require('../src/services/reservationDemandPolicy');

async function run() {
  let passed = 0;
  const ok = (name) => {
    passed += 1;
    console.log(`PASS: ${name}`);
  };

  // 1. Policy & math checks
  assert.strictEqual(isValidStatus('PENDING_DEPOSIT'), true, 'PENDING_DEPOSIT must be a valid status');
  assert.strictEqual(isDemandEligible('PENDING_DEPOSIT'), false, 'PENDING_DEPOSIT must NOT count as eligible demand');
  assert.strictEqual(isTerminal('PENDING_DEPOSIT'), false, 'PENDING_DEPOSIT must NOT be terminal');
  ok('Reservation demand policy excludes unpaid PENDING_DEPOSIT');

  const futureExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const summary = computeDepositSummary(150000, futureExpiry);
  assert.strictEqual(summary.depositPercent, 20);
  assert.strictEqual(summary.depositAmount, 30000);
  assert.strictEqual(
    Math.round((futureExpiry.getTime() - summary.freezeAt.getTime()) / (60 * 60 * 1000)),
    2
  );
  ok('20% deposit math and 2-hour freeze window calculation');

  assert.strictEqual(isInsideCancellationFreezeWindow({ freeze_at: new Date(Date.now() + 60000) }), false);
  assert.strictEqual(isInsideCancellationFreezeWindow({ freeze_at: new Date(Date.now() - 1000) }), true);
  ok('Cancellation freeze window boundary check');

  // 2. DB-backed Safepay 20% deposit checkout + reconciliation on miljor_test_db
  const [dbCheck] = await db.query('SELECT DATABASE() AS db_name');
  assert.strictEqual(dbCheck[0].db_name, 'miljor_test_db', 'Must run strictly on miljor_test_db');

  const [buyerRows] = await db.query("SELECT id FROM users WHERE role = 'BUYER' ORDER BY id ASC LIMIT 2");
  const [poolRows] = await db.query("SELECT id, expires_at, current_qty FROM pools WHERE status = 'ACTIVE' ORDER BY id ASC LIMIT 2");
  if (!buyerRows.length || !poolRows.length) {
    console.log('SKIP DB-backed checkout/reconcile: no active pool or buyer fixture in miljor_test_db');
    await db.end();
    console.log(`Phase 1 Gate: ${passed} passed`);
    return;
  }

  const buyerId = buyerRows[0].id;
  const poolId = poolRows[0].id;
  const initialPoolQty = Number(poolRows[0].current_qty || 0);
  const resCode = 'MJ-T1-' + Date.now().toString().slice(-6);
  let createdResId = null;
  let createdPaymentId = null;

  try {
    const [ins] = await db.query(
      `INSERT INTO reservations (
        reservation_code, pool_id, buyer_id, quantity, unit_price, total_price,
        deposit_percent, deposit_amount, deposit_status, freeze_at, status
      ) VALUES (?, ?, ?, 5, 2000, 10000, 20.00, 2000.00, 'PENDING', DATE_ADD(NOW(), INTERVAL 4 HOUR), 'PENDING_DEPOSIT')`,
      [resCode, poolId, buyerId]
    );
    createdResId = ins.insertId;

    const mockClient = {
      createV3Session: async () => ({
        trackerToken: `track_test_${resCode}`,
        rawResponse: { state: 'TRACKER_STARTED' }
      }),
      createPassportToken: async () => 'tbt_test_token',
      fetchTracker: async (token) => ({
        data: {
          token,
          state: mockPaid ? 'PAID' : 'TRACKER_STARTED',
          amount: 2000,
          transaction: mockPaid ? { amount: 2000, currency: 'PKR', tracker: token } : null
        }
      })
    };

    let mockPaid = false;
    const checkout = await ReservationDepositService.initiateDepositCheckout({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      idempotencyKey: `idem-${resCode}`,
      mockClient
    });
    assert.strictEqual(checkout.deposit_amount, 2000);
    assert.strictEqual(checkout.deposit_percent, 20);
    assert.ok(checkout.checkout_url.includes(`track_test_${resCode}`));
    ok('20% Safepay deposit checkout session created');

    const unpaidCheck = await ReservationDepositService.reconcileDepositPayment({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      mockClient
    });
    assert.strictEqual(unpaidCheck.verified, false);
    ok('Unpaid Safepay tracker keeps reservation in PENDING_DEPOSIT');

    mockPaid = true;
    const paidCheck = await ReservationDepositService.reconcileDepositPayment({
      reservationId: createdResId,
      actor: { id: buyerId, role: 'BUYER' },
      mockClient
    });
    assert.strictEqual(paidCheck.verified, true);
    assert.strictEqual(paidCheck.status, 'RESERVED');
    assert.strictEqual(paidCheck.deposit_status, 'PAID');
    createdPaymentId = paidCheck.payment_id;
    ok('Paid Safepay 20% deposit activates reservation to RESERVED & holds escrow');

    const [pRows] = await db.query('SELECT escrow_status, status, amount FROM payments WHERE id = ?', [createdPaymentId]);
    assert.strictEqual(pRows[0].escrow_status, 'HELD_IN_ESCROW');
    assert.strictEqual(pRows[0].status, 'PAID');
    assert.strictEqual(Number(pRows[0].amount), 2000);
    ok('Payment row recorded with HELD_IN_ESCROW');

    // =========================================================================
    // 3. ISS-001 & ISS-003 Regression & Concurrency Scenarios (A through K)
    // =========================================================================
    const secondBuyerId = buyerRows.length > 1 ? buyerRows[1].id : buyerId;
    const secondPoolId = poolRows.length > 1 ? poolRows[1].id : poolId;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const cleanupReservation = async (rid) => {
      if (!rid) return;
      await db.query('DELETE FROM reservation_business_events WHERE reservation_id = ?', [rid]).catch(() => {});
      await db.query('DELETE FROM payments WHERE reservation_id = ?', [rid]).catch(() => {});
      await db.query('DELETE FROM reservations WHERE id = ?', [rid]).catch(() => {});
    };
    const createPendingRes = async (suffix, trackerToken = null, checkoutUrl = null, opts = {}) => {
      const code = `MJ-T1-${suffix}-${Date.now().toString().slice(-5)}`;
      const targetPoolId = opts.poolId || poolId;
      const targetBuyerId = opts.buyerId || buyerId;
      const [r] = await db.query(
        `INSERT INTO reservations (
          reservation_code, pool_id, buyer_id, quantity, unit_price, total_price,
          deposit_percent, deposit_amount, deposit_status, deposit_tracker_token, deposit_checkout_url,
          freeze_at, status
        ) VALUES (?, ?, ?, 5, 2000, 10000, 20.00, 2000.00, 'PENDING', ?, ?, DATE_ADD(NOW(), INTERVAL 4 HOUR), 'PENDING_DEPOSIT')`,
        [code, targetPoolId, targetBuyerId, trackerToken, checkoutUrl]
      );
      return { id: r.insertId, code, buyerId: targetBuyerId, poolId: targetPoolId };
    };

    // Scenario D first (uses already-reconciled createdResId before releasing unique active (pool_id, buyer_id) slot)
    {
      let mintedD = 0;
      let errD = null;
      try {
        await ReservationDepositService.initiateDepositCheckout({
          reservationId: createdResId,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sd-${Date.now()}`,
          mockClient: {
            createV3Session: async () => { mintedD += 1; return { trackerToken: 'nope' }; }
          }
        });
      } catch (e) {
        errD = e;
      }
      assert.ok(errD && errD.code === 'DEPOSIT_ALREADY_PAID' && errD.statusCode === 409);
      assert.strictEqual(mintedD, 0);
      const [payCountD] = await db.query('SELECT COUNT(*) AS cnt FROM payments WHERE reservation_id = ?', [createdResId]);
      assert.strictEqual(Number(payCountD[0].cnt), 1);
      ok('Scenario D: Existing paid reservation retry returns 409 DEPOSIT_ALREADY_PAID without duplicate charge');
    }

    // Release base reservation slot so per-scenario reservations can reuse (poolId, buyerId) cleanly
    await cleanupReservation(createdResId);
    createdResId = null;
    createdPaymentId = null;
    await db.query('UPDATE pools SET current_qty = ? WHERE id = ?', [initialPoolQty, poolId]);

    // Scenario A: TRACKER_ENDED with verified paid transaction -> reconciles once via reconcileDepositPayment
    {
      const trackerA = `track_ended_paid_${Date.now()}`;
      const resA = await createPendingRes('SA', trackerA, `https://sandbox.api.getsafepay.com/checkout/pay?beacon=${trackerA}`);
      try {
        let sessionCreated = 0;
        const clientA = {
          createV3Session: async () => { sessionCreated += 1; return { trackerToken: 'should_not_mint' }; },
          createPassportToken: async () => 'tbt_a',
          fetchTracker: async (token) => ({
            data: {
              token,
              state: 'TRACKER_ENDED',
              amount: 2000,
              currency: 'PKR',
              transaction: { amount: 2000, currency: 'PKR', tracker: token, status: 'PAID' }
            }
          })
        };

        let caughtA = null;
        try {
          await ReservationDepositService.initiateDepositCheckout({
            reservationId: resA.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sa-1-${Date.now()}`,
            mockClient: clientA
          });
        } catch (err) {
          caughtA = err;
        }
        assert.ok(caughtA && caughtA.code === 'DEPOSIT_ALREADY_PAID' && caughtA.statusCode === 409, 'Scenario A must reconcile & throw DEPOSIT_ALREADY_PAID');
        assert.strictEqual(sessionCreated, 0, 'Scenario A must not mint a new session');

        const [resRowsA] = await db.query('SELECT status, deposit_status, deposit_payment_id FROM reservations WHERE id = ?', [resA.id]);
        assert.strictEqual(resRowsA[0].status, 'RESERVED');
        assert.strictEqual(resRowsA[0].deposit_status, 'PAID');
        assert.ok(resRowsA[0].deposit_payment_id);

        // Retry again — must not duplicate payment or event
        let caughtA2 = null;
        try {
          await ReservationDepositService.initiateDepositCheckout({
            reservationId: resA.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sa-2-${Date.now()}`,
            mockClient: clientA
          });
        } catch (err) {
          caughtA2 = err;
        }
        assert.ok(caughtA2 && caughtA2.code === 'DEPOSIT_ALREADY_PAID');

        const [payCountA] = await db.query('SELECT COUNT(*) AS cnt FROM payments WHERE reservation_id = ?', [resA.id]);
        assert.strictEqual(Number(payCountA[0].cnt), 1, 'Scenario A must record exactly one payment row');
        ok('Scenario A: TRACKER_ENDED with verified paid tx reconciles once via reconcileDepositPayment');
      } finally {
        await cleanupReservation(resA.id);
        await db.query('UPDATE pools SET current_qty = ? WHERE id = ?', [initialPoolQty, poolId]);
      }
    }

    // Scenario B: TRACKER_ENDED without a paid transaction -> NOT marked PAID, no TypeError, mints fresh V3 session
    {
      const trackerB = `track_ended_unpaid_${Date.now()}`;
      const freshTrackerB = `track_fresh_b_${Date.now()}`;
      const resB = await createPendingRes('SB', trackerB, `https://sandbox.api.getsafepay.com/checkout/pay?beacon=${trackerB}`);
      try {
        let sessionCreatedB = 0;
        const clientB = {
          createV3Session: async () => {
            sessionCreatedB += 1;
            return { trackerToken: freshTrackerB, rawResponse: { state: 'TRACKER_STARTED' } };
          },
          createPassportToken: async () => 'tbt_fresh_b',
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_ENDED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };

        const outB = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resB.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sb-${Date.now()}`,
          mockClient: clientB
        });
        assert.strictEqual(sessionCreatedB, 1, 'Scenario B must mint a fresh V3 session');
        assert.strictEqual(outB.is_existing_active, false);
        assert.strictEqual(outB.tracker_token, freshTrackerB);

        const [resRowsB] = await db.query('SELECT status, deposit_status, deposit_tracker_token FROM reservations WHERE id = ?', [resB.id]);
        assert.strictEqual(resRowsB[0].status, 'PENDING_DEPOSIT');
        assert.strictEqual(resRowsB[0].deposit_status, 'PENDING');
        assert.strictEqual(resRowsB[0].deposit_tracker_token, freshTrackerB);

        const [payCountB] = await db.query('SELECT COUNT(*) AS cnt FROM payments WHERE reservation_id = ?', [resB.id]);
        assert.strictEqual(Number(payCountB[0].cnt), 0);
        ok('Scenario B: TRACKER_ENDED without paid tx does not mark PAID and mints fresh V3 session');
      } finally {
        await cleanupReservation(resB.id);
      }
    }

    // Scenario C: TRACKER_ENDED with invalid transaction data (malformed, amount mismatch, currency mismatch, tracker mismatch)
    {
      const trackerC = `track_invalid_tx_${Date.now()}`;
      const resC = await createPendingRes('SC', trackerC, `https://sandbox.api.getsafepay.com/checkout/pay?beacon=${trackerC}`);
      try {
        const invalidPayloads = [
          { label: 'malformed_string', data: { token: trackerC, state: 'TRACKER_ENDED', amount: 2000, transaction: 'corrupted' } },
          { label: 'empty_object', data: { token: trackerC, state: 'TRACKER_ENDED', amount: 2000, transaction: {} } },
          { label: 'amount_mismatch', data: { token: trackerC, state: 'TRACKER_ENDED', amount: 1500, currency: 'PKR', transaction: { amount: 1500, currency: 'PKR', tracker: trackerC } } },
          { label: 'currency_mismatch', data: { token: trackerC, state: 'TRACKER_ENDED', amount: 2000, currency: 'USD', transaction: { amount: 2000, currency: 'USD', tracker: trackerC } } },
          { label: 'tracker_mismatch', data: { token: trackerC, state: 'TRACKER_ENDED', amount: 2000, currency: 'PKR', transaction: { amount: 2000, currency: 'PKR', tracker: 'track_foreign_999' } } }
        ];

        for (const payload of invalidPayloads) {
          const clientC = {
            createV3Session: async () => { throw new Error('Should not mint on invalid transaction'); },
            createPassportToken: async () => 'tbt_c',
            fetchTracker: async () => ({ data: payload.data })
          };

          const recC = await ReservationDepositService.reconcileDepositPayment({
            reservationId: resC.id,
            actor: { id: buyerId, role: 'BUYER' },
            mockClient: clientC
          });
          assert.strictEqual(recC.verified, false, `reconcileDepositPayment must reject ${payload.label}`);

          let errC = null;
          try {
            await ReservationDepositService.initiateDepositCheckout({
              reservationId: resC.id,
              actor: { id: buyerId, role: 'BUYER' },
              idempotencyKey: `idem-sc-${payload.label}-${Date.now()}`,
              mockClient: clientC
            });
          } catch (e) {
            errC = e;
          }
          assert.ok(errC && errC.code === 'INVALID_DEPOSIT_TRANSACTION' && errC.statusCode === 422, `initiateDepositCheckout must safely reject ${payload.label}`);
        }

        const [resRowsC] = await db.query('SELECT status, deposit_status FROM reservations WHERE id = ?', [resC.id]);
        assert.strictEqual(resRowsC[0].status, 'PENDING_DEPOSIT');
        assert.strictEqual(resRowsC[0].deposit_status, 'PENDING');
        const [payCountC] = await db.query('SELECT COUNT(*) AS cnt FROM payments WHERE reservation_id = ?', [resC.id]);
        assert.strictEqual(Number(payCountC[0].cnt), 0);
        ok('Scenario C: TRACKER_ENDED with malformed/mismatched tx never confirms payment and rejects safely');
      } finally {
        await cleanupReservation(resC.id);
      }
    }

    // Scenario E: Existing open tracker refreshes tbt token without creating new tracker
    {
      const trackerE = `track_open_e_${Date.now()}`;
      const resE = await createPendingRes('SE', trackerE, `https://sandbox.api.getsafepay.com/checkout/pay?beacon=${trackerE}&tbt=stale_tbt`);
      try {
        let mintedE = 0;
        const clientE = {
          createV3Session: async () => { mintedE += 1; return { trackerToken: 'should_not_mint' }; },
          createPassportToken: async () => 'tbt_refreshed_e',
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_STARTED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };
        const outE = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resE.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-se-${Date.now()}`,
          mockClient: clientE
        });
        assert.strictEqual(mintedE, 0, 'Scenario E must reuse existing open tracker');
        assert.strictEqual(outE.is_existing_active, true);
        assert.strictEqual(outE.tracker_token, trackerE);
        assert.ok(outE.checkout_url.includes('tbt_refreshed_e'), 'Scenario E must refresh tbt token');
        const [resRowsE] = await db.query('SELECT deposit_checkout_url FROM reservations WHERE id = ?', [resE.id]);
        assert.ok(resRowsE[0].deposit_checkout_url.includes('tbt_refreshed_e'));
        ok('Scenario E: Existing open tracker refreshes passport tbt token without minting new tracker');
      } finally {
        await cleanupReservation(resE.id);
      }
    }

    // Scenario F: Expired/cancelled tracker creates fresh V3 checkout session
    {
      const trackerF = `track_expired_f_${Date.now()}`;
      const freshF = `track_fresh_f_${Date.now()}`;
      const resF = await createPendingRes('SF', trackerF, `https://sandbox.api.getsafepay.com/checkout/pay?beacon=${trackerF}`);
      try {
        const clientF = {
          createV3Session: async () => ({ trackerToken: freshF }),
          createPassportToken: async () => 'tbt_fresh_f',
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_EXPIRED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };
        const outF = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resF.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sf-${Date.now()}`,
          mockClient: clientF
        });
        assert.strictEqual(outF.is_existing_active, false);
        assert.strictEqual(outF.tracker_token, freshF);
        const [resRowsF] = await db.query('SELECT status, deposit_status, deposit_tracker_token FROM reservations WHERE id = ?', [resF.id]);
        assert.strictEqual(resRowsF[0].status, 'PENDING_DEPOSIT');
        assert.strictEqual(resRowsF[0].deposit_tracker_token, freshF);
        ok('Scenario F: Expired tracker safely rotates to fresh V3 checkout session');
      } finally {
        await cleanupReservation(resF.id);
      }
    }

    // Scenario G: Two simultaneous retries via Promise.all -> serialized, 1 tracker minted, authoritative state
    {
      const resG = await createPendingRes('SG', null, null);
      try {
        let mintedG = 0;
        const clientG = {
          createV3Session: async () => {
            mintedG += 1;
            await sleep(120);
            return { trackerToken: `track_g_${mintedG}_${Date.now()}` };
          },
          createPassportToken: async () => `tbt_g_${Date.now()}`,
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_STARTED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };
        const [r1, r2] = await Promise.all([
          ReservationDepositService.initiateDepositCheckout({
            reservationId: resG.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sg-1-${Date.now()}`,
            mockClient: clientG
          }),
          ReservationDepositService.initiateDepositCheckout({
            reservationId: resG.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sg-2-${Date.now()}`,
            mockClient: clientG
          })
        ]);
        assert.strictEqual(mintedG, 1, 'Scenario G must mint only 1 tracker across 2 simultaneous retries');
        assert.strictEqual(r1.tracker_token, r2.tracker_token, 'Both concurrent callers must observe the same authoritative tracker');
        assert.strictEqual([r1.is_existing_active, r2.is_existing_active].filter(Boolean).length, 1);
        const [resRowsG] = await db.query('SELECT deposit_tracker_token FROM reservations WHERE id = ?', [resG.id]);
        assert.strictEqual(resRowsG[0].deposit_tracker_token, r1.tracker_token);
        ok('Scenario G: Two simultaneous retries serialized — single authoritative tracker persisted');
      } finally {
        await cleanupReservation(resG.id);
      }
    }

    // Scenario H: Three simultaneous retries -> 1 tracker minted, 0 duplicate payments
    {
      const resH = await createPendingRes('SH', null, null);
      try {
        let mintedH = 0;
        const clientH = {
          createV3Session: async () => {
            mintedH += 1;
            await sleep(80);
            return { trackerToken: `track_h_${mintedH}_${Date.now()}` };
          },
          createPassportToken: async () => `tbt_h_${Date.now()}`,
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_STARTED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };
        const resultsH = await Promise.all([1, 2, 3].map((i) =>
          ReservationDepositService.initiateDepositCheckout({
            reservationId: resH.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sh-${i}-${Date.now()}`,
            mockClient: clientH
          })
        ));
        assert.strictEqual(mintedH, 1, 'Scenario H must mint only 1 tracker across 3 simultaneous retries');
        const uniqueTokens = new Set(resultsH.map((r) => r.tracker_token));
        assert.strictEqual(uniqueTokens.size, 1);
        const [resRowsH] = await db.query('SELECT deposit_tracker_token FROM reservations WHERE id = ?', [resH.id]);
        assert.strictEqual(resRowsH[0].deposit_tracker_token, resultsH[0].tracker_token);
        const [payCountH] = await db.query('SELECT COUNT(*) AS cnt FROM payments WHERE reservation_id = ?', [resH.id]);
        assert.strictEqual(Number(payCountH[0].cnt), 0);
        ok('Scenario H: Three simultaneous retries serialized with consistent tracker & zero duplicates');
      } finally {
        await cleanupReservation(resH.id);
      }
    }

    // Scenario I: Different reservations run concurrently without blocking each other
    {
      const resI1 = await createPendingRes('SI1', null, null, { buyerId, poolId });
      const resI2 = await createPendingRes('SI2', null, null, {
        buyerId: secondBuyerId !== buyerId ? secondBuyerId : buyerId,
        poolId: secondBuyerId !== buyerId ? poolId : secondPoolId
      });
      try {
        const order = [];
        const p1 = ReservationDepositService.initiateDepositCheckout({
          reservationId: resI1.id,
          actor: { id: resI1.buyerId, role: 'BUYER' },
          idempotencyKey: `idem-si1-${Date.now()}`,
          mockClient: {
            createV3Session: async () => { await sleep(220); return { trackerToken: `track_i1_${Date.now()}` }; },
            createPassportToken: async () => 'tbt_i1'
          }
        }).then((r) => { order.push('res1'); return r; });

        await sleep(30); // Ensure res1 holds its lock before res2 starts
        const p2 = ReservationDepositService.initiateDepositCheckout({
          reservationId: resI2.id,
          actor: { id: resI2.buyerId, role: 'BUYER' },
          idempotencyKey: `idem-si2-${Date.now()}`,
          mockClient: {
            createV3Session: async () => ({ trackerToken: `track_i2_${Date.now()}` }),
            createPassportToken: async () => 'tbt_i2'
          }
        }).then((r) => { order.push('res2'); return r; });

        const [outI1, outI2] = await Promise.all([p1, p2]);
        assert.strictEqual(order[0], 'res2', 'Reservation 2 must complete without waiting on Reservation 1 lock');
        assert.notStrictEqual(outI1.tracker_token, outI2.tracker_token);
        ok('Scenario I: Concurrent checkout on different reservations does not block across reservations');
      } finally {
        await cleanupReservation(resI1.id);
        await cleanupReservation(resI2.id);
      }
    }

    // Scenario J: Lock & error recovery (Safepay API failure + lock timeout recovery)
    {
      const resJ = await createPendingRes('SJ', null, null);
      try {
        // J1: Safepay API failure releases lock so next retry succeeds
        let failErr = null;
        try {
          await ReservationDepositService.initiateDepositCheckout({
            reservationId: resJ.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sj-fail-${Date.now()}`,
            mockClient: {
              createV3Session: async () => { throw new Error('Simulated Safepay 502'); }
            }
          });
        } catch (e) {
          failErr = e;
        }
        assert.ok(failErr && failErr.message.includes('Simulated Safepay 502'));

        // J2: External lock contention triggers CHECKOUT_LOCK_TIMEOUT (409), then recovers after release
        const holderConn = await db.getConnection();
        const lockNameJ = `miljor:dep_checkout:${resJ.id}`;
        try {
          const [acq] = await holderConn.query('SELECT GET_LOCK(?, 5) AS acquired', [lockNameJ]);
          assert.strictEqual(Number(acq[0].acquired), 1);

          let timeoutErr = null;
          try {
            await ReservationDepositService.initiateDepositCheckout({
              reservationId: resJ.id,
              actor: { id: buyerId, role: 'BUYER' },
              idempotencyKey: `idem-sj-timeout-${Date.now()}`,
              lockTimeoutSeconds: 0,
              mockClient: {
                createV3Session: async () => ({ trackerToken: 'should_not_run' })
              }
            });
          } catch (e) {
            timeoutErr = e;
          }
          assert.ok(timeoutErr && timeoutErr.code === 'CHECKOUT_LOCK_TIMEOUT' && timeoutErr.statusCode === 409);
        } finally {
          await holderConn.query('SELECT RELEASE_LOCK(?)', [lockNameJ]).catch(() => {});
          holderConn.release();
        }

        // Recovery retry succeeds and persists tracker
        const recoveredJ = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resJ.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sj-ok-${Date.now()}`,
          mockClient: {
            createV3Session: async () => ({ trackerToken: `track_j_ok_${Date.now()}` }),
            createPassportToken: async () => 'tbt_j_ok'
          }
        });
        assert.strictEqual(recoveredJ.is_existing_active, false);
        const [resRowsJ] = await db.query('SELECT deposit_tracker_token FROM reservations WHERE id = ?', [resJ.id]);
        assert.strictEqual(resRowsJ[0].deposit_tracker_token, recoveredJ.tracker_token);

        // J3: Persistence conflict (reservation cancelled concurrently before UPDATE) throws 409 & releases lock
        await db.query("UPDATE reservations SET deposit_tracker_token = NULL, deposit_checkout_url = NULL WHERE id = ?", [resJ.id]);
        let persistErr = null;
        try {
          await ReservationDepositService.initiateDepositCheckout({
            reservationId: resJ.id,
            actor: { id: buyerId, role: 'BUYER' },
            idempotencyKey: `idem-sj-persist-${Date.now()}`,
            mockClient: {
              createV3Session: async () => {
                await db.query("UPDATE reservations SET status = 'CANCELLED' WHERE id = ?", [resJ.id]);
                return { trackerToken: `track_j_conflict_${Date.now()}` };
              },
              createPassportToken: async () => 'tbt_j_conflict'
            }
          });
        } catch (e) {
          persistErr = e;
        }
        assert.ok(persistErr && persistErr.code === 'DEPOSIT_PERSISTENCE_CONFLICT' && persistErr.statusCode === 409);
        const [lockFreeCheck] = await db.query('SELECT IS_FREE_LOCK(?) AS is_free', [lockNameJ]);
        assert.strictEqual(Number(lockFreeCheck[0].is_free), 1, 'Lock must be released after persistence conflict');
        ok('Scenario J: Lock releases on Safepay error, timeout, and persistence conflict, allowing clean recovery');
      } finally {
        await cleanupReservation(resJ.id);
      }
    }

    // Scenario K: Retry after successful tracker creation reuses persisted tracker without minting another
    {
      const resK = await createPendingRes('SK', null, null);
      try {
        let mintedK = 0;
        let tbtCallsK = 0;
        const clientK = {
          createV3Session: async () => {
            mintedK += 1;
            return { trackerToken: `track_k_${mintedK}_${Date.now()}` };
          },
          createPassportToken: async () => {
            tbtCallsK += 1;
            return `tbt_k_${tbtCallsK}`;
          },
          fetchTracker: async (token) => ({
            data: { token, state: 'TRACKER_STARTED', amount: 2000, currency: 'PKR', transaction: null }
          })
        };

        const firstK = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resK.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sk-1-${Date.now()}`,
          mockClient: clientK
        });
        const retryK = await ReservationDepositService.initiateDepositCheckout({
          reservationId: resK.id,
          actor: { id: buyerId, role: 'BUYER' },
          idempotencyKey: `idem-sk-2-${Date.now()}`,
          mockClient: clientK
        });
        assert.strictEqual(mintedK, 1, 'Scenario K must not create a second tracker on retry');
        assert.strictEqual(firstK.tracker_token, retryK.tracker_token);
        assert.strictEqual(retryK.is_existing_active, true);
        assert.ok(retryK.checkout_url.includes('tbt_k_2'));
        ok('Scenario K: Retry after successful tracker creation reuses persisted tracker cleanly');
      } finally {
        await cleanupReservation(resK.id);
      }
    }
  } finally {
    if (createdResId) {
      await db.query('DELETE FROM reservation_business_events WHERE reservation_id = ?', [createdResId]).catch(() => {});
      await db.query('DELETE FROM reservations WHERE id = ?', [createdResId]).catch(() => {});
    }
    if (createdPaymentId) {
      await db.query('DELETE FROM payments WHERE id = ?', [createdPaymentId]).catch(() => {});
    }
    await db.query('UPDATE pools SET current_qty = ? WHERE id = ?', [initialPoolQty, poolId]).catch(() => {});
    await db.end();
  }

  console.log(`Phase 1 Gate: ${passed}/${passed} assertions passed`);
}

run().catch((err) => {
  console.error('Phase 1 Gate failed:', err);
  process.exit(1);
});
