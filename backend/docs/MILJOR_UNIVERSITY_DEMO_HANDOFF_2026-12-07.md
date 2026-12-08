# MilJor — Final University Demo Handoff & Readiness Report

**Date:** 2026-12-07  
**Repository:** `umarjameel12/miljor-b2b-marketplace`  
**Branch / Base HEAD:** `feat/supplier-catalog-ux-redesign` (`650d3bcbda2aad1b786b954e99d48f47515f97f5` + verified local stabilization edits)  
**Target Scope:** Local University Presentation / Demo (**NOT** a commercial production deployment)

---

## 1. Project Overview & Existing MVP Functionality

MilJor is a B2B collective food procurement marketplace connecting commercial buyers (restaurants, caterers, kitchens, retailers) with verified wholesale suppliers.

- **Five Approved MVP Procurement Models:**
  1. **Regular Pool:** Volume-tiered collective pooling with 20% commitment deposit, MySQL advisory-lock concurrency protection, and 300-minute balance hold.
  2. **Flash Pool:** Ready-stock clearance offers with 15-minute stock holds unified under `/pools`.
  3. **Personalized Quote (Single & Grouped RFQ):** Smart Procurement Hub (`/procurement`) with 6-hour payment deadline + 30-minute grace period and numeric-only counteroffers.
  4. **Collective Quote:** Multi-buyer demand aggregation with versioned buyer consent, repricing consent enforcement, explicit organizer transfer, and unpaid-buyer-only expiry.
  5. **Recurring Procurement:** Scheduled procurement templates and cycle management.
- **Supplier Catalog & Subscriptions:**
  - Supplier-owned catalog hierarchy: `Category → Product Family → Supplier Product → Physical SKU → Offer/Listing → Pool`.
  - Physical SKU identity locked after publication; `ACTIVE` / `PAUSED` / `ARCHIVED` listing lifecycle.
  - Monthly-only subscription plans with family quotas: **Starter (`4`)**, **Growth (`13`)**, **Business (`25`)**; `ANNUAL` billing hard-rejected (`400 INVALID_BILLING_CYCLE`).
- **Admin Operations:** Role-restricted Admin Console (`/admin`) covering supplier verification, subscription `PAID_PENDING` approval & rejection refunds, catalog moderation, and pool escrow / payout approval.

---

## 2. Local Setup & Run Procedure (`npm run dev`)

Use the existing local development configuration as-is (do **not** modify `.env`, ports, or database settings during demo prep):

1. **Prerequisites:** Local MySQL 8.x running with existing `miljor_db`, Node.js installed, existing `backend/.env` intact.
2. **Start Backend (Terminal 1):**
   ```powershell
   cd backend
   npm run dev
   ```
   *(Serves Express API on configured local port, default `http://localhost:5000`, connected to `miljor_db`.)*
3. **Start Frontend (Terminal 2):**
   ```powershell
   cd frontend
   npm run dev
   ```
   *(Serves Vite dev server on `http://localhost:3000`, proxying `/api` to the backend.)*

---

## 3. Database Configuration & Safety Boundaries

- **Local Development DB:** `miljor_db` (MySQL 8.0.45, `113` tables, `71/71` applied migrations).
- **Isolated Test DB:** `miljor_test_db` (reserved strictly for automated backend tests; never run mutable tests against `miljor_db`).
- **Migration Integrity:** `71` forward SQL migrations (`001`–`124`) + `5` companion `*_rollback.sql` scripts explicitly excluded by `backend/database/migrationManifest.js`. Zero `FLOAT`/`DOUBLE` monetary columns; exact `DECIMAL` arithmetic enforced.
- **UTC Enforcement:** `backend/src/config/db.js`, `dbConfig.js`, and `runMigrations.js` enforce `timezone: 'Z'` and `SET time_zone = '+00:00'`.
- **Operational Restrictions:** See [MILJOR_DB_OPERATIONS_SAFETY.md](./MILJOR_DB_OPERATIONS_SAFETY.md) — never run legacy `migrateAndSeed.js` or destructive `*_rollback.sql` scripts against a populated database.

---

## 4. Authentication & Role-Based Access Control

