// =============================================================================
// src/config/envValidator.js
// MilJor Part 4E.8 & Phase 2 (ISS-005): Production Configuration Safety &
// Environment Validator
// Enforces:
//   - Strong JWT secrets (rejects placeholders/defaults in production)
//   - Prohibits blank database passwords in production
//   - Prohibits wildcard or missing CORS in production
//   - Validates FRONTEND_URL, OTP_HMAC_SECRET, BANK_DATA_ENCRYPTION_KEY,
//     SAFEPAY_WEBHOOK_SECRET in production
//   - Validates DB_PORT, DB_SSL, DB_POOL_LIMIT, PORT, and scheduler boolean flags
//   - Never prints secret values in errors or logs
//   - Fails fast on startup if critical production requirements are violated
// =============================================================================

const {
  parseDbPort,
  parseDbSsl,
  parseDbPoolLimit,
  SCHEDULER_BOOLEAN_FLAGS,
  parseStrictWorkerFlag
} = require('./dbConfig');

const KNOWN_PLACEHOLDER_SECRETS = new Set([
  'secret',
  'jwt_secret',
  'changeme',
  'password',
  '123456',
  'YOUR_STRONG_RANDOM_JWT_SECRET_HERE_MIN_32_CHARS',
  'YOUR_STRONG_RANDOM_JWT_SECRET_HERE',
  'development_secret_key_miljor_b2b_lahore_2026',
  'miljor_test_secret_key_2026',
  'miljor_secret',
  'test_secret'
]);

const KNOWN_HEX_PLACEHOLDERS = new Set([
  '0000000000000000000000000000000000000000000000000000000000000000',
  'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
  '1234567890123456789012345678901234567890123456789012345678901234',
  'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789'
]);

function validateHex256Key(env, keyName, errors) {
  const raw = env[keyName];
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    errors.push(`${keyName} is missing from production environment (64 hexadecimal characters required).`);
    return;
  }
  const trimmed = raw.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    errors.push(`${keyName} must be exactly 64 hexadecimal characters (32-byte key).`);
    return;
  }
  if (KNOWN_HEX_PLACEHOLDERS.has(trimmed.toLowerCase())) {
    errors.push(`${keyName} cannot use a known trivial or placeholder value.`);
  }
}

/**
 * Validates BANK_DATA_ENCRYPTION_KEY matching encryptionService._parseKeyMaterial:
 *   1. 64-character hexadecimal string decoding to 32 bytes (min 8 unique bytes)
 *   2. 44-character canonical Base64 string ending with '=' decoding to 32 bytes (min 8 unique bytes)
 *   3. Exact 32-byte UTF-8 string (min 8 unique bytes)
 * Never includes raw key material in error messages.
 */
function validateBankEncryptionKey(env, errors) {
  const keyName = 'BANK_DATA_ENCRYPTION_KEY';
  const raw = env[keyName];
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    errors.push(`${keyName} is missing from production environment (256-bit key required: 64-char hex, 44-char base64, or 32-byte UTF-8).`);
    return;
  }

  const trimmed = raw.trim();

  // 1. 64-character hexadecimal (32 bytes)
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    if (KNOWN_HEX_PLACEHOLDERS.has(trimmed.toLowerCase())) {
      errors.push(`${keyName} cannot use a known trivial or placeholder value.`);
      return;
    }
    const buf = Buffer.from(trimmed, 'hex');
    if (buf.length !== 32 || new Set(buf).size < 8) {
      errors.push(`${keyName} has insufficient entropy (trivial repeating pattern rejected).`);
    }
    return;
  }

  // 2. 44-character canonical Base64 ending with '=' (32 bytes)
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length !== 32 || buf.toString('base64') !== trimmed) {
      errors.push(`${keyName} contains malformed Base64 encoding for a 32-byte key.`);
      return;
    }
    if (new Set(buf).size < 8) {
      errors.push(`${keyName} has insufficient entropy (trivial repeating pattern rejected).`);
    }
    return;
  }

  // 3. Exact 32-byte UTF-8 key material
  if (Buffer.byteLength(trimmed, 'utf8') === 32) {
    if (KNOWN_PLACEHOLDER_SECRETS.has(trimmed)) {
      errors.push(`${keyName} cannot use a known trivial or placeholder value.`);
      return;
    }
    const buf = Buffer.from(trimmed, 'utf8');
    if (new Set(buf).size < 8) {
      errors.push(`${keyName} has insufficient entropy (trivial repeating pattern rejected).`);
    }
    return;
  }

  errors.push(`${keyName} must be a valid 256-bit key (64-char hex, 44-char base64, or exact 32-byte UTF-8).`);
}

