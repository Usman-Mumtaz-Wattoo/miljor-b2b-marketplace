// =============================================================================
// src/pages/SupplierProfilePage.jsx
// MilJor Package E1: Supplier Business Portal & Profile Management
// =============================================================================
import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import { SupplierOnboardingWizard } from '../components/supplier/SupplierOnboardingWizard';
import { SupplierBusinessProfileEditor } from '../components/supplier/SupplierBusinessProfileEditor';
import SupplierDeliverySettingsForm from '../components/delivery/SupplierDeliverySettingsForm';
import supplierApi from '../api/supplier';
import apiClient from '../api/client';
import {
  Building2,
  Truck,
  Package,
  Layers,
  ArrowRight,
  Check,
  AlertCircle,
} from 'lucide-react';
import { toast } from 'react-toastify';
import {
  getCanonicalPlanName,
  formatPlanMonthlyPrice,
  normalizeSubscriptionPlan,
  extractSubscriptionEntitlements,
  resolveSupplierFeeDisplay,
} from '../utils/subscriptionPlans';

const TABS = [
  { id: 'onboarding', label: 'Business Profile', icon: Building2 },
  { id: 'delivery', label: 'Delivery', icon: Truck },
  { id: 'subscription', label: 'Plan', icon: Layers },
];

const PLAN_EXTRA_FEATURES = {
  STARTER: [
    'Multiple variants per family',
    'Standard marketplace access',
  ],
  GROWTH: [
    'Priority pool publishing',
    'Expanded wholesale visibility',
  ],
  BUSINESS: [
    'Highest catalog family quota',
    'Priority commercial support',
  ],
};

