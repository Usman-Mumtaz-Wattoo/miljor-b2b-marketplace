// =============================================================================
// src/config/dbConfig.js
// Phase 2 (ISS-002 / ISS-004 / ISS-005): Pure, Side-Effect-Free Configuration
// Parsers for Database Connection Pool and Scheduler Opt-In Flags.
// =============================================================================

const DEFAULT_DB_PORT = 3306;
const DEFAULT_DB_POOL_LIMIT = 10;
const MAX_DB_POOL_LIMIT = 100;

const SCHEDULER_BOOLEAN_FLAGS = [
  'POOL_EXPIRY_WORKER_ENABLED',
  'POOL_EXPIRY_RUNTIME_APPROVED',
  'IDEMPOTENCY_CLEANUP_WORKER_ENABLED',
  'B6_RECURRING_WORKER_ENABLED',
  'B6_RECURRING_RUNTIME_APPROVED',
  'COLLECTIVE_EXPIRY_WORKER_ENABLED',
  'COLLECTIVE_EXPIRY_RUNTIME_APPROVED'
];

function parseDbPort(rawPort) {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === '') {
    return DEFAULT_DB_PORT;
  }
  const str = String(rawPort).trim();
  if (!/^\d+$/.test(str)) {
    const err = new Error('DB_PORT must be a valid integer between 1 and 65535.');
    err.code = 'INVALID_DB_CONFIG';
    throw err;
  }
  const parsed = Number(str);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    const err = new Error('DB_PORT must be a valid integer between 1 and 65535.');
    err.code = 'INVALID_DB_CONFIG';
    throw err;
  }
  return parsed;
}

function parseDbSsl(rawSsl, rawCa) {
  if (rawSsl === undefined || rawSsl === null || String(rawSsl).trim() === '') {
    return undefined;
  }
  const normalized = String(rawSsl).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0') {
    return undefined;
  }
  if (normalized === 'true' || normalized === '1') {
    const sslConfig = { rejectUnauthorized: true };
    if (rawCa && String(rawCa).trim() !== '') {
      sslConfig.ca = String(rawCa).replace(/\\n/g, '\n');
    }
    return sslConfig;
  }
  const err = new Error("DB_SSL must be a valid boolean ('true', 'false', '1', or '0').");
  err.code = 'INVALID_DB_CONFIG';
  throw err;
}

function parseDbPoolLimit(rawLimit, env = {}) {
  if (rawLimit === undefined || rawLimit === null || String(rawLimit).trim() === '') {
    return String(env.VERCEL || '').trim() === '1' ? 4 : DEFAULT_DB_POOL_LIMIT;
  }
  const str = String(rawLimit).trim();
  if (!/^\d+$/.test(str)) {
    const err = new Error(`DB_POOL_LIMIT must be a positive integer between 1 and ${MAX_DB_POOL_LIMIT}.`);
    err.code = 'INVALID_DB_CONFIG';
    throw err;
  }
  const parsed = Number(str);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_DB_POOL_LIMIT) {
    const err = new Error(`DB_POOL_LIMIT must be a positive integer between 1 and ${MAX_DB_POOL_LIMIT}.`);
    err.code = 'INVALID_DB_CONFIG';
    throw err;
  }
  return parsed;
}

function resolveDbName(env = process.env) {
  if (env.NODE_ENV === 'test') {
    return env.TEST_DB_NAME || 'miljor_test_db';
  }
  if (env.NODE_ENV === 'sandbox') {
    return env.SANDBOX_DB_NAME || 'miljor_sandbox_db';
  }
  return env.DB_NAME || 'miljor_db';
}

function buildDbPoolConfig(env = process.env) {
  const dbName = resolveDbName(env);
  const port = parseDbPort(env.DB_PORT);
  const connectionLimit = parseDbPoolLimit(env.DB_POOL_LIMIT, env);
  const ssl = parseDbSsl(env.DB_SSL, env.DB_SSL_CA);

  const config = {
    host: env.DB_HOST || 'localhost',
    port,
    user: env.DB_USER || 'root',
    password: env.DB_PASSWORD || '',
    database: dbName,
    waitForConnections: true,
    connectionLimit,
    queueLimit: 0,
    timezone: 'Z' // Authoritative UTC timestamp convention
  };

  if (ssl) {
    config.ssl = ssl;
  }

  return config;
}

function parseStrictWorkerFlag(env, flagName) {
  const raw = env[flagName];
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return false;
  }
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  const err = new Error(`Invalid boolean value for ${flagName}. Expected 'true' or 'false'.`);
  err.code = 'INVALID_SCHEDULER_CONFIG';
  throw err;
}

module.exports = {
  DEFAULT_DB_PORT,
  DEFAULT_DB_POOL_LIMIT,
  MAX_DB_POOL_LIMIT,
  SCHEDULER_BOOLEAN_FLAGS,
  parseDbPort,
  parseDbSsl,
  parseDbPoolLimit,
  resolveDbName,
  buildDbPoolConfig,
  parseStrictWorkerFlag
};
