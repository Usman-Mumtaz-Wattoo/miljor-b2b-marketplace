import { parseDeadline } from './parseDeadline.js';

const ACTIVE_DASHBOARD_STATUSES = new Set(['OPEN', 'ACTIVE', 'LOCKED', 'IN_PROGRESS']);

function resolveReferenceTimeMs(referenceTime) {
  if (referenceTime !== null && referenceTime !== undefined && referenceTime !== '') {
    const parsedRef = parseDeadline(referenceTime);
    if (Number.isFinite(parsedRef)) return parsedRef;
  }
  return Date.now();
}

/**
 * Display-only check: returns true when a pool's stored status is ACTIVE
 * but its authoritative deadline (expires_at / expiry_time) has already passed.
 * Never mutates stored pool status. Missing or invalid timestamps fail safe (false).
 */
export function isPoolDisplayExpired(pool, referenceTime = null) {
  if (!pool) return false;
  const status = String(pool.status || '').toUpperCase();
  if (status !== 'ACTIVE') return false;

  const rawDeadline = pool.expires_at ?? pool.expiry_time ?? null;
  const deadlineMs = parseDeadline(rawDeadline);
  if (!Number.isFinite(deadlineMs)) return false;

  return deadlineMs <= resolveReferenceTimeMs(referenceTime);
}

/**
 * Returns consistent display label and badge tone for Supplier Pools cards and Details modal.
 */
export function getPoolDisplayStatus(pool, referenceTime = null) {
  const rawStatus = String(pool?.status || '').toUpperCase();
  if (isPoolDisplayExpired(pool, referenceTime)) {
    return { label: 'EXPIRED', tone: 'closed', isExpiredActive: true };
  }
  if (rawStatus === 'ACTIVE') {
    return { label: pool.status, tone: 'live', isExpiredActive: false };
  }
  if (rawStatus === 'DRAFT') {
    return { label: pool.status, tone: 'draft', isExpiredActive: false };
  }
  return { label: pool?.status || 'UNKNOWN', tone: 'closed', isExpiredActive: false };
}

/**
 * Display-only active-pool predicate for Supplier Dashboard summaries.
 * Excludes ACTIVE pools whose deadline has already passed while preserving live pools.
 */
export function isPoolDisplayActive(pool, referenceTime = null) {
  if (!pool) return false;
  const status = String(pool.status || '').toUpperCase();
  if (!ACTIVE_DASHBOARD_STATUSES.has(status)) return false;
  if (isPoolDisplayExpired(pool, referenceTime)) return false;
  return true;
}
