import React, { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { Building2, Search, MapPin, ShieldCheck, Layers, Tag, ArrowRight } from 'lucide-react';
import { AppShell } from '../components/layout/AppShell';
import { Card } from '../components/ui/Card';
import { Skeleton } from '../components/ui/Skeleton';
import { SupplierVerificationBadge } from '../components/supplier/SupplierVerificationBadge';
import suppliersApi from '../api/suppliers';
import { fetchWithNavCache, getCachedValue } from '../utils/navCache';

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

const formatServiceArea = (area = '') => {
  const raw = String(area).trim();
  if (!raw) return '';
  const hubSplit = raw.split('· Hub:');
  return hubSplit[0].replace(/\s*\(LHR-[A-Z-]+\)\s*/g, ' ').trim();
};

export const SuppliersDirectoryPage = () => {
  const cachedSuppliers = getCachedValue('public:suppliers', 30000);
  const initialSuppliers = Array.isArray(cachedSuppliers?.data?.suppliers) ? cachedSuppliers.data.suppliers : null;
  const [loading, setLoading] = useState(!initialSuppliers);
  const [suppliers, setSuppliers] = useState(() => initialSuppliers || []);
  const [searchQuery, setSearchQuery] = useState('');
  const [verifiedOnly, setVerifiedOnly] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const current = getCachedValue('public:suppliers', 30000);
        if (!Array.isArray(current?.data?.suppliers)) setLoading(true);
        const data = await fetchWithNavCache(
          'public:suppliers',
          () => suppliersApi.listPublicSuppliers(),
          { ttlMs: 30000 }
        );
        if (active) {
          setSuppliers(Array.isArray(data?.suppliers) ? data.suppliers : []);
        }
      } catch (err) {
        console.error('[SuppliersDirectoryPage] Failed to load suppliers:', err);
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, []);

  const filteredSuppliers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return suppliers.filter((s) => {
      if (verifiedOnly && s.verification_status !== 'VERIFIED') return false;
      if (!q) return true;
      return (
        (s.business_name || '').toLowerCase().includes(q) ||
        (s.business_type || '').toLowerCase().includes(q) ||
        (s.service_area || '').toLowerCase().includes(q) ||
        (s.business_description || '').toLowerCase().includes(q)
      );
    });
  }, [suppliers, searchQuery, verifiedOnly]);

  return (
    <AppShell title="Suppliers">
      <div className="w-full max-w-full mx-auto px-4 sm:px-6 lg:px-8 py-7 space-y-6">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-2 border-b border-[var(--border-subtle)]">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--brand-accent)]">
              {verifiedOnly ? 'Verified Wholesale Network' : 'All Registered Suppliers'}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[var(--text-primary)] mt-1">
              Wholesale Suppliers
            </h1>
            <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1">
              Browse vetted B2B suppliers, active catalog offers, and live buying pools.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            <span className="px-3 py-1.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-medium tabular-nums">
              {formatCount(filteredSuppliers.length, 'supplier', 'suppliers')}
            </span>
          </div>
        </div>

        {/* Search & Filter Bar */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[var(--text-muted)] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by supplier name, business type, or area..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-xs sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--brand-accent)] transition-colors"
            />
          </div>
          <button
            type="button"
            onClick={() => setVerifiedOnly((prev) => !prev)}
            aria-pressed={verifiedOnly}
            className={`h-10 px-4 rounded-xl border text-xs font-semibold inline-flex items-center justify-center gap-2 transition-all cursor-pointer whitespace-nowrap ${
              verifiedOnly
                ? 'bg-[var(--brand-accent)] text-[var(--text-on-champagne)] border-[var(--brand-accent)] shadow-xs'
                : 'bg-[var(--bg-card)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Verified Only</span>
          </button>
        </div>

        {/* Directory Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <Skeleton key={n} className="h-56 rounded-2xl" />
            ))}
          </div>
        ) : filteredSuppliers.length === 0 ? (
          <Card className="p-10 text-center bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl space-y-2">
            <Building2 className="w-9 h-9 text-[var(--text-muted)] mx-auto" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">No suppliers match your filter</h2>
            <p className="text-xs text-[var(--text-secondary)]">
              Try clearing your search or turning off the Verified Only filter.
            </p>
          </Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
            {filteredSuppliers.map((supplier) => {
              const areaLabel = formatServiceArea(supplier.service_area);
              const offersCount = Number(supplier.active_offers_count || 0);
              const poolsCount = Number(supplier.active_pools_count || 0);

              return (
                <Link
                  key={supplier.supplier_id}
                  to={`/suppliers/${supplier.supplier_id}`}
                  className="group block h-full focus:outline-none"
                >
                  <Card className="h-full p-5 sm:p-6 bg-[var(--bg-card)] border-[var(--border-subtle)] rounded-2xl flex flex-col justify-between gap-5 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:border-[var(--brand-accent)]/60 group-hover:shadow-md group-focus-visible:ring-2 group-focus-visible:ring-[var(--brand-accent)]">
                    <div className="space-y-4">
                      {/* Top Emblem + Badge */}
                      <div className="flex items-start justify-between gap-3">
                        <div className="w-11 h-11 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] group-hover:border-[var(--brand-accent)]/40 flex items-center justify-center text-xs font-bold tracking-wider text-[var(--brand-accent)] shrink-0 transition-colors">
                          {getInitials(supplier.business_name)}
                        </div>
                        <SupplierVerificationBadge
                          status={supplier.verification_status}
                          level={supplier.verification_level}
                          size="sm"
                        />
                      </div>

                      {/* Identity & Location */}
                      <div className="space-y-1.5">
                        <h2 className="font-display text-lg font-semibold tracking-tight text-[var(--text-primary)] group-hover:text-[var(--brand-accent)] transition-colors line-clamp-1">
                          {supplier.business_name}
                        </h2>
                        <div className="flex items-center gap-2 text-xs text-[var(--text-secondary)] min-w-0">
                          <span className="shrink-0 font-medium text-[var(--text-muted)]">
                            {supplier.business_type || 'Wholesale Supplier'}
                          </span>
                          {areaLabel && (
                            <>
                              <span className="text-[var(--border-default)] shrink-0">·</span>
                              <span className="inline-flex items-center gap-1 min-w-0 truncate" title={supplier.service_area}>
                                <MapPin className="w-3 h-3 shrink-0 text-[var(--brand-accent)]/80" />
                                <span className="truncate">{areaLabel}</span>
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      {/* Concise Description (uniform height) */}
                      <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed min-h-[2.35rem]">
                        {supplier.business_description || 'Verified B2B wholesale partner supplying commercial kitchens, caterers, and retailers.'}
                      </p>
                    </div>

                    {/* Footer Metrics + CTA */}
                    <div className="pt-3.5 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
                      <div className="flex items-center gap-3.5 text-xs text-[var(--text-secondary)] tabular-nums">
                        <span className="inline-flex items-center gap-1.5">
                          <Tag className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          <span>{formatCount(offersCount, 'offer', 'offers')}</span>
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Layers className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                          <span>{formatCount(poolsCount, 'pool', 'pools')}</span>
                        </span>
                      </div>
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--brand-accent)] shrink-0">
                        <span>View Profile</span>
                        <ArrowRight className="w-3.5 h-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
                      </span>
                    </div>
                  </Card>
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
};

export default SuppliersDirectoryPage;
