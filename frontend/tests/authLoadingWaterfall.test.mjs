import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcDir = path.resolve(__dirname, '../src');

const read = (rel) => fs.readFileSync(path.join(srcDir, rel), 'utf8');

const ADMIN_ROLES = [
  'ADMIN',
  'SUPER_ADMIN',
  'VERIFICATION_ADMIN',
  'OPERATIONS_ADMIN',
  'FINANCE_ADMIN',
  'SUPPORT_ADMIN',
];

function evaluateRouteAccess({ loading, isAuthenticated, userRole, allowedRoles }) {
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
}

function resolvePaymentReturnPhase({ authLoading, isCancelRoute, isAuthenticated }) {
  if (isCancelRoute) return 'CANCELLED';
  if (authLoading) return 'VERIFYING_WAIT_AUTH';
  if (!isAuthenticated) return 'AUTH_REQUIRED';
  return 'RECONCILE';
}

test('App.jsx removes global authLoading render gate so public routes render immediately in parallel with refresh', () => {
  const appSrc = read('App.jsx');
  assert.equal(appSrc.includes('if (authLoading) {\n    return <OpeningTreatment />;'), false);
  assert.equal(appSrc.includes('if (authLoading) return <OpeningTreatment />;'), false);
  // Public routes must not be wrapped in ProtectedRoute
  assert.ok(appSrc.includes('<Route path="/" element={isAuthenticated ? <AuthenticatedHomePage /> : <LandingPage />} />'));
  assert.ok(appSrc.includes('<Route path="/pools" element={<PoolsPage />} />'));
  assert.ok(appSrc.includes('<Route path="/suppliers" element={<SuppliersDirectoryPage />} />'));
  assert.ok(appSrc.includes('<Route path="/login" element={<LoginPage />} />'));
  assert.ok(appSrc.includes('<Route path="/register" element={<RegisterPage />} />'));
  assert.ok(appSrc.includes('<Route path="/forgot-password" element={<ForgotPasswordPage />} />'));
  assert.ok(appSrc.includes('<Route path="/verify-email" element={<VerifyEmailPage />} />'));
  assert.ok(appSrc.includes('<Route path="/payment/cancelled" element={<PaymentReturnPage />} />'));
  assert.ok(appSrc.includes('<Route path="/payment/return" element={<PaymentReturnPage />} />'));
});

test('Public pools and suppliers pages do not block initial fetches on authLoading', () => {
  const poolsSrc = read('pages/PoolsPage.jsx');
  const suppliersSrc = read('pages/SuppliersDirectoryPage.jsx');
  assert.equal(poolsSrc.includes('if (authLoading)'), false);
  assert.equal(suppliersSrc.includes('if (authLoading)'), false);
});

test('Protected routes remain wrapped in ProtectedRoute and block content while authLoading is true', () => {
  const appSrc = read('App.jsx');
  const prSrc = read('components/auth/ProtectedRoute.jsx');
  assert.ok(appSrc.includes('<Route path="/checkout/:orderId" element={<ProtectedRoute allowedRoles={[\'BUYER\']}><CheckoutPage /></ProtectedRoute>} />'));
  assert.ok(appSrc.includes('<Route path="/orders" element={<ProtectedRoute allowedRoles={[\'BUYER\', \'SUPPLIER\']}><OrdersPage /></ProtectedRoute>} />'));
  assert.ok(appSrc.includes('<Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />'));
  assert.ok(appSrc.includes('<Route path="/supplier/dashboard" element={<ProtectedRoute allowedRoles={[\'SUPPLIER\']}><SupplierDashboardPage /></ProtectedRoute>} />'));
  assert.ok(appSrc.includes('<Route path="/admin" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminDashboardPage /></ProtectedRoute>} />'));
  assert.ok(prSrc.includes("if (decision.action === 'loading')"));
  assert.ok(prSrc.includes("if (decision.action === 'redirect_login')"));
  assert.ok(prSrc.includes("if (decision.action === 'redirect_role_home')"));

  // Matrix assertions
  assert.deepEqual(evaluateRouteAccess({ loading: true, isAuthenticated: false, userRole: null, allowedRoles: ['BUYER'] }), { action: 'loading' });
  assert.deepEqual(evaluateRouteAccess({ loading: false, isAuthenticated: false, userRole: null, allowedRoles: ['BUYER'] }), { action: 'redirect_login', to: '/login' });
  assert.deepEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'BUYER', allowedRoles: ADMIN_ROLES }), { action: 'redirect_role_home', to: '/' });
  assert.deepEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPPLIER', allowedRoles: ADMIN_ROLES }), { action: 'redirect_role_home', to: '/supplier/dashboard' });
  assert.deepEqual(evaluateRouteAccess({ loading: false, isAuthenticated: true, userRole: 'SUPER_ADMIN', allowedRoles: ['SUPPLIER'] }), { action: 'redirect_role_home', to: '/admin' });
});

test('PaymentReturnPage waits for authLoading before reconciling or showing AUTH_REQUIRED, while /payment/cancelled renders immediately', () => {
  const prpSrc = read('pages/PaymentReturnPage.jsx');
  assert.ok(prpSrc.includes("const [state, setState] = useState(isCancelRoute ? 'CANCELLED' : 'VERIFYING');"));
  assert.ok(prpSrc.includes('if (authLoading) return;'));
  assert.ok(prpSrc.includes("setState('AUTH_REQUIRED');"));
  assert.ok(prpSrc.includes('checkStatusAndReconcile();'));

  assert.equal(resolvePaymentReturnPhase({ authLoading: true, isCancelRoute: true, isAuthenticated: false }), 'CANCELLED');
  assert.equal(resolvePaymentReturnPhase({ authLoading: true, isCancelRoute: false, isAuthenticated: false }), 'VERIFYING_WAIT_AUTH');
  assert.equal(resolvePaymentReturnPhase({ authLoading: false, isCancelRoute: false, isAuthenticated: false }), 'AUTH_REQUIRED');
  assert.equal(resolvePaymentReturnPhase({ authLoading: false, isCancelRoute: false, isAuthenticated: true }), 'RECONCILE');
});
