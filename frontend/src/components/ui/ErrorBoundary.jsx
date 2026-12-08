import React from 'react';

/**
 * MilJor Global React ErrorBoundary (ISS-006)
 * Catches unexpected rendering errors in descendant components and presents
 * a minimal, theme-aware quiet-luxury fallback without exposing sensitive data.
 */
export class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      errorName: null
    };
    this.handleReset = this.handleReset.bind(this);
    this.handleReturnHome = this.handleReturnHome.bind(this);
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorName: error?.name || 'Error'
    };
  }

  componentDidCatch(error) {
    // Log strictly sanitized diagnostic metadata (no tokens, cookies, PII, or backend payloads)
    const safeName = typeof error?.name === 'string' ? error.name : 'RenderError';
    const safeMsg = typeof error?.message === 'string'
      ? error.message.slice(0, 160).replace(/Bearer\s+\S+/gi, '[REDACTED]')
      : 'Unexpected rendering error';
    if (typeof this.props.onError === 'function') {
      this.props.onError({ name: safeName, message: safeMsg });
    } else if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error(`[MilJor UI Boundary] ${safeName}: ${safeMsg}`);
    }
  }

  handleReset() {
    this.setState({ hasError: false, errorName: null });
    if (typeof this.props.onReset === 'function') {
      this.props.onReset();
    }
  }

  handleReturnHome() {
    this.setState({ hasError: false, errorName: null });
    if (typeof window !== 'undefined' && window.location) {
      window.location.assign('/');
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (typeof this.props.fallback === 'function') {
      return this.props.fallback({
        errorName: this.state.errorName,
        reset: this.handleReset
      });
    }

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="min-h-[60vh] flex items-center justify-center px-6 py-16"
        style={{
          backgroundColor: 'var(--bg-page)',
          color: 'var(--text-primary)'
        }}
      >
        <div
          className="w-full max-w-md rounded-2xl border p-8 text-center shadow-sm"
          style={{
            backgroundColor: 'var(--bg-card, var(--bg-surface))',
            borderColor: 'var(--border-subtle, rgba(168, 139, 91, 0.25))'
          }}
        >
          <p
            className="text-xs font-medium uppercase tracking-[0.18em] mb-3"
            style={{ color: 'var(--brand-accent)' }}
          >
            Display Interrupted
          </p>
          <h1
            className="text-xl font-semibold mb-2"
            style={{ color: 'var(--text-primary)' }}
          >
            Something went wrong
          </h1>
          <p
            className="text-sm leading-relaxed mb-6"
            style={{ color: 'var(--text-secondary)' }}
          >
            An unexpected display error occurred. Your account and orders remain safe.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={this.handleReset}
              className="px-5 py-2.5 rounded-xl text-sm font-medium transition-opacity hover:opacity-90 cursor-pointer"
              style={{
                backgroundColor: 'var(--brand-accent)',
                color: 'var(--text-on-champagne, #12211a)'
              }}
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={this.handleReturnHome}
              className="px-5 py-2.5 rounded-xl text-sm font-medium border transition-opacity hover:opacity-80 cursor-pointer"
              style={{
                backgroundColor: 'transparent',
                borderColor: 'var(--border-subtle, rgba(168, 139, 91, 0.35))',
                color: 'var(--text-primary)'
              }}
            >
              Return Home
            </button>
          </div>
        </div>
      </div>
    );
  }
}

export default ErrorBoundary;
