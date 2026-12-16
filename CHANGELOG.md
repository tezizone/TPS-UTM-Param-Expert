# Changelog

All notable changes to **TPS-UTM-Param Expert** are documented in this file.  
**Author:** Tejinder Pal Singh (`www.tezizone.in`)  
**Version:** `1.0.0` (Spec Revision `1.1`)

## [1.0.0] - 2026-12-15 — Batches 09–12: Exports, AI Assistant, Hardening, QA & Release Packaging

### Added (Batch 12 — End-to-End QA, Release & Packaging)
- Containerization & CI/CD pipeline (`Dockerfile`, `docker-compose.yml` with isolated `--profile worker`, `.dockerignore`, `.github/workflows/ci.yml` running lint, production config checks, full test suite, build, and release tarball packaging).
- Deterministic release packager & secret-leak scanner (`src/server/operations/releasePackager.ts`, `scripts/package-release.ts`, `npm run package:release`) generating `release/tps-utm-param-expert-v1.0.0.tar.gz`, `release/release-manifest.json` (SHA-256 + optional Ed25519 signature), and `release/SHA256SUMS.txt` while excluding `.env`, databases, and credentials.
- Release readiness & packaging endpoints (`GET /api/v1/operations/release-readiness`, owner-only `POST /api/v1/operations/release-package`) plus the **Release Packaging** tab in **Hardening & Updates** (`src/components/OperationsView.tsx`).
- Comprehensive operational documentation (`docs/OPENAPI_V1.md`, `docs/USER_ADMIN_GUIDE.md`, `docs/RELEASE_REPORT.md`, updated `docs/DEPLOYMENT.md` and `docs/BUILD_STATUS.md`) and end-to-end QA suite (`tests/batch12-e2e-release.test.ts` — **48/48** total tests passing across Batches 01–12).

### Added (Batch 11 — Security Hardening, Signed Backups & Update Center)
- Reversible migration `20261215_013` adding `system_backups` and `system_update_releases`.
- Production startup configuration locks (`ALLOW_UNSIGNED_UPDATES=false`, rejecting unsafe flags when `APP_ENV=production`).
- Live security hardening audit, gzipped credential-redacted `tps.backup.v1` exports with isolated in-memory SQLite restore rehearsals, and Ed25519/HMAC-SHA256 verified Update Center with mandatory preflight backups (`src/server/operations/operationsService.ts`, `src/server/api/v1/operationsRouter.ts`, `src/components/OperationsView.tsx`, `tests/batch11-operations.test.ts`).

### Added (Batch 10 — Secure AI Diagnostic Assistant & OpenAI-Compatible Gateway)
- Reversible migration `20261215_012` adding `ai_providers`, `ai_conversations`, and `ai_messages`.
- Encrypted workspace-scoped OpenAI-compatible AI provider registry with SSRF/DNS-rebinding endpoint checks, strict prompt-injection boundary wrappers, secret scrubbing, read-only attribution diagnosis tools, automatic offline deterministic fallback, and **AI Assistant** UI (`src/server/ai/aiService.ts`, `src/server/api/v1/aiRouter.ts`, `src/components/AiAssistantView.tsx`, `tests/batch10-ai-assistant.test.ts`).

### Added (Batch 09 — Reports & Formula-Safe Multi-Format Exports)
- Reversible migration `20261215_011` adding `report_exports` with TTL expiry (`410 EXPORT_EXPIRED`).
- Analytics-reconciled CSV, XLSX, PDF, and JSON report generator neutralizing spreadsheet formula injection (`=`, `+`, `-`, `@`), preserving project timezone formatting and Live/Test traffic separation, plus **Reports** UI (`src/server/reports/reportsService.ts`, `src/server/api/v1/reportsRouter.ts`, `src/components/ReportsView.tsx`, `tests/batch09-reports-exports.test.ts`).

### Added (Settings Enhancement — Multi-Provider SMTP, World Timezones & Enhanced 2-Step Verification)
- Multi-provider **Configure SMTP** workflow (`gmail`, `outlook`, `ses`, `sendgrid`, `mailgun`, `postmark`, `custom`) with AES-256-GCM secret storage, SSRF host blocking, and non-demo safeguards.
- **Workspace & Security Settings** expanded with complete IANA world timezones (`Intl.supportedValuesOf('timeZone')`) and toggleable **Enhanced 2-Step Verification** supporting TOTP authenticator, email, and SMS/phone verification channels (`tests/settings-smtp-mfa.test.ts`).

## [Unreleased] — Batch 08: Form/CRM Integrations & Conversion Verification

