import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';

export const ADMIN_ROLES = [
  'ADMIN',
  'SUPER_ADMIN',
  'VERIFICATION_ADMIN',
  'OPERATIONS_ADMIN',
  'FINANCE_ADMIN',
  'SUPPORT_ADMIN'
];

/**
 * Pure access-decision resolver (exported for focused unit testing).
 */
export function evaluateRouteAccess({ loading, isAuthenticated, userRole, allowedRoles }) {
  if (loading) {
    return { action: 'loading' };
  }
  if (!isAuthenticated) {
    return { action: 'redirect_login', to: '/login' };
  }
  if (Array.isArray(allowedRoles) && allowedRoles.length > 0) {
    if (!userRole || !allowedRoles.includes(userRole)) {
      if (ADMIN_ROLES.includes(userRole)) {
        return { action: 'redirect_role_home', to: '/admin' };
      }
      if (userRole === 'SUPPLIER') {
        return { action: 'redirect_role_home', to: '/supplier/dashboard' };
      }
      return { action: 'redirect_role_home', to: '/' };
    }
  }
  return { action: 'allow' };
}

/**
 * Reusable ProtectedRoute (ISS-008)
 * - Waits cleanly while authentication state hydrates (no premature redirect)
 * - Redirects unauthenticated visitors to /login with state={{ from: location }}
 * - Enforces role restrictions and redirects unauthorized cross-role access safely
 * - Complements (never replaces) backend RBAC enforcement
 */
export function ProtectedRoute({ allowedRoles = null, children }) {
  const { loading, isAuthenticated, user } = useAuth();
  const location = useLocation();

  const decision = evaluateRouteAccess({
    loading,
    isAuthenticated,
    userRole: user?.role,
    allowedRoles
  });

  if (decision.action === 'loading') {
    return (
      <div className="flex-1 flex items-center justify-center py-24" role="status" aria-live="polite">
        <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>Loading…</span>
      </div>
    );
  }

  if (decision.action === 'redirect_login') {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (decision.action === 'redirect_role_home') {
    if (location.pathname === decision.to) {
      return children;
    }
    return <Navigate to={decision.to} replace />;
  }

  return children;
}

export default ProtectedRoute;
