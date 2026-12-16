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
  normalizeAllowlistKeys,
  normalizeOriginList,
  transformIframeUrl,
  type UtmParameterRules,
} from '../../../shared/utmEngine.ts';
import {
  normalizeDomainHostname,
  verifyDomainOwnership,
  type DomainVerifierAdapters,
  type VerificationMethod,
} from '../../projects/domainVerifier.ts';

interface ProjectRow {
  id: number;
  workspace_id: number;
  public_ingest_key: string;
  slug: string;
  name: string;
  primary_landing_url: string;
  timezone: string;
  consent_required: number;
  allow_signed_url_mutation: number;
  parameter_rules_json: string;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
}

function slugifyProject(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'project';
}

function parseProjectRules(row: ProjectRow): UtmParameterRules {
  try {
    const parsed = JSON.parse(row.parameter_rules_json) as Partial<UtmParameterRules>;
    return {
      ...DEFAULT_UTM_RULES,
      ...parsed,
      allowSignedUrlMutation: row.allow_signed_url_mutation === 1,
    };
  } catch {
    return {
      ...DEFAULT_UTM_RULES,
      allowSignedUrlMutation: row.allow_signed_url_mutation === 1,
    };
  }
}

function sanitizeIncomingRules(raw: unknown, allowSignedUrlMutation: boolean): UtmParameterRules {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const includeStandardUtms = obj.includeStandardUtms !== false;
  const enabledStandardUtms = Array.isArray(obj.enabledStandardUtms)
    ? normalizeAllowlistKeys(obj.enabledStandardUtms.map(String))
    : DEFAULT_UTM_RULES.enabledStandardUtms;
  const approvedClickIds = Array.isArray(obj.approvedClickIds)
    ? normalizeAllowlistKeys(obj.approvedClickIds.map(String))
    : DEFAULT_UTM_RULES.approvedClickIds;
  const customAllowlistKeys = Array.isArray(obj.customAllowlistKeys)
    ? normalizeAllowlistKeys(obj.customAllowlistKeys.map(String))
    : [];

  return {
    includeStandardUtms,
    enabledStandardUtms,
    approvedClickIds,
    customAllowlistKeys,
    allowSignedUrlMutation,
    signedUrlIndicatorKeys: DEFAULT_UTM_RULES.signedUrlIndicatorKeys,
  };
}

