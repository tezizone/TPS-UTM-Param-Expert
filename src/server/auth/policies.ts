import type { DatabaseSync } from 'node:sqlite';
import type { Request, Response, NextFunction } from 'express';
import { sha256Hex } from './crypto.ts';
import type { SafeRuntimeConfig } from '../config/env.ts';
import { sendApiError } from '../api/v1/errors.ts';
import { recordAuditLog, type WorkspaceRole } from '../db/auditAndDemo.ts';

export interface AuthenticatedSession {
  sessionId: number;
  userId: number;
  username: string;
  email: string;
  fullName: string;
  isDemoAccount: boolean;
  mfaEnabled: boolean;
  mfaVerified: boolean;
  mfaRequired: boolean;
  activeWorkspaceId: number;
  activeWorkspaceName: string;
  activeWorkspaceSlug: string;
  activeWorkspaceTimezone: string;
  activeWorkspaceIsDemo: boolean;
  role: WorkspaceRole;
  csrfToken: string;
  expiresAt: string;
}

// Simple in-memory sliding-window rate limiter per route bucket + key
export class RateLimiter {
  private buckets = new Map<string, number[]>();

  check(key: string, maxRequests: number, windowMs: number): {
    allowed: boolean;
    retryAfterSec: number;
  } {
    const now = Date.now();
    const cutoff = now - windowMs;
    const timestamps = (this.buckets.get(key) || []).filter((t) => t > cutoff);

    if (timestamps.length >= maxRequests) {
      const oldest = timestamps[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, timestamps);
      return { allowed: false, retryAfterSec };
    }

    timestamps.push(now);
    this.buckets.set(key, timestamps);
    return { allowed: true, retryAfterSec: 0 };
  }
}

