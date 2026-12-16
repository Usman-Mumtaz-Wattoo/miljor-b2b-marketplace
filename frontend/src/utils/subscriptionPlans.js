export const CANONICAL_PLAN_NAMES = Object.freeze({
  STARTER: 'Starter',
  GROWTH: 'Growth',
  BUSINESS: 'Business',
});

/**
 * Returns the canonical UI plan name ('Starter' | 'Growth' | 'Business')
 * from an authoritative plan_code.
 */
export function getCanonicalPlanName(planCode, fallbackName = '') {
  const code = String(planCode || '').trim().toUpperCase();
  if (CANONICAL_PLAN_NAMES[code]) {
    return CANONICAL_PLAN_NAMES[code];
  }
  return fallbackName || 'Unavailable';
}

/**
 * Formats a numeric PKR monthly price consistently across Subscription & Profile pages.
 */
export function formatPlanMonthlyPrice(monthlyPricePkr) {
  const amount = Number(monthlyPricePkr || 0);
  if (!Number.isFinite(amount) || amount <= 0) {
    return 'PKR 0';
  }
  return `PKR ${amount.toLocaleString()}`;
}

/**
 * Normalizes an authoritative plan record from GET /api/v1/supplier/subscription/plans.
 */
export function normalizeSubscriptionPlan(plan) {
  const code = String(plan?.plan_code || '').trim().toUpperCase();
  return {
    ...plan,
    plan_code: code,
    canonical_name: getCanonicalPlanName(code, plan?.name),
    monthly_price_pkr: Number(plan?.monthly_price_pkr || 0),
    transaction_fee_pct: Number(plan?.transaction_fee_pct || 0),
    max_active_families: Number(plan?.max_active_families || 0),
  };
}

/**
 * Extracts the canonical supplier entitlements object from the
 * GET /api/v1/supplier/subscription response payload (`data.entitlements` or flat `data`).
 */
export function extractSubscriptionEntitlements(data) {
  if (!data || typeof data !== 'object') return null;
  const candidate = data.entitlements && typeof data.entitlements === 'object'
    ? data.entitlements
    : data;
  if (!candidate.plan_code && candidate.transaction_fee_pct == null) {
    return null;
  }
  return candidate;
}

/**
 * Resolves the canonical supplier commission fee label (e.g. '3%', '2%', '1.5%')
 * from authoritative entitlements or authoritative normalized plan list.
 * Never invents hardcoded plan-to-fee mappings.
 */
export function resolveSupplierFeeDisplay({
  entitlements = null,
  plans = [],
  fallbackPlanCode = null,
  loading = false,
  error = false,
} = {}) {
  const directFee = entitlements?.transaction_fee_pct;
  if (directFee != null && directFee !== '' && Number.isFinite(Number(directFee))) {
    return `${Number(directFee)}%`;
  }

  const targetCode = String(entitlements?.plan_code || fallbackPlanCode || '').trim().toUpperCase();
  if (targetCode && Array.isArray(plans) && plans.length > 0) {
    const matched = plans.find(
      (p) => String(p?.plan_code || '').trim().toUpperCase() === targetCode
    );
    if (matched && matched.transaction_fee_pct != null && matched.transaction_fee_pct !== '' && Number.isFinite(Number(matched.transaction_fee_pct))) {
      return `${Number(matched.transaction_fee_pct)}%`;
    }
  }

  if (loading) return '—';
  return error ? 'Unavailable' : '—';
}
