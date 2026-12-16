// =============================================================================
// src/services/reservationDepositService.js
// Phase 1: Regular Pool 20% Commitment Deposit & Cancellation Freeze Service
// Reuses safepayAdapter (Safepay V3 sandbox only), reservationDemandPolicy,
// and reservationEventService. Never trusts client-supplied PAID states.
// =============================================================================

const db = require('../config/db');
const safepayAdapter = require('./safepayAdapter');
const reservationEventService = require('./reservationEventService');
const tierPricingService = require('./tierPricingService');
const { SQL_ELIGIBLE_DEMAND_CONDITION } = require('./reservationDemandPolicy');

const REGULAR_DEPOSIT_PERCENT = 20.0;
const CANCELLATION_FREEZE_HOURS = 2;
const DEFAULT_CHECKOUT_LOCK_TIMEOUT_SECONDS = 10;

const NON_PAID_TX_STATUSES = new Set([
  'FAILED',
  'CANCELLED',
  'CANCELED',
  'EXPIRED',
  'VOID',
  'VOIDED',
  'DECLINED',
  'REFUNDED',
  'PENDING',
  'CREATED',
  'STARTED'
]);

const PAID_TRACKER_STATES = new Set(['PAID', 'COMPLETED', 'TRACKER_ENDED']);
const PAID_TX_STATUSES = new Set(['PAID', 'SETTLED', 'COMPLETED', 'CAPTURED']);

/**
 * Evaluates a Safepay V3 tracker payload against strict payment-proof rules.
 * Never treats TRACKER_ENDED alone as proof of payment.
 */
function evaluateDepositTrackerPayment(
  trackerResult,
  { expectedTrackerToken, expectedDepositAmount, expectedCurrency = 'PKR' }
) {
  const data = trackerResult?.data && typeof trackerResult.data === 'object' && !Array.isArray(trackerResult.data)
    ? trackerResult.data
    : null;
  if (!data) {
    return {
      state: '',
      isPaid: false,
      hasTransaction: false,
      invalidTransaction: false,
      reason: 'MISSING_TRACKER_DATA',
      paidAmount: 0,
      currency: null,
      tx: null
    };
  }

  const state = String(data.state || '').toUpperCase();
  const rawTx = data.transaction;
  const hasRawTx = rawTx !== null && rawTx !== undefined;
  const tx = hasRawTx && typeof rawTx === 'object' && !Array.isArray(rawTx) && Object.keys(rawTx).length > 0
    ? rawTx
    : null;

  if (hasRawTx && !tx) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: true,
      reason: 'MALFORMED_TRANSACTION',
      paidAmount: 0,
      currency: null,
      tx: null
    };
  }

  if (data.token && expectedTrackerToken && String(data.token) !== String(expectedTrackerToken)) {
    return {
      state,
      isPaid: false,
      hasTransaction: Boolean(tx),
      invalidTransaction: true,
      reason: 'TRACKER_MISMATCH',
      paidAmount: 0,
      currency: null,
      tx
    };
  }

  if (!tx) {
    return {
      state,
      isPaid: false,
      hasTransaction: false,
      invalidTransaction: false,
      reason: 'NO_TRANSACTION',
      paidAmount: 0,
      currency: null,
      tx: null
    };
  }

  if (tx.tracker && expectedTrackerToken && String(tx.tracker) !== String(expectedTrackerToken)) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: true,
      reason: 'TRACKER_MISMATCH',
      paidAmount: 0,
      currency: null,
      tx
    };
  }

  const txStatus = String(tx.status || tx.state || '').toUpperCase();
  if (txStatus && NON_PAID_TX_STATUSES.has(txStatus)) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: false,
      reason: `TX_STATUS_${txStatus}`,
      paidAmount: 0,
      currency: null,
      tx
    };
  }

  const stateIndicatesPaid = PAID_TRACKER_STATES.has(state) || (txStatus && PAID_TX_STATUSES.has(txStatus));
  if (!stateIndicatesPaid) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: false,
      reason: 'TRACKER_NOT_PAID',
      paidAmount: 0,
      currency: null,
      tx
    };
  }

  const currency = String(tx.currency || data.currency || '').toUpperCase();
  if (currency && currency !== String(expectedCurrency).toUpperCase()) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: true,
      reason: 'CURRENCY_MISMATCH',
      paidAmount: 0,
      currency,
      tx
    };
  }

  const rawAmount = tx.amount !== undefined && tx.amount !== null ? tx.amount : data.amount;
  const paidAmount = Number(rawAmount);
  const expectedAmount = Number(expectedDepositAmount || 0);
  if (!Number.isFinite(paidAmount) || paidAmount <= 0 || Math.abs(paidAmount - expectedAmount) > 0.01) {
    return {
      state,
      isPaid: false,
      hasTransaction: true,
      invalidTransaction: true,
      reason: 'AMOUNT_MISMATCH',
      paidAmount: Number.isFinite(paidAmount) ? paidAmount : 0,
      currency: currency || expectedCurrency,
      tx
    };
  }

  return {
    state,
    isPaid: true,
    hasTransaction: true,
    invalidTransaction: false,
    reason: 'VERIFIED_PAID',
    paidAmount,
    currency: currency || expectedCurrency,
    tx
  };
}

