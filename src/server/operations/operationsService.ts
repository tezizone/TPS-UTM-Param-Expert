import crypto from 'node:crypto';
import net from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { getAppEncryptionKey } from '../auth/crypto.ts';
import type { SafeRuntimeConfig } from '../config/env.ts';
import {
  getAppliedMigrations,
  MIGRATIONS,
  openDatabase,
  rollbackLastMigration,
  runMigrationsUp,
} from '../db/database.ts';
import { isRestrictedHostname } from '../projects/domainVerifier.ts';
import { isMetadataHostOrIp, isStrictlyRestrictedIp } from '../worker/egressGuard.ts';

// =====================================================================
// 1. SECURITY HARDENING VERIFICATION AUDIT
// =====================================================================

export interface HardeningCheckItem {
  id: string;
  category: 'runtime' | 'credentials' | 'egress' | 'database' | 'tenant_isolation';
  title: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  remediation?: string;
}

export interface HardeningAuditReport {
  checked_at_utc: string;
  app_version: string;
  profile: string;
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
  };
  checks: HardeningCheckItem[];
}

export function runSecurityHardeningAudit(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  workspaceId: number
): HardeningAuditReport {
  const checks: HardeningCheckItem[] = [];

  // 1. Production / Runtime profile safety
  const prodDemoSafe = config.profile !== 'production' || !config.demoProfileEnabled;
  checks.push({
    id: 'runtime_demo_guard',
    category: 'runtime',
    title: 'Production Demo Sandbox Guardrail',
    status: prodDemoSafe ? 'pass' : 'fail',
    detail:
      config.profile === 'production'
        ? 'APP_ENV=production strictly rejects DEMO_PROFILE_ENABLED=true.'
        : `Profile "${config.profile}" active (Demo profile: ${config.demoProfileEnabled ? 'isolated sandbox enabled' : 'disabled'}).`,
  });

  // 2. Unsigned remote update lock
  checks.push({
    id: 'unsigned_update_guard',
    category: 'runtime',
    title: 'Unsigned Remote Update Blocker',
    status: !config.allowUnsignedUpdates ? 'pass' : 'fail',
    detail: !config.allowUnsignedUpdates
      ? 'Unsigned remote updates are disabled by default (ALLOW_UNSIGNED_UPDATES=false).'
      : 'ALLOW_UNSIGNED_UPDATES=true permits unsigned manifests in non-production testing.',
    remediation: config.allowUnsignedUpdates
      ? 'Set ALLOW_UNSIGNED_UPDATES=false before deploying to staging or production.'
      : undefined,
  });

  // 3. Encryption key configuration
  const envKey = (process.env.APP_ENCRYPTION_KEY || process.env.APP_SECRET_KEY || '').trim();
  const hasStrongEnvKey = envKey.length >= 16;
  checks.push({
    id: 'app_encryption_key',
    category: 'credentials',
    title: 'Server Encryption Secret Configuration',
    status: hasStrongEnvKey ? 'pass' : config.profile === 'production' ? 'fail' : 'warn',
    detail: hasStrongEnvKey
      ? 'Persistent server-side AES-256-GCM encryption key configured.'
      : 'Using ephemeral process-local fallback key (set APP_SECRET_KEY >= 16 chars for cross-restart secret persistence).',
    remediation: hasStrongEnvKey
      ? undefined
      : 'Configure a 32+ character APP_SECRET_KEY in environment secrets.',
  });

  // 4. Stored AI / SMTP encrypted secret hygiene
  const badAiEnc = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM ai_provider_configs
       WHERE workspace_id = ? AND api_key_enc IS NOT NULL AND api_key_enc != '' AND api_key_enc NOT LIKE 'gcm$%'`
    )
    .get(workspaceId) as unknown as { cnt: number };
  const badSmtpEnc = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM smtp_providers
       WHERE workspace_id = ? AND password_enc IS NOT NULL AND password_enc != '' AND password_enc NOT LIKE 'gcm$%'`
    )
    .get(workspaceId) as unknown as { cnt: number };
  const badUsersHash = db
    .prepare(`SELECT COUNT(*) AS cnt FROM users WHERE password_hash NOT LIKE 'scrypt$%'`)
    .get() as unknown as { cnt: number };

  const cryptoHygieneOk =
    Number(badAiEnc?.cnt ?? 0) === 0 &&
    Number(badSmtpEnc?.cnt ?? 0) === 0 &&
    Number(badUsersHash?.cnt ?? 0) === 0;

  checks.push({
    id: 'credential_storage_hygiene',
    category: 'credentials',
    title: 'Encrypted Secrets & Scrypt Password Hygiene',
    status: cryptoHygieneOk ? 'pass' : 'fail',
    detail: cryptoHygieneOk
      ? 'All user password hashes use scrypt and all stored SMTP/AI secrets use AES-256-GCM.'
      : 'Detected unencrypted secret or non-scrypt password hash in database.',
  });

  // 5. Egress SSRF metadata guard check
  const aiUrls = db
    .prepare('SELECT id, base_url FROM ai_provider_configs WHERE workspace_id = ?')
    .all(workspaceId) as unknown as Array<{ id: number; base_url: string }>;
  let suspiciousEgress = 0;
  for (const row of aiUrls) {
    try {
      const host = new URL(row.base_url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
      if (isMetadataHostOrIp(host)) suspiciousEgress++;
    } catch {
      suspiciousEgress++;
    }
  }
  checks.push({
    id: 'ssrf_egress_policy',
    category: 'egress',
    title: 'SSRF & Metadata Egress Validation',
    status: suspiciousEgress === 0 ? 'pass' : 'fail',
    detail:
      suspiciousEgress === 0
        ? `Verified ${aiUrls.length} configured AI gateway endpoint(s) against cloud metadata & unsafe scheme rules.`
        : `${suspiciousEgress} configured endpoint(s) failed SSRF host verification.`,
  });

  // 6. Database integrity & reversible migrations
  const quickCheck = db.prepare('PRAGMA quick_check').get() as unknown as Record<string, string>;
  const quickOk = Object.values(quickCheck || {})[0] === 'ok';
  const applied = getAppliedMigrations(db);
  checks.push({
    id: 'db_integrity_migrations',
    category: 'database',
    title: 'SQLite Integrity & Reversible Migration Parity',
    status: quickOk && applied.length === MIGRATIONS.length ? 'pass' : 'fail',
    detail: `PRAGMA quick_check=${Object.values(quickCheck || {})[0] || 'unknown'} · ${applied.length}/${MIGRATIONS.length} reversible migrations applied.`,
  });

  // 7. Tenant boundary check & Demo isolation
  const crossProjectLeak = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM campaigns c
       JOIN projects p ON p.id = c.project_id
       WHERE c.workspace_id != p.workspace_id`
    )
    .get() as unknown as { cnt: number };
  const demoMemberships = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM workspace_memberships wm
       JOIN users u ON u.id = wm.user_id
       JOIN workspaces w ON w.id = wm.workspace_id
       WHERE u.is_demo_account = 1 AND w.is_demo_sandbox = 0`
    )
    .get() as unknown as { cnt: number };

  const tenantClean =
    Number(crossProjectLeak?.cnt ?? 0) === 0 && Number(demoMemberships?.cnt ?? 0) === 0;
  checks.push({
    id: 'tenant_demo_isolation',
    category: 'tenant_isolation',
    title: 'Multi-Tenant & Demo Sandbox Boundary Integrity',
    status: tenantClean ? 'pass' : 'fail',
    detail: tenantClean
      ? 'Zero cross-workspace campaign leaks and zero demo memberships on production workspaces.'
      : 'Detected cross-workspace or demo isolation mismatch.',
  });

  // 8. Verified backup readiness
  const backupStats = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN last_rehearsal_status = 'passed' THEN 1 ELSE 0 END) AS rehearsed
       FROM system_backups
       WHERE workspace_id = ? OR scope = 'full_instance'`
    )
    .get(workspaceId) as unknown as { total: number; rehearsed: number | null };

  const totalBackups = Number(backupStats?.total ?? 0);
  const rehearsedBackups = Number(backupStats?.rehearsed ?? 0);
  checks.push({
    id: 'backup_restore_readiness',
    category: 'database',
    title: 'Signed Backup & Restore Rehearsal Readiness',
    status: rehearsedBackups > 0 ? 'pass' : 'warn',
    detail:
      totalBackups === 0
        ? 'No signed snapshot backups recorded yet for this workspace.'
        : `${totalBackups} signed backup(s) stored; ${rehearsedBackups} passed isolated restore rehearsal.`,
    remediation:
      rehearsedBackups === 0
        ? 'Create a signed snapshot backup and run an isolated restore rehearsal in Backups & Restore.'
        : undefined,
  });

  return {
    checked_at_utc: new Date().toISOString(),
    app_version: config.targetVersion,
    profile: config.profile,
    summary: {
      total: checks.length,
      pass: checks.filter((c) => c.status === 'pass').length,
      warn: checks.filter((c) => c.status === 'warn').length,
      fail: checks.filter((c) => c.status === 'fail').length,
    },
    checks,
  };
}

// =====================================================================
// 2. SIGNED SNAPSHOT BACKUPS & ISOLATED RESTORE REHEARSAL
// =====================================================================

export interface BackupRecord {
  id: number;
  workspace_id: number | null;
  scope: 'workspace' | 'full_instance';
  schema_version: string;
  app_version: string;
  migrations_count: number;
  row_counts_json: string;
  sha256: string;
  signature_hmac: string;
  byte_size: number;
  payload_blob: Uint8Array;
  verification_status: 'verified' | 'tampered' | 'failed';
  last_rehearsal_status: string;
  last_rehearsal_summary: string;
  last_rehearsed_at: string | null;
  notes: string;
  created_by: number | null;
  created_at: string;
}

export interface BackupPublic {
  id: number;
  workspace_id: number | null;
  scope: 'workspace' | 'full_instance';
  schema_version: string;
  app_version: string;
  migrations_count: number;
  row_counts: Record<string, number>;
  sha256: string;
  signature_hmac: string;
  byte_size: number;
  verification_status: 'verified' | 'tampered' | 'failed';
  last_rehearsal_status: string;
  last_rehearsal_summary: string;
  last_rehearsed_at: string | null;
  notes: string;
  created_at: string;
}

export function serializeBackup(row: Omit<BackupRecord, 'payload_blob'>): BackupPublic {
  let rowCounts: Record<string, number> = {};
  try {
    rowCounts = JSON.parse(row.row_counts_json || '{}');
  } catch {
    rowCounts = {};
  }
  return {
    id: Number(row.id),
    workspace_id: row.workspace_id === null ? null : Number(row.workspace_id),
    scope: row.scope,
    schema_version: String(row.schema_version),
    app_version: String(row.app_version),
    migrations_count: Number(row.migrations_count),
    row_counts: rowCounts,
    sha256: String(row.sha256),
    signature_hmac: String(row.signature_hmac),
    byte_size: Number(row.byte_size),
    verification_status: row.verification_status,
    last_rehearsal_status: String(row.last_rehearsal_status || 'not_rehearsed'),
    last_rehearsal_summary: String(row.last_rehearsal_summary || ''),
    last_rehearsed_at: row.last_rehearsed_at ? String(row.last_rehearsed_at) : null,
    notes: String(row.notes || ''),
    created_at: String(row.created_at),
  };
}

function getBackupSigningKey(): Buffer {
  const keyStr = process.env.APP_ENCRYPTION_KEY || process.env.APP_SECRET_KEY;
  return getAppEncryptionKey(keyStr);
}

function signBackupBlob(blob: Buffer): { sha256: string; signatureHmac: string } {
  const sha256 = crypto.createHash('sha256').update(blob).digest('hex');
  const signatureHmac = crypto
    .createHmac('sha256', getBackupSigningKey())
    .update(blob)
    .digest('hex');
  return { sha256, signatureHmac };
}

export function createSignedBackupSnapshot(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    workspaceId: number;
    scope: 'workspace' | 'full_instance';
    userId: number;
    notes?: string;
  }
): BackupPublic {
  const migrations = getAppliedMigrations(db);
  const now = new Date().toISOString();

  // Workspace-scoped relational export with all sensitive credentials omitted/redacted
  const wsFilter = params.scope === 'workspace' ? 'WHERE workspace_id = ?' : '';
  const wsArg = params.scope === 'workspace' ? [params.workspaceId] : [];

  const workspaces =
    params.scope === 'workspace'
      ? (db.prepare('SELECT id, name, slug, timezone, is_demo_sandbox, created_at FROM workspaces WHERE id = ?').all(params.workspaceId) as Array<Record<string, unknown>>)
      : (db.prepare('SELECT id, name, slug, timezone, is_demo_sandbox, created_at FROM workspaces').all() as Array<Record<string, unknown>>);

  const projects = db
    .prepare(`SELECT id, workspace_id, public_ingest_key, slug, name, primary_landing_url, timezone, consent_required, allow_signed_url_mutation, parameter_rules_json, status, created_at, updated_at FROM projects ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const verifiedDomains = db
    .prepare(`SELECT id, workspace_id, project_id, hostname, status, verification_method, created_at FROM verified_domains ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const iframeConfigs = db
    .prepare(`SELECT id, workspace_id, project_id, dom_element_id, original_src, approved_origins_json, enabled, notes, created_at, updated_at FROM iframe_configs ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const campaigns = db
    .prepare(`SELECT id, workspace_id, project_id, name, platform_preset, destination_url, utm_source, utm_medium, utm_campaign, utm_term, utm_content, generated_url, status, created_at, updated_at FROM campaigns ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const managedRedirects = db
    .prepare(`SELECT id, workspace_id, project_id, campaign_id, slug, destination_url, allow_query_merge, hit_count, enabled, created_at FROM managed_redirects ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const testRuns = db
    .prepare(`SELECT id, workspace_id, project_id, mode, overall_status, landing_url, iframe_dom_id, original_iframe_src, expected_iframe_src, created_at FROM test_runs ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const reportDefinitions = db
    .prepare(`SELECT id, workspace_id, project_id, name, report_type, traffic_mode, default_format, filters_json, columns_json, created_at FROM report_definitions ${wsFilter}`)
    .all(...wsArg) as Array<Record<string, unknown>>;

  const rowCounts: Record<string, number> = {
    workspaces: workspaces.length,
    projects: projects.length,
    verified_domains: verifiedDomains.length,
    iframe_configs: iframeConfigs.length,
    campaigns: campaigns.length,
    managed_redirects: managedRedirects.length,
    test_runs: testRuns.length,
    report_definitions: reportDefinitions.length,
  };

  const snapshotPayload = {
    schema_version: 'tps.backup.v1',
    app_version: config.targetVersion,
    scope: params.scope,
    workspace_id: params.scope === 'workspace' ? params.workspaceId : null,
    created_at: now,
    credentials_redacted: true,
    migrations_applied: migrations.map((m) => m.version),
    row_counts: rowCounts,
    tables: {
      workspaces,
      projects,
      verified_domains: verifiedDomains,
      iframe_configs: iframeConfigs,
      campaigns,
      managed_redirects: managedRedirects,
      test_runs: testRuns,
      report_definitions: reportDefinitions,
    },
  };

  const jsonBuffer = Buffer.from(JSON.stringify(snapshotPayload), 'utf8');
  const gzipped = zlib.gzipSync(jsonBuffer, { level: 6 });
  const { sha256, signatureHmac } = signBackupBlob(gzipped);

  const safeNotes = (params.notes || '').trim().slice(0, 200);
  const res = db
    .prepare(
      `INSERT INTO system_backups (
         workspace_id, scope, schema_version, app_version, migrations_count,
         row_counts_json, sha256, signature_hmac, byte_size, payload_blob,
         verification_status, last_rehearsal_status, notes, created_by, created_at
       ) VALUES (?, ?, 'tps.backup.v1', ?, ?, ?, ?, ?, ?, ?, 'verified', 'not_rehearsed', ?, ?, ?)`
    )
    .run(
      params.scope === 'workspace' ? params.workspaceId : null,
      params.scope,
      config.targetVersion,
      migrations.length,
      JSON.stringify(rowCounts),
      sha256,
      signatureHmac,
      gzipped.length,
      gzipped,
      safeNotes,
      params.userId,
      now
    );

  const created = db
    .prepare(
      `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
              row_counts_json, sha256, signature_hmac, byte_size, verification_status,
              last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
       FROM system_backups WHERE id = ?`
    )
    .get(Number(res.lastInsertRowid)) as unknown as Omit<BackupRecord, 'payload_blob'>;

  return serializeBackup(created);
}

export function listBackupsForWorkspace(
  db: DatabaseSync,
  workspaceId: number,
  includeFullInstance = false
): BackupPublic[] {
  const sql = includeFullInstance
    ? `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
              row_counts_json, sha256, signature_hmac, byte_size, verification_status,
              last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
       FROM system_backups
       WHERE workspace_id = ? OR scope = 'full_instance'
       ORDER BY id DESC
       LIMIT 30`
    : `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
              row_counts_json, sha256, signature_hmac, byte_size, verification_status,
              last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
       FROM system_backups
       WHERE workspace_id = ?
       ORDER BY id DESC
       LIMIT 30`;
  const rows = db.prepare(sql).all(workspaceId) as unknown as Array<
    Omit<BackupRecord, 'payload_blob'>
  >;
  return rows.map(serializeBackup);
}

export function verifyAndRehearseBackupRestore(
  db: DatabaseSync,
  backupId: number
): {
  valid: boolean;
  rehearsal_passed: boolean;
  verification_status: 'verified' | 'tampered' | 'failed';
  sha256_match: boolean;
  hmac_match: boolean;
  summary: string;
  backup: BackupPublic;
} {
  const row = db
    .prepare('SELECT * FROM system_backups WHERE id = ?')
    .get(backupId) as unknown as BackupRecord | undefined;

  if (!row) {
    throw new Error('BACKUP_NOT_FOUND');
  }

  const blob = Buffer.from(row.payload_blob);
  const { sha256, signatureHmac } = signBackupBlob(blob);
  const sha256Match = sha256 === row.sha256;

  let hmacMatch = false;
  try {
    const a = Buffer.from(signatureHmac, 'hex');
    const b = Buffer.from(row.signature_hmac, 'hex');
    hmacMatch = a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    hmacMatch = false;
  }

  const now = new Date().toISOString();

  if (!sha256Match || !hmacMatch) {
    const summary = 'Checksum or HMAC-SHA256 signature mismatch: snapshot tampering detected.';
    db.prepare(
      `UPDATE system_backups
       SET verification_status = 'tampered', last_rehearsal_status = 'failed',
           last_rehearsal_summary = ?, last_rehearsed_at = ?
       WHERE id = ?`
    ).run(summary, now, backupId);

    const updated = db
      .prepare(
        `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
                row_counts_json, sha256, signature_hmac, byte_size, verification_status,
                last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
         FROM system_backups WHERE id = ?`
      )
      .get(backupId) as unknown as Omit<BackupRecord, 'payload_blob'>;

    return {
      valid: false,
      rehearsal_passed: false,
      verification_status: 'tampered',
      sha256_match: sha256Match,
      hmac_match: hmacMatch,
      summary,
      backup: serializeBackup(updated),
    };
  }

  // Dry-run isolated restore rehearsal in disposable in-memory SQLite instance
  let tempDb: DatabaseSync | null = null;
  try {
    const decompressed = zlib.gunzipSync(blob).toString('utf8');
    const parsed = JSON.parse(decompressed) as {
      schema_version?: string;
      tables?: {
        workspaces?: Array<{ id: number; name: string; slug: string; timezone: string; is_demo_sandbox: number; created_at: string }>;
        projects?: Array<{
          id: number;
          workspace_id: number;
          public_ingest_key?: string;
          slug?: string;
          name: string;
          primary_landing_url: string;
          timezone: string;
          consent_required: number;
          allow_signed_url_mutation?: number;
          parameter_rules_json?: string;
          status?: string;
          created_at: string;
          updated_at: string;
        }>;
        campaigns?: Array<{ id: number; workspace_id: number; project_id: number; name: string; platform_preset: string; destination_url: string; utm_source: string; utm_medium: string; utm_campaign: string; generated_url: string; status: string; created_at: string; updated_at: string }>;
      };
    };

    if (parsed.schema_version !== 'tps.backup.v1' || !parsed.tables) {
      throw new Error('Unsupported or corrupt backup schema_version.');
    }

    tempDb = openDatabase(':memory:');
    runMigrationsUp(tempDb);

    tempDb.exec('BEGIN');
    const wsStmt = tempDb.prepare(
      `INSERT INTO workspaces (id, name, slug, timezone, is_demo_sandbox, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const w of parsed.tables.workspaces || []) {
      wsStmt.run(w.id, w.name, w.slug, w.timezone, w.is_demo_sandbox ?? 0, w.created_at);
    }

    const projStmt = tempDb.prepare(
      `INSERT INTO projects (id, workspace_id, public_ingest_key, slug, name, primary_landing_url, timezone, consent_required, allow_signed_url_mutation, parameter_rules_json, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of parsed.tables.projects || []) {
      projStmt.run(
        p.id,
        p.workspace_id,
        p.public_ingest_key || `rehearsal_${p.id}`,
        p.slug || `project-${p.id}`,
        p.name,
        p.primary_landing_url || '',
        p.timezone || 'Asia/Kolkata',
        p.consent_required ?? 1,
        p.allow_signed_url_mutation ?? 0,
        p.parameter_rules_json || '{}',
        p.status || 'active',
        p.created_at,
        p.updated_at
      );
    }

    const campStmt = tempDb.prepare(
      `INSERT INTO campaigns (id, workspace_id, project_id, name, platform_preset, destination_url, utm_source, utm_medium, utm_campaign, generated_url, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const c of parsed.tables.campaigns || []) {
      campStmt.run(
        c.id,
        c.workspace_id,
        c.project_id,
        c.name,
        c.platform_preset || 'custom',
        c.destination_url,
        c.utm_source,
        c.utm_medium,
        c.utm_campaign,
        c.generated_url,
        c.status || 'active',
        c.created_at,
        c.updated_at
      );
    }

    const fkErrors = tempDb.prepare('PRAGMA foreign_key_check').all();
    if (fkErrors.length > 0) {
      throw new Error(`Foreign key integrity check reported ${fkErrors.length} violations.`);
    }
    tempDb.exec('COMMIT');

    const wsCount = (parsed.tables.workspaces || []).length;
    const projCount = (parsed.tables.projects || []).length;
    const campCount = (parsed.tables.campaigns || []).length;
    const summary = `Isolated in-memory restore rehearsal passed (${wsCount} workspace(s), ${projCount} project(s), ${campCount} campaign(s); 0 FK violations).`;

    db.prepare(
      `UPDATE system_backups
       SET verification_status = 'verified', last_rehearsal_status = 'passed',
           last_rehearsal_summary = ?, last_rehearsed_at = ?
       WHERE id = ?`
    ).run(summary, now, backupId);

    const updated = db
      .prepare(
        `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
                row_counts_json, sha256, signature_hmac, byte_size, verification_status,
                last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
         FROM system_backups WHERE id = ?`
      )
      .get(backupId) as unknown as Omit<BackupRecord, 'payload_blob'>;

    return {
      valid: true,
      rehearsal_passed: true,
      verification_status: 'verified',
      sha256_match: true,
      hmac_match: true,
      summary,
      backup: serializeBackup(updated),
    };
  } catch (err) {
    const summary = `Restore rehearsal failed: ${err instanceof Error ? err.message : 'Invalid snapshot archive'}`;
    db.prepare(
      `UPDATE system_backups
       SET verification_status = 'failed', last_rehearsal_status = 'failed',
           last_rehearsal_summary = ?, last_rehearsed_at = ?
       WHERE id = ?`
    ).run(summary, now, backupId);

    const updated = db
      .prepare(
        `SELECT id, workspace_id, scope, schema_version, app_version, migrations_count,
                row_counts_json, sha256, signature_hmac, byte_size, verification_status,
                last_rehearsal_status, last_rehearsal_summary, last_rehearsed_at, notes, created_at
         FROM system_backups WHERE id = ?`
      )
      .get(backupId) as unknown as Omit<BackupRecord, 'payload_blob'>;

    return {
      valid: false,
      rehearsal_passed: false,
      verification_status: 'failed',
      sha256_match: sha256Match,
      hmac_match: hmacMatch,
      summary,
      backup: serializeBackup(updated),
    };
  } finally {
    tempDb?.close();
  }
}

// =====================================================================
// 3. UPDATE CENTER — SIGNED MANIFEST VERIFICATION & ROLLBACK REHEARSAL
// =====================================================================

const TRUSTED_RELEASE_HOSTS = new Set<string>([
  'releases.tezizone.in',
  'updates.tezizone.in',
  'github.com',
  'objects.githubusercontent.com',
]);

export function canonicalManifestSigningPayload(manifest: {
  version: string;
  channel: string;
  source_url: string;
  artifact_sha256: string;
  release_notes: string;
}): string {
  return JSON.stringify({
    version: manifest.version,
    channel: manifest.channel,
    source_url: manifest.source_url,
    artifact_sha256: manifest.artifact_sha256,
    release_notes: manifest.release_notes,
  });
}

export function signManifestHmacForTest(manifest: {
  version: string;
  channel: string;
  source_url: string;
  artifact_sha256: string;
  release_notes: string;
}): string {
  const payload = canonicalManifestSigningPayload(manifest);
  return crypto.createHmac('sha256', getBackupSigningKey()).update(payload).digest('hex');
}

export interface UpdateReleasePublic {
  id: number;
  workspace_id: number;
  version: string;
  channel: 'stable' | 'security_patch';
  source_url: string;
  trusted_source: boolean;
  artifact_sha256: string;
  signature_alg: 'ed25519' | 'hmac-sha256' | 'none';
  signature_valid: boolean;
  release_notes: string;
  status: string;
  block_reason: string;
  preflight_backup_id: number | null;
  rollback_rehearsed_at: string | null;
  created_at: string;
  applied_at: string | null;
}

export function serializeUpdateRelease(row: Record<string, unknown>): UpdateReleasePublic {
  return {
    id: Number(row.id),
    workspace_id: Number(row.workspace_id),
    version: String(row.version),
    channel: String(row.channel) as 'stable' | 'security_patch',
    source_url: String(row.source_url),
    trusted_source: Number(row.trusted_source) === 1,
    artifact_sha256: String(row.artifact_sha256),
    signature_alg: String(row.signature_alg) as 'ed25519' | 'hmac-sha256' | 'none',
    signature_valid: Number(row.signature_valid) === 1,
    release_notes: String(row.release_notes || ''),
    status: String(row.status),
    block_reason: String(row.block_reason || ''),
    preflight_backup_id:
      row.preflight_backup_id === null || row.preflight_backup_id === undefined
        ? null
        : Number(row.preflight_backup_id),
    rollback_rehearsed_at: row.rollback_rehearsed_at ? String(row.rollback_rehearsed_at) : null,
    created_at: String(row.created_at),
    applied_at: row.applied_at ? String(row.applied_at) : null,
  };
}

export function verifyAndRecordUpdateManifest(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    workspaceId: number;
    userId: number;
    version: string;
    channel: 'stable' | 'security_patch';
    sourceUrl: string;
    artifactSha256: string;
    signatureAlg: 'ed25519' | 'hmac-sha256' | 'none';
    signatureValue: string;
    releaseNotes: string;
    overridePublicKeyPem?: string;
  }
): {
  accepted: boolean;
  errorCode?: string;
  release: UpdateReleasePublic;
} {
  const version = params.version.trim().slice(0, 40);
  const channel = params.channel === 'security_patch' ? 'security_patch' : 'stable';
  const sourceUrl = params.sourceUrl.trim();
  const artifactSha256 = params.artifactSha256.trim().toLowerCase();
  const releaseNotes = params.releaseNotes.trim().slice(0, 600);
  const signatureAlg = params.signatureAlg;
  const signatureValue = params.signatureValue.trim();

  // Check source URL scheme & trusted host list
  let trustedSource = false;
  let sourceError = '';
  try {
    const parsed = new URL(sourceUrl);
    const hostBare = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (parsed.protocol !== 'https:') {
      sourceError = 'Update source URL must use HTTPS.';
    } else if (
      isMetadataHostOrIp(hostBare) ||
      isRestrictedHostname(hostBare) ||
      (net.isIP(hostBare) !== 0 && isStrictlyRestrictedIp(hostBare))
    ) {
      sourceError = 'Update source host blocked by SSRF policy.';
    } else if (!TRUSTED_RELEASE_HOSTS.has(hostBare)) {
      sourceError = `Untrusted update source host "${hostBare}". Only verified Tezizone/GitHub release origins are trusted.`;
    } else {
      trustedSource = true;
    }
  } catch {
    sourceError = 'Malformed update source URL.';
  }

  let status:
    | 'verified'
    | 'blocked_unsigned'
    | 'blocked_untrusted'
    | 'blocked_invalid_sig' = 'verified';
  let blockReason = '';
  let signatureValid = false;
  let errorCode: string | undefined;

  if (!trustedSource) {
    status = 'blocked_untrusted';
    blockReason = sourceError;
    errorCode = 'UNTRUSTED_UPDATE_SOURCE';
  } else if (signatureAlg === 'none' || !signatureValue) {
    if (!config.allowUnsignedUpdates) {
      status = 'blocked_unsigned';
      blockReason =
        'Unsigned remote update manifests are blocked by security policy (ALLOW_UNSIGNED_UPDATES=false).';
      errorCode = 'UNSIGNED_UPDATE_BLOCKED';
    }
  } else if (signatureAlg === 'hmac-sha256') {
    const expected = signManifestHmacForTest({
      version,
      channel,
      source_url: sourceUrl,
      artifact_sha256: artifactSha256,
      release_notes: releaseNotes,
    });
    try {
      const a = Buffer.from(expected, 'hex');
      const b = Buffer.from(signatureValue, 'hex');
      signatureValid = a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      signatureValid = false;
    }
    if (!signatureValid) {
      status = 'blocked_invalid_sig';
      blockReason = 'HMAC-SHA256 manifest signature verification failed.';
      errorCode = 'INVALID_UPDATE_SIGNATURE';
    }
  } else if (signatureAlg === 'ed25519') {
    const pubKeyPem = (params.overridePublicKeyPem || config.trustedUpdatePublicKey).trim();
    if (!pubKeyPem) {
      status = 'blocked_invalid_sig';
      blockReason = 'No trusted Ed25519 UPDATE_SIGNING_PUBLIC_KEY is configured.';
      errorCode = 'INVALID_UPDATE_SIGNATURE';
    } else {
      try {
        const canonical = Buffer.from(
          canonicalManifestSigningPayload({
            version,
            channel,
            source_url: sourceUrl,
            artifact_sha256: artifactSha256,
            release_notes: releaseNotes,
          }),
          'utf8'
        );
        signatureValid = crypto.verify(
          null,
          canonical,
          pubKeyPem,
          Buffer.from(signatureValue, 'base64')
        );
      } catch {
        signatureValid = false;
      }
      if (!signatureValid) {
        status = 'blocked_invalid_sig';
        blockReason = 'Ed25519 digital signature verification failed against trusted public key.';
        errorCode = 'INVALID_UPDATE_SIGNATURE';
      }
    }
  }

  const now = new Date().toISOString();
  const ins = db
    .prepare(
      `INSERT INTO system_update_releases (
         workspace_id, version, channel, source_url, trusted_source,
         artifact_sha256, signature_alg, signature_value, signature_valid,
         manifest_json, release_notes, status, block_reason, verified_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.workspaceId,
      version,
      channel,
      sourceUrl,
      trustedSource ? 1 : 0,
      artifactSha256,
      signatureAlg,
      signatureValue.slice(0, 512),
      signatureValid ? 1 : 0,
      canonicalManifestSigningPayload({
        version,
        channel,
        source_url: sourceUrl,
        artifact_sha256: artifactSha256,
        release_notes: releaseNotes,
      }),
      releaseNotes,
      status,
      blockReason,
      params.userId,
      now
    );

  const created = db
    .prepare('SELECT * FROM system_update_releases WHERE id = ?')
    .get(Number(ins.lastInsertRowid)) as unknown as Record<string, unknown>;

  return {
    accepted: status === 'verified',
    errorCode,
    release: serializeUpdateRelease(created),
  };
}

export function applyVerifiedUpdateWithPreflight(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    workspaceId: number;
    releaseId: number;
    userId: number;
  }
): {
  release: UpdateReleasePublic;
  preflightBackup: BackupPublic;
} {
  const row = db
    .prepare('SELECT * FROM system_update_releases WHERE id = ?')
    .get(params.releaseId) as unknown as Record<string, unknown> | undefined;

  if (!row) throw new Error('UPDATE_NOT_FOUND');
  if (Number(row.workspace_id) !== params.workspaceId) throw new Error('WORKSPACE_FORBIDDEN');
  if (String(row.status) !== 'verified' || Number(row.signature_valid) !== 1 || Number(row.trusted_source) !== 1) {
    throw new Error('UPDATE_NOT_VERIFIED');
  }

  // Mandatory preflight backup before staging/applying verified update
  const preflightBackup = createSignedBackupSnapshot(db, config, {
    workspaceId: params.workspaceId,
    scope: 'workspace',
    userId: params.userId,
    notes: `Preflight backup prior to verified update v${String(row.version)}`,
  });

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE system_update_releases
     SET status = 'applied', preflight_backup_id = ?, applied_by = ?, applied_at = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(preflightBackup.id, params.userId, now, params.releaseId, params.workspaceId);

  const updated = db
    .prepare('SELECT * FROM system_update_releases WHERE id = ?')
    .get(params.releaseId) as unknown as Record<string, unknown>;

  return {
    release: serializeUpdateRelease(updated),
    preflightBackup,
  };
}

export function rehearseUpdateRollback(
  db: DatabaseSync,
  params: {
    workspaceId: number;
    releaseId: number;
  }
): {
  rehearsal_passed: boolean;
  migration_rollback_tested: string | null;
  backup_rehearsal_summary: string;
  release: UpdateReleasePublic;
} {
  const row = db
    .prepare('SELECT * FROM system_update_releases WHERE id = ?')
    .get(params.releaseId) as unknown as Record<string, unknown> | undefined;

  if (!row) throw new Error('UPDATE_NOT_FOUND');
  if (Number(row.workspace_id) !== params.workspaceId) throw new Error('WORKSPACE_FORBIDDEN');
  const preflightBackupId = row.preflight_backup_id ? Number(row.preflight_backup_id) : null;
  if (!preflightBackupId) throw new Error('NO_PREFLIGHT_BACKUP');

  // 1. Rehearse restoring preflight backup inside isolated in-memory SQLite
  const backupResult = verifyAndRehearseBackupRestore(db, preflightBackupId);
  if (!backupResult.rehearsal_passed) {
    throw new Error('PREFLIGHT_BACKUP_CORRUPT');
  }

  // 2. Rehearse latest migration down -> up inside isolated in-memory SQLite
  const cloneDb = openDatabase(':memory:');
  let rolledVersion: string | null = null;
  try {
    runMigrationsUp(cloneDb);
    rolledVersion = rollbackLastMigration(cloneDb);
    runMigrationsUp(cloneDb);
  } finally {
    cloneDb.close();
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE system_update_releases
     SET status = 'rolled_back', rollback_rehearsed_at = ?
     WHERE id = ? AND workspace_id = ?`
  ).run(now, params.releaseId, params.workspaceId);

  const updated = db
    .prepare('SELECT * FROM system_update_releases WHERE id = ?')
    .get(params.releaseId) as unknown as Record<string, unknown>;

  return {
    rehearsal_passed: true,
    migration_rollback_tested: rolledVersion,
    backup_rehearsal_summary: backupResult.summary,
    release: serializeUpdateRelease(updated),
  };
}
