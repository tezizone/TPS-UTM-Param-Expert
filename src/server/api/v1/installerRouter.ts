import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import { getAppliedMigrations } from '../../db/database.ts';
import { recordAuditLog } from '../../db/auditAndDemo.ts';
import {
  encryptSecret,
  generateRecoveryCodes,
  generateSecureToken,
  getAppEncryptionKey,
  hashPassword,
  sha256Hex,
} from '../../auth/crypto.ts';
import { buildOtpAuthUri, generateBase32Secret } from '../../auth/totp.ts';
import {
  extractClientIp,
  isMfaVerificationEnabled,
  type RateLimiter,
} from '../../auth/policies.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function slugifyWorkspace(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return base || 'primary-workspace';
}

export function createInstallerRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  limiter: RateLimiter
): express.Router {
  const router = express.Router();

  router.get('/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let dbOk = false;
    let migrationsCount = 0;
    let installed = false;
    let installedAt: string | null = null;

    try {
      db.prepare('SELECT 1 AS ok').get();
      dbOk = true;
      migrationsCount = getAppliedMigrations(db).length;
      const state = db
        .prepare('SELECT installed_at FROM installation_state WHERE id = 1')
        .get() as { installed_at: string } | undefined;
      if (state) {
        installed = true;
        installedAt = state.installed_at;
      }
    } catch {
      dbOk = false;
    }

    return sendApiSuccess(res, {
      installed,
      locked: installed,
      installed_at: installedAt,
      db_ok: dbOk,
      db_engine: 'sqlite (Node 22 built-in; target MySQL/InnoDB on LAMP host)',
      migrations_applied: migrationsCount,
      default_timezone: config.timezone,
      profile: config.profile,
      demo_profile_enabled: config.demoProfileEnabled,
      mfa_verification_enabled: isMfaVerificationEnabled(db, config),
    });
  });

  router.post('/setup', (req, res) => {
    const ip = extractClientIp(req);
    const rate = limiter.check(`installer:${ip}`, 10, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendApiError(
        res,
        429,
        'RATE_LIMITED',
        'Too many setup attempts. Please try again later.'
      );
    }

    // Hard lock check: installer can NEVER be rerun once completed
    const existing = db
      .prepare('SELECT id FROM installation_state WHERE id = 1')
      .get() as { id: number } | undefined;

    if (existing) {
      recordAuditLog(db, {
        workspaceId: null,
        actorUserId: null,
        action: 'installer.rerun_blocked',
        targetType: 'installation',
        ipAddress: ip,
      });
      return sendApiError(
        res,
        403,
        'INSTALLER_LOCKED',
        'Installation is already complete and permanently locked.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const fullName = typeof body.full_name === 'string' ? body.full_name.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const workspaceName =
      typeof body.workspace_name === 'string' ? body.workspace_name.trim() : '';
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim()
        : config.timezone;
    const enableMfaImmediately = body.enable_mfa === true;

    // Input validation
    if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Owner username must be 3–40 characters using letters, numbers, dots, underscores, or hyphens.'
      );
    }
    if (username.toLowerCase() === 'demo') {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Reserved username "Demo" cannot be used as the installation owner account.'
      );
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Please provide a valid owner email address.');
    }
    if (fullName.length < 2 || fullName.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Owner full name must be 2–80 characters.');
    }
    if (password.length < 10) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Owner password must be at least 10 characters long.'
      );
    }
    if (workspaceName.length < 2 || workspaceName.length > 80) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Initial workspace name must be 2–80 characters.'
      );
    }

    const now = new Date().toISOString();
    const encKey = getAppEncryptionKey(process.env.APP_SECRET_KEY);
    const mfaSecret = generateBase32Secret();
    const mfaSecretEnc = encryptSecret(mfaSecret, encKey);
    const recovery = generateRecoveryCodes(8);

    const rawSessionToken = generateSecureToken(32);
    const csrfToken = generateSecureToken(24);
    const expiresAt = new Date(Date.now() + 8 * 60 * 60_000).toISOString();

    let createdWorkspaceId = 0;
    let createdUserId = 0;

    db.exec('BEGIN');
    try {
      // Double-check lock inside transaction
      const lockedInsideTx = db
        .prepare('SELECT id FROM installation_state WHERE id = 1')
        .get();
      if (lockedInsideTx) {
        db.exec('ROLLBACK');
        return sendApiError(
          res,
          403,
          'INSTALLER_LOCKED',
          'Installation is already complete and permanently locked.'
        );
      }

      let slug = slugifyWorkspace(workspaceName);
      if (slug === 'demo-sandbox') slug = 'primary-workspace';
      const slugCollision = db
        .prepare('SELECT id FROM workspaces WHERE slug = ?')
        .get(slug);
      if (slugCollision) {
        slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
      }

      const wsRes = db
        .prepare(
          `INSERT INTO workspaces (slug, name, timezone, is_demo_sandbox, created_at)
           VALUES (?, ?, ?, 0, ?)`
        )
        .run(slug, workspaceName, timezone, now);
      createdWorkspaceId = Number(wsRes.lastInsertRowid);

      const userRes = db
        .prepare(
          `INSERT INTO users (
             username, email, full_name, password_hash,
             mfa_enabled, mfa_secret_enc, mfa_recovery_hashes,
             is_demo_account, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
        )
        .run(
          username,
          email,
          fullName,
          hashPassword(password),
          enableMfaImmediately ? 1 : 0,
          mfaSecretEnc,
          JSON.stringify(recovery.hashes),
          now,
          now
        );
      createdUserId = Number(userRes.lastInsertRowid);

      db.prepare(
        `INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
         VALUES (?, ?, 'owner_admin', ?)`
      ).run(createdWorkspaceId, createdUserId, now);

      db.prepare(
        `INSERT INTO installation_state (id, installed_at, owner_user_id, default_workspace_id, default_timezone)
         VALUES (1, ?, ?, ?, ?)`
      ).run(now, createdUserId, createdWorkspaceId, timezone);

      db.prepare(
        `INSERT INTO sessions (
           token_hash, csrf_token, user_id, active_workspace_id,
           remember_me, mfa_verified, mfa_required,
           user_agent, ip_address, expires_at, created_at
         ) VALUES (?, ?, ?, ?, 0, 1, 0, ?, ?, ?, ?)`
      ).run(
        sha256Hex(rawSessionToken),
        csrfToken,
        createdUserId,
        createdWorkspaceId,
        String(req.header('user-agent') || '').slice(0, 180),
        ip,
        expiresAt,
        now
      );

      recordAuditLog(db, {
        workspaceId: createdWorkspaceId,
        actorUserId: createdUserId,
        action: 'installer.completed',
        targetType: 'installation',
        targetId: createdWorkspaceId,
        ipAddress: ip,
        sanitizedMeta: {
          owner_username: username,
          timezone,
          mfa_enabled: enableMfaImmediately,
        },
      });

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      return sendApiError(
        res,
        409,
        'INSTALLER_CONFLICT',
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'An account with that username or email already exists.'
          : 'Installation could not be completed.'
      );
    }

    return sendApiSuccess(
      res,
      {
        installed: true,
        locked: true,
        session_token: rawSessionToken,
        csrf_token: csrfToken,
        expires_at: expiresAt,
        workspace: {
          id: createdWorkspaceId,
          name: workspaceName,
          timezone,
        },
        owner: {
          id: createdUserId,
          username,
          email,
          full_name: fullName,
          role: 'owner_admin',
          mfa_enabled: enableMfaImmediately,
        },
        mfa_setup: {
          secret: mfaSecret,
          otpauth_uri: buildOtpAuthUri('TPS-UTM-Param Expert', email, mfaSecret),
          recovery_codes: recovery.plain,
        },
      },
      201
    );
  });

  return router;
}
