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
  applyVerifiedUpdateWithPreflight,
  createSignedBackupSnapshot,
  listBackupsForWorkspace,
  rehearseUpdateRollback,
  runSecurityHardeningAudit,
  serializeUpdateRelease,
  verifyAndRecordUpdateManifest,
  verifyAndRehearseBackupRestore,
  type BackupRecord,
} from '../../operations/operationsService.ts';
import {
  buildReleaseManifestAndTarball,
  evaluateReleaseReadiness,
} from '../../operations/releasePackager.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

export function createOperationsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  const authorizeOpsScope = (
    req: express.Request,
    res: express.Response,
    requireOwnerWrite: boolean
  ): { workspaceId: number; auth: AuthenticatedSession; role: string } | null => {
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

    if (requireOwnerWrite) {
      if (auth.isDemoAccount) {
        sendApiError(
          res,
          403,
          'DEMO_SANDBOX_RESTRICTED',
          'Demo sandbox accounts cannot create backups, rehearse restores, or stage updates.'
        );
        return null;
      }
      if (access.role !== 'owner_admin') {
        sendApiError(
          res,
          403,
          'FORBIDDEN',
          'Only workspace owners/admins can perform backup and update operations.'
        );
        return null;
      }
    }

    return { workspaceId, auth, role: access.role };
  };

  // GET /api/v1/operations/audit — live security hardening checks
  router.get('/audit', (req, res) => {
    const scope = authorizeOpsScope(req, res, false);
    if (!scope) return;

    res.setHeader('Cache-Control', 'no-store');
    const report = runSecurityHardeningAudit(db, config, scope.workspaceId);
    return sendApiSuccess(res, report);
  });

  // GET /api/v1/operations/backups — list signed backup snapshots in workspace
  router.get('/backups', (req, res) => {
    const scope = authorizeOpsScope(req, res, false);
    if (!scope) return;

    res.setHeader('Cache-Control', 'no-store');
    const includeFull = scope.role === 'owner_admin' && !scope.auth.isDemoAccount;
    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      backups: listBackupsForWorkspace(db, scope.workspaceId, includeFull),
    });
  });

  // POST /api/v1/operations/backups — create gzipped & HMAC-signed backup snapshot
  router.post('/backups', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const reqScope = body.scope === 'full_instance' ? 'full_instance' : 'workspace';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 200) : '';

    const backup = createSignedBackupSnapshot(db, config, {
      workspaceId: scope.workspaceId,
      scope: reqScope,
      userId: scope.auth.userId,
      notes,
    });

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'operations.backup.created',
      targetType: 'system_backup',
      targetId: backup.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        scope: backup.scope,
        byte_size: backup.byte_size,
        sha256: backup.sha256,
      },
    });

    return sendApiSuccess(res, { backup }, 201);
  });

  // POST /api/v1/operations/backups/:id/rehearse — verify SHA-256 + HMAC & run isolated restore rehearsal
  router.post('/backups/:id/rehearse', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid backup ID.');
    }

    const existing = db
      .prepare('SELECT id, workspace_id, scope FROM system_backups WHERE id = ?')
      .get(id) as unknown as { id: number; workspace_id: number | null; scope: string } | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found.');
    }
    if (existing.scope !== 'full_instance' && existing.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Backup snapshot belongs to another workspace.');
    }

    const result = verifyAndRehearseBackupRestore(db, id);

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'operations.backup.rehearsed',
      targetType: 'system_backup',
      targetId: id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        valid: result.valid,
        rehearsal_passed: result.rehearsal_passed,
        verification_status: result.verification_status,
      },
    });

    return sendApiSuccess(res, result);
  });

  // GET /api/v1/operations/backups/:id/download — permission & integrity checked download
  router.get('/backups/:id/download', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid backup ID.');
    }

    const row = db
      .prepare('SELECT * FROM system_backups WHERE id = ?')
      .get(id) as unknown as BackupRecord | undefined;

    if (!row) {
      return sendApiError(res, 404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found.');
    }
    if (row.scope !== 'full_instance' && row.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Backup snapshot belongs to another workspace.');
    }

    const verification = verifyAndRehearseBackupRestore(db, id);
    if (!verification.valid) {
      return sendApiError(
        res,
        422,
        'BACKUP_TAMPERED',
        verification.summary
      );
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: 'operations.backup.downloaded',
      targetType: 'system_backup',
      targetId: id,
      ipAddress: extractClientIp(req),
    });

    const filename = `tps-utm-backup-${id}-${row.scope}.json.gz`;
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Backup-Sha256', row.sha256);
    res.status(200).send(Buffer.from(row.payload_blob));
  });

  // DELETE /api/v1/operations/backups/:id
  router.delete('/backups/:id', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid backup ID.');
    }

    const existing = db
      .prepare('SELECT id, workspace_id, scope FROM system_backups WHERE id = ?')
      .get(id) as unknown as { id: number; workspace_id: number | null; scope: string } | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'BACKUP_NOT_FOUND', 'Backup snapshot not found.');
    }
    if (existing.scope !== 'full_instance' && existing.workspace_id !== scope.workspaceId) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Backup snapshot belongs to another workspace.');
    }

    db.prepare('DELETE FROM system_backups WHERE id = ?').run(id);
    return sendApiSuccess(res, { deleted: true, id });
  });

  // GET /api/v1/operations/updates — Update Center release history & security policy
  router.get('/updates', (req, res) => {
    const scope = authorizeOpsScope(req, res, false);
    if (!scope) return;

    const rows = db
      .prepare(
        `SELECT * FROM system_update_releases
         WHERE workspace_id = ?
         ORDER BY id DESC
         LIMIT 30`
      )
      .all(scope.workspaceId) as unknown as Array<Record<string, unknown>>;

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      current_version: config.targetVersion,
      policy: {
        allow_unsigned_updates: config.allowUnsignedUpdates,
        has_trusted_public_key: Boolean(config.trustedUpdatePublicKey),
        trusted_hosts: ['releases.tezizone.in', 'updates.tezizone.in', 'github.com', 'objects.githubusercontent.com'],
      },
      releases: rows.map(serializeUpdateRelease),
    });
  });

  // POST /api/v1/operations/updates/verify — verify signed manifest (blocks unsigned & untrusted)
  router.post('/updates/verify', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const version = typeof body.version === 'string' ? body.version.trim() : '';
    const channel = body.channel === 'security_patch' ? 'security_patch' : 'stable';
    const sourceUrl = typeof body.source_url === 'string' ? body.source_url.trim() : '';
    const artifactSha256 = typeof body.artifact_sha256 === 'string' ? body.artifact_sha256.trim() : '';
    const signatureAlgRaw = String(body.signature_alg || 'none').toLowerCase();
    const signatureAlg =
      signatureAlgRaw === 'ed25519' || signatureAlgRaw === 'hmac-sha256'
        ? signatureAlgRaw
        : 'none';
    const signatureValue = typeof body.signature_value === 'string' ? body.signature_value.trim() : '';
    const releaseNotes = typeof body.release_notes === 'string' ? body.release_notes.trim() : '';
    const overridePublicKeyPem =
      config.profile !== 'production' && typeof body.trusted_public_key_pem === 'string'
        ? body.trusted_public_key_pem
        : undefined;

    if (!version) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Release version string is required.');
    }
    if (!/^[a-fA-F0-9]{64}$/.test(artifactSha256)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'artifact_sha256 must be a valid 64-character SHA-256 hex digest.'
      );
    }

    const result = verifyAndRecordUpdateManifest(db, config, {
      workspaceId: scope.workspaceId,
      userId: scope.auth.userId,
      version,
      channel,
      sourceUrl,
      artifactSha256,
      signatureAlg,
      signatureValue,
      releaseNotes,
      overridePublicKeyPem,
    });

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: scope.auth.userId,
      action: result.accepted ? 'operations.update.verified' : 'operations.update.blocked',
      targetType: 'system_update_release',
      targetId: result.release.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        version: result.release.version,
        status: result.release.status,
        signature_alg: result.release.signature_alg,
        trusted_source: result.release.trusted_source,
      },
    });

    if (!result.accepted) {
      return sendApiError(
        res,
        422,
        result.errorCode || 'UPDATE_MANIFEST_BLOCKED',
        result.release.block_reason || 'Update manifest rejected by security policy.',
        { release: result.release }
      );
    }

    return sendApiSuccess(res, { release: result.release }, 201);
  });

  // POST /api/v1/operations/updates/:id/apply — enforce preflight backup before applying verified release
  router.post('/updates/:id/apply', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid release ID.');
    }

    try {
      const outcome = applyVerifiedUpdateWithPreflight(db, config, {
        workspaceId: scope.workspaceId,
        releaseId: id,
        userId: scope.auth.userId,
      });

      recordAuditLog(db, {
        workspaceId: scope.workspaceId,
        actorUserId: scope.auth.userId,
        action: 'operations.update.applied',
        targetType: 'system_update_release',
        targetId: id,
        ipAddress: extractClientIp(req),
        sanitizedMeta: {
          version: outcome.release.version,
          preflight_backup_id: outcome.preflightBackup.id,
        },
      });

      return sendApiSuccess(res, outcome);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'UPDATE_APPLY_FAILED';
      if (code === 'UPDATE_NOT_FOUND') {
        return sendApiError(res, 404, 'UPDATE_NOT_FOUND', 'Update release record not found.');
      }
      if (code === 'WORKSPACE_FORBIDDEN') {
        return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Update release belongs to another workspace.');
      }
      return sendApiError(
        res,
        422,
        'UPDATE_NOT_VERIFIED',
        'Only cryptographically verified releases from trusted sources can be applied.'
      );
    }
  });

  // POST /api/v1/operations/updates/:id/rollback-rehearsal — verify backup restore + reversible migration down/up
  router.post('/updates/:id/rollback-rehearsal', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid release ID.');
    }

    try {
      const outcome = rehearseUpdateRollback(db, {
        workspaceId: scope.workspaceId,
        releaseId: id,
      });

      recordAuditLog(db, {
        workspaceId: scope.workspaceId,
        actorUserId: scope.auth.userId,
        action: 'operations.update.rollback_rehearsed',
        targetType: 'system_update_release',
        targetId: id,
        ipAddress: extractClientIp(req),
        sanitizedMeta: {
          version: outcome.release.version,
          migration_rollback_tested: outcome.migration_rollback_tested,
        },
      });

      return sendApiSuccess(res, outcome);
    } catch (err) {
      const code = err instanceof Error ? err.message : 'ROLLBACK_REHEARSAL_FAILED';
      if (code === 'UPDATE_NOT_FOUND') {
        return sendApiError(res, 404, 'UPDATE_NOT_FOUND', 'Update release record not found.');
      }
      if (code === 'WORKSPACE_FORBIDDEN') {
        return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Update release belongs to another workspace.');
      }
      return sendApiError(
        res,
        422,
        code,
        'Apply update with a preflight backup before running rollback rehearsal.'
      );
    }
  });

  // GET /api/v1/operations/release-readiness — Batch 12 end-to-end readiness & dependency inventory
  router.get('/release-readiness', (req, res) => {
    const scope = authorizeOpsScope(req, res, false);
    if (!scope) return;

    res.setHeader('Cache-Control', 'no-store');
    const readiness = evaluateReleaseReadiness(db, config, process.cwd());
    return sendApiSuccess(res, readiness);
  });

  // POST /api/v1/operations/release-package — build verified, secret-free release manifest (owner-only, non-demo)
  router.post('/release-package', (req, res) => {
    const scope = authorizeOpsScope(req, res, true);
    if (!scope) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const writeArchive = body.write_archive === true;

    try {
      const packaged = buildReleaseManifestAndTarball(process.cwd(), config, {
        writeArchive,
      });

      recordAuditLog(db, {
        workspaceId: scope.workspaceId,
        actorUserId: scope.auth.userId,
        action: 'operations.release.packaged',
        targetType: 'release_manifest',
        targetId: packaged.manifest.version,
        ipAddress: extractClientIp(req),
        sanitizedMeta: {
          version: packaged.manifest.version,
          file_count: packaged.manifest.file_count,
          archive_sha256: packaged.manifest.archive_sha256,
          signature_alg: packaged.manifest.signature_alg,
          write_archive: writeArchive,
        },
      });

      res.setHeader('Cache-Control', 'no-store');
      return sendApiSuccess(res, {
        manifest: packaged.manifest,
        archive_written: writeArchive,
      });
    } catch (err) {
      return sendApiError(
        res,
        422,
        'RELEASE_PACKAGING_BLOCKED',
        err instanceof Error ? err.message : 'Release packaging blocked by safety checks.'
      );
    }
  });

  return router;
}
