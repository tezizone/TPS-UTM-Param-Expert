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
  queryAnalyticsBreakdowns,
  queryAnalyticsEventsStream,
  queryAnalyticsOverview,
  type AnalyticsQueryParams,
} from '../../analytics/analyticsService.ts';
import {
  getWorkspaceRetentionPolicy,
  pruneExpiredAnalyticsData,
  updateWorkspaceRetentionPolicy,
  type TrafficMode,
} from '../../analytics/ingestionService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function resolveRangeFromQuery(req: express.Request): { fromUtc: string; toUtc: string } {
  const now = Date.now();
  const rawFrom = typeof req.query.from === 'string' ? req.query.from.trim() : '';
  const rawTo = typeof req.query.to === 'string' ? req.query.to.trim() : '';
  const rangePreset = typeof req.query.range === 'string' ? req.query.range.trim().toLowerCase() : '7d';

  const parsedTo = rawTo && Number.isFinite(Date.parse(rawTo)) ? Date.parse(rawTo) : now;
  let parsedFrom: number;
  if (rawFrom && Number.isFinite(Date.parse(rawFrom))) {
    parsedFrom = Date.parse(rawFrom);
  } else {
    const presetDays: Record<string, number> = {
      '24h': 1,
      '1d': 1,
      '7d': 7,
      '14d': 14,
      '30d': 30,
      '90d': 90,
    };
    const days = presetDays[rangePreset] ?? 7;
    parsedFrom = parsedTo - days * 86_400_000;
  }

  if (parsedFrom >= parsedTo) {
    parsedFrom = parsedTo - 86_400_000;
  }
  return {
    fromUtc: new Date(parsedFrom).toISOString(),
    toUtc: new Date(parsedTo).toISOString(),
  };
}

