import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  assertWorkspaceAccess,
  extractClientIp,
  requireAuth,
  type AuthenticatedSession,
} from '../../auth/policies.ts';
import { recordAuditLog } from '../../db/auditAndDemo.ts';
import {
  SMTP_PROVIDER_PRESETS,
  encryptSmtpPassword,
  sanitizeHeaderValue,
  sendOrTestSmtp,
  serializeSmtpProvider,
  validateSmtpHostSyntax,
  type SmtpEncryption,
  type SmtpProviderRecord,
} from '../../settings/smtpService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

const VALID_ENCRYPTIONS = new Set<SmtpEncryption>(['tls', 'starttls', 'none']);
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createSettingsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  const authorizeSettingsScope = (
    req: express.Request,
    res: express.Response,
    requireAdminWrite: boolean
  ): { workspaceId: number; auth: AuthenticatedSession } | null => {
    const auth = res.locals.auth as AuthenticatedSession;
    const rawWs = req.query.workspace_id ?? (req.body as Record<string, unknown>)?.workspace_id;
    const workspaceId = rawWs ? Number(rawWs) : auth.activeWorkspaceId;

    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace_id.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
      return null;
    }

    if (requireAdminWrite) {
      if (auth.isDemoAccount) {
        sendApiError(
          res,
          403,
          'DEMO_SANDBOX_RESTRICTED',
          'Demo sandbox accounts cannot configure or test external SMTP providers.'
        );
        return null;
      }
      if (access.role !== 'owner_admin') {
        sendApiError(
          res,
          403,
          'FORBIDDEN',
          'Only workspace owners/admins can manage SMTP provider configurations.'
        );
        return null;
      }
    }

    return { workspaceId, auth };
  };

  // GET /api/v1/settings/smtp/presets — supported provider presets catalog
  router.get('/smtp/presets', (_req, res) => {
    return sendApiSuccess(res, { presets: SMTP_PROVIDER_PRESETS });
  });

  // GET /api/v1/settings/smtp — list configured SMTP providers for workspace (masked credentials)
  router.get('/smtp', (req, res) => {
    const scope = authorizeSettingsScope(req, res, false);
    if (!scope) return;

    const rows = db
      .prepare(
        `SELECT * FROM smtp_providers
         WHERE workspace_id = ?
         ORDER BY is_default DESC, id ASC`
      )
      .all(scope.workspaceId) as unknown as SmtpProviderRecord[];

    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      providers: rows.map(serializeSmtpProvider),
      presets: SMTP_PROVIDER_PRESETS,
    });
  });

  // POST /api/v1/settings/smtp — add a new SMTP provider configuration
  router.post('/smtp', (req, res) => {
    const scope = authorizeSettingsScope(req, res, true);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const name = sanitizeHeaderValue(String(body.name || ''), 80);
    const preset = sanitizeHeaderValue(String(body.provider_preset || 'custom_smtp'), 40);
    const hostCheck = validateSmtpHostSyntax(String(body.host || ''));
    const port = Number(body.port ?? 587);
    const encryptionRaw = String(body.encryption || 'starttls').toLowerCase() as SmtpEncryption;
    const authRequired = body.auth_required !== false;
    const username = sanitizeHeaderValue(String(body.username || ''), 160);
    const password = typeof body.password === 'string' ? body.password : '';
    const fromEmail = sanitizeHeaderValue(String(body.from_email || ''), 140).toLowerCase();
    const fromName = sanitizeHeaderValue(String(body.from_name || 'TPS-UTM-Param Expert'), 80);
    const replyTo = sanitizeHeaderValue(String(body.reply_to || ''), 140).toLowerCase();
    const enabled = body.enabled !== false;
    let isDefault = body.is_default === true;

    if (name.length < 2) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Provider configuration name must be at least 2 characters.');
    }
    if (!hostCheck.ok) {
      return sendApiError(res, 422, 'INVALID_SMTP_HOST', hostCheck.error || 'Invalid SMTP host.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'SMTP port must be between 1 and 65535.');
    }
    if (!VALID_ENCRYPTIONS.has(encryptionRaw)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Encryption must be tls, starttls, or none.');
    }
    if (!EMAIL_REGEX.test(fromEmail)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid From Email address is required.');
    }
    if (replyTo && !EMAIL_REGEX.test(replyTo)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Reply-To must be a valid email address.');
    }

    const existingCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM smtp_providers WHERE workspace_id = ?')
      .get(scope.workspaceId) as unknown as { cnt: number };
    if (Number(existingCount?.cnt ?? 0) === 0) {
      isDefault = true;
    }

    const { enc, hint } = password ? encryptSmtpPassword(password) : { enc: null, hint: '' };
    const now = new Date().toISOString();

    let createdId = 0;
    db.exec('BEGIN');
    try {
      if (isDefault) {
        db.prepare('UPDATE smtp_providers SET is_default = 0 WHERE workspace_id = ?').run(
          scope.workspaceId
        );
      }
      const ins = db
        .prepare(
          `INSERT INTO smtp_providers (
             workspace_id, name, provider_preset, host, port, encryption, auth_required,
             username, password_enc, password_hint, from_email, from_name, reply_to,
             is_default, enabled, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          scope.workspaceId,
          name,
          preset,
          hostCheck.host,
          port,
          encryptionRaw,
          authRequired ? 1 : 0,
          username,
          enc,
          hint,
          fromEmail,
          fromName,
          replyTo,
          isDefault ? 1 : 0,
          enabled ? 1 : 0,
          scope.auth.userId,
          now,
          now
        );
      createdId = Number(ins.lastInsertRowid);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'settings.smtp.created',
      targetType: 'smtp_provider',
      targetId: createdId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        name,
        provider_preset: preset,
        host: hostCheck.host,
        port,
        encryption: encryptionRaw,
        is_default: isDefault,
      },
    });

    const created = db
      .prepare('SELECT * FROM smtp_providers WHERE id = ?')
      .get(createdId) as unknown as SmtpProviderRecord;

    return sendApiSuccess(res, { provider: serializeSmtpProvider(created) }, 201);
  });

  // PATCH /api/v1/settings/smtp/:id — update existing SMTP provider
  router.patch('/smtp/:id', (req, res) => {
    const scope = authorizeSettingsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid SMTP provider ID.');
    }

    const existing = db
      .prepare('SELECT * FROM smtp_providers WHERE id = ? AND workspace_id = ?')
      .get(id, scope.workspaceId) as unknown as SmtpProviderRecord | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'SMTP_PROVIDER_NOT_FOUND', 'SMTP provider configuration not found.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name =
      typeof body.name === 'string' && body.name.trim().length >= 2
        ? sanitizeHeaderValue(body.name, 80)
        : existing.name;
    const preset =
      typeof body.provider_preset === 'string' && body.provider_preset.trim()
        ? sanitizeHeaderValue(body.provider_preset, 40)
        : existing.provider_preset;

    let host = existing.host;
    if (typeof body.host === 'string') {
      const hostCheck = validateSmtpHostSyntax(body.host);
      if (!hostCheck.ok) {
        return sendApiError(res, 422, 'INVALID_SMTP_HOST', hostCheck.error || 'Invalid SMTP host.');
      }
      host = hostCheck.host;
    }

    const port = body.port !== undefined ? Number(body.port) : existing.port;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'SMTP port must be between 1 and 65535.');
    }

    const encryption =
      typeof body.encryption === 'string'
        ? (body.encryption.toLowerCase() as SmtpEncryption)
        : existing.encryption;
    if (!VALID_ENCRYPTIONS.has(encryption)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Encryption must be tls, starttls, or none.');
    }

    const authRequired =
      typeof body.auth_required === 'boolean'
        ? body.auth_required
          ? 1
          : 0
        : existing.auth_required;
    const username =
      typeof body.username === 'string'
        ? sanitizeHeaderValue(body.username, 160)
        : existing.username;

    let passwordEnc = existing.password_enc;
    let passwordHint = existing.password_hint;
    if (typeof body.password === 'string' && body.password.length > 0) {
      const encrypted = encryptSmtpPassword(body.password);
      passwordEnc = encrypted.enc;
      passwordHint = encrypted.hint;
    }

    const fromEmail =
      typeof body.from_email === 'string'
        ? sanitizeHeaderValue(body.from_email, 140).toLowerCase()
        : existing.from_email;
    if (!EMAIL_REGEX.test(fromEmail)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid From Email address is required.');
    }

    const fromName =
      typeof body.from_name === 'string'
        ? sanitizeHeaderValue(body.from_name, 80)
        : existing.from_name;
    const replyTo =
      typeof body.reply_to === 'string'
        ? sanitizeHeaderValue(body.reply_to, 140).toLowerCase()
        : existing.reply_to;
    if (replyTo && !EMAIL_REGEX.test(replyTo)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Reply-To must be a valid email address.');
    }

    const enabled =
      typeof body.enabled === 'boolean' ? (body.enabled ? 1 : 0) : existing.enabled;
    const isDefault =
      typeof body.is_default === 'boolean' ? (body.is_default ? 1 : 0) : existing.is_default;
    const now = new Date().toISOString();

    db.exec('BEGIN');
    try {
      if (isDefault === 1) {
        db.prepare('UPDATE smtp_providers SET is_default = 0 WHERE workspace_id = ?').run(
          scope.workspaceId
        );
      }
      db.prepare(
        `UPDATE smtp_providers
         SET name = ?, provider_preset = ?, host = ?, port = ?, encryption = ?,
             auth_required = ?, username = ?, password_enc = ?, password_hint = ?,
             from_email = ?, from_name = ?, reply_to = ?, is_default = ?, enabled = ?,
             updated_at = ?
         WHERE id = ? AND workspace_id = ?`
      ).run(
        name,
        preset,
        host,
        port,
        encryption,
        authRequired,
        username,
        passwordEnc,
        passwordHint,
        fromEmail,
        fromName,
        replyTo,
        isDefault,
        enabled,
        now,
        id,
        scope.workspaceId
      );
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'settings.smtp.updated',
      targetType: 'smtp_provider',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name, host, port, enabled: enabled === 1, is_default: isDefault === 1 },
    });

    const updated = db
      .prepare('SELECT * FROM smtp_providers WHERE id = ?')
      .get(id) as unknown as SmtpProviderRecord;

    return sendApiSuccess(res, { provider: serializeSmtpProvider(updated) });
  });

  // POST /api/v1/settings/smtp/:id/default — promote SMTP provider as active workspace default
  router.post('/smtp/:id/default', (req, res) => {
    const scope = authorizeSettingsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    const existing = db
      .prepare('SELECT id, name FROM smtp_providers WHERE id = ? AND workspace_id = ?')
      .get(id, scope.workspaceId) as unknown as { id: number; name: string } | undefined;
    if (!existing) {
      return sendApiError(res, 404, 'SMTP_PROVIDER_NOT_FOUND', 'SMTP provider configuration not found.');
    }

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE smtp_providers SET is_default = 0 WHERE workspace_id = ?').run(
        scope.workspaceId
      );
      db.prepare(
        'UPDATE smtp_providers SET is_default = 1, enabled = 1, updated_at = ? WHERE id = ? AND workspace_id = ?'
      ).run(now, id, scope.workspaceId);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'settings.smtp.default_changed',
      targetType: 'smtp_provider',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name: existing.name },
    });

    const updated = db
      .prepare('SELECT * FROM smtp_providers WHERE id = ?')
      .get(id) as unknown as SmtpProviderRecord;
    return sendApiSuccess(res, { provider: serializeSmtpProvider(updated) });
  });

  // DELETE /api/v1/settings/smtp/:id
  router.delete('/smtp/:id', (req, res) => {
    const scope = authorizeSettingsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    const del = db
      .prepare('DELETE FROM smtp_providers WHERE id = ? AND workspace_id = ?')
      .run(id, scope.workspaceId);
    if (Number(del.changes) === 0) {
      return sendApiError(res, 404, 'SMTP_PROVIDER_NOT_FOUND', 'SMTP provider configuration not found.');
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'settings.smtp.deleted',
      targetType: 'smtp_provider',
      targetId: id,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { deleted: true, id });
  });

  // POST /api/v1/settings/smtp/:id/test — test connection or send test email with strict SSRF protection
  router.post('/smtp/:id/test', async (req, res) => {
    const scope = authorizeSettingsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    const provider = db
      .prepare('SELECT * FROM smtp_providers WHERE id = ? AND workspace_id = ?')
      .get(id, scope.workspaceId) as unknown as SmtpProviderRecord | undefined;
    if (!provider) {
      return sendApiError(res, 404, 'SMTP_PROVIDER_NOT_FOUND', 'SMTP provider configuration not found.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const testRecipient =
      typeof body.test_recipient === 'string' && body.test_recipient.trim()
        ? sanitizeHeaderValue(body.test_recipient, 140).toLowerCase()
        : undefined;
    if (testRecipient && !EMAIL_REGEX.test(testRecipient)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Test recipient must be a valid email address.');
    }

    const result = await sendOrTestSmtp({
      provider,
      testRecipient,
      timeoutMs: 5000,
    });

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE smtp_providers
       SET last_test_status = ?, last_test_message = ?, last_tested_at = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(result.status, result.message, now, now, id, scope.workspaceId);

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'settings.smtp.tested',
      targetType: 'smtp_provider',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { status: result.status, has_recipient: Boolean(testRecipient) },
    });

    return sendApiSuccess(res, {
      ok: result.ok,
      status: result.status,
      message: result.message,
      tested_at: now,
    });
  });

  return router;
}