export const SupplierProfilePage = () => {
  const { user, isAuthenticated } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [entitlements, setEntitlements] = useState(null);
  const [entitlementsError, setEntitlementsError] = useState(false);
  const [plans, setPlans] = useState([]);
  const [plansError, setPlansError] = useState(false);
  const [activeTab, setActiveTab] = useState('onboarding');
  const [error, setError] = useState(null);

  const fetchProfile = async () => {
    try {
      setLoading(true);
      setError(null);
      setEntitlementsError(false);
      setPlansError(false);
      const [profileRes, subRes, plansRes] = await Promise.allSettled([
        supplierApi.getProfile(),
        apiClient.get('/supplier/subscription'),
        apiClient.get('/supplier/subscription/plans'),
      ]);
      if (profileRes.status === 'fulfilled') {
        setProfile(profileRes.value.data.profile);
      } else {
        throw profileRes.reason;
      }
      const parsedEntitlements = subRes.status === 'fulfilled'
        ? extractSubscriptionEntitlements(subRes.value?.data?.data)
        : null;
      if (parsedEntitlements) {
        setEntitlements(parsedEntitlements);
      } else {
        setEntitlements(null);
        setEntitlementsError(true);
      }
      if (plansRes.status === 'fulfilled' && Array.isArray(plansRes.value?.data?.data?.plans)) {
        setPlans(plansRes.value.data.data.plans.map(normalizeSubscriptionPlan));
      } else {
        setPlans([]);
        setPlansError(true);
      }
    } catch (err) {
      console.error('Failed to load supplier profile:', err);
      setError(err.response?.data?.error?.message || err.message || 'Could not load profile');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/login?redirect=/supplier/profile');
      return;
    }

    if (user && user.role !== 'SUPPLIER' && user.role !== 'ADMIN' && user.role !== 'SUPER_ADMIN') {
      toast.error('Supplier portal is restricted to authorized supplier accounts.');
      navigate('/profile');
      return;
    }

    fetchProfile();
  }, [isAuthenticated, user, navigate]);

  if (loading) {
    return (
      <AppShell title="Supplier Profile">
        <div className="w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          <Skeleton className="h-32 w-full rounded-2xl" />
          <Skeleton className="h-96 w-full rounded-2xl" />
        </div>
      </AppShell>
    );
  }

  if (error && !profile) {
    return (
      <AppShell title="Supplier Profile">
        <div className="w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <Card className="p-8 bg-[var(--bg-card)] border-[var(--border-subtle)] text-center space-y-4">
            <AlertCircle className="w-6 h-6 mx-auto text-rose-500" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">Unable to load supplier profile</h2>
              <p className="text-xs text-[var(--text-secondary)]">{error}</p>
            </div>
            <Button size="sm" onClick={fetchProfile}>Try again</Button>
          </Card>
        </div>
      </AppShell>
    );
  }

  const status = profile?.verification_status;
  const isVerified = status === 'VERIFIED';
  const isPending = status === 'PENDING_REVIEW' || status === 'UNDER_REVIEW';
  const isRejected = status === 'REJECTED';

  const statusNotice = isRejected
    ? {
        dot: 'bg-rose-500',
        title: 'Verification needs updates',
        text: profile?.rejection_reason || 'Review your business details below and resubmit.',
      }
    : isPending
      ? {
          dot: 'bg-amber-500',
          title: 'Verification in review',
          text: profile?.submitted_at
            ? `Submitted ${new Date(profile.submitted_at).toLocaleDateString()}.`
            : 'Credentials are being reviewed by MilJor Operations.',
        }
      : isVerified
        ? {
            dot: 'bg-emerald-500',
            title: 'Verified supplier',
            text: 'Authorized to publish listings, open pools, and fulfill orders in Lahore.',
          }
        : null;

  return (
    <AppShell title="Supplier Profile">
      <div className="miljor-fade-up w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Profile Header */}
        <Card
          className="p-6 sm:p-7 bg-[var(--bg-card)] border-[var(--border-default)] rounded-3xl"
          style={{ boxShadow: 'var(--shadow-card)' }}
        >
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-5">
            <div className="flex items-center gap-4 min-w-0">
              <div
                className="w-12 h-12 rounded-2xl flex items-center justify-center font-display font-bold text-base shrink-0 ring-2 ring-[var(--brand-accent)]/25"
                style={{
                  background: 'linear-gradient(135deg, #e5cf99 0%, #c8b276 55%, #b39252 100%)',
                  color: 'var(--text-on-champagne)',
                  boxShadow: '0 4px 12px rgba(176, 138, 68, 0.22)',
                }}
              >
                {(profile?.business_name || user?.business_name || 'SP').slice(0, 2).toUpperCase()}
              </div>
              <div className="space-y-1.5 min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-[var(--text-primary)]">
                    {profile?.business_name || user?.business_name || 'Supplier Portal'}
                  </h1>
                  <SupplierVerificationBadge
                    status={profile?.verification_status}
                    level={profile?.verification_level}
                    size="md"
                  />
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  {profile?.business_type || 'Wholesale Distributor'} · {profile?.lahore_service_area || 'Lahore'}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 self-stretch sm:self-auto pt-3 sm:pt-0 border-t sm:border-t-0 border-[var(--border-subtle)]">
              <div className="px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-center flex-1 sm:flex-initial">
                <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Plan</span>
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {getCanonicalPlanName(entitlements?.plan_code || profile?.subscription_plan)}
                </span>
              </div>
              <div className="px-3.5 py-2 rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-center flex-1 sm:flex-initial">
                <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Fee</span>
                <span className="text-xs font-semibold tabular-nums text-[var(--text-primary)]">
                  {resolveSupplierFeeDisplay({
                    entitlements,
                    plans,
                    fallbackPlanCode: profile?.subscription_plan,
                    loading,
                    error: entitlementsError && plansError,
                  })}
                </span>
              </div>
              <Button
                size="sm"
                onClick={() => navigate('/supplier/catalog')}
                className="text-xs whitespace-nowrap shrink-0"
              >
                Catalog
              </Button>
            </div>
          </div>

          {statusNotice && (
            <div className="mt-5 pt-4 border-t border-[var(--border-subtle)] flex items-start gap-2.5 text-xs">
              <span className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${statusNotice.dot}`} aria-hidden="true" />
              <p className="text-[var(--text-secondary)] leading-relaxed">
                <span className="font-semibold text-[var(--text-primary)] mr-1.5">{statusNotice.title}.</span>
                {statusNotice.text}
              </p>
            </div>
          )}

          {profile?.reliability && (
            <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="space-y-0.5">
                <p className="font-semibold text-[var(--text-primary)]">
                  Pool Cancellation &amp; Reliability Record
                </p>
                <p className="text-[var(--text-secondary)]">
                  {profile.reliability.has_cancellation_impact
                    ? `Published pool cancellations are visible on your public supplier profile.${
                        profile.reliability.last_cancelled_at
                          ? ` Last cancellation: ${new Date(profile.reliability.last_cancelled_at).toLocaleDateString()}.`
                          : ''
                      }`
                    : 'No published pool cancellations recorded. Unpublished draft cancellations do not affect reliability.'}
                </p>
              </div>
              <div className="flex items-center gap-2.5 shrink-0">
                <div className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-center">
                  <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Cancelled Pools</span>
                  <span className={`text-xs font-semibold tabular-nums ${profile.reliability.published_cancellations_count > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--text-primary)]'}`}>
                    {profile.reliability.published_cancellations_count}
                  </span>
                </div>
                <div className="px-3 py-1.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-default)] text-center">
                  <span className="text-[10px] text-[var(--text-muted)] block uppercase tracking-wider">Cancellation Rate</span>
                  <span className={`text-xs font-semibold tabular-nums ${profile.reliability.published_cancellations_count > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--text-primary)]'}`}>
                    {Number(profile.reliability.cancellation_rate_percent || 0).toFixed(1)}%
                  </span>
                  <span className="text-[10px] text-[var(--text-muted)] block tabular-nums">
                    of {profile.reliability.total_published_pools_count} published
                  </span>
                </div>
              </div>
            </div>
          )}
        </Card>

        {/* Minimal Underline Tab Navigation */}
        <div className="flex border-b border-[var(--border-subtle)] gap-6 overflow-x-auto" role="tablist">
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-2 py-3 px-3 rounded-t-xl border-b-2 text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                  isActive
                    ? 'border-[var(--brand-accent)] text-[var(--text-primary)] bg-[var(--bg-elevated)]/40'
                    : 'border-transparent text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-elevated)]/30'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* TAB 1: BUSINESS PROFILE */}
        {activeTab === 'onboarding' && (
          isVerified || isPending ? (
            <SupplierBusinessProfileEditor
              initialProfile={profile}
              onProfileUpdated={(updated) => setProfile(updated)}
            />
          ) : (
            <SupplierOnboardingWizard
              initialProfile={profile}
              onProfileUpdated={(updated) => setProfile(updated)}
            />
          )
        )}

        {/* TAB 2: DELIVERY & HUBS */}
        {activeTab === 'delivery' && (
          <div className="space-y-4">
            <div className="px-1">
              <h2 className="font-display text-base font-semibold text-[var(--text-primary)]">
                Delivery Rates &amp; Pickup Hubs
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                Set cluster delivery fees and warehouse pickup locations across Lahore.
              </p>
            </div>
            <SupplierDeliverySettingsForm onSaved={fetchProfile} />
          </div>
        )}

        {/* TAB 3: PLAN & LIMITS */}
        {activeTab === 'subscription' && (
          <Card className="p-6 sm:p-7 space-y-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl">
            <div>
              <h2 className="font-display text-lg font-semibold text-[var(--text-primary)]">
                Plan &amp; Product Limits
              </h2>
              <p className="text-xs text-[var(--text-secondary)] mt-1">
                Active listings are counted by canonical product family.
              </p>
            </div>

            {plansError || plans.length === 0 ? (
              <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)]">
                Subscription plan pricing is currently unavailable. Please refresh or open the Subscription page.
              </div>
            ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {plans.map((plan) => {
                const currentCode = String(entitlements?.plan_code || profile?.subscription_plan || '').toUpperCase();
                const isCurrent = currentCode === plan.plan_code;
                const features = [
                  `${plan.max_active_families} active product families`,
                  ...(PLAN_EXTRA_FEATURES[plan.plan_code] || []),
                  `${plan.transaction_fee_pct}% supplier transaction fee`,
                ];
                return (
                  <div
                    key={plan.plan_code}
                    className={`p-5 rounded-xl border transition-colors ${
                      isCurrent
                        ? 'border-[var(--brand-accent)] bg-[var(--bg-surface)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/50'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-semibold text-sm text-[var(--text-primary)]">{plan.canonical_name}</span>
                      {isCurrent && (
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--brand-accent)]">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline gap-1 mb-4">
                      <span className="text-xl font-bold tabular-nums text-[var(--text-primary)]">
                        {formatPlanMonthlyPrice(plan.monthly_price_pkr)}
                      </span>
                      <span className="text-xs text-[var(--text-muted)]">
                        {plan.monthly_price_pkr === 0 ? '/ Free' : '/ month'}
                      </span>
                    </div>
                    <ul className="text-xs text-[var(--text-secondary)] space-y-2">
                      {features.map((feat) => (
                        <li key={feat} className="flex items-center gap-2">
                          <Check className="w-3.5 h-3.5 shrink-0 text-[var(--brand-accent)]" />
                          <span>{feat}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
            )}
          </Card>
        )}
      </div>
    </AppShell>
  );
};

export default SupplierProfilePage;
