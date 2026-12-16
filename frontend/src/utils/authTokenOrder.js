// Deterministic cross-tab token ordering guard (R3).
// Prevents older delayed or equal-timestamp BroadcastChannel messages from
// overwriting a newer in-memory access token without using extra storage.
// Sequence numbers (`seq`) are strictly scoped per `senderId` (tab lifetime)
// and are NEVER compared across independent tabs.

export const INITIAL_TOKEN_ORDER = Object.freeze({
  token: null,
  jwtIat: 0,
  issuedAt: 0,
  seq: -1,
  senderId: null,
});

export function generateTabId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // Fallback below when crypto.randomUUID is unavailable
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function isValidSenderId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function extractJwtIat(token) {
  if (typeof token !== 'string') return 0;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return 0;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const json = typeof atob === 'function'
      ? atob(padded)
      : Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(json);
    const iat = Number(payload?.iat);
    return Number.isFinite(iat) && iat > 0 ? iat : 0;
  } catch {
    return 0;
  }
}

export function isValidOrderNumber(value, { allowZero = false } = {}) {
  return typeof value === 'number' && Number.isFinite(value) && (allowZero ? value >= 0 : value > 0);
}

/**
 * Generates the next strictly monotonic ordering metadata for a locally issued
 * LOGIN or TOKEN_REFRESHED token update within a single tab (`senderId`).
 */
export function nextTokenOrderMeta(currentMeta = INITIAL_TOKEN_ORDER, token, nowMs = Date.now(), senderId = null) {
  const safeNow = isValidOrderNumber(nowMs) ? nowMs : Date.now();
  const resolvedSenderId = isValidSenderId(senderId)
    ? senderId.trim()
    : (isValidSenderId(currentMeta?.senderId) ? currentMeta.senderId.trim() : generateTabId());
  const prevIssuedAt = isValidOrderNumber(currentMeta?.issuedAt) ? currentMeta.issuedAt : 0;
  const prevSeq = isValidOrderNumber(currentMeta?.seq, { allowZero: true }) ? currentMeta.seq : -1;
  const sameSender = isValidSenderId(currentMeta?.senderId) && currentMeta.senderId.trim() === resolvedSenderId;
  const issuedAt = Math.max(safeNow, prevIssuedAt);
  const seq = sameSender && issuedAt === prevIssuedAt ? prevSeq + 1 : 0;
  return {
    token,
    jwtIat: extractJwtIat(token),
    issuedAt,
    seq,
    senderId: resolvedSenderId,
  };
}

/**
 * Decides whether an incoming cross-tab token message should replace the
 * current tab's token state.
 *
 * Ordering policy (applied identically to LOGIN and TOKEN_REFRESHED):
 *  1. Reject missing/invalid token, issuedAt, seq, or senderId.
 *  2. Identical token is always a no-op (accept: false).
 *  3. If current tab already holds a valid token:
 *     - Compare server-signed JWT `iat` first when both are positive and differ.
 *     - Compare `issuedAt` (ms) next: strictly newer wins, strictly older rejected.
 *     - When both `jwtIat` and `issuedAt` tie:
 *       * If `incoming.senderId === currentMeta.senderId` (same tab), compare `seq`
 *         and accept only if `incoming.seq > currentMeta.seq`.
 *       * If `senderId` differs (independent tabs), NEVER compare local `seq` values;
 *         preserve the incumbent (accept: false).
 */
export function shouldAcceptTokenUpdate(currentMeta = INITIAL_TOKEN_ORDER, incoming = {}) {
  if (!incoming || typeof incoming.token !== 'string' || !incoming.token) {
    return { accept: false, nextMeta: currentMeta };
  }

  const hasValidIssuedAt = isValidOrderNumber(incoming.issuedAt);
  const hasValidSeq = isValidOrderNumber(incoming.seq, { allowZero: true });
  const hasValidSender = isValidSenderId(incoming.senderId);
  if (!hasValidIssuedAt || !hasValidSeq || !hasValidSender) {
    return { accept: false, nextMeta: currentMeta };
  }

  const incomingSenderId = incoming.senderId.trim();
  const incomingJwtIat = extractJwtIat(incoming.token);
  const hasCurrent = Boolean(currentMeta?.token && isValidOrderNumber(currentMeta?.issuedAt));

  if (hasCurrent && incoming.token === currentMeta.token) {
    return { accept: false, nextMeta: currentMeta };
  }

  if (hasCurrent) {
    const curJwtIat = isValidOrderNumber(currentMeta.jwtIat) ? currentMeta.jwtIat : extractJwtIat(currentMeta.token);
    if (curJwtIat > 0 && incomingJwtIat > 0 && incomingJwtIat !== curJwtIat) {
      if (incomingJwtIat < curJwtIat) {
        return { accept: false, nextMeta: currentMeta };
      }
      return {
        accept: true,
        nextMeta: {
          token: incoming.token,
          jwtIat: incomingJwtIat,
          issuedAt: incoming.issuedAt,
          seq: incoming.seq,
          senderId: incomingSenderId,
        },
      };
    }

    if (incoming.issuedAt < currentMeta.issuedAt) {
      return { accept: false, nextMeta: currentMeta };
    }
    if (incoming.issuedAt === currentMeta.issuedAt) {
      const sameSender =
        isValidSenderId(currentMeta.senderId) &&
        currentMeta.senderId.trim() === incomingSenderId;
      if (!sameSender || incoming.seq <= currentMeta.seq) {
        return { accept: false, nextMeta: currentMeta };
      }
    }
  }

  return {
    accept: true,
    nextMeta: {
      token: incoming.token,
      jwtIat: incomingJwtIat,
      issuedAt: incoming.issuedAt,
      seq: incoming.seq,
      senderId: incomingSenderId,
    },
  };
}

export function safePostAuthMessage(channelFactory, payload) {
  try {
    const ch = typeof channelFactory === 'function' ? channelFactory() : channelFactory;
    if (!ch || typeof ch.postMessage !== 'function') return false;
    ch.postMessage(payload);
    if (typeof channelFactory === 'function' && typeof ch.close === 'function') {
      ch.close();
    }
    return true;
  } catch {
    return false;
  }
}
