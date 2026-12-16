// =============================================================================
// src/services/supplierReliabilityService.js
// MilJor Phase R7: Supplier Reliability & Published Pool Cancellation Tracking
//
// Business Invariants:
//   - DRAFT pool cancellations NEVER create a negative reliability event.
//   - Published ACTIVE supplier-initiated cancellations create EXACTLY ONE
//     negative reliability event, enforced by DB UNIQUE(event_type, reference_type, reference_id).
//   - Writes MUST execute on the caller's active DB transaction connection so
//     cancellation and reliability recording commit or roll back atomically.
//   - Profile metrics expose factual counts and clearly defined cancellation
//     rate (published cancellations / total published pools) without arbitrary
//     numerical reliability scores.
// =============================================================================
const defaultDb = require('../config/db');

const EVENT_TYPE_BY_REF = {
  REGULAR_POOL: 'PUBLISHED_REGULAR_POOL_CANCELLED',
  FLASH_POOL: 'PUBLISHED_FLASH_POOL_CANCELLED'
};

class SupplierReliabilityService {
  /**
   * Records a negative supplier reliability event inside the caller's active
   * transaction when a supplier cancels a published ACTIVE pool.
   *
   * @param {Object} connection - Active MySQL transaction connection (required)
   * @param {Object} params
   * @param {number} params.supplierId
   * @param {'REGULAR_POOL'|'FLASH_POOL'} params.referenceType
   * @param {number} params.referenceId
   * @param {number|null} params.actorId
   * @param {string|null} params.actorRole
   * @param {string} params.previousStatus
   * @param {string|null} [params.reason]
   * @param {Object|null} [params.metadata]
   * @returns {Promise<{recorded: boolean, duplicate?: boolean, eventType?: string, reason?: string}>}
   */
  async recordPublishedPoolCancellationEvent(connection, {
    supplierId,
    referenceType,
    referenceId,
    actorId = null,
    actorRole = null,
    previousStatus,
    reason = null,
    metadata = null
  }) {
    if (!connection || typeof connection.query !== 'function') {
      throw new Error('Transactional database connection is required to record reliability events.');
    }

    // Rule A.1: DRAFT offers were never published to buyers — never record a penalty.
    if (previousStatus !== 'ACTIVE') {
      return { recorded: false, reason: 'NON_ACTIVE_NO_PENALTY' };
    }

    // Rule A.2: Only supplier-initiated cancellations of published pools create a supplier reliability event.
    if (actorRole && actorRole !== 'SUPPLIER') {
      return { recorded: false, reason: 'NON_SUPPLIER_ACTOR_NO_PENALTY' };
    }

    const eventType = EVENT_TYPE_BY_REF[referenceType];
    if (!eventType) {
      throw new Error(`Unsupported reliability reference type: ${referenceType}`);
    }

    const safeReason = reason ? String(reason).trim().slice(0, 500) : null;
    const safeMetadata = metadata ? JSON.stringify(metadata) : null;

    try {
      await connection.query(
        `INSERT INTO supplier_reliability_events
           (supplier_id, event_type, reference_type, reference_id, actor_id, actor_role, previous_status, reason, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          Number(supplierId),
          eventType,
          referenceType,
          Number(referenceId),
          actorId ? Number(actorId) : null,
          actorRole || 'SUPPLIER',
          previousStatus,
          safeReason,
          safeMetadata
        ]
      );

      return { recorded: true, duplicate: false, eventType };
    } catch (err) {
      // Idempotency / concurrency protection: DB unique key guarantees at most one event per pool.
      if (err && err.code === 'ER_DUP_ENTRY') {
        return { recorded: false, duplicate: true, eventType };
      }
      // All other errors MUST propagate so the caller rolls back the pool cancellation transaction.
      throw err;
    }
  }

  /**
   * Computes factual, transparent supplier cancellation & reliability metrics.
   * Does NOT invent arbitrary trust scores or penalty points.
   *
   * Denominator definition:
   *   total_published_pools_count =
   *     COUNT(pools WHERE supplier_id = ? AND status <> 'DRAFT') +
   *     COUNT(flash_pools WHERE supplier_id = ? AND status <> 'DRAFT')
   *
   * @param {number} supplierId
   * @param {Object} [connection=defaultDb]
   * @param {Object} [options]
   * @param {boolean} [options.includeRecentEvents=false] - Only true for authenticated supplier's own profile
   */
  async getSupplierReliabilitySummary(supplierId, connection = defaultDb, { includeRecentEvents = false } = {}) {
    const sid = Number(supplierId);
    if (!sid || Number.isNaN(sid)) {
      return this._emptySummary(includeRecentEvents);
    }

    const [[regRow]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM pools WHERE supplier_id = ? AND status <> 'DRAFT'`,
      [sid]
    );
    const [[flashRow]] = await connection.query(
      `SELECT COUNT(*) AS cnt FROM flash_pools WHERE supplier_id = ? AND status <> 'DRAFT'`,
      [sid]
    );

    const publishedRegularPoolsCount = Number(regRow?.cnt || 0);
    const publishedFlashPoolsCount = Number(flashRow?.cnt || 0);
    const totalPublishedPoolsCount = publishedRegularPoolsCount + publishedFlashPoolsCount;

    let publishedCancellationsCount = 0;
    let regularPoolCancellationsCount = 0;
    let flashPoolCancellationsCount = 0;
    let lastCancelledAt = null;
    let recentCancellations = undefined;

    try {
      const [[aggRow]] = await connection.query(
        `SELECT
           COUNT(*) AS total_cancelled,
           SUM(CASE WHEN reference_type = 'REGULAR_POOL' THEN 1 ELSE 0 END) AS regular_cancelled,
           SUM(CASE WHEN reference_type = 'FLASH_POOL' THEN 1 ELSE 0 END) AS flash_cancelled,
           MAX(created_at) AS last_cancelled_at
         FROM supplier_reliability_events
         WHERE supplier_id = ?
           AND event_type IN ('PUBLISHED_REGULAR_POOL_CANCELLED', 'PUBLISHED_FLASH_POOL_CANCELLED')`,
        [sid]
      );

      publishedCancellationsCount = Number(aggRow?.total_cancelled || 0);
      regularPoolCancellationsCount = Number(aggRow?.regular_cancelled || 0);
      flashPoolCancellationsCount = Number(aggRow?.flash_cancelled || 0);
      lastCancelledAt = aggRow?.last_cancelled_at || null;

      if (includeRecentEvents) {
        const [recentRows] = await connection.query(
          `SELECT
             id,
             event_type,
             reference_type,
             reference_id,
             previous_status,
             created_at
           FROM supplier_reliability_events
           WHERE supplier_id = ?
             AND event_type IN ('PUBLISHED_REGULAR_POOL_CANCELLED', 'PUBLISHED_FLASH_POOL_CANCELLED')
           ORDER BY created_at DESC, id DESC
           LIMIT 10`,
          [sid]
        );
        recentCancellations = recentRows.map((row) => ({
          id: Number(row.id),
          event_type: row.event_type,
          reference_type: row.reference_type,
          reference_id: Number(row.reference_id),
          previous_status: row.previous_status,
          created_at: row.created_at
        }));
      }
    } catch (err) {
      // Read-path resilience if migration 125 has not been applied to a non-test environment yet.
      if (err && err.code === 'ER_NO_SUCH_TABLE') {
        return {
          ...this._emptySummary(includeRecentEvents),
          published_regular_pools_count: publishedRegularPoolsCount,
          published_flash_pools_count: publishedFlashPoolsCount,
          total_published_pools_count: totalPublishedPoolsCount
        };
      }
      throw err;
    }

    const cancellationRatePercent = totalPublishedPoolsCount > 0
      ? Number(((publishedCancellationsCount / totalPublishedPoolsCount) * 100).toFixed(2))
      : 0;

    const summary = {
      published_cancellations_count: publishedCancellationsCount,
      regular_pool_cancellations_count: regularPoolCancellationsCount,
      flash_pool_cancellations_count: flashPoolCancellationsCount,
      published_regular_pools_count: publishedRegularPoolsCount,
      published_flash_pools_count: publishedFlashPoolsCount,
      total_published_pools_count: totalPublishedPoolsCount,
      cancellation_rate_percent: cancellationRatePercent,
      denominator_definition: 'published_pools_total',
      last_cancelled_at: lastCancelledAt,
      has_cancellation_impact: publishedCancellationsCount > 0
    };

    if (includeRecentEvents) {
      summary.recent_cancellations = recentCancellations || [];
    }

    return summary;
  }

  _emptySummary(includeRecentEvents) {
    const base = {
      published_cancellations_count: 0,
      regular_pool_cancellations_count: 0,
      flash_pool_cancellations_count: 0,
      published_regular_pools_count: 0,
      published_flash_pools_count: 0,
      total_published_pools_count: 0,
      cancellation_rate_percent: 0,
      denominator_definition: 'published_pools_total',
      last_cancelled_at: null,
      has_cancellation_impact: false
    };
    if (includeRecentEvents) {
      base.recent_cancellations = [];
    }
    return base;
  }
}

module.exports = new SupplierReliabilityService();
