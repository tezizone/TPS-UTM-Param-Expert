# OpenAPI & REST Endpoint Reference — `/api/v1`

**Application:** TPS-UTM-Param Expert (`v1.0.0`, Spec Revision `1.1`)  
**Response Envelope:** `{ "data": <payload>, "meta": { "api_version": "v1", "request_id": "<uuid>", "timestamp": "<utc>" } }`  
**Error Envelope:** `{ "error": { "code": "<CODE>", "message": "<safe-message>", "request_id": "<uuid>", "details": {} } }`  
**Authentication:** `Authorization: Bearer <session_token>` + `X-CSRF-Token: <csrf_token>` on state-changing requests.

---

## 1. System & Foundation
- `GET /health` — Minimal non-leaking health check (`200 { status, timestamp }`)
- `GET /api/v1/health` — Versioned minimal health check
- `GET /api/v1/foundation/status` — Module boundaries, runtime profile, API conventions

## 2. Installer, Authentication & Workspaces
- `GET /api/v1/installer/status` — Returns `{ installed, demo_profile_enabled, mfa_verification_enabled }`
- `POST /api/v1/installer/setup` — One-time initial owner + workspace bootstrap (locks permanently once installed)
- `POST /api/v1/auth/login` — Authenticates username/email + password (supports TOTP/email/phone MFA challenge when enabled)
- `POST /api/v1/auth/login/mfa-send` — Sends email/phone verification OTP for active MFA challenge
- `POST /api/v1/auth/mfa/verify-login` — Completes MFA login using TOTP, OTP channel code, or recovery code
- `GET /api/v1/auth/me` — Active user, workspace memberships, sessions, and security policy
- `POST /api/v1/auth/logout` — Revokes current session
- `POST /api/v1/auth/mfa/enroll` / `confirm` / `disable` — RFC-6238 TOTP MFA enrollment
- `POST /api/v1/auth/password/change` — Rotates session and revokes all other sessions
- `POST /api/v1/auth/password/reset-request` / `reset-confirm` — Expiring password reset flow
- `GET /api/v1/workspaces` / `POST /api/v1/workspaces` / `POST /api/v1/workspaces/:id/switch`
- `GET/POST/PATCH /api/v1/workspaces/:id/members` — Workspace RBAC (`owner_admin`, `analyst`, `developer_tester`, `read_only`)
- `GET /api/v1/workspaces/:id/audit-logs` — Redacted security audit log

## 3. Projects, Domains, Iframes & UTM Transfer Engine
- `GET/POST/PATCH/DELETE /api/v1/projects`
- `GET/POST/DELETE /api/v1/projects/:id/domains` & `POST /api/v1/projects/:id/domains/:domainId/verify`
- `GET/POST/PATCH/DELETE /api/v1/projects/:id/iframes`
- `GET/POST /api/v1/projects/:id/fixtures`
- `POST /api/v1/utm/transform` — Deterministic URL transformation (preserving unrelated params & fragments; skipping signed URLs unless permitted)

## 4. Campaigns, Managed Redirects & Website SDK
- `GET/POST/PATCH/DELETE /api/v1/campaigns` & `/templates`
- `POST /api/v1/campaigns/import/preview` & `/import/commit`
- `GET/POST/PATCH/DELETE /api/v1/campaigns/redirects`
- `GET /r/:slug` — Public allowlisted redirect (never an open redirect; emits `redirect_hit`)
- `GET /sdk/v1/tps-utm.min.js` — Minified SDK artifact (`<= 15 KB` gzipped)
- `GET /api/v1/sdk/snippets` — Copyable HTML/PHP installation snippets & SRI SHA-384/SHA-256 hash

## 5. UTM Tester & Optional Browser Runner
- `POST /api/v1/tests/simulate` — Offline zero-network expected SRC simulation & DevTools checklist
- `GET/POST/DELETE /api/v1/tests/runs` & `POST /api/v1/tests/runs/:runId/observations`
- `GET /api/v1/tests/runs/:runId/export.json` — Evidence JSON export
- `GET /api/v1/tests/worker/status` & `POST /api/v1/tests/worker/jobs` / `cancel` / `retry`
- `POST /api/v1/tests/worker/internal/heartbeat` / `claim` / `jobs/:jobId/complete` (`X-Worker-Token`)

## 6. Event Ingestion & Analytics
- `POST /api/v1/events/ingest` — Origin-checked public collector (idempotent `event_id`, consent gate, Live/Test isolation)
- `GET /api/v1/analytics/overview` / `breakdowns` / `events` / `retention` / `PUT /retention`

## 7. Integrations, Webhooks & Conversion Verification
- `POST /api/v1/integrations/postmessage/correlation` & `/events` (`tps.iframe.v1`)
- `GET/POST/PATCH/DELETE /api/v1/integrations/webhooks` & `/rotate-secret`
- `POST /api/v1/integrations/webhooks/ingest/:endpointKey` — HMAC-SHA256 raw-body signed CRM webhook (`±300s` replay guard)
- `GET /api/v1/integrations/deliveries`, `/correlations`, `/health`
- `POST /api/v1/integrations/evidence/manual` — Safe PNG/JPEG/CSV/TXT/JSON evidence attachment (`<= 512 KB`)
- `GET/PUT /api/v1/integrations/alerts/rules` & `POST /alerts/evaluate` & `POST /alerts/:id/acknowledge`

## 8. Reports & Exports
- `GET/POST/DELETE /api/v1/reports/definitions`
- `GET/POST /api/v1/reports/exports` (`csv`, `xlsx`, `pdf`, `json`), `/retry`, `/download` (expiring permission-checked links)

## 9. AI Gateway & Diagnostic Assistant
- `GET/POST/PATCH/DELETE /api/v1/ai/providers` & `POST /test` (encrypted keys, SSRF guard)
- `GET/POST/PATCH/DELETE /api/v1/ai/conversations` & `POST /chat` (SSE streaming, read-only tool diagnosis, prompt-injection boundaries)

## 10. Settings (SMTP & Multi-Factor Channels)
- `GET/POST/PATCH/DELETE /api/v1/settings/smtp` & `POST /test`
- `GET/PUT /api/v1/settings/security` — Timezone catalog, backend MFA enforcement toggle, verification channels
- `POST /api/v1/settings/verification-channels` / `send-code` / `verify` / `DELETE`

## 11. Operations, Hardening, Backups, Update Center & Release Packaging
- `GET /api/v1/operations/audit` — Live runtime/storage/tenant security checks
- `GET/POST/DELETE /api/v1/operations/backups`, `POST /rehearse`, `GET /download`
- `GET /api/v1/operations/updates`, `POST /verify`, `POST /:id/apply`, `POST /:id/rollback-rehearsal`
- `GET /api/v1/operations/release-readiness` — Module, migration, SDK budget, dependency inventory, and blocker status
- `POST /api/v1/operations/release-package` — Secret-free release manifest & checksum verification
