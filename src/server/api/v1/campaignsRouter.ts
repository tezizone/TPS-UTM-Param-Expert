import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  assertWorkspaceAccess,
  extractClientIp,
  requireAuth,
  type AuthenticatedSession,
} from '../../auth/policies.ts';
import { generateSecureToken } from '../../auth/crypto.ts';
import { recordAuditLog } from '../../db/auditAndDemo.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';
import {
  DEFAULT_UTM_RULES,
  transformIframeUrl,
  type UtmParameterRules,
} from '../../../shared/utmEngine.ts';
import {
  buildCampaignUrl,
  PLATFORM_PRESETS,
  previewCampaignCsvImport,
  type PlatformPresetKey,
} from '../../../shared/campaigns.ts';
import {
  generateHtmlInstallSnippet,
  generatePhpInstallSnippet,
  getCompiledSdkArtifact,
} from '../../sdk/sdkBundle.ts';
import { recordServerRedirectEvent } from '../../analytics/ingestionService.ts';

interface ProjectRow {
  id: number;
  workspace_id: number;
  public_ingest_key: string;
  name: string;
  primary_landing_url: string;
  timezone: string;
  consent_required: number;
  allow_signed_url_mutation: number;
  parameter_rules_json: string;
}

function parseProjectRules(project: ProjectRow): UtmParameterRules {
  try {
    const parsed = JSON.parse(project.parameter_rules_json) as Partial<UtmParameterRules>;
    return {
      ...DEFAULT_UTM_RULES,
      ...parsed,
      allowSignedUrlMutation: project.allow_signed_url_mutation === 1,
    };
  } catch {
    return {
      ...DEFAULT_UTM_RULES,
      allowSignedUrlMutation: project.allow_signed_url_mutation === 1,
    };
  }
}

/**
 * Returns the exact set of approved origins & hostnames for a project to prevent open redirects:
 * - Verified domains (`status = 'verified'`)
 * - Approved origins configured on enabled iframes
 * - Origin of the project's primary_landing_url (if configured)
 */
export function getApprovedProjectDestinations(
  db: DatabaseSync,
  project: ProjectRow
): { approvedOrigins: Set<string>; verifiedHosts: Set<string> } {
  const approvedOrigins = new Set<string>();
  const verifiedHosts = new Set<string>();

  if (project.primary_landing_url) {
    try {
      const u = new URL(project.primary_landing_url);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        approvedOrigins.add(u.origin.toLowerCase());
      }
    } catch {
      // Ignore invalid stored URL
    }
  }

  const domains = db
    .prepare(
      "SELECT hostname FROM verified_domains WHERE project_id = ? AND workspace_id = ? AND status = 'verified'"
    )
    .all(project.id, project.workspace_id) as unknown as Array<{ hostname: string }>;
  for (const d of domains) {
    verifiedHosts.add(d.hostname.toLowerCase());
  }

  const iframes = db
    .prepare(
      'SELECT approved_origins_json FROM iframe_configs WHERE project_id = ? AND workspace_id = ? AND enabled = 1'
    )
    .all(project.id, project.workspace_id) as unknown as Array<{ approved_origins_json: string }>;
  for (const ifr of iframes) {
    try {
      const list = JSON.parse(ifr.approved_origins_json || '[]') as string[];
      for (const origin of list) {
        approvedOrigins.add(origin.toLowerCase());
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  return { approvedOrigins, verifiedHosts };
}

export function isApprovedRedirectDestination(
  db: DatabaseSync,
  project: ProjectRow,
  destinationUrl: string
): { allowed: boolean; parsed: URL | null; reason?: string } {
  const trimmed = destinationUrl.trim();
  if (!trimmed || trimmed.startsWith('//') || /^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return { allowed: false, parsed: null, reason: 'Destination URL must use http:// or https://.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, parsed: null, reason: 'Destination URL is not a valid absolute URL.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, parsed: null, reason: 'Destination URL must use http:// or https://.' };
  }

  // Never allow credentials embedded in redirect destination URL
  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      parsed: null,
      reason: 'Redirect destination URLs may not include embedded credentials.',
    };
  }

  const { approvedOrigins, verifiedHosts } = getApprovedProjectDestinations(db, project);
  const originLower = parsed.origin.toLowerCase();
  const hostLower = parsed.hostname.toLowerCase();

  if (approvedOrigins.has(originLower) || verifiedHosts.has(hostLower)) {
    return { allowed: true, parsed };
  }

  return {
    allowed: false,
    parsed: null,
    reason:
      'Open-redirect protection: destination host must match a verified project domain, primary landing URL origin, or an approved iframe origin.',
  };
}

