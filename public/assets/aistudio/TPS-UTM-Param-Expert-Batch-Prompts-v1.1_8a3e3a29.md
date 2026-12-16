# TPS-UTM-Param Expert — Batch-wise development prompts

**Author:** Tejinder Pal Singh  
**Author URL:** www.tezizone.in  
**Date created / updated:** 11 December 2026 (planning document)  
**Target app version:** 1.0.0  
**Specification revision:** 1.1 (Demo Lab and security)  
**Status:** Development instructions; application has not been built or tested.

## How to use

Attach `TPS-UTM-Param-Expert-Specification-v1.1.docx` to your coding agent or place it in the project documentation. Copy the master prompt first, then execute batches 01–08, 08A, then 09–12 sequentially in the same repository. Do not start a fresh project for each batch. If a new agent session is required, supply the master prompt, specification, current repository, and latest `docs/BUILD_STATUS.md`. Commit or snapshot each accepted batch before beginning the next. Do not paste real credentials into prompts; configure them through secure environment variables or protected settings.

## Master prompt — apply to every batch

Act as a senior full-stack software architect, PHP/MySQL developer, JavaScript engineer, analytics engineer, AI integration specialist, security engineer, UI/UX designer and QA lead. Build **TPS-UTM-Param Expert**, a standalone self-hosted application, not a WordPress plugin. Follow the attached product specification as the source of truth. Use PHP/Laravel, MySQL/InnoDB, Blade, modular JS/TypeScript and CSS with a lightweight asset build. Select supported, mutually compatible versions and verify them against official documentation before installing. Use an isolated Node/Playwright worker only for advanced automated browser testing, Redis only when necessary, and Rust only if profiling proves a need. Support Apache/PHP/MySQL and a separate advanced VPS deployment profile. Keep the project portable, secure and maintainable.

**Rules for every batch:**

- Keep demo and production environments isolated. Demo/Demo is an explicit non-production-only fixture, not a production credential or bypass. Use synthetic data and never send dummy ad clicks or conversions to live external integrations. Implement security from Batch 01 onward; Batch 11 is a hardening and verification gate, not the first security implementation.

- Inspect the existing repository, migrations, dependency locks, tests and `docs/BUILD_STATUS.md` before changing anything. Report conflicts or missing prerequisites; make the smallest compatible changes. Do not delete working features or replace the architecture without a documented reason.
- Implement actual working code, not a mock-up, pseudocode or unfinished buttons. Label fixtures and simulated data. If a feature cannot be verified, state its limitation and leave it explicitly unavailable rather than inventing a success.
- Keep the code modular; enforce validation, workspace/project authorization, tenant isolation, consent, secure defaults, accessibility, error handling and documented API contracts. Never leak API keys, private data or raw secrets in output or logs.
- Add reversible or safely recoverable migrations, automated tests, documentation, and realistic local fixtures. Keep credentials out of source control; preserve existing user data. Use transactions or idempotency where required.
- Use the author metadata and target version from the specification. Set real build/release dates only on actual releases. Do not invent current dependency versions.
- Run relevant tests, linters and build commands in the available environment. Report exact commands and real results, including skipped or blocked checks. Do not claim zero bugs, production readiness or benchmark success without evidence.
- At the end of each batch, update `docs/BUILD_STATUS.md` with completed scope, files changed, migrations, commands/results, screenshots if applicable, decisions, known issues, manual verification steps, rollback steps, and the next batch prerequisites. Update the changelog and provide a concise acceptance checklist. Stop at the batch boundary; do not implement later phases prematurely.

## Batch 01 — Architecture, repository and development environment

**Prompt:**

