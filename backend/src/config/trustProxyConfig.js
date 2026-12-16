// =============================================================================
// src/config/trustProxyConfig.js
// MilJor R9-C: Strict Express 'trust proxy' Configuration Parser & Validator
// Security Guarantees:
//   - Never permits unrestricted boolean `true` (prevents ERR_ERL_PERMISSIVE_TRUST_PROXY
//     and arbitrary client X-Forwarded-For spoofing).
//   - Defaults to 'loopback' in non-production (matching verified local Vite /
//     cloudflared loopback proxy topology) and `false` (fail-closed) in production
//     unless explicitly configured with a valid hop count, preset, IP, or CIDR.
//   - Safely falls back on malformed, empty, boolean-true, or unsupported values.
// =============================================================================
const net = require('net');

const MAX_TRUSTED_PROXY_HOPS = 10;
const ALLOWED_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isValidIpOrCidr(token) {
  if (!token || typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (!trimmed) return false;
  if (ALLOWED_PRESETS.has(trimmed.toLowerCase())) return true;

  const parts = trimmed.split('/');
  if (parts.length > 2) return false;

  const ip = parts[0];
  const ipVersion = net.isIP(ip);
  if (ipVersion === 0) return false;

  if (parts.length === 1) return true;

  const prefixStr = parts[1];
  if (!/^\d+$/.test(prefixStr)) return false;
  const prefix = Number(prefixStr);
  const maxPrefix = ipVersion === 4 ? 32 : 128;
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= maxPrefix;
}

/**
 * Resolves a safe Express `trust proxy` setting from environment variables.
 *
 * @param {Object} [env=process.env]
 * @param {Object} [options]
 * @param {Function} [options.warn] - Optional logger for rejected/unsafe config warnings
 * @returns {{ value: false | number | string | string[], source: string, warning: string | null }}
 */
function resolveTrustProxyConfig(env = process.env, options = {}) {
  const warn = typeof options.warn === 'function' ? options.warn : (msg) => console.warn(msg);
  const isProduction = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const safeDefault = isProduction ? false : 'loopback';

  const hasTrustedProxy = env.TRUSTED_PROXY !== undefined && String(env.TRUSTED_PROXY).trim() !== '';
  const hasTrustProxy = env.TRUST_PROXY !== undefined && String(env.TRUST_PROXY).trim() !== '';

  if (!hasTrustedProxy && !hasTrustProxy) {
    if (String(env.VERCEL || '').trim() === '1') {
      return {
        value: 1,
        source: 'default_vercel_single_hop',
        warning: null
      };
    }
    return {
      value: safeDefault,
      source: isProduction ? 'default_production_disabled' : 'default_non_production_loopback',
      warning: null
    };
  }

  const envKey = hasTrustedProxy ? 'TRUSTED_PROXY' : 'TRUST_PROXY';
  const raw = String(hasTrustedProxy ? env.TRUSTED_PROXY : env.TRUST_PROXY).trim();
  const lower = raw.toLowerCase();

  // Explicit disable
  if (lower === 'false' || lower === '0') {
    return { value: false, source: envKey, warning: null };
  }

  // Strictly reject unrestricted boolean `true`
  if (lower === 'true') {
    const warning = `[TrustProxy] Unsafe ${envKey}=true rejected (unrestricted proxy trust allows IP spoofing and triggers ERR_ERL_PERMISSIVE_TRUST_PROXY). Falling back to ${JSON.stringify(safeDefault)}.`;
    warn(warning);
    return { value: safeDefault, source: `${envKey}_rejected_fallback`, warning };
  }

  // Exact positive integer hop count (1..10)
  if (/^-?\d+$/.test(raw)) {
    const hops = Number(raw);
    if (Number.isInteger(hops) && hops >= 1 && hops <= MAX_TRUSTED_PROXY_HOPS) {
      return { value: hops, source: envKey, warning: null };
    }
    const warning = `[TrustProxy] Invalid hop count ${envKey}=${raw} (must be integer 1..${MAX_TRUSTED_PROXY_HOPS}). Falling back to ${JSON.stringify(safeDefault)}.`;
    warn(warning);
    return { value: safeDefault, source: `${envKey}_invalid_fallback`, warning };
  }

  // Comma-separated list of allowed presets (loopback/linklocal/uniquelocal), IPs, or CIDRs
  const tokens = raw.split(',').map(t => t.trim()).filter(Boolean);
  if (tokens.length > 0 && tokens.every(isValidIpOrCidr)) {
    const normalized = tokens.map(t => (ALLOWED_PRESETS.has(t.toLowerCase()) ? t.toLowerCase() : t));
    return {
      value: normalized.length === 1 ? normalized[0] : normalized,
      source: envKey,
      warning: null
    };
  }

  const warning = `[TrustProxy] Malformed or unsupported ${envKey} value rejected. Falling back to ${JSON.stringify(safeDefault)}.`;
  warn(warning);
  return { value: safeDefault, source: `${envKey}_invalid_fallback`, warning };
}

module.exports = {
  MAX_TRUSTED_PROXY_HOPS,
  ALLOWED_PRESETS,
  isValidIpOrCidr,
  resolveTrustProxyConfig
};
