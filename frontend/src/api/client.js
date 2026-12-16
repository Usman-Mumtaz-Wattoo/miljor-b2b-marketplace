import axios from 'axios';
import { API_BASE_URL, buildApiUrl } from './config';

// MilJor Base API Client (Phase 6C + Phase 3 ISS-007: In-Memory Access Token & Centralized Base URL)
let inMemoryAccessToken = null;

export const setAccessToken = (token) => {
  inMemoryAccessToken = token;
};

export const getAccessToken = () => inMemoryAccessToken;

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 15000,
  withCredentials: true, // Always include cookies for session persistence
  headers: {
    'Content-Type': 'application/json',
  },
});

// Request interceptor: attach in-memory access token strictly
apiClient.interceptors.request.use(
  (config) => {
    if (inMemoryAccessToken) {
      config.headers.Authorization = `Bearer ${inMemoryAccessToken}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// Concurrency refresh queue state
let isRefreshing = false;
let failedQueue = [];

const processQueue = (error, token = null) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token);
    }
  });
  failedQueue = [];
};

// One refresh request per browser JavaScript realm. A refresh rotates an
// HttpOnly cookie: two overlapping rotations can invalidate an otherwise valid
// session (TOKEN_ALREADY_ROTATED). All hydration and interceptor users share it.
let refreshPromise = null;
export const refreshSession = () => {
  if (!refreshPromise) {
    refreshPromise = axios.post(buildApiUrl('/auth/refresh'), {}, { withCredentials: true })
      .then(response => response.data)
      .finally(() => { refreshPromise = null; });
  }
  return refreshPromise;
};

// Response interceptor: automatically refresh on 401 and retry once
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (
      error.response?.status === 429 &&
      originalRequest &&
      String(originalRequest.method || 'get').toLowerCase() === 'get' &&
      !originalRequest._rateLimitRetried
    ) {
      originalRequest._rateLimitRetried = true;
      await new Promise((resolve) => setTimeout(resolve, 1200));
      return apiClient(originalRequest);
    }

    // Option A: Strict Buyer Email Verification — clear stale unverified session and notify UI to route to /verify-email
    if (
      error.response?.status === 403 &&
      error.response?.data?.error?.code === 'EMAIL_NOT_VERIFIED'
    ) {
      const reqUrl = originalRequest?.url || '';
      if (!reqUrl.includes('/auth/login') && !reqUrl.includes('/auth/verify-email')) {
        inMemoryAccessToken = null;
        window.dispatchEvent(new CustomEvent('miljor:email-not-verified', {
          detail: { email: error.response.data.error.email || null }
        }));
      }
      return Promise.reject(error);
    }

    if (!error.response || error.response.status !== 401) {
      return Promise.reject(error);
    }

    // Do not attempt refresh on auth/recovery endpoints themselves
    const url = originalRequest.url || '';
    if (
      url.includes('/auth/login') ||
      url.includes('/auth/refresh') ||
      url.includes('/auth/logout') ||
      url.includes('/auth/register') ||
      url.includes('/auth/request-password-reset') ||
      url.includes('/auth/reset-password') ||
      url.includes('/auth/verify-email') ||
      url.includes('/auth/resend-otp')
    ) {
      return Promise.reject(error);
    }

    if (originalRequest._retry) {
      return Promise.reject(error);
    }

    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      })
        .then((token) => {
          originalRequest.headers.Authorization = `Bearer ${token}`;
          return apiClient(originalRequest);
        })
        .catch((err) => Promise.reject(err));
    }

    originalRequest._retry = true;
    isRefreshing = true;

    try {
      // Call refresh endpoint with HttpOnly cookie
      let refreshData;
      try {
        refreshData = await refreshSession();
      } catch (firstErr) {
        // R3-B/R3-E: If another tab rotated the cookie within the 15s grace window (409 TOKEN_ALREADY_ROTATED),
        // the backend intentionally preserved the valid cookie. Wait briefly for BroadcastChannel token sync
        // or perform one bounded refresh retry instead of signing the user out.
        const isConcurrentRotation =
          firstErr?.response?.status === 409 &&
          firstErr?.response?.data?.error?.code === 'TOKEN_ALREADY_ROTATED';
        if (!isConcurrentRotation) {
          throw firstErr;
        }
        const tokenBeforeWait = inMemoryAccessToken;
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (inMemoryAccessToken && inMemoryAccessToken !== tokenBeforeWait) {
          refreshData = { success: true, data: { token: inMemoryAccessToken } };
        } else {
          refreshData = await refreshSession();
        }
      }

      if (refreshData?.success && refreshData?.data?.token) {
        const newToken = refreshData.data.token;
        setAccessToken(newToken);

        // Clean up legacy localStorage storage
        localStorage.removeItem('miljor_token');

        // R3-B: Synchronize refreshed in-memory token back to React AuthContext & peer tabs
        window.dispatchEvent(new CustomEvent('miljor:token-refreshed', {
          detail: { token: newToken, user: refreshData.data.user || null }
        }));

        processQueue(null, newToken);

        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return apiClient(originalRequest);
      } else {
        throw new Error('Refresh response invalid');
      }
    } catch (refreshErr) {
      processQueue(refreshErr, null);
      const isTransientServerError =
        !refreshErr?.response || refreshErr.response.status >= 500;
      if (!isTransientServerError) {
        setAccessToken(null);
        localStorage.removeItem('miljor_token');
        localStorage.removeItem('miljor_user');
        window.dispatchEvent(new Event('miljor:auth-expired'));
      }
      return Promise.reject(refreshErr);
    } finally {
      isRefreshing = false;
    }
  }
);

export default apiClient;