function computeDepositSummary(estimatedSubtotal, poolExpiresAt = null) {
  const subtotal = Number(estimatedSubtotal || 0);
  const depositAmount = Number(((subtotal * REGULAR_DEPOSIT_PERCENT) / 100).toFixed(2));
  let freezeAt = null;
  if (poolExpiresAt) {
    const expMs = new Date(poolExpiresAt).getTime();
    if (Number.isFinite(expMs)) {
      freezeAt = new Date(expMs - CANCELLATION_FREEZE_HOURS * 60 * 60 * 1000);
    }
  }
  return {
    depositPercent: REGULAR_DEPOSIT_PERCENT,
    depositAmount,
    freezeAt
  };
}

function isInsideCancellationFreezeWindow(reservation, now = new Date()) {
  if (!reservation?.freeze_at) return false;
  const freezeMs = new Date(reservation.freeze_at).getTime();
  if (!Number.isFinite(freezeMs)) return false;
  return now.getTime() >= freezeMs;
}

class ReservationDepositService {
  async initiateDepositCheckout({
    reservationId,
    actor,
    idempotencyKey,
    redirectUrl = null,
    cancelUrl = null,
    mockClient = null,
    lockTimeoutSeconds = DEFAULT_CHECKOUT_LOCK_TIMEOUT_SECONDS
  }) {
    if (!reservationId || isNaN(Number(reservationId))) {
      const err = new Error('Valid numeric reservation ID is required');
      err.code = 'INVALID_ID';
      err.statusCode = 400;
      throw err;
    }
    if (!actor || actor.role !== 'BUYER') {
      const err = new Error('Deposit checkout is strictly restricted to BUYER role');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }
    if (!idempotencyKey || !String(idempotencyKey).trim()) {
      const err = new Error('X-Idempotency-Key is mandatory for deposit checkout');
      err.code = 'MISSING_IDEMPOTENCY_KEY';
      err.statusCode = 400;
      throw err;
    }

    const numericReservationId = Number(reservationId);
    const lockName = `miljor:dep_checkout:${numericReservationId}`;
    const effectiveLockTimeout = Number.isFinite(Number(lockTimeoutSeconds)) && Number(lockTimeoutSeconds) >= 0
      ? Number(lockTimeoutSeconds)
      : DEFAULT_CHECKOUT_LOCK_TIMEOUT_SECONDS;

    const lockConn = await db.getConnection();
    let lockAcquired = false;

    try {
      const [lockRows] = await lockConn.query('SELECT GET_LOCK(?, ?) AS acquired', [
        lockName,
        effectiveLockTimeout
      ]);
      lockAcquired = Number(lockRows?.[0]?.acquired) === 1;
      if (!lockAcquired) {
        const err = new Error('Another deposit checkout request is already in progress for this reservation. Please retry shortly.');
        err.code = 'CHECKOUT_LOCK_TIMEOUT';
        err.statusCode = 409;
        throw err;
      }

      const [rows] = await lockConn.query(
        `SELECT r.*, p.status AS pool_status, p.expires_at AS pool_expires_at, p.pool_code
         FROM reservations r
         JOIN pools p ON r.pool_id = p.id
         WHERE r.id = ?`,
        [numericReservationId]
      );

      if (!rows.length) {
        const err = new Error('Reservation not found');
        err.code = 'RESERVATION_NOT_FOUND';
        err.statusCode = 404;
        throw err;
      }
      const resRow = rows[0];

      if (Number(resRow.buyer_id) !== Number(actor.id)) {
        const err = new Error('You do not have permission to pay deposit for this reservation');
        err.code = 'FORBIDDEN';
        err.statusCode = 403;
        throw err;
      }
      if (resRow.deposit_status === 'PAID' || resRow.status === 'RESERVED' || resRow.status === 'CONFIRMED' || resRow.status === 'PAID') {
        const err = new Error('Commitment deposit has already been paid for this reservation');
        err.code = 'DEPOSIT_ALREADY_PAID';
        err.statusCode = 409;
        throw err;
      }
      if (resRow.status !== 'PENDING_DEPOSIT') {
        const err = new Error(`Reservation in '${resRow.status}' status cannot initiate deposit checkout`);
        err.code = 'INVALID_RESERVATION_STATUS';
        err.statusCode = 422;
        throw err;
      }
      if (resRow.pool_status !== 'ACTIVE' || (resRow.pool_expires_at && new Date(resRow.pool_expires_at).getTime() <= Date.now())) {
        const err = new Error('Pool is no longer open for deposit checkout');
        err.code = 'POOL_NOT_OPEN';
        err.statusCode = 422;
        throw err;
      }

      const depositAmount = Number(resRow.deposit_amount || 0);
      if (depositAmount <= 0) {
        const err = new Error('Invalid commitment deposit amount');
        err.code = 'INVALID_DEPOSIT_AMOUNT';
        err.statusCode = 422;
        throw err;
      }

      const depOrderCode = `DEP-${resRow.reservation_code}`;
      const frontendBase = safepayAdapter.normalizeFrontendBaseUrl();

      if (resRow.deposit_tracker_token && resRow.deposit_checkout_url) {
        let existingState = null;
        let evaluation = null;
        try {
          const fetched = await safepayAdapter.fetchTracker(resRow.deposit_tracker_token, {
            apiVersion: 'V3',
            mockClient
          });
          evaluation = evaluateDepositTrackerPayment(fetched, {
            expectedTrackerToken: resRow.deposit_tracker_token,
            expectedDepositAmount: depositAmount,
            expectedCurrency: 'PKR'
          });
          existingState = evaluation.state;
        } catch (_) {
          existingState = null;
          evaluation = null;
        }

        if (evaluation?.isPaid) {
          const reconciled = await this.reconcileDepositPayment({
            reservationId: resRow.id,
            actor,
            mockClient
          });
          if (reconciled?.verified) {
            const err = new Error('Commitment deposit has already been paid for this reservation');
            err.code = 'DEPOSIT_ALREADY_PAID';
            err.statusCode = 409;
            throw err;
          }
        }

        if (evaluation?.invalidTransaction) {
          const err = new Error('Existing Safepay deposit transaction could not be verified due to inconsistent payment data');
          err.code = 'INVALID_DEPOSIT_TRANSACTION';
          err.reason = evaluation.reason;
          err.statusCode = 422;
          throw err;
        }

        const reusableStates = new Set(['TRACKER_STARTED', 'TRACKER_AUTHORIZED', 'PENDING', '']);
        if (existingState !== null && reusableStates.has(existingState)) {
          let freshTbt = null;
          try {
            freshTbt = await safepayAdapter.createPassportToken({ mockClient });
          } catch (_) {
            // Non-fatal in mock/sandbox environments without passport endpoint
          }
          const defaultRedirectUrl = `${frontendBase}/pools?deposit_reservation_id=${resRow.id}&beacon=${resRow.deposit_tracker_token}`;
          const defaultCancelUrl = `${frontendBase}/pools?deposit_cancelled=${resRow.id}`;
          const effectiveRedirectUrl = safepayAdapter.resolveSafeFrontendReturnUrl(redirectUrl, defaultRedirectUrl);
          const effectiveCancelUrl = safepayAdapter.resolveSafeFrontendReturnUrl(cancelUrl, defaultCancelUrl);
          const refreshedUrl = freshTbt
            ? safepayAdapter.constructV3CheckoutUrl({
                trackerToken: resRow.deposit_tracker_token,
                orderCode: depOrderCode,
                tbtToken: freshTbt,
                redirectUrl: effectiveRedirectUrl,
                cancelUrl: effectiveCancelUrl
              })
            : resRow.deposit_checkout_url;

          if (refreshedUrl !== resRow.deposit_checkout_url) {
            await lockConn.query(
              `UPDATE reservations SET deposit_checkout_url = ?, updated_at = NOW() WHERE id = ? AND status = 'PENDING_DEPOSIT'`,
              [refreshedUrl, resRow.id]
            );
          }

          return {
            is_existing_active: true,
            reservation_id: resRow.id,
            reservation_code: resRow.reservation_code,
            deposit_percent: Number(resRow.deposit_percent),
            deposit_amount: depositAmount,
            tracker_token: resRow.deposit_tracker_token,
            checkout_url: refreshedUrl
          };
        }
        // Otherwise tracker is expired/cancelled/ended-unpaid/invalid — fall through and mint a fresh V3 session.
      }

      const tracker = await safepayAdapter.createV3Session({
        amount: depositAmount,
        currency: 'PKR',
        orderCode: depOrderCode,
        mockClient
      });
      const trackerToken = tracker.trackerToken;

      let tbtToken = null;
      try {
        tbtToken = await safepayAdapter.createPassportToken({ mockClient });
      } catch (_) {
        // Non-fatal in mock/sandbox environments without passport endpoint
      }

      const defaultRedirectUrl = `${frontendBase}/pools?deposit_reservation_id=${resRow.id}&beacon=${trackerToken}`;
      const defaultCancelUrl = `${frontendBase}/pools?deposit_cancelled=${resRow.id}`;
      const effectiveRedirectUrl = safepayAdapter.resolveSafeFrontendReturnUrl(redirectUrl, defaultRedirectUrl);
      const effectiveCancelUrl = safepayAdapter.resolveSafeFrontendReturnUrl(cancelUrl, defaultCancelUrl);

      const checkoutUrl = safepayAdapter.constructV3CheckoutUrl({
        trackerToken,
        orderCode: depOrderCode,
        tbtToken,
        redirectUrl: effectiveRedirectUrl,
        cancelUrl: effectiveCancelUrl
      });

      const [updateResult] = await lockConn.query(
        `UPDATE reservations SET deposit_tracker_token = ?, deposit_checkout_url = ?, updated_at = NOW() WHERE id = ? AND status = 'PENDING_DEPOSIT'`,
        [trackerToken, checkoutUrl, resRow.id]
      );

      if (!updateResult || updateResult.affectedRows !== 1) {
        const [latestRows] = await lockConn.query(
          'SELECT status, deposit_status FROM reservations WHERE id = ?',
          [resRow.id]
        );
        const latest = latestRows[0];
        if (latest && (latest.deposit_status === 'PAID' || ['RESERVED', 'CONFIRMED', 'PAID'].includes(latest.status))) {
          const err = new Error('Commitment deposit has already been paid for this reservation');
          err.code = 'DEPOSIT_ALREADY_PAID';
          err.statusCode = 409;
          throw err;
        }
        const err = new Error('Reservation state changed while persisting deposit checkout session');
        err.code = 'DEPOSIT_PERSISTENCE_CONFLICT';
        err.statusCode = 409;
        throw err;
      }

      return {
        is_existing_active: false,
        reservation_id: resRow.id,
        reservation_code: resRow.reservation_code,
        deposit_percent: Number(resRow.deposit_percent),
        deposit_amount: depositAmount,
        tracker_token: trackerToken,
        checkout_url: checkoutUrl
      };
    } finally {
      if (lockAcquired) {
        try {
          await lockConn.query('SELECT RELEASE_LOCK(?)', [lockName]);
        } catch (_) {
          // Session close/release also cleans up MySQL advisory locks
        }
      }
      lockConn.release();
    }
  }