Create the foundation for TPS-UTM-Param Expert. Inspect existing files first; if this is a new repository, initialize a modular Laravel project with MySQL, Blade, Vite, TypeScript/JavaScript and CSS. Verify supported dependency versions and record the architecture decisions. Define the module boundaries: authentication, workspaces, projects, campaigns, UTM engine, SDK, test runner, event ingestion, analytics, integrations, AI, reports and operations. Define the `/api/v1` conventions, common error format, configuration strategy, environment profiles and migration policy. Provide `.env.example` without secrets, Composer/NPM locks, local development instructions, a minimal health route that does not leak configuration, tests, formatting, static analysis and CI. Include Apache document-root/rewrite instructions and an advanced worker deployment outline. Create `docs/BUILD_STATUS.md`, architecture diagrams (text/Mermaid), a data model draft and threat model covering tenant isolation, SSRF and privacy.

**Gate:** Fresh install against a disposable MySQL instance, migration and frontend build succeed; health endpoint and initial tests pass; setup is reproducible or exact environment blockers are documented. No real analytics or AI claims.

## Batch 02 — Installer, authentication, roles and admin UI

**Prompt:**

Extend the existing foundation with a secure first-run setup or CLI installer, database checks, initial owner creation, and installation lock. Build login/logout, password reset with a configured mail transport or documented CLI fallback, workspace memberships, owner/admin, analyst, developer/tester and read-only roles; enforce MFA for production owners/admins and offer optional MFA for other roles, with recovery procedures. Implement authorization policies for every project-scoped resource and audit security-relevant actions. Build a professional responsive dashboard shell, collapsible navigation, global project/date filters, light/dark theme, accessible components, empty/loading/error states, Profile, Settings and About. Include Dashboard, Projects, Campaigns & UTM Builder, UTM Tester, Test History, Analytics, AI Assistant, Reports & Exports, Integrations and Administration. Unimplemented sections must be labelled unavailable until their batch. Show version/author metadata; store UTC and display project timezone (default Asia/Kolkata). Build a branded `/admin/login` with username/email, password toggle, remember-me, reset, secure sessions, logout and MFA. Implement a dedicated, explicitly enabled non-production demo profile with username `Demo` and password `Demo` (case-sensitive, hashed); scope it to a disposable sandbox with administrator-style UI but no production access, real credentials, update installation or unrestricted external connections. Enforce production startup/CI rejection of demo configuration/accounts, and keep the fixture off by default. Require a unique production owner via installer/CLI; use rate limits, generic errors, session rotation, secure cookies, CSRF, expiry and revocation. Add login audit events and protect all admin routes/APIs/jobs with policies.

**Gate:** Installer cannot be rerun by unauthorized users; login, logout, role tests, CSRF, session handling and cross-workspace isolation pass. Responsive layout and keyboard navigation verified; Demo/Demo succeeds only in the isolated demo profile, fails in production, and cannot access real settings or other workspaces; no production default credentials or secret leakage.

## Batch 03 — Projects, verified domains and UTM transfer engine

**Prompt:**

Implement project CRUD, authorized domain management, DNS/file ownership verification workflow, iframe configuration (custom ID, original SRC, approved destination origins, enabled status), parameter rules and audit history. Create a deterministic URL transformation service in PHP and TypeScript with shared test fixtures. Support standard UTMs, optional approved click IDs and custom allowlisted keys from the specification. Preserve unrelated existing query parameters and fragments; incoming first nonempty approved value wins; remove conflicting duplicates; skip blank values; resolve relative URLs; validate HTTP(S) and allowed origins; leave URL unchanged if no approved keys exist. Detect signed URL configurations and avoid mutation unless explicitly supported. Store parameter rules, test fixtures and sanitized validation errors. Add API endpoints and a project detail screen with copyable example integration settings.

**Gate:** PHP and JS results agree semantically on fixture outputs; direct visit, encoding, duplicate/blank keys, existing query, fragments, unsafe schemes, signed URLs and cross-tenant tests pass. Verification status must reflect actual evidence, not a user-entered claim.

## Batch 04 — Campaign manager, UTM builder and tracking SDK

**Prompt:**

