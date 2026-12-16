# Architecture — TPS-UTM-Param Expert

**Author:** Tejinder Pal Singh (`www.tezizone.in`)  
**Target App Version:** `1.0.0` (unreleased — Batch 01 Foundation)  
**Specification Revision:** `1.1` (Demo Lab and Security)

---

## 1. Architecture Decision Records (ADRs)

### ADR-01: Standalone Self-Hosted Application (Not a WordPress Plugin)
TPS-UTM-Param Expert is designed as a standalone, portable, self-hosted web application supporting two deployment profiles:
1. **Standard LAMP Profile**: Apache + PHP/Laravel + MySQL/InnoDB + Vite-bundled TypeScript/CSS.
2. **Advanced VPS Profile**: Application host + isolated Node.js/Playwright browser runner worker (Batch 06), adding Redis or Rust only if documented load benchmarks prove a measurable bottleneck.

### ADR-02: Container Runtime Reality in This Preview Workspace
Inspection of this workspace environment confirmed:
- **Available**: Node.js `v22.23.5`, npm `10.9.9`, Express `4.21.2`, Vite `8.3.0`, React `19.0.1`, TypeScript `7.0.2`, Tailwind CSS `4.3.3`.
- **Unavailable in container**: `php`, `composer`, `mysql`, `mysqld`.

To preserve the existing working frontend while honoring Master Prompt rules (never fabricate PHP/MySQL test results or claim verified LAMP execution where PHP/MySQL are absent), Batch 01 implements the runnable `/health` and `/api/v1` contract layer in modular TypeScript/Express (`server.ts` + `src/server/*`) and documents the exact PHP/Laravel + MySQL/InnoDB installation, schema, Apache rewrite rules, and CI template for target LAMP hosts.

### ADR-03: Strict Batch Boundary Isolation
No analytics metrics, CRM webhooks, live browser runner jobs, or AI provider responses are simulated or stubbed as successful in Batch 01. All Batch 02–12 `/api/v1/*` module prefixes explicitly return HTTP `501 MODULE_UNAVAILABLE` with their scheduled batch number.

---

## 2. System Context & Module Boundaries (Mermaid)

```mermaid
flowchart TB
  subgraph Client["Browser / Website Surfaces"]
    AdminUI["Admin Dashboard & Spec Workbench\n(Vite + TypeScript + CSS)"]
    SDK["Website Tracking SDK\n(Batch 04, <= 15 KB gzip)"]
    DemoAds["Demo Lab Advertising Site\n(Batch 08A, Isolated Sandbox)"]
  end

  subgraph CoreApp["TPS-UTM-Param Expert Core Application"]
    Health["Operations & /health\n(Batch 01)"]
    Auth["Authentication & Workspaces RBAC\n(Batch 02)"]
    Projects["Projects, Verified Domains & UTM Engine\n(Batch 03)"]
    Campaigns["Campaigns & Managed Redirects\n(Batch 04)"]
    Tester["UTM Simulator & Test History\n(Batch 05)"]
    Ingest["/api/v1/events/ingest Collector\n(Batch 07)"]
    Analytics["Analytics & Rollups\n(Batch 07)"]
    Integrations["Form/CRM Webhooks & postMessage\n(Batch 08)"]
    Reports["Reports & Exports (CSV/XLSX/PDF/JSON)\n(Batch 09)"]
    AIGateway["AI Provider Gateway\n(Batch 10)"]
  end

  subgraph DataAndWorkers["Storage & Optional Workers"]
    MySQL[("MySQL / InnoDB\nTransactional + Rollup Tables")]
    Worker["Optional Isolated Node/Playwright Worker\n(Batch 06, Egress-Restricted)"]
    AIProvider["Admin-Configured OpenAI-Compatible API\n(Batch 10, Server-Side Only)"]
  end

  AdminUI --> Health
  AdminUI --> Auth
  AdminUI --> Projects
  AdminUI --> Campaigns
  AdminUI --> Tester
  AdminUI --> Analytics
  AdminUI --> Reports
  AdminUI --> AIGateway
  SDK --> Ingest
  DemoAds --> Ingest
  Tester -. Authenticated Job API .-> Worker
  AIGateway -. Encrypted Key, SSRF-Checked .-> AIProvider
  CoreApp --> MySQL
```

---

## 3. All 13 Defined Module Boundaries