function validateSafeUrlOrRelative(raw: string, allowRelative: boolean): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) return false;
  try {
    const parsed = allowRelative ? new URL(trimmed, 'https://placeholder.invalid') : new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function createProjectsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  verifierAdapters?: DomainVerifierAdapters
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
      .get(projectId) as ProjectRow | undefined;

    if (!project) {
      sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, project.workspace_id, req);
    if (!access.allowed) {
      sendApiError(
        res,
        403,
        'WORKSPACE_FORBIDDEN',
        'You do not have access to this project.'
      );
      return null;
    }
    return { project, role: access.role };
  };

  // GET /api/v1/projects — list projects in active workspace
  router.get('/', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const requestedWs = req.query.workspace_id
      ? Number(req.query.workspace_id)
      : auth.activeWorkspaceId;

    if (!Number.isInteger(requestedWs) || requestedWs <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace_id.');
    }
    const access = assertWorkspaceAccess(db, auth, requestedWs, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const projects = db
      .prepare(
        `SELECT p.*,
                (SELECT COUNT(*) FROM verified_domains d WHERE d.project_id = p.id AND d.status = 'verified') AS verified_domain_count,
                (SELECT COUNT(*) FROM verified_domains d WHERE d.project_id = p.id) AS total_domain_count,
                (SELECT COUNT(*) FROM iframe_configs i WHERE i.project_id = p.id AND i.enabled = 1) AS active_iframe_count
         FROM projects p
         WHERE p.workspace_id = ?
         ORDER BY p.id DESC`
      )
      .all(requestedWs) as unknown as Array<
      ProjectRow & {
        verified_domain_count: number;
        total_domain_count: number;
        active_iframe_count: number;
      }
    >;

    return sendApiSuccess(
      res,
      projects.map((p) => ({
        id: p.id,
        workspace_id: p.workspace_id,
        public_ingest_key: p.public_ingest_key,
        slug: p.slug,
        name: p.name,
        primary_landing_url: p.primary_landing_url,
        timezone: p.timezone,
        consent_required: p.consent_required === 1,
        allow_signed_url_mutation: p.allow_signed_url_mutation === 1,
        parameter_rules: parseProjectRules(p),
        status: p.status,
        verified_domain_count: p.verified_domain_count,
        total_domain_count: p.total_domain_count,
        active_iframe_count: p.active_iframe_count,
        created_at: p.created_at,
        updated_at: p.updated_at,
      }))
    );
  });

  // POST /api/v1/projects — create workspace-scoped project
  router.post('/', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    if (!['owner_admin', 'developer_tester'].includes(auth.role)) {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Creating projects requires Owner/Admin or Developer/Tester role.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const primaryLandingUrl =
      typeof body.primary_landing_url === 'string' ? body.primary_landing_url.trim() : '';
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim()
        : auth.activeWorkspaceTimezone;
    const consentRequired = body.consent_required !== false;
    const allowSignedUrlMutation = body.allow_signed_url_mutation === true;

    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Project name must be 2–80 characters.');
    }
    if (primaryLandingUrl && !validateSafeUrlOrRelative(primaryLandingUrl, false)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Primary landing URL must be a valid HTTP(S) URL.'
      );
    }

    try {
      Intl.DateTimeFormat('en-US', { timeZone: timezone });
    } catch {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported IANA timezone.');
    }

    const rules = sanitizeIncomingRules(body.parameter_rules, allowSignedUrlMutation);
    const now = new Date().toISOString();
    let slug = slugifyProject(name);
    if (
      db
        .prepare('SELECT id FROM projects WHERE workspace_id = ? AND slug = ?')
        .get(auth.activeWorkspaceId, slug)
    ) {
      slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
    }
    const publicKey = `pk_${generateSecureToken(18)}`;

    const result = db
      .prepare(
        `INSERT INTO projects (
           workspace_id, public_ingest_key, slug, name, primary_landing_url,
           timezone, consent_required, allow_signed_url_mutation, parameter_rules_json,
           status, created_by, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
      .run(
        auth.activeWorkspaceId,
        publicKey,
        slug,
        name,
        primaryLandingUrl,
        timezone,
        consentRequired ? 1 : 0,
        allowSignedUrlMutation ? 1 : 0,
        JSON.stringify(rules),
        auth.userId,
        now,
        now
      );

    const projectId = Number(result.lastInsertRowid);
    recordAuditLog(db, {
      workspaceId: auth.activeWorkspaceId,
      actorUserId: auth.userId,
      action: 'project.created',
      targetType: 'project',
      targetId: projectId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name, timezone },
    });

    return sendApiSuccess(
      res,
      {
        id: projectId,
        workspace_id: auth.activeWorkspaceId,
        public_ingest_key: publicKey,
        slug,
        name,
        primary_landing_url: primaryLandingUrl,
        timezone,
        consent_required: consentRequired,
        allow_signed_url_mutation: allowSignedUrlMutation,
        parameter_rules: rules,
        status: 'active',
        created_at: now,
        updated_at: now,
      },
      201
    );
  });

  // GET /api/v1/projects/:projectId — full project detail + domains + iframes + fixtures + integration snippet + audit history
  router.get('/:projectId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project ID.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    const { project } = loaded;

    const domains = db
      .prepare('SELECT * FROM verified_domains WHERE project_id = ? AND workspace_id = ? ORDER BY id DESC')
      .all(project.id, project.workspace_id) as Array<{
      id: number;
      hostname: string;
      verification_method: VerificationMethod;
      verification_token: string;
      status: 'pending' | 'verified' | 'failed';
      evidence_json: string;
      last_checked_at: string | null;
      verified_at: string | null;
      created_at: string;
    }>;

    const iframes = db
      .prepare('SELECT * FROM iframe_configs WHERE project_id = ? AND workspace_id = ? ORDER BY id ASC')
      .all(project.id, project.workspace_id) as Array<{
      id: number;
      dom_element_id: string;
      original_src: string;
      approved_origins_json: string;
      enabled: number;
      notes: string;
      created_at: string;
      updated_at: string;
    }>;

    const fixtures = db
      .prepare('SELECT * FROM utm_test_fixtures WHERE project_id = ? AND workspace_id = ? ORDER BY id DESC')
      .all(project.id, project.workspace_id) as Array<{
      id: number;
      name: string;
      landing_url: string;
      iframe_src: string;
      expected_src: string;
      expected_status: string;
      last_result_json: string;
      created_at: string;
    }>;

    const auditLogs = db
      .prepare(
        `SELECT a.id, a.action, a.target_type, a.target_id, a.sanitized_meta, a.created_at,
                u.username AS actor_username
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.actor_user_id
         WHERE a.workspace_id = ?
           AND (
             (a.target_type = 'project' AND a.target_id = ?)
             OR a.action LIKE 'project.%'
             OR a.action LIKE 'domain.%'
             OR a.action LIKE 'iframe.%'
           )
         ORDER BY a.id DESC
         LIMIT 30`
      )
      .all(project.workspace_id, String(project.id)) as Array<{
      id: number;
      action: string;
      target_type: string;
      target_id: string | null;
      sanitized_meta: string;
      created_at: string;
      actor_username: string | null;
    }>;

    const rules = parseProjectRules(project);
    const parsedIframes = iframes.map((i) => ({
      id: i.id,
      dom_element_id: i.dom_element_id,
      original_src: i.original_src,
      approved_origins: JSON.parse(i.approved_origins_json || '[]') as string[],
      enabled: i.enabled === 1,
      notes: i.notes,
      created_at: i.created_at,
      updated_at: i.updated_at,
    }));

    const integrationSettings = {
      projectId: project.id,
      publicIngestKey: project.public_ingest_key,
      timezone: project.timezone,
      consentRequired: project.consent_required === 1,
      parameterRules: rules,
      iframes: parsedIframes
        .filter((i) => i.enabled)
        .map((i) => ({
          id: i.dom_element_id,
          originalSrc: i.original_src,
          approvedOrigins: i.approved_origins,
        })),
      note: 'Website tracking SDK script generation & telemetry collector are scheduled for Batch 04 and Batch 07.',
    };

    return sendApiSuccess(res, {
      project: {
        id: project.id,
        workspace_id: project.workspace_id,
        public_ingest_key: project.public_ingest_key,
        slug: project.slug,
        name: project.name,
        primary_landing_url: project.primary_landing_url,
        timezone: project.timezone,
        consent_required: project.consent_required === 1,
        allow_signed_url_mutation: project.allow_signed_url_mutation === 1,
        parameter_rules: rules,
        status: project.status,
        created_at: project.created_at,
        updated_at: project.updated_at,
      },
      domains: domains.map((d) => ({
        id: d.id,
        hostname: d.hostname,
        verification_method: d.verification_method,
        verification_token: d.verification_token,
        dns_record_host: `_tps-utm-verify.${d.hostname}`,
        well_known_url: `https://${d.hostname}/.well-known/tps-utm-verify.txt`,
        status: d.status,
        evidence: JSON.parse(d.evidence_json || '{}'),
        last_checked_at: d.last_checked_at,
        verified_at: d.verified_at,
        created_at: d.created_at,
      })),
      iframes: parsedIframes,
      fixtures: fixtures.map((f) => ({
        id: f.id,
        name: f.name,
        landing_url: f.landing_url,
        iframe_src: f.iframe_src,
        expected_src: f.expected_src,
        expected_status: f.expected_status,
        last_result: JSON.parse(f.last_result_json || '{}'),
        created_at: f.created_at,
      })),
      integration_settings: integrationSettings,
      audit_history: auditLogs.map((l) => ({
        id: l.id,
        action: l.action,
        target_type: l.target_type,
        target_id: l.target_id,
        actor_username: l.actor_username || 'system',
        meta: JSON.parse(l.sanitized_meta || '{}'),
        created_at: l.created_at,
      })),
    });
  });

  // PATCH /api/v1/projects/:projectId — update settings & parameter rules
  router.patch('/:projectId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project ID.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to update project settings.');
    }

    const { project } = loaded;
    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : project.name;
    const primaryLandingUrl =
      typeof body.primary_landing_url === 'string'
        ? body.primary_landing_url.trim()
        : project.primary_landing_url;
    const timezone =
      typeof body.timezone === 'string' && body.timezone.trim()
        ? body.timezone.trim()
        : project.timezone;
    const consentRequired =
      typeof body.consent_required === 'boolean'
        ? body.consent_required
        : project.consent_required === 1;
    const allowSignedUrlMutation =
      typeof body.allow_signed_url_mutation === 'boolean'
        ? body.allow_signed_url_mutation
        : project.allow_signed_url_mutation === 1;
    const status =
      body.status === 'archived' || body.status === 'active' ? body.status : project.status;

    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Project name must be 2–80 characters.');
    }
    if (primaryLandingUrl && !validateSafeUrlOrRelative(primaryLandingUrl, false)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Primary landing URL must be a valid HTTP(S) URL.'
      );
    }

    const rules = body.parameter_rules
      ? sanitizeIncomingRules(body.parameter_rules, allowSignedUrlMutation)
      : { ...parseProjectRules(project), allowSignedUrlMutation };

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE projects
       SET name = ?, primary_landing_url = ?, timezone = ?, consent_required = ?,
           allow_signed_url_mutation = ?, parameter_rules_json = ?, status = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      name,
      primaryLandingUrl,
      timezone,
      consentRequired ? 1 : 0,
      allowSignedUrlMutation ? 1 : 0,
      JSON.stringify(rules),
      status,
      now,
      project.id,
      project.workspace_id
    );

    recordAuditLog(db, {
      workspaceId: project.workspace_id,
      actorUserId: auth.userId,
      action: 'project.updated',
      targetType: 'project',
      targetId: project.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name, timezone, allow_signed_url_mutation: allowSignedUrlMutation },
    });

    return sendApiSuccess(res, {
      id: project.id,
      name,
      primary_landing_url: primaryLandingUrl,
      timezone,
      consent_required: consentRequired,
      allow_signed_url_mutation: allowSignedUrlMutation,
      parameter_rules: rules,
      status,
      updated_at: now,
    });
  });

  // DELETE /api/v1/projects/:projectId — owner_admin only
  router.delete('/:projectId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project ID.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (loaded.role !== 'owner_admin') {
      return sendApiError(res, 403, 'FORBIDDEN', 'Only owners/admins can delete projects.');
    }

    db.prepare('DELETE FROM projects WHERE id = ? AND workspace_id = ?').run(
      loaded.project.id,
      loaded.project.workspace_id
    );
    recordAuditLog(db, {
      workspaceId: loaded.project.workspace_id,
      actorUserId: auth.userId,
      action: 'project.deleted',
      targetType: 'project',
      targetId: loaded.project.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { name: loaded.project.name },
    });

    return sendApiSuccess(res, { deleted: true, id: loaded.project.id });
  });

  // POST /api/v1/projects/:projectId/domains — ALWAYS starts in 'pending' status (never accepts user-claimed verified status)
  router.post('/:projectId/domains', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project ID.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to manage domains.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const hostname = normalizeDomainHostname(String(body.hostname || ''));
    const method: VerificationMethod =
      body.verification_method === 'well_known_file' ? 'well_known_file' : 'dns_txt';

    if (!hostname) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Please provide a valid domain hostname (e.g. landing.example.com).'
      );
    }

    const token = `tps-utm-verify=${generateSecureToken(18)}`;
    const now = new Date().toISOString();

    try {
      const insert = db
        .prepare(
          `INSERT INTO verified_domains (
             workspace_id, project_id, hostname, verification_method,
             verification_token, status, evidence_json, created_at
           ) VALUES (?, ?, ?, ?, ?, 'pending', '{}', ?)`
        )
        .run(loaded.project.workspace_id, loaded.project.id, hostname, method, token, now);

      const domainId = Number(insert.lastInsertRowid);
      recordAuditLog(db, {
        workspaceId: loaded.project.workspace_id,
        actorUserId: auth.userId,
        action: 'domain.added',
        targetType: 'project',
        targetId: loaded.project.id,
        ipAddress: extractClientIp(req),
        sanitizedMeta: { hostname, method, status: 'pending' },
      });

      return sendApiSuccess(
        res,
        {
          id: domainId,
          hostname,
          verification_method: method,
          verification_token: token,
          dns_record_host: `_tps-utm-verify.${hostname}`,
          well_known_url: `https://${hostname}/.well-known/tps-utm-verify.txt`,
          status: 'pending',
          evidence: {},
          created_at: now,
        },
        201
      );
    } catch (err) {
      return sendApiError(
        res,
        409,
        'DOMAIN_CONFLICT',
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'This domain is already configured on the project.'
          : 'Unable to add domain.'
      );
    }
  });

  // POST /api/v1/projects/:projectId/domains/:domainId/verify — executes real evidence-based DNS/file check
  router.post('/:projectId/domains/:domainId/verify', async (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const domainId = Number(req.params.domainId);
    if (!Number.isInteger(projectId) || !Number.isInteger(domainId)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project or domain ID.');
    }

    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to trigger domain verification.');
    }

    const domain = db
      .prepare('SELECT * FROM verified_domains WHERE id = ? AND project_id = ? AND workspace_id = ?')
      .get(domainId, loaded.project.id, loaded.project.workspace_id) as
      | {
          id: number;
          hostname: string;
          verification_method: VerificationMethod;
          verification_token: string;
        }
      | undefined;

    if (!domain) {
      return sendApiError(res, 404, 'DOMAIN_NOT_FOUND', 'Domain record not found.');
    }

    const evidence = await verifyDomainOwnership(
      domain.hostname,
      domain.verification_method,
      domain.verification_token,
      verifierAdapters
    );

    const newStatus = evidence.verified ? 'verified' : 'failed';
    const verifiedAt = evidence.verified ? evidence.checked_at : null;

    db.prepare(
      `UPDATE verified_domains
       SET status = ?, evidence_json = ?, last_checked_at = ?, verified_at = COALESCE(?, verified_at)
       WHERE id = ? AND workspace_id = ?`
    ).run(
      newStatus,
      JSON.stringify(evidence),
      evidence.checked_at,
      verifiedAt,
      domain.id,
      loaded.project.workspace_id
    );

    recordAuditLog(db, {
      workspaceId: loaded.project.workspace_id,
      actorUserId: auth.userId,
      action: evidence.verified ? 'domain.verified' : 'domain.verification_failed',
      targetType: 'project',
      targetId: loaded.project.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        hostname: domain.hostname,
        method: domain.verification_method,
        status: newStatus,
      },
    });

    return sendApiSuccess(res, {
      id: domain.id,
      hostname: domain.hostname,
      status: newStatus,
      evidence,
      last_checked_at: evidence.checked_at,
      verified_at: verifiedAt,
    });
  });

  // DELETE /api/v1/projects/:projectId/domains/:domainId
  router.delete('/:projectId/domains/:domainId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const domainId = Number(req.params.domainId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to remove domains.');
    }

    db.prepare('DELETE FROM verified_domains WHERE id = ? AND project_id = ? AND workspace_id = ?').run(
      domainId,
      loaded.project.id,
      loaded.project.workspace_id
    );
    return sendApiSuccess(res, { deleted: true, id: domainId });
  });

  // POST /api/v1/projects/:projectId/iframes — add iframe target configuration
  router.post('/:projectId/iframes', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to configure iframes.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const domId = typeof body.dom_element_id === 'string' ? body.dom_element_id.trim() : '';
    const originalSrc = typeof body.original_src === 'string' ? body.original_src.trim() : '';
    const approvedRaw = Array.isArray(body.approved_origins)
      ? body.approved_origins.map(String)
      : typeof body.approved_origins === 'string'
        ? body.approved_origins.split(/[\n,]/)
        : [];
    const approvedOrigins = normalizeOriginList(approvedRaw);
    const enabled = body.enabled !== false;
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 240) : '';

    if (!/^[a-zA-Z][a-zA-Z0-9_.:-]{0,63}$/.test(domId)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Iframe DOM ID must start with a letter and contain only valid HTML ID characters.'
      );
    }
    if (!validateSafeUrlOrRelative(originalSrc, true)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Iframe original SRC must be a valid HTTP(S) or relative URL.'
      );
    }
    if (approvedOrigins.length === 0) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'At least one valid HTTP(S) approved destination origin is required.'
      );
    }

    const now = new Date().toISOString();
    try {
      const insert = db
        .prepare(
          `INSERT INTO iframe_configs (
             workspace_id, project_id, dom_element_id, original_src,
             approved_origins_json, enabled, notes, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          loaded.project.workspace_id,
          loaded.project.id,
          domId,
          originalSrc,
          JSON.stringify(approvedOrigins),
          enabled ? 1 : 0,
          notes,
          now,
          now
        );

      const iframeId = Number(insert.lastInsertRowid);
      recordAuditLog(db, {
        workspaceId: loaded.project.workspace_id,
        actorUserId: auth.userId,
        action: 'iframe.created',
        targetType: 'project',
        targetId: loaded.project.id,
        ipAddress: extractClientIp(req),
        sanitizedMeta: { dom_element_id: domId, approved_origins: approvedOrigins },
      });

      return sendApiSuccess(
        res,
        {
          id: iframeId,
          dom_element_id: domId,
          original_src: originalSrc,
          approved_origins: approvedOrigins,
          enabled,
          notes,
          created_at: now,
          updated_at: now,
        },
        201
      );
    } catch (err) {
      return sendApiError(
        res,
        409,
        'IFRAME_CONFLICT',
        err instanceof Error && err.message.includes('UNIQUE')
          ? 'An iframe configuration with this DOM ID already exists on this project.'
          : 'Unable to save iframe configuration.'
      );
    }
  });

  // PATCH /api/v1/projects/:projectId/iframes/:iframeId
  router.patch('/:projectId/iframes/:iframeId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const iframeId = Number(req.params.iframeId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to update iframes.');
    }

    const existing = db
      .prepare('SELECT * FROM iframe_configs WHERE id = ? AND project_id = ? AND workspace_id = ?')
      .get(iframeId, loaded.project.id, loaded.project.workspace_id) as
      | {
          id: number;
          dom_element_id: string;
          original_src: string;
          approved_origins_json: string;
          enabled: number;
          notes: string;
        }
      | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'IFRAME_NOT_FOUND', 'Iframe configuration not found.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const enabled = typeof body.enabled === 'boolean' ? body.enabled : existing.enabled === 1;
    const originalSrc =
      typeof body.original_src === 'string' && body.original_src.trim()
        ? body.original_src.trim()
        : existing.original_src;

    if (!validateSafeUrlOrRelative(originalSrc, true)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid iframe original SRC.');
    }

    const approvedOrigins = body.approved_origins
      ? normalizeOriginList(
          Array.isArray(body.approved_origins)
            ? body.approved_origins.map(String)
            : String(body.approved_origins).split(/[\n,]/)
        )
      : (JSON.parse(existing.approved_origins_json || '[]') as string[]);

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE iframe_configs
       SET original_src = ?, approved_origins_json = ?, enabled = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(
      originalSrc,
      JSON.stringify(approvedOrigins),
      enabled ? 1 : 0,
      now,
      existing.id,
      loaded.project.workspace_id
    );

    recordAuditLog(db, {
      workspaceId: loaded.project.workspace_id,
      actorUserId: auth.userId,
      action: 'iframe.updated',
      targetType: 'project',
      targetId: loaded.project.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { dom_element_id: existing.dom_element_id, enabled },
    });

    return sendApiSuccess(res, {
      id: existing.id,
      dom_element_id: existing.dom_element_id,
      original_src: originalSrc,
      approved_origins: approvedOrigins,
      enabled,
      updated_at: now,
    });
  });

  // DELETE /api/v1/projects/:projectId/iframes/:iframeId
  router.delete('/:projectId/iframes/:iframeId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const iframeId = Number(req.params.iframeId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to delete iframes.');
    }

    db.prepare('DELETE FROM iframe_configs WHERE id = ? AND project_id = ? AND workspace_id = ?').run(
      iframeId,
      loaded.project.id,
      loaded.project.workspace_id
    );
    return sendApiSuccess(res, { deleted: true, id: iframeId });
  });

  // POST /api/v1/projects/:projectId/fixtures — save & evaluate a project UTM fixture
  router.post('/:projectId/fixtures', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to create test fixtures.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const landingUrl = typeof body.landing_url === 'string' ? body.landing_url.trim() : '';
    const iframeSrc = typeof body.iframe_src === 'string' ? body.iframe_src.trim() : '';

    if (name.length < 2 || !landingUrl || !iframeSrc) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Fixture name, landing_url, and iframe_src are required.'
      );
    }

    const iframes = db
      .prepare('SELECT approved_origins_json FROM iframe_configs WHERE project_id = ? AND enabled = 1')
      .all(loaded.project.id) as Array<{ approved_origins_json: string }>;

    const approvedOrigins = Array.from(
      new Set(
        iframes.flatMap((i) => JSON.parse(i.approved_origins_json || '[]') as string[])
      )
    );

    const rules = parseProjectRules(loaded.project);
    const evaluated = transformIframeUrl({
      landingUrl,
      iframeSrc,
      approvedOrigins,
      rules,
    });

    const expectedSrc =
      typeof body.expected_src === 'string' && body.expected_src.trim()
        ? body.expected_src.trim()
        : evaluated.outputUrl;
    const expectedStatus =
      typeof body.expected_status === 'string' && body.expected_status.trim()
        ? body.expected_status.trim()
        : evaluated.status;

    const now = new Date().toISOString();
    const insert = db
      .prepare(
        `INSERT INTO utm_test_fixtures (
           workspace_id, project_id, name, landing_url, iframe_src,
           expected_src, expected_status, last_result_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        loaded.project.workspace_id,
        loaded.project.id,
        name,
        landingUrl,
        iframeSrc,
        expectedSrc,
        expectedStatus,
        JSON.stringify(evaluated),
        now
      );

    return sendApiSuccess(
      res,
      {
        id: Number(insert.lastInsertRowid),
        name,
        landing_url: landingUrl,
        iframe_src: iframeSrc,
        expected_src: expectedSrc,
        expected_status: expectedStatus,
        last_result: evaluated,
        created_at: now,
      },
      201
    );
  });

  // DELETE /api/v1/projects/:projectId/fixtures/:fixtureId
  router.delete('/:projectId/fixtures/:fixtureId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const projectId = Number(req.params.projectId);
    const fixtureId = Number(req.params.fixtureId);
    const loaded = loadAuthorizedProject(req, res, auth, projectId);
    if (!loaded) return;
    if (!['owner_admin', 'developer_tester'].includes(loaded.role)) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Insufficient role to delete fixtures.');
    }

    db.prepare('DELETE FROM utm_test_fixtures WHERE id = ? AND project_id = ? AND workspace_id = ?').run(
      fixtureId,
      loaded.project.id,
      loaded.project.workspace_id
    );
    return sendApiSuccess(res, { deleted: true, id: fixtureId });
  });

  return router;
}