- **Backend Auth (`authGuard.js`, `sessionService.js`, `authController.js`):**
  - `bcryptjs` (12 rounds) password hashing; fail-closed password-reset cooldown hashing (`resolveCooldownKey()`).
  - HS256 JWT with pinned `issuer`/`audience`, mandatory session binding (`sid`), real-time DB `role` and `BLOCKED`/`SUSPENDED` checks.
  - 256-bit opaque refresh tokens stored as SHA-256 hashes with strict rotation and family-wide revocation on replay.
- **Frontend Route Guards (`frontend/src/App.jsx` & `ProtectedRoute.jsx`):**
  - Public: `/`, `/pools`, `/suppliers`, `/suppliers/:id`, `/login`, `/register`, `/forgot-password`, `/verify-email`, `*` (`NotFoundPage`).
  - Buyer-only (`['BUYER']`): `/checkout/:orderId`, `/payment/return`, `/payment/cancelled`.
  - Buyer & Supplier (`['BUYER', 'SUPPLIER']`): `/orders`, `/procurement` (Admin strictly denied and redirected to `/admin`).
  - Supplier-only (`['SUPPLIER']`): `/supplier/*`.
  - Admin-only (`ADMIN_ROLES`): `/admin/*`.
  - Global crash containment: `<ErrorBoundary>` wraps all routes with Bearer-token redaction and recovery action.

---

## 5. Safepay V3 Sandbox Behavior

- **Active Provider:** Safepay **V3 Sandbox only** (`SAFEPAY_ENV=sandbox`); legacy V1 checkout is hard-disabled (`V1_CHECKOUT_DISABLED`).
- **Verification & Security:** Raw-body HMAC-SHA512 webhook signature validation, replay idempotency, amount/currency fail-closed mismatch checks, and server-to-server `fetchTracker` reconciliation.

---

## 6. Financial Safeguards & Disabled External Money Movement

- `ALLOW_EXTERNAL_MONEY_MOVEMENT=false` is enforced across runtime and scheduler checks.
- **No live charges, refunds, or supplier payouts** can execute; Admin payout and refund approvals stop safely at `APPROVED`.
- All **4 automated background expiry/recurring workers** remain disabled by default behind strict dual opt-in flags (`schedulerService.js`).
- Production Mailtrap sandbox fallback is prohibited and no hardcoded Mailtrap inbox IDs remain (`emailService.js`).

---

## 7. Recorded Test Evidence & Verification Status

### Independently Verified in Current Stabilization Programme (Exact Recorded Results)

| Verification | Scope | Result | Freshness / Evidence Type |
| :--- | :--- | :---: | :--- |
| Frontend Regression Suite (`12/12` files, C3-A3) | All 12 files in `frontend/tests/` (incl. `phase3_frontend_gate`, `design_system_tokens`, `parse_deadline`, `auth_v2`, `forgot_password`, `google_auth`, `package_c`, `package_e1`, `package_e2`, `part5a_*`) | **`12/12 PASS` (`95/95` assertions)** | Independently executed (read-only) |
| Pure Backend Unit & Source Gates (`17/17` `SAFE_PURE`, C3-B + C3-B2) | All 17 transitively verified zero-DB backend gates | **`17/17 PASS`** | Independently executed (zero-DB) |
| Safepay Sandbox Payment Gate (`part4e3_safepay_sandbox_payment_gate.js`, C3-C) | Checkout, HMAC-SHA512 webhooks, idempotency, escrow, `miljor_db` checksum | **`28/28 PASS`** | Independently executed (`miljor_test_db`) |
| Payment Recovery Gate (`part4e3_6_payment_recovery_gate.js`, C3-C) | `fetchTracker` sandbox GET, reconciliation defenses, `miljor_db` checksum | **`18/18 PASS`** | Independently executed (`miljor_test_db`) |
| DB & Migration Safety Gate (`phase_f1_db_safety_gate.js`, F1R-2) | `DB-F01`–`DB-F04` + `F1R-01`–`F1R-03` (`17` F1 + `3` F1R-2) | **`20/20 PASS`** | Independently executed (zero-DB) |
| Migration Manifest Preflight (`database/migrationManifest.js`) | `71` forward migrations + canonical `046`–`053` SHA-256 | **`PASS` (`71/71`)** | Independently executed (zero-DB) |
| Isolated `ErrorBoundary` Runtime Harness (Phase D Remediation) | Controlled throw catch, Bearer redaction, fallback UI, `handleReset()` | **`4/4 PASS`** | Independently executed (Vite SSR harness) |
| Live Browser Admin & Post-Fix Route Checks (Phase D) | `/admin` (+ reload), 4 Admin sub-routes, Admin→`/orders`/`/procurement`/`/supplier/dashboard` redirects, `/pools`, 404 | **`PASS` (`0` console/API errors)** | Independently host-verified (`127.0.0.1:3001`) |
| Prior Session Gates (Same Core Codebase) | `phase1_regular_deposit_gate.js` (`18/18`), `phase2_config_scheduler_env_gate.js` (`23/23`), `phase3_email_mailtrap_gate.js` (`7/7`), `part4e8_operational_security_gate.js` (`25/25`), isolated Vite production build (`2252` modules, `0` errors), `npm audit --omit=dev` (`0` vulns BE & FE) | **`PASS`** | Executed earlier in session |

