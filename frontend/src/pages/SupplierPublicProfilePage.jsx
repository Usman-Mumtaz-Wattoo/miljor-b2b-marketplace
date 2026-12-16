import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  MapPin,
  Tag,
  Layers,
  Package,
  Clock,
  Search,
  ClipboardList,
  CheckCircle2,
  Sparkles,
} from 'lucide-react';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import { BuyerPoolCard } from '../components/pools/BuyerPoolCard';
import suppliersApi from '../api/suppliers';

const formatCount = (count, singular, plural) => {
  const n = Number(count || 0);
  return `${n} ${n === 1 ? singular : plural}`;
};

const getInitials = (name = '') => {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'MJ';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
};

export const SupplierPublicProfilePage = () => {
  const { id } = useParams();
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [supplier, setSupplier] = useState(null);
  const [catalog, setCatalog] = useState([]);
  const [pools, setPools] = useState([]);
  const [serverTime, setServerTime] = useState(null);
  const [activeTab, setActiveTab] = useState('catalog');
  const [catalogSearch, setCatalogSearch] = useState('');

  const loadProfile = useCallback(async () => {
    try {
      setLoading(true);
      setNotFound(false);
      const data = await suppliersApi.getPublicSupplierProfile(id);
      if (!data?.supplier) {
        setNotFound(true);
        return;
      }
      setSupplier(data.supplier);
      setCatalog(Array.isArray(data.catalog) ? data.catalog : []);
      setPools(Array.isArray(data.pools) ? data.pools : []);
      setServerTime(data.serverTime || null);
    } catch (err) {
      if (err.response?.status === 404 || err.response?.status === 400) {
        setNotFound(true);
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadProfile();
  }, [loadProfile]);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter((item) => (
      (item.title || '').toLowerCase().includes(q) ||
      (item.family_name || '').toLowerCase().includes(q) ||
      (item.category_name || '').toLowerCase().includes(q) ||
      (item.variety || '').toLowerCase().includes(q) ||
      (item.brand || '').toLowerCase().includes(q)
    ));
  }, [catalog, catalogSearch]);

  const leadTimeSummary = useMemo(() => {
    const days = catalog
      .map((item) => Number(item.fulfilment_lead_time_days))
      .filter((n) => Number.isFinite(n) && n > 0);
    if (!days.length) return '24–72h SLA';
    const min = Math.min(...days);
    const max = Math.max(...days);
    return min === max ? `${min} day${min === 1 ? '' : 's'}` : `${min}–${max} days`;
  }, [catalog]);

  if (loading) {
    return (
      <AppShell title="Supplier Profile">
        <div className="w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
          <Skeleton className="h-48 rounded-2xl" />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {[1, 2, 3].map((n) => <Skeleton key={n} className="h-20 rounded-2xl" />)}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3].map((n) => <Skeleton key={n} className="h-52 rounded-2xl" />)}
          </div>
        </div>
      </AppShell>
    );
  }

  if (notFound || !supplier) {
    return (
      <AppShell title="Supplier Not Found">
        <div className="max-w-3xl mx-auto px-4 py-12">
          <Card className="p-8 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-4">
            <Building2 className="w-10 h-10 text-[var(--text-muted)] mx-auto" />
            <h1 className="font-display text-lg font-semibold text-[var(--text-primary)]">Supplier Profile Not Found</h1>
            <p className="text-xs text-[var(--text-secondary)]">
              This supplier profile may no longer be available.
            </p>
            <Link to="/suppliers">
              <Button size="sm" className="rounded-xl">Back to Suppliers</Button>
            </Link>
          </Card>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell title={supplier.business_name}>
      <div className="w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
        <Link
          to="/suppliers"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--brand-accent)] transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Suppliers
        </Link>

        {/* Executive Supplier Header */}
        <Card className="relative overflow-hidden p-6 sm:p-7 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-5">
          <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-5">
            <div className="flex items-start gap-4">
              <div className="w-14 h-14 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--brand-accent)]/30 flex items-center justify-center text-sm font-bold tracking-wider text-[var(--brand-accent)] shrink-0 shadow-xs">
                {getInitials(supplier.business_name)}
              </div>
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)]">
                    {supplier.business_name}
                  </h1>
                  <SupplierVerificationBadge
                    status={supplier.verification_status}
                    level={supplier.verification_level}
                    size="sm"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--text-secondary)]">
                  <span className="font-medium text-[var(--text-primary)]/85">
                    {supplier.business_type || 'Wholesale Supplier'}
                  </span>
                  {supplier.service_area && (
                    <span className="inline-flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[var(--brand-accent)] shrink-0" />
                      <span>{supplier.service_area}</span>
                    </span>
                  )}
                  {supplier.verified_at && (
                    <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500/80" />
                      Verified {new Date(supplier.verified_at).toLocaleDateString('en-PK', { year: 'numeric', month: 'short', day: 'numeric' })}
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {pools.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('pools')}
                  className="h-9 px-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--brand-accent)]/60 transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1.5"
                >
                  <Layers className="w-3.5 h-3.5 text-[var(--brand-accent)]" />
                  <span>View {formatCount(pools.length, 'Live Pool', 'Live Pools')}</span>
                </button>
              )}
              <Link to="/procurement" className="shrink-0">
                <Button size="sm" icon={ClipboardList} className="rounded-xl text-xs whitespace-nowrap">
                  Request Quote
                </Button>
              </Link>
            </div>
          </div>

          {supplier.business_description && (
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed border-t border-[var(--border-subtle)] pt-4 max-w-4xl">
              {supplier.business_description}
            </p>
          )}
        </Card>

        {/* Quiet-Luxury Key Metrics Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <Card className="px-5 py-4 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Active Offers</p>
              <p className="text-xl font-bold text-[var(--text-primary)] tabular-nums mt-0.5">{catalog.length}</p>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)]">
              <Tag className="w-4 h-4" />
            </div>
          </Card>

          <Card className="px-5 py-4 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Live Buying Pools</p>
              <p className="text-xl font-bold text-[var(--text-primary)] tabular-nums mt-0.5">{pools.length}</p>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)]">
              <Layers className="w-4 h-4" />
            </div>
          </Card>

          <Card className="px-5 py-4 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Dispatch Window</p>
              <p className="text-xl font-bold text-[var(--text-primary)] tabular-nums mt-0.5">{leadTimeSummary}</p>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)]">
              <Clock className="w-4 h-4" />
            </div>
          </Card>

          <Card className="px-5 py-4 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex items-center justify-between">
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--text-muted)]">Pool Cancellations</p>
              <p className={`text-xl font-bold tabular-nums mt-0.5 ${supplier.reliability?.published_cancellations_count > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-[var(--text-primary)]'}`}>
                {supplier.reliability ? `${supplier.reliability.published_cancellations_count} (${Number(supplier.reliability.cancellation_rate_percent || 0).toFixed(1)}%)` : '0 (0.0%)'}
              </p>
              <p className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                {supplier.reliability?.total_published_pools_count > 0
                  ? `of ${supplier.reliability.total_published_pools_count} published ${supplier.reliability.total_published_pools_count === 1 ? 'pool' : 'pools'}`
                  : 'No published cancellations'}
              </p>
            </div>
            <div className="w-9 h-9 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] flex items-center justify-center text-[var(--brand-accent)] shrink-0">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </Card>
        </div>

        {/* Tabs: Active Catalog & Live Pools */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-2">
            {[
              { id: 'catalog', icon: Tag, label: 'Active Catalog', count: catalog.length },
              { id: 'pools', icon: Layers, label: 'Live Pools', count: pools.length },
            ].map((tab) => {
              const IconComp = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`px-4 py-2 rounded-xl text-xs font-semibold transition-all inline-flex items-center gap-2 leading-none whitespace-nowrap cursor-pointer ${
                    isActive
                      ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] shadow-xs'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <IconComp className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums leading-none ${
                      isActive
                        ? 'bg-black/15 text-[var(--text-on-champagne)]'
                        : 'bg-[var(--bg-elevated)] text-[var(--text-muted)] border border-[var(--border-subtle)]'
                    }`}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {activeTab === 'catalog' && catalog.length > 0 && (
            <div className="relative w-full sm:w-72">
              <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="Filter by product, family, or brand..."
                className="w-full pl-9 pr-3.5 py-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--brand-accent)]"
              />
            </div>
          )}
        </div>

        {/* Tab Content */}
        <div key={activeTab} className="miljor-tab-panel">
          {activeTab === 'catalog' && (
            filteredCatalog.length === 0 ? (
              <Card className="p-10 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
                <Package className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Active Catalog Offers</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  This supplier currently has no active catalog listings matching your filter.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {filteredCatalog.map((item) => (
                  <Card
                    key={item.listing_id}
                    className="p-5 bg-[var(--bg-card)] border-[var(--border-subtle)] hover:border-[var(--brand-accent)]/45 rounded-2xl flex flex-col justify-between gap-4 transition-all duration-200"
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold uppercase tracking-[0.08em] text-[var(--brand-accent)] truncate">
                          {item.category_name} · {item.family_name}
                        </span>
                        {item.fulfilment_lead_time_days && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0 tabular-nums">
                            <Clock className="w-3 h-3" />
                            {item.fulfilment_lead_time_days}d
                          </span>
                        )}
                      </div>

                      <div>
                        <h3 className="font-display text-base font-semibold text-[var(--text-primary)] line-clamp-2 leading-snug">
                          {item.title}
                        </h3>
                        {(item.brand || item.variety) && (
                          <p className="text-xs text-[var(--text-muted)] mt-1 truncate">
                            {[item.brand, item.variety].filter(Boolean).join(' · ')}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5 text-[11px] text-[var(--text-secondary)]">
                        <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                          {item.pack_size} {item.pack_unit} {item.purchasing_unit}
                        </span>
                        {item.packaging_type && (
                          <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                            {item.packaging_type}
                          </span>
                        )}
                        {item.quality_grade && (
                          <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] inline-flex items-center gap-1">
                            <Sparkles className="w-3 h-3 text-[var(--brand-accent)]" />
                            {item.quality_grade}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="pt-3.5 border-t border-[var(--border-subtle)] space-y-3">
                      <div className="flex items-end justify-between gap-2">
                        <div>
                          <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
                            PKR {Number(item.base_unit_price).toLocaleString()}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            per {item.pricing_unit} · MOQ {item.buyer_min_qty}
                          </div>
                        </div>
                        <span className="text-[11px] font-medium px-2.5 py-1 rounded-full border miljor-badge-active tabular-nums">
                          {item.available_stock} in stock
                        </span>
                      </div>

                      <Link
                        to="/procurement"
                        className="w-full py-2 px-3 rounded-xl bg-[var(--bg-elevated)] hover:bg-[var(--brand-accent)] text-[var(--text-primary)] hover:text-[var(--text-on-champagne)] border border-[var(--border-subtle)] hover:border-[var(--brand-accent)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-all"
                      >
                        <span>Request Quote on Sourcing Hub</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  </Card>
                ))}
              </div>
            )
          )}

          {activeTab === 'pools' && (
            pools.length === 0 ? (
              <Card className="p-10 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
                <Layers className="w-8 h-8 text-[var(--text-muted)] mx-auto" />
                <p className="text-sm font-semibold text-[var(--text-primary)]">No Live Pools Right Now</p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Check back soon or request a quote directly via Sourcing Hub.
                </p>
              </Card>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {pools.map((pool) => (
                  <BuyerPoolCard
                    key={`${pool.type}-${pool.id}`}
                    pool={pool}
                    serverTime={serverTime}
                    onChange={loadProfile}
                  />
                ))}
              </div>
            )
          )}
        </div>
      </div>
    </AppShell>
  );
};

export default SupplierPublicProfilePage;
