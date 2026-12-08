// =============================================================================
// src/api/config.js
// Centralized Frontend API Base URL Configuration (ISS-007)
// Reads public VITE_API_BASE_URL when configured, defaulting safely to '/api/v1'
// to preserve local Vite dev proxy behavior (localhost:5000).
// Never store secrets in VITE_* variables.
// =============================================================================

const DEFAULT_API_BASE_URL = '/api/v1';

function readEnvApiBaseUrl() {
  try {
    return typeof import.meta !== 'undefined' && import.meta.env
      ? import.meta.env.VITE_API_BASE_URL
      : undefined;
  } catch {
    return undefined;
  }
}

export function resolveApiBaseUrl(rawValue = readEnvApiBaseUrl()) {
  if (rawValue === undefined || rawValue === null) {
    return DEFAULT_API_BASE_URL;
  }
  const trimmed = String(rawValue).trim();
  if (!trimmed) {
    return DEFAULT_API_BASE_URL;
  }

  const normalized = trimmed.replace(/\/+$/, '');
  if (!normalized) {
    return DEFAULT_API_BASE_URL;
  }

  // If a full origin or path already ends with /api/v1, keep it as-is
  if (/\/api\/v1$/i.test(normalized)) {
    return normalized;
  }

  // If a bare origin (e.g. https://api.miljor.pk) is provided, append /api/v1
  if (/^https?:\/\//i.test(normalized)) {
    return `${normalized}/api/v1`;
  }

  // Relative path starting with /
  if (normalized.startsWith('/')) {
    return normalized;
  }

  return DEFAULT_API_BASE_URL;
}

export function buildApiUrl(path, rawBaseUrl = readEnvApiBaseUrl()) {
  const base = resolveApiBaseUrl(rawBaseUrl);
  if (!path) return base;
  let cleanPath = String(path).trim();
  if (/^https?:\/\//i.test(cleanPath)) {
    return cleanPath;
  }
  // Avoid duplicating /api/v1 if caller passes '/api/v1/...'
  if (/^\/?api\/v1(\/|$)/i.test(cleanPath)) {
    cleanPath = cleanPath.replace(/^\/?api\/v1/i, '');
  }
  if (!cleanPath.startsWith('/')) {
    cleanPath = `/${cleanPath}`;
  }
  return `${base}${cleanPath}`;
}

export const API_BASE_URL = resolveApiBaseUrl();