export function extractClientIp(req: Request): string {
  const fwd = req.header('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim();
  return req.socket.remoteAddress || '127.0.0.1';
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.header('authorization');
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length >= 16 ? token : null;
}

export function loadAuthenticatedSession(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  req: Request
): AuthenticatedSession | null {
  const rawToken = extractBearerToken(req);
  if (!rawToken) return null;

  const tokenHash = sha256Hex(rawToken);
  const nowIso = new Date().toISOString();

  const row = db
    .prepare(
      `SELECT
         s.id AS session_id,
         s.csrf_token,
         s.active_workspace_id,
         s.mfa_verified,
         s.mfa_required,
         s.expires_at,
         s.revoked_at,
         u.id AS user_id,
         u.username,
         u.email,
         u.full_name,
         u.mfa_enabled,
         u.is_demo_account,
         w.name AS workspace_name,
         w.slug AS workspace_slug,
         w.timezone AS workspace_timezone,
         w.is_demo_sandbox,
         m.role
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       JOIN workspaces w ON w.id = s.active_workspace_id
       JOIN workspace_memberships m ON m.workspace_id = w.id AND m.user_id = u.id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as
    | {
        session_id: number;
        csrf_token: string;
        active_workspace_id: number;
        mfa_verified: number;
        mfa_required: number;
        expires_at: string;
        revoked_at: string | null;
        user_id: number;
        username: string;
        email: string;
        full_name: string;
        mfa_enabled: number;
        is_demo_account: number;
        workspace_name: string;
        workspace_slug: string;
        workspace_timezone: string;
        is_demo_sandbox: number;
        role: WorkspaceRole;
      }
    | undefined;

  if (!row) return null;
  if (row.revoked_at !== null) return null;
  if (row.expires_at <= nowIso) return null;

  // Hard defense-in-depth: block demo sessions in production or when disabled
  if (
    (row.is_demo_account === 1 || row.is_demo_sandbox === 1) &&
    (config.profile === 'production' || !config.demoProfileEnabled)
  ) {
    return null;
  }

  // Hard defense-in-depth: demo accounts may NEVER operate outside a demo sandbox workspace
  if (row.is_demo_account === 1 && row.is_demo_sandbox !== 1) {
    return null;
  }

  return {
    sessionId: row.session_id,
    userId: row.user_id,
    username: row.username,
    email: row.email,
    fullName: row.full_name,
    isDemoAccount: row.is_demo_account === 1,
    mfaEnabled: row.mfa_enabled === 1,
    mfaVerified: row.mfa_verified === 1,
    mfaRequired: row.mfa_required === 1,
    activeWorkspaceId: row.active_workspace_id,
    activeWorkspaceName: row.workspace_name,
    activeWorkspaceSlug: row.workspace_slug,
    activeWorkspaceTimezone: row.workspace_timezone,
    activeWorkspaceIsDemo: row.is_demo_sandbox === 1,
    role: row.role,
    csrfToken: row.csrf_token,
    expiresAt: row.expires_at,
  };
}

export function requireAuth(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  options: { allowPendingMfa?: boolean; requireCsrf?: boolean } = {}
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = loadAuthenticatedSession(db, config, req);
    if (!auth) {
      sendApiError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    if (!options.allowPendingMfa && auth.mfaRequired && !auth.mfaVerified) {
      sendApiError(
        res,
        403,
        'MFA_REQUIRED',
        'Multi-factor authentication verification is required for this session.'
      );
      return;
    }

    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
    if (isMutating && options.requireCsrf !== false) {
      const providedCsrf = req.header('x-csrf-token');
      if (!providedCsrf || providedCsrf !== auth.csrfToken) {
        recordAuditLog(db, {
          workspaceId: auth.activeWorkspaceId,
          actorUserId: auth.userId,
          action: 'auth.csrf.rejected',
          targetType: 'http_request',
          targetId: req.path,
          ipAddress: extractClientIp(req),
        });
        sendApiError(res, 403, 'CSRF_INVALID', 'Missing or invalid CSRF token.');
        return;
      }
    }

    res.locals.auth = auth;
    next();
  };
}

export function requireRole(
  db: DatabaseSync,
  allowedRoles: readonly WorkspaceRole[],
  options: { forbidDemo?: boolean } = {}
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const auth = res.locals.auth as AuthenticatedSession | undefined;
    if (!auth) {
      sendApiError(res, 401, 'UNAUTHENTICATED', 'Authentication is required.');
      return;
    }

    if (options.forbidDemo && auth.isDemoAccount) {
      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'authz.demo_restricted',
        targetType: 'route',
        targetId: req.path,
        ipAddress: extractClientIp(req),
      });
      sendApiError(
        res,
        403,
        'DEMO_SANDBOX_RESTRICTED',
        'Demo sandbox accounts cannot access production system settings or external credentials.'
      );
      return;
    }

    if (!allowedRoles.includes(auth.role)) {
      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'authz.role_denied',
        targetType: 'route',
        targetId: req.path,
        ipAddress: extractClientIp(req),
        sanitizedMeta: { role: auth.role, required: allowedRoles },
      });
      sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Your workspace role does not permit this action.'
      );
      return;
    }

    next();
  };
}

export function assertWorkspaceAccess(
  db: DatabaseSync,
  auth: AuthenticatedSession,
  targetWorkspaceId: number,
  req: Request
): { allowed: true; role: WorkspaceRole } | { allowed: false } {
  // Demo accounts are strictly isolated to their demo sandbox workspace
  if (auth.isDemoAccount && targetWorkspaceId !== auth.activeWorkspaceId) {
    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'authz.cross_workspace_denied',
      targetType: 'workspace',
      targetId: targetWorkspaceId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { reason: 'demo_isolation' },
    });
    return { allowed: false };
  }

  const membership = db
    .prepare(
      `SELECT m.role, w.is_demo_sandbox
       FROM workspace_memberships m
       JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.workspace_id = ? AND m.user_id = ?`
    )
    .get(targetWorkspaceId, auth.userId) as
    | { role: WorkspaceRole; is_demo_sandbox: number }
    | undefined;

  if (!membership) {
    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'authz.cross_workspace_denied',
      targetType: 'workspace',
      targetId: targetWorkspaceId,
      ipAddress: extractClientIp(req),
    });
    return { allowed: false };
  }

  if (auth.isDemoAccount && membership.is_demo_sandbox !== 1) {
    return { allowed: false };
  }

  return { allowed: true, role: membership.role };
}

export interface MfaAllowedMethods {
  totp: boolean;
  email: boolean;
  phone: boolean;
  recovery_codes: boolean;
}

export const DEFAULT_MFA_ALLOWED_METHODS: MfaAllowedMethods = {
  totp: true,
  email: true,
  phone: true,
  recovery_codes: true,
};

export function getMfaAllowedMethods(db: DatabaseSync): MfaAllowedMethods {
  try {
    const row = db
      .prepare('SELECT value FROM system_settings WHERE key = ?')
      .get('mfa_allowed_methods') as unknown as { value: string } | undefined;
    if (row?.value) {
      const parsed = JSON.parse(row.value) as Partial<MfaAllowedMethods>;
      return {
        totp: typeof parsed.totp === 'boolean' ? parsed.totp : true,
        email: typeof parsed.email === 'boolean' ? parsed.email : true,
        phone: typeof parsed.phone === 'boolean' ? parsed.phone : true,
        recovery_codes:
          typeof parsed.recovery_codes === 'boolean' ? parsed.recovery_codes : true,
      };
    }
  } catch {
    // Fall back to defaults if table/setting not yet initialized
  }
  return { ...DEFAULT_MFA_ALLOWED_METHODS };
}

export function getMfaVerificationPolicy(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): {
  enabled: boolean;
  allowedMethods: MfaAllowedMethods;
  source: 'database' | 'env_default';
  updatedAt: string | null;
} {
  const allowedMethods = getMfaAllowedMethods(db);
  try {
    const row = db
      .prepare('SELECT value, updated_at FROM system_settings WHERE key = ?')
      .get('mfa_verification_enabled') as unknown as
      | { value: string; updated_at: string }
      | undefined;

    if (row) {
      return {
        enabled: row.value === 'true',
        allowedMethods,
        source: 'database',
        updatedAt: row.updated_at,
      };
    }
  } catch {
    // Table may not exist yet during pre-migration checks
  }

  return {
    enabled: config.mfaVerificationEnabled,
    allowedMethods,
    source: 'env_default',
    updatedAt: null,
  };
}

export function isMfaVerificationEnabled(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): boolean {
  return getMfaVerificationPolicy(db, config).enabled;
}