export function createUtmEngineRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  // POST /api/v1/utm/transform — deterministic server-side UTM transform using project or explicit rules
  router.post('/transform', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const landingUrl = typeof body.landing_url === 'string' ? body.landing_url : '';
    const iframeSrc = typeof body.iframe_src === 'string' ? body.iframe_src : '';
    let approvedOrigins: string[] = Array.isArray(body.approved_origins)
      ? body.approved_origins.map(String)
      : [];
    let rules: Partial<UtmParameterRules> | undefined =
      body.rules && typeof body.rules === 'object'
        ? (body.rules as Partial<UtmParameterRules>)
        : undefined;

    if (body.project_id !== undefined && body.project_id !== null) {
      const pid = Number(body.project_id);
      if (!Number.isInteger(pid) || pid <= 0) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
      }
      const project = db
        .prepare('SELECT * FROM projects WHERE id = ?')
        .get(pid) as ProjectRow | undefined;
      if (!project) {
        return sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      }
      const access = assertWorkspaceAccess(db, auth, project.workspace_id, req);
      if (!access.allowed) {
        return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Project access denied.');
      }
      rules = parseProjectRules(project);
      if (approvedOrigins.length === 0) {
        const iframes = db
          .prepare('SELECT approved_origins_json FROM iframe_configs WHERE project_id = ? AND enabled = 1')
          .all(project.id) as Array<{ approved_origins_json: string }>;
        approvedOrigins = Array.from(
          new Set(
            iframes.flatMap((i) => JSON.parse(i.approved_origins_json || '[]') as string[])
          )
        );
      }
    }

    const result = transformIframeUrl({
      landingUrl,
      iframeSrc,
      approvedOrigins,
      rules,
    });

    return sendApiSuccess(res, result);
  });

  return router;
}