function validateHttpUrl(rawUrl, requireHttps = false) {
  try {
    const parsed = new URL(rawUrl);
    if (requireHttps) {
      return parsed.protocol === 'https:';
    }
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch (_) {
    return false;
  }
}

/**
 * Validates environment configuration against security and operational policies.
 * Never includes secret values in errors or warnings.
 *
 * @param {Object} [env=process.env]
 * @returns {{ isValid: boolean, errors: string[], warnings: string[] }}
 */
function validateEnvironment(env = process.env) {
  const errors = [];
  const warnings = [];
  const nodeEnv = env.NODE_ENV || 'development';
  const isProduction = nodeEnv === 'production';

  // 1. JWT Secret Validation
  const jwtSecret = env.JWT_SECRET || '';
  if (!jwtSecret) {
    errors.push('JWT_SECRET is missing from environment.');
  } else if (isProduction) {
    if (jwtSecret.length < 32) {
      errors.push(`JWT_SECRET must be at least 32 characters long in production (current length: ${jwtSecret.length}).`);
    }
    if (KNOWN_PLACEHOLDER_SECRETS.has(jwtSecret.trim())) {
      errors.push('JWT_SECRET uses a known insecure placeholder/default value. Must be set to a cryptographically strong random secret.');
    }
  }

  // 2. Database Configuration Format Validation (all environments when explicitly provided)
  try {
    parseDbPort(env.DB_PORT);
  } catch (e) {
    errors.push(e.message);
  }
  try {
    parseDbSsl(env.DB_SSL, env.DB_SSL_CA);
  } catch (e) {
    errors.push(e.message);
  }
  try {
    parseDbPoolLimit(env.DB_POOL_LIMIT);
  } catch (e) {
    errors.push(e.message);
  }

  // Optional HTTP PORT validation
  if (env.PORT !== undefined && env.PORT !== null && String(env.PORT).trim() !== '') {
    const portStr = String(env.PORT).trim();
    const portNum = Number(portStr);
    if (!/^\d+$/.test(portStr) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      errors.push('PORT must be a valid integer between 1 and 65535.');
    }
  }

  // Scheduler boolean flag validation
  for (const flag of SCHEDULER_BOOLEAN_FLAGS) {
    try {
      parseStrictWorkerFlag(env, flag);
    } catch (e) {
      errors.push(e.message);
    }
  }

  // 3. Database Credentials & Host in Production
  if (isProduction) {
    if (!env.DB_PASSWORD || env.DB_PASSWORD.trim() === '') {
      errors.push('DB_PASSWORD cannot be blank or unset in production environment.');
    }
    if (!env.DB_USER || env.DB_USER.toLowerCase() === 'root') {
      warnings.push('DB_USER is configured as root in production. A dedicated least-privilege application user (e.g. miljor_app) is strongly recommended.');
    }
    if (!env.DB_HOST || env.DB_HOST === 'localhost' || env.DB_HOST === '127.0.0.1') {
      warnings.push('DB_HOST is set to localhost in production. Ensure production database is on a managed, isolated private subnet.');
    }
  }

  // 4. CORS & Allowed Origins Validation
  if (isProduction) {
    const allowedOrigins = env.ALLOWED_ORIGINS || '';
    if (!allowedOrigins.trim()) {
      errors.push('ALLOWED_ORIGINS must be explicitly configured in production (cannot be empty).');
    } else {
      const origins = allowedOrigins.split(',').map((o) => o.trim()).filter(Boolean);
      if (origins.includes('*')) {
        errors.push('ALLOWED_ORIGINS cannot contain wildcard (*) in production environment.');
      } else {
        for (const origin of origins) {
          if (!validateHttpUrl(origin, false)) {
            errors.push('ALLOWED_ORIGINS contains an invalid URL entry.');
            break;
          }
        }
      }
    }
  }

  // 5. Production URLs, Cryptography & Webhook Secrets
  if (isProduction) {
    const frontendUrl = (env.FRONTEND_URL || '').trim();
    if (!frontendUrl) {
      errors.push('FRONTEND_URL is required in production environment.');
    } else if (!validateHttpUrl(frontendUrl, true)) {
      errors.push('FRONTEND_URL must be a valid https:// URL in production.');
    } else {
      const host = new URL(frontendUrl).hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
        errors.push('FRONTEND_URL cannot point to localhost in production.');
      }
    }

    validateHex256Key(env, 'OTP_HMAC_SECRET', errors);
    validateBankEncryptionKey(env, errors);

    const webhookSecret = (env.SAFEPAY_WEBHOOK_SECRET || '').trim();
    if (!webhookSecret) {
      errors.push('SAFEPAY_WEBHOOK_SECRET is required in production environment.');
    } else if (webhookSecret.length < 16 || KNOWN_PLACEHOLDER_SECRETS.has(webhookSecret.toLowerCase())) {
      errors.push('SAFEPAY_WEBHOOK_SECRET must be a strong non-placeholder secret (minimum 16 characters).');
    }
  }

  // 6. Safepay Sandbox vs Production Enclosure & Money Movement Safety
  const safepayEnv = env.SAFEPAY_ENV || 'sandbox';
  if (safepayEnv === 'production') {
    if (env.ALLOW_EXTERNAL_MONEY_MOVEMENT !== 'true') {
      warnings.push('SAFEPAY_ENV is set to production, but external money movement is disabled. Safe sandbox or mock adapters should be used until commercial approval.');
    }
  }

  if (env.ALLOW_EXTERNAL_MONEY_MOVEMENT !== undefined && String(env.ALLOW_EXTERNAL_MONEY_MOVEMENT).trim() !== '') {
    const moneyFlag = String(env.ALLOW_EXTERNAL_MONEY_MOVEMENT).trim().toLowerCase();
    if (moneyFlag !== 'false' && moneyFlag !== 'true') {
      errors.push("ALLOW_EXTERNAL_MONEY_MOVEMENT must be 'false' or 'true'.");
    }
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings
  };
}

/**
 * Asserts production readiness and throws a detailed error if validation fails.
 * Never includes raw secret values in the thrown error message.
 *
 * @param {Object} [env=process.env]
 * @throws {Error}
 */
function assertProductionReadiness(env = process.env) {
  const result = validateEnvironment(env);
  if (!result.isValid) {
    const message = `[FATAL CONFIGURATION ERROR] Environment validation failed with ${result.errors.length} error(s):\n  - ${result.errors.join('\n  - ')}`;
    const err = new Error(message);
    err.code = 'INVALID_CONFIGURATION';
    err.errors = result.errors;
    throw err;
  }
  return true;
}

module.exports = {
  validateEnvironment,
  assertProductionReadiness,
  KNOWN_PLACEHOLDER_SECRETS,
  KNOWN_HEX_PLACEHOLDERS
};
