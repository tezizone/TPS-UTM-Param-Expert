import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export interface MigrationDef {
  version: string;
  name: string;
  upSql: string;
  downSql: string;
}

export const MIGRATIONS: readonly MigrationDef[] = [
  {
    version: '20261211_001',
    name: 'create_installation_workspaces_users',
    upSql: `
      CREATE TABLE IF NOT EXISTS workspaces (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        slug TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        is_demo_sandbox INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL UNIQUE,
        full_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        mfa_enabled INTEGER NOT NULL DEFAULT 0,
        mfa_secret_enc TEXT,
        mfa_recovery_hashes TEXT NOT NULL DEFAULT '[]',
        is_demo_account INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_memberships (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('owner_admin', 'analyst', 'developer_tester', 'read_only')),
        created_at TEXT NOT NULL,
        UNIQUE(workspace_id, user_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_memberships_user ON workspace_memberships(user_id);
      CREATE INDEX IF NOT EXISTS idx_memberships_workspace ON workspace_memberships(workspace_id);

      CREATE TABLE IF NOT EXISTS installation_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        installed_at TEXT NOT NULL,
        owner_user_id INTEGER NOT NULL,
        default_workspace_id INTEGER NOT NULL,
        default_timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE RESTRICT,
        FOREIGN KEY (default_workspace_id) REFERENCES workspaces(id) ON DELETE RESTRICT
      );
    `,
    downSql: `
      DROP TABLE IF EXISTS installation_state;
      DROP TABLE IF EXISTS workspace_memberships;
      DROP TABLE IF EXISTS users;
      DROP TABLE IF EXISTS workspaces;
    `,
  },
  {
    version: '20261211_002',
    name: 'create_sessions_resets_audit_logs',
    upSql: `
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        csrf_token TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        active_workspace_id INTEGER NOT NULL,
        remember_me INTEGER NOT NULL DEFAULT 0,
        mfa_verified INTEGER NOT NULL DEFAULT 0,
        mfa_required INTEGER NOT NULL DEFAULT 0,
        user_agent TEXT NOT NULL DEFAULT '',
        ip_address TEXT NOT NULL DEFAULT '',
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        rotated_from_id INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
        FOREIGN KEY (active_workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);

      CREATE TABLE IF NOT EXISTS password_resets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER,
        actor_user_id INTEGER,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        ip_address TEXT NOT NULL DEFAULT '',
        sanitized_meta TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE SET NULL,
        FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_audit_workspace_created ON audit_logs(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_logs(action);
    `,
    downSql: `
      DROP TABLE IF EXISTS audit_logs;
      DROP TABLE IF EXISTS password_resets;
      DROP TABLE IF EXISTS sessions;
    `,
  },
  {
    version: '20261211_003',
    name: 'create_projects_domains_iframes_utm_rules',
    upSql: `
      CREATE TABLE IF NOT EXISTS projects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        public_ingest_key TEXT NOT NULL UNIQUE,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        primary_landing_url TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        consent_required INTEGER NOT NULL DEFAULT 1,
        allow_signed_url_mutation INTEGER NOT NULL DEFAULT 0,
        parameter_rules_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(workspace_id, slug),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_projects_workspace ON projects(workspace_id, status);

      CREATE TABLE IF NOT EXISTS verified_domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        hostname TEXT NOT NULL,
        verification_method TEXT NOT NULL CHECK (verification_method IN ('dns_txt', 'well_known_file')),
        verification_token TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'failed')),
        evidence_json TEXT NOT NULL DEFAULT '{}',
        last_checked_at TEXT,
        verified_at TEXT,
        created_at TEXT NOT NULL,
        UNIQUE(project_id, hostname),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_domains_workspace_project ON verified_domains(workspace_id, project_id);

      CREATE TABLE IF NOT EXISTS iframe_configs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        dom_element_id TEXT NOT NULL,
        original_src TEXT NOT NULL,
        approved_origins_json TEXT NOT NULL DEFAULT '[]',
        enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, dom_element_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_iframes_workspace_project ON iframe_configs(workspace_id, project_id);

      CREATE TABLE IF NOT EXISTS utm_test_fixtures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        landing_url TEXT NOT NULL,
        iframe_src TEXT NOT NULL,
        expected_src TEXT NOT NULL,
        expected_status TEXT NOT NULL DEFAULT 'transformed',
        last_result_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_fixtures_workspace_project ON utm_test_fixtures(workspace_id, project_id);
    `,
    downSql: `
      DROP TABLE IF EXISTS utm_test_fixtures;
      DROP TABLE IF EXISTS iframe_configs;
      DROP TABLE IF EXISTS verified_domains;
      DROP TABLE IF EXISTS projects;
    `,
  },
  {
    version: '20261211_004',
    name: 'create_campaigns_templates_redirects',
    upSql: `
      CREATE TABLE IF NOT EXISTS campaign_templates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        platform_preset TEXT NOT NULL DEFAULT 'custom',
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign_pattern TEXT NOT NULL DEFAULT '',
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        custom_params_json TEXT NOT NULL DEFAULT '{}',
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_templates_workspace_project ON campaign_templates(workspace_id, project_id);

      CREATE TABLE IF NOT EXISTS campaigns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        template_id INTEGER,
        name TEXT NOT NULL,
        platform_preset TEXT NOT NULL DEFAULT 'custom',
        destination_url TEXT NOT NULL,
        utm_source TEXT NOT NULL,
        utm_medium TEXT NOT NULL,
        utm_campaign TEXT NOT NULL,
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        utm_id TEXT NOT NULL DEFAULT '',
        click_id_key TEXT NOT NULL DEFAULT '',
        click_id_value TEXT NOT NULL DEFAULT '',
        custom_params_json TEXT NOT NULL DEFAULT '{}',
        generated_url TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'archived')),
        notes TEXT NOT NULL DEFAULT '',
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (template_id) REFERENCES campaign_templates(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_campaigns_workspace_project ON campaigns(workspace_id, project_id, status);

      CREATE TABLE IF NOT EXISTS managed_redirects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        campaign_id INTEGER,
        slug TEXT NOT NULL UNIQUE,
        destination_url TEXT NOT NULL,
        allow_query_merge INTEGER NOT NULL DEFAULT 1,
        hit_count INTEGER NOT NULL DEFAULT 0,
        last_hit_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_redirects_workspace_project ON managed_redirects(workspace_id, project_id);
      CREATE INDEX IF NOT EXISTS idx_redirects_slug ON managed_redirects(slug);

      CREATE TABLE IF NOT EXISTS redirect_hits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        redirect_id INTEGER NOT NULL,
        campaign_id INTEGER,
        resolved_url TEXT NOT NULL,
        referer_host TEXT NOT NULL DEFAULT '',
        user_agent TEXT NOT NULL DEFAULT '',
        is_test INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (redirect_id) REFERENCES managed_redirects(id) ON DELETE CASCADE,
        FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_redirect_hits_redirect ON redirect_hits(redirect_id, created_at DESC);
    `,
    downSql: `
      DROP TABLE IF EXISTS redirect_hits;
      DROP TABLE IF EXISTS managed_redirects;
      DROP TABLE IF EXISTS campaigns;
      DROP TABLE IF EXISTS campaign_templates;
    `,
  },
  {
    version: '20261211_005',
    name: 'create_utm_test_runs_and_evidence',
    upSql: `
      CREATE TABLE IF NOT EXISTS test_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        mode TEXT NOT NULL DEFAULT 'simulation' CHECK (mode IN ('simulation', 'manual_devtools', 'worker_job')),
        overall_status TEXT NOT NULL DEFAULT 'Partial' CHECK (overall_status IN ('Pass', 'Fail', 'Partial', 'Blocked', 'Not tested')),
        landing_url TEXT NOT NULL,
        iframe_dom_id TEXT NOT NULL,
        original_iframe_src TEXT NOT NULL,
        selected_keys_json TEXT NOT NULL DEFAULT '[]',
        device_profile_json TEXT NOT NULL DEFAULT '{}',
        notes TEXT NOT NULL DEFAULT '',
        expected_iframe_src TEXT NOT NULL DEFAULT '',
        simulation_result_json TEXT NOT NULL DEFAULT '{}',
        stages_json TEXT NOT NULL DEFAULT '[]',
        is_live_analytics INTEGER NOT NULL DEFAULT 0 CHECK (is_live_analytics = 0),
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_test_runs_workspace_project ON test_runs(workspace_id, project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_test_runs_status ON test_runs(workspace_id, overall_status);

      CREATE TABLE IF NOT EXISTS test_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        test_run_id INTEGER NOT NULL,
        stage TEXT NOT NULL CHECK (stage IN ('expected_url', 'observed_iframe_src', 'iframe_network_request', 'iframe_readiness', 'final_lead_evidence')),
        state TEXT NOT NULL CHECK (state IN ('Pass', 'Fail', 'Partial', 'Blocked', 'Not tested')),
        source TEXT NOT NULL CHECK (source IN ('simulation', 'manual_devtools', 'manual_user', 'automated_worker')),
        observed_value TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        recorded_by INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (test_run_id) REFERENCES test_runs(id) ON DELETE CASCADE,
        FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_test_observations_run ON test_observations(test_run_id, id DESC);

      CREATE TABLE IF NOT EXISTS worker_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        test_run_id INTEGER,
        status TEXT NOT NULL DEFAULT 'unavailable_no_worker' CHECK (status IN ('unavailable_no_worker', 'queued', 'running', 'completed', 'failed', 'cancelled')),
        target_url TEXT NOT NULL,
        iframe_dom_id TEXT NOT NULL,
        requested_by INTEGER,
        error_code TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (test_run_id) REFERENCES test_runs(id) ON DELETE SET NULL,
        FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_worker_jobs_workspace ON worker_jobs(workspace_id, created_at DESC);
    `,
    downSql: `
      DROP TABLE IF EXISTS worker_jobs;
      DROP TABLE IF EXISTS test_observations;
      DROP TABLE IF EXISTS test_runs;
    `,
  },
  {
    version: '20261211_006',
    name: 'create_system_settings',
    upSql: `
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_by INTEGER,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `,
    downSql: `
      DROP TABLE IF EXISTS system_settings;
    `,
  },
  {
    version: '20261211_007',
    name: 'create_batch06_worker_evidence_artifacts_health',
    upSql: `
      CREATE TABLE IF NOT EXISTS worker_job_details (
        job_id INTEGER PRIMARY KEY,
        workspace_id INTEGER NOT NULL,
        retry_of_job_id INTEGER,
        attempt_number INTEGER NOT NULL DEFAULT 1,
        timeout_ms INTEGER NOT NULL DEFAULT 15000,
        allow_submission_approved INTEGER NOT NULL DEFAULT 0 CHECK (allow_submission_approved IN (0, 1)),
        approved_by_user_id INTEGER,
        worker_id TEXT NOT NULL DEFAULT '',
        overall_status TEXT NOT NULL DEFAULT 'Not tested' CHECK (overall_status IN ('Pass', 'Fail', 'Partial', 'Blocked', 'Not tested')),
        termination_reason TEXT NOT NULL DEFAULT 'queued',
        expected_iframe_src TEXT NOT NULL DEFAULT '',
        observed_parent_url TEXT NOT NULL DEFAULT '',
        observed_iframe_src TEXT NOT NULL DEFAULT '',
        egress_policy_json TEXT NOT NULL DEFAULT '{}',
        stages_json TEXT NOT NULL DEFAULT '[]',
        result_json TEXT NOT NULL DEFAULT '{}',
        redacted_console_json TEXT NOT NULL DEFAULT '[]',
        is_live_analytics INTEGER NOT NULL DEFAULT 0 CHECK (is_live_analytics = 0),
        started_at TEXT,
        completed_at TEXT,
        cancelled_at TEXT,
        FOREIGN KEY (job_id) REFERENCES worker_jobs(id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (retry_of_job_id) REFERENCES worker_jobs(id) ON DELETE SET NULL,
        FOREIGN KEY (approved_by_user_id) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_worker_job_details_ws ON worker_job_details(workspace_id);

      CREATE TABLE IF NOT EXISTS worker_artifacts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL,
        workspace_id INTEGER NOT NULL,
        artifact_type TEXT NOT NULL CHECK (artifact_type IN ('screenshot_redacted', 'console_log_redacted', 'network_trace_redacted', 'dom_summary_redacted')),
        mime_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size >= 0 AND byte_size <= 524288),
        sha256 TEXT NOT NULL,
        redacted INTEGER NOT NULL DEFAULT 1 CHECK (redacted = 1),
        summary TEXT NOT NULL DEFAULT '',
        content_text TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES worker_jobs(id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_worker_artifacts_job ON worker_artifacts(job_id);

      CREATE TABLE IF NOT EXISTS worker_heartbeats (
        worker_id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('healthy', 'draining', 'unavailable')),
        browser_engine TEXT NOT NULL DEFAULT 'chromium',
        browser_version TEXT NOT NULL DEFAULT '',
        max_concurrency INTEGER NOT NULL DEFAULT 2,
        active_jobs INTEGER NOT NULL DEFAULT 0,
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        last_seen_at TEXT NOT NULL
      );
    `,
    downSql: `
      DROP TABLE IF EXISTS worker_heartbeats;
      DROP TABLE IF EXISTS worker_artifacts;
      DROP TABLE IF EXISTS worker_job_details;
    `,
  },
  {
    version: '20261211_008',
    name: 'create_analytics_events_sessions_rollups_retention',
    upSql: `
      CREATE TABLE IF NOT EXISTS analytics_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        landing_host TEXT NOT NULL DEFAULT '',
        landing_path TEXT NOT NULL DEFAULT '/',
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        click_id_type TEXT NOT NULL DEFAULT '',
        device_type TEXT NOT NULL DEFAULT 'unknown' CHECK (device_type IN ('desktop', 'mobile', 'tablet', 'unknown')),
        browser_family TEXT NOT NULL DEFAULT 'unknown',
        consent_state TEXT NOT NULL DEFAULT 'not_required' CHECK (consent_state IN ('granted', 'denied', 'not_required')),
        views_count INTEGER NOT NULL DEFAULT 0,
        cta_clicks_count INTEGER NOT NULL DEFAULT 0,
        iframe_loads_count INTEGER NOT NULL DEFAULT 0,
        iframe_ready_count INTEGER NOT NULL DEFAULT 0,
        conversions_count INTEGER NOT NULL DEFAULT 0,
        UNIQUE(project_id, session_id, traffic_mode),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_analytics_sessions_ws_proj_time
        ON analytics_sessions(workspace_id, project_id, traffic_mode, first_seen_at DESC);

      CREATE TABLE IF NOT EXISTS analytics_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        event_type TEXT NOT NULL CHECK (event_type IN (
          'page_view',
          'landing_open',
          'cta_click',
          'redirect_hit',
          'iframe_src_updated',
          'iframe_loaded',
          'iframe_ready',
          'conversion_verified',
          'ad_click_imported'
        )),
        event_source TEXT NOT NULL CHECK (event_source IN ('sdk', 'redirect', 'integration')),
        session_id TEXT NOT NULL,
        page_url TEXT NOT NULL DEFAULT '',
        page_host TEXT NOT NULL DEFAULT '',
        page_path TEXT NOT NULL DEFAULT '/',
        referrer_host TEXT NOT NULL DEFAULT '',
        iframe_dom_id TEXT NOT NULL DEFAULT '',
        iframe_origin TEXT NOT NULL DEFAULT '',
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        click_id_type TEXT NOT NULL DEFAULT '',
        device_type TEXT NOT NULL DEFAULT 'unknown' CHECK (device_type IN ('desktop', 'mobile', 'tablet', 'unknown')),
        browser_family TEXT NOT NULL DEFAULT 'unknown',
        consent_state TEXT NOT NULL DEFAULT 'not_required' CHECK (consent_state IN ('granted', 'denied', 'not_required')),
        is_unique_session_page INTEGER NOT NULL DEFAULT 0 CHECK (is_unique_session_page IN (0, 1)),
        payload_json TEXT NOT NULL DEFAULT '{}',
        occurred_at TEXT NOT NULL,
        ingested_at TEXT NOT NULL,
        UNIQUE(project_id, event_id),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_analytics_events_ws_proj_mode_time
        ON analytics_events(workspace_id, project_id, traffic_mode, occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_analytics_events_type_time
        ON analytics_events(workspace_id, traffic_mode, event_type, occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_analytics_events_unique_sp
        ON analytics_events(project_id, traffic_mode, session_id, page_path, occurred_at);

      CREATE TABLE IF NOT EXISTS analytics_rollups_hourly (
        bucket_start_utc TEXT NOT NULL,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        traffic_mode TEXT NOT NULL CHECK (traffic_mode IN ('live', 'test')),
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        device_type TEXT NOT NULL DEFAULT 'unknown',
        landing_host TEXT NOT NULL DEFAULT '',
        views_count INTEGER NOT NULL DEFAULT 0,
        unique_views_count INTEGER NOT NULL DEFAULT 0,
        landing_opens_count INTEGER NOT NULL DEFAULT 0,
        redirect_hits_count INTEGER NOT NULL DEFAULT 0,
        cta_clicks_count INTEGER NOT NULL DEFAULT 0,
        imported_ad_clicks_count INTEGER NOT NULL DEFAULT 0,
        iframe_updated_count INTEGER NOT NULL DEFAULT 0,
        iframe_loads_count INTEGER NOT NULL DEFAULT 0,
        iframe_ready_count INTEGER NOT NULL DEFAULT 0,
        verified_conversions_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_start_utc, project_id, traffic_mode, utm_source, utm_medium, utm_campaign, device_type, landing_host),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_rollups_hourly_ws_proj_time
        ON analytics_rollups_hourly(workspace_id, project_id, traffic_mode, bucket_start_utc);

      CREATE TABLE IF NOT EXISTS analytics_rollups_daily (
        bucket_start_utc TEXT NOT NULL,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        traffic_mode TEXT NOT NULL CHECK (traffic_mode IN ('live', 'test')),
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        device_type TEXT NOT NULL DEFAULT 'unknown',
        landing_host TEXT NOT NULL DEFAULT '',
        views_count INTEGER NOT NULL DEFAULT 0,
        unique_views_count INTEGER NOT NULL DEFAULT 0,
        landing_opens_count INTEGER NOT NULL DEFAULT 0,
        redirect_hits_count INTEGER NOT NULL DEFAULT 0,
        cta_clicks_count INTEGER NOT NULL DEFAULT 0,
        imported_ad_clicks_count INTEGER NOT NULL DEFAULT 0,
        iframe_updated_count INTEGER NOT NULL DEFAULT 0,
        iframe_loads_count INTEGER NOT NULL DEFAULT 0,
        iframe_ready_count INTEGER NOT NULL DEFAULT 0,
        verified_conversions_count INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (bucket_start_utc, project_id, traffic_mode, utm_source, utm_medium, utm_campaign, device_type, landing_host),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_rollups_daily_ws_proj_time
        ON analytics_rollups_daily(workspace_id, project_id, traffic_mode, bucket_start_utc);

      CREATE TABLE IF NOT EXISTS analytics_retention_policies (
        workspace_id INTEGER PRIMARY KEY,
        raw_event_retention_days INTEGER NOT NULL DEFAULT 90 CHECK (raw_event_retention_days >= 7 AND raw_event_retention_days <= 730),
        rollup_retention_days INTEGER NOT NULL DEFAULT 365 CHECK (rollup_retention_days >= 30 AND rollup_retention_days <= 1825),
        max_events_per_minute INTEGER NOT NULL DEFAULT 600 CHECK (max_events_per_minute >= 60 AND max_events_per_minute <= 10000),
        updated_by INTEGER,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
      );
    `,
    downSql: `
      DROP TABLE IF EXISTS analytics_retention_policies;
      DROP TABLE IF EXISTS analytics_rollups_daily;
      DROP TABLE IF EXISTS analytics_rollups_hourly;
      DROP TABLE IF EXISTS analytics_events;
      DROP TABLE IF EXISTS analytics_sessions;
    `,
  },
  {
    version: '20261211_009',
    name: 'create_batch08_integrations_webhooks_evidence_alerts',
    upSql: `
      CREATE TABLE IF NOT EXISTS integration_webhooks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        endpoint_key TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        provider_type TEXT NOT NULL DEFAULT 'webhook_generic' CHECK (provider_type IN ('hubspot', 'salesforce', 'zoho', 'form_provider', 'webhook_generic')),
        secret_enc TEXT NOT NULL,
        secret_prefix TEXT NOT NULL,
        default_traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (default_traffic_mode IN ('live', 'test')),
        store_pii_explicit INTEGER NOT NULL DEFAULT 0 CHECK (store_pii_explicit IN (0, 1)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_delivery_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_integration_webhooks_ws_proj
        ON integration_webhooks(workspace_id, project_id);

      CREATE TABLE IF NOT EXISTS conversion_correlations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        correlation_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL DEFAULT '',
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        parent_url TEXT NOT NULL DEFAULT '',
        iframe_dom_id TEXT NOT NULL DEFAULT '',
        iframe_origin TEXT NOT NULL DEFAULT '',
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        click_id_type TEXT NOT NULL DEFAULT '',
        click_id_value TEXT NOT NULL DEFAULT '',
        iframe_request_at TEXT,
        iframe_ready_at TEXT,
        client_submit_at TEXT,
        crm_confirmed_at TEXT,
        chain_status TEXT NOT NULL DEFAULT 'missing_evidence' CHECK (chain_status IN ('confirmed_chain', 'confirmed_crm_only', 'client_submit_only_unconfirmed', 'missing_evidence')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_conversion_correlations_ws_proj
        ON conversion_correlations(workspace_id, project_id, traffic_mode, updated_at DESC);

      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        webhook_id INTEGER NOT NULL,
        delivery_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('accepted', 'duplicate_rejected', 'signature_failed', 'replay_rejected', 'cross_project_rejected', 'payload_invalid', 'failed')),
        http_status INTEGER NOT NULL,
        error_code TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT '',
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        correlation_id TEXT NOT NULL DEFAULT '',
        attempt_count INTEGER NOT NULL DEFAULT 1,
        sanitized_payload_json TEXT NOT NULL DEFAULT '{}',
        received_at TEXT NOT NULL,
        processed_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (webhook_id) REFERENCES integration_webhooks(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook_time
        ON webhook_deliveries(webhook_id, received_at DESC);
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_idempotency
        ON webhook_deliveries(webhook_id, delivery_id, status);

      CREATE TABLE IF NOT EXISTS conversion_evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        correlation_id TEXT NOT NULL DEFAULT '',
        event_id TEXT NOT NULL UNIQUE,
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        evidence_kind TEXT NOT NULL CHECK (evidence_kind IN ('webhook_confirmed', 'manual_evidence', 'client_submit_signal')),
        confirmation_status TEXT NOT NULL CHECK (confirmation_status IN ('confirmed', 'unconfirmed_client_only', 'missing_evidence')),
        webhook_id INTEGER,
        delivery_id TEXT NOT NULL DEFAULT '',
        external_lead_ref TEXT NOT NULL DEFAULT '',
        utm_source TEXT NOT NULL DEFAULT '',
        utm_medium TEXT NOT NULL DEFAULT '',
        utm_campaign TEXT NOT NULL DEFAULT '',
        utm_term TEXT NOT NULL DEFAULT '',
        utm_content TEXT NOT NULL DEFAULT '',
        click_id_type TEXT NOT NULL DEFAULT '',
        click_id_value TEXT NOT NULL DEFAULT '',
        pii_redacted INTEGER NOT NULL DEFAULT 1 CHECK (pii_redacted IN (0, 1)),
        attachment_name TEXT NOT NULL DEFAULT '',
        attachment_mime TEXT NOT NULL DEFAULT '',
        attachment_size INTEGER NOT NULL DEFAULT 0 CHECK (attachment_size >= 0 AND attachment_size <= 524288),
        attachment_sha256 TEXT NOT NULL DEFAULT '',
        attachment_content_text TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        recorded_by INTEGER,
        occurred_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (webhook_id) REFERENCES integration_webhooks(id) ON DELETE SET NULL,
        FOREIGN KEY (recorded_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversion_evidence_ws_proj_mode
        ON conversion_evidence(workspace_id, project_id, traffic_mode, occurred_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversion_evidence_corr
        ON conversion_evidence(correlation_id);

      CREATE TABLE IF NOT EXISTS integration_alert_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        rule_type TEXT NOT NULL CHECK (rule_type IN ('transfer_failure_spike', 'missing_utm_coverage')),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
        threshold_pct INTEGER NOT NULL DEFAULT 25 CHECK (threshold_pct >= 1 AND threshold_pct <= 100),
        window_hours INTEGER NOT NULL DEFAULT 24 CHECK (window_hours >= 1 AND window_hours <= 168),
        last_evaluated_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, rule_type),
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS integration_alerts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER NOT NULL,
        rule_id INTEGER NOT NULL,
        rule_type TEXT NOT NULL,
        severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
        summary TEXT NOT NULL,
        metric_value REAL NOT NULL,
        threshold_value REAL NOT NULL,
        acknowledged_at TEXT,
        acknowledged_by INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (rule_id) REFERENCES integration_alert_rules(id) ON DELETE CASCADE,
        FOREIGN KEY (acknowledged_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_integration_alerts_ws_proj
        ON integration_alerts(workspace_id, project_id, created_at DESC);
    `,
    downSql: `
      DROP TABLE IF EXISTS integration_alerts;
      DROP TABLE IF EXISTS integration_alert_rules;
      DROP TABLE IF EXISTS conversion_evidence;
      DROP TABLE IF EXISTS webhook_deliveries;
      DROP TABLE IF EXISTS conversion_correlations;
      DROP TABLE IF EXISTS integration_webhooks;
    `,
  },
  {
    version: '20261211_010',
    name: 'create_smtp_providers_and_mfa_channels',
    upSql: `
      CREATE TABLE IF NOT EXISTS smtp_providers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        provider_preset TEXT NOT NULL DEFAULT 'custom_smtp',
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 587 CHECK (port >= 1 AND port <= 65535),
        encryption TEXT NOT NULL DEFAULT 'starttls' CHECK (encryption IN ('tls', 'starttls', 'none')),
        auth_required INTEGER NOT NULL DEFAULT 1 CHECK (auth_required IN (0, 1)),
        username TEXT NOT NULL DEFAULT '',
        password_enc TEXT,
        password_hint TEXT NOT NULL DEFAULT '',
        from_email TEXT NOT NULL,
        from_name TEXT NOT NULL DEFAULT 'TPS-UTM-Param Expert',
        reply_to TEXT NOT NULL DEFAULT '',
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_test_status TEXT NOT NULL DEFAULT 'untested',
        last_test_message TEXT NOT NULL DEFAULT '',
        last_tested_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_smtp_providers_workspace
        ON smtp_providers(workspace_id, is_default DESC, enabled DESC);

      CREATE TABLE IF NOT EXISTS user_verification_channels (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        channel_type TEXT NOT NULL CHECK (channel_type IN ('email', 'phone')),
        destination TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        is_verified INTEGER NOT NULL DEFAULT 0 CHECK (is_verified IN (0, 1)),
        is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
        verified_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, channel_type),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_user_verif_channels_user
        ON user_verification_channels(user_id, channel_type, is_verified);

      CREATE TABLE IF NOT EXISTS mfa_verification_codes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        channel_type TEXT NOT NULL CHECK (channel_type IN ('email', 'phone')),
        destination TEXT NOT NULL,
        purpose TEXT NOT NULL CHECK (purpose IN ('channel_verify', 'login_mfa')),
        code_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        consumed_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_mfa_verif_codes_lookup
        ON mfa_verification_codes(user_id, channel_type, purpose, created_at DESC);
    `,
    downSql: `
      DROP TABLE IF EXISTS mfa_verification_codes;
      DROP TABLE IF EXISTS user_verification_channels;
      DROP TABLE IF EXISTS smtp_providers;
    `,
  },
  {
    version: '20261215_011',
    name: 'create_batch09_reports_and_exports',
    upSql: `
      CREATE TABLE IF NOT EXISTS report_definitions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER,
        name TEXT NOT NULL,
        report_type TEXT NOT NULL CHECK (report_type IN (
          'utm_summary',
          'campaign_performance',
          'iframe_health',
          'conversion_audit',
          'events_detail',
          'test_runs_history'
        )),
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        filters_json TEXT NOT NULL DEFAULT '{}',
        columns_json TEXT NOT NULL DEFAULT '[]',
        default_format TEXT NOT NULL DEFAULT 'csv' CHECK (default_format IN ('csv', 'xlsx', 'pdf', 'json')),
        last_exported_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_report_definitions_ws_proj
        ON report_definitions(workspace_id, project_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS report_export_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER,
        report_definition_id INTEGER,
        report_name TEXT NOT NULL,
        report_type TEXT NOT NULL CHECK (report_type IN (
          'utm_summary',
          'campaign_performance',
          'iframe_health',
          'conversion_audit',
          'events_detail',
          'test_runs_history'
        )),
        format TEXT NOT NULL CHECK (format IN ('csv', 'xlsx', 'pdf', 'json')),
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
        filters_json TEXT NOT NULL DEFAULT '{}',
        schema_version TEXT NOT NULL DEFAULT 'tps.report.v1',
        row_count INTEGER NOT NULL DEFAULT 0,
        byte_size INTEGER NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        file_name TEXT NOT NULL DEFAULT '',
        mime_type TEXT NOT NULL DEFAULT '',
        content_blob BLOB,
        error_message TEXT NOT NULL DEFAULT '',
        expires_at TEXT NOT NULL,
        download_count INTEGER NOT NULL DEFAULT 0,
        last_downloaded_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        completed_at TEXT,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
        FOREIGN KEY (report_definition_id) REFERENCES report_definitions(id) ON DELETE SET NULL,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_report_export_jobs_ws_created
        ON report_export_jobs(workspace_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_report_export_jobs_expires
        ON report_export_jobs(workspace_id, expires_at);
    `,
    downSql: `
      DROP TABLE IF EXISTS report_export_jobs;
      DROP TABLE IF EXISTS report_definitions;
    `,
  },
  {
    version: '20261215_012',
    name: 'create_batch10_ai_gateway_and_conversations',
    upSql: `
      CREATE TABLE IF NOT EXISTS ai_provider_configs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        provider_preset TEXT NOT NULL DEFAULT 'openai' CHECK (provider_preset IN ('openai', 'openrouter', 'groq', 'gemini_compat', 'ollama_local', 'custom_openai_compat')),
        base_url TEXT NOT NULL,
        model_id TEXT NOT NULL,
        api_key_enc TEXT,
        api_key_prefix TEXT NOT NULL DEFAULT '',
        allow_private_endpoint INTEGER NOT NULL DEFAULT 0 CHECK (allow_private_endpoint IN (0, 1)),
        timeout_ms INTEGER NOT NULL DEFAULT 20000 CHECK (timeout_ms >= 3000 AND timeout_ms <= 60000),
        max_tokens INTEGER NOT NULL DEFAULT 1024 CHECK (max_tokens >= 128 AND max_tokens <= 8192),
        is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_test_status TEXT NOT NULL DEFAULT 'untested',
        last_test_message TEXT NOT NULL DEFAULT '',
        last_tested_at TEXT,
        created_by INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_ai_provider_configs_ws
        ON ai_provider_configs(workspace_id, is_default DESC, enabled DESC);

      CREATE TABLE IF NOT EXISTS ai_conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        project_id INTEGER,
        user_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        traffic_mode TEXT NOT NULL DEFAULT 'live' CHECK (traffic_mode IN ('live', 'test')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ai_conversations_ws_user
        ON ai_conversations(workspace_id, user_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS ai_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER NOT NULL,
        workspace_id INTEGER NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        execution_mode TEXT NOT NULL DEFAULT 'offline_diagnostic' CHECK (execution_mode IN ('user_prompt', 'live_provider', 'offline_diagnostic')),
        provider_name TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL DEFAULT '',
        tools_invoked_json TEXT NOT NULL DEFAULT '[]',
        shared_context_json TEXT NOT NULL DEFAULT '{}',
        offline_reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_ai_messages_conv
        ON ai_messages(conversation_id, id ASC);
    `,
    downSql: `
      DROP TABLE IF EXISTS ai_messages;
      DROP TABLE IF EXISTS ai_conversations;
      DROP TABLE IF EXISTS ai_provider_configs;
    `,
  },
  {
    version: '20261215_013',
    name: 'create_batch11_backups_and_updates',
    upSql: `
      CREATE TABLE IF NOT EXISTS system_backups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER,
        scope TEXT NOT NULL CHECK (scope IN ('workspace', 'full_instance')),
        schema_version TEXT NOT NULL DEFAULT 'tps.backup.v1',
        app_version TEXT NOT NULL DEFAULT '1.0.0',
        migrations_count INTEGER NOT NULL,
        row_counts_json TEXT NOT NULL DEFAULT '{}',
        sha256 TEXT NOT NULL,
        signature_hmac TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        payload_blob BLOB NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'verified' CHECK (verification_status IN ('verified', 'tampered', 'failed')),
        last_rehearsal_status TEXT NOT NULL DEFAULT 'not_rehearsed',
        last_rehearsal_summary TEXT NOT NULL DEFAULT '',
        last_rehearsed_at TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_by INTEGER,
        created_at TEXT NOT NULL,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_system_backups_ws_created
        ON system_backups(workspace_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS system_update_releases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workspace_id INTEGER NOT NULL,
        version TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'stable' CHECK (channel IN ('stable', 'security_patch')),
        source_url TEXT NOT NULL,
        trusted_source INTEGER NOT NULL DEFAULT 0 CHECK (trusted_source IN (0, 1)),
        artifact_sha256 TEXT NOT NULL,
        signature_alg TEXT NOT NULL DEFAULT 'none' CHECK (signature_alg IN ('ed25519', 'hmac-sha256', 'none')),
        signature_value TEXT NOT NULL DEFAULT '',
        signature_valid INTEGER NOT NULL DEFAULT 0 CHECK (signature_valid IN (0, 1)),
        manifest_json TEXT NOT NULL,
        release_notes TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'blocked_unsigned' CHECK (status IN ('verified', 'blocked_unsigned', 'blocked_untrusted', 'blocked_invalid_sig', 'applied', 'rolled_back')),
        block_reason TEXT NOT NULL DEFAULT '',
        preflight_backup_id INTEGER,
        rollback_rehearsed_at TEXT,
        verified_by INTEGER,
        applied_by INTEGER,
        created_at TEXT NOT NULL,
        applied_at TEXT,
        FOREIGN KEY (workspace_id) REFERENCES workspaces(id) ON DELETE CASCADE,
        FOREIGN KEY (preflight_backup_id) REFERENCES system_backups(id) ON DELETE SET NULL,
        FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL,
        FOREIGN KEY (applied_by) REFERENCES users(id) ON DELETE SET NULL
      );

      CREATE INDEX IF NOT EXISTS idx_system_updates_ws_created
        ON system_update_releases(workspace_id, created_at DESC);
    `,
    downSql: `
      DROP TABLE IF EXISTS system_update_releases;
      DROP TABLE IF EXISTS system_backups;
    `,
  },
];

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  return db;
}

