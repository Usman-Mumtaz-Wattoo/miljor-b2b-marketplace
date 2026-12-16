// =============================================================================
// src/pages/LoginPage.jsx
// MilJor Premium Authentication V2: Dedicated Sign-In Experience
// Reversible Split Luxury / Original Layout, Nationwide Brand Positioning,
// Light & Dark Theme Craft, and Connected Forgot Password Routing
// =============================================================================
import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useAuthAppearance } from '../context/AuthAppearanceContext';
import { AuthPageShell } from '../components/auth/AuthPageShell';
import { GoogleAuthButton } from '../components/auth/GoogleAuthButton';
import { Logo } from '../components/ui/Logo';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { toast } from 'react-toastify';
import { Mail, Lock, AlertCircle } from 'lucide-react';

export const LoginPage = () => {
  const location = useLocation();
  const [identifier, setIdentifier] = useState(location.state?.email || '');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState(null);
  const [unverifiedEmail, setUnverifiedEmail] = useState(null);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  const { login, loginWithGoogle } = useAuth();
  const { preferences } = useAuthAppearance();
  const navigate = useNavigate();
  const requestedFrom = location.state?.from?.pathname;

  const resolveLoginDestination = (userRole) => {
    const adminRoles = ['ADMIN', 'SUPER_ADMIN', 'VERIFICATION_ADMIN', 'OPERATIONS_ADMIN', 'FINANCE_ADMIN', 'SUPPORT_ADMIN'];
    if (adminRoles.includes(userRole)) {
      return requestedFrom && requestedFrom.startsWith('/admin') ? requestedFrom : '/admin';
    }
    if (userRole === 'SUPPLIER') {
      return requestedFrom && requestedFrom.startsWith('/supplier') ? requestedFrom : '/supplier/dashboard';
    }
    if (requestedFrom && !requestedFrom.startsWith('/admin') && !requestedFrom.startsWith('/supplier')) {
      return requestedFrom;
    }
    return '/';
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError(null);
    setUnverifiedEmail(null);

    if (!identifier.trim() || !password) {
      const msg = 'Please enter your registered email address and password.';
      setError(msg);
      toast.error(msg);
      return;
    }

    setLoading(true);
    try {
      const result = await login({ identifier: identifier.trim(), password, rememberMe });
      toast.success('Signed in successfully.');
      navigate(resolveLoginDestination(result.user?.role), { replace: true });
    } catch (err) {
      const errData = err.response?.data?.error;
      const code = errData?.code;
      const msg = errData?.message || err.message || 'Authentication failed';

      if (code === 'EMAIL_NOT_VERIFIED') {
        const targetEmail = errData?.email || (identifier.includes('@') ? identifier.trim().toLowerCase() : '');
        setUnverifiedEmail(targetEmail);
        toast.info('Please verify your email address with the 6-digit code to continue.');
        navigate('/verify-email', {
          state: { email: targetEmail, from: location.state?.from || null },
          replace: true
        });
        return;
      } else {
        setError(msg);
        toast.error(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async (credential) => {
    setError(null);
    setUnverifiedEmail(null);
    setGoogleLoading(true);
    try {
      const result = await loginWithGoogle(credential, { mode: 'login', rememberMe });
      toast.success('Signed in with Google.');
      navigate(resolveLoginDestination(result.user?.role), { replace: true });
    } catch (err) {
      const errData = err.response?.data?.error;
      const code = errData?.code;
      const msg = errData?.message || err.message || 'Google sign-in failed';

      if (code === 'ACCOUNT_NOT_REGISTERED') {
        const profile = errData?.data || {};
        toast.info('Please select Buyer or Supplier and complete your business details.');
        navigate('/register', {
          state: {
            googleSignup: {
              credential,
              email: profile.email || '',
              name: profile.name || '',
            },
          },
        });
        return;
      }

      setError(msg);
      toast.error(msg);
    } finally {
      setGoogleLoading(false);
    }
  };

  // Sign-In Form Core Component
  const renderForm = () => (
    <div className="flex flex-col gap-2.5 sm:gap-3 w-full">
      {/* Top Branding & Positioning */}
      <div className="flex flex-col items-center text-center">
        <Link to="/" aria-label="MilJor Home" className="mb-0.5">
          <Logo variant="monogram" size="md" />
        </Link>

        {preferences.showTagline && (
          <span
            className="font-sans font-semibold text-[10px] sm:text-[11px] tracking-widest uppercase mb-0.5"
            style={{ color: 'var(--brand-accent)' }}
          >
            Mil Kar Khareedo, Behtar Pao
          </span>
        )}

        {preferences.showBrandHeading && (
          <h1
            className="auth-heading text-2xl sm:text-[29px] leading-tight"
            style={{ color: 'var(--auth-heading-color)' }}
          >
            Sign In to MilJor
          </h1>
        )}

      </div>

      {/* Segmented Quick-Switch Tabs [Sign In | Register] */}
      <div
        className="auth-auth-tabs grid grid-cols-2 p-1 rounded-xl border text-xs font-semibold"
        style={{
          backgroundColor: 'var(--bg-input)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <span
          className="auth-segment-active py-1.5 text-center rounded-lg transition-all cursor-default"
          style={{
            backgroundColor: 'var(--bg-surface)',
            color: 'var(--auth-nav-selected-text)',
            border: '1px solid var(--border-default)',
          }}
        >
          Sign In
        </span>
        <Link
          to="/register"
          className="py-1.5 text-center rounded-lg transition-all hover:text-[var(--text-primary)]"
          style={{ color: 'var(--text-muted)' }}
        >
          Register
        </Link>
      </div>

      {/* Error / Verification Notice */}
      {error && (
        <div
          className="p-3 rounded-xl border flex flex-col gap-1.5 text-xs animate-in fade-in duration-200"
          style={{
            backgroundColor: 'var(--status-danger-bg)',
            borderColor: 'var(--status-danger)',
            color: 'var(--status-danger)',
          }}
          role="alert"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="flex-1">
              <span className="font-semibold block">Sign-In Notice</span>
              <span className="mt-0.5 block">{error}</span>
            </div>
          </div>

          {unverifiedEmail && (
            <div className="pt-1.5 border-t flex justify-end" style={{ borderColor: 'rgba(163, 34, 34, 0.2)' }}>
              <Link
                to={`/verify-email?email=${encodeURIComponent(unverifiedEmail)}`}
                state={{ email: unverifiedEmail }}
                className="inline-flex items-center font-bold hover:underline"
              >
                <span>Verify Email Now</span>
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Sign-In Form Fields */}
      <form onSubmit={handleSubmit} className="flex flex-col gap-2.5">
        <Input
          label="Email"
          type="email"
          required
          autoComplete="email"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          placeholder="procurement@business.pk"
          icon={Mail}
        />

        <Input
          label="Password"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="••••••••••••"
          icon={Lock}
        />

        {/* Remember Me & Working Forgot Password Link */}
        <div className="flex items-center justify-between text-xs pt-0.5">
          <label className="flex items-center gap-2 cursor-pointer select-none group">
            <input
              type="checkbox"
              checked={rememberMe}
              onChange={(e) => setRememberMe(e.target.checked)}
              className="w-4 h-4 rounded cursor-pointer accent-[var(--brand-accent)] focus:ring-2 focus:ring-[var(--brand-accent)]"
            />
            <span className="transition-colors group-hover:text-[var(--text-primary)]" style={{ color: 'var(--text-secondary)' }}>
              Remember me
            </span>
          </label>
          <Link
            to="/forgot-password"
            className="font-medium hover:underline transition-colors cursor-pointer"
            style={{ color: 'var(--brand-accent)' }}
          >
            Forgot password?
          </Link>
        </div>

        <Button
          type="submit"
          variant="accent"
          size="lg"
          loading={loading}
          disabled={loading || googleLoading}
          className="w-full mt-0.5 font-semibold shadow-xs justify-center cursor-pointer"
          style={{
            backgroundColor: 'var(--brand-accent)',
            color: 'var(--text-on-champagne)',
          }}
        >
          <span>Sign In</span>
        </Button>
      </form>

      <div className="flex items-center gap-3" role="separator" aria-label="OR">
        <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
        <span className="text-[11px] font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
          OR
        </span>
        <div className="h-px flex-1" style={{ backgroundColor: 'var(--border-subtle)' }} />
      </div>

      <GoogleAuthButton
        label="Continue with Google"
        loading={googleLoading}
        disabled={loading || googleLoading}
        onCredential={handleGoogleLogin}
        onError={(msg) => {
          setError(msg);
          toast.error(msg);
        }}
      />
    </div>
  );

  return (
    <AuthPageShell
      pageType="signin"
      preferences={preferences}
      desktopMaxWidthClass="lg:max-w-[clamp(44rem,66vw,140rem)]"
      formMinHeightClass="lg:min-h-[400px]"
    >
      {renderForm()}
    </AuthPageShell>
  );
};

export default LoginPage;
