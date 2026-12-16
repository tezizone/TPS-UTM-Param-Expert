import type { DatabaseSync } from 'node:sqlite';
import { hashPassword } from '../auth/crypto.ts';
import type { SafeRuntimeConfig } from '../config/env.ts';

export type WorkspaceRole = 'owner_admin' | 'analyst' | 'developer_tester' | 'read_only';

export const VALID_ROLES: readonly WorkspaceRole[] = [
  'owner_admin',
  'analyst',
  'developer_tester',
  'read_only',
];

export interface AuditEntryInput {
  workspaceId: number | null;
  actorUserId: number | null;
  action: string;
  targetType: string;
  targetId?: string | number | null;
  ipAddress?: string;
  sanitizedMeta?: Record<string, unknown>;
}

const REDACTED_KEYS = new Set([
  'password',
  'password_hash',
  'token',
  'secret',
  'api_key',
  'authorization',
  'mfa_secret',
  'recovery_codes',
]);

export function sanitizeAuditMeta(
  meta: Record<string, unknown> = {}
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      safe[key] = '[REDACTED]';
    } else if (typeof value === 'string' && value.length > 240) {
      safe[key] = `${value.slice(0, 237)}...`;
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

export function recordAuditLog(db: DatabaseSync, entry: AuditEntryInput): void {
  const safeMeta = JSON.stringify(sanitizeAuditMeta(entry.sanitizedMeta));
  db.prepare(
    `INSERT INTO audit_logs (workspace_id, actor_user_id, action, target_type, target_id, ip_address, sanitized_meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.workspaceId,
    entry.actorUserId,
    entry.action,
    entry.targetType,
    entry.targetId !== undefined && entry.targetId !== null ? String(entry.targetId) : null,
    entry.ipAddress || '',
    safeMeta,
    new Date().toISOString()
  );
}

/**
 * Seeds the isolated non-production Demo/Demo sandbox ONLY when explicitly enabled
 * and NEVER when APP_ENV === 'production'.
 */
export function ensureDemoSandboxFixture(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): void {
  if (config.profile === 'production' || !config.demoProfileEnabled) {
    return;
  }

  const now = new Date().toISOString();
  let demoWs = db
    .prepare('SELECT id FROM workspaces WHERE slug = ? AND is_demo_sandbox = 1')
    .get('demo-sandbox') as { id: number } | undefined;

  if (!demoWs) {
    const res = db
      .prepare(
        `INSERT INTO workspaces (slug, name, timezone, is_demo_sandbox, created_at)
         VALUES (?, ?, ?, 1, ?)`
      )
      .run('demo-sandbox', 'Demo Sandbox Workspace', config.timezone, now);
    demoWs = { id: Number(res.lastInsertRowid) };
  }

  // Case-sensitive Demo / Demo fixture (hashed via scrypt)
  let demoUser = db
    .prepare('SELECT id FROM users WHERE username = ? AND is_demo_account = 1')
    .get('Demo') as { id: number } | undefined;

  if (!demoUser) {
    const res = db
      .prepare(
        `INSERT INTO users (username, email, full_name, password_hash, mfa_enabled, is_demo_account, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, 1, ?, ?)`
      )
      .run('Demo', 'demo@sandbox.local', 'Demo Sandbox User', hashPassword('Demo'), now, now);
    demoUser = { id: Number(res.lastInsertRowid) };
  }

  db.prepare(
    `INSERT OR IGNORE INTO workspace_memberships (workspace_id, user_id, role, created_at)
     VALUES (?, ?, 'owner_admin', ?)`
  ).run(demoWs.id, demoUser.id, now);
}