export function createAnalyticsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  const parseAuthorizedParams = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession
  ): AnalyticsQueryParams | null => {
    const requestedWorkspaceId = req.query.workspace_id
      ? Number(req.query.workspace_id)
      : auth.activeWorkspaceId;

    if (!Number.isInteger(requestedWorkspaceId) || requestedWorkspaceId <= 0) {
      sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid workspace_id.');
      return null;
    }

    const wsAccess = assertWorkspaceAccess(db, auth, requestedWorkspaceId, req);
    if (!wsAccess.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'You do not have access to this workspace.');
      return null;
    }

    const wsRow = db
      .prepare('SELECT id, timezone, is_demo_sandbox FROM workspaces WHERE id = ?')
      .get(requestedWorkspaceId) as unknown as
      | { id: number; timezone: string; is_demo_sandbox: number }
      | undefined;

    let projectId: number | null = null;
    let timezone = wsRow?.timezone || config.timezone || 'Asia/Kolkata';

    if (req.query.project_id !== undefined && String(req.query.project_id).trim() !== '') {
      const pid = Number(req.query.project_id);
      if (!Number.isInteger(pid) || pid <= 0) {
        sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
        return null;
      }
      const project = db
        .prepare('SELECT id, workspace_id, timezone FROM projects WHERE id = ?')
        .get(pid) as unknown as { id: number; workspace_id: number; timezone: string } | undefined;

      if (!project) {
        sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
        return null;
      }
      if (project.workspace_id !== requestedWorkspaceId) {
        sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Project does not belong to the active workspace.');
        return null;
      }
      projectId = project.id;
      if (project.timezone) timezone = project.timezone;
    }

    // Strict live/test separation — defaults to 'live' unless 'test' explicitly selected
    const rawMode =
      typeof req.query.traffic_mode === 'string' ? req.query.traffic_mode.trim().toLowerCase() : 'live';
    const trafficMode: TrafficMode = rawMode === 'test' ? 'test' : 'live';

    const { fromUtc, toUtc } = resolveRangeFromQuery(req);

    return {
      workspaceId: requestedWorkspaceId,
      projectId,
      trafficMode,
      fromUtc,
      toUtc,
      timezone,
      utmSource:
        typeof req.query.utm_source === 'string' && req.query.utm_source.trim()
          ? req.query.utm_source.trim()
          : undefined,
      utmCampaign:
        typeof req.query.utm_campaign === 'string' && req.query.utm_campaign.trim()
          ? req.query.utm_campaign.trim()
          : undefined,
      deviceType:
        typeof req.query.device_type === 'string' && req.query.device_type.trim()
          ? req.query.device_type.trim().toLowerCase()
          : undefined,
      pageHost:
        typeof req.query.page_host === 'string' && req.query.page_host.trim()
          ? req.query.page_host.trim().toLowerCase()
          : undefined,
      eventType:
        typeof req.query.event_type === 'string' && req.query.event_type.trim()
          ? req.query.event_type.trim().toLowerCase()
          : undefined,
    };
  };

  // GET /api/v1/analytics/overview
  router.get('/overview', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const params = parseAuthorizedParams(req, res, auth);
    if (!params) return;

    const data = queryAnalyticsOverview(db, params);
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, data);
  });

  // GET /api/v1/analytics/breakdowns
  router.get('/breakdowns', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const params = parseAuthorizedParams(req, res, auth);
    if (!params) return;

    const data = queryAnalyticsBreakdowns(db, params);
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      scope: {
        workspace_id: params.workspaceId,
        project_id: params.projectId ?? null,
        traffic_mode: params.trafficMode,
        from_utc: params.fromUtc,
        to_utc: params.toUtc,
        timezone: params.timezone,
      },
      ...data,
    });
  });

  // GET /api/v1/analytics/events (filterable, paginated)
  router.get('/events', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const params = parseAuthorizedParams(req, res, auth);
    if (!params) return;

    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const search = typeof req.query.q === 'string' ? req.query.q : undefined;

    const data = queryAnalyticsEventsStream(db, {
      ...params,
      page: Number.isFinite(page) ? page : 1,
      limit: Number.isFinite(limit) ? limit : 25,
      search,
    });

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      scope: {
        workspace_id: params.workspaceId,
        project_id: params.projectId ?? null,
        traffic_mode: params.trafficMode,
        from_utc: params.fromUtc,
        to_utc: params.toUtc,
        timezone: params.timezone,
      },
      ...data,
    });
  });

  // GET /api/v1/analytics/retention
  router.get('/retention', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = req.query.workspace_id
      ? Number(req.query.workspace_id)
      : auth.activeWorkspaceId;
    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const policy = getWorkspaceRetentionPolicy(db, workspaceId);
    return sendApiSuccess(res, policy);
  });

  // PATCH /api/v1/analytics/retention (owner_admin only)
  router.patch('/retention', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = req.body?.workspace_id
      ? Number(req.body.workspace_id)
      : auth.activeWorkspaceId;
    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Updating analytics retention & quota policy requires Owner/Admin role.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const updated = updateWorkspaceRetentionPolicy(db, workspaceId, auth.userId, {
      raw_event_retention_days:
        body.raw_event_retention_days !== undefined
          ? Number(body.raw_event_retention_days)
          : undefined,
      rollup_retention_days:
        body.rollup_retention_days !== undefined ? Number(body.rollup_retention_days) : undefined,
      max_events_per_minute:
        body.max_events_per_minute !== undefined ? Number(body.max_events_per_minute) : undefined,
    });

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'analytics.retention_updated',
      targetType: 'workspace',
      targetId: workspaceId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: { ...updated },
    });

    return sendApiSuccess(res, updated);
  });

  // POST /api/v1/analytics/retention/prune (owner_admin only)
  router.post('/retention/prune', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = req.body?.workspace_id
      ? Number(req.body.workspace_id)
      : auth.activeWorkspaceId;
    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Pruning expired analytics data requires Owner/Admin role.'
      );
    }

    const pruned = pruneExpiredAnalyticsData(db, workspaceId);
    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'analytics.retention_pruned',
      targetType: 'workspace',
      targetId: workspaceId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: pruned,
    });

    return sendApiSuccess(res, pruned);
  });

  return router;
}
