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
  resolveProjectByPublicIdentifier,
  type TrafficMode,
} from '../../analytics/ingestionService.ts';
import {
  POSTMESSAGE_SCHEMA_VERSION,
  WEBHOOK_REPLAY_WINDOW_SECONDS,
  createOrUpdateCorrelation,
  createWebhookEndpoint,
  evaluateIntegrationAlertRules,
  processPostMessageContractEvent,
  processSignedWebhookDelivery,
  rotateWebhookSecret,
  signCorrelationToken,
  validateAndRecordManualEvidence,
} from '../../integrations/integrationsService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

type RawBodyRequest = express.Request & { rawBody?: string };

const MUTATION_ROLES = new Set(['owner_admin', 'developer_tester']);
const EVIDENCE_ROLES = new Set(['owner_admin', 'developer_tester', 'analyst']);

function setPostMessageCors(res: express.Response, allowedOrigin: string): void {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

export function createIntegrationsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();

  // =========================================================================
  // 1. PUBLIC ORIGIN-VALIDATED postMessage CONTRACT ENDPOINT (`tps.iframe.v1`)
  // =========================================================================

  router.options('/postmessage/events', (req, res) => {
    const originHeader = (req.header('origin') || '').trim();
    if (!originHeader) return res.status(403).end();
    const projectKey =
      typeof req.query.project_key === 'string' ? req.query.project_key.trim() : undefined;
    const requestAppOrigin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return res.status(403).end();
      }
      if (projectKey) {
        const project = resolveProjectByPublicIdentifier(
          db,
          config,
          { projectKey },
          requestAppOrigin
        );
        if (!project) return res.status(403).end();
        const originLower = parsed.origin.toLowerCase();
        const hostLower = parsed.hostname.toLowerCase();
        if (
          project.allowedOrigins.has(originLower) ||
          project.verifiedHosts.has(hostLower) ||
          project.nonProdTestOrigins.has(originLower)
        ) {
          setPostMessageCors(res, parsed.origin);
          return res.status(204).end();
        }
        return res.status(403).end();
      }

      const hostLower = parsed.hostname.toLowerCase();
      const originLower = parsed.origin.toLowerCase();
      const matchedDomain = db
        .prepare("SELECT 1 AS ok FROM verified_domains WHERE LOWER(hostname) = ? AND status = 'verified' LIMIT 1")
        .get(hostLower) as unknown as { ok?: number } | undefined;
      const isNonProdTest =
        config.profile !== 'production' &&
        (config.workerAllowedTestOrigins.includes(originLower) ||
          hostLower === 'localhost' ||
          hostLower === '127.0.0.1');

      if (matchedDomain?.ok || isNonProdTest) {
        setPostMessageCors(res, parsed.origin);
        return res.status(204).end();
      }
    } catch {
      return res.status(403).end();
    }
    return res.status(403).end();
  });

  router.post('/postmessage/events', (req, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const projectKey =
      typeof body.project_key === 'string'
        ? body.project_key.trim()
        : typeof body.projectKey === 'string'
          ? body.projectKey.trim()
          : '';
    if (!projectKey) {
      return sendApiError(res, 422, 'PROJECT_KEY_REQUIRED', 'Public project_key is required.');
    }

    const requestAppOrigin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const result = processPostMessageContractEvent(db, config, {
      projectKey,
      requestOrigin: req.header('origin'),
      requestReferer: req.header('referer'),
      requestAppOrigin,
      userAgent: req.header('user-agent'),
      body,
    });

    if (result.errorCode) {
      return sendApiError(
        res,
        result.status,
        result.errorCode,
        result.errorMessage || 'postMessage event rejected.'
      );
    }

    const originHeader = (req.header('origin') || '').trim();
    if (originHeader) {
      try {
        setPostMessageCors(res, new URL(originHeader).origin);
      } catch {
        // Ignore malformed header (already validated)
      }
    }
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, result.data, result.status);
  });

  // =========================================================================
  // 2. PUBLIC HMAC-SIGNED & REPLAY-PROTECTED CRM / FORM WEBHOOK RECEIVER
  // =========================================================================

  router.post('/webhooks/:endpointKey/receive', (req: RawBodyRequest, res) => {
    const endpointKey = String(req.params.endpointKey || '').trim();
    if (!endpointKey || !/^whk_[a-zA-Z0-9_-]{8,64}$/.test(endpointKey)) {
      return sendApiError(res, 404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    }

    const parsedBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const rawBody = typeof req.rawBody === 'string' ? req.rawBody : JSON.stringify(parsedBody);

    const result = processSignedWebhookDelivery(db, config, {
      endpointKey,
      timestampHeader: req.header('x-tps-timestamp'),
      signatureHeader: req.header('x-tps-signature'),
      deliveryIdHeader: req.header('x-tps-delivery-id'),
      rawBody,
      parsedBody,
    });

    res.setHeader('Cache-Control', 'no-store');
    if (result.errorCode) {
      return sendApiError(
        res,
        result.status,
        result.errorCode,
        result.errorMessage || 'Webhook delivery rejected.'
      );
    }
    return sendApiSuccess(res, result.data, result.status);
  });

  // =========================================================================
  // 3. AUTHENTICATED WORKSPACE-SCOPED INTEGRATIONS MANAGEMENT & DRILL-DOWN
  // =========================================================================

  router.use(requireAuth(db, config));

  const resolveScope = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession,
    options?: { requireProject?: boolean; allowedRoles?: Set<string> }
  ): {
    workspaceId: number;
    projectId: number | null;
    projectKey: string | null;
    isDemoSandbox: boolean;
    role: string;
  } | null => {
    const rawWs = req.query.workspace_id ?? (req.body as Record<string, unknown>)?.workspace_id;
    const workspaceId = rawWs ? Number(rawWs) : auth.activeWorkspaceId;
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace_id.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed || !access.role) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'You do not have access to this workspace.');
      return null;
    }
    if (options?.allowedRoles && !options.allowedRoles.has(access.role)) {
      sendApiError(
        res,
        403,
        'ROLE_FORBIDDEN',
        `Role "${access.role}" is not permitted to perform this integration action.`
      );
      return null;
    }

    const wsRow = db
      .prepare('SELECT id, is_demo_sandbox FROM workspaces WHERE id = ?')
      .get(workspaceId) as unknown as { id: number; is_demo_sandbox: number } | undefined;

    const rawProj = req.query.project_id ?? (req.body as Record<string, unknown>)?.project_id;
    let projectId: number | null = null;
    let projectKey: string | null = null;

    if (rawProj !== undefined && String(rawProj).trim() !== '') {
      const pid = Number(rawProj);
      if (!Number.isInteger(pid) || pid <= 0) {
        sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
        return null;
      }
      const proj = db
        .prepare('SELECT id, workspace_id, public_ingest_key FROM projects WHERE id = ?')
        .get(pid) as unknown as
        | { id: number; workspace_id: number; public_ingest_key: string }
        | undefined;
      if (!proj) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
        return null;
      }
      if (proj.workspace_id !== workspaceId) {
        sendApiError(
          res,
          403,
          'WORKSPACE_FORBIDDEN',
          'Project does not belong to the active workspace.'
        );
        return null;
      }
      projectId = proj.id;
      projectKey = proj.public_ingest_key;
    } else if (options?.requireProject) {
      sendApiError(res, 422, 'PROJECT_REQUIRED', 'A valid project_id is required.');
      return null;
    }

    return {
      workspaceId,
      projectId,
      projectKey,
      isDemoSandbox: wsRow?.is_demo_sandbox === 1,
      role: access.role,
    };
  };

  // --- Integration Health Summary ---
  router.get('/health', (req, res) => {
    const auth = (res.locals.auth as AuthenticatedSession);
    const scope = resolveScope(req, res, auth);
    if (!scope) return;

    const trafficModeRaw =
      typeof req.query.traffic_mode === 'string' ? req.query.traffic_mode.toLowerCase() : 'all';
    const trafficFilter =
      trafficModeRaw === 'live' || trafficModeRaw === 'test' ? trafficModeRaw : null;

    const projClause = scope.projectId ? 'AND project_id = ?' : '';
    const baseArgs: (string | number)[] = scope.projectId
      ? [scope.workspaceId, scope.projectId]
      : [scope.workspaceId];

    const webhookStats = db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN enabled = 1 THEN 1 ELSE 0 END) AS enabled_count
         FROM integration_webhooks WHERE workspace_id = ? ${projClause}`
      )
      .get(...baseArgs) as unknown as { total?: number; enabled_count?: number };

    const deliveryArgs = trafficFilter ? [...baseArgs, trafficFilter] : baseArgs;
    const deliveryTrafficClause = trafficFilter ? 'AND traffic_mode = ?' : '';
    const deliveryStats = db
      .prepare(
        `SELECT
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
           SUM(CASE WHEN status IN ('signature_failed', 'replay_rejected', 'cross_project_rejected') THEN 1 ELSE 0 END) AS security_rejected,
           SUM(CASE WHEN status = 'duplicate_rejected' THEN 1 ELSE 0 END) AS duplicate_rejected,
           SUM(CASE WHEN status IN ('payload_invalid', 'failed') THEN 1 ELSE 0 END) AS failed
         FROM webhook_deliveries WHERE workspace_id = ? ${projClause} ${deliveryTrafficClause}`
      )
      .get(...deliveryArgs) as unknown as Record<string, number | undefined>;

    const chainRows = db
      .prepare(
        `SELECT chain_status, COUNT(*) AS cnt
         FROM conversion_correlations
         WHERE workspace_id = ? ${projClause} ${deliveryTrafficClause}
         GROUP BY chain_status`
      )
      .all(...deliveryArgs) as unknown as Array<{ chain_status: string; cnt: number }>;

    const chains: Record<string, number> = {
      confirmed_chain: 0,
      confirmed_crm_only: 0,
      client_submit_only_unconfirmed: 0,
      missing_evidence: 0,
    };
    for (const r of chainRows) {
      chains[r.chain_status] = Number(r.cnt ?? 0);
    }

    const evidenceStats = db
      .prepare(
        `SELECT
           SUM(CASE WHEN confirmation_status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed_conversions,
           SUM(CASE WHEN confirmation_status = 'unconfirmed_client_only' THEN 1 ELSE 0 END) AS unconfirmed_client_submits,
           SUM(CASE WHEN confirmation_status = 'missing_evidence' THEN 1 ELSE 0 END) AS missing_evidence_records
         FROM conversion_evidence
         WHERE workspace_id = ? ${projClause} ${deliveryTrafficClause}`
      )
      .get(...deliveryArgs) as unknown as Record<string, number | undefined>;

    const alertStats = db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM integration_alert_rules WHERE workspace_id = ? ${projClause} AND enabled = 1) AS enabled_rules,
           (SELECT COUNT(*) FROM integration_alerts WHERE workspace_id = ? ${projClause} AND acknowledged_at IS NULL) AS unacknowledged_alerts`
      )
      .get(...baseArgs, ...baseArgs) as unknown as {
      enabled_rules?: number;
      unacknowledged_alerts?: number;
    };

    const totalDeliv = Number(deliveryStats?.total ?? 0);
    const acceptedDeliv = Number(deliveryStats?.accepted ?? 0);

    return sendApiSuccess(res, {
      workspace_id: scope.workspaceId,
      project_id: scope.projectId,
      traffic_mode_filter: trafficFilter || 'all',
      contract_schema: POSTMESSAGE_SCHEMA_VERSION,
      replay_window_seconds: WEBHOOK_REPLAY_WINDOW_SECONDS,
      webhooks: {
        total: Number(webhookStats?.total ?? 0),
        enabled: Number(webhookStats?.enabled_count ?? 0),
      },
      deliveries: {
        total: totalDeliv,
        accepted: acceptedDeliv,
        security_rejected: Number(deliveryStats?.security_rejected ?? 0),
        duplicate_rejected: Number(deliveryStats?.duplicate_rejected ?? 0),
        failed: Number(deliveryStats?.failed ?? 0),
        acceptance_rate_pct:
          totalDeliv > 0 ? Math.round((acceptedDeliv / totalDeliv) * 1000) / 10 : null,
      },
      conversion_chains: chains,
      evidence_totals: {
        confirmed_conversions: Number(evidenceStats?.confirmed_conversions ?? 0),
        unconfirmed_client_submits: Number(evidenceStats?.unconfirmed_client_submits ?? 0),
        missing_evidence_records: Number(evidenceStats?.missing_evidence_records ?? 0),
      },
      alerts: {
        enabled_rules: Number(alertStats?.enabled_rules ?? 0),
        unacknowledged: Number(alertStats?.unacknowledged_alerts ?? 0),
      },
    });
  });

  // --- Signed Webhooks CRUD & Secret Rotation ---
  router.get('/webhooks', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const projClause = scope.projectId ? 'AND w.project_id = ?' : '';
    const args: (string | number)[] = scope.projectId
      ? [scope.workspaceId, scope.projectId]
      : [scope.workspaceId];

    const rows = db
      .prepare(
        `SELECT w.id, w.workspace_id, w.project_id, p.name AS project_name, w.endpoint_key,
                w.name, w.provider_type, w.secret_prefix, w.default_traffic_mode,
                w.store_pii_explicit, w.enabled, w.last_delivery_at, w.created_at, w.updated_at,
                (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'accepted') AS accepted_count,
                (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status != 'accepted') AS rejected_count
         FROM integration_webhooks w
         JOIN projects p ON p.id = w.project_id
         WHERE w.workspace_id = ? ${projClause}
         ORDER BY w.id DESC`
      )
      .all(...args) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(res, {
      webhooks: rows.map((r) => ({
        ...r,
        receive_path: `/api/v1/integrations/webhooks/${String(r.endpoint_key)}/receive`,
        store_pii_explicit: Number(r.store_pii_explicit) === 1,
        enabled: Number(r.enabled) === 1,
        accepted_count: Number(r.accepted_count ?? 0),
        rejected_count: Number(r.rejected_count ?? 0),
      })),
    });
  });

  router.post('/webhooks', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), {
      requireProject: true,
      allowedRoles: MUTATION_ROLES,
    });
    if (!scope || !scope.projectId) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 80) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Webhook name must be 2–80 characters.');
    }

    const providerType =
      typeof body.provider_type === 'string' ? body.provider_type.trim() : 'webhook_generic';
    const defaultTrafficMode: TrafficMode =
      body.default_traffic_mode === 'test' ? 'test' : 'live';
    const storePiiExplicit = body.store_pii_explicit === true;

    const created = createWebhookEndpoint(db, {
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      name,
      providerType,
      defaultTrafficMode,
      storePiiExplicit,
      createdBy: (res.locals.auth as AuthenticatedSession).userId,
      isDemoSandbox: scope.isDemoSandbox,
    });

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: (res.locals.auth as AuthenticatedSession).userId,
      action: 'integration.webhook.created',
      targetType: 'integration_webhook',
      targetId: String(created.id),
      ipAddress: extractClientIp(req),
      sanitizedMeta: { project_id: scope.projectId, provider_type: created.provider_type },
    });

    return sendApiSuccess(res, { webhook: created }, 201);
  });

  router.patch('/webhooks/:webhookId', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { allowedRoles: MUTATION_ROLES });
    if (!scope) return;

    const webhookId = Number(req.params.webhookId);
    if (!Number.isInteger(webhookId) || webhookId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid webhookId.');
    }

    const existing = db
      .prepare('SELECT * FROM integration_webhooks WHERE id = ? AND workspace_id = ?')
      .get(webhookId, scope.workspaceId) as unknown as
      | {
          id: number;
          name: string;
          enabled: number;
          default_traffic_mode: TrafficMode;
          store_pii_explicit: number;
        }
      | undefined;

    if (!existing) {
      return sendApiError(res, 404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const nextName =
      typeof body.name === 'string' && body.name.trim().length >= 2
        ? body.name.trim().slice(0, 80)
        : existing.name;
    const nextEnabled =
      typeof body.enabled === 'boolean' ? (body.enabled ? 1 : 0) : existing.enabled;
    const nextMode: TrafficMode = scope.isDemoSandbox
      ? 'test'
      : body.default_traffic_mode === 'test' || body.default_traffic_mode === 'live'
        ? body.default_traffic_mode
        : existing.default_traffic_mode;
    const nextStorePii =
      typeof body.store_pii_explicit === 'boolean'
        ? body.store_pii_explicit
          ? 1
          : 0
        : existing.store_pii_explicit;
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE integration_webhooks
       SET name = ?, enabled = ?, default_traffic_mode = ?, store_pii_explicit = ?, updated_at = ?
       WHERE id = ? AND workspace_id = ?`
    ).run(nextName, nextEnabled, nextMode, nextStorePii, now, webhookId, scope.workspaceId);

    return sendApiSuccess(res, {
      id: webhookId,
      name: nextName,
      enabled: nextEnabled === 1,
      default_traffic_mode: nextMode,
      store_pii_explicit: nextStorePii === 1,
      updated_at: now,
    });
  });

  router.post('/webhooks/:webhookId/rotate-secret', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { allowedRoles: MUTATION_ROLES });
    if (!scope) return;

    const webhookId = Number(req.params.webhookId);
    if (!Number.isInteger(webhookId) || webhookId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid webhookId.');
    }

    const rotated = rotateWebhookSecret(db, webhookId, scope.workspaceId);
    if (!rotated) {
      return sendApiError(res, 404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: (res.locals.auth as AuthenticatedSession).userId,
      action: 'integration.webhook.secret_rotated',
      targetType: 'integration_webhook',
      targetId: String(webhookId),
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, rotated);
  });

  router.delete('/webhooks/:webhookId', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { allowedRoles: MUTATION_ROLES });
    if (!scope) return;

    const webhookId = Number(req.params.webhookId);
    const del = db
      .prepare('DELETE FROM integration_webhooks WHERE id = ? AND workspace_id = ?')
      .run(webhookId, scope.workspaceId);
    if (Number(del.changes) === 0) {
      return sendApiError(res, 404, 'WEBHOOK_NOT_FOUND', 'Webhook endpoint not found.');
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: (res.locals.auth as AuthenticatedSession).userId,
      action: 'integration.webhook.deleted',
      targetType: 'integration_webhook',
      targetId: String(webhookId),
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { deleted: true, id: webhookId });
  });

  // --- Webhook Delivery Diagnostics & Bounded Retry ---
  router.get('/webhooks/:webhookId/deliveries', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const webhookId = Number(req.params.webhookId);
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const rows = db
      .prepare(
        `SELECT id, webhook_id, delivery_id, status, http_status, error_code, error_message,
                traffic_mode, correlation_id, attempt_count, sanitized_payload_json, received_at, processed_at
         FROM webhook_deliveries
         WHERE webhook_id = ? AND workspace_id = ?
         ORDER BY id DESC LIMIT ?`
      )
      .all(webhookId, scope.workspaceId, limit) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(res, {
      deliveries: rows.map((r) => ({
        ...r,
        sanitized_payload: JSON.parse(String(r.sanitized_payload_json || '{}')),
      })),
    });
  });

  router.post('/deliveries/:deliveryId/retry', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { allowedRoles: MUTATION_ROLES });
    if (!scope) return;

    const rowId = Number(req.params.deliveryId);
    const delivery = db
      .prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND workspace_id = ?')
      .get(rowId, scope.workspaceId) as unknown as
      | {
          id: number;
          webhook_id: number;
          status: string;
          attempt_count: number;
        }
      | undefined;

    if (!delivery) {
      return sendApiError(res, 404, 'DELIVERY_NOT_FOUND', 'Webhook delivery record not found.');
    }

    if (
      delivery.status === 'signature_failed' ||
      delivery.status === 'replay_rejected' ||
      delivery.status === 'cross_project_rejected'
    ) {
      return sendApiError(
        res,
        409,
        'SECURITY_REJECTION_NOT_RETRYABLE',
        `Delivery failed security verification (${delivery.status}) and must be re-signed by the sending CRM/form provider.`
      );
    }

    if (delivery.status === 'accepted') {
      return sendApiError(
        res,
        409,
        'ALREADY_PROCESSED',
        'Delivery was already accepted and reconciled.'
      );
    }

    if (delivery.attempt_count >= 5) {
      return sendApiError(
        res,
        429,
        'MAX_RETRIES_EXCEEDED',
        'Maximum diagnostic retry attempts (5) reached for this delivery.'
      );
    }

    const now = new Date().toISOString();
    db.prepare(
      'UPDATE webhook_deliveries SET attempt_count = attempt_count + 1, processed_at = ? WHERE id = ?'
    ).run(now, delivery.id);

    return sendApiSuccess(res, {
      id: delivery.id,
      attempt_count: delivery.attempt_count + 1,
      status: delivery.status,
      note: 'Retry attempt logged. Re-dispatch from source provider with fresh X-TPS-Timestamp and valid HMAC signature to confirm.',
    });
  });

  // --- Correlation Token Issuance & postMessage Contract Snippets ---
  router.post('/postmessage/correlation', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), {
      requireProject: true,
      allowedRoles: EVIDENCE_ROLES,
    });
    if (!scope || !scope.projectId || !scope.projectKey) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const trafficMode: TrafficMode =
      scope.isDemoSandbox || body.traffic_mode === 'test' ? 'test' : 'live';

    const resCorr = createOrUpdateCorrelation(db, {
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      correlationId: typeof body.correlation_id === 'string' ? body.correlation_id : undefined,
      sessionId: typeof body.session_id === 'string' ? body.session_id : undefined,
      trafficMode,
      parentUrl: typeof body.parent_url === 'string' ? body.parent_url : undefined,
      iframeDomId: typeof body.iframe_dom_id === 'string' ? body.iframe_dom_id : undefined,
      iframeOrigin: typeof body.iframe_origin === 'string' ? body.iframe_origin : undefined,
      utmSource: typeof body.utm_source === 'string' ? body.utm_source : undefined,
      utmMedium: typeof body.utm_medium === 'string' ? body.utm_medium : undefined,
      utmCampaign: typeof body.utm_campaign === 'string' ? body.utm_campaign : undefined,
      utmTerm: typeof body.utm_term === 'string' ? body.utm_term : undefined,
      utmContent: typeof body.utm_content === 'string' ? body.utm_content : undefined,
      clickIdType: typeof body.click_id_type === 'string' ? body.click_id_type : undefined,
      clickIdValue: typeof body.click_id_value === 'string' ? body.click_id_value : undefined,
      iframeRequestAt: body.mark_iframe_requested ? new Date().toISOString() : undefined,
    });

    if (resCorr.error === 'CROSS_PROJECT_CORRELATION') {
      return sendApiError(
        res,
        403,
        'CROSS_PROJECT_CORRELATION',
        'Correlation ID belongs to a different project.'
      );
    }

    const origin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const iframeId = resCorr.record?.iframe_dom_id || 'lead-form-frame';
    const iframeOrigin = resCorr.record?.iframe_origin || 'https://forms.example-crm.com';
    const token = resCorr.correlation_token || signCorrelationToken(scope.projectId, resCorr.correlation_id!);

    const parentSnippet = `// Parent page listener (validates exact iframe origin + contentWindow)
window.TPSUtmSDK?.instance?.attachPostMessageBridge({
  iframeId: ${JSON.stringify(iframeId)},
  expectedOrigin: ${JSON.stringify(iframeOrigin)},
  correlationToken: ${JSON.stringify(token)},
  endpointUrl: ${JSON.stringify(`${origin}/api/v1/integrations/postmessage/events`)}
});`;

    const childSnippet = `// Inside embedded form iframe (${iframeOrigin}) — posts origin-checked readiness & submit signals
// Note: client_form_submit is recorded as unconfirmed_client_only until CRM webhook confirms!
window.parent.postMessage({
  schema: '${POSTMESSAGE_SCHEMA_VERSION}',
  event_type: 'iframe_ready', // or 'client_form_submit'
  event_id: 'evt_' + Date.now(),
  iframe_dom_id: ${JSON.stringify(iframeId)}
}, 'https://YOUR-APPROVED-PARENT-ORIGIN');`;

    return sendApiSuccess(
      res,
      {
        correlation_id: resCorr.correlation_id,
        correlation_token: token,
        chain_status: resCorr.chain_status,
        record: resCorr.record,
        contract: {
          schema: POSTMESSAGE_SCHEMA_VERSION,
          endpoint: '/api/v1/integrations/postmessage/events',
          parent_snippet: parentSnippet,
          child_snippet: childSnippet,
        },
      },
      201
    );
  });

  // --- Conversion Correlations & Evidence Drill-Down ---
  router.get('/correlations', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const trafficModeRaw =
      typeof req.query.traffic_mode === 'string' ? req.query.traffic_mode.toLowerCase() : 'all';
    const statusFilter =
      typeof req.query.chain_status === 'string' ? req.query.chain_status.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    const clauses = ['c.workspace_id = ?'];
    const args: (string | number)[] = [scope.workspaceId];
    if (scope.projectId) {
      clauses.push('c.project_id = ?');
      args.push(scope.projectId);
    }
    if (trafficModeRaw === 'live' || trafficModeRaw === 'test') {
      clauses.push('c.traffic_mode = ?');
      args.push(trafficModeRaw);
    }
    if (statusFilter) {
      clauses.push('c.chain_status = ?');
      args.push(statusFilter);
    }

    const rows = db
      .prepare(
        `SELECT c.*, p.name AS project_name,
                (SELECT COUNT(*) FROM conversion_evidence e WHERE e.correlation_id = c.correlation_id AND e.workspace_id = c.workspace_id) AS evidence_count
         FROM conversion_correlations c
         JOIN projects p ON p.id = c.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY c.updated_at DESC LIMIT ?`
      )
      .all(...args, limit) as unknown as Array<Record<string, unknown>>;

    return sendApiSuccess(res, {
      correlations: rows.map((r) => ({
        ...r,
        evidence_count: Number(r.evidence_count ?? 0),
        missing_steps: [
          !r.parent_url ? 'parent_url_landing' : null,
          !r.iframe_request_at && !r.iframe_ready_at ? 'iframe_request_or_ready' : null,
          !r.crm_confirmed_at ? 'crm_webhook_or_manual_confirmation' : null,
        ].filter(Boolean),
      })),
    });
  });

  router.get('/correlations/:correlationId', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const correlationId = String(req.params.correlationId || '').trim();
    const correlation = db
      .prepare(
        `SELECT c.*, p.name AS project_name
         FROM conversion_correlations c
         JOIN projects p ON p.id = c.project_id
         WHERE c.correlation_id = ? AND c.workspace_id = ?`
      )
      .get(correlationId, scope.workspaceId) as unknown as Record<string, unknown> | undefined;

    if (!correlation) {
      return sendApiError(res, 404, 'CORRELATION_NOT_FOUND', 'Conversion correlation not found.');
    }

    const evidence = db
      .prepare(
        `SELECT * FROM conversion_evidence
         WHERE correlation_id = ? AND workspace_id = ?
         ORDER BY occurred_at ASC, id ASC`
      )
      .all(correlationId, scope.workspaceId) as unknown as Array<Record<string, unknown>>;

    const deliveries = db
      .prepare(
        `SELECT id, webhook_id, delivery_id, status, http_status, error_code, error_message,
                traffic_mode, attempt_count, sanitized_payload_json, received_at, processed_at
         FROM webhook_deliveries
         WHERE correlation_id = ? AND workspace_id = ?
         ORDER BY received_at ASC`
      )
      .all(correlationId, scope.workspaceId) as unknown as Array<Record<string, unknown>>;

    const missingSteps = [
      !correlation.parent_url ? 'parent_url_landing' : null,
      !correlation.iframe_request_at && !correlation.iframe_ready_at
        ? 'iframe_request_or_ready'
        : null,
      !correlation.crm_confirmed_at ? 'crm_webhook_or_manual_confirmation' : null,
    ].filter(Boolean);

    return sendApiSuccess(res, {
      correlation,
      missing_steps: missingSteps,
      evidence,
      deliveries: deliveries.map((d) => ({
        ...d,
        sanitized_payload: JSON.parse(String(d.sanitized_payload_json || '{}')),
      })),
    });
  });

  // --- Evidence Listing & Manual Evidence Upload ---
  router.get('/evidence', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const trafficModeRaw =
      typeof req.query.traffic_mode === 'string' ? req.query.traffic_mode.toLowerCase() : 'all';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);

    const clauses = ['e.workspace_id = ?'];
    const args: (string | number)[] = [scope.workspaceId];
    if (scope.projectId) {
      clauses.push('e.project_id = ?');
      args.push(scope.projectId);
    }
    if (trafficModeRaw === 'live' || trafficModeRaw === 'test') {
      clauses.push('e.traffic_mode = ?');
      args.push(trafficModeRaw);
    }

    const rows = db
      .prepare(
        `SELECT e.*, p.name AS project_name
         FROM conversion_evidence e
         JOIN projects p ON p.id = e.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`
      )
      .all(...args, limit);

    return sendApiSuccess(res, { evidence: rows });
  });

  router.post('/evidence/manual', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), {
      requireProject: true,
      allowedRoles: EVIDENCE_ROLES,
    });
    if (!scope || !scope.projectId) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const confirmationStatus =
      body.confirmation_status === 'missing_evidence' ? 'missing_evidence' : 'confirmed';
    const trafficMode: TrafficMode =
      body.traffic_mode === 'test' ? 'test' : 'live';

    const result = validateAndRecordManualEvidence(db, config, {
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      userId: (res.locals.auth as AuthenticatedSession).userId,
      isDemoSandbox: scope.isDemoSandbox,
      trafficMode,
      correlationId: typeof body.correlation_id === 'string' ? body.correlation_id : undefined,
      externalLeadRef:
        typeof body.external_lead_ref === 'string' ? body.external_lead_ref : '',
      confirmationStatus,
      utmSource: typeof body.utm_source === 'string' ? body.utm_source : undefined,
      utmMedium: typeof body.utm_medium === 'string' ? body.utm_medium : undefined,
      utmCampaign: typeof body.utm_campaign === 'string' ? body.utm_campaign : undefined,
      utmTerm: typeof body.utm_term === 'string' ? body.utm_term : undefined,
      utmContent: typeof body.utm_content === 'string' ? body.utm_content : undefined,
      clickIdType: typeof body.click_id_type === 'string' ? body.click_id_type : undefined,
      clickIdValue: typeof body.click_id_value === 'string' ? body.click_id_value : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      attachment:
        body.attachment && typeof body.attachment === 'object'
          ? (body.attachment as {
              filename: string;
              mime_type: string;
              content_base64?: string;
              content_text?: string;
            })
          : undefined,
    });

    if (result.errorCode) {
      return sendApiError(
        res,
        result.status,
        result.errorCode,
        result.errorMessage || 'Manual evidence rejected.'
      );
    }

    recordAuditLog(db, {
      workspaceId: scope.workspaceId,
      actorUserId: (res.locals.auth as AuthenticatedSession).userId,
      action: 'integration.manual_evidence.recorded',
      targetType: 'conversion_evidence',
      targetId: String(result.data?.id ?? ''),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        project_id: scope.projectId,
        confirmation_status: confirmationStatus,
        has_attachment: Boolean(result.data?.attachment_name),
      },
    });

    return sendApiSuccess(res, result.data, result.status);
  });

  // --- Opt-In Alerts (Disabled by Default) ---
  router.get('/alerts/rules', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { requireProject: true });
    if (!scope || !scope.projectId) return;

    const existing = db
      .prepare(
        'SELECT * FROM integration_alert_rules WHERE workspace_id = ? AND project_id = ? ORDER BY rule_type ASC'
      )
      .all(scope.workspaceId, scope.projectId) as unknown as Array<{
      id: number;
      rule_type: 'transfer_failure_spike' | 'missing_utm_coverage';
      enabled: number;
      threshold_pct: number;
      window_hours: number;
      last_evaluated_at: string | null;
      updated_at: string;
    }>;

    const byType = new Map(existing.map((r) => [r.rule_type, r]));
    const defaults: Array<{
      rule_type: 'transfer_failure_spike' | 'missing_utm_coverage';
      default_threshold: number;
      description: string;
    }> = [
      {
        rule_type: 'transfer_failure_spike',
        default_threshold: 25,
        description:
          'Triggers when failed UTM test runs + failed/rejected webhook deliveries exceed threshold % in the selected window.',
      },
      {
        rule_type: 'missing_utm_coverage',
        default_threshold: 30,
        description:
          'Triggers when recorded page views lacking utm_source exceed threshold % in the selected window.',
      },
    ];

    return sendApiSuccess(res, {
      project_id: scope.projectId,
      rules: defaults.map((d) => {
        const saved = byType.get(d.rule_type);
        return {
          rule_type: d.rule_type,
          description: d.description,
          enabled: saved ? saved.enabled === 1 : false, // Strictly disabled by default (opt-in)
          threshold_pct: saved ? Number(saved.threshold_pct) : d.default_threshold,
          window_hours: saved ? Number(saved.window_hours) : 24,
          last_evaluated_at: saved?.last_evaluated_at ?? null,
          updated_at: saved?.updated_at ?? null,
        };
      }),
    });
  });

  router.put('/alerts/rules', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), {
      requireProject: true,
      allowedRoles: MUTATION_ROLES,
    });
    if (!scope || !scope.projectId) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const ruleType =
      body.rule_type === 'transfer_failure_spike' || body.rule_type === 'missing_utm_coverage'
        ? body.rule_type
        : null;
    if (!ruleType) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'rule_type must be "transfer_failure_spike" or "missing_utm_coverage".'
      );
    }

    const enabled = body.enabled === true ? 1 : 0;
    const thresholdPct = Math.min(Math.max(Number(body.threshold_pct ?? 25), 1), 100);
    const windowHours = Math.min(Math.max(Math.round(Number(body.window_hours ?? 24)), 1), 168);
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO integration_alert_rules (
         workspace_id, project_id, rule_type, enabled, threshold_pct, window_hours, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id, rule_type) DO UPDATE SET
         enabled = excluded.enabled,
         threshold_pct = excluded.threshold_pct,
         window_hours = excluded.window_hours,
         updated_at = excluded.updated_at`
    ).run(
      scope.workspaceId,
      scope.projectId,
      ruleType,
      enabled,
      thresholdPct,
      windowHours,
      (res.locals.auth as AuthenticatedSession).userId,
      now,
      now
    );

    return sendApiSuccess(res, {
      project_id: scope.projectId,
      rule_type: ruleType,
      enabled: enabled === 1,
      threshold_pct: thresholdPct,
      window_hours: windowHours,
      updated_at: now,
    });
  });

  router.post('/alerts/evaluate', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), {
      requireProject: true,
      allowedRoles: EVIDENCE_ROLES,
    });
    if (!scope || !scope.projectId) return;

    const body = (req.body || {}) as Record<string, unknown>;
    const trafficMode: TrafficMode =
      body.traffic_mode === 'test' || scope.isDemoSandbox ? 'test' : 'live';
    const evalRes = evaluateIntegrationAlertRules(
      db,
      scope.workspaceId,
      scope.projectId,
      trafficMode
    );
    return sendApiSuccess(res, { project_id: scope.projectId, traffic_mode: trafficMode, ...evalRes });
  });

  router.get('/alerts', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession));
    if (!scope) return;

    const projClause = scope.projectId ? 'AND project_id = ?' : '';
    const args: (string | number)[] = scope.projectId
      ? [scope.workspaceId, scope.projectId]
      : [scope.workspaceId];

    const rows = db
      .prepare(
        `SELECT * FROM integration_alerts
         WHERE workspace_id = ? ${projClause}
         ORDER BY created_at DESC, id DESC LIMIT 50`
      )
      .all(...args);

    return sendApiSuccess(res, { alerts: rows });
  });

  router.post('/alerts/:alertId/acknowledge', (req, res) => {
    const scope = resolveScope(req, res, (res.locals.auth as AuthenticatedSession), { allowedRoles: EVIDENCE_ROLES });
    if (!scope) return;

    const alertId = Number(req.params.alertId);
    const now = new Date().toISOString();
    const upd = db
      .prepare(
        'UPDATE integration_alerts SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND workspace_id = ?'
      )
      .run(now, (res.locals.auth as AuthenticatedSession).userId, alertId, scope.workspaceId);

    if (Number(upd.changes) === 0) {
      return sendApiError(res, 404, 'ALERT_NOT_FOUND', 'Alert record not found.');
    }

    return sendApiSuccess(res, { id: alertId, acknowledged_at: now });
  });

  return router;
}