### Added
- Reversible migration `20261211_009` (`src/server/db/database.ts`) adding `integration_webhooks`, `conversion_correlations`, `webhook_deliveries`, `conversion_evidence`, `integration_alert_rules`, and `integration_alerts`.
- Origin-validated `postMessage` contract (`tps.iframe.v1`) with signed project-scoped correlation tokens (`POST /api/v1/integrations/postmessage/correlation` & `/events`), compact SDK bridge helper (`attachPostMessageBridge` in `src/sdk/tps-utm-sdk.ts`, still `<= 15 KB` gzipped), and strict separation between `client_form_submit` (`unconfirmed_client_only`) and confirmed CRM conversions.
- Authenticated HMAC-SHA256 signed CRM/form webhooks over exact raw request bodies (`server.ts`, `src/server/integrations/integrationsService.ts`, `src/server/api/v1/integrationsRouter.ts`) enforcing `±300s` replay protection, idempotent `X-TPS-Delivery-Id`, cross-project isolation, AES-256-GCM encrypted/rotatable signing secrets, automatic raw lead PII stripping (`[PII_STRIPPED]`), delivery diagnostics, and direct reconciliation with Batch 07 Analytics (`conversion_verified`).
- Safe manual evidence uploads (`POST /api/v1/integrations/evidence/manual`, non-executable JSON/CSV/TXT/PNG/JPEG `<= 512 KB`, magic-byte verification, SHA-256 checksum), opt-in health alerts (`transfer_failure_spike`, `missing_utm_coverage`, disabled by default), Integrations dashboard UI (`src/components/IntegrationsView.tsx`), GA4/GTM verification guide (`docs/INTEGRATIONS_GA4_GTM.md`), and Batch 08 test suite (`tests/batch08-integrations-conversions.test.ts` — 35/35 total tests passing across Batches 01–08).

## [Unreleased] — Batch 07: Event Ingestion Pipeline & 10-View Analytics Dashboard

### Added
- Reversible migration `20261211_008` (`src/server/db/database.ts`) adding indexed `analytics_sessions`, `analytics_events` (with `UNIQUE(project_id, event_id)` idempotency), `analytics_rollups_hourly`, `analytics_rollups_daily`, and `analytics_retention_policies`.
- Origin-validated public telemetry collector (`src/server/analytics/ingestionService.ts`, `src/server/api/v1/eventsRouter.ts`) at `POST /api/v1/events/ingest` (with validated non-wildcard `OPTIONS` CORS preflight), treating `project_key`/`project_id` strictly as public identifiers, enforcing origin allowlists (`403`), payload/batch caps, schema & anti-spoofing rules, timestamp bounds (`[-7d, +10m]`), consent gating, idempotent deduplication, minimal pseudonymous session storage, per-project sliding-window backpressure (`429` + `Retry-After`), retention pruning, and server-side live/test traffic separation.
- Wired Batch 04 managed redirects (`GET /r/:slug`) and Batch 04 lightweight tracking SDK (`src/sdk/tps-utm-sdk.ts`, still `<= 15 KB` gzipped) directly to the Batch 07 collector.
- Workspace-isolated Analytics Query Engine & API (`src/server/analytics/analyticsService.ts`, `src/server/api/v1/analyticsRouter.ts`) and 10-view **Analytics** dashboard (`src/components/AnalyticsView.tsx`: Overview, Views, Clicks, Opens, Iframes, Conversions, Sources, Campaigns, Devices, Events) featuring distinct `(session_id, page_path)` unique views, separated Redirect Hits / CTA Clicks / Unavailable Ad Clicks, distinguished Landing Opens / Iframe Load Evidence / Verified Readiness, explicit funnel denominators, comparison period deltas, coverage/unknowns, project timezone display (`Asia/Kolkata`), Live/Test traffic toggle, retention controls, and honest `Unavailable` markers for unconnected external metrics.
- Batch 07 test suite & load benchmark (`tests/batch07-analytics-ingestion.test.ts` — 31/31 total tests passing across Batches 01–07; 500 batched events ingested in 103.3 ms / 4,839 events/sec; overview 3.8 ms, breakdowns 6.2 ms, event stream 3.2 ms).

## [Unreleased] — Batch 06: Optional Isolated Live Browser Testing Worker & Egress Hardening

