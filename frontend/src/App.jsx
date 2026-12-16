import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider, useTheme } from './context/ThemeContext';
import { AuthAppearanceProvider } from './context/AuthAppearanceContext';
import { Navbar } from './components/Navbar';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { ProtectedRoute, ADMIN_ROLES } from './components/auth/ProtectedRoute';
import { PremiumMotion } from './components/motion/PremiumMotion';
import { Logo } from './components/ui/Logo';
import { LandingPage } from './pages/LandingPage';
import { AuthenticatedHomePage } from './pages/AuthenticatedHomePage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { ForgotPasswordPage } from './pages/ForgotPasswordPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ToastContainer } from 'react-toastify';
import 'react-toastify/dist/ReactToastify.css';

const PoolsPage = lazy(() => import('./pages/PoolsPage').then((m) => ({ default: m.PoolsPage })));
const OrdersPage = lazy(() => import('./pages/OrdersPage').then((m) => ({ default: m.OrdersPage })));
const VerifyEmailPage = lazy(() => import('./pages/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const SupplierProfilePage = lazy(() => import('./pages/SupplierProfilePage').then((m) => ({ default: m.SupplierProfilePage })));
const SupplierOnboardingPage = lazy(() => import('./pages/SupplierOnboardingPage').then((m) => ({ default: m.SupplierOnboardingPage })));
const SupplierCatalogPage = lazy(() => import('./pages/SupplierCatalogPage').then((m) => ({ default: m.SupplierCatalogPage })));
const AdminVerificationPage = lazy(() => import('./pages/AdminVerificationPage').then((m) => ({ default: m.AdminVerificationPage })));
const AdminDashboardPage = lazy(() => import('./pages/AdminDashboardPage').then((m) => ({ default: m.AdminDashboardPage })));
const AdminCatalogPage = lazy(() => import('./pages/AdminCatalogPage').then((m) => ({ default: m.AdminCatalogPage })));
const AdminSubscriptionsPage = lazy(() => import('./pages/AdminSubscriptionsPage').then((m) => ({ default: m.AdminSubscriptionsPage })));
const AdminEscrowPage = lazy(() => import('./pages/AdminEscrowPage').then((m) => ({ default: m.AdminEscrowPage })));
const SupplierDashboardPage = lazy(() => import('./pages/SupplierDashboardPage').then((m) => ({ default: m.SupplierDashboardPage })));
const SupplierPoolsPage = lazy(() => import('./pages/SupplierPoolsPage').then((m) => ({ default: m.SupplierPoolsPage })));
const SupplierSubscriptionPage = lazy(() => import('./pages/SupplierSubscriptionPage').then((m) => ({ default: m.SupplierSubscriptionPage })));
const SupplierPayoutsPage = lazy(() => import('./pages/SupplierPayoutsPage').then((m) => ({ default: m.SupplierPayoutsPage })));
const RfqPage = lazy(() => import('./pages/RfqPage').then((m) => ({ default: m.RfqPage })));
const CheckoutPage = lazy(() => import('./pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const PaymentReturnPage = lazy(() => import('./pages/PaymentReturnPage').then((m) => ({ default: m.PaymentReturnPage })));
const SuppliersDirectoryPage = lazy(() => import('./pages/SuppliersDirectoryPage').then((m) => ({ default: m.SuppliersDirectoryPage })));
const SupplierPublicProfilePage = lazy(() => import('./pages/SupplierPublicProfilePage').then((m) => ({ default: m.SupplierPublicProfilePage })));

function RouteFallback() {
  return (
    <div className="flex-1 flex items-center justify-center py-24" role="status" aria-live="polite">
      <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading…</span>
    </div>
  );
}

const CURRENT_YEAR = new Date().getFullYear();

function AppContent() {
  const { loading: authLoading, isAuthenticated, user } = useAuth();
  const { isDark } = useTheme();
  const location = useLocation();
  const navigate = useNavigate();

  // Preload core lazy route chunks in idle time so SPA navigation never flashes RouteFallback
  useEffect(() => {
    if (authLoading) return undefined;
    const role = user?.role;
    const preload = () => {
      import('./pages/PoolsPage');
      import('./pages/SuppliersDirectoryPage');
      import('./pages/SupplierPublicProfilePage');
      if (isAuthenticated) {
        import('./pages/OrdersPage');
        import('./pages/RfqPage');
        import('./pages/ProfilePage');
        if (role === 'SUPPLIER') {
          import('./pages/SupplierDashboardPage');
          import('./pages/SupplierPoolsPage');
          import('./pages/SupplierCatalogPage');
          import('./pages/SupplierProfilePage');
          import('./pages/SupplierPayoutsPage');
          import('./pages/SupplierSubscriptionPage');
        } else if (ADMIN_ROLES.includes(role)) {
          import('./pages/AdminDashboardPage');
          import('./pages/AdminVerificationPage');
          import('./pages/AdminSubscriptionsPage');
          import('./pages/AdminEscrowPage');
          import('./pages/AdminCatalogPage');
        }
      }
    };
    const id = typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function'
      ? window.requestIdleCallback(preload, { timeout: 1200 })
      : setTimeout(preload, 500);
    return () => {
      if (typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(id);
      } else {
        clearTimeout(id);
      }
    };
  }, [authLoading, isAuthenticated, user?.role]);

  // Option A: Redirect existing unverified Buyer sessions cleanly to /verify-email without loops
  useEffect(() => {
    const onEmailNotVerified = (event) => {
      if (location.pathname === '/verify-email') return;
      const email = event?.detail?.email || '';
      navigate('/verify-email', {
        state: { email, from: location },
        replace: true
      });
    };
    window.addEventListener('miljor:email-not-verified', onEmailNotVerified);
    return () => window.removeEventListener('miljor:email-not-verified', onEmailNotVerified);
  }, [location, navigate]);

  // Showcase (/), marketplace (/pools), orders (/orders), checkout (/checkout), payment (/payment), profile (/profile), supplier (/supplier), and admin (/admin) use the responsive AppShell layout with sidebar.
  // Auth routes (/login, /register, /verify-email, /forgot-password) use the clean standalone Navbar.
  const isAppShellRoute = location.pathname === '/' || location.pathname.startsWith('/pools') || location.pathname.startsWith('/suppliers') || location.pathname.startsWith('/orders') || location.pathname.startsWith('/checkout') || location.pathname.startsWith('/payment') || location.pathname.startsWith('/profile') || location.pathname.startsWith('/supplier') || location.pathname.startsWith('/admin') || location.pathname.startsWith('/flash-pools') || location.pathname.startsWith('/procurement') || location.pathname.startsWith('/demand-requests') || location.pathname.startsWith('/rfqs');

  return (
    <div
      className="min-h-screen flex flex-col transition-colors duration-200 selection:bg-[var(--brand-accent)] selection:text-[var(--text-on-champagne)]"
      style={{
        backgroundColor: 'var(--bg-page)',
        color: 'var(--text-primary)',
      }}
    >
      <PremiumMotion />
      {!isAppShellRoute && <Navbar />}

      <div className="flex-1 flex flex-col">
        <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
        <Routes>
          <Route path="/" element={isAuthenticated ? <AuthenticatedHomePage /> : <LandingPage />} />
          <Route path="/pools" element={<PoolsPage />} />
          <Route path="/suppliers" element={<SuppliersDirectoryPage />} />
          <Route path="/suppliers/:id" element={<SupplierPublicProfilePage />} />
          <Route path="/orders" element={<ProtectedRoute allowedRoles={['BUYER', 'SUPPLIER']}><OrdersPage /></ProtectedRoute>} />
          <Route path="/checkout/:orderId" element={<ProtectedRoute allowedRoles={['BUYER']}><CheckoutPage /></ProtectedRoute>} />
          <Route path="/payment/return" element={<PaymentReturnPage />} />
          <Route path="/payment/cancelled" element={<PaymentReturnPage />} />
          <Route path="/profile" element={<ProtectedRoute><ProfilePage /></ProtectedRoute>} />
          <Route path="/flash-pools" element={<Navigate to="/pools?type=FLASH" replace />} />
          <Route path="/procurement" element={<ProtectedRoute allowedRoles={['BUYER', 'SUPPLIER']}><RfqPage /></ProtectedRoute>} />
          <Route path="/demand-requests" element={<Navigate to="/procurement" replace />} />
          <Route path="/rfqs" element={<Navigate to="/procurement" replace />} />
          <Route path="/supplier/dashboard" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierDashboardPage /></ProtectedRoute>} />
          <Route path="/supplier/pools" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierPoolsPage /></ProtectedRoute>} />
          <Route path="/supplier/subscription" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierSubscriptionPage /></ProtectedRoute>} />
          <Route path="/supplier/payouts" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierPayoutsPage /></ProtectedRoute>} />
          <Route path="/supplier/profile" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierProfilePage /></ProtectedRoute>} />
          <Route path="/supplier/onboarding" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierOnboardingPage /></ProtectedRoute>} />
          <Route path="/supplier/catalog" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierCatalogPage initialSection="products" /></ProtectedRoute>} />
          <Route path="/supplier/catalog/new" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierCatalogPage initialSection="add" /></ProtectedRoute>} />
          <Route path="/supplier/offers" element={<ProtectedRoute allowedRoles={['SUPPLIER']}><SupplierCatalogPage initialSection="offers" /></ProtectedRoute>} />
          <Route path="/admin" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminDashboardPage /></ProtectedRoute>} />
          <Route path="/admin/dashboard" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminDashboardPage /></ProtectedRoute>} />
          <Route path="/admin/verifications" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminVerificationPage /></ProtectedRoute>} />
          <Route path="/admin/suppliers/verification" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminVerificationPage /></ProtectedRoute>} />
          <Route path="/admin/subscriptions" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminSubscriptionsPage /></ProtectedRoute>} />
          <Route path="/admin/escrow" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminEscrowPage /></ProtectedRoute>} />
          <Route path="/admin/catalog" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminCatalogPage initialTab="requests" /></ProtectedRoute>} />
          <Route path="/admin/catalog/requests" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminCatalogPage initialTab="requests" /></ProtectedRoute>} />
          <Route path="/admin/catalog/categories" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminCatalogPage initialTab="categories" /></ProtectedRoute>} />
          <Route path="/admin/catalog/families" element={<ProtectedRoute allowedRoles={ADMIN_ROLES}><AdminCatalogPage initialTab="families" /></ProtectedRoute>} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/verify-email" element={<VerifyEmailPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
        </Suspense>
        </ErrorBoundary>
      </div>

      <ToastContainer
        position="top-right"
        autoClose={3500}
        hideProgressBar={false}
        newestOnTop
        closeOnClick
        pauseOnHover
        theme={isDark ? 'dark' : 'light'}
      />
    </div>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <AuthAppearanceProvider>
            <AppContent />
          </AuthAppearanceProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
