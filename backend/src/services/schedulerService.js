// =============================================================================
// src/services/schedulerService.js
// Phase 2 (ISS-004): Opt-In Background Scheduler & Financial Safety Controls
// Enforces:
//   - All background workers are DISABLED by default unless explicitly opted in.
//   - Dual opt-in preserved for pool expiry, recurring drafts, and collective expiry.
//   - Strict boolean validation for all worker flags.
//   - Duplicate registration prevention & clean shutdown.
//   - External money movement remains strictly disabled.
// =============================================================================
const cron = require('node-cron');
const poolClosureService = require('./poolClosureService');
const { SCHEDULER_BOOLEAN_FLAGS, parseStrictWorkerFlag } = require('../config/dbConfig');

let activeTasks = [];
let schedulerStarted = false;

function resolveWorkerActivation(env = process.env) {
  const externalMoneyRaw = env.ALLOW_EXTERNAL_MONEY_MOVEMENT;
  if (externalMoneyRaw !== undefined && externalMoneyRaw !== null && String(externalMoneyRaw).trim() !== '') {
    const normalizedMoney = String(externalMoneyRaw).trim().toLowerCase();
    if (normalizedMoney === 'true') {
      const err = new Error('Background workers cannot start while ALLOW_EXTERNAL_MONEY_MOVEMENT is enabled.');
      err.code = 'EXTERNAL_MONEY_MOVEMENT_FORBIDDEN';
      throw err;
    }
    if (normalizedMoney !== 'false') {
      const err = new Error("Invalid boolean value for ALLOW_EXTERNAL_MONEY_MOVEMENT. Expected 'false'.");
      err.code = 'INVALID_SCHEDULER_CONFIG';
      throw err;
    }
  }

  const poolExpiryEnabled =
    parseStrictWorkerFlag(env, 'POOL_EXPIRY_WORKER_ENABLED') &&
    parseStrictWorkerFlag(env, 'POOL_EXPIRY_RUNTIME_APPROVED');

  const idempotencyCleanupEnabled =
    parseStrictWorkerFlag(env, 'IDEMPOTENCY_CLEANUP_WORKER_ENABLED');

  const recurringEnabled =
    parseStrictWorkerFlag(env, 'B6_RECURRING_WORKER_ENABLED') &&
    parseStrictWorkerFlag(env, 'B6_RECURRING_RUNTIME_APPROVED');

  const collectiveExpiryEnabled =
    parseStrictWorkerFlag(env, 'COLLECTIVE_EXPIRY_WORKER_ENABLED') &&
    parseStrictWorkerFlag(env, 'COLLECTIVE_EXPIRY_RUNTIME_APPROVED');

  return {
    poolExpiryEnabled,
    idempotencyCleanupEnabled,
    recurringEnabled,
    collectiveExpiryEnabled
  };
}

