# Release Report — TPS-UTM-Param Expert `v1.0.0`

**Author:** Tejinder Pal Singh (`www.tezizone.in`)  
**Release Version:** `1.0.0`  
**Specification Revision:** `1.1` (Demo Lab and Security)  
**Release Classification:** `Ready for Tested Node.js 22 / SQLite Runtime`  
**Verification Date:** `2026-12-15`

---

## 1. Executive Summary & Scope Honesty

All **13 architectural module boundaries** (`authentication`, `workspaces`, `projects`, `utm-engine`, `campaigns`, `sdk`, `test-runner`, `event-ingestion`, `analytics`, `integrations`, `reports`, `ai`, `operations`) and **13 transactional, reversible database migrations** (`20261211_001` through `20261215_013`) are implemented and verified in the **Node.js 22 + Express 4 + Vite 8 + React 19 + Node SQLite** runtime.

**Explicit Runtime & Container Boundaries (Not Fabricated):**
- **Verified Runtime:** Node.js `v22.24.0`, Express `4.22.1`, React `19.2.4`, Vite `8.0.0`, native `node:sqlite`, `esbuild` SDK compiler, `tar`/`gzip`/`sha256sum`.
- **Blocked / Unverified in This Container (Requires Target Host Validation):**
  1. **PHP 8.3+ / Composer / MySQL 8.0 LAMP Target:** `php`, `composer`, and `mysql` binaries are not installed in this preview container; PHP parity fixtures (`php/src/UtmTransferEngine.php` and `php/tests/run_utm_fixtures.php`) and `docs/DEPLOYMENT.md` must be executed on the target LAMP host before claiming LAMP runtime verification.
  2. **Headless Chromium Playwright Worker Execution:** Chromium binaries are absent in this container; `POST /api/v1/tests/worker/jobs` cleanly returns `503 WORKER_UNAVAILABLE` with automatic fallback to manual DevTools verification, and live SSRF/egress controls (`worker/browser-worker.ts`, `src/server/worker/egressGuard.ts`) were verified via automated tests in Node.js 22.
  3. **Docker Daemon Build Verification:** `Dockerfile`, `.dockerignore`, `docker-compose.yml`, and `.github/workflows/ci.yml` were created and reviewed, but `docker build` cannot execute without a Docker daemon in this container.

---

## 2. Verified Automated Test & Build Results

| Gate | Command | Result | Details |
|---|---|---|---|
| Full Test Suite (Batches 01–12 + Settings) | `npm test` | **48 / 48 Passed** (`20.93s`) | Covers Installer lock, Scrypt/AES-GCM/TOTP/Email+Phone MFA, multi-provider SMTP, Workspace RBAC, Demo sandbox isolation, 11 UTM fixtures, Campaigns/Redirects/SDK, Offline Simulator, Worker SSRF/egress, Event Ingest, 10-view Analytics, CRM HMAC Webhooks, Formula-safe CSV/XLSX/PDF/JSON Exports, AI Prompt-Injection/SSRF/Offline Fallback, Backups/Update Center, and Batch 12 E2E + Ed25519 Release Packaging. |
| Production Frontend + Type Check | `npm run build` / `compile_applet` | **Passed** | Vite 8 production bundle compiled to `dist/` without errors. |
| TypeScript / Lint Validation | `npm run lint` | **Passed** | Zero TypeScript diagnostics across client, server, worker, and scripts. |
| SDK Bundle Size Budget (`<= 15 KB` gzip) | `src/server/sdk/sdkBundle.ts` | **5,123 bytes (5.00 KB) gzipped** | `33.3%` of the `15,360` byte budget; SRI hash and versioned `/sdk/v1/tps-utm.min.js` verified. |
| Release Archive & Secret Scan | `npm run package:release` | **Passed** | Generates `release/tps-utm-param-expert-v1.0.0.tar.gz`, `release/release-manifest.json`, and `release/SHA256SUMS.txt` with `secret_scan_passed: true` and excludes `.env`, `*.sqlite*`, `node_modules/`, and `data/`. |

---

## 3. Observed Performance Benchmarks

Measured directly inside `tests/batch07-analytics-ingestion.test.ts` running against Node.js 22 + SQLite:

| Operation | Measured Latency / Throughput | Target |
|---|---|---|
| Batched Public Event Ingestion (`500` events) | **`127.0 ms`** (`3,938 events/s`) | `< 1,000 ms` |
| Analytics Overview Query (`queryAnalyticsOverview`) | **`6.0 ms`** | `< 150 ms` |
| Analytics Breakdowns Query (Sources / Campaigns / Devices) | **`7.8 ms`** | `< 150 ms` |
| Paginated Analytics Event Stream Query | **`3.4 ms`** | `< 150 ms` |

---

## 4. Security & Privacy Verification Highlights

- **Production Profile Guardrails (`src/server/config/env.ts`):** Startup hard-fails if `APP_ENV=production` is paired with `DEMO_PROFILE_ENABLED=true`, `ALLOW_UNSIGNED_UPDATES=true`, or `WORKER_ALLOWED_TEST_ORIGINS`. Production responses never expose `dev_preview_code` MFA hints.
- **Cryptography & Credentials:** Passwords use `scrypt` (`N=16384`, random per-user salt); SMTP passwords, AI provider keys, MFA secrets, and webhook signing secrets are encrypted at rest via AES-256-GCM; signed backups and release manifests support HMAC-SHA256 and Ed25519 verification.
- **SSRF, Open-Redirect & Formula Injection Defenses:** Managed redirects (`/r/:slug`) validate against project destination allowlists on creation and hit; domain ownership, webhook, SMTP, AI endpoints, and worker targets resolve DNS and block loopback, link-local (`169.254.0.0/16`), and RFC1918 private IPs; CSV/XLSX exports neutralize spreadsheet formulas (`=`, `+`, `-`, `@`).
- **Privacy & PII Stripping:** Telemetry stores minimal pseudonymous session identifiers (`ip_prefix` only, zero raw IP persistence), enforces consent gating, and CRM webhook ingestion strips raw lead PII (`[PII_STRIPPED]`) by default.

---

## 5. Shipped Release Artifacts & Documentation

- **Containers & CI:** `Dockerfile`, `docker-compose.yml` (with isolated `--profile worker`), `.dockerignore`, `.github/workflows/ci.yml`
- **Packaging Automation:** `scripts/package-release.ts`, `src/server/operations/releasePackager.ts`, `/api/v1/operations/release-readiness`, `/api/v1/operations/release-package`, and the **Release Packaging** tab in **Hardening & Updates**
- **Documentation:** `docs/OPENAPI_V1.md`, `docs/USER_ADMIN_GUIDE.md`, `docs/DEPLOYMENT.md`, `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/THREAT_MODEL.md`, `docs/INTEGRATIONS_GA4_GTM.md`, `docs/WORKER_DEPLOYMENT.md`, `docs/BUILD_STATUS.md`, `CHANGELOG.md`