### Added
- Reversible migration `20261211_007` (`src/server/db/database.ts`) adding `worker_job_details` (with schema-level `CHECK (is_live_analytics = 0)`), `worker_artifacts` (`<= 512 KB`, `redacted = 1`), and `worker_heartbeats`.
- Strict SSRF, DNS-rebinding, egress, framing-header (`CSP frame-ancestors`, `X-Frame-Options`), and secret/URL redaction guard (`src/server/worker/egressGuard.ts`), with production startup guard forbidding `WORKER_ALLOWED_TEST_ORIGINS` when `APP_ENV=production`.
- Live browser job evidence evaluator (`src/server/worker/jobRunner.ts`) and optional standalone isolated Node.js/Playwright worker (`worker/browser-worker.ts`) communicating via timing-safe `X-Worker-Token` endpoints (`heartbeat`, `claim`, `complete`).
- Full Batch 06 worker job lifecycle API (`src/server/api/v1/testsRouter.ts`): verified project target enforcement (`403 TARGET_NOT_AUTHORIZED`), forbidden automatic live form submissions (`403 LIVE_SUBMISSION_FORBIDDEN`), bounded concurrency (`429`), job inspection, cancellation, bounded retry (max 3), tenant isolation, and honest `503 WORKER_UNAVAILABLE` / `Blocked` fallback when Playwright/Chromium is absent.
- Live Browser Verification Worker panel in UTM Tester (`src/components/UtmTesterView.tsx`), standalone VPS deployment guide (`docs/WORKER_DEPLOYMENT.md`), and Batch 06 two-origin/SSRF/isolation test suite (`tests/batch06-live-worker.test.ts` — 27/27 total tests passing across Batches 01–06).

## [Unreleased] — Batch 05: UTM Tester, Offline Simulator, 5-Stage Evidence & Test History

### Added
- Reversible migration `20261211_005` (`src/server/db/database.ts`) adding workspace-scoped `test_runs` (with schema-level `CHECK (is_live_analytics = 0)` non-analytics guard), `test_observations`, and `worker_jobs` tables.
- Shared offline UTM simulation & 5-state evidence engine (`src/shared/utmTester.ts`) delivering zero-network expected iframe SRC simulation, detected-parameter classification table, original-vs-expected query comparison diff, simulated device profiles, step-by-step manual DevTools instructions, 5-stage evidence tracking (`expected_url`, `observed_iframe_src`, `iframe_network_request`, `iframe_readiness`, `final_lead_evidence`), strict sandboxed preview permission gating, and schema-versioned JSON evidence export.
- Workspace-isolated UTM Tester, Test History & Worker Job Interface API (`src/server/api/v1/testsRouter.ts`) supporting `POST /api/v1/tests/simulate`, `GET/POST/DELETE /api/v1/tests/runs`, `POST /api/v1/tests/runs/:runId/observations` (rejecting spoofed `automated_worker` sources with `422`), `GET /api/v1/tests/runs/:runId/export.json`, and honest Batch 06 worker readiness endpoints (`GET /api/v1/tests/worker/status`, `POST /api/v1/tests/worker/jobs` returning `503 WORKER_UNAVAILABLE`).
- UTM Tester and searchable Test History admin views (`src/components/UtmTesterView.tsx`, wired into `src/App.tsx`) with opt-in clearly labelled sandboxed preview and inline manual DevTools evidence recording.
- Automated Batch 05 test suite (`tests/batch05-utm-tester.test.ts` — 22/22 total tests passing across Batches 01–05).

## [Unreleased] — Batch 04: Campaign Manager, UTM Builder, Managed Redirects & Tracking SDK

### Added
- Reversible migration `20261211_004` (`src/server/db/database.ts`) adding workspace-scoped `campaign_templates`, `campaigns`, `managed_redirects`, and `redirect_hits` tables.
- Campaign builder utilities (`src/shared/campaigns.ts`) supporting Google, Meta, LinkedIn, Bing, Email, and Custom presets, naming validation/normalization, deterministic URL generation, and formula-safe bulk CSV import preview/commit.
- Zero-dependency ISO/IEC 18004 scannable QR code SVG generator (`src/shared/qrSvg.ts`).
- Open-redirect-safe managed redirects (`src/server/api/v1/campaignsRouter.ts`, public `GET /r/:slug`) enforcing project destination allowlists on creation and every hit, safely merging allowlisted query params, and counting hits separately in `redirect_hits`.
- Versioned lightweight website tracking SDK (`src/sdk/tps-utm-sdk.ts`, served at `/sdk/v1/tps-utm.min.js`) minified via `esbuild` at **4,222 bytes (4.12 KB) gzipped** (`<= 15 KB` target) with SRI hash, copyable HTML/PHP snippets, `data-src` pre-navigation, bounded `MutationObserver`, SPA `reinit()`, active form protection, consent-gated first/last/session touch persistence with expiry & revocation clearing, and batched telemetry contracts.
- Local two-origin demonstration landing page and sample form fixtures (`fixtures/demo-two-origin/*`, served at `/demo-fixtures/*`).
- Campaigns, UTM Builder, Managed Redirects & SDK admin UI (`src/components/CampaignsView.tsx`) and automated Batch 04 test suite (`tests/batch04-campaigns-sdk.test.ts` — 19/19 total tests passing across Batches 01–04).

## [Unreleased] — Batch 03: Projects, Verified Domains & UTM Transfer Engine

