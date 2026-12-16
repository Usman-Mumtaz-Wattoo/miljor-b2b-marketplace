// =============================================================================
// src/utils/navCache.js
// Lightweight in-memory stale-while-revalidate + in-flight deduplication cache
// for read-only page/reference queries during SPA navigation.
// Cleared on logout or user change to prevent cross-account data leakage.
// =============================================================================

const store = new Map();
const inflight = new Map();

export function getCachedValue(key, maxAgeMs = 30000) {
  const entry = store.get(key);
  if (!entry) return null;
  const age = Date.now() - entry.ts;
  return {
    data: entry.data,
    isFresh: age <= maxAgeMs,
  };
}

export function setCachedValue(key, data) {
  store.set(key, { data, ts: Date.now() });
}

export async function fetchWithNavCache(key, fetcher, { ttlMs = 30000, force = false } = {}) {
  if (!force) {
    const cached = getCachedValue(key, ttlMs);
    if (cached?.isFresh) {
      return cached.data;
    }
    if (inflight.has(key)) {
      return inflight.get(key);
    }
  }
  const promise = Promise.resolve()
    .then(() => fetcher())
    .then((data) => {
      setCachedValue(key, data);
      inflight.delete(key);
      return data;
    })
    .catch((err) => {
      inflight.delete(key);
      throw err;
    });
  inflight.set(key, promise);
  return promise;
}

export function invalidateNavCache(prefix = '') {
  if (!prefix) {
    store.clear();
    inflight.clear();
    return;
  }
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
  for (const key of inflight.keys()) {
    if (key.startsWith(prefix)) inflight.delete(key);
  }
}