function startScheduler(env = process.env) {
  if (schedulerStarted || activeTasks.length > 0) {
    console.log('[Scheduler] Scheduler already initialized, skipping duplicate initialization.');
    return { started: false, duplicate: true, activeCount: activeTasks.length, workers: getSchedulerStatus().workers };
  }

  const activation = resolveWorkerActivation(env);
  const enabledWorkers = [];

  // ---------------------------------------------------------------------------
  // Opt-in (dual flag): Process expired pools & flash pools every 10 minutes
  // ---------------------------------------------------------------------------
  if (activation.poolExpiryEnabled) {
    const expiryTask = cron.schedule('*/10 * * * *', async () => {
      console.log(`[Scheduler] Running pool expiry check at ${new Date().toISOString()}`);
      try {
        await poolClosureService.processExpiredPools();
        await poolClosureService.processExpiredFlashPools();
      } catch (err) {
        console.error('[Scheduler] Pool expiry job failed:', err.code || err.message);
      }
    });
    activeTasks.push({ name: 'pool_expiry', task: expiryTask });
    enabledWorkers.push('pool_expiry');
  }

  // ---------------------------------------------------------------------------
  // Opt-in: Clean old idempotency records (older than 24h) every hour
  // ---------------------------------------------------------------------------
  if (activation.idempotencyCleanupEnabled) {
    const cleanupTask = cron.schedule('0 * * * *', async () => {
      try {
        await poolClosureService.cleanOldIdempotencyRecords();
      } catch (err) {
        console.error('[Scheduler] Idempotency cleanup failed:', err.code || err.message);
      }
    });
    activeTasks.push({ name: 'idempotency_cleanup', task: cleanupTask });
    enabledWorkers.push('idempotency_cleanup');
  }

  // ---------------------------------------------------------------------------
  // Opt-in (dual flag): B6 recurring procurement draft worker (no auto-payments)
  // ---------------------------------------------------------------------------
  if (activation.recurringEnabled) {
    let recurringRunning = false;
    const recurringTask = cron.schedule('*/5 * * * *', async () => {
      if (recurringRunning) return;
      recurringRunning = true;
      try {
        const result = await require('./procurementRecurringService')
          .runDueBatch({ limit: 20 });
        if (result.checked || result.failed) {
          console.log('[Scheduler] Recurring drafts:', {
            checked: result.checked,
            prepared: result.prepared,
            retried: result.retried,
            failed: result.failed
          });
        }
      } catch (err) {
        console.error('[Scheduler] Recurring draft generation failed:', err.code || err.message);
      } finally {
        recurringRunning = false;
      }
    });
    activeTasks.push({ name: 'b6_recurring', task: recurringTask });
    enabledWorkers.push('b6_recurring');
  }

  // ---------------------------------------------------------------------------
  // Opt-in (dual flag): Phase 4E Automated Collective Payment Expiry Worker
  // ---------------------------------------------------------------------------
  if (activation.collectiveExpiryEnabled) {
    const collectiveExpiryWorker = require('./collectiveExpiryWorkerService');
    const collectiveExpiryTask = cron.schedule('*/2 * * * *', async () => {
      try {
        const result = await collectiveExpiryWorker.runBatch({ limit: 20, leaseSeconds: 60 });
        if (result.claimed || result.failed) {
          console.log('[Scheduler] Collective expiry worker:', {
            claimed: result.claimed,
            processed: result.processed,
            skipped_paid: result.skipped_paid,
            recovered: result.recovered,
            failed: result.failed
          });
        }
      } catch (err) {
        console.error('[Scheduler] Collective expiry worker failed:', err.code || err.message);
      }
    });
    activeTasks.push({ name: 'collective_expiry', task: collectiveExpiryTask });
    enabledWorkers.push('collective_expiry');
  }

  schedulerStarted = true;
  if (enabledWorkers.length === 0) {
    console.log('ℹ️ [Scheduler] All background workers are disabled by default (opt-in required).');
  } else {
    console.log(`✅ [Scheduler] Opt-in workers active: ${enabledWorkers.join(', ')}`);
  }

  return { started: true, duplicate: false, activeCount: activeTasks.length, workers: enabledWorkers };
}

function stopScheduler() {
  if (!schedulerStarted && activeTasks.length === 0) {
    return { stoppedCount: 0 };
  }
  let stoppedCount = 0;
  for (const entry of activeTasks) {
    try {
      entry.task.stop();
      stoppedCount += 1;
    } catch (e) {
      console.warn(`[Scheduler] Error stopping task '${entry.name}':`, e.message);
    }
  }
  activeTasks = [];
  schedulerStarted = false;
  return { stoppedCount };
}

function getSchedulerStatus() {
  return {
    started: schedulerStarted,
    activeCount: activeTasks.length,
    workers: activeTasks.map((entry) => entry.name)
  };
}

module.exports = {
  startScheduler,
  stopScheduler,
  getSchedulerStatus,
  parseStrictWorkerFlag,
  resolveWorkerActivation,
  SCHEDULER_BOOLEAN_FLAGS
};