Build campaign CRUD, platform presets (Google, Meta, LinkedIn, Bing, email and custom), naming validation, reusable templates, bulk CSV import with preview, URL generation, copy and optional QR codes. Implement optional managed redirects with approved destinations, safe merging of query parameters and separately counted redirect hits. Never expose an open redirect. Build the versioned lightweight website SDK and generate copyable installation snippets for ordinary HTML/PHP pages. Target configured iframe IDs, validate destination origins, support data-src before initial navigation, lazy/dynamically inserted frames, multiple iframes, bounded MutationObserver and safe SPA reinitialization. Avoid redundant reloads and do not interrupt active forms. Implement configurable consent-aware first-touch, last-touch and session persistence with expiry and clearing on revocation. Define batched telemetry contracts and event hooks; wire production collection in Batch 07. Provide local two-origin demonstration pages and sample form fixtures. No external tracking without authorization and consent configuration.

**Gate:** Generated URLs, managed redirect safety, SDK fixture tests, dynamic/duplicate iframe handling, consent and persistence tests pass; measure gzip size, target ≤15 KB for core SDK. No network collection before required consent.

## Batch 05 — UTM tester, simulator and test history

**Prompt:**

Create a complete UTM testing workspace. Inputs: project, landing URL, iframe ID, original SRC, selected tracking keys, test notes, and optional simulated device settings. Provide URL generator, detected-parameter table, expected iframe SRC, comparison highlighting, copy, reset, saved test runs, searchable history and step-by-step manual DevTools instructions. Support safe optional iframe preview only when permitted and clearly mark it as preview. Create the evidence model with states Pass, Fail, Partial, Blocked, Not tested. Distinguish simulated expected URL from actual observed iframe URL, network request, readiness and final lead evidence. Store manual observations with their source; do not mark them as automated checks. Prepare the worker job API interface without pretending a worker exists. Allow JSON evidence download; full report exports follow Batch 09.

**Gate:** Simulation works without network access; no simulation is counted as live or production analytics. Saved results preserve inputs/expected output and are workspace-scoped. UI clearly communicates browser restrictions and unverified stages.

## Batch 06 — Advanced automated live browser testing

**Prompt:**

Implement an optional isolated Node.js/Playwright runner connected through an authenticated job interface. Require authorized, verified project targets and explicit approvals for test submissions. Validate URLs and each redirect; enforce network egress rules blocking loopback, private, link-local, metadata and unapproved destinations, including subresources and DNS rebinding. Use isolated browser contexts, timeouts, bounded concurrency, artifact limits and redacted logs/screenshots. Capture final parent URL, configured iframe DOM SRC, actual browser-observed frame navigation requests, response and redirect evidence, selected console errors and timing. Handle missing/dynamic frames, CSP/X-Frame-Options, timeouts and cross-domain boundaries. Accept authenticated cooperative readiness or CRM evidence where available; never equate HTTP 200 or iframe load with confirmed lead receipt. Add job status, cancellation, retry, worker health, manual fallback and deployment guide. Disable the live-run option with a clear explanation if the worker is absent. Use controlled fixtures for active testing, not unrelated public targets.

**Gate:** Two-origin fixtures prove expected versus observed transfer, redirect loss, blocked frames, timeout and denied unauthorized targets; SSRF tests and tenant-isolated job results pass. No automatic live form submissions. If environment lacks browser support, record blocked tests and do not mark them passed.

## Batch 07 — Event ingestion and Analytics (Views, Clicks, Opens)

**Prompt:**

Implement `/api/v1/events/ingest` for SDK telemetry, redirect events and authorized integration signals. Validate origin, event schema, timestamp windows, size, quota and project identifier; treat browser ingestion identifiers as public, not authentication secrets. Enforce idempotent event IDs, batching, consent policy, minimal data collection, test/live separation and pseudonymous sessions. Build indexed MySQL events, session records and daily/hourly rollups; implement pagination, retention and backpressure. Wire Batch 04 SDK events to the collector. Build Analytics navigation with Overview, Views, Clicks, Opens, Iframes, Conversions, Sources, Campaigns, Devices and Events. Separate redirect hits, tracked CTA clicks and imported ad clicks; distinguish landing page opens, iframe load evidence and verified readiness. Define unique views as distinct session/page within the selected range. Show source and campaign charts, filterable event stream, funnel, comparison periods, coverage/unknowns, timezones and denominators. Provide a dedicated test traffic toggle. Do not invent ad impressions, email opens, users or conversions; unconnected external metrics must show unavailable.