### Added
- Reversible migration `20261211_003` (`src/server/db/database.ts`) adding workspace-scoped `projects`, `verified_domains`, `iframe_configs`, and `utm_test_fixtures` tables.
- Deterministic UTM transfer engine in TypeScript (`src/shared/utmEngine.ts`) and semantic-parity PHP (`php/src/UtmTransferEngine.php` + `php/tests/run_utm_fixtures.php`) backed by 11 shared JSON test fixtures (`fixtures/utm-transfer-fixtures.json`).
- Evidence-based domain ownership verifier (`src/server/projects/domainVerifier.ts`) supporting DNS TXT (`_tps-utm-verify.<host>`) and HTTPS `.well-known/tps-utm-verify.txt` checks with strict SSRF/private-IP egress blocking and redirect prevention.
- Workspace-isolated Projects & UTM Engine APIs (`src/server/api/v1/projectsRouter.ts`) covering project CRUD, domain registration & live verification, iframe target configs, saved test fixtures, copyable integration settings, project audit history, and `POST /api/v1/utm/transform`.
- Projects & Project Detail admin UI (`src/components/ProjectsView.tsx`) wired into the dashboard navigation while keeping Batches 04–12 explicitly unavailable (`501`).
- Automated Batch 03 test suite (`tests/batch03-projects-utm.test.ts` — 15/15 total tests passing across Batches 01–03).

## [Unreleased] — Batch 02: Installer, Authentication, Roles & Admin UI

### Added
- Node.js 22 SQLite persistence layer (`src/server/db/database.ts`) with transactional, reversible migrations (`20261211_001`, `20261211_002`).
- First-run setup installer API (`src/server/api/v1/installerRouter.ts`), UI wizard (`src/components/AuthGateViews.tsx`), and CLI installer (`scripts/install.ts`) with permanent installation lock (`403 INSTALLER_LOCKED`).
- Authentication API (`src/server/api/v1/authRouter.ts`) with `scrypt` password hashing, AES-256-GCM secret encryption, RFC-6238 TOTP MFA, 8 single-use recovery codes, rate limiting, generic auth errors, `X-CSRF-Token` verification, session rotation/revocation, and CLI password-reset fallback (`scripts/reset-password.ts`).
- Workspace & RBAC API (`src/server/api/v1/workspacesRouter.ts`) enforcing `owner_admin`, `analyst`, `developer_tester`, and `read_only` roles, cross-workspace isolation, and redacted workspace audit logs.
- Dedicated non-production `Demo`/`Demo` sandbox fixture (off by default, case-sensitive, strictly rejected in production and isolated from real workspaces/settings).
- Responsive Batch 02 Admin Dashboard shell (`src/App.tsx`, `src/components/AdminSections.tsx`) with collapsible sidebar, global workspace/date filters, light/dark theme, UTC-to-timezone display (`Asia/Kolkata` default), Profile, Settings, About, Administration, preserved Spec Insights analyzer, and explicitly unavailable Batch 03–12 modules.
- Automated Batch 02 security, migration, RBAC, and demo-isolation test suite (`tests/batch02-auth.test.ts` — 11/11 total tests passing).

## [Unreleased] — Batch 01: Architecture, Repository & Development Environment

### Added
- Express + Vite TypeScript server foundation (`server.ts`) with minimal non-leaking `/health` and `/api/v1/health` routes.
- Modular `/api/v1` architecture registry (`src/server/modules/registry.ts`) defining all 13 module boundaries (`authentication`, `workspaces`, `projects`, `utm-engine`, `campaigns`, `sdk`, `test-runner`, `event-ingestion`, `analytics`, `integrations`, `reports`, `ai`, `operations`) with explicit `501 MODULE_UNAVAILABLE` responses for unimplemented Batch 02–12 routes.
- Standardized `/api/v1` response & error envelopes (`src/server/api/v1/errors.ts`) with `X-Request-Id` correlation and baseline security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `x-powered-by` disabled).
- Environment configuration & profile validation (`src/server/config/env.ts`) enforcing hard startup rejection when `APP_ENV=production` and `DEMO_PROFILE_ENABLED=true`.
- Sanitized `.env.example` template without secrets.
- Automated foundation test suite (`tests/foundation.test.ts`) executed via Node.js native test runner (`npm test`).
- CI workflow (`.github/workflows/ci.yml`) covering TypeScript static analysis, production demo-rejection check, foundation tests, and Vite build.
- Architecture documentation (`docs/ARCHITECTURE.md`), relational data model draft (`docs/DATA_MODEL.md`), threat model (`docs/THREAT_MODEL.md`), Apache/VPS deployment guide (`docs/DEPLOYMENT.md`), and handoff status (`docs/BUILD_STATUS.md`).
- Interactive **Batch 01 Foundation** inspector view inside the web dashboard for live `/health` verification, module boundary inspection, and blocker visibility.
