# Threat Model — TPS-UTM-Param Expert

**Scope:** Batch 01 Foundation through Batch 12 Release  
**Security Posture:** Security controls are designed and enforced from Batch 01 onward; Batch 11 serves as a full verification and hardening gate, not the initial security implementation.

---

## 1. Trust Boundaries

1. **Browser Client <-> Application Server**: Untrusted client input including URL query parameters, form submissions, `postMessage` frames, and public browser ingestion requests (`/api/v1/events/ingest`).
2. **Workspace A <-> Workspace B (Multi-Tenant Boundary)**: All project, campaign, test history, analytics, export, and AI conversation resources must enforce server-side workspace ownership and RBAC policies.
3. **Application Server <-> Optional Playwright Worker (Batch 06)**: Isolated outbound browser execution operating on verified target URLs only.
4. **Application Server <-> External AI Provider (Batch 10)**: Outbound HTTP calls carrying encrypted administrator-supplied API keys.
5. **Demo Sandbox <-> Production Environment**: Strict separation preventing non-production `Demo/Demo` credentials or synthetic Demo Lab traffic from accessing production tenants or external ad/CRM webhooks.

---

## 2. Primary Threat Scenarios & Mitigations

### T1 — Cross-Tenant Data Access & Privilege Escalation
- **Threat**: A user in Workspace A guesses numeric IDs or replays download URLs to read Workspace B's projects, test evidence, analytics, or exports.
- **Mitigations**:
  - Every project-scoped table includes `workspace_id` and authorization policies verify workspace membership and role (`owner_admin`, `analyst`, `developer_tester`, `read_only`) on every route, API endpoint, job, and file download.
  - Expiring export downloads re-verify user permissions at download time (Batch 09).
  - Public browser ingestion keys are treated strictly as public project identifiers, never as authentication secrets (Batch 07).

### T2 — Server-Side Request Forgery (SSRF) & DNS Rebinding
- **Threat**: An attacker submits an internal IP (`127.0.0.1`, `10.0.0.0/8`, `169.254.169.254`, IPv6 loopback/link-local) or a DNS-rebinding domain into the Batch 06 Playwright runner or Batch 10 custom AI provider Base URL.
- **Mitigations**:
  - Strict `http:`/`https:` scheme validation and DNS resolution check before connection and on every HTTP redirect hop.
  - Hard egress deny list blocking loopback, RFC1918 private ranges, link-local metadata endpoints, and unapproved subresource origins.
  - Isolated Playwright browser contexts with bounded timeouts, concurrency caps, and artifact size limits.
  - Private local AI endpoints permitted only via explicit isolated administrator configuration.

### T3 — Privacy Leakage, Consent Bypass & PII Exposure
- **Threat**: SDK fires tracking beacons before user consent is granted, retains tracking cookies after consent revocation, or stores raw lead PII from third-party CRMs.
- **Mitigations**:
  - SDK telemetry is gated on configured consent state; consent revocation clears persisted first-touch/last-touch/session state (Batch 04).
  - Pseudonymous session hashes and minimal attribution metadata only; raw lead PII excluded unless explicitly configured with retention/redaction controls (Batch 07/08).
  - Structured application logs and `/health` responses redact credentials, tokens, and internal configuration.

### T4 — Demo Account Leakage into Production
- **Threat**: Non-production `Demo/Demo` credentials remain active in a production deployment or Demo Lab synthetic clicks pollute live analytics/webhooks.
- **Mitigations**:
  - **Enforced in Batch 01**: `validateEnvironmentConfig` throws `SECURITY_CONFIG_ERROR` and refuses startup if `APP_ENV=production` and `DEMO_PROFILE_ENABLED=true`.
  - CI pipeline explicitly verifies production demo rejection.
  - Production requires a unique owner created via locked first-run installer/CLI with mandatory MFA (Batch 02).

### T5 — Open Redirects, Injection & Signed URL Tampering
- **Threat**: Managed redirects bounce users to phishing domains; malicious CSV/XLSX cells trigger spreadsheet formula execution; hostile page content injects prompts into the AI assistant.
- **Mitigations**:
  - Managed redirects only allow verified/approved project destination origins and HTTP(S) schemes (Batch 03/04).
  - UTM transfer engine detects signed URL signatures and avoids mutating them unless explicitly permitted (Batch 03).
  - CSV/XLSX exports sanitize formula prefixes (`=`, `+`, `-`, `@`) (Batch 09).
  - AI tools are strictly read-only with explicit prompt-injection boundaries and visible shared-context disclosure (Batch 10).

### T6 — Supply Chain & Unsigned Update Execution
- **Threat**: Compromised update endpoint pushes unverified remote code into self-hosted installations.
- **Mitigations**:
  - Update Center verifies signed release manifests and trusted sources with preflight backups and rollback rehearsals; unsigned remote update installation remains disabled by default (Batch 11).