### Historical / User-Reported / Deferred Items (Not Re-Run in Phase G)
- **Full 42-Suite Master Regression (`master_regression_runner.js`):** Not re-run during Phases C–G (resets 35 tables in `miljor_test_db`); prior historical regression passes remain recorded in `MILJOR_PHASE_LOG.md`.
- **User-Reported Test Completion:** The user confirmed required demo tests are already complete; per Phase G instructions, no additional test reruns were performed during this documentation phase.
- **D1 / D3 Clean-Session Browser Checks:** Deferred/environment-blocked in automated webview (persistent `httpOnly` cookie; zero-DB-write rule); covered by `phase3_frontend_gate.test.js` (`6/6` PASS) and verifiable manually in an Incognito window during demo rehearsal.

---

## 8. Known Limitations & Production-Only Prerequisites

### Production-Only Infrastructure Items (Not Applicable to Local Demo)
- **Managed cloud MySQL TLS/port handshake:** **`NOT APPLICABLE TO LOCAL DEMO`** — production-only verification.
- **Managed cloud backup and independent restore:** **`NOT APPLICABLE TO LOCAL DEMO`** — production-only requirement.
- **Staging load balancer `/health/ready`:** **`NOT APPLICABLE TO LOCAL DEMO`** — production/staging-only verification.
- **Other Production-Only Prerequisites (Unprovisioned):** Cloud hosting, DNS/TLS, staging HTTPS cookie/CORS check (`SEC-E01`), production SMTP, Google OAuth production origins, live Safepay merchant credentials + human checkout, and `backupDatabase.js` credential-passing refactor (`F1R-04`).

### Minor Known Local UI Copy Notes (Non-Blocking for Demo)
- `DEF-B01`: `frontend/src/pages/LandingPage.jsx` lines 103 & 629 still contain `"Lahore"` in fallback showcase/footer copy.
- `DEF-B02`: Buyer/Supplier UI copy in `CheckoutPage.jsx:484`, `SupplierBusinessProfileEditor.jsx`, `SupplierOnboardingWizard.jsx`, and `SupplierDashboardPage.jsx:364` still contains `"tax"` wording.

---

## 9. Safe Demo Operating Instructions

1. Run exclusively via local `npm run dev` (backend + frontend) against existing `miljor_db`.
2. Keep `ALLOW_EXTERNAL_MONEY_MOVEMENT=false`, `SAFEPAY_ENV=sandbox`, and all background expiry workers disabled.
3. Do **not** run `migrateAndSeed.js`, `*_rollback.sql`, or destructive test resets against `miljor_db`.
4. Do **not** modify `supplier_id=50` records or expose `.env` credentials during screen sharing.
5. Demonstrate Buyer, Supplier, and Admin journeys using pre-existing demo accounts; for Safepay checkout, demonstrate hosted sandbox initiation and verification without real cards or live payouts.

---

## 10. Final Demo-Readiness Assessment

- **Local University Demo Readiness:** **`READY FOR LOCAL DEMO`** (all core B2B workflows, role-based access controls, Safepay V3 sandbox payment/recovery gates, `12/12` frontend tests, `17/17` pure backend tests, `20/20` DB safety checks, and Admin browser views verified with zero open critical/high defects).
- **Commercial Production Launch Readiness:** **`NOT PRODUCTION-READY / EXTERNALLY BLOCKED`** (by design — cloud infrastructure, live merchant credentials, and staging verification are out of scope for this local university demo).