| # | Module ID | Target Batch | API Prefix | Tenant Scoped | Batch 01 Status |
|---|---|---|---|---|---|
| 01 | `authentication` | Batch 02 | `/api/v1/auth` | No (global identity) | Unavailable (`501`) |
| 02 | `workspaces` | Batch 02 | `/api/v1/workspaces` | Yes | Unavailable (`501`) |
| 03 | `projects` | Batch 03 | `/api/v1/projects` | Yes | Unavailable (`501`) |
| 04 | `utm-engine` | Batch 03 | `/api/v1/utm` | Yes | Unavailable (`501`) |
| 05 | `campaigns` | Batch 04 | `/api/v1/campaigns` | Yes | Unavailable (`501`) |
| 06 | `sdk` | Batch 04 | `/api/v1/sdk` | Yes | Unavailable (`501`) |
| 07 | `test-runner` | Batch 05 / 06 | `/api/v1/tests` | Yes | Unavailable (`501`) |
| 08 | `event-ingestion` | Batch 07 | `/api/v1/events/ingest` | Yes | Unavailable (`501`) |
| 09 | `analytics` | Batch 07 | `/api/v1/analytics` | Yes | Unavailable (`501`) |
| 10 | `integrations` | Batch 08 / 08A | `/api/v1/integrations` | Yes | Unavailable (`501`) |
| 11 | `reports` | Batch 09 | `/api/v1/reports` | Yes | Unavailable (`501`) |
| 12 | `ai` | Batch 10 | `/api/v1/ai` | Yes | Unavailable (`501`) |
| 13 | `operations` | Batch 01 / 11 / 12 | `/health`, `/api/v1/foundation` | No | **Foundation Ready** |

---

## 4. `/api/v1` Conventions & Common Error Format

- **Versioning**: All API routes live under `/api/v1`. Breaking changes require `/api/v2`.
- **Correlation Header**: Every response includes `X-Request-Id` (preserving valid incoming alphanumeric IDs or generating a UUID v4).
- **Timestamps**: Stored in UTC (`ISO-8601` with `Z` suffix). Display timezone defaults to `Asia/Kolkata` and is configurable per project.
- **Health Route (`/health` and `/api/v1/health`)**: Returns HTTP `200` with `{ "status": "ok", "timestamp": "<ISO-8601 UTC>" }` and `Cache-Control: no-store`. Intentionally omits DB credentials, software versions, stack traces, and environment names.
- **Success Envelope**:
  ```json
  {
    "data": {},
    "meta": {
      "api_version": "v1",
      "request_id": "uuid-v4",
      "timestamp": "2026-12-11T00:00:00.000Z"
    }
  }
  ```
- **Common Error Envelope**:
  ```json
  {
    "error": {
      "code": "MODULE_UNAVAILABLE",
      "message": "Human-readable safe error message.",
      "request_id": "uuid-v4",
      "details": {}
    }
  }
  ```
- **Standard Error Codes**: `VALIDATION_ERROR` (`422`), `UNAUTHENTICATED` (`401`), `FORBIDDEN` (`403`), `ENDPOINT_NOT_FOUND` (`404`), `RATE_LIMITED` (`429`), `MODULE_UNAVAILABLE` (`501`), `INTERNAL_ERROR` (`500`).

---

## 5. Configuration Strategy & Environment Profiles

Four environment profiles are defined via `APP_ENV`:
1. `local` — Local development; `DEMO_PROFILE_ENABLED` defaults to `false`.
2. `demo` — Dedicated disposable non-production sandbox where `Demo/Demo` may be explicitly enabled (`DEMO_PROFILE_ENABLED=true`). External production webhooks/exports remain disabled.
3. `staging` — Pre-release verification against disposable MySQL fixtures and controlled two-origin test domains.
4. `production` — Hardened runtime; startup and CI **hard-fail** if `DEMO_PROFILE_ENABLED=true`.

---

## 6. Migration Policy

- All database schema changes must be delivered as timestamped, versioned, **reversible** migrations (`up` and `down`) or explicitly documented safe-recovery migrations.
- Existing user data must never be destructively dropped in upgrade migrations.
- Schema changes affecting multi-tenant tables must include `workspace_id` and composite indexes starting with `(workspace_id, ...)` to support tenant-scoped queries without full table scans.
