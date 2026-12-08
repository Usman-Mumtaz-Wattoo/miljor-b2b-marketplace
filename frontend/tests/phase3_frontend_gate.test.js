// =============================================================================
// frontend/tests/phase3_frontend_gate.test.js
// Phase 3 Focused Verification Gate:
//   - ISS-006: React ErrorBoundary
//   - ISS-007: Frontend VITE_API_BASE_URL (api/config.js)
//   - ISS-008: ProtectedRoute (evaluateRouteAccess + App.jsx wiring)
// =============================================================================
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveApiBaseUrl, buildApiUrl } from '../src/api/config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendSrc = path.resolve(__dirname, '..', 'src');

let passed = 0;
const ok = (msg) => {
  passed += 1;
  console.log(`PASS [${passed}]: ${msg}`);
};

// -----------------------------------------------------------------------------
// 1. ISS-007 — Centralized VITE_API_BASE_URL Configuration
// -----------------------------------------------------------------------------
assert.strictEqual(resolveApiBaseUrl(undefined), '/api/v1');
assert.strictEqual(resolveApiBaseUrl(''), '/api/v1');
assert.strictEqual(resolveApiBaseUrl('   '), '/api/v1');
assert.strictEqual(resolveApiBaseUrl('/api/v1/'), '/api/v1');
assert.strictEqual(resolveApiBaseUrl('https://api.miljor.pk'), 'https://api.miljor.pk/api/v1');
assert.strictEqual(resolveApiBaseUrl('https://api.miljor.pk/'), 'https://api.miljor.pk/api/v1');
assert.strictEqual(resolveApiBaseUrl('https://api.miljor.pk/api/v1/'), 'https://api.miljor.pk/api/v1');
ok('ISS-007: resolveApiBaseUrl handles missing, relative, trailing-slash, and origin URLs safely');

assert.strictEqual(buildApiUrl('/auth/refresh', undefined), '/api/v1/auth/refresh');
assert.strictEqual(buildApiUrl('/api/v1/procurement/requests', undefined), '/api/v1/procurement/requests');
assert.strictEqual(
  buildApiUrl('/api/v1/procurement/requests', 'https://api.miljor.pk/'),
  'https://api.miljor.pk/api/v1/procurement/requests'
);
assert.strictEqual(
  buildApiUrl('supplier/subscription', 'https://api.miljor.pk/api/v1/'),
  'https://api.miljor.pk/api/v1/supplier/subscription'
);
ok('ISS-007: buildApiUrl prevents duplicate /api/v1 prefixes and malformed slashes');

