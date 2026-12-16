import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  assertWorkspaceAccess,
  extractClientIp,
  requireAuth,
  requireRole,
  type AuthenticatedSession,
} from '../../auth/policies.ts';
import {
  generateSecureToken,
  hashPassword,
  sha256Hex,
} from '../../auth/crypto.ts';
import {
  recordAuditLog,
  VALID_ROLES,
  type WorkspaceRole,
} from '../../db/auditAndDemo.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'workspace';
}

export function createWorkspacesRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();

  // All workspace endpoints require verified authentication + CSRF on mutations
  router.use(requireAuth(db, config));

  // GET /api/v1/workspaces — list workspaces authorized for current user
  router.get('/', (_req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const rows = db
      .prepare(
        `SELECT w.id, w.slug, w.name, w.timezone, w.is_demo_sandbox, w.created_at, m.role
         FROM workspaces w
         JOIN workspace_memberships m ON m.workspace_id = w.id
         WHERE m.user_id = ?
           AND (? = 0 OR w.is_demo_sandbox = 1)
         ORDER BY w.id ASC`
      )
      .all(auth.userId, auth.isDemoAccount ? 1 : 0) as Array<{
      id: number;
      slug: string;
      name: string;
      timezone: string;
      is_demo_sandbox: number;
      created_at: string;
      role: WorkspaceRole;
    }>;

    return sendApiSuccess(
      res,
      rows.map((r) => ({ ...r, is_demo_sandbox: r.is_demo_sandbox === 1 }))
    );
  });

  // POST /api/v1/workspaces — create additional workspace (forbidden for demo accounts)
  router.post(
    '/',
    requireRole(db, ['owner_admin'], { forbidDemo: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      const body = (req.body || {}) as Record<string, unknown>;
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      const timezone =
        typeof body.timezone === 'string' && body.timezone.trim()
          ? body.timezone.trim()
          : config.timezone;

      if (name.length < 2 || name.length > 80) {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'Workspace name must be between 2 and 80 characters.'
        );
      }

      let slug = slugify(name);
      if (db.prepare('SELECT id FROM workspaces WHERE slug = ?').get(slug)) {
        slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      }
      const now = new Date().toISOString();

      let wsId = 0;
      db.exec('BEGIN');
      try {
        const wsRes = db
          .prepare(
            `INSERT INTO workspaces (slug, name, timezone, is_demo_sandbox, created_at)
             VALUES (?, ?, ?, 0, ?)`
          )
          .run(slug, name, timezone, now);
        wsId = Number(wsRes.lastInsertRowid);

        db.prepare(
          `INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
           VALUES (?, ?, 'owner_admin', ?)`
        ).run(wsId, auth.userId, now);

        recordAuditLog(db, {
          workspaceId: wsId,
          actorUserId: auth.userId,
          action: 'workspace.created',
          targetType: 'workspace',
          targetId: wsId,
          ipAddress: extractClientIp(req),
          sanitizedMeta: { name, timezone },
        });
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      return sendApiSuccess(
        res,
        { id: wsId, slug, name, timezone, is_demo_sandbox: false, role: 'owner_admin' },
        201
      );
    }
  );

  // POST /api/v1/workspaces/:id/switch — switch active workspace with session rotation
  router.post('/:id/switch', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace ID.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(
        res,
        403,
        'WORKSPACE_FORBIDDEN',
        'You do not have access to this workspace.'
      );
    }

    const now = new Date();
    const newToken = generateSecureToken(32);
    const newCsrf = generateSecureToken(24);
    const expiresAt = auth.expiresAt;

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(
        now.toISOString(),
        auth.sessionId
      );
      db.prepare(
        `INSERT INTO sessions (
           token_hash, csrf_token, user_id, active_workspace_id,
           remember_me, mfa_verified, mfa_required,
           user_agent, ip_address, expires_at, rotated_from_id, created_at
         ) VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        sha256Hex(newToken),
        newCsrf,
        auth.userId,
        workspaceId,
        auth.mfaVerified ? 1 : 0,
        auth.mfaRequired ? 1 : 0,
        String(req.header('user-agent') || '').slice(0, 180),
        extractClientIp(req),
        expiresAt,
        auth.sessionId,
        now.toISOString()
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'workspace.switched',
      targetType: 'workspace',
      targetId: workspaceId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, {
      active_workspace_id: workspaceId,
      role: access.role,
      session_token: newToken,
      csrf_token: newCsrf,
    });
  });

  // PATCH /api/v1/workspaces/:id/settings — owner_admin only, blocked for demo sandbox
  router.patch('/:id/settings', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace ID.');
    }

    if (auth.isDemoAccount) {
      return sendApiError(
        res,
        403,
        'DEMO_SANDBOX_RESTRICTED',
        'Demo accounts cannot modify system or workspace settings.'
      );
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin') {
      return sendApiError(res, 403, 'FORBIDDEN', 'Only owners/admins can update workspace settings.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const timezone = typeof body.timezone === 'string' ? body.timezone.trim() : '';

    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Workspace name must be 2–80 characters.');
    }
    if (!timezone || timezone.length > 64) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid timezone is required.');
    }

    // Validate timezone via Intl
    try {
      Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported IANA timezone identifier.');
    }

    db.prepare('UPDATE workspaces SET name = ?, timezone = ? WHERE id = ?').run(
      name,
      timezone,
      workspaceId
    );

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'workspace.settings_updated',
      targetType: 'workspace',
      targetId: workspaceId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name, timezone },
    });

    return sendApiSuccess(res, { id: workspaceId, name, timezone });
  });

  // GET /api/v1/workspaces/:id/members
  router.get('/:id/members', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace ID.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const members = db
      .prepare(
        `SELECT u.id, u.username, u.email, u.full_name, u.mfa_enabled, u.is_demo_account, m.role, m.created_at
         FROM workspace_memberships m
         JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ?
         ORDER BY m.id ASC`
      )
      .all(workspaceId) as Array<{
      id: number;
      username: string;
      email: string;
      full_name: string;
      mfa_enabled: number;
      is_demo_account: number;
      role: WorkspaceRole;
      created_at: string;
    }>;

    return sendApiSuccess(
      res,
      members.map((m) => ({
        ...m,
        mfa_enabled: m.mfa_enabled === 1,
        is_demo_account: m.is_demo_account === 1,
      }))
    );
  });

  // POST /api/v1/workspaces/:id/members — owner_admin creates/adds a member
  router.post('/:id/members', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace ID.');
    }

    if (auth.isDemoAccount) {
      return sendApiError(
        res,
        403,
        'DEMO_SANDBOX_RESTRICTED',
        'Demo accounts cannot create or invite real workspace members.'
      );
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin') {
      return sendApiError(res, 403, 'FORBIDDEN', 'Only owners/admins can add workspace members.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const role = typeof body.role === 'string' ? (body.role as WorkspaceRole) : 'read_only';

    if (!VALID_ROLES.includes(role)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace role.');
    }
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username) || username.toLowerCase() === 'demo') {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid or reserved username.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid email is required.');
    }
    if (fullName.length < 2 || fullName.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Full name must be 2–80 characters.');
    }
    if (password.length < 10) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Initial password must be at least 10 characters long.'
      );
    }

    const now = new Date().toISOString();
    let newUserId = 0;

    db.exec('BEGIN');
    try {
      const existing = db
        .prepare('SELECT id, is_demo_account FROM users WHERE username = ? OR LOWER(email) = LOWER(?)')
        .get(username, email) as { id: number; is_demo_account: number } | undefined;

      if (existing) {
        if (existing.is_demo_account === 1) {
          db.exec('ROLLBACK');
          return sendApiError(res, 403, 'DEMO_SANDBOX_RESTRICTED', 'Demo account cannot join real workspaces.');
        }
        newUserId = existing.id;
      } else {
        const uRes = db
          .prepare(
            `INSERT INTO users (username, email, full_name, password_hash, mfa_enabled, is_demo_account, created_at, updated_at)
             VALUES (?, ?, ?, ?, 0, 0, ?, ?)`
          )
          .run(username, email, fullName, hashPassword(password), now, now);
        newUserId = Number(uRes.lastInsertRowid);
      }

      db.prepare(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
         VALUES (?, ?, ?, ?)`
      ).run(workspaceId, newUserId, role, now);

      recordAuditLog(db, {
        workspaceId,
        actorUserId: auth.userId,
        action: 'workspace.member_added',
        targetType: 'user',
        targetId: newUserId,
        ipAddress: extractClientIp(req),
        sanitizedMeta: { username, role },
      });

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return sendApiError(
        res,
        409,
        'MEMBER_CONFLICT',
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'User is already a member of this workspace.'
          : 'Could not add workspace member.'
      );
    }

    return sendApiSuccess(
      res,
      { id: newUserId, username, email, full_name: fullName, role },
      201
    );
  });

  // PATCH /api/v1/workspaces/:id/members/:userId — update member role
  router.patch('/:id/members/:userId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    const targetUserId = Number(req.params.userId);
    if (
      !Number.isInteger(workspaceId) ||
      workspaceId <= 0 ||
      !Number.isInteger(targetUserId) ||
      targetUserId <= 0
    ) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace or user ID.');
    }

    if (auth.isDemoAccount) {
      return sendApiError(res, 403, 'DEMO_SANDBOX_RESTRICTED', 'Demo accounts cannot alter roles.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin') {
      return sendApiError(res, 403, 'FORBIDDEN', 'Only owners/admins can update member roles.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const role = typeof body.role === 'string' ? (body.role as WorkspaceRole) : null;
    if (!role || !VALID_ROLES.includes(role)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid role.');
    }

    // Prevent demoting the last owner_admin in a workspace
    const currentMember = db
      .prepare('SELECT role FROM workspace_memberships WHERE workspace_id = ? AND user_id = ?')
      .get(workspaceId, targetUserId) as { role: WorkspaceRole } | undefined;

    if (!currentMember) {
      return sendApiError(res, 404, 'MEMBER_NOT_FOUND', 'Workspace member not found.');
    }

    if (currentMember.role === 'owner_admin' && role !== 'owner_admin') {
      const ownerCount = db
        .prepare(
          "SELECT COUNT(*) AS cnt FROM workspace_memberships WHERE workspace_id = ? AND role = 'owner_admin'"
        )
        .get(workspaceId) as { cnt: number };
      if (ownerCount.cnt <= 1) {
        return sendApiError(
          res,
          409,
          'LAST_OWNER_PROTECTED',
          'A workspace must retain at least one owner/admin.'
        );
      }
    }

    db.prepare(
      'UPDATE workspace_memberships SET role = ? WHERE workspace_id = ? AND user_id = ?'
    ).run(role, workspaceId, targetUserId);

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'workspace.member_role_updated',
      targetType: 'user',
      targetId: targetUserId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { previous_role: currentMember.role, new_role: role },
    });

    return sendApiSuccess(res, { workspace_id: workspaceId, user_id: targetUserId, role });
  });

  // GET /api/v1/workspaces/:id/audit-logs — workspace-scoped audit trail
  router.get('/:id/audit-logs', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.params.id);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace ID.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (!['owner_admin', 'analyst'].includes(access.role)) {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Audit logs require owner/admin or analyst permissions.'
      );
    }

    const limitRaw = Number(req.query.limit || 50);
    const limit = Math.min(100, Math.max(1, Number.isFinite(limitRaw) ? Math.floor(limitRaw) : 50));

    const logs = db
      .prepare(
        `SELECT a.id, a.action, a.target_type, a.target_id, a.ip_address, a.sanitized_meta, a.created_at,
                u.username AS actor_username
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE a.workspace_id = ?
         ORDER BY a.id DESC
         LIMIT ?`
      )
      .all(workspaceId, limit) as Array<{
      id: number;
      action: string;
      target_type: string;
      target_id: string | null;
      ip_address: string;
      sanitized_meta: string;
      created_at: string;
      actor_username: string | null;
    }>;

    return sendApiSuccess(
      res,
      logs.map((l) => ({
        id: l.id,
        action: l.action,
        target_type: l.target_type,
        target_id: l.target_id,
        actor_username: l.actor_username || 'system',
        ip_address: l.ip_address,
        meta: JSON.parse(l.sanitized_meta || '{}'),
        created_at: l.created_at,
      }))
    );
  });

  return router;
}
