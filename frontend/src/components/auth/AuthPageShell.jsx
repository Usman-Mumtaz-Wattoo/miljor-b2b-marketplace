// =============================================================================
// src/components/auth/AuthPageShell.jsx
// Unified Responsive Authentication Shell for Login, Register, Forgot/Reset
// Password, and Email OTP Verification.
//
// - Mobile & Tablet (< lg): Removes the tall stacked Welcome card above the
//   form. Integrates the existing Welcome hero image and subtle editorial
//   Welcome text directly into the page background composition with a
//   theme-aware contrast overlay so the foreground form is immediately usable.
// - Desktop (>= lg): Preserves the balanced Split Luxury layout (AuthHeroPanel
//   left + Form right) with fluid max-width scaling for browser zoom (67%-175%).
// =============================================================================
import React from 'react';
import { useTheme } from '../../context/ThemeContext';
import { AuthAppearanceControl } from './AuthAppearanceControl';
import { AuthHeroPanel, getMobileAuthBgConfig } from './AuthHeroPanel';

export function AuthPageShell({
  pageType = 'signin',
  role = 'BUYER',
  preferences = { layoutStyle: 'enhanced', showBrandPanel: true, showBackgroundImage: true },
  desktopMaxWidthClass = 'lg:max-w-4xl',
  singleMaxWidthClass = 'max-w-md',
  formMinHeightClass = 'lg:min-h-[400px]',
  formPaddingClass = 'p-4 sm:p-5 lg:p-6',
  children,
}) {
  const { isDark } = useTheme();
  const mobileBg = getMobileAuthBgConfig(pageType, isDark);
  const showBrandPanel = preferences?.showBrandPanel !== false;
  const showBackgroundImage = preferences?.showBackgroundImage !== false;
  const isOriginal = preferences?.layoutStyle === 'original';

  return (
    <div
      className="min-h-[calc(100vh-4.5rem)] flex items-center justify-center py-2 px-3 sm:px-4 transition-colors duration-300 relative overflow-hidden"
      style={{ background: 'var(--bg-auth)' }}
    >
      {/* Mobile-only (< lg): Transparent page-specific procurement image over untouched original var(--bg-auth) */}
      {showBackgroundImage && (
        <div
          className="lg:hidden absolute inset-0 z-0 pointer-events-none select-none overflow-hidden"
          aria-hidden="true"
        >
          <picture className="block w-full h-full">
            {mobileBg.webpSrc && <source srcSet={mobileBg.webpSrc} type="image/webp" />}
            <img
              src={mobileBg.src}
              alt=""
              className="w-full h-full object-cover"
              style={{
                opacity: mobileBg.opacity,
                objectPosition: mobileBg.objectPosition,
              }}
            />
          </picture>
        </div>
      )}

      {/* Preserved Appearance Customizer Control (Hidden from view to prevent clutter) */}
      <div className="hidden" aria-hidden="true">
        <AuthAppearanceControl />
      </div>

      {/* ORIGINAL LAYOUT MODE (Reversible single-card presentation) */}
      {isOriginal ? (
        <div
          className={`w-full ${singleMaxWidthClass} p-5 sm:p-6 rounded-3xl auth-box-enhanced miljor-fade-up relative z-10 shadow-xl my-auto border`}
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {children}
        </div>
      ) : (
        /* ENHANCED SPLIT LUXURY LAYOUT: Mobile clean foreground card over outer page bg; Desktop unchanged */
        <div
          className={`w-full ${
            showBrandPanel ? `max-w-md ${desktopMaxWidthClass}` : singleMaxWidthClass
          } rounded-3xl auth-box-enhanced miljor-fade-up shadow-2xl relative z-10 overflow-hidden transition-all duration-300 my-auto`}
        >
          <div className={`grid ${showBrandPanel ? 'grid-cols-1 lg:grid-cols-12' : 'grid-cols-1'}`}>
            {/* Desktop Split Hero Panel (Hidden on < lg so mobile has zero stacked Welcome card) */}
            {showBrandPanel && (
              <AuthHeroPanel
                pageType={pageType}
                role={role}
                showBackgroundImage={showBackgroundImage}
                className={`hidden lg:flex lg:col-span-5 ${formMinHeightClass}`}
              />
            )}

            {/* Right / Main Form Panel — clean readable card background with zero image inside */}
            <div
              className={`${
                showBrandPanel ? 'lg:col-span-7' : 'col-span-1'
              } ${formPaddingClass} flex flex-col justify-center ${formMinHeightClass}`}
              style={{
                background: 'var(--bg-auth-form)',
                boxShadow: 'var(--shadow-auth-form)',
              }}
            >
              {children}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default AuthPageShell;