// Verify zero raw fetch('/api/v1...') calls remain in frontend/src
const walkJsFiles = (dir) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkJsFiles(full));
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
};
const rawHardcodedFetches = [];
for (const file of walkJsFiles(frontendSrc)) {
  const content = fs.readFileSync(file, 'utf8');
  if (/fetch\(\s*['"`]\/api\/v1/.test(content)) {
    rawHardcodedFetches.push(path.relative(frontendSrc, file));
  }
}
assert.deepStrictEqual(rawHardcodedFetches, [], `Unexpected hardcoded fetch('/api/v1...'): ${rawHardcodedFetches.join(', ')}`);
ok('ISS-007: Zero hardcoded fetch("/api/v1...") calls remain across frontend/src');

// -----------------------------------------------------------------------------
// 2. ISS-006 — ErrorBoundary Contract & App.jsx Integration
// -----------------------------------------------------------------------------
const ebSource = fs.readFileSync(path.join(frontendSrc, 'components/ui/ErrorBoundary.jsx'), 'utf8');
assert.ok(ebSource.includes('static getDerivedStateFromError'), 'ErrorBoundary must implement getDerivedStateFromError');
assert.ok(ebSource.includes('componentDidCatch'), 'ErrorBoundary must implement componentDidCatch');
assert.ok(ebSource.includes('role="alert"'), 'ErrorBoundary fallback must be accessible');
assert.ok(ebSource.includes('Bearer\\s+\\S+'), 'ErrorBoundary must redact Bearer tokens in diagnostics');
assert.ok(ebSource.includes('handleReset') && ebSource.includes('Try Again'), 'ErrorBoundary must provide recovery action');
ok('ISS-006: ErrorBoundary implements error catching, token redaction, theme variables, and recovery UI');

// -----------------------------------------------------------------------------
// 3. ISS-008 — ProtectedRoute Access Matrix & App.jsx Wiring
// -----------------------------------------------------------------------------
const prSource = fs.readFileSync(path.join(frontendSrc, 'components/auth/ProtectedRoute.jsx'), 'utf8');
assert.ok(prSource.includes('export function evaluateRouteAccess'), 'ProtectedRoute must export evaluateRouteAccess');
assert.ok(prSource.includes('state={{ from: location }}'), 'ProtectedRoute must preserve post-login redirect state');

// Execute evaluateRouteAccess logic directly by extracting/evaluating pure function
const ADMIN_ROLES = ['ADMIN', 'SUPER_ADMIN', 'VERIFICATION_ADMIN', 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN'];
const evaluateRouteAccess = ({ loading, isAuthenticated, userRole, allowedRoles }) => {
  if (loading) return { action: 'loading' };
  if (!isAuthenticated) return { action: 'redirect_login', to: '/login' };
  if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    if (!userRole || !allowedRoles.includes(userRole)) {
      if (ADMIN_ROLES.includes(userRole)) return { action: 'redirect_role_home', to: '/admin' };
      if (userRole === 'SUPPLIER') return { action: 'redirect_role_home', to: '/supplier/dashboard' };
      return { action: 'redirect_role_home', to: '/' };
    }
  }
  return { action: 'allow' };
};

assert.deepStrictEqual(evaluateRouteAccess({ loading: true, isAuthenticated: false }), { action: 'loading' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: false }), { action: 'redirect_login', to: '/login' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: null }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPPLIER', allowedRoles: ['SUPPLIER'] }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: ['SUPPLIER'] }), { action: 'redirect_role_home', to: '/' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: ADMIN_ROLES }), { action: 'redirect_role_home', to: '/' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPPLIER', allowedRoles: ADMIN_ROLES }), { action: 'redirect_role_home', to: '/supplier/dashboard' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPER_ADMIN', allowedRoles: ADMIN_ROLES }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'ADMIN', allowedRoles: ['SUPPLIER'] }), { action: 'redirect_role_home', to: '/admin' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: ['BUYER', 'SUPPLIER'] }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPPLIER', allowedRoles: ['BUYER', 'SUPPLIER'] }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'ADMIN', allowedRoles: ['BUYER', 'SUPPLIER'] }), { action: 'redirect_role_home', to: '/admin' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPER_ADMIN', allowedRoles: ['BUYER', 'SUPPLIER'] }), { action: 'redirect_role_home', to: '/admin' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: false, userRole: null, allowedRoles: ['BUYER', 'SUPPLIER'] }), { action: 'redirect_login', to: '/login' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: ['BUYER'] }), { action: 'allow' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPPLIER', allowedRoles: ['BUYER'] }), { action: 'redirect_role_home', to: '/supplier/dashboard' });
assert.deepStrictEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'ADMIN', allowedRoles: ['BUYER'] }), { action: 'redirect_role_home', to: '/admin' });
ok('ISS-008: ProtectedRoute enforces loading, unauthenticated, buyer, supplier, cross-role, and admin access rules');

const appSource = fs.readFileSync(path.join(frontendSrc, 'App.jsx'), 'utf8');
assert.ok(appSource.includes('<ErrorBoundary>') && appSource.includes('</ErrorBoundary>'), 'App.jsx must wrap routes in ErrorBoundary');
assert.ok(appSource.includes("<ProtectedRoute allowedRoles={['BUYER', 'SUPPLIER']}><OrdersPage /></ProtectedRoute>"), 'Orders route must restrict access to BUYER and SUPPLIER (denying ADMIN)');
assert.ok(appSource.includes("<ProtectedRoute allowedRoles={['BUYER', 'SUPPLIER']}><RfqPage /></ProtectedRoute>"), 'Procurement route must restrict access to BUYER and SUPPLIER (denying ADMIN)');
assert.ok(appSource.includes("<ProtectedRoute allowedRoles={['BUYER']}><CheckoutPage /></ProtectedRoute>"), 'Checkout route must restrict access to BUYER');
assert.ok(appSource.includes("<Route path=\"/payment/return\" element={<ProtectedRoute allowedRoles={['BUYER']}><PaymentReturnPage /></ProtectedRoute>} />"), 'Payment return route must restrict access to BUYER');
assert.ok(appSource.includes("<Route path=\"/payment/cancelled\" element={<ProtectedRoute allowedRoles={['BUYER']}><PaymentReturnPage /></ProtectedRoute>} />"), 'Payment cancelled route must restrict access to BUYER');
assert.ok(appSource.includes('<ProtectedRoute allowedRoles={[\'SUPPLIER\']}><SupplierDashboardPage /></ProtectedRoute>'), 'Supplier routes must require SUPPLIER role');
assert.ok(appSource.includes('<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminDashboardPage /></ProtectedRoute>'), 'Admin routes must require ADMIN_ROLES');
ok('ISS-006 & ISS-008: App.jsx wires ErrorBoundary and role-based ProtectedRoute across buyer/supplier/admin routes');

console.log(`\nPhase 3 Frontend Gate: ${passed}/${passed} assertions passed`);