**Gate:** Known event fixtures reconcile with dashboard totals, filters, rollups and deduplication; consent denial and test traffic do not contaminate production metrics. Run and report initial ingestion/dashboard load benchmarks; test origin abuse and tenant authorization.

## Batch 08 — Form/CRM integrations and conversion verification

**Prompt:**

Build configurable destination-side tracking and form/CRM integration patterns. Support an origin-validated postMessage contract using a configured frame reference, event schema and correlation token; authenticated signed webhooks with timestamp/replay protection and idempotent IDs; and manual evidence uploads for providers without APIs. Implement test/live conversion labels, correlation IDs, mapping of approved UTMs and click identifiers, webhook retry/diagnostics, integration health and evidence drill-down. Store only necessary attribution metadata; avoid raw lead PII unless explicitly configured with controls. Distinguish client form-submit signals from confirmed destination/CRM records and show missing evidence rather than a false pass. Add opt-in alerts for transfer failure spikes and missing UTM coverage; document GA4/GTM verification and external destination requirements. Do not bypass cross-origin browser security or submit production leads without approval.

**Gate:** Controlled webhook and form fixtures establish full chain from parent URL through iframe request to matching confirmed test lead. Invalid signatures, replay, wrong origin, duplicate IDs and cross-project events are rejected. Analytics conversion totals reconcile with verified records.

## Batch 08A — Fully working Demo Lab and dummy advertising website

**Prompt:**

Build a real, responsive, standalone dummy advertising website integrated with the existing application, not a screenshot, placeholder or simulated-only URL tool. Add **Demo Lab** to the admin menu with Open Demo Website, configurable destination URL, iframe ID/SRC, platform preset, custom UTM values, URL preview, Copy, Open in new tab, test run history and reset controls. Ship a controlled default target so no external URL is needed initially. The user will later supply a custom base landing URL; do not hardcode or invent it. Preserve its unrelated query parameters and fragment, merge approved values using the shared UTM engine, validate HTTP(S), require authorized destination domains and prevent open redirects. Do not silently assume an external destination has the SDK or an iframe; surface missing prerequisites and distinguish link generation from observed arrival.

Create realistic clickable dummy ad cards for Google Search, Facebook, Instagram, LinkedIn, Bing, display and email. Use local artwork and sample copy; generate editable synthetic UTMs (`utm_campaign=demo_campaign`, platform-specific source/medium, content and term where relevant). Support optional explicitly synthetic click IDs; never send these to real advertising/CRM services. Every CTA performs an actual browser navigation. Provide direct visit, partial parameters, duplicate parameters, encoded characters and custom URL with existing query/fragment presets. Show all generated links before navigation.

Provide a controlled landing page and an actual embedded form on a second controlled origin (local or isolated staging). Use the production SDK with a configured iframe ID and SRC, and implement a test-only destination receipt, origin-checked readiness/submit messaging or signed webhook, thank-you page and mock CRM storage. Submit synthetic data only. Capture real parent URL, iframe DOM SRC, actual browser iframe request, destination receipt and correlated mock conversion as separate evidence; display expected versus observed values with test ID, timestamps and pass/fail/blocked status. If the optional browser worker is not installed, provide manual DevTools evidence steps and mark automated observations unavailable. Never claim a live success based solely on simulated URLs.