  async reconcileDepositPayment({ reservationId, actor, mockClient = null }) {
    if (!reservationId || isNaN(Number(reservationId))) {
      const err = new Error('Valid numeric reservation ID is required');
      err.code = 'INVALID_ID';
      err.statusCode = 400;
      throw err;
    }
    if (!actor || actor.role !== 'BUYER') {
      const err = new Error('Deposit reconciliation is restricted to BUYER role');
      err.code = 'UNAUTHORIZED_ROLE';
      err.statusCode = 403;
      throw err;
    }

    const [rows] = await db.query(
      `SELECT r.*, p.status AS pool_status, p.expires_at AS pool_expires_at, p.target_qty, p.max_capacity
       FROM reservations r
       JOIN pools p ON r.pool_id = p.id
       WHERE r.id = ?`,
      [Number(reservationId)]
    );

    if (!rows.length) {
      const err = new Error('Reservation not found');
      err.code = 'RESERVATION_NOT_FOUND';
      err.statusCode = 404;
      throw err;
    }
    const resRow = rows[0];

    if (Number(resRow.buyer_id) !== Number(actor.id)) {
      const err = new Error('Forbidden');
      err.code = 'FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }

    if (resRow.deposit_status === 'PAID' && ['RESERVED', 'CONFIRMED', 'PAID'].includes(resRow.status)) {
      return {
        verified: true,
        already_verified: true,
        reservation_id: resRow.id,
        status: resRow.status,
        deposit_status: resRow.deposit_status,
        deposit_amount: Number(resRow.deposit_amount)
      };
    }

    if (!resRow.deposit_tracker_token) {
      const err = new Error('No Safepay deposit session exists for this reservation');
      err.code = 'NO_DEPOSIT_SESSION';
      err.statusCode = 422;
      throw err;
    }

    const trackerResult = await safepayAdapter.fetchTracker(resRow.deposit_tracker_token, {
      apiVersion: 'V3',
      mockClient
    });
    const d = trackerResult?.data && typeof trackerResult.data === 'object' ? trackerResult.data : {};
    const expectedDeposit = Number(resRow.deposit_amount || 0);
    const evaluation = evaluateDepositTrackerPayment(trackerResult, {
      expectedTrackerToken: resRow.deposit_tracker_token,
      expectedDepositAmount: expectedDeposit,
      expectedCurrency: 'PKR'
    });

    if (!evaluation.isPaid) {
      return {
        verified: false,
        status: resRow.status,
        deposit_status: resRow.deposit_status,
        provider_state: evaluation.state || 'PENDING',
        reason: evaluation.reason,
        message: 'Safepay has not confirmed the 20% commitment deposit yet.'
      };
    }

    const connection = await db.getConnection();
    try {
      await connection.beginTransaction();

      const [lockedResRows] = await connection.query(
        'SELECT * FROM reservations WHERE id = ? FOR UPDATE',
        [resRow.id]
      );
      const lockedRes = lockedResRows[0];
      if (!lockedRes) {
        const err = new Error('Reservation not found');
        err.statusCode = 404;
        throw err;
      }
      if (lockedRes.deposit_status === 'PAID' && ['RESERVED', 'CONFIRMED', 'PAID'].includes(lockedRes.status)) {
        await connection.commit();
        return {
          verified: true,
          already_verified: true,
          reservation_id: lockedRes.id,
          status: lockedRes.status,
          deposit_status: lockedRes.deposit_status,
          deposit_amount: Number(lockedRes.deposit_amount)
        };
      }

      const [lockedPools] = await connection.query(
        'SELECT id, status, expires_at, target_qty, max_capacity, supplier_min_qty, current_price_per_unit FROM pools WHERE id = ? FOR UPDATE',
        [lockedRes.pool_id]
      );
      const lockedPool = lockedPools[0];
      if (!lockedPool || lockedPool.status !== 'ACTIVE') {
        const err = new Error('Pool is no longer ACTIVE; deposit cannot activate reservation.');
        err.code = 'POOL_NOT_ACTIVE';
        err.statusCode = 409;
        throw err;
      }

      const [aggRows] = await connection.query(
        `SELECT COALESCE(SUM(quantity), 0) AS aggregate_qty FROM reservations WHERE pool_id = ? AND ${SQL_ELIGIBLE_DEMAND_CONDITION}`,
        [lockedRes.pool_id]
      );
      const currentAgg = Number(aggRows[0].aggregate_qty || 0);
      const effectiveCap = lockedPool.max_capacity !== null ? Number(lockedPool.max_capacity) : Number(lockedPool.target_qty);
      if (currentAgg + Number(lockedRes.quantity) > effectiveCap + 0.0001) {
        const err = new Error('Pool capacity was filled while deposit was pending.');
        err.code = 'CAPACITY_EXCEEDED';
        err.statusCode = 409;
        throw err;
      }

      const paymentCode = `PAY-DEP-${lockedRes.reservation_code}-${Date.now().toString().slice(-4)}`;
      const [payInsert] = await connection.query(
        `INSERT INTO payments (
          payment_code, order_id, reservation_id, buyer_id, amount, buyer_fee,
          payment_method, status, escrow_status, transaction_ref, provider_response, paid_at
        ) VALUES (?, NULL, ?, ?, ?, 0.00, 'CARD', 'PAID', 'HELD_IN_ESCROW', ?, ?, NOW())`,
        [
          paymentCode,
          lockedRes.id,
          lockedRes.buyer_id,
          expectedDeposit,
          lockedRes.deposit_tracker_token,
          JSON.stringify(d)
        ]
      );

      await connection.query(
        `UPDATE reservations
         SET status = 'RESERVED', deposit_status = 'PAID', deposit_paid_at = NOW(), deposit_payment_id = ?, updated_at = NOW()
         WHERE id = ?`,
        [payInsert.insertId, lockedRes.id]
      );

      const newAgg = Number((currentAgg + Number(lockedRes.quantity)).toFixed(4));
      const [tiers] = await connection.query(
        'SELECT id, min_qty, max_qty, price_per_unit, pricing_unit FROM pool_price_tiers WHERE pool_id = ? ORDER BY min_qty ASC',
        [lockedRes.pool_id]
      );
      let applicableUnitPrice = Number(lockedPool.current_price_per_unit || lockedRes.unit_price);
      if (tiers.length > 0) {
        const pricingEval = tierPricingService.calculateApplicablePrice(
          tiers,
          newAgg,
          Number(lockedPool.supplier_min_qty || 0)
        );
        if (pricingEval && Number.isFinite(Number(pricingEval.price)) && Number(pricingEval.price) > 0) {
          applicableUnitPrice = Number(pricingEval.price);
        }
      }

      if (Number.isFinite(applicableUnitPrice) && applicableUnitPrice > 0) {
        await connection.query(
          `UPDATE reservations
           SET unit_price = ?, total_price = ROUND(quantity * ?, 2), updated_at = NOW()
           WHERE pool_id = ? AND status = 'RESERVED' AND locked_unit_price IS NULL`,
          [applicableUnitPrice, applicableUnitPrice, lockedRes.pool_id]
        );
        await connection.query(
          'UPDATE pools SET current_qty = ?, current_price_per_unit = ?, updated_at = NOW() WHERE id = ?',
          [newAgg, applicableUnitPrice, lockedRes.pool_id]
        );
      } else {
        await connection.query(
          'UPDATE pools SET current_qty = ?, updated_at = NOW() WHERE id = ?',
          [newAgg, lockedRes.pool_id]
        );
      }

      await reservationEventService.recordEvent({
        event_id: `EVT-DEP-${lockedRes.id}-${Date.now()}`,
        event_type: 'RESERVATION_CREATED',
        pool_id: lockedRes.pool_id,
        reservation_id: lockedRes.id,
        actor_id: actor.id,
        actor_role: 'BUYER',
        idempotency_key: lockedRes.deposit_tracker_token,
        previous_quantity: 0,
        new_quantity: Number(lockedRes.quantity),
        previous_aggregate_demand: currentAgg,
        new_aggregate_demand: newAgg,
        previous_unit_price: Number(lockedRes.unit_price),
        new_unit_price: Number.isFinite(applicableUnitPrice) && applicableUnitPrice > 0
          ? applicableUnitPrice
          : Number(lockedRes.unit_price),
        event_payload: {
          deposit_percent: Number(lockedRes.deposit_percent),
          deposit_amount: expectedDeposit,
          payment_id: payInsert.insertId,
          tracker_token: lockedRes.deposit_tracker_token,
          milestone: 'DEPOSIT_20_PAID'
        }
      }, connection);

      await connection.commit();
      return {
        verified: true,
        already_verified: false,
        reservation_id: lockedRes.id,
        status: 'RESERVED',
        deposit_status: 'PAID',
        deposit_amount: expectedDeposit,
        payment_id: payInsert.insertId
      };
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }
}

module.exports = {
  ReservationDepositService: new ReservationDepositService(),
  REGULAR_DEPOSIT_PERCENT,
  CANCELLATION_FREEZE_HOURS,
  computeDepositSummary,
  isInsideCancellationFreezeWindow,
  evaluateDepositTrackerPayment
};
