import React, { createContext, useContext, useState, useEffect, useRef } from 'react';
import { authApi } from '../api/auth';
import { setAccessToken } from '../api/client';
import { invalidateNavCache } from '../utils/navCache';
import {
  INITIAL_TOKEN_ORDER,
  generateTabId,
  nextTokenOrderMeta,
  shouldAcceptTokenUpdate,
  safePostAuthMessage,
} from '../utils/authTokenOrder';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setTokenState] = useState(null);
  const [loading, setLoading] = useState(true);
  const tabIdRef = useRef(null);
  if (!tabIdRef.current) {
    tabIdRef.current = generateTabId();
  }
  const tokenOrderRef = useRef(INITIAL_TOKEN_ORDER);

  // Sync state and in-memory client (local authoritative updates advance monotonic (issuedAt, seq) for this tab)
  const updateAuthCredentials = (newToken, newUser) => {
    if (!newToken) {
      tokenOrderRef.current = INITIAL_TOKEN_ORDER;
      invalidateNavCache();
      setAccessToken(null);
      setTokenState(null);
      setUser(null);
      return INITIAL_TOKEN_ORDER;
    }
    if (user?.id && newUser?.id && user.id !== newUser.id) {
      invalidateNavCache();
    }
    const nextMeta = nextTokenOrderMeta(tokenOrderRef.current, newToken, Date.now(), tabIdRef.current);
    tokenOrderRef.current = nextMeta;
    setAccessToken(newToken);
    setTokenState(newToken);
    setUser(newUser);
    return nextMeta;
  };

  // Apply an incoming cross-tab LOGIN or TOKEN_REFRESHED message using deterministic sender-scoped ordering
  const applyRemoteTokenMessage = (msg) => {
    const { accept, nextMeta } = shouldAcceptTokenUpdate(tokenOrderRef.current, {
      token: msg?.token,
      issuedAt: msg?.issuedAt,
      seq: msg?.seq,
      senderId: msg?.senderId,
    });
    if (!accept) return false;
    tokenOrderRef.current = nextMeta;
    setAccessToken(msg.token);
    setTokenState(msg.token);
    if (msg?.user) {
      if (user?.id && msg.user?.id && user.id !== msg.user.id) {
        invalidateNavCache();
      }
      setUser(msg.user);
    }
    return true;
  };

  // Hydrate user profile on initial mount via HttpOnly refresh cookie
  useEffect(() => {
    let isMounted = true;
    let authChannel = null;

    try {
      authChannel = new BroadcastChannel('miljor_auth_channel');
      authChannel.onmessage = (event) => {
        if (!isMounted) return;
        const msg = event?.data;
        if (msg?.type === 'LOGOUT') {
          updateAuthCredentials(null, null);
        } else if (msg?.type === 'LOGIN' || msg?.type === 'TOKEN_REFRESHED') {
          if (msg?.token) {
            applyRemoteTokenMessage(msg);
          } else if (msg?.type === 'LOGIN' && msg?.user && !tokenOrderRef.current.token) {
            setUser(msg.user);
          }
        }
      };
    } catch {
      // BroadcastChannel not available in all environments
    }

    const restoreSession = async () => {
      try {
        // Attempt silent session restoration using the HttpOnly cookie
        const res = await authApi.refreshToken();
        if (isMounted && res.success && res.data?.token) {
          updateAuthCredentials(res.data.token, res.data.user);
          localStorage.removeItem('miljor_token'); // Purge legacy token
          if (isMounted) setLoading(false);
          return;
        }
      } catch {
        // Refresh token not present or expired
      }

      // Gate 3: Legacy JWT Purge — Unconditionally clear vulnerable localStorage tokens
      localStorage.removeItem('miljor_token');
      localStorage.removeItem('miljor_user');
      if (isMounted) updateAuthCredentials(null, null);

      if (isMounted) setLoading(false);
    };

    restoreSession();

    // Listen to 401 unauthenticated event, Option A unverified rejection & token refresh sync (R3-B)
    const handleAuthExpired = () => {
      updateAuthCredentials(null, null);
    };

    const handleEmailNotVerified = () => {
      updateAuthCredentials(null, null);
    };

    const handleTokenRefreshed = (event) => {
      if (!isMounted) return;
      const nextToken = event?.detail?.token;
      const nextUser = event?.detail?.user;
      if (!nextToken) return;
      const nextMeta = nextTokenOrderMeta(tokenOrderRef.current, nextToken, Date.now(), tabIdRef.current);
      tokenOrderRef.current = nextMeta;
      setAccessToken(nextToken);
      setTokenState(nextToken);
      if (nextUser) {
        setUser(nextUser);
      }
      safePostAuthMessage(authChannel, {
        type: 'TOKEN_REFRESHED',
        token: nextToken,
        user: nextUser || null,
        issuedAt: nextMeta.issuedAt,
        seq: nextMeta.seq,
        senderId: nextMeta.senderId,
      });
    };

    window.addEventListener('miljor:auth-expired', handleAuthExpired);
    window.addEventListener('miljor:email-not-verified', handleEmailNotVerified);
    window.addEventListener('miljor:token-refreshed', handleTokenRefreshed);
    return () => {
      isMounted = false;
      window.removeEventListener('miljor:auth-expired', handleAuthExpired);
      window.removeEventListener('miljor:email-not-verified', handleEmailNotVerified);
      window.removeEventListener('miljor:token-refreshed', handleTokenRefreshed);
      if (authChannel) {
        authChannel.close();
      }
    };
  }, []);

  // A reload performed while offline can fail the initial cookie refresh.
  // Restore the same HttpOnly session automatically when connectivity returns.
  // Do not persist access tokens or manufacture a logged-in identity.
  useEffect(() => {
    if (token) return undefined;
    let disposed = false;
    let inFlight = false;
    const restoreOnReconnect = async () => {
      if (inFlight || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
      inFlight = true;
      try {
        const res = await authApi.refreshToken();
        if (!disposed && res.success && res.data?.token && res.data?.user) {
          updateAuthCredentials(res.data.token, res.data.user);
        }
      } catch {
        // Stay unauthenticated if the browser has no valid refresh cookie.
      } finally {
        inFlight = false;
      }
    };
    window.addEventListener('online', restoreOnReconnect);
    return () => {
      disposed = true;
      window.removeEventListener('online', restoreOnReconnect);
    };
  }, [token]);

  // Login handler with persistent session flag
  const login = async ({ identifier, password, rememberMe = false }) => {
    const response = await authApi.login({ identifier, password, rememberMe });
    if (response.success && response.data?.token) {
      const newToken = response.data.token;
      const newUser = response.data.user;

      const nextMeta = updateAuthCredentials(newToken, newUser);
      localStorage.removeItem('miljor_token'); // Ensure not in localStorage

      safePostAuthMessage(
        () => new BroadcastChannel('miljor_auth_channel'),
        { type: 'LOGIN', token: newToken, user: newUser, issuedAt: nextMeta.issuedAt, seq: nextMeta.seq, senderId: nextMeta.senderId }
      );

      return { success: true, user: newUser };
    }
    throw new Error(response.error?.message || 'Login failed');
  };

  // Google Sign-In handler
  const loginWithGoogle = async (credential, options = {}) => {
    const response = await authApi.googleAuth(credential, options);
    if (response.success && response.data?.token) {
      const nextMeta = updateAuthCredentials(response.data.token, response.data.user);
      localStorage.removeItem('miljor_token');
      safePostAuthMessage(
        () => new BroadcastChannel('miljor_auth_channel'),
        { type: 'LOGIN', token: response.data.token, user: response.data.user, issuedAt: nextMeta.issuedAt, seq: nextMeta.seq, senderId: nextMeta.senderId }
      );
      return { success: true, user: response.data.user, isNewUser: Boolean(response.data.is_new_user) };
    }
    throw new Error(response.error?.message || 'Google authentication failed');
  };

  // Google Sign-Up handler (Buyer / Supplier onboarding)
  const registerWithGoogle = async (payload) => {
    const response = await authApi.googleRegister(payload);
    if (response.success && response.data?.token) {
      const nextMeta = updateAuthCredentials(response.data.token, response.data.user);
      localStorage.removeItem('miljor_token');
      safePostAuthMessage(
        () => new BroadcastChannel('miljor_auth_channel'),
        { type: 'LOGIN', token: response.data.token, user: response.data.user, issuedAt: nextMeta.issuedAt, seq: nextMeta.seq, senderId: nextMeta.senderId }
      );
      return { success: true, user: response.data.user };
    }
    throw new Error(response.error?.message || 'Google registration failed');
  };

  // Register handler — Option A: never authenticate unverified Buyers before OTP completion
  const register = async (formData) => {
    const response = await authApi.register(formData);
    if (response.success) {
      if (!response.requires_verification && response.data?.token) {
        const newToken = response.data.token;
        const newUser = response.data.user;
        const nextMeta = updateAuthCredentials(newToken, newUser);
        localStorage.removeItem('miljor_token');
        safePostAuthMessage(
          () => new BroadcastChannel('miljor_auth_channel'),
          { type: 'LOGIN', token: newToken, user: newUser, issuedAt: nextMeta.issuedAt, seq: nextMeta.seq, senderId: nextMeta.senderId }
        );
      }
      return response;
    }
    throw new Error(response.error?.message || 'Registration failed');
  };

  // Option A: OTP verification atomically verifies the Buyer and returns a fresh SID-bound
  // session token + user. Store credentials centrally and broadcast LOGIN across tabs.
  const verifyEmail = async ({ email, otp }) => {
    const response = await authApi.verifyEmail({ email, otp });
    if (!response.success) {
      throw new Error(response.error?.message || 'Verification failed');
    }

    if (response.data?.token && response.data?.user) {
      const nextMeta = updateAuthCredentials(response.data.token, response.data.user);
      localStorage.removeItem('miljor_token');
      safePostAuthMessage(
        () => new BroadcastChannel('miljor_auth_channel'),
        { type: 'LOGIN', token: response.data.token, user: response.data.user, issuedAt: nextMeta.issuedAt, seq: nextMeta.seq, senderId: nextMeta.senderId }
      );
      return { success: true, user: response.data.user };
    }

    // Fallback profile sync if token was already established in a legacy test harness
    try {
      const profile = await authApi.getMe();
      if (profile.success && profile.data?.user) {
        setUser(profile.data.user);
        return { success: true, user: profile.data.user };
      }
    } catch {
      // Allow the buyer to sign in again rather than requesting a new OTP.
    }
    return { success: true, profileSyncPending: true };
  };

  // Resend OTP handler
  const resendOtp = async ({ email }) => {
    return await authApi.resendOtp({ email });
  };

  // Update user base cluster
  const updateBaseCluster = async (baseClusterId) => {
    const response = await authApi.updateBaseCluster(baseClusterId);
    if (response.success && response.data?.user) {
      setUser(response.data.user);
      return response.data.user;
    }
    throw new Error(response.error?.message || 'Failed to update base cluster');
  };

  // Logout handler
  const logout = async () => {
    try {
      await authApi.logout();
    } catch {
      // Ignore network errors
    } finally {
      updateAuthCredentials(null, null);
      try {
        const authChannel = new BroadcastChannel('miljor_auth_channel');
        authChannel.postMessage({ type: 'LOGOUT' });
        authChannel.close();
      } catch {
        // Ignore channel errors
      }
    }
  };

  const value = {
    user,
    token,
    isAuthenticated: Boolean(token && user),
    role: user?.role || null,
    isVerified: Boolean(user?.is_verified),
    loading,
    login,
    loginWithGoogle,
    register,
    registerWithGoogle,
    verifyEmail,
    resendOtp,
    updateBaseCluster,
    logout,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