Use the same event ingestion and analytics logic as the real application, but enforce the demo/test designation server-side, separate test data from production, exclude demo data from live KPIs and disable external production notifications, webhooks and exports containing real records. Provide a sandbox-only reset, isolated per-session/workspace records, retention and seed/reset commands. Demo users may use the lab and reports only in their sandbox. AI may use a mock provider for demo; restrict real provider settings and secrets. Include clearly labelled pre-seeded sample metrics only if separate from browser-observed events. Add a run trace with links to Test History, Analytics Views/Clicks/Opens/Conversions and report filters for Batch 09.

**Gate:** Execute at least one actual click-to-landing-to-iframe-to-dummy-form-to-mock-CRM journey for each platform preset. Verify the custom URL merge, no-UTM direct visit, lazy/multiple iframes, blocked/timeout frames, consent denial, duplicate events and test reset. Confirm actual event counts match analytics and that test traffic never alters production metrics. Test invalid targets, unauthorized domains, arbitrary redirects, demo account isolation, and production refusal of Demo/Demo. Export reconciliation is completed in Batch 09. Deliver the website source/assets, fixtures, setup instructions, real test output and unresolved limitations.

## Batch 09 — Reports and exports

**Prompt:**

Build Reports & Exports with saved report filters, current-view/selected-row exports, summary reports and detailed evidence reports. Support CSV, XLSX, PDF and JSON. Use streaming CSV, safe spreadsheet text handling to prevent formula injection, typed dates/numbers in XLSX, print-ready PDF with brand/title, timezone, filters, chart summaries, metrics, evidence status and page numbers, and schema-versioned JSON. Queue large exports with status, retry and authorized expiring downloads; recheck permissions on download and apply redaction. Add report history, audit records and retention; optional scheduled reports must be disabled until configured. Do not export provider secrets or unauthorized PII. Document format-specific limits and ensure reports reflect exactly the selected filters and test/live scope.

**Gate:** Export counts and metrics match UI fixtures; CSV/XLSX formula safety, PDF pagination, JSON schema, large dataset memory use, tenant permissions and expired/revoked download tests pass. Verify files can be opened in standard readers. Reconcile each Demo Lab run across Views, Clicks, Opens and Conversions and all four export formats; exclude demo by default from live reports.

## Batch 10 — AI provider gateway and conversational assistant

**Prompt:**

Implement the AI Assistant menu with a server-side provider adapter supporting administrator-supplied Base URL, API key, model ID, protocol, timeout and budget/token limits. Start with a tested OpenAI-compatible chat adapter; allow native-provider extensions only via explicit tested contracts. Encrypt credentials, mask keys, support rotation and connection checks, validate custom URLs against SSRF/redirect/DNS rebinding risks; support local private providers only via explicit isolated admin configuration. Do not expose keys to browser, logs, exports or chat context. Build a ChatGPT/Claude-inspired conversational UI: sidebar, new chat, history, rename, search/archive/delete, markdown/code copy, streaming, stop, retry/regenerate, model selection and usage/error states. Store scoped conversations; optional attachments must be bounded and safe. Provide read-only AI tools for sanitized test evidence, UTM diagnosis, suggested fixes/snippets, campaign analysis and report drafts. Cite internal evidence IDs and date ranges. Guard against prompt injection and unauthorized tool access; require user review for mutations or sensitive external transfers. Show exactly which project context is shared with the provider, support retention and opt-out. Core app remains functional without an AI key or during outages. Use a mock provider for automated tests and optional real provider test only with administrator credentials.

**Gate:** Provider config, masked/encrypted credentials, streaming/cancellation, errors/rate limits, context authorization, prompt-injection boundaries, usage limits and deletion tests pass. No fabricated test or analytics claims; real API test status explicitly reported.

## Batch 11 — Security hardening, performance and future updates

**Prompt:**

