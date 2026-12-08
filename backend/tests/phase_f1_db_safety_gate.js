'use strict';
// =============================================================================
// backend/tests/phase_f1_db_safety_gate.js
// Pure, zero-DB, zero-network, zero-FS-mutation unit verification gate for
// Phase F1 (17 preserved assertions) + Phase F1R-2 regression assertions.
// =============================================================================
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const EventEmitter = require('node:events');

let f1Passed = 0;
let f1r2Passed = 0;

function passF1(name) {
  f1Passed += 1;
  console.log(`  [PASS F1-${String(f1Passed).padStart(2, '0')}] ${name}`);
}

function passF1R2(name) {
  f1r2Passed += 1;
  console.log(`  [PASS F1R2-${String(f1r2Passed).padStart(2, '0')}] ${name}`);
}

function loadWithMocks(relPathFromBackend, mocks) {
  const fullPath = path.resolve(__dirname, '..', relPathFromBackend);
  const mod = new Module(fullPath, module);
  mod.filename = fullPath;
  mod.paths = Module._nodeModulePaths(path.dirname(fullPath));
  const src = fs.readFileSync(fullPath, 'utf8');
  new Function('module', 'exports', 'require', '__filename', '__dirname', src)(
    mod,
    mod.exports,
    (id) => {
      if (Object.prototype.hasOwnProperty.call(mocks, id)) return mocks[id];
      return mod.require(id);
    },
    fullPath,
    path.dirname(fullPath)
  );
  return mod.exports;
}

