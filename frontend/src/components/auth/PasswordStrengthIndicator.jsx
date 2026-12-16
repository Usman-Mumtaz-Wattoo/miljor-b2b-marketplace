// =============================================================================
// src/components/auth/PasswordStrengthIndicator.jsx
// MilJor Premium Authentication UX: Real-Time Password Checklist & Strength
// Evaluates length, diversity, and common predictability without external deps
// =============================================================================
import React from 'react';
import { Check, X } from 'lucide-react';

/**
 * Calculates password strength score (0 to 3)
 * @param {string} password
 * @returns {{ score: number, label: 'WEAK' | 'FAIR' | 'STRONG', color: string }}
 */
export function calculatePasswordStrength(password) {
  if (!password) {
    return { score: 0, label: 'WEAK', color: 'var(--status-danger)' };
  }

  let score = 0;
  const length = password.length;
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSpecial = /[^a-zA-Z0-9]/.test(password);
  const hasMixedCase = /[a-z]/.test(password) && /[A-Z]/.test(password);

  // Repetition check (e.g. 'aaaa', '1111')
  const hasRepeated = /(.)\1{3,}/.test(password);

  // Baseline requirement: 8+ chars, letters and numbers
  if (length >= 8 && hasLetter && hasNumber) {
    score = 1; // Base FAIR
  }

  if (score >= 1) {
    // Increment for depth
    if (length >= 10 && (hasMixedCase || hasSpecial)) {
      score = 2; // STRONG
    }
    if (length >= 12 && hasSpecial && hasMixedCase && !hasRepeated) {
      score = 3; // VERY STRONG
    }
  }

  if (score === 0) {
    return { score: 0, label: 'WEAK', color: 'var(--status-danger)' };
  }
  if (score === 1) {
    return { score: 1, label: 'FAIR', color: '#c89528' };
  }
  return { score: 2, label: 'STRONG', color: 'var(--brand-emerald)' };
}

export function PasswordStrengthIndicator({
  password = '',
  confirmPassword = null,
  showChecklist = true,
}) {
  const isLengthValid = password.length >= 8;
  const hasLetter = /[a-zA-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const isMatch = confirmPassword !== null ? (password === confirmPassword && password.length > 0) : null;

  const { score, label } = calculatePasswordStrength(password);

  if (!password && confirmPassword === null) return null;

  return (
    <div className="space-y-1.5 pt-0.5 select-none animate-in fade-in duration-150">
      {/* Visual Bar Indicator */}
      {password.length > 0 && (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] font-sans">
            <span style={{ color: 'var(--text-muted)' }}>Password Strength</span>
            <span
              className="font-semibold tracking-wider text-[10px]"
              style={{
                color: score === 0 ? 'var(--status-danger)' : score === 1 ? '#c89528' : 'var(--brand-emerald)',
              }}
            >
              {label}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 h-1">
            <div
              className="h-full rounded-full transition-colors duration-200"
              style={{
                backgroundColor: password.length > 0 ? (score === 0 ? 'var(--status-danger)' : score === 1 ? '#c89528' : 'var(--brand-emerald)') : 'var(--border-subtle)',
              }}
            />
            <div
              className="h-full rounded-full transition-colors duration-200"
              style={{
                backgroundColor: score >= 1 ? (score === 1 ? '#c89528' : 'var(--brand-emerald)') : 'rgba(150, 150, 150, 0.2)',
              }}
            />
            <div
              className="h-full rounded-full transition-colors duration-200"
              style={{
                backgroundColor: score >= 2 ? 'var(--brand-emerald)' : 'rgba(150, 150, 150, 0.2)',
              }}
            />
          </div>
        </div>
      )}

      {/* Live Requirement Checklist in One Horizontal Line (mobile single-line; desktop unchanged) */}
      {showChecklist && (
        <div
          data-testid="password-requirements-row"
          className="flex flex-nowrap lg:flex-wrap items-center justify-between gap-x-0.5 min-[360px]:gap-x-1 min-[430px]:gap-x-1.5 sm:gap-x-2 lg:gap-x-2.5 lg:gap-y-1 text-[7.25px] min-[360px]:text-[8.25px] min-[390px]:text-[9px] min-[430px]:text-[10px] sm:text-[11px] lg:text-[11px] tracking-[-0.025em] min-[430px]:tracking-[-0.01em] sm:tracking-normal font-sans pt-0.5 whitespace-nowrap"
        >
          <div className="flex items-center gap-0.5 sm:gap-1 lg:gap-1.5 shrink-0">
            {isLengthValid ? (
              <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 flex items-center justify-center text-stone-400">•</span>
            )}
            <span style={{ color: isLengthValid ? 'var(--text-primary)' : 'var(--text-muted)' }}>
              8+ characters
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 lg:gap-1.5 shrink-0">
            {hasLetter ? (
              <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 flex items-center justify-center text-stone-400">•</span>
            )}
            <span style={{ color: hasLetter ? 'var(--text-primary)' : 'var(--text-muted)' }}>
              Contains letters
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 lg:gap-1.5 shrink-0">
            {hasNumber ? (
              <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
            ) : (
              <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 flex items-center justify-center text-stone-400">•</span>
            )}
            <span style={{ color: hasNumber ? 'var(--text-primary)' : 'var(--text-muted)' }}>
              Contains numbers
            </span>
          </div>

          {confirmPassword !== null && (
            <div className="flex items-center gap-0.5 sm:gap-1 lg:gap-1.5 shrink-0">
              {isMatch ? (
                <Check className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : confirmPassword.length > 0 ? (
                <X className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 text-red-500 shrink-0" />
              ) : (
                <span className="w-2.5 h-2.5 sm:w-3 sm:h-3 lg:w-3.5 lg:h-3.5 flex items-center justify-center text-stone-400">•</span>
              )}
              <span
                style={{
                  color: isMatch
                    ? 'var(--text-primary)'
                    : confirmPassword.length > 0
                    ? 'var(--status-danger)'
                    : 'var(--text-muted)',
                }}
              >
                Passwords match
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default PasswordStrengthIndicator;
