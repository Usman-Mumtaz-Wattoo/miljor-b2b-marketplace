const mysql = require('mysql2/promise');
require('dotenv').config();
const {
  DEFAULT_DB_PORT,
  DEFAULT_DB_POOL_LIMIT,
  MAX_DB_POOL_LIMIT,
  parseDbPort,
  parseDbSsl,
  parseDbPoolLimit,
  resolveDbName,
  buildDbPoolConfig
} = require('./dbConfig');

const poolConfig = buildDbPoolConfig(process.env);
const dbName = poolConfig.database;
const pool = mysql.createPool(poolConfig);

const connectionState = {
  status: 'INITIALIZING',
  lastKnownStatus: 'INITIALIZING',
  authoritative: false,
  scope: 'LAST_KNOWN_EVENT',
  lastErrorCode: null,
  updatedAt: new Date().toISOString()
};

const updateLastKnownState = (nextStatus, errorCode = null) => {
  connectionState.status = nextStatus;
  connectionState.lastKnownStatus = nextStatus;
  connectionState.lastErrorCode = errorCode;
  connectionState.updatedAt = new Date().toISOString();
};

// Enforce authoritative UTC session timezone on every physical MySQL connection (OBS-16, OBS-22)
pool.pool.on('connection', (connection) => {
  connection.query("SET time_zone = '+00:00'");
  updateLastKnownState('CONNECTED', null);
  if (typeof connection.on === 'function') {
    connection.on('error', (err) => {
      updateLastKnownState('DISCONNECTED', err?.code || 'DB_CONNECTION_ERROR');
    });
  }
});

// Test Database Connection (bounded startup probe on CLI; skip eager cold-start probe on Vercel serverless)
if (process.env.VERCEL !== '1') {
  pool.getConnection()
    .then(connection => {
      updateLastKnownState('CONNECTED', null);
      console.log(`✅ MySQL Database connected successfully to ${dbName}!`);
      connection.release();
    })
    .catch(err => {
      updateLastKnownState('DISCONNECTED', err?.code || 'DB_CONNECT_ERROR');
      console.error('❌ Database Connection Failed:', err.message);
    });
}

pool.getConnectionState = () => ({ ...connectionState });

pool.DEFAULT_DB_PORT = DEFAULT_DB_PORT;
pool.DEFAULT_DB_POOL_LIMIT = DEFAULT_DB_POOL_LIMIT;
pool.MAX_DB_POOL_LIMIT = MAX_DB_POOL_LIMIT;
pool.parseDbPort = parseDbPort;
pool.parseDbSsl = parseDbSsl;
pool.parseDbPoolLimit = parseDbPoolLimit;
pool.resolveDbName = resolveDbName;
pool.buildDbPoolConfig = buildDbPoolConfig;

module.exports = pool;
