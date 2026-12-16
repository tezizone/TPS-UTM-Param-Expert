# Data Model Draft — TPS-UTM-Param Expert

**Target Engine:** MySQL 8.0+ / InnoDB (`utf8mb4_unicode_ci`)  
**Timestamp Standard:** All timestamps stored in UTC (`TIMESTAMP` / `DATETIME(3)`). Project display timezone defaults to `Asia/Kolkata`.  
**Status:** Batch 01 architectural draft (no migrations executed in Batch 01; physical migrations begin in Batch 02).

---

## 1. Core Entity Relationship Diagram (Mermaid)

```mermaid
erDiagram
  WORKSPACES ||--o{ WORKSPACE_MEMBERSHIPS : contains
  USERS ||--o{ WORKSPACE_MEMBERSHIPS : holds
  WORKSPACES ||--o{ PROJECTS : owns
  PROJECTS ||--o{ VERIFIED_DOMAINS : authorizes
  PROJECTS ||--o{ IFRAME_CONFIGS : targets
  PROJECTS ||--o{ CAMPAIGNS : manages
  PROJECTS ||--o{ TEST_RUNS : records
  PROJECTS ||--o{ TRACKING_EVENTS : ingests
  PROJECTS ||--o{ DAILY_ROLLUPS : aggregates
  PROJECTS ||--o{ CONVERSIONS : verifies
  WORKSPACES ||--o{ AUDIT_LOGS : tracks
  WORKSPACES ||--o{ EXPORT_JOBS : generates

  WORKSPACES {
    bigint id PK
    string slug UK
    string name
    boolean is_demo_sandbox
    datetime created_at
  }

  USERS {
    bigint id PK
    string email UK
    string username UK
    string password_hash
    boolean mfa_enabled
    datetime created_at
  }

  WORKSPACE_MEMBERSHIPS {
    bigint id PK
    bigint workspace_id FK
    bigint user_id FK
    enum role "owner_admin|analyst|developer_tester|read_only"
  }

  PROJECTS {
    bigint id PK
    bigint workspace_id FK
    string public_ingest_key UK
    string name
    string timezone "default Asia/Kolkata"
    boolean consent_required
  }

  VERIFIED_DOMAINS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    string hostname
    enum method "dns_txt|well_known_file"
    enum status "pending|verified|failed"
    datetime verified_at
  }

  IFRAME_CONFIGS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    string dom_element_id
    text original_src
    json approved_origins
    boolean enabled
  }

  CAMPAIGNS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    string platform_preset
    string utm_source
    string utm_medium
    string utm_campaign
    text destination_url
  }

  TEST_RUNS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    enum mode "simulated|manual|playwright_live|demo_lab"
    enum status "pass|fail|partial|blocked|not_tested"
    json expected_payload
    json observed_payload
  }

  TRACKING_EVENTS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    string event_id UK
    string session_hash
    enum traffic_scope "live|test|demo"
    string event_type
    datetime occurred_at
  }

  DAILY_ROLLUPS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    date bucket_date
    enum traffic_scope "live|test|demo"
    int unique_views
    int tracked_clicks
    int iframe_opens
    int verified_conversions
  }

  CONVERSIONS {
    bigint id PK
    bigint workspace_id FK
    bigint project_id FK
    string correlation_id UK
    enum verification_source "client_submit|postmessage|signed_webhook|manual_evidence|mock_crm"
    enum traffic_scope "live|test|demo"
    json attribution_meta
  }

  AUDIT_LOGS {
    bigint id PK
    bigint workspace_id FK
    bigint actor_user_id FK
    string action
    string target_type
    json sanitized_meta
    datetime created_at
  }

  EXPORT_JOBS {
    bigint id PK
    bigint workspace_id FK
    bigint requested_by FK
    enum format "csv|xlsx|pdf|json"
    enum status "queued|running|ready|failed|expired"
    datetime expires_at
  }
```

---

## 2. Multi-Tenant & Indexing Design Rules

1. **Mandatory `workspace_id` Scoping**: Every project-level table carries `workspace_id` with foreign-key enforcement (`ON DELETE RESTRICT` for audit integrity, controlled deletion via retention jobs).
2. **Idempotent Event Ingestion**: `tracking_events` enforces a unique constraint on `(project_id, event_id)` to guarantee safe SDK retries without double-counting Views, Clicks, or Opens.
3. **Server-Side Traffic Isolation**: `traffic_scope` (`live | test | demo`) is indexed on `tracking_events`, `daily_rollups`, and `conversions` so Demo Lab and UTM Tester traffic never contaminates live KPIs.
4. **PII Minimization**: `conversions.attribution_meta` stores only approved UTMs, click IDs, correlation IDs, and verification status — raw lead PII (name, email, phone) is excluded by default.
5. **Rollup Performance**: To meet the Batch 11 baseline (`20 concurrent users`, `50 events/sec`, dashboard `p95 <= 2 s`), dashboard queries read from indexed hourly/daily rollup tables rather than scanning raw event streams.