function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

const VALID_PRESETS = new Set<PlatformPresetKey>([
  'google',
  'meta',
  'linkedin',
  'bing',
  'email',
  'custom',
]);

export function createCampaignsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  const loadAuthorizedProject = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession,
    projectId: number
  ): { project: ProjectRow; role: string } | null => {
    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as unknown as ProjectRow | undefined;
    if (!project) {
      sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      return null;
    }
    const access = assertWorkspaceAccess(db, auth, project.workspace_id, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'You do not have access to this project.');
      return null;
    }
    return { project, role: access.role };
  };

  // GET /api/v1/campaigns/presets
  router.get('/presets', (_req, res) => {
    return sendApiSuccess(res, PLATFORM_PRESETS);
  });

  // GET /api/v1/campaigns — list workspace campaigns (optionally filtered by project_id)
  router.get('/', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;

    if (projectId !== null) {
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
      }
      if (!loadAuthorizedProject(req, res, auth, projectId)) return;
    }

    const sql = projectId
      ? `SELECT c.*,
                p.name AS project_name,
                (SELECT r.slug FROM managed_redirects r WHERE r.campaign_id = c.id ORDER BY r.id DESC LIMIT 1) AS redirect_slug,
                (SELECT COALESCE(SUM(r.hit_count), 0) FROM managed_redirects r WHERE r.campaign_id = c.id) AS redirect_hits
         FROM campaigns c
         JOIN projects p ON p.id = c.project_id
         WHERE c.workspace_id = ? AND c.project_id = ?
         ORDER BY c.id DESC`
      : `SELECT c.*,
                p.name AS project_name,
                (SELECT r.slug FROM managed_redirects r WHERE r.campaign_id = c.id ORDER BY r.id DESC LIMIT 1) AS redirect_slug,
                (SELECT COALESCE(SUM(r.hit_count), 0) FROM managed_redirects r WHERE r.campaign_id = c.id) AS redirect_hits
         FROM campaigns c
         JOIN projects p ON p.id = c.project_id
         WHERE c.workspace_id = ?
         ORDER BY c.id DESC`;

    const rows = (
      projectId
        ? db.prepare(sql).all(auth.activeWorkspaceId, projectId)
        : db.prepare(sql).all(auth.activeWorkspaceId)
    ) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(
      res,
      rows.map((r) => ({
        ...r,
        custom_params: JSON.parse(String(r.custom_params_json || '{}')),
      }))
    );
  });

  // POST /api/v1/campaigns — create campaign with validation & deterministic generated_url
  router.post('/', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid project_id is required.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester', 'analyst'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Read-only members cannot create campaigns.');
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const presetRaw = String(body.platform_preset || 'custom').toLowerCase() as PlatformPresetKey;
    const platformPreset: PlatformPresetKey = VALID_PRESETS.has(presetRaw) ? presetRaw : 'custom';
    const destinationUrl =
      typeof body.destination_url === 'string' ? body.destination_url.trim() : '';
    const utmSource = typeof body.utm_source === 'string' ? body.utm_source.trim() : '';
    const utmMedium = typeof body.utm_medium === 'string' ? body.utm_medium.trim() : '';
    const utmCampaign = typeof body.utm_campaign === 'string' ? body.utm_campaign.trim() : '';
    const utmTerm = typeof body.utm_term === 'string' ? body.utm_term.trim() : '';
    const utmContent = typeof body.utm_content === 'string' ? body.utm_content.trim() : '';
    const utmId = typeof body.utm_id === 'string' ? body.utm_id.trim() : '';
    const clickIdKey = typeof body.click_id_key === 'string' ? body.click_id_key.trim() : '';
    const clickIdValue = typeof body.click_id_value === 'string' ? body.click_id_value.trim() : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 300) : '';
    const templateId =
      body.template_id !== undefined && body.template_id !== null ? Number(body.template_id) : null;

    const customParams: Record<string, string> = {};
    if (body.custom_params && typeof body.custom_params === 'object') {
      for (const [k, v] of Object.entries(body.custom_params as Record<string, unknown>)) {
        if (k.trim() && String(v ?? '').trim()) {
          customParams[k.trim().toLowerCase()] = String(v).trim();
        }
      }
    }

    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Campaign name must be 2–80 characters.');
    }

    const rules = parseProjectRules(loaded.project);
    const built = buildCampaignUrl(
      {
        destinationUrl,
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        utmContent,
        utmId,
        clickIdKey,
        clickIdValue,
        customParams,
      },
      rules
    );

    if (!built.valid || !built.generatedUrl) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        built.errors.join(' '),
        { errors: built.errors, warnings: built.warnings }
      );
    }

    const now = new Date().toISOString();
    const insert = db
      .prepare(
        `INSERT INTO campaigns (
           workspace_id, project_id, template_id, name, platform_preset, destination_url,
           utm_source, utm_medium, utm_campaign, utm_term, utm_content, utm_id,
           click_id_key, click_id_value, custom_params_json, generated_url,
           status, notes, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
      )
      .run(
        loaded.project.workspace_id,
        loaded.project.id,
        templateId && Number.isInteger(templateId) ? templateId : null,
        name,
        platformPreset,
        destinationUrl,
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        utmContent,
        utmId,
        clickIdKey,
        clickIdValue,
        JSON.stringify(customParams),
        built.generatedUrl,
        notes,
        auth.userId,
        now,
        now
      );

    const campaignId = Number(insert.lastInsertRowid);
    recordAuditLog(db, {
      workspaceId: loaded.project.workspace_id,
      actorUserId: auth.userId,
      action: 'campaign.created',
      targetType: 'campaign',
      targetId: campaignId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { project_id: loaded.project.id, name, platform_preset: platformPreset },
    });

    return sendApiSuccess(
      res,
      {
        id: campaignId,
        workspace_id: loaded.project.workspace_id,
        project_id: loaded.project.id,
        name,
        platform_preset: platformPreset,
        destination_url: destinationUrl,
        utm_source: utmSource,
        utm_medium: utmMedium,
        utm_campaign: utmCampaign,
        utm_term: utmTerm,
        utm_content: utmContent,
        utm_id: utmId,
        click_id_key: clickIdKey,
        click_id_value: clickIdValue,
        custom_params: customParams,
        generated_url: built.generatedUrl,
        warnings: built.warnings,
        status: 'active',
        created_at: now,
      },
      201
    );
  });

  // PATCH /api/v1/campaigns/:campaignId
  router.patch('/:campaignId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const campaignId = Number(req.params.campaignId);
    const existing = db
      .prepare('SELECT * FROM campaigns WHERE id = ?')
      .get(campaignId) as unknown as (Record<string, unknown> & { workspace_id: number; project_id: number }) | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found.');
    }
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (!['owner_admin', 'developer_tester', 'analyst'].includes(access.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to update campaigns.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const status =
      body.status === 'active' || body.status === 'paused' || body.status === 'archived'
        ? body.status
        : String(existing.status);
    const name =
      typeof body.name === 'string' && body.name.trim().length >= 2
        ? body.name.trim().slice(0, 80)
        : String(existing.name);

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE campaigns SET name = ?, status = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
    ).run(name, status, now, campaignId, existing.workspace_id);

    return sendApiSuccess(res, { id: campaignId, name, status, updated_at: now });
  });

  // DELETE /api/v1/campaigns/:campaignId
  router.delete('/:campaignId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const campaignId = Number(req.params.campaignId);
    const existing = db
      .prepare('SELECT id, workspace_id, name FROM campaigns WHERE id = ?')
      .get(campaignId) as unknown as { id: number; workspace_id: number; name: string } | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found.');
    }
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (!['owner_admin', 'developer_tester'].includes(access.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to delete campaigns.');
    }

    db.prepare('DELETE FROM campaigns WHERE id = ? AND workspace_id = ?').run(
      existing.id,
      existing.workspace_id
    );
    recordAuditLog(db, {
      workspaceId: existing.workspace_id,
      actorUserId: auth.userId,
      action: 'campaign.deleted',
      targetType: 'campaign',
      targetId: existing.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name: existing.name },
    });

    return sendApiSuccess(res, { deleted: true, id: existing.id });
  });

  // ==================== CAMPAIGN TEMPLATES ====================
  router.get('/templates', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;
    if (projectId !== null && !loadAuthorizedProject(req, res, auth, projectId)) return;

    const rows = (
      projectId
        ? db
            .prepare(
              'SELECT * FROM campaign_templates WHERE workspace_id = ? AND project_id = ? ORDER BY id DESC'
            )
            .all(auth.activeWorkspaceId, projectId)
        : db
            .prepare('SELECT * FROM campaign_templates WHERE workspace_id = ? ORDER BY id DESC')
            .all(auth.activeWorkspaceId)
    ) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(
      res,
      rows.map((r) => ({
        ...r,
        custom_params: JSON.parse(String(r.custom_params_json || '{}')),
      }))
    );
  });

  router.post('/templates', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid project_id is required.');
    }
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester', 'analyst'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to create templates.');
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Template name must be 2–80 characters.');
    }
    const presetRaw = String(body.platform_preset || 'custom').toLowerCase() as PlatformPresetKey;
    const platformPreset: PlatformPresetKey = VALID_PRESETS.has(presetRaw) ? presetRaw : 'custom';

    const now = new Date().toISOString();
    const insert = db
      .prepare(
        `INSERT INTO campaign_templates (
           workspace_id, project_id, name, platform_preset, utm_source, utm_medium,
           utm_campaign_pattern, utm_term, utm_content, custom_params_json,
           created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        loaded.project.workspace_id,
        loaded.project.id,
        name,
        platformPreset,
        String(body.utm_source || '').trim(),
        String(body.utm_medium || '').trim(),
        String(body.utm_campaign_pattern || '').trim(),
        String(body.utm_term || '').trim(),
        String(body.utm_content || '').trim(),
        JSON.stringify(body.custom_params && typeof body.custom_params === 'object' ? body.custom_params : {}),
        auth.userId,
        now,
        now
      );

    return sendApiSuccess(
      res,
      {
        id: Number(insert.lastInsertRowid),
        project_id: loaded.project.id,
        name,
        platform_preset: platformPreset,
        utm_source: String(body.utm_source || '').trim(),
        utm_medium: String(body.utm_medium || '').trim(),
        utm_campaign_pattern: String(body.utm_campaign_pattern || '').trim(),
        created_at: now,
      },
      201
    );
  });

  router.delete('/templates/:templateId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const templateId = Number(req.params.templateId);
    const existing = db
      .prepare('SELECT id, workspace_id FROM campaign_templates WHERE id = ?')
      .get(templateId) as unknown as { id: number; workspace_id: number } | undefined;
    if (!existing) return sendApiError(res, 404, 'NOT_FOUND', 'Template not found.');
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    if (!['owner_admin', 'developer_tester', 'analyst'].includes(access.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to delete templates.');
    }
    db.prepare('DELETE FROM campaign_templates WHERE id = ? AND workspace_id = ?').run(
      existing.id,
      existing.workspace_id
    );
    return sendApiSuccess(res, { deleted: true, id: existing.id });
  });

  // ==================== BULK CSV IMPORT (PREVIEW + COMMIT) ====================
  router.post('/import/preview', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);
    const csvText = typeof body.csv_text === 'string' ? body.csv_text : '';

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid project_id is required.');
    }
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;

    const preview = previewCampaignCsvImport(csvText, parseProjectRules(loaded.project), 100);
    if (preview.headerError) {
      return sendApiError(res, 422, 'CSV_INVALID', preview.headerError);
    }

    const validCount = preview.rows.filter((r) => r.valid).length;
    return sendApiSuccess(res, {
      total_parsed: preview.totalParsed,
      truncated: preview.truncated,
      valid_count: validCount,
      invalid_count: preview.rows.length - validCount,
      rows: preview.rows,
    });
  });

  router.post('/import/commit', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);
    const csvText = typeof body.csv_text === 'string' ? body.csv_text : '';

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid project_id is required.');
    }
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester', 'analyst'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to import campaigns.');
    }

    const preview = previewCampaignCsvImport(csvText, parseProjectRules(loaded.project), 100);
    if (preview.headerError) {
      return sendApiError(res, 422, 'CSV_INVALID', preview.headerError);
    }

    const validRows = preview.rows.filter((r) => r.valid && r.generatedUrl);
    if (validRows.length === 0) {
      return sendApiError(res, 422, 'CSV_NO_VALID_ROWS', 'No valid campaign rows found to import.');
    }

    const now = new Date().toISOString();
    const stmt = db.prepare(
      `INSERT INTO campaigns (
         workspace_id, project_id, name, platform_preset, destination_url,
         utm_source, utm_medium, utm_campaign, utm_term, utm_content, utm_id,
         custom_params_json, generated_url, status, notes, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, 'active', 'Imported via CSV', ?, ?, ?)`
    );

    db.exec('BEGIN');
    try {
      for (const row of validRows) {
        stmt.run(
          loaded.project.workspace_id,
          loaded.project.id,
          row.name,
          row.platformPreset,
          row.destinationUrl,
          row.utmSource,
          row.utmMedium,
          row.utmCampaign,
          row.utmTerm,
          row.utmContent,
          row.utmId,
          row.generatedUrl!,
          auth.userId,
          now,
          now
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    recordAuditLog(db, {
      workspaceId: loaded.project.workspace_id,
      actorUserId: auth.userId,
      action: 'campaign.csv_imported',
      targetType: 'project',
      targetId: loaded.project.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        imported: validRows.length,
        skipped: preview.rows.length - validRows.length,
      },
    });

    return sendApiSuccess(
      res,
      {
        imported_count: validRows.length,
        skipped_count: preview.rows.length - validRows.length,
      },
      201
    );
  });

  // ==================== MANAGED REDIRECTS (NO OPEN REDIRECTS) ====================
  router.get('/redirects', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = req.query.project_id ? Number(req.query.project_id) : null;
    if (projectId !== null && !loadAuthorizedProject(req, res, auth, projectId)) return;

    const sql = projectId
      ? `SELECT r.*, p.name AS project_name, c.name AS campaign_name
         FROM managed_redirects r
         JOIN projects p ON p.id = r.project_id
         LEFT JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.workspace_id = ? AND r.project_id = ?
         ORDER BY r.id DESC`
      : `SELECT r.*, p.name AS project_name, c.name AS campaign_name
         FROM managed_redirects r
         JOIN projects p ON p.id = r.project_id
         LEFT JOIN campaigns c ON c.id = r.campaign_id
         WHERE r.workspace_id = ?
         ORDER BY r.id DESC`;

    const rows = (
      projectId
        ? db.prepare(sql).all(auth.activeWorkspaceId, projectId)
        : db.prepare(sql).all(auth.activeWorkspaceId)
    ) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(
      res,
      rows.map((r) => ({
        ...r,
        allow_query_merge: r.allow_query_merge === 1,
        enabled: r.enabled === 1,
        redirect_path: `/r/${String(r.slug)}`,
      }))
    );
  });

  router.post('/redirects', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Valid project_id is required.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Creating managed redirects requires Owner/Admin or Developer/Tester role.'
      );
    }

    let destinationUrl =
      typeof body.destination_url === 'string' ? body.destination_url.trim() : '';
    const campaignId =
      body.campaign_id !== undefined && body.campaign_id !== null ? Number(body.campaign_id) : null;

    if (campaignId !== null) {
      const camp = db
        .prepare('SELECT id, generated_url FROM campaigns WHERE id = ? AND project_id = ? AND workspace_id = ?')
        .get(campaignId, loaded.project.id, loaded.project.workspace_id) as unknown as
        | { id: number; generated_url: string }
        | undefined;
      if (!camp) {
        return sendApiError(res, 404, 'CAMPAIGN_NOT_FOUND', 'Linked campaign not found in this project.');
      }
      if (!destinationUrl) destinationUrl = camp.generated_url;
    }

    const approval = isApprovedRedirectDestination(db, loaded.project, destinationUrl);
    if (!approval.allowed) {
      return sendApiError(
        res,
        422,
        'DESTINATION_NOT_APPROVED',
        approval.reason || 'Destination URL is not an approved project destination.'
      );
    }

    const rawSlug = typeof body.slug === 'string' && body.slug.trim() ? body.slug : generateSecureToken(6);
    const slug = normalizeSlug(rawSlug);
    if (slug.length < 3) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Redirect slug must be at least 3 characters.');
    }

    const allowQueryMerge = body.allow_query_merge !== false;
    const now = new Date().toISOString();

    try {
      const insert = db
        .prepare(
          `INSERT INTO managed_redirects (
             workspace_id, project_id, campaign_id, slug, destination_url,
             allow_query_merge, hit_count, enabled, created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`
        )
        .run(
          loaded.project.workspace_id,
          loaded.project.id,
          campaignId,
          slug,
          destinationUrl,
          allowQueryMerge ? 1 : 0,
          auth.userId,
          now,
          now
        );

      const redirectId = Number(insert.lastInsertRowid);
      recordAuditLog(db, {
        workspaceId: loaded.project.workspace_id,
        actorUserId: auth.userId,
        action: 'redirect.created',
        targetType: 'managed_redirect',
        targetId: redirectId,
        ipAddress: extractClientIp(req),
        sanitizedMeta: { slug, destination_origin: approval.parsed?.origin },
      });

      return sendApiSuccess(
        res,
        {
          id: redirectId,
          project_id: loaded.project.id,
          campaign_id: campaignId,
          slug,
          redirect_path: `/r/${slug}`,
          destination_url: destinationUrl,
          allow_query_merge: allowQueryMerge,
          hit_count: 0,
          enabled: true,
          created_at: now,
        },
        201
      );
    } catch (err) {
      return sendApiError(
        res,
        409,
        'SLUG_CONFLICT',
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'This redirect slug is already taken.'
          : 'Unable to create managed redirect.'
      );
    }
  });

  router.patch('/redirects/:redirectId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const redirectId = Number(req.params.redirectId);
    const existing = db
      .prepare('SELECT id, workspace_id, enabled FROM managed_redirects WHERE id = ?')
      .get(redirectId) as unknown as { id: number; workspace_id: number; enabled: number } | undefined;

    if (!existing) return sendApiError(res, 404, 'NOT_FOUND', 'Managed redirect not found.');
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    if (!['owner_admin', 'developer_tester'].includes(access.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to update redirects.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled === 1;
    const now = new Date().toISOString();
    db.prepare('UPDATE managed_redirects SET enabled = ?, updated_at = ? WHERE id = ?').run(
      enabled ? 1 : 0,
      now,
      existing.id
    );
    return sendApiSuccess(res, { id: existing.id, enabled, updated_at: now });
  });

  router.delete('/redirects/:redirectId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const redirectId = Number(req.params.redirectId);
    const existing = db
      .prepare('SELECT id, workspace_id FROM managed_redirects WHERE id = ?')
      .get(redirectId) as unknown as { id: number; workspace_id: number } | undefined;

    if (!existing) return sendApiError(res, 404, 'NOT_FOUND', 'Managed redirect not found.');
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    if (!['owner_admin', 'developer_tester'].includes(access.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to delete redirects.');
    }

    db.prepare('DELETE FROM managed_redirects WHERE id = ? AND workspace_id = ?').run(
      existing.id,
      existing.workspace_id
    );
    return sendApiSuccess(res, { deleted: true, id: existing.id });
  });

  router.get('/redirects/:redirectId/hits', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const redirectId = Number(req.params.redirectId);
    const existing = db
      .prepare('SELECT id, workspace_id, hit_count FROM managed_redirects WHERE id = ?')
      .get(redirectId) as unknown as { id: number; workspace_id: number; hit_count: number } | undefined;

    if (!existing) return sendApiError(res, 404, 'NOT_FOUND', 'Managed redirect not found.');
    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');

    const hits = db
      .prepare(
        `SELECT id, resolved_url, referer_host, user_agent, is_test, created_at
         FROM redirect_hits
         WHERE redirect_id = ? AND workspace_id = ?
         ORDER BY id DESC
         LIMIT 50`
      )
      .all(existing.id, existing.workspace_id) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(res, {
      redirect_id: existing.id,
      total_hits: existing.hit_count,
      hits,
    });
  });

  return router;
}

