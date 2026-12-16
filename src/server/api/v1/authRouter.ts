import crypto from 'node:crypto';
import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateSecureToken,
  getAppEncryptionKey,
  hashPassword,
  sha256Hex,
  verifyPassword,
} from '../../auth/crypto.ts';
import {
  buildOtpAuthUri,
  generateBase32Secret,
  verifyTotpCode,
} from '../../auth/totp.ts';
import {
  extractClientIp,
  getMfaVerificationPolicy,
  isMfaVerificationEnabled,
  requireAuth,
  requireRole,
  type AuthenticatedSession,
  type MfaAllowedMethods,
  type RateLimiter,
} from '../../auth/policies.ts';
import { recordAuditLog, type WorkspaceRole } from '../../db/auditAndDemo.ts';
import { getDefaultActiveSmtpProvider, sendOrTestSmtp } from '../../settings/smtpService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

interface UserRecord {
  id: number;
  username: string;
  email: string;
  full_name: string;
  password_hash: string;
  mfa_enabled: number;
  mfa_secret_enc: string | null;
  mfa_recovery_hashes: string;
  is_demo_account: number;
}

interface VerificationChannelRow {
  id: number;
  user_id: number;
  channel_type: 'email' | 'phone';
  destination: string;
  label: string;
  is_verified: number;
  is_primary: number;
  verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AvailableMfaMethod {
  method: 'totp' | 'email' | 'phone' | 'recovery';
  label: string;
  masked_destination?: string;
  is_preferred: boolean;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const E164_PHONE_REGEX = /^\+[1-9]\d{6,14}$/;

function maskEmailAddress(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '•••@•••';
  const visible = local.length <= 2 ? local[0] || '•' : `${local.slice(0, 2)}${'•'.repeat(Math.min(local.length - 2, 4))}`;
  return `${visible}@${domain}`;
}

function maskPhoneNumber(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 4) return '••••';
  return `${clean.slice(0, 3)}${'•'.repeat(Math.max(2, clean.length - 7))}${clean.slice(-4)}`;
}

function getUserVerificationChannels(db: DatabaseSync, userId: number) {
  let rows: VerificationChannelRow[] = [];
  try {
    rows = db
      .prepare(
        `SELECT id, user_id, channel_type, destination, label, is_verified, is_primary, verified_at, created_at, updated_at
         FROM user_verification_channels
         WHERE user_id = ?
         ORDER BY channel_type ASC`
      )
      .all(userId) as unknown as VerificationChannelRow[];
  } catch {
    rows = [];
  }

  const emailRow = rows.find((r) => r.channel_type === 'email') || null;
  const phoneRow = rows.find((r) => r.channel_type === 'phone') || null;

  let preferred_method: 'totp' | 'email' | 'phone' = 'totp';
  if (emailRow && emailRow.is_verified === 1 && emailRow.is_primary === 1) {
    preferred_method = 'email';
  } else if (phoneRow && phoneRow.is_verified === 1 && phoneRow.is_primary === 1) {
    preferred_method = 'phone';
  }

  return {
    email: emailRow
      ? {
          id: emailRow.id,
          destination: emailRow.destination,
          masked: maskEmailAddress(emailRow.destination),
          label: emailRow.label,
          is_verified: emailRow.is_verified === 1,
          is_primary: emailRow.is_primary === 1,
          verified_at: emailRow.verified_at,
          updated_at: emailRow.updated_at,
        }
      : null,
    phone: phoneRow
      ? {
          id: phoneRow.id,
          destination: phoneRow.destination,
          masked: maskPhoneNumber(phoneRow.destination),
          label: phoneRow.label,
          is_verified: phoneRow.is_verified === 1,
          is_primary: phoneRow.is_primary === 1,
          verified_at: phoneRow.verified_at,
          updated_at: phoneRow.updated_at,
        }
      : null,
    preferred_method,
  };
}

function buildAvailableMfaMethods(
  db: DatabaseSync,
  userId: number,
  totpEnabled: boolean,
  hasRecoveryCodes: boolean,
  allowedMethods: MfaAllowedMethods
): AvailableMfaMethod[] {
  const channels = getUserVerificationChannels(db, userId);
  const methods: AvailableMfaMethod[] = [];

  if (totpEnabled && allowedMethods.totp) {
    methods.push({
      method: 'totp',
      label: 'Authenticator App',
      is_preferred: channels.preferred_method === 'totp',
    });
  }
  if (channels.email?.is_verified && allowedMethods.email) {
    methods.push({
      method: 'email',
      label: 'Email Verification Code',
      masked_destination: channels.email.masked,
      is_preferred: channels.preferred_method === 'email',
    });
  }
  if (channels.phone?.is_verified && allowedMethods.phone) {
    methods.push({
      method: 'phone',
      label: 'Phone / SMS Verification Code',
      masked_destination: channels.phone.masked,
      is_preferred: channels.preferred_method === 'phone',
    });
  }
  if (hasRecoveryCodes && allowedMethods.recovery_codes && methods.length > 0) {
    methods.push({
      method: 'recovery',
      label: 'Backup Recovery Code',
      is_preferred: false,
    });
  }

  // Ensure at least one non-recovery method is marked preferred
  if (methods.length > 0 && !methods.some((m) => m.is_preferred)) {
    methods[0].is_preferred = true;
  }

  return methods;
}

async function createAndDispatchVerificationCode(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    userId: number;
    workspaceId: number | null;
    channelType: 'email' | 'phone';
    destination: string;
    purpose: 'channel_verify' | 'login_mfa';
  }
): Promise<{
  sent: boolean;
  delivery_status: 'smtp_sent' | 'local_preview' | 'provider_required';
  delivery_provider: string | null;
  expires_at: string;
  message: string;
  dev_preview_code?: string;
}> {
  const code = String(crypto.randomInt(100000, 1000000));
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 10 * 60_000).toISOString();

  // Invalidate any previous unused codes for this user/channel/purpose
  db.prepare(
    `UPDATE mfa_verification_codes
     SET consumed_at = ?
     WHERE user_id = ? AND channel_type = ? AND purpose = ? AND consumed_at IS NULL`
  ).run(now.toISOString(), params.userId, params.channelType, params.purpose);

  db.prepare(
    `INSERT INTO mfa_verification_codes
      (user_id, channel_type, destination, purpose, code_hash, attempts, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    params.userId,
    params.channelType,
    params.destination,
    params.purpose,
    sha256Hex(code),
    expiresAt,
    now.toISOString()
  );

  // Attempt live SMTP delivery for email codes when an active workspace SMTP provider exists
  if (params.channelType === 'email' && params.workspaceId) {
    const smtpProvider = getDefaultActiveSmtpProvider(db, params.workspaceId);
    if (smtpProvider) {
      const subject =
        params.purpose === 'login_mfa'
          ? 'Your TPS-UTM-Param Expert sign-in verification code'
          : 'Verify your TPS-UTM-Param Expert security email';
      const textBody = `Your 6-digit verification code is: ${code}\n\nThis code expires in 10 minutes. If you did not request this code, you can ignore this email.`;
      const sendResult = await sendOrTestSmtp({
        provider: smtpProvider,
        testRecipient: params.destination,
        subject,
        textBody,
        timeoutMs: 4500,
      });

      if (sendResult.ok) {
        return {
          sent: true,
          delivery_status: 'smtp_sent',
          delivery_provider: smtpProvider.name,
          expires_at: expiresAt,
          message: `Verification code sent to ${maskEmailAddress(params.destination)} via ${smtpProvider.name}.`,
          ...(config.profile !== 'production' ? { dev_preview_code: code } : {}),
        };
      }

      return {
        sent: config.profile !== 'production',
        delivery_status: config.profile !== 'production' ? 'local_preview' : 'provider_required',
        delivery_provider: smtpProvider.name,
        expires_at: expiresAt,
        message:
          config.profile !== 'production'
            ? `SMTP delivery via ${smtpProvider.name} could not connect (${sendResult.message}). Using local verification preview code.`
            : `SMTP delivery via ${smtpProvider.name} failed. Check your Configure SMTP settings.`,
        ...(config.profile !== 'production' ? { dev_preview_code: code } : {}),
      };
    }
  }

  if (config.profile === 'production') {
    return {
      sent: false,
      delivery_status: 'provider_required',
      delivery_provider: null,
      expires_at: expiresAt,
      message:
        params.channelType === 'email'
          ? 'No active SMTP provider is configured for this workspace. Configure SMTP in Settings first.'
          : 'No SMS gateway is configured in this environment. Configure an SMS provider or use Authenticator App / Email verification.',
    };
  }

  return {
    sent: true,
    delivery_status: 'local_preview',
    delivery_provider: null,
    expires_at: expiresAt,
    message:
      params.channelType === 'email'
        ? 'No active SMTP relay connected in this environment — enter the local preview code shown below to complete verification.'
        : 'No external SMS gateway configured in this environment — enter the local preview code shown below to verify your phone number.',
    dev_preview_code: code,
  };
}

function verifyStoredCode(
  db: DatabaseSync,
  params: {
    userId: number;
    channelType: 'email' | 'phone';
    purpose: 'channel_verify' | 'login_mfa';
    code: string;
  }
): { ok: boolean; error?: string; destination?: string } {
  const cleanCode = params.code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return { ok: false, error: 'Enter a valid 6-digit verification code.' };
  }

  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT id, destination, code_hash, attempts, expires_at
       FROM mfa_verification_codes
       WHERE user_id = ? AND channel_type = ? AND purpose = ? AND consumed_at IS NULL
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(params.userId, params.channelType, params.purpose) as unknown as
    | {
        id: number;
        destination: string;
        code_hash: string;
        attempts: number;
        expires_at: string;
      }
    | undefined;

  if (!row) {
    return { ok: false, error: 'No active verification code found. Request a new code.' };
  }

  if (row.expires_at <= nowIso) {
    return { ok: false, error: 'Verification code has expired. Request a new code.' };
  }

  if (row.attempts >= 5) {
    return { ok: false, error: 'Too many incorrect attempts for this code. Request a new code.' };
  }

  const submittedBuf = Buffer.from(sha256Hex(cleanCode), 'utf8');
  const expectedBuf = Buffer.from(row.code_hash, 'utf8');
  const matches =
    submittedBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(submittedBuf, expectedBuf);

  if (!matches) {
    db.prepare('UPDATE mfa_verification_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
    return { ok: false, error: 'Incorrect verification code.' };
  }

  db.prepare('UPDATE mfa_verification_codes SET consumed_at = ? WHERE id = ?').run(nowIso, row.id);
  return { ok: true, destination: row.destination };
}

export function createAuthRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  limiter: RateLimiter
): express.Router {
  const router = express.Router();

  // POST /api/v1/auth/login — supports username or email, generic errors, rate limiting, MFA challenge
  router.post('/login', (req, res) => {
    const ip = extractClientIp(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const rememberMe = body.remember_me === true;

    const rate = limiter.check(`login:${ip}:${identifier.toLowerCase()}`, 10, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendApiError(
        res,
        429,
        'RATE_LIMITED',
        'Too many login attempts. Please wait before trying again.'
      );
    }

    if (!identifier || !password) {
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    // Lookup by exact username (case-sensitive!) OR lowercase email
    const user = db
      .prepare(
        `SELECT id, username, email, full_name, password_hash, mfa_enabled, mfa_secret_enc, mfa_recovery_hashes, is_demo_account
         FROM users
         WHERE username = ? OR LOWER(email) = LOWER(?)`
      )
      .get(identifier, identifier) as UserRecord | undefined;

    // Generic failure for unknown user or demo account in disallowed profile
    if (!user) {
      recordAuditLog(db, {
        workspaceId: null,
        actorUserId: null,
        action: 'auth.login.failed',
        targetType: 'session',
        ipAddress: ip,
        sanitizedMeta: { reason: 'invalid_credentials' },
      });
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    if (
      user.is_demo_account === 1 &&
      (config.profile === 'production' || !config.demoProfileEnabled)
    ) {
      recordAuditLog(db, {
        workspaceId: null,
        actorUserId: user.id,
        action: 'auth.demo_rejected',
        targetType: 'session',
        ipAddress: ip,
        sanitizedMeta: { profile: config.profile },
      });
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    // Enforce strict case-sensitive username check for Demo fixture
    if (user.is_demo_account === 1 && identifier !== 'Demo') {
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    if (!verifyPassword(password, user.password_hash)) {
      recordAuditLog(db, {
        workspaceId: null,
        actorUserId: user.id,
        action: 'auth.login.failed',
        targetType: 'session',
        ipAddress: ip,
        sanitizedMeta: { reason: 'invalid_credentials' },
      });
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    // Resolve default workspace membership (demo user strictly restricted to demo sandbox)
    const membership = db
      .prepare(
        `SELECT m.workspace_id, m.role, w.name AS workspace_name, w.slug, w.timezone, w.is_demo_sandbox
         FROM workspace_memberships m
         JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ?
           AND (? = 0 OR w.is_demo_sandbox = 1)
         ORDER BY m.id ASC
         LIMIT 1`
      )
      .get(user.id, user.is_demo_account) as
      | {
          workspace_id: number;
          role: WorkspaceRole;
          workspace_name: string;
          slug: string;
          timezone: string;
          is_demo_sandbox: number;
        }
      | undefined;

    if (!membership) {
      return sendApiError(res, 403, 'NO_WORKSPACE', 'No authorized workspace membership found.');
    }

    // Enforce MFA only when Multi-Factor Verification is enabled in backend policy (disabled by default)
    const mfaPolicy = getMfaVerificationPolicy(db, config);
    const globalMfaEnabled = mfaPolicy.enabled;
    const recoveryHashes = JSON.parse(user.mfa_recovery_hashes || '[]') as string[];
    const availableMfaMethods = buildAvailableMfaMethods(
      db,
      user.id,
      user.mfa_enabled === 1,
      recoveryHashes.length > 0,
      mfaPolicy.allowedMethods
    );
    const hasEnrolledFactor = availableMfaMethods.some((m) => m.method !== 'recovery');

    const productionOwnerMfaRequired =
      globalMfaEnabled &&
      config.profile === 'production' &&
      membership.role === 'owner_admin' &&
      user.is_demo_account === 0;
    const mfaRequired =
      globalMfaEnabled &&
      user.is_demo_account === 0 &&
      (hasEnrolledFactor || productionOwnerMfaRequired);

    const now = new Date();
    const ttlMs = rememberMe ? 14 * 24 * 60 * 60_000 : 8 * 60 * 60_000;
    const expiresAt = new Date(now.getTime() + (mfaRequired ? 15 * 60_000 : ttlMs)).toISOString();
    const rawToken = generateSecureToken(32);
    const csrfToken = generateSecureToken(24);

    db.prepare(
      `INSERT INTO sessions (
         token_hash, csrf_token, user_id, active_workspace_id,
         remember_me, mfa_verified, mfa_required,
         user_agent, ip_address, expires_at, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      sha256Hex(rawToken),
      csrfToken,
      user.id,
      membership.workspace_id,
      rememberMe ? 1 : 0,
      mfaRequired ? 0 : 1,
      mfaRequired ? 1 : 0,
      String(req.header('user-agent') || '').slice(0, 180),
      ip,
      expiresAt,
      now.toISOString()
    );

    recordAuditLog(db, {
      workspaceId: membership.workspace_id,
      actorUserId: user.id,
      action: mfaRequired ? 'auth.login.mfa_challenge' : 'auth.login.success',
      targetType: 'session',
      ipAddress: ip,
      sanitizedMeta: {
        remember_me: rememberMe,
        is_demo: user.is_demo_account === 1,
      },
    });

    return sendApiSuccess(res, {
      session_token: rawToken,
      csrf_token: csrfToken,
      expires_at: expiresAt,
      mfa_required: mfaRequired,
      mfa_needs_enrollment: productionOwnerMfaRequired && !hasEnrolledFactor,
      available_mfa_methods: mfaRequired ? availableMfaMethods : [],
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        full_name: user.full_name,
        mfa_enabled: user.mfa_enabled === 1,
        is_demo_account: user.is_demo_account === 1,
      },
      workspace: {
        id: membership.workspace_id,
        name: membership.workspace_name,
        slug: membership.slug,
        timezone: membership.timezone,
        is_demo_sandbox: membership.is_demo_sandbox === 1,
        role: membership.role,
      },
    });
  });

  // POST /api/v1/auth/mfa/challenge/send — dispatch a login 2-Step Verification code to verified email or phone
  router.post(
    '/mfa/challenge/send',
    requireAuth(db, config, { allowPendingMfa: true }),
    async (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      const ip = extractClientIp(req);
      const body = (req.body || {}) as Record<string, unknown>;
      const method = body.method === 'email' || body.method === 'phone' ? body.method : null;

      if (!method) {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'Field "method" must be either "email" or "phone".'
        );
      }

      const rate = limiter.check(`mfa_send:${ip}:${auth.userId}:${method}`, 5, 10 * 60_000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return sendApiError(res, 429, 'RATE_LIMITED', 'Too many verification code requests. Please wait.');
      }

      const mfaPolicy = getMfaVerificationPolicy(db, config);
      if ((method === 'email' && !mfaPolicy.allowedMethods.email) || (method === 'phone' && !mfaPolicy.allowedMethods.phone)) {
        return sendApiError(
          res,
          403,
          'MFA_METHOD_DISABLED',
          'This verification method is disabled by workspace security policy.'
        );
      }

      const channels = getUserVerificationChannels(db, auth.userId);
      const target = method === 'email' ? channels.email : channels.phone;
      if (!target || !target.is_verified) {
        return sendApiError(
          res,
          422,
          'CHANNEL_NOT_VERIFIED',
          `No verified ${method} channel is configured for your account.`
        );
      }

      const dispatch = await createAndDispatchVerificationCode(db, config, {
        userId: auth.userId,
        workspaceId: auth.activeWorkspaceId,
        channelType: method,
        destination: target.destination,
        purpose: 'login_mfa',
      });

      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'auth.mfa.challenge_sent',
        targetType: 'session',
        targetId: auth.sessionId,
        ipAddress: ip,
        sanitizedMeta: { method, delivery_status: dispatch.delivery_status },
      });

      return sendApiSuccess(res, {
        method,
        masked_destination: target.masked,
        ...dispatch,
      });
    }
  );

  // POST /api/v1/auth/mfa/verify — verifies TOTP, Email OTP, Phone OTP, or single-use recovery code and rotates session
  router.post(
    '/mfa/verify',
    requireAuth(db, config, { allowPendingMfa: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      const ip = extractClientIp(req);

      const rate = limiter.check(`mfa:${ip}:${auth.userId}`, 8, 10 * 60_000);
      if (!rate.allowed) {
        res.setHeader('Retry-After', String(rate.retryAfterSec));
        return sendApiError(res, 429, 'RATE_LIMITED', 'Too many MFA verification attempts.');
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const requestedMethod =
        body.method === 'totp' ||
        body.method === 'email' ||
        body.method === 'phone' ||
        body.method === 'recovery'
          ? body.method
          : undefined;

      if (!code) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Verification code is required.');
      }

      const mfaPolicy = getMfaVerificationPolicy(db, config);
      const user = db
        .prepare('SELECT mfa_enabled, mfa_secret_enc, mfa_recovery_hashes FROM users WHERE id = ?')
        .get(auth.userId) as {
        mfa_enabled: number;
        mfa_secret_enc: string | null;
        mfa_recovery_hashes: string;
      };

      const encKey = getAppEncryptionKey(process.env.APP_SECRET_KEY);
      const secret = user.mfa_secret_enc ? decryptSecret(user.mfa_secret_enc, encKey) : null;

      let verified = false;
      let usedRecovery = false;
      let verifiedMethod: 'totp' | 'email' | 'phone' | 'recovery' = 'totp';

      if (requestedMethod === 'email' || requestedMethod === 'phone') {
        const isAllowed =
          requestedMethod === 'email' ? mfaPolicy.allowedMethods.email : mfaPolicy.allowedMethods.phone;
        if (isAllowed) {
          const check = verifyStoredCode(db, {
            userId: auth.userId,
            channelType: requestedMethod,
            purpose: 'login_mfa',
            code,
          });
          if (check.ok) {
            verified = true;
            verifiedMethod = requestedMethod;
          }
        }
      } else {
        // Default flow: try TOTP (unless recovery explicitly requested), then Email/Phone OTP if unrequested, then recovery codes
        if (
          requestedMethod !== 'recovery' &&
          mfaPolicy.allowedMethods.totp &&
          user.mfa_enabled === 1 &&
          secret &&
          verifyTotpCode(secret, code)
        ) {
          verified = true;
          verifiedMethod = 'totp';
        }

        if (!verified && !requestedMethod && mfaPolicy.allowedMethods.email) {
          const emailCheck = verifyStoredCode(db, {
            userId: auth.userId,
            channelType: 'email',
            purpose: 'login_mfa',
            code,
          });
          if (emailCheck.ok) {
            verified = true;
            verifiedMethod = 'email';
          }
        }

        if (!verified && !requestedMethod && mfaPolicy.allowedMethods.phone) {
          const phoneCheck = verifyStoredCode(db, {
            userId: auth.userId,
            channelType: 'phone',
            purpose: 'login_mfa',
            code,
          });
          if (phoneCheck.ok) {
            verified = true;
            verifiedMethod = 'phone';
          }
        }

        if (
          !verified &&
          (requestedMethod === 'recovery' || !requestedMethod) &&
          mfaPolicy.allowedMethods.recovery_codes
        ) {
          const hashes = JSON.parse(user.mfa_recovery_hashes || '[]') as string[];
          const submittedHash = sha256Hex(code.toUpperCase());
          const idx = hashes.indexOf(submittedHash);
          if (idx !== -1) {
            verified = true;
            usedRecovery = true;
            verifiedMethod = 'recovery';
            hashes.splice(idx, 1);
            db.prepare('UPDATE users SET mfa_recovery_hashes = ?, updated_at = ? WHERE id = ?').run(
              JSON.stringify(hashes),
              new Date().toISOString(),
              auth.userId
            );
          }
        }
      }

      if (!verified) {
        recordAuditLog(db, {
          workspaceId: auth.activeWorkspaceId,
          actorUserId: auth.userId,
          action: 'auth.mfa.failed',
          targetType: 'session',
          targetId: auth.sessionId,
          ipAddress: ip,
          sanitizedMeta: { method: requestedMethod || 'auto' },
        });
        return sendApiError(res, 401, 'MFA_INVALID', 'Invalid authentication code.');
      }

      // Rotate session token on privilege escalation (MFA completion)
      const oldSession = db
        .prepare('SELECT remember_me FROM sessions WHERE id = ?')
        .get(auth.sessionId) as { remember_me: number } | undefined;

      const now = new Date();
      const ttlMs =
        oldSession?.remember_me === 1 ? 14 * 24 * 60 * 60_000 : 8 * 60 * 60_000;
      const newExpiresAt = new Date(now.getTime() + ttlMs).toISOString();
      const newToken = generateSecureToken(32);
      const newCsrf = generateSecureToken(24);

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
           ) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)`
        ).run(
          sha256Hex(newToken),
          newCsrf,
          auth.userId,
          auth.activeWorkspaceId,
          oldSession?.remember_me ?? 0,
          String(req.header('user-agent') || '').slice(0, 180),
          ip,
          newExpiresAt,
          auth.sessionId,
          now.toISOString()
        );
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }

      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'auth.mfa.verified',
        targetType: 'session',
        ipAddress: ip,
        sanitizedMeta: { used_recovery_code: usedRecovery, method: verifiedMethod },
      });

      return sendApiSuccess(res, {
        session_token: newToken,
        csrf_token: newCsrf,
        expires_at: newExpiresAt,
        mfa_verified: true,
        verified_method: verifiedMethod,
        used_recovery_code: usedRecovery,
      });
    }
  );

  // GET /api/v1/auth/me — active session profile, memberships, and sessions
  router.get('/me', requireAuth(db, config, { allowPendingMfa: true }), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const memberships = db
      .prepare(
        `SELECT m.workspace_id AS id, w.name, w.slug, w.timezone, w.is_demo_sandbox, m.role
         FROM workspace_memberships m
         JOIN workspaces w ON w.id = m.workspace_id
         WHERE m.user_id = ?
           AND (? = 0 OR w.is_demo_sandbox = 1)
         ORDER BY w.id ASC`
      )
      .all(auth.userId, auth.isDemoAccount ? 1 : 0) as Array<{
      id: number;
      name: string;
      slug: string;
      timezone: string;
      is_demo_sandbox: number;
      role: WorkspaceRole;
    }>;

    const sessions = db
      .prepare(
        `SELECT id, remember_me, mfa_verified, user_agent, ip_address, expires_at, created_at
         FROM sessions
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`
      )
      .all(auth.userId, new Date().toISOString()) as Array<{
      id: number;
      remember_me: number;
      mfa_verified: number;
      user_agent: string;
      ip_address: string;
      expires_at: string;
      created_at: string;
    }>;

    const recoveryRaw = db
      .prepare('SELECT mfa_recovery_hashes FROM users WHERE id = ?')
      .get(auth.userId) as { mfa_recovery_hashes: string } | undefined;
    const recoveryRemaining = recoveryRaw
      ? (JSON.parse(recoveryRaw.mfa_recovery_hashes || '[]') as string[]).length
      : 0;

    const mfaPolicy = getMfaVerificationPolicy(db, config);
    const verificationChannels = getUserVerificationChannels(db, auth.userId);
    const availableMfaMethods = buildAvailableMfaMethods(
      db,
      auth.userId,
      auth.mfaEnabled,
      recoveryRemaining > 0,
      mfaPolicy.allowedMethods
    );

    return sendApiSuccess(res, {
      user: {
        id: auth.userId,
        username: auth.username,
        email: auth.email,
        full_name: auth.fullName,
        mfa_enabled: auth.mfaEnabled,
        mfa_recovery_remaining: recoveryRemaining,
        is_demo_account: auth.isDemoAccount,
        verification_channels: verificationChannels,
      },
      session: {
        id: auth.sessionId,
        mfa_required: auth.mfaRequired,
        mfa_verified: auth.mfaVerified,
        expires_at: auth.expiresAt,
        csrf_token: auth.csrfToken,
        available_mfa_methods: availableMfaMethods,
      },
      security_policy: {
        mfa_verification_enabled: mfaPolicy.enabled,
        allowed_methods: mfaPolicy.allowedMethods,
        source: mfaPolicy.source,
        updated_at: mfaPolicy.updatedAt,
      },
      active_workspace: {
        id: auth.activeWorkspaceId,
        name: auth.activeWorkspaceName,
        slug: auth.activeWorkspaceSlug,
        timezone: auth.activeWorkspaceTimezone,
        is_demo_sandbox: auth.activeWorkspaceIsDemo,
        role: auth.role,
      },
      workspaces: memberships.map((w) => ({
        ...w,
        is_demo_sandbox: w.is_demo_sandbox === 1,
      })),
      active_sessions: sessions.map((s) => ({
        id: s.id,
        is_current: s.id === auth.sessionId,
        remember_me: s.remember_me === 1,
        mfa_verified: s.mfa_verified === 1,
        user_agent: s.user_agent,
        ip_address: s.ip_address,
        expires_at: s.expires_at,
        created_at: s.created_at,
      })),
    });
  });

  // POST /api/v1/auth/logout
  router.post(
    '/logout',
    requireAuth(db, config, { allowPendingMfa: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        auth.sessionId
      );
      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'auth.logout',
        targetType: 'session',
        targetId: auth.sessionId,
        ipAddress: extractClientIp(req),
      });
      return sendApiSuccess(res, { logged_out: true });
    }
  );

  // POST /api/v1/auth/sessions/:id/revoke
  router.post('/sessions/:id/revoke', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const targetId = Number(req.params.id);
    if (!Number.isInteger(targetId) || targetId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid session ID.');
    }

    const updated = db
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), targetId, auth.userId);

    if (updated.changes === 0) {
      return sendApiError(res, 404, 'SESSION_NOT_FOUND', 'Active session not found.');
    }

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.session.revoked',
      targetType: 'session',
      targetId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { revoked: true, session_id: targetId });
  });

  // POST /api/v1/auth/mfa/enroll — generate new TOTP secret & recovery codes (requires confirm)
  router.post(
    '/mfa/enroll',
    requireAuth(db, config, { allowPendingMfa: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      if (auth.isDemoAccount) {
        return sendApiError(
          res,
          403,
          'DEMO_SANDBOX_RESTRICTED',
          'MFA enrollment is disabled for the disposable demo account.'
        );
      }

      const secret = generateBase32Secret();
      const encKey = getAppEncryptionKey(process.env.APP_SECRET_KEY);
      const recovery = generateRecoveryCodes(8);

      db.prepare(
        'UPDATE users SET mfa_secret_enc = ?, mfa_recovery_hashes = ?, updated_at = ? WHERE id = ?'
      ).run(
        encryptSecret(secret, encKey),
        JSON.stringify(recovery.hashes),
        new Date().toISOString(),
        auth.userId
      );

      return sendApiSuccess(res, {
        secret,
        otpauth_uri: buildOtpAuthUri('TPS-UTM-Param Expert', auth.email, secret),
        recovery_codes: recovery.plain,
      });
    }
  );

  // POST /api/v1/auth/mfa/confirm — confirms TOTP code and enables MFA
  router.post(
    '/mfa/confirm',
    requireAuth(db, config, { allowPendingMfa: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      const body = (req.body || {}) as Record<string, unknown>;
      const code = typeof body.code === 'string' ? body.code.trim() : '';

      const row = db
        .prepare('SELECT mfa_secret_enc FROM users WHERE id = ?')
        .get(auth.userId) as { mfa_secret_enc: string | null } | undefined;

      const encKey = getAppEncryptionKey(process.env.APP_SECRET_KEY);
      const secret = row?.mfa_secret_enc ? decryptSecret(row.mfa_secret_enc, encKey) : null;

      if (!secret || !verifyTotpCode(secret, code)) {
        return sendApiError(res, 401, 'MFA_INVALID', 'Invalid 6-digit authenticator code.');
      }

      db.prepare('UPDATE users SET mfa_enabled = 1, updated_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        auth.userId
      );
      db.prepare('UPDATE sessions SET mfa_verified = 1 WHERE id = ?').run(auth.sessionId);

      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'auth.mfa.enabled',
        targetType: 'user',
        targetId: auth.userId,
        ipAddress: extractClientIp(req),
      });

      return sendApiSuccess(res, { mfa_enabled: true });
    }
  );

  // GET /api/v1/auth/mfa/policy — read global Multi-Factor Verification backend policy
  router.get('/mfa/policy', requireAuth(db, config), (_req, res) => {
    const policy = getMfaVerificationPolicy(db, config);
    return sendApiSuccess(res, {
      mfa_verification_enabled: policy.enabled,
      allowed_methods: policy.allowedMethods,
      default_enabled: false,
      source: policy.source,
      updated_at: policy.updatedAt,
    });
  });

  // PATCH /api/v1/auth/mfa/policy — enable/disable Multi-Factor Verification & allowed methods globally (owner_admin, non-demo)
  router.patch(
    '/mfa/policy',
    requireAuth(db, config),
    requireRole(db, ['owner_admin'], { forbidDemo: true }),
    (req, res) => {
      const auth = res.locals.auth as AuthenticatedSession;
      const body = (req.body || {}) as Record<string, unknown>;
      const current = getMfaVerificationPolicy(db, config);

      const hasEnabled = body.enabled !== undefined;
      const hasAllowedMethods = body.allowed_methods !== undefined;

      if (!hasEnabled && !hasAllowedMethods) {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'Provide "enabled" (boolean) and/or "allowed_methods" object.'
        );
      }

      if (hasEnabled && typeof body.enabled !== 'boolean') {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'Field "enabled" must be a boolean (true or false).'
        );
      }

      const enabled = hasEnabled ? (body.enabled as boolean) : current.enabled;
      const nextAllowed: MfaAllowedMethods = { ...current.allowedMethods };

      if (hasAllowedMethods) {
        if (!body.allowed_methods || typeof body.allowed_methods !== 'object') {
          return sendApiError(
            res,
            422,
            'VALIDATION_ERROR',
            'Field "allowed_methods" must be an object.'
          );
        }
        const raw = body.allowed_methods as Record<string, unknown>;
        if (typeof raw.totp === 'boolean') nextAllowed.totp = raw.totp;
        if (typeof raw.email === 'boolean') nextAllowed.email = raw.email;
        if (typeof raw.phone === 'boolean') nextAllowed.phone = raw.phone;
        if (typeof raw.recovery_codes === 'boolean') nextAllowed.recovery_codes = raw.recovery_codes;

        if (!nextAllowed.totp && !nextAllowed.email && !nextAllowed.phone) {
          return sendApiError(
            res,
            422,
            'VALIDATION_ERROR',
            'At least one primary verification method (Authenticator App, Email, or Phone) must remain allowed.'
          );
        }
      }

      const now = new Date().toISOString();

      db.prepare(
        `INSERT INTO system_settings (key, value, updated_by, updated_at)
         VALUES ('mfa_verification_enabled', ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(enabled ? 'true' : 'false', auth.userId, now);

      db.prepare(
        `INSERT INTO system_settings (key, value, updated_by, updated_at)
         VALUES ('mfa_allowed_methods', ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).run(JSON.stringify(nextAllowed), auth.userId, now);

      recordAuditLog(db, {
        workspaceId: auth.activeWorkspaceId,
        actorUserId: auth.userId,
        action: 'auth.mfa.policy_updated',
        targetType: 'system_setting',
        targetId: 'mfa_verification_enabled',
        ipAddress: extractClientIp(req),
        sanitizedMeta: {
          mfa_verification_enabled: enabled,
          allowed_methods: nextAllowed,
        },
      });

      return sendApiSuccess(res, {
        mfa_verification_enabled: enabled,
        allowed_methods: nextAllowed,
        default_enabled: false,
        source: 'database',
        updated_at: now,
      });
    }
  );

  // GET /api/v1/auth/mfa/channels — read current user's 2-Step Verification channels (TOTP, Email, Phone)
  router.get('/mfa/channels', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const policy = getMfaVerificationPolicy(db, config);
    const channels = getUserVerificationChannels(db, auth.userId);
    const recoveryRaw = db
      .prepare('SELECT mfa_recovery_hashes FROM users WHERE id = ?')
      .get(auth.userId) as { mfa_recovery_hashes: string } | undefined;
    const recoveryRemaining = recoveryRaw
      ? (JSON.parse(recoveryRaw.mfa_recovery_hashes || '[]') as string[]).length
      : 0;

    return sendApiSuccess(res, {
      totp_enabled: auth.mfaEnabled,
      recovery_codes_remaining: recoveryRemaining,
      ...channels,
      allowed_methods: policy.allowedMethods,
      mfa_verification_enabled: policy.enabled,
    });
  });

  // POST /api/v1/auth/mfa/channels — add or update an email or phone verification channel & dispatch 6-digit code
  router.post('/mfa/channels', requireAuth(db, config), async (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (auth.isDemoAccount) {
      return sendApiError(
        res,
        403,
        'DEMO_SANDBOX_RESTRICTED',
        'Verification channels cannot be configured on the disposable demo account.'
      );
    }

    const ip = extractClientIp(req);
    const rate = limiter.check(`mfa_channel_add:${ip}:${auth.userId}`, 10, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendApiError(res, 429, 'RATE_LIMITED', 'Too many channel verification requests. Please wait.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const channelType = body.channel_type === 'email' || body.channel_type === 'phone' ? body.channel_type : null;
    const rawDest = typeof body.destination === 'string' ? body.destination.trim() : '';
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 60) : '';

    if (!channelType) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Field "channel_type" must be "email" or "phone".'
      );
    }

    let destination = rawDest;
    if (channelType === 'email') {
      destination = rawDest.toLowerCase();
      if (!EMAIL_REGEX.test(destination) || destination.length > 160) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Enter a valid verification email address.');
      }
    } else {
      destination = rawDest.replace(/[\s()-]+/g, '');
      if (!E164_PHONE_REGEX.test(destination)) {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'Enter a valid international phone number in E.164 format (e.g., +919876543210 or +14155550199).'
        );
      }
    }

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_verification_channels
        (user_id, channel_type, destination, label, is_verified, is_primary, verified_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, NULL, ?, ?)
       ON CONFLICT(user_id, channel_type) DO UPDATE SET
         destination = excluded.destination,
         label = excluded.label,
         is_verified = 0,
         is_primary = 0,
         verified_at = NULL,
         updated_at = excluded.updated_at`
    ).run(auth.userId, channelType, destination, label, now, now);

    const dispatch = await createAndDispatchVerificationCode(db, config, {
      userId: auth.userId,
      workspaceId: auth.activeWorkspaceId,
      channelType,
      destination,
      purpose: 'channel_verify',
    });

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.mfa.channel_added',
      targetType: 'verification_channel',
      targetId: channelType,
      ipAddress: ip,
      sanitizedMeta: {
        channel_type: channelType,
        masked_destination:
          channelType === 'email' ? maskEmailAddress(destination) : maskPhoneNumber(destination),
        delivery_status: dispatch.delivery_status,
      },
    });

    return sendApiSuccess(
      res,
      {
        channel_type: channelType,
        destination,
        masked_destination:
          channelType === 'email' ? maskEmailAddress(destination) : maskPhoneNumber(destination),
        verification: dispatch,
        channels: getUserVerificationChannels(db, auth.userId),
      },
      201
    );
  });

  // POST /api/v1/auth/mfa/channels/verify — confirm 6-digit verification code for email or phone channel
  router.post('/mfa/channels/verify', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const ip = extractClientIp(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const channelType = body.channel_type === 'email' || body.channel_type === 'phone' ? body.channel_type : null;
    const code = typeof body.code === 'string' ? body.code.trim() : '';

    if (!channelType) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Field "channel_type" must be "email" or "phone".');
    }

    const check = verifyStoredCode(db, {
      userId: auth.userId,
      channelType,
      purpose: 'channel_verify',
      code,
    });

    if (!check.ok) {
      return sendApiError(res, 422, 'VERIFICATION_CODE_INVALID', check.error || 'Invalid verification code.');
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE user_verification_channels
       SET is_verified = 1, verified_at = ?, updated_at = ?
       WHERE user_id = ? AND channel_type = ?`
    ).run(now, now, auth.userId, channelType);

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.mfa.channel_verified',
      targetType: 'verification_channel',
      targetId: channelType,
      ipAddress: ip,
      sanitizedMeta: { channel_type: channelType },
    });

    return sendApiSuccess(res, {
      verified: true,
      channel_type: channelType,
      channels: getUserVerificationChannels(db, auth.userId),
    });
  });

  // POST /api/v1/auth/mfa/channels/resend — resend 6-digit verification code for pending email or phone channel
  router.post('/mfa/channels/resend', requireAuth(db, config), async (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (auth.isDemoAccount) {
      return sendApiError(res, 403, 'DEMO_SANDBOX_RESTRICTED', 'Demo account cannot resend verification codes.');
    }

    const ip = extractClientIp(req);
    const body = (req.body || {}) as Record<string, unknown>;
    const channelType = body.channel_type === 'email' || body.channel_type === 'phone' ? body.channel_type : null;
    if (!channelType) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Field "channel_type" must be "email" or "phone".');
    }

    const rate = limiter.check(`mfa_resend:${ip}:${auth.userId}:${channelType}`, 5, 10 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendApiError(res, 429, 'RATE_LIMITED', 'Please wait before requesting another code.');
    }

    const channels = getUserVerificationChannels(db, auth.userId);
    const target = channelType === 'email' ? channels.email : channels.phone;
    if (!target) {
      return sendApiError(res, 404, 'CHANNEL_NOT_FOUND', `No ${channelType} verification channel configured.`);
    }

    const dispatch = await createAndDispatchVerificationCode(db, config, {
      userId: auth.userId,
      workspaceId: auth.activeWorkspaceId,
      channelType,
      destination: target.destination,
      purpose: 'channel_verify',
    });

    return sendApiSuccess(res, {
      channel_type: channelType,
      verification: dispatch,
    });
  });

  // PATCH /api/v1/auth/mfa/channels/preferred — set preferred default 2-Step Verification factor
  router.patch('/mfa/channels/preferred', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const method =
      body.preferred_method === 'totp' ||
      body.preferred_method === 'email' ||
      body.preferred_method === 'phone'
        ? body.preferred_method
        : null;

    if (!method) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Field "preferred_method" must be "totp", "email", or "phone".'
      );
    }

    const channels = getUserVerificationChannels(db, auth.userId);
    if (method === 'totp' && !auth.mfaEnabled) {
      return sendApiError(res, 422, 'METHOD_NOT_CONFIGURED', 'Set up Authenticator App first before setting it as default.');
    }
    if (method === 'email' && !channels.email?.is_verified) {
      return sendApiError(res, 422, 'METHOD_NOT_CONFIGURED', 'Verify your email channel first before setting it as default.');
    }
    if (method === 'phone' && !channels.phone?.is_verified) {
      return sendApiError(res, 422, 'METHOD_NOT_CONFIGURED', 'Verify your phone number first before setting it as default.');
    }

    const now = new Date().toISOString();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE user_verification_channels SET is_primary = 0, updated_at = ? WHERE user_id = ?').run(
        now,
        auth.userId
      );
      if (method === 'email' || method === 'phone') {
        db.prepare(
          'UPDATE user_verification_channels SET is_primary = 1, updated_at = ? WHERE user_id = ? AND channel_type = ?'
        ).run(now, auth.userId, method);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.mfa.preferred_updated',
      targetType: 'user',
      targetId: auth.userId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { preferred_method: method },
    });

    return sendApiSuccess(res, {
      preferred_method: method,
      channels: getUserVerificationChannels(db, auth.userId),
    });
  });

  // DELETE /api/v1/auth/mfa/channels/:channelType — remove email or phone verification channel
  router.delete('/mfa/channels/:channelType', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (auth.isDemoAccount) {
      return sendApiError(res, 403, 'DEMO_SANDBOX_RESTRICTED', 'Demo account cannot modify verification channels.');
    }

    const channelType = req.params.channelType;
    if (channelType !== 'email' && channelType !== 'phone') {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Channel type must be "email" or "phone".');
    }

    db.prepare('DELETE FROM user_verification_channels WHERE user_id = ? AND channel_type = ?').run(
      auth.userId,
      channelType
    );

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.mfa.channel_removed',
      targetType: 'verification_channel',
      targetId: channelType,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, {
      removed: true,
      channel_type: channelType,
      channels: getUserVerificationChannels(db, auth.userId),
    });
  });

  // POST /api/v1/auth/mfa/disable
  router.post('/mfa/disable', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (
      isMfaVerificationEnabled(db, config) &&
      config.profile === 'production' &&
      auth.role === 'owner_admin'
    ) {
      return sendApiError(
        res,
        403,
        'MFA_MANDATORY',
        'MFA cannot be disabled for production owners and administrators while Multi-Factor Verification is enabled.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const currentPassword = typeof body.password === 'string' ? body.password : '';
    const user = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(auth.userId) as { password_hash: string };

    if (!verifyPassword(currentPassword, user.password_hash)) {
      return sendApiError(res, 401, 'AUTH_FAILED', 'Invalid credentials.');
    }

    db.prepare(
      'UPDATE users SET mfa_enabled = 0, mfa_secret_enc = NULL, mfa_recovery_hashes = ?, updated_at = ? WHERE id = ?'
    ).run('[]', new Date().toISOString(), auth.userId);

    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.mfa.disabled',
      targetType: 'user',
      targetId: auth.userId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { mfa_enabled: false });
  });

  // POST /api/v1/auth/password/change — rotates session & revokes other sessions
  router.post('/password/change', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (auth.isDemoAccount) {
      return sendApiError(
        res,
        403,
        'DEMO_SANDBOX_RESTRICTED',
        'Demo account credentials cannot be modified.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const currentPassword = typeof body.current_password === 'string' ? body.current_password : '';
    const newPassword = typeof body.new_password === 'string' ? body.new_password : '';

    if (newPassword.length < 10) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'New password must be at least 10 characters long.'
      );
    }

    const user = db
      .prepare('SELECT password_hash FROM users WHERE id = ?')
      .get(auth.userId) as { password_hash: string };

    if (!verifyPassword(currentPassword, user.password_hash)) {
      return sendApiError(res, 401, 'AUTH_FAILED', 'Current password is incorrect.');
    }

    const now = new Date();
    const newToken = generateSecureToken(32);
    const newCsrf = generateSecureToken(24);
    const expiresAt = new Date(now.getTime() + 8 * 60 * 60_000).toISOString();

    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').run(
        hashPassword(newPassword),
        now.toISOString(),
        auth.userId
      );
      // Revoke all existing sessions for this user
      db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(
        now.toISOString(),
        auth.userId
      );
      db.prepare(
        `INSERT INTO sessions (
           token_hash, csrf_token, user_id, active_workspace_id,
           remember_me, mfa_verified, mfa_required,
           user_agent, ip_address, expires_at, rotated_from_id, created_at
         ) VALUES (?, ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?)`
      ).run(
        sha256Hex(newToken),
        newCsrf,
        auth.userId,
        auth.activeWorkspaceId,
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
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'auth.password.changed',
      targetType: 'user',
      targetId: auth.userId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, {
      password_updated: true,
      session_token: newToken,
      csrf_token: newCsrf,
      expires_at: expiresAt,
    });
  });

  // POST /api/v1/auth/password/reset-request — generic response, never leaks reset token
  router.post('/password/reset-request', (req, res) => {
    const ip = extractClientIp(req);
    const rate = limiter.check(`reset:${ip}`, 5, 15 * 60_000);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      return sendApiError(res, 429, 'RATE_LIMITED', 'Too many reset requests. Please try later.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const mailConfigured = Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);

    if (email) {
      const user = db
        .prepare('SELECT id, is_demo_account FROM users WHERE LOWER(email) = LOWER(?)')
        .get(email) as { id: number; is_demo_account: number } | undefined;

      if (user && user.is_demo_account === 0) {
        const rawResetToken = generateSecureToken(32);
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 30 * 60_000).toISOString();
        db.prepare(
          `INSERT INTO password_resets (user_id, token_hash, expires_at, created_at)
           VALUES (?, ?, ?, ?)`
        ).run(user.id, sha256Hex(rawResetToken), expiresAt, now.toISOString());

        recordAuditLog(db, {
          workspaceId: null,
          actorUserId: user.id,
          action: 'auth.password.reset_requested',
          targetType: 'user',
          targetId: user.id,
          ipAddress: ip,
          sanitizedMeta: { mail_transport_configured: mailConfigured },
        });
      }
    }

    return sendApiSuccess(res, {
      accepted: true,
      mail_transport_configured: mailConfigured,
      message: mailConfigured
        ? 'If an eligible account exists, password reset instructions have been dispatched.'
        : 'Mail transport is not configured in this environment. Use the documented CLI fallback: npx tsx scripts/reset-password.ts <username>',
    });
  });

  return router;
}
