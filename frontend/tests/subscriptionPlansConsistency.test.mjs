import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CANONICAL_PLAN_NAMES,
  getCanonicalPlanName,
  formatPlanMonthlyPrice,
  normalizeSubscriptionPlan,
  extractSubscriptionEntitlements,
  resolveSupplierFeeDisplay,
} from '../src/utils/subscriptionPlans.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const subPagePath = path.resolve(__dirname, '../src/pages/SupplierSubscriptionPage.jsx');
const profilePagePath = path.resolve(__dirname, '../src/pages/SupplierProfilePage.jsx');

const AUTHORITATIVE_PLANS = [
  { plan_code: 'STARTER', name: 'Starter Supplier', monthly_price_pkr: '0.00', transaction_fee_pct: '3.00', max_active_families: 4 },
  { plan_code: 'GROWTH', name: 'Growth Wholesale Partner', monthly_price_pkr: '2999.00', transaction_fee_pct: '2.00', max_active_families: 13 },
  { plan_code: 'BUSINESS', name: 'Enterprise Mill & Distributor', monthly_price_pkr: '5499.00', transaction_fee_pct: '1.50', max_active_families: 25 },
];

test('Canonical plan names map to Starter, Growth, and Business', () => {
  assert.deepEqual(CANONICAL_PLAN_NAMES, {
    STARTER: 'Starter',
    GROWTH: 'Growth',
    BUSINESS: 'Business',
  });
  assert.equal(getCanonicalPlanName('starter', 'Starter Supplier'), 'Starter');
  assert.equal(getCanonicalPlanName('GROWTH', 'Growth Wholesale Partner'), 'Growth');
  assert.equal(getCanonicalPlanName('BUSINESS', 'Enterprise Mill & Distributor'), 'Business');
});

test('Authoritative prices, commissions, and family limits normalize identically', () => {
  const normalized = AUTHORITATIVE_PLANS.map(normalizeSubscriptionPlan);
  assert.deepEqual(
    normalized.map((p) => ({
      code: p.plan_code,
      name: p.canonical_name,
      price: formatPlanMonthlyPrice(p.monthly_price_pkr),
      fee: p.transaction_fee_pct,
      families: p.max_active_families,
    })),
    [
      { code: 'STARTER', name: 'Starter', price: 'PKR 0', fee: 3, families: 4 },
      { code: 'GROWTH', name: 'Growth', price: 'PKR 2,999', fee: 2, families: 13 },
      { code: 'BUSINESS', name: 'Business', price: 'PKR 5,499', fee: 1.5, families: 25 },
    ]
  );
});

test('Both Subscription Page and Business Profile use shared helper and authoritative /supplier/subscription/plans endpoint', () => {
  const subSrc = fs.readFileSync(subPagePath, 'utf8');
  const profSrc = fs.readFileSync(profilePagePath, 'utf8');

  assert.ok(subSrc.includes('../utils/subscriptionPlans'));
  assert.ok(profSrc.includes('../utils/subscriptionPlans'));
  assert.ok(subSrc.includes('/supplier/subscription/plans'));
  assert.ok(profSrc.includes('/supplier/subscription/plans'));

  // Stale hardcoded prices must not exist in SupplierProfilePage
  assert.equal(profSrc.includes('1,999'), false);
  assert.equal(profSrc.includes('3,999'), false);
  assert.equal(profSrc.includes('0 PKR / mo'), false);

  // Business Profile must unwrap nested entitlements and resolve canonical header fee
  assert.ok(profSrc.includes('extractSubscriptionEntitlements'));
  assert.ok(profSrc.includes('resolveSupplierFeeDisplay'));
});

test('extractSubscriptionEntitlements unwraps nested API data.entitlements and handles invalid payloads', () => {
  const nested = extractSubscriptionEntitlements({
    entitlements: { plan_code: 'BUSINESS', transaction_fee_pct: '1.50', max_active_families: 25 },
  });
  assert.equal(nested.plan_code, 'BUSINESS');
  assert.equal(nested.transaction_fee_pct, '1.50');

  const flat = extractSubscriptionEntitlements({ plan_code: 'GROWTH', transaction_fee_pct: 2 });
  assert.equal(flat.plan_code, 'GROWTH');
  assert.equal(flat.transaction_fee_pct, 2);

  assert.equal(extractSubscriptionEntitlements(null), null);
  assert.equal(extractSubscriptionEntitlements({}), null);
});

test('Header fee badge resolves canonical fees for Starter (3%), Growth (2%), and Business (1.5%)', () => {
  const normalizedPlans = AUTHORITATIVE_PLANS.map(normalizeSubscriptionPlan);

  assert.equal(
    resolveSupplierFeeDisplay({
      entitlements: extractSubscriptionEntitlements({
        entitlements: { plan_code: 'STARTER', transaction_fee_pct: '3.00' },
      }),
      plans: normalizedPlans,
    }),
    '3%'
  );

  assert.equal(
    resolveSupplierFeeDisplay({
      entitlements: extractSubscriptionEntitlements({
        entitlements: { plan_code: 'GROWTH', transaction_fee_pct: '2.00' },
      }),
      plans: normalizedPlans,
    }),
    '2%'
  );

  assert.equal(
    resolveSupplierFeeDisplay({
      entitlements: extractSubscriptionEntitlements({
        entitlements: { plan_code: 'BUSINESS', transaction_fee_pct: '1.50' },
      }),
      plans: normalizedPlans,
    }),
    '1.5%'
  );
});

test('Header fee badge handles loading, missing-plan fallback, authoritative plans fallback, and plan changes', () => {
  const normalizedPlans = AUTHORITATIVE_PLANS.map(normalizeSubscriptionPlan);

  // Loading state
  assert.equal(resolveSupplierFeeDisplay({ loading: true }), '—');

  // Missing plan with no error vs error
  assert.equal(resolveSupplierFeeDisplay({ entitlements: null, plans: [], loading: false, error: false }), '—');
  assert.equal(resolveSupplierFeeDisplay({ entitlements: null, plans: [], loading: false, error: true }), 'Unavailable');

  // No hardcoded fee map when authoritative plans list is empty and entitlements unavailable
  assert.equal(
    resolveSupplierFeeDisplay({ entitlements: null, plans: [], fallbackPlanCode: 'BUSINESS', loading: false, error: true }),
    'Unavailable'
  );

  // Fallback to authoritative plans list if entitlements endpoint fails while plans succeeded
  assert.equal(
    resolveSupplierFeeDisplay({ entitlements: null, plans: normalizedPlans, fallbackPlanCode: 'BUSINESS', loading: false, error: false }),
    '1.5%'
  );

  // Plan change updates displayed fee dynamically
  let currentEntitlements = { plan_code: 'STARTER', transaction_fee_pct: '3.00' };
  assert.equal(resolveSupplierFeeDisplay({ entitlements: currentEntitlements, plans: normalizedPlans }), '3%');
  currentEntitlements = { plan_code: 'GROWTH', transaction_fee_pct: '2.00' };
  assert.equal(resolveSupplierFeeDisplay({ entitlements: currentEntitlements, plans: normalizedPlans }), '2%');
  currentEntitlements = { plan_code: 'BUSINESS', transaction_fee_pct: '1.50' };
  assert.equal(resolveSupplierFeeDisplay({ entitlements: currentEntitlements, plans: normalizedPlans }), '1.5%');
});