/**
 * Public allowlisted managed redirect handler (/r/:slug).
 * Strictly prevents open redirects: ignores any query param attempting to override host/destination,
 * re-validates destination against currently approved project origins/domains, merges ONLY allowlisted
 * UTM/click-id keys, counts hits separately in redirect_hits, and issues HTTP 302.
 */
export function createPublicRedirectRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();

  router.get('/:slug', (req, res) => {
    const slug = normalizeSlug(req.params.slug || '');
    if (!slug) {
      return sendApiError(res, 404, 'REDIRECT_NOT_FOUND', 'Managed redirect not found.');
    }

    const redir = db
      .prepare('SELECT * FROM managed_redirects WHERE slug = ? AND enabled = 1')
      .get(slug) as unknown as
      | {
          id: number;
          workspace_id: number;
          project_id: number;
          campaign_id: number | null;
          slug: string;
          destination_url: string;
          allow_query_merge: number;
        }
      | undefined;

    if (!redir) {
      return sendApiError(res, 404, 'REDIRECT_NOT_FOUND', 'Managed redirect not found or disabled.');
    }

    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(redir.project_id) as unknown as ProjectRow | undefined;

    if (!project) {
      return sendApiError(res, 404, 'REDIRECT_NOT_FOUND', 'Redirect project no longer exists.');
    }

    // Defense-in-depth: re-check allowlisted destination on every redirect hit
    const approval = isApprovedRedirectDestination(db, project, redir.destination_url);
    if (!approval.allowed || !approval.parsed) {
      return sendApiError(
        res,
        403,
        'REDIRECT_DESTINATION_NOT_APPROVED',
        'Managed redirect destination is no longer approved by project security policy.'
      );
    }

    let finalUrl = approval.parsed.href;
    const rawQueryIndex = req.originalUrl.indexOf('?');
    if (redir.allow_query_merge === 1 && rawQueryIndex !== -1) {
      const incomingQuery = req.originalUrl.slice(rawQueryIndex);
      const syntheticLanding = `https://redirect.invalid/${incomingQuery}`;
      const rules = parseProjectRules(project);
      const merged = transformIframeUrl({
        landingUrl: syntheticLanding,
        iframeSrc: finalUrl,
        approvedOrigins: [approval.parsed.origin],
        rules,
      });
      if (merged.status === 'transformed') {
        finalUrl = merged.outputUrl;
      }
    }

    // Double-check host/origin did not change after merge
    try {
      const checkFinal = new URL(finalUrl);
      if (checkFinal.origin.toLowerCase() !== approval.parsed.origin.toLowerCase()) {
        return sendApiError(res, 403, 'REDIRECT_ORIGIN_MISMATCH', 'Redirect origin mismatch blocked.');
      }
    } catch {
      return sendApiError(res, 500, 'REDIRECT_ERROR', 'Invalid redirect target.');
    }

    const now = new Date().toISOString();
    let refererHost = '';
    const refHeader = req.header('referer');
    if (refHeader) {
      try {
        refererHost = new URL(refHeader).hostname;
      } catch {
        refererHost = '';
      }
    }
    const isTest = req.query.tps_test === '1' ? 1 : 0;

    db.prepare(
      'UPDATE managed_redirects SET hit_count = hit_count + 1, last_hit_at = ? WHERE id = ?'
    ).run(now, redir.id);

    const hitInsert = db
      .prepare(
        `INSERT INTO redirect_hits (
           workspace_id, project_id, redirect_id, campaign_id,
           resolved_url, referer_host, user_agent, is_test, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        redir.workspace_id,
        redir.project_id,
        redir.id,
        redir.campaign_id,
        finalUrl,
        refererHost,
        (req.header('user-agent') || '').slice(0, 200),
        isTest,
        now
      );

    // Batch 07: record real server-side redirect_hit event into analytics_events & rollups
    recordServerRedirectEvent(db, config, {
      projectId: redir.project_id,
      redirectHitId: Number(hitInsert.lastInsertRowid),
      redirectSlug: redir.slug,
      campaignId: redir.campaign_id,
      resolvedUrl: finalUrl,
      refererHost,
      userAgent: (req.header('user-agent') || '').slice(0, 200),
      isTest: isTest === 1,
      occurredAt: now,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    return res.redirect(302, finalUrl);
  });

  return router;
}

export function createSdkRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();

  // Public metadata about the compiled core SDK artifact (no secrets)
  router.get('/metadata', (_req, res) => {
    const artifact = getCompiledSdkArtifact();
    return sendApiSuccess(res, {
      version: artifact.version,
      filename: artifact.filename,
      script_path: '/sdk/v1/tps-utm.min.js',
      raw_bytes: artifact.rawBytes,
      gzip_bytes: artifact.gzipBytes,
      target_max_gzip_bytes: artifact.targetMaxGzipBytes,
      within_budget: artifact.withinBudget,
      sri_sha256: artifact.sriSha256,
      collector_endpoint: '/api/v1/events/ingest',
      telemetry_note:
        'Batched telemetry ingestion is active at POST /api/v1/events/ingest with origin validation, consent gating, and server-side live/test separation.',
      demo_fixtures: {
        landing_page:
          '/demo-fixtures/landing.html?utm_source=google&utm_medium=cpc&utm_campaign=batch04_demo',
        iframe_form: '/demo-fixtures/iframe-form.html',
      },
    });
  });

  // Authenticated project-scoped snippet generator
  router.get('/projects/:projectId/snippet', requireAuth(db, config), (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project ID.');
    }

    const project = db
      .prepare('SELECT * FROM projects WHERE id = ?')
      .get(projectId) as unknown as ProjectRow | undefined;
    if (!project) {
      return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    const access = assertWorkspaceAccess(db, auth, project.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const iframes = db
      .prepare(
        'SELECT dom_element_id, original_src, approved_origins_json FROM iframe_configs WHERE project_id = ? AND workspace_id = ? AND enabled = 1 ORDER BY id ASC'
      )
      .all(project.id, project.workspace_id) as unknown as Array<{
      dom_element_id: string;
      original_src: string;
      approved_origins_json: string;
    }>;

    const parsedIframes = iframes.map((i) => ({
      id: i.dom_element_id,
      originalSrc: i.original_src,
      approvedOrigins: JSON.parse(i.approved_origins_json || '[]') as string[],
    }));

    const artifact = getCompiledSdkArtifact();
    const envAppUrl = process.env.APP_URL || '';
    const baseOrigin =
      envAppUrl && /^https?:\/\//i.test(envAppUrl)
        ? envAppUrl.replace(/\/+$/, '')
        : `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const sdkScriptUrl = `${baseOrigin}/sdk/v1/tps-utm.min.js`;

    const collectorUrl = `${baseOrigin}/api/v1/events/ingest`;
    const rules = parseProjectRules(project);
    const htmlSnippet = generateHtmlInstallSnippet({
      sdkScriptUrl,
      collectorUrl,
      sriSha256: artifact.sriSha256,
      projectKey: project.public_ingest_key,
      consentRequired: project.consent_required === 1,
      parameterRules: rules as unknown as Record<string, unknown>,
      iframes: parsedIframes,
    });
    const phpSnippet = generatePhpInstallSnippet({
      sdkScriptUrl,
      collectorUrl,
      sriSha256: artifact.sriSha256,
      projectKey: project.public_ingest_key,
      consentRequired: project.consent_required === 1,
      iframes: parsedIframes,
    });

    return sendApiSuccess(res, {
      project_id: project.id,
      project_name: project.name,
      sdk: {
        version: artifact.version,
        script_url: sdkScriptUrl,
        raw_bytes: artifact.rawBytes,
        gzip_bytes: artifact.gzipBytes,
        target_max_gzip_bytes: artifact.targetMaxGzipBytes,
        within_budget: artifact.withinBudget,
        sri_sha256: artifact.sriSha256,
      },
      html_snippet: htmlSnippet,
      php_snippet: phpSnippet,
      demo_fixtures: {
        landing_page:
          '/demo-fixtures/landing.html?utm_source=google&utm_medium=cpc&utm_campaign=batch04_demo',
        iframe_form: '/demo-fixtures/iframe-form.html',
      },
    });
  });

  return router;
}