async function run() {
  console.log('================================================================================');
  console.log('MILJOR PHASE F1 + F1R-2: PURE ZERO-DB DATABASE & MIGRATION SAFETY GATE');
  console.log('================================================================================');

  // ---------------------------------------------------------------------------
  // SECTION A: 17 PRESERVED PHASE F1 ASSERTIONS
  // ---------------------------------------------------------------------------
  const { buildMigrationConnectionConfig } = require('../database/runMigrations');
  const { scanMigrations, checkAppliedHistory } = require('../database/migrationManifest');
  const runMigSrc = fs.readFileSync(path.resolve(__dirname, '../database/runMigrations.js'), 'utf8');
  const dbSrc = fs.readFileSync(path.resolve(__dirname, '../src/config/db.js'), 'utf8');

  // DB-F01 (7 preserved assertions)
  const cfgDefault = buildMigrationConnectionConfig(undefined, {
    DB_HOST: 'db.example.internal', DB_USER: 'migrator', DB_PASSWORD: 'x', DB_NAME: 'miljor_prod'
  });
  assert.equal(cfgDefault.port, 3306);
  assert.equal(cfgDefault.database, 'miljor_prod');
  assert.equal(cfgDefault.timezone, 'Z');
  assert.equal(cfgDefault.multipleStatements, true);
  assert.equal(cfgDefault.ssl, undefined);
  passF1('DB-F01: Default migration config uses port 3306, UTC timezone, multipleStatements, no SSL');

  const cfgCloud = buildMigrationConnectionConfig(undefined, {
    DB_HOST: 'cloud.mysql.internal', DB_PORT: '25060', DB_USER: 'migrator', DB_PASSWORD: 'x',
    DB_NAME: 'miljor_prod', DB_SSL: 'true', DB_SSL_CA: '-----BEGIN CERT-----\\nABC\\n-----END CERT-----'
  });
  assert.equal(cfgCloud.port, 25060);
  passF1('DB-F01: Cloud DB_PORT (25060) parsed accurately');

  assert.deepEqual(cfgCloud.ssl, {
    rejectUnauthorized: true,
    ca: '-----BEGIN CERT-----\nABC\n-----END CERT-----'
  });
  passF1('DB-F01: DB_SSL + DB_SSL_CA preserves rejectUnauthorized:true and newline decoding');

  const cfgTest = buildMigrationConnectionConfig(undefined, { NODE_ENV: 'test' });
  assert.equal(cfgTest.database, 'miljor_test_db');
  const cfgOverride = buildMigrationConnectionConfig('explicit_target_db', { NODE_ENV: 'test' });
  assert.equal(cfgOverride.database, 'explicit_target_db');
  passF1('DB-F01: NODE_ENV=test resolves miljor_test_db and explicit targetDb takes precedence');

  assert.throws(() => buildMigrationConnectionConfig(undefined, { DB_PORT: '99999' }), { code: 'INVALID_DB_CONFIG' });
  passF1('DB-F01: Invalid DB_PORT fails closed with INVALID_DB_CONFIG');

  assert.throws(() => buildMigrationConnectionConfig(undefined, { DB_SSL: 'maybe' }), { code: 'INVALID_DB_CONFIG' });
  passF1('DB-F01: Invalid DB_SSL fails closed with INVALID_DB_CONFIG');

  assert.ok(runMigSrc.includes("SET time_zone = '+00:00'") && runMigSrc.includes('SELECT GET_LOCK'));
  passF1('DB-F01: runMigrations enforces UTC session timezone and advisory GET_LOCK');

  // DB-F02 (4 preserved assertions)
  const manifest = scanMigrations();
  assert.equal(manifest.length, 71, 'All 71 forward migrations must remain intact');
  const appliedOk = manifest.slice(0, 2).map((m) => ({ version: m.version, name: m.filename }));
  const attemptsOk = manifest.slice(0, 2).map((m) => ({
    version: m.version, filename: m.filename, sha256: m.sha256, status: 'APPLIED'
  }));
  assert.deepEqual(checkAppliedHistory(manifest, appliedOk, attemptsOk), { applied: 2, planned: 71 });
  passF1('DB-F02: Manifest discovers 71 forward migrations and accepts valid APPLIED history');

  assert.throws(
    () => checkAppliedHistory(manifest, appliedOk, [{ ...attemptsOk[0], sha256: '0'.repeat(64) }]),
    { code: 'MIGRATION_HISTORY_MISMATCH' }
  );
  passF1('DB-F02: Checksum mismatch fails closed with MIGRATION_HISTORY_MISMATCH');

  assert.throws(
    () => checkAppliedHistory(manifest, appliedOk, [{ ...attemptsOk[0], status: 'FAILED' }]),
    { code: 'MIGRATION_RECOVERY_REQUIRED' }
  );
  passF1('DB-F02: FAILED journal state fails closed with MIGRATION_RECOVERY_REQUIRED');

  assert.throws(
    () => checkAppliedHistory(manifest, appliedOk, [{ ...attemptsOk[0], status: 'RUNNING' }]),
    { code: 'MIGRATION_RECOVERY_REQUIRED' }
  );
  passF1('DB-F02: Interrupted RUNNING journal state fails closed with MIGRATION_RECOVERY_REQUIRED');

  // DB-F03 (2 preserved assertions)
  assert.ok(manifest.every((m) => !m.filename.includes('rollback')));
  passF1('DB-F03: Migration manifest excludes all *_rollback.sql scripts');

  assert.ok(!runMigSrc.includes('_rollback'));
  passF1('DB-F03: runMigrations contains zero automated rollback invocation paths');

  // DB-F04 (4 preserved assertions)
  let dbHealthy = false;
  const mockDb = {
    query: async () => {
      if (!dbHealthy) {
        const e = new Error('connect ECONNREFUSED');
        e.code = 'ECONNREFUSED';
        throw e;
      }
      return [[{ alive: 1 }]];
    }
  };
  const hc = loadWithMocks('src/controllers/healthController.js', { '../config/db': mockDb });
  const makeRes = () => {
    const out = { statusCode: null, body: null };
    return { status(c) { out.statusCode = c; return this; }, json(b) { out.body = b; return out; }, out };
  };

  const rLive = makeRes();
  hc.getLiveness({}, rLive);
  assert.equal(rLive.out.statusCode, 200);
  assert.equal(rLive.out.body.status, 'UP');
  passF1('DB-F04: /health/live remains 200 UP independently of DB state');

  const rDown = makeRes();
  await hc.getReadiness({}, rDown);
  assert.equal(rDown.out.statusCode, 503);
  assert.equal(rDown.out.body.status, 'NOT_READY');
  assert.equal(rDown.out.body.database, 'DISCONNECTED');
  passF1('DB-F04: /health/ready returns 503 NOT_READY when DB query fails');

  dbHealthy = true;
  const rUp = makeRes();
  await hc.getReadiness({}, rUp);
  assert.equal(rUp.out.statusCode, 200);
  assert.equal(rUp.out.body.status, 'READY');
  assert.equal(rUp.out.body.database, 'CONNECTED');
  passF1('DB-F04: /health/ready recovers to 200 READY when DB becomes healthy');

  assert.ok(dbSrc.includes('pool.getConnectionState'));
  passF1('DB-F04: db.js exposes non-breaking pool.getConnectionState()');

  // ---------------------------------------------------------------------------
  // SECTION B: NEW PHASE F1R-2 REGRESSION ASSERTIONS
  // ---------------------------------------------------------------------------

  // F1R-01: Mocked connection proves connection.end() runs when SET time_zone rejects
  // AND primary error is preserved even if connection.end() also fails.
  let endCalls = 0;
  let releaseLockCalls = 0;
  const mockMysqlTzFail = {
    createConnection: async () => ({
      query: async (sql) => {
        if (sql.includes("SET time_zone")) throw new Error('TZ_SETUP_FAILED');
        if (sql.includes('RELEASE_LOCK')) releaseLockCalls++;
        return [[{}]];
      },
      end: async () => {
        endCalls++;
        throw new Error('SECONDARY_CLOSE_ERROR');
      }
    })
  };
  const mockedRunner = loadWithMocks('database/runMigrations.js', {
    'mysql2/promise': mockMysqlTzFail,
    dotenv: { config: () => ({}) }
  });
  await assert.rejects(
    () => mockedRunner.runMigrations('miljor_test_db'),
    /TZ_SETUP_FAILED/
  );
  assert.equal(endCalls, 1, 'connection.end() must be called once when SET time_zone fails');
  assert.equal(releaseLockCalls, 0, 'RELEASE_LOCK must not run if lock was never acquired');
  passF1R2('F1R-01: connection.end() executes on SET time_zone failure and preserves primary error');

  // F1R-02: Mocked mysql2 pool proves honest last-known-event semantics & connection error transition
  const fakeInnerPool = new EventEmitter();
  const fakePool = {
    pool: fakeInnerPool,
    getConnection: () => Promise.resolve({ release() {} })
  };
  const mockedDb = loadWithMocks('src/config/db.js', {
    'mysql2/promise': { createPool: () => fakePool },
    dotenv: { config: () => ({}) }
  });
  await new Promise((r) => setImmediate(r));
  const stConnected = mockedDb.getConnectionState();
  assert.equal(stConnected.lastKnownStatus, 'CONNECTED');
  assert.equal(stConnected.authoritative, false);
  assert.equal(stConnected.scope, 'LAST_KNOWN_EVENT');

  const fakeConn = new EventEmitter();
  fakeConn.query = () => {};
  fakeInnerPool.emit('connection', fakeConn);
  fakeConn.emit('error', Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }));
  const stDisconnected = mockedDb.getConnectionState();
  assert.equal(stDisconnected.lastKnownStatus, 'DISCONNECTED');
  assert.equal(stDisconnected.lastErrorCode, 'PROTOCOL_CONNECTION_LOST');
  passF1R2('F1R-02: db.getConnectionState() marks non-authoritative LAST_KNOWN_EVENT & updates on connection error');

  // F1R-03: Prove Promise.race in healthController handles late query rejection with 0 unhandledRejections
  let unhandledCount = 0;
  const onUnhandled = () => { unhandledCount += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const slowRejectDb = {
      query: () => new Promise((_, reject) => {
        setTimeout(() => reject(new Error('LATE_DB_REJECT_AFTER_TIMEOUT')), 2050);
      })
    };
    const hcTimeout = loadWithMocks('src/controllers/healthController.js', { '../config/db': slowRejectDb });
    const rTimeout = makeRes();
    await hcTimeout.getReadiness({}, rTimeout);
    assert.equal(rTimeout.out.statusCode, 503);
    assert.equal(rTimeout.out.body.status, 'NOT_READY');
    // Wait past the 2050ms late rejection to confirm zero unhandledRejection events
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(unhandledCount, 0, 'Late query rejection after Promise.race timeout must not trigger unhandledRejection');
    passF1R2('F1R-03: Confirmed false positive — Promise.race handles late query rejection with 0 unhandledRejections');
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }

  console.log('================================================================================');
  console.log(`PHASE F1 PRESERVED: ${f1Passed}/17 PASS | PHASE F1R-2 REGRESSION: ${f1r2Passed}/3 PASS | TOTAL: ${f1Passed + f1r2Passed}/20 PASS`);
  console.log('================================================================================');
}

run().catch((err) => {
  console.error('Gate failed:', err);
  process.exit(1);
});
