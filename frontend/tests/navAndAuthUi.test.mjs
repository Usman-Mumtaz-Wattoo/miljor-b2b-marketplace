import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fetchWithNavCache, getCachedValue, invalidateNavCache } from '../src/utils/navCache.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('navCache deduplicates in-flight calls, serves fresh cache hits, and clears on invalidateNavCache', async () => {
  invalidateNavCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return { count: calls };
  };

  const [a, b] = await Promise.all([
    fetchWithNavCache('test:key', fetcher, { ttlMs: 30000 }),
    fetchWithNavCache('test:key', fetcher, { ttlMs: 30000 }),
  ]);
  assert.equal(calls, 1, 'Concurrent calls must share one in-flight request');
  assert.equal(a.count, 1);
  assert.equal(b.count, 1);

  const c = await fetchWithNavCache('test:key', fetcher, { ttlMs: 30000 });
  assert.equal(calls, 1, 'Fresh cached value must skip duplicate fetch');
  assert.equal(c.count, 1);
  assert.equal(getCachedValue('test:key', 30000)?.isFresh, true);

  invalidateNavCache();
  assert.equal(getCachedValue('test:key', 30000), null);
});

test('navCache does not cache rejected promises and expires entries after TTL', async () => {
  invalidateNavCache();
  let attempt = 0;
  await assert.rejects(
    () => fetchWithNavCache('err:key', async () => { attempt += 1; throw new Error('boom'); }, { ttlMs: 30000 }),
    /boom/
  );
  assert.equal(getCachedValue('err:key', 30000), null, 'Failed request must not populate cache');
  const ok = await fetchWithNavCache('err:key', async () => { attempt += 1; return { ok: true }; }, { ttlMs: 30000 });
  assert.equal(ok.ok, true);
  assert.equal(attempt, 2, 'Subsequent call after failure must retry');

  const expired = getCachedValue('err:key', -1);
  assert.equal(expired?.isFresh, false, 'Expired TTL entry must not be marked fresh');
});

test('LandingPage mobile menu omits Explore Pools, divider, and redundant Account heading, and styles mobile Sign In consistently with desktop', () => {
  const src = read('src/pages/LandingPage.jsx');
  const mobileNavMatch = src.match(/id="landing-mobile-nav"[\s\S]*?<\/nav>/);
  assert.ok(mobileNavMatch, 'Mobile landing nav must exist');
  const mobileNav = mobileNavMatch[0];
  assert.equal(mobileNav.includes('Explore Pools'), false, 'Explore Pools must be removed from mobile landing menu');
  assert.equal(mobileNav.includes('<span>Account</span>'), false, 'Redundant Account heading must be removed from mobile landing menu');
  assert.equal(mobileNav.includes('mt-1.5 border-t pt-2'), false, 'Unnecessary horizontal divider above Sign In must be removed');
  assert.ok(mobileNav.includes('Sign In'), 'Mobile Sign In must remain present');
  assert.ok(mobileNav.includes("backgroundColor: 'var(--bg-card)'"), 'Mobile Sign In must match desktop card background token');
  assert.ok(mobileNav.includes("borderColor: 'var(--border-default)'"), 'Mobile Sign In must match desktop border token');
});

test('Navbar disables mobile sidebar drawer on auth routes and links logo to / on desktop and mobile', () => {
  const src = read('src/components/Navbar.jsx');
  assert.ok(src.includes("${isAuthRoute ? 'flex' : 'hidden md:flex'}"), 'Logo Link to / must be visible on both mobile and desktop on auth routes');
  assert.ok(src.includes('{!isAuthRoute && (\n                <button'), 'Mobile drawer trigger must be hidden on auth routes');
  assert.ok(src.includes('{!isAuthRoute && (\n        <Drawer'), 'Mobile Drawer sidebar must not render on auth routes');
});

test('SuppliersDirectoryPage reads cachedSuppliers.data.suppliers array safely and LandingPage mobile header matches Login logo size', () => {
  const dirSrc = read('src/pages/SuppliersDirectoryPage.jsx');
  assert.ok(dirSrc.includes('cachedSuppliers?.data?.suppliers'), 'SuppliersDirectoryPage must unwrap data.suppliers array from cache');
  const landSrc = read('src/pages/LandingPage.jsx');
  const navSrc = read('src/components/Navbar.jsx');
  assert.ok(navSrc.includes('<Logo variant="monogram" size="md" />'), 'Navbar auth logo uses size="md"');
  assert.ok(landSrc.includes('aria-controls="landing-mobile-nav"') && landSrc.includes('<Logo variant="monogram" size="md" />'), 'LandingPage mobile header logo must match Login size="md"');
});

test('AppShell defines 4 role-specific mobile bottom nav shortcuts for Buyer, Supplier, and Admin (authenticated only)', () => {
  const src = read('src/components/layout/AppShell.jsx');
  assert.ok(src.includes("label: 'Approvals', path: '/admin/verifications'"), 'Admin bottom nav must include Approvals -> /admin/verifications');
  assert.ok(src.includes("label: 'My Pools', path: '/supplier/pools'"), 'Supplier bottom nav must include My Pools -> /supplier/pools');
  assert.ok(src.includes('{isAuthenticated && mobileBottomItems.length > 0 && ('), 'Bottom nav must only render for authenticated users');
  assert.ok(src.includes("pb-[max(0.5rem,env(safe-area-inset-bottom))]"), 'Bottom nav must include safe-area padding');
  assert.ok(src.includes("isAuthenticated ? 'pb-20 md:pb-0' : ''"), 'Main content must clear fixed bottom bar on mobile');
});

test('LandingPage hides footer on mobile while preserving desktop footer', () => {
  const src = read('src/pages/LandingPage.jsx');
  assert.ok(src.includes('hidden md:block border-t backdrop-blur-md'), 'LandingPage footer must be hidden on mobile and preserved on desktop');
});

test('AppShell uses Logo as sole mobile sidebar toggle, removes duplicate bottom-nav items from drawer, and removes Profile & Settings from drawer footer', () => {
  const src = read('src/components/layout/AppShell.jsx');
  assert.equal(src.includes('<Menu '), false, 'Separate Menu hamburger icon must not be rendered in mobile AppShell header');
  assert.ok(src.includes('mobileDrawerNavItems'), 'Mobile drawer must filter out mobileBottomItems paths');
  assert.ok(src.includes('mobileDrawerNavItems.map'), 'Mobile drawer must render mobileDrawerNavItems');
  assert.equal(src.includes('Profile &amp; Settings'), false, 'Profile & Settings must be removed from mobile drawer footer');
  const drawerSrc = read('src/components/ui/Drawer.jsx');
  assert.ok(drawerSrc.includes('h-14 px-4 border-b'), 'Drawer header must match mobile header height h-14 so logo never shifts');
});