export function ensureMigrationsTable(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);
}

export function runMigrationsUp(db: DatabaseSync): string[] {
  ensureMigrationsTable(db);
  const rows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{
    version: string;
  }>;
  const applied = new Set(rows.map((r) => r.version));
  const newlyApplied: string[] = [];

  for (const mig of MIGRATIONS) {
    if (applied.has(mig.version)) continue;
    db.exec('BEGIN');
    try {
      db.exec(mig.upSql);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
      ).run(mig.version, mig.name, new Date().toISOString());
      db.exec('COMMIT');
      newlyApplied.push(mig.version);
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return newlyApplied;
}

export function rollbackLastMigration(db: DatabaseSync): string | null {
  ensureMigrationsTable(db);
  const last = db
    .prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1')
    .get() as { version: string } | undefined;

  if (!last) return null;
  const mig = MIGRATIONS.find((m) => m.version === last.version);
  if (!mig) return null;

  db.exec('BEGIN');
  try {
    db.exec(mig.downSql);
    db.prepare('DELETE FROM schema_migrations WHERE version = ?').run(mig.version);
    db.exec('COMMIT');
    return mig.version;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getAppliedMigrations(
  db: DatabaseSync
): Array<{ version: string; name: string; applied_at: string }> {
  ensureMigrationsTable(db);
  return db
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as Array<{ version: string; name: string; applied_at: string }>;
}
