import assert from 'node:assert/strict';
import {
  INITIAL_TOKEN_ORDER,
  generateTabId,
  nextTokenOrderMeta,
  shouldAcceptTokenUpdate,
  safePostAuthMessage,
} from '../src/utils/authTokenOrder.js';

function makeFakeJwt(iat, label) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({ iat, sub: label })).toString('base64url');
  return `${header}.${payload}.sig_${label}`;
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}: ${err.message}`);
  }
}

console.log('\n[R3 CROSS-TAB SENDER-SCOPED TOKEN ORDERING SUITE]\n');

test('1. Independent tabs: Tab A (T, seq=1) CANNOT overwrite Tab B (T, seq=0) when jwtIat ties', () => {
  const sameMs = 5000;
  const tabA = 'tab-alpha';
  const tabB = 'tab-beta';

  // Tab A advances locally twice in the same ms -> seq=1
  const a0 = nextTokenOrderMeta(INITIAL_TOKEN_ORDER, makeFakeJwt(1700000100, 'a0'), sameMs, tabA);
  const a1 = nextTokenOrderMeta(a0, makeFakeJwt(1700000100, 'a1'), sameMs, tabA);
  assert.equal(a1.seq, 1);
  assert.equal(a1.senderId, tabA);

  // Tab B independently produces a token in the same ms -> seq=0
  const b0 = nextTokenOrderMeta(INITIAL_TOKEN_ORDER, makeFakeJwt(1700000100, 'b0'), sameMs, tabB);
  assert.equal(b0.seq, 0);
  assert.equal(b0.senderId, tabB);

  // Tab B receives delayed Tab A (T, seq=1): must preserve Tab B incumbent!
  const res = shouldAcceptTokenUpdate(b0, a1);
  assert.equal(res.accept, false);
  assert.equal(res.nextMeta.token, b0.token);
  assert.equal(res.nextMeta.senderId, tabB);
});

test('2. Different senders: newer issuedAt from another tab IS accepted when jwtIat ties', () => {
  const tabA = 'tab-alpha';
  const tabB = 'tab-beta';
  const b0 = nextTokenOrderMeta(INITIAL_TOKEN_ORDER, makeFakeJwt(1700000100, 'b0'), 5000, tabB);
  const aNewer = nextTokenOrderMeta(INITIAL_TOKEN_ORDER, makeFakeJwt(1700000100, 'aNewer'), 5005, tabA);
  const res = shouldAcceptTokenUpdate(b0, aNewer);
  assert.equal(res.accept, true);
  assert.equal(res.nextMeta.token, aNewer.token);
  assert.equal(res.nextMeta.senderId, tabA);
});

test('3. Higher valid server-signed JWT iat IS accepted across tabs even if client issuedAt lags', () => {
  const tabA = 'tab-alpha';
  const tabB = 'tab-beta';
  const olderIat = { token: makeFakeJwt(1700000100, 'old'), issuedAt: 6000, seq: 2, senderId: tabA };
  const newerIat = { token: makeFakeJwt(1700000105, 'new'), issuedAt: 5990, seq: 0, senderId: tabB };
  const r1 = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, olderIat);
  assert.equal(r1.accept, true);
  const r2 = shouldAcceptTokenUpdate(r1.nextMeta, newerIat);
  assert.equal(r2.accept, true);
  assert.equal(r2.nextMeta.token, newerIat.token);
});

test('4. Same-sender sequence ordering still accepts higher seq and rejects delayed lower seq', () => {
  const sameMs = 5000;
  const tabA = 'tab-alpha';
  const m0 = nextTokenOrderMeta(INITIAL_TOKEN_ORDER, makeFakeJwt(1700000100, 'm0'), sameMs, tabA);
  const m1 = nextTokenOrderMeta(m0, makeFakeJwt(1700000100, 'm1'), sameMs, tabA);
  assert.equal(m0.seq, 0);
  assert.equal(m1.seq, 1);

  // Forward order: m0 -> m1 accepted
  const fwd1 = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, m0);
  const fwd2 = shouldAcceptTokenUpdate(fwd1.nextMeta, m1);
  assert.equal(fwd2.accept, true);
  assert.equal(fwd2.nextMeta.token, m1.token);

  // Reverse order: m1 -> delayed m0 rejected
  const rev1 = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, m1);
  const rev2 = shouldAcceptTokenUpdate(rev1.nextMeta, m0);
  assert.equal(rev2.accept, false);
  assert.equal(rev2.nextMeta.token, m1.token);
});

test('5. Equal metadata from different senders preserves incumbent', () => {
  const mA = { token: makeFakeJwt(1700000100, 'tokA'), issuedAt: 7000, seq: 0, senderId: 'tab-1' };
  const mB = { token: makeFakeJwt(1700000100, 'tokB'), issuedAt: 7000, seq: 0, senderId: 'tab-2' };
  const r1 = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, mA);
  assert.equal(r1.accept, true);
  const r2 = shouldAcceptTokenUpdate(r1.nextMeta, mB);
  assert.equal(r2.accept, false);
  assert.equal(r2.nextMeta.token, mA.token);
});

test('6. Missing, malformed, or empty senderId / issuedAt / seq fails safely and never overwrites incumbent', () => {
  const valid = { token: makeFakeJwt(1700000100, 'valid'), issuedAt: 4000, seq: 0, senderId: 'tab-valid' };
  const state = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, valid).nextMeta;

  for (const bad of [
    { token: makeFakeJwt(1700000200, 'noSender'), issuedAt: 9000, seq: 1 },
    { token: makeFakeJwt(1700000200, 'emptySender'), issuedAt: 9000, seq: 1, senderId: '' },
    { token: makeFakeJwt(1700000200, 'wsSender'), issuedAt: 9000, seq: 1, senderId: '   ' },
    { token: makeFakeJwt(1700000200, 'numSender'), issuedAt: 9000, seq: 1, senderId: 12345 },
    { token: makeFakeJwt(1700000200, 'nullTs'), issuedAt: null, seq: 0, senderId: 'tab-valid' },
    { token: makeFakeJwt(1700000200, 'negSeq'), issuedAt: 9000, seq: -1, senderId: 'tab-valid' },
  ]) {
    const res = shouldAcceptTokenUpdate(state, bad);
    assert.equal(res.accept, false);
    assert.equal(res.nextMeta.token, valid.token);
  }
});

test('7. Repeated identical messages remain idempotent no-ops', () => {
  const msg = { token: makeFakeJwt(1700000100, 'dup'), issuedAt: 3000, seq: 2, senderId: 'tab-dup' };
  const r1 = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, msg);
  assert.equal(r1.accept, true);
  const r2 = shouldAcceptTokenUpdate(r1.nextMeta, msg);
  assert.equal(r2.accept, false);
  assert.equal(r2.nextMeta.token, msg.token);
});

test('8. LOGIN and TOKEN_REFRESHED use the same comparator; BroadcastChannel failure & generateTabId are safe', () => {
  const tabId = generateTabId();
  assert.equal(typeof tabId, 'string');
  assert.ok(tabId.length > 0);

  const loginMsg = { type: 'LOGIN', token: makeFakeJwt(1700000100, 'login'), issuedAt: 6000, seq: 0, senderId: tabId };
  const refreshMsg = { type: 'TOKEN_REFRESHED', token: makeFakeJwt(1700000100, 'refresh'), issuedAt: 6000, seq: 1, senderId: tabId };
  const rLogin = shouldAcceptTokenUpdate(INITIAL_TOKEN_ORDER, loginMsg);
  assert.equal(rLogin.accept, true);
  const rRefresh = shouldAcceptTokenUpdate(rLogin.nextMeta, refreshMsg);
  assert.equal(rRefresh.accept, true);
  assert.equal(rRefresh.nextMeta.token, refreshMsg.token);

  // Delayed LOGIN message from same tab arriving after TOKEN_REFRESHED is rejected
  const rDelayedLogin = shouldAcceptTokenUpdate(rRefresh.nextMeta, loginMsg);
  assert.equal(rDelayedLogin.accept, false);
  assert.equal(rDelayedLogin.nextMeta.token, refreshMsg.token);

  // BroadcastChannel unavailability handled safely
  assert.equal(safePostAuthMessage(() => { throw new ReferenceError('No BroadcastChannel'); }, loginMsg), false);
});

console.log(`\n[R3 CROSS-TAB ORDERING SUMMARY] PASSED=${passed} FAILED=${failed}\n`);
if (failed > 0) process.exit(1);