Perform a full architecture, dependency and security review; check production demo-account rejection, MFA, login rate limiting, session fixation/rotation/revocation, generic authentication errors, installer lock, role/tenant isolation, secure cookies, reset token expiry, restricted CORS, CSP frame-src/frame-ancestors, HTTPS/HSTS, nosniff, least-privilege DB credentials, .env/log/backup access denial, debug disabled, secret encryption/rotation and safe error handling. Verify browser runner egress and isolated test-origin exceptions, including DNS rebinding and redirects. Run authorized automated security regression tests against disposable fixtures; remediate authorization gaps, XSS/CSRF, SQL injection, SSRF, open redirects, unsafe files, webhook replay, secret exposure, excessive logging, queue and resource abuse. Add privacy retention/deletion, consent audit controls, secure headers, backup/restore scripts, queue/cron monitoring, health and structured redacted logs. Benchmark documented baseline (20 concurrent dashboard users, 50 events/sec sustained; representative fixture size and hardware); target dashboard p95 ≤2 s and ingestion p95 ≤300 ms, and optimize based on measurements. Maintain lightweight SDK and use rollups/caching/indices. Add versioned SDK/API contracts, feature flags, extension interfaces, semver and compatibility policy. Implement admin Update Center with installed version, signed release manifest checks, trusted source, release notes, preflight, backup, explicit approval, migration outcome and rollback/restore. Never execute unverified remote packages; if no release-signing infrastructure exists, keep installation of updates disabled and document manual signed release procedure. Do not introduce Rust or Redis without a measured benefit and deployment plan.

**Gate:** Security regression tests and dependency audit results documented; benchmark actuals and remaining bottlenecks disclosed; restore and update/rollback rehearsal succeeds on staging; no silent or unsigned update execution.

## Batch 12 — End-to-end QA, release and packaging

**Prompt:**

Complete final integration testing and release preparation for TPS-UTM-Param Expert. Audit all modules against the specification. Run PHP/JS unit, integration and browser tests using two-origin controlled fixtures; test fresh install, upgrade, production owner MFA, demo-only login, disabled production demo access, dummy ad click and custom URL, end-to-end Demo Lab trace, roles, consent, SDK, UTM transfer, blocked frames, analytics, CRM confirmation, export and AI error/cancellation paths. Verify responsive UI, accessibility, keyboard use, errors/empty states and no dead controls. Reconcile data across test history, analytics, exports and CRM evidence. Verify security settings and deployment profiles; rerun performance benchmarks and list unresolved issues. Package the standalone source and deployable build artifacts, migrations, .env.example, asset bundles, demo fixtures, optional worker instructions, Composer/NPM locks, dependency/license inventory, API/OpenAPI docs, user/admin guides, SDK examples, troubleshooting, backup/restore and changelog. Record real build date, updated date and semantic version; do not ship actual API keys, production user data or secrets. Provide checksums and signed release metadata if release signing is configured. Create final test report and release checklist; classify release as ready only for the tested environment and only if release-critical gates pass.

**Gate:** All release-critical tests are executed and passed, or release is explicitly blocked with defects and reproduction steps. Fresh staging install and rollback/restore confirmed. Deliver a working package only if actually built; otherwise report precisely what remains incomplete.

## Release checklist (use after Batch 12)

- [ ] Demo Lab website works with actual clickable dummy ads, configurable base URL, controlled two-origin iframe, synthetic form and mock CRM; test traffic is isolated.
- [ ] Demo/Demo works only in the sandbox; production refuses the fixture and requires a unique owner with MFA.
- [ ] Dummy journey events reconcile with Analytics and all export formats; blocked tests are reported accurately.

- [ ] Standalone PHP/MySQL application installation tested; optional browser worker independently deployable.
- [ ] Parent parameters, iframe SRC, real iframe request and CRM lead evidence independently verified.
- [ ] Analytics Views, Clicks, Opens, Iframes and Conversions show accurate measured definitions and filters.
- [ ] CSV, XLSX, PDF and JSON exports reconcile with selected data and enforce permissions.
- [ ] Configurable AI provider and chat work without exposing credentials; offline/failure fallback tested.
- [ ] Consent, cross-tenant security, SSRF, update safety and backup/restore verified.
- [ ] Actual performance measurements, known limitations, documentation, package and release metadata delivered.
