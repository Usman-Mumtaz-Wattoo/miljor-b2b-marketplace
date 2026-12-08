// =============================================================================
// tests/phase2_config_scheduler_env_gate.js
// Phase 2 Verification Gate:
//   - ISS-002: Database Configuration (DB_PORT, DB_SSL, DB_POOL_LIMIT)
//   - ISS-004: Background Scheduler Safety (opt-in, dual-opt-in, shutdown, money guard)
//   - ISS-005: Production Environment Validation (fail-fast, formats, redaction, dev/test compat)
// Runs strictly against miljor_test_db (read-only SELECT DATABASE() check).
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const assert = require('assert');
const {
  DEFAULT_DB_PORT,
  DEFAULT_DB_POOL_LIMIT,
  parseDbPort,
  parseDbSsl,
  parseDbPoolLimit,
  resolveDbName,
  buildDbPoolConfig
} = require('../src/config/dbConfig');
const {
  validateEnvironment,
  assertProductionReadiness
} = require('../src/config/envValidator');
const db = require('../src/config/db');
const {
  startScheduler,
  stopScheduler,
  getSchedulerStatus,
  resolveWorkerActivation
} = require('../src/services/schedulerService');

async function run() {
  let passed = 0;
  const ok = (label) => {
    passed += 1;
    console.log(`PASS [${passed}]: ${label}`);
  };

  // Verify isolated test DB connection
  const [dbRows] = await db.query('SELECT DATABASE() AS db_name');
  assert.strictEqual(dbRows[0].db_name, 'miljor_test_db', 'Must connect strictly to miljor_test_db');
  ok('Isolated test database verified (SELECT DATABASE() === miljor_test_db)');

  // ===========================================================================
  // SECTION 1: ISS-002 — DATABASE CONFIGURATION
  // ===========================================================================
  {
    // Defaults when absent
    const defaultCfg = buildDbPoolConfig({});
    assert.strictEqual(defaultCfg.port, DEFAULT_DB_PORT);
    assert.strictEqual(defaultCfg.connectionLimit, DEFAULT_DB_POOL_LIMIT);
    assert.strictEqual(defaultCfg.ssl, undefined);
    assert.strictEqual(defaultCfg.database, 'miljor_db');
    assert.strictEqual(defaultCfg.timezone, 'Z');
    ok('ISS-002: Missing variables use safe backward-compatible defaults');

    // Valid custom port
    assert.strictEqual(parseDbPort('3307'), 3307);
    assert.strictEqual(parseDbPort('25060'), 25060);
    assert.strictEqual(parseDbPort(''), 3306);
    ok('ISS-002: Valid custom DB_PORT values parsed accurately');

    // Invalid ports rejected
    for (const badPort of ['0', '65536', '-1', 'abc', '3306.5', '3306px']) {
      assert.throws(() => parseDbPort(badPort), (err) => err.code === 'INVALID_DB_CONFIG', `Should reject port ${badPort}`);
    }
    ok('ISS-002: Invalid DB_PORT values strictly rejected');

    // SSL enabled & disabled parsing
    assert.strictEqual(parseDbSsl(undefined), undefined);
    assert.strictEqual(parseDbSsl(''), undefined);
    assert.strictEqual(parseDbSsl('false'), undefined);
    assert.strictEqual(parseDbSsl('0'), undefined);
    assert.deepStrictEqual(parseDbSsl('true'), { rejectUnauthorized: true });
    assert.deepStrictEqual(parseDbSsl('1'), { rejectUnauthorized: true });
    assert.deepStrictEqual(parseDbSsl('TRUE'), { rejectUnauthorized: true });
    const sslWithCa = parseDbSsl('true', 'LINE1\\nLINE2');
    assert.strictEqual(sslWithCa.rejectUnauthorized, true);
    assert.strictEqual(sslWithCa.ca, 'LINE1\nLINE2');
    ok('ISS-002: DB_SSL enabled/disabled and CA certificate parsing preserve strict TLS verification');

    // Invalid SSL booleans rejected
    for (const badSsl of ['yes', 'no', 'enabled', '2', 'on', 'off']) {
      assert.throws(() => parseDbSsl(badSsl), (err) => err.code === 'INVALID_DB_CONFIG', `Should reject DB_SSL=${badSsl}`);
    }
    ok('ISS-002: Arbitrary non-boolean DB_SSL strings strictly rejected');

    // Valid pool limits
    assert.strictEqual(parseDbPoolLimit(undefined), 10);
    assert.strictEqual(parseDbPoolLimit('1'), 1);
    assert.strictEqual(parseDbPoolLimit('25'), 25);
    assert.strictEqual(parseDbPoolLimit('100'), 100);
    ok('ISS-002: Valid DB_POOL_LIMIT values parsed accurately');

    // Invalid pool limits rejected
    for (const badLimit of ['0', '-5', '101', 'abc', '10.5', 'Infinity']) {
      assert.throws(() => parseDbPoolLimit(badLimit), (err) => err.code === 'INVALID_DB_CONFIG', `Should reject pool limit ${badLimit}`);
    }
    ok('ISS-002: Zero, negative, over-max, and non-numeric DB_POOL_LIMIT values rejected');

    // Backward compatibility of DB name resolution
    assert.strictEqual(resolveDbName({ NODE_ENV: 'development' }), 'miljor_db');
    assert.strictEqual(resolveDbName({ NODE_ENV: 'test' }), 'miljor_test_db');
    assert.strictEqual(resolveDbName({ NODE_ENV: 'sandbox' }), 'miljor_sandbox_db');
    const cloudCfg = buildDbPoolConfig({
      NODE_ENV: 'production',
      DB_HOST: 'db.internal.miljor.pk',
      DB_PORT: '25060',
      DB_SSL: 'true',
      DB_POOL_LIMIT: '25',
      DB_NAME: 'miljor_prod'
    });
    assert.strictEqual(cloudCfg.port, 25060);
    assert.strictEqual(cloudCfg.connectionLimit, 25);
    assert.deepStrictEqual(cloudCfg.ssl, { rejectUnauthorized: true });
    assert.strictEqual(cloudCfg.database, 'miljor_prod');
    ok('ISS-002: Cloud MySQL pool config preserves existing dev/test/sandbox routing');
  }

  // ===========================================================================
  // SECTION 2: ISS-004 — BACKGROUND SCHEDULER SAFETY
  // ===========================================================================
  {
    stopScheduler();

    // Missing flags -> all workers disabled
    const defaultAct = resolveWorkerActivation({});
    assert.deepStrictEqual(defaultAct, {
      poolExpiryEnabled: false,
      idempotencyCleanupEnabled: false,
      recurringEnabled: false,
      collectiveExpiryEnabled: false
    });
    const resDefault = startScheduler({});
    assert.strictEqual(resDefault.started, true);
    assert.strictEqual(resDefault.activeCount, 0);
    assert.deepStrictEqual(getSchedulerStatus(), { started: true, activeCount: 0, workers: [] });
    ok('ISS-004: Missing flags leave all background workers disabled by default');

    // Duplicate startup prevention
    const dupRes = startScheduler({});
    assert.strictEqual(dupRes.started, false);
    assert.strictEqual(dupRes.duplicate, true);
    stopScheduler();
    assert.deepStrictEqual(getSchedulerStatus(), { started: false, activeCount: 0, workers: [] });
    ok('ISS-004: Duplicate scheduler startup prevented and stopScheduler resets state cleanly');

    // Explicit false -> all disabled
    const explicitFalse = resolveWorkerActivation({
      POOL_EXPIRY_WORKER_ENABLED: 'false',
      POOL_EXPIRY_RUNTIME_APPROVED: 'false',
      IDEMPOTENCY_CLEANUP_WORKER_ENABLED: 'false',
      B6_RECURRING_WORKER_ENABLED: 'false',
      B6_RECURRING_RUNTIME_APPROVED: 'false',
      COLLECTIVE_EXPIRY_WORKER_ENABLED: 'false',
      COLLECTIVE_EXPIRY_RUNTIME_APPROVED: 'false',
      ALLOW_EXTERNAL_MONEY_MOVEMENT: 'false'
    });
    assert.strictEqual(Object.values(explicitFalse).some(Boolean), false);
    ok('ISS-004: Explicit false flags keep all workers disabled');

    // Dual-opt-in enforcement (single flag true is insufficient)
    const halfOptIn = resolveWorkerActivation({
      POOL_EXPIRY_WORKER_ENABLED: 'true',
      B6_RECURRING_WORKER_ENABLED: 'true',
      COLLECTIVE_EXPIRY_WORKER_ENABLED: 'true'
    });
    assert.strictEqual(halfOptIn.poolExpiryEnabled, false);
    assert.strictEqual(halfOptIn.recurringEnabled, false);
    assert.strictEqual(halfOptIn.collectiveExpiryEnabled, false);
    ok('ISS-004: Dual-opt-in strictly enforced for pool expiry, recurring, and collective workers');

    // Explicit opt-in true starts worker and clean shutdown stops it
    try {
      const startedRes = startScheduler({
        POOL_EXPIRY_WORKER_ENABLED: 'true',
        POOL_EXPIRY_RUNTIME_APPROVED: 'true',
        IDEMPOTENCY_CLEANUP_WORKER_ENABLED: 'true',
        ALLOW_EXTERNAL_MONEY_MOVEMENT: 'false'
      });
      assert.strictEqual(startedRes.started, true);
      assert.strictEqual(startedRes.activeCount, 2);
      assert.deepStrictEqual(startedRes.workers, ['pool_expiry', 'idempotency_cleanup']);
    } finally {
      const stopRes = stopScheduler();
      assert.strictEqual(stopRes.stoppedCount, 2);
      assert.strictEqual(getSchedulerStatus().activeCount, 0);
    }
    ok('ISS-004: Explicit dual-opt-in activates only authorized workers and stops cleanly');

    // Invalid boolean flag values rejected
    for (const badVal of ['yes', '1', 'on', 'enabled']) {
      assert.throws(
        () => resolveWorkerActivation({ POOL_EXPIRY_WORKER_ENABLED: badVal }),
        (err) => err.code === 'INVALID_SCHEDULER_CONFIG',
        `Should reject invalid worker flag ${badVal}`
      );
    }
    ok('ISS-004: Invalid scheduler flag values strictly rejected');

    // External money movement forbidden
    assert.throws(
      () => resolveWorkerActivation({ ALLOW_EXTERNAL_MONEY_MOVEMENT: 'true' }),
      (err) => err.code === 'EXTERNAL_MONEY_MOVEMENT_FORBIDDEN'
    );
    ok('ISS-004: Scheduler refuses startup if ALLOW_EXTERNAL_MONEY_MOVEMENT=true');
  }

  // ===========================================================================
  // SECTION 3: ISS-005 — PRODUCTION ENVIRONMENT VALIDATION
  // ===========================================================================
  {
    const validProdEnv = {
      NODE_ENV: 'production',
      PORT: '5000',
      JWT_SECRET: 'prod_jwt_secret_9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d',
      DB_HOST: 'miljor-prod.rds.internal',
      DB_PORT: '3306',
      DB_SSL: 'true',
      DB_POOL_LIMIT: '25',
      DB_USER: 'miljor_app',
      DB_PASSWORD: 'StrongProdDbPassword!2026',
      ALLOWED_ORIGINS: 'https://miljor.pk,https://app.miljor.pk',
      FRONTEND_URL: 'https://app.miljor.pk',
      OTP_HMAC_SECRET: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
      BANK_DATA_ENCRYPTION_KEY: '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0',
      SAFEPAY_WEBHOOK_SECRET: 'whsec_prod_verified_secret_key_99887766',
      ALLOW_EXTERNAL_MONEY_MOVEMENT: 'false'
    };

    const validRes = validateEnvironment(validProdEnv);
    assert.strictEqual(validRes.isValid, true, `Expected valid prod env, got errors: ${validRes.errors.join('; ')}`);
    assert.strictEqual(validRes.errors.length, 0);
    assert.strictEqual(assertProductionReadiness(validProdEnv), true);
    ok('ISS-005: Valid complete production configuration passes fail-fast validation');

    // BANK_DATA_ENCRYPTION_KEY compatibility across all 3 formats supported by encryptionService.js
    const validBase64Key = Buffer.from('9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1a0', 'hex').toString('base64');
    assert.strictEqual(validBase64Key.length, 44);
    assert.strictEqual(
      validateEnvironment({ ...validProdEnv, BANK_DATA_ENCRYPTION_KEY: validBase64Key }).isValid,
      true,
      'Valid 44-char canonical Base64 32-byte key must pass'
    );

    const validUtf8Key = 'MilJor2026_BankKey_32Bytes_Safe!';
    assert.strictEqual(Buffer.byteLength(validUtf8Key, 'utf8'), 32);
    assert.strictEqual(
      validateEnvironment({ ...validProdEnv, BANK_DATA_ENCRYPTION_KEY: validUtf8Key }).isValid,
      true,
      'Valid exact 32-byte UTF-8 key must pass'
    );
    ok('ISS-005: BANK_DATA_ENCRYPTION_KEY accepts valid 64-char hex, 44-char Base64, and 32-byte UTF-8 keys');

    // Invalid BANK_DATA_ENCRYPTION_KEY cases rejected without leaking key material
    const invalidBankKeys = [
      { label: 'empty', value: '' },
      { label: 'hex_placeholder', value: '0000000000000000000000000000000000000000000000000000000000000000' },
      { label: 'invalid_hex_chars', value: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' },
      { label: 'invalid_hex_length', value: '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a39281706f5e4d3c2b1' },
      { label: 'invalid_base64_padding', value: validBase64Key.slice(0, 43) + 'A' },
      { label: 'non_canonical_base64', value: validBase64Key.slice(0, 42) + 'B=' },
      { label: 'low_entropy_base64', value: Buffer.alloc(32, 0x41).toString('base64') },
      { label: 'utf8_31_bytes', value: 'MilJor2026_BankKey_31Bytes_Bad!' },
      { label: 'utf8_33_bytes', value: 'MilJor2026_BankKey_33Bytes_Bad!!x' },
      { label: 'utf8_low_entropy', value: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }
    ];
    for (const tc of invalidBankKeys) {
      const r = validateEnvironment({ ...validProdEnv, BANK_DATA_ENCRYPTION_KEY: tc.value });
      assert.strictEqual(r.isValid, false, `Should reject invalid BANK_DATA_ENCRYPTION_KEY (${tc.label})`);
      assert.ok(r.errors.some((e) => e.includes('BANK_DATA_ENCRYPTION_KEY')), `Error must reference BANK_DATA_ENCRYPTION_KEY for ${tc.label}`);
      if (tc.value) {
        assert.strictEqual(r.errors.join(' ').includes(tc.value), false, `Must not leak key material for ${tc.label}`);
      }
    }
    ok('ISS-005: Malformed hex/Base64, wrong UTF-8 byte length, and low-entropy encryption keys rejected with redaction');

    // Missing required production vars
    const missingProd = validateEnvironment({ NODE_ENV: 'production' });
    assert.strictEqual(missingProd.isValid, false);
    for (const expectedKey of [
      'JWT_SECRET',
      'DB_PASSWORD',
      'ALLOWED_ORIGINS',
      'FRONTEND_URL',
      'OTP_HMAC_SECRET',
      'BANK_DATA_ENCRYPTION_KEY',
      'SAFEPAY_WEBHOOK_SECRET'
    ]) {
      assert.ok(
        missingProd.errors.some((e) => e.includes(expectedKey)),
        `Missing production variable ${expectedKey} must produce an error`
      );
    }
    ok('ISS-005: All required production variables fail fast when missing');

    // Invalid formats (URL, hex keys, port, DB_SSL, scheduler flags)
    const badFormatEnv = {
      ...validProdEnv,
      PORT: '99999',
      DB_PORT: 'not_a_port',
      DB_SSL: 'yes',
      DB_POOL_LIMIT: '0',
      FRONTEND_URL: 'http://localhost:3000',
      ALLOWED_ORIGINS: 'not-a-url',
      OTP_HMAC_SECRET: 'short_not_hex',
      BANK_DATA_ENCRYPTION_KEY: '0000000000000000000000000000000000000000000000000000000000000000',
      SAFEPAY_WEBHOOK_SECRET: 'short',
      POOL_EXPIRY_WORKER_ENABLED: 'yes'
    };
    const badRes = validateEnvironment(badFormatEnv);
    assert.strictEqual(badRes.isValid, false);
    assert.ok(badRes.errors.length >= 9, `Expected >=9 format errors, got ${badRes.errors.length}`);
    ok('ISS-005: Invalid URLs, ports, hex keys, pool limits, and boolean flags rejected');

    // Secret redaction check — raw secret values must NEVER appear in errors or thrown messages
    const sensitiveValues = [
      'MY_SUPER_SECRET_JWT_12345',
      'MY_SECRET_DB_PASS_999',
      'MY_SECRET_WEBHOOK_VAL_888',
      'MY_BAD_OTP_SECRET_777',
      'MY_BAD_BANK_KEY_666'
    ];
    let thrownMsg = '';
    try {
      assertProductionReadiness({
        NODE_ENV: 'production',
        JWT_SECRET: sensitiveValues[0],
        DB_PASSWORD: sensitiveValues[1],
        SAFEPAY_WEBHOOK_SECRET: sensitiveValues[2],
        OTP_HMAC_SECRET: sensitiveValues[3],
        BANK_DATA_ENCRYPTION_KEY: sensitiveValues[4],
        ALLOWED_ORIGINS: '*',
        FRONTEND_URL: 'http://insecure.example.com'
      });
    } catch (err) {
      thrownMsg = err.message;
    }
    assert.ok(thrownMsg.length > 0, 'Expected assertProductionReadiness to throw');
    for (const secretVal of sensitiveValues) {
      assert.strictEqual(thrownMsg.includes(secretVal), false, `Secret value leaked in error message!`);
    }
    ok('ISS-005: Zero raw secret values leaked in validation errors or thrown messages');

    // Development & test environments remain compatible without production secrets
    const devRes = validateEnvironment({
      NODE_ENV: 'development',
      JWT_SECRET: 'local_dev_jwt_secret'
    });
    assert.strictEqual(devRes.isValid, true);
    const testRes = validateEnvironment({
      NODE_ENV: 'test',
      JWT_SECRET: 'local_test_jwt_secret'
    });
    assert.strictEqual(testRes.isValid, true);
    ok('ISS-005: Development and test environments remain compatible without production secrets');
  }

  console.log(`\nPhase 2 Gate (ISS-002 / ISS-004 / ISS-005): ${passed}/${passed} assertions passed`);
}

run()
  .then(() => db.end())
  .catch((err) => {
    console.error('Phase 2 Gate failed:', err);
    return db.end().then(() => process.exit(1));
  });
