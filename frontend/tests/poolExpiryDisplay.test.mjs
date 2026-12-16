import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isPoolDisplayExpired,
  getPoolDisplayStatus,
  isPoolDisplayActive,
} from '../src/utils/poolExpiryDisplay.js';

const NOW_ISO = '2026-12-11T00:00:00.000Z';

test('Expired ACTIVE pool displays EXPIRED in card/Details modal and is excluded from active count', () => {
  const expiredActive = {
    code: 'MJ-POOL-7BC99D79731A',
    type: 'REGULAR',
    status: 'ACTIVE',
    expires_at: '2026-12-10T18:00:00.000Z',
    quantity_current: 10,
    quantity_target: 50,
  };

  assert.equal(isPoolDisplayExpired(expiredActive, NOW_ISO), true);
  assert.deepEqual(getPoolDisplayStatus(expiredActive, NOW_ISO), {
    label: 'EXPIRED',
    tone: 'closed',
    isExpiredActive: true,
  });
  assert.equal(isPoolDisplayActive(expiredActive, NOW_ISO), false);
  // Underlying stored status is never mutated (Qualify Pool eligibility preserved)
  assert.equal(expiredActive.status, 'ACTIVE');
});

test('Unexpired ACTIVE pool remains ACTIVE/live and counted as active', () => {
  const livePool = {
    code: 'MJ-POOL-LIVE',
    type: 'REGULAR',
    status: 'ACTIVE',
    expires_at: '2026-12-12T18:00:00.000Z',
  };

  assert.equal(isPoolDisplayExpired(livePool, NOW_ISO), false);
  assert.deepEqual(getPoolDisplayStatus(livePool, NOW_ISO), {
    label: 'ACTIVE',
    tone: 'live',
    isExpiredActive: false,
  });
  assert.equal(isPoolDisplayActive(livePool, NOW_ISO), true);
});

test('MySQL UTC DATETIME string without timezone is parsed consistently as UTC', () => {
  const mysqlExpired = {
    status: 'ACTIVE',
    expires_at: '2026-12-10 23:59:59',
  };
  const mysqlLive = {
    status: 'ACTIVE',
    expires_at: '2026-12-11 00:00:01',
  };

  assert.equal(isPoolDisplayExpired(mysqlExpired, NOW_ISO), true);
  assert.equal(isPoolDisplayActive(mysqlExpired, NOW_ISO), false);
  assert.equal(isPoolDisplayExpired(mysqlLive, NOW_ISO), false);
  assert.equal(isPoolDisplayActive(mysqlLive, NOW_ISO), true);
});

test('DRAFT, PAUSED, CANCELLED, FULFILLING, and other statuses remain unchanged', () => {
  for (const status of ['DRAFT', 'PAUSED', 'CANCELLED', 'FULFILLING', 'CONFIRMED', 'COMPLETED']) {
    const pool = {
      status,
      expires_at: '2020-01-01T00:00:00.000Z',
    };
    assert.equal(isPoolDisplayExpired(pool, NOW_ISO), false);
    const display = getPoolDisplayStatus(pool, NOW_ISO);
    assert.equal(display.label, status);
    assert.equal(display.tone, status === 'DRAFT' ? 'draft' : 'closed');
    assert.equal(isPoolDisplayActive(pool, NOW_ISO), false);
  }
});

test('Missing or invalid expiry timestamp fails safely without marking ACTIVE pool expired', () => {
  for (const badExpiry of [null, undefined, '', 'not-a-date']) {
    const pool = { status: 'ACTIVE', expires_at: badExpiry };
    assert.equal(isPoolDisplayExpired(pool, NOW_ISO), false);
    assert.equal(getPoolDisplayStatus(pool, NOW_ISO).label, 'ACTIVE');
    assert.equal(isPoolDisplayActive(pool, NOW_ISO), true);
  }
});

test('Dashboard active count across mixed pool set excludes expired ACTIVE pools', () => {
  const pools = [
    { status: 'ACTIVE', expires_at: '2026-12-10T10:00:00.000Z' }, // expired ACTIVE -> excluded
    { status: 'ACTIVE', expires_at: '2026-12-15T10:00:00.000Z' }, // live ACTIVE -> counted
    { status: 'DRAFT', expires_at: '2026-12-15T10:00:00.000Z' },  // DRAFT -> excluded
    { status: 'CANCELLED', expires_at: '2026-12-15T10:00:00.000Z' }, // CANCELLED -> excluded
    { status: 'CONFIRMED', expires_at: '2026-12-10T10:00:00.000Z' }, // CONFIRMED -> excluded
  ];
  const activeCount = pools.filter((p) => isPoolDisplayActive(p, NOW_ISO)).length;
  assert.equal(activeCount, 1);
});
