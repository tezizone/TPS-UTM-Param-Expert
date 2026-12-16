import { Readable } from 'node:stream';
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
import type { TrafficMode } from '../../analytics/ingestionService.ts';
import type { ReportFormat } from '../../reports/exportGenerators.ts';
import {
  buildReportDataset,
  createAndRunExportJob,
  createReportDefinition,
  deleteExportJob,
  deleteReportDefinition,
  getExportJobForDownload,
  getExportJobPublicById,
  getReportDefinitionById,
  isValidTimezone,
  listExportJobs,
  listReportDefinitions,
  recordExportDownload,
  REPORT_TYPES,
  updateReportDefinition,
  VALID_REPORT_FORMATS,
  VALID_REPORT_TYPES,
  type ReportFiltersInput,
  type ReportType,
} from '../../reports/reportsService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function validateOptionalProject(
  db: DatabaseSync,
  workspaceId: number,
  rawProjectId: unknown,
  res: express.Response
): { valid: true; projectId: number | null } | { valid: false } {
  if (rawProjectId === undefined || rawProjectId === null || String(rawProjectId).trim() === '') {
    return { valid: true, projectId: null };
  }
  const pid = Number(rawProjectId);
  if (!Number.isInteger(pid) || pid <= 0) {
    sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid project_id.');
    return { valid: false };
  }
  const project = db
    .prepare('SELECT id, workspace_id FROM projects WHERE id = ?')
    .get(pid) as unknown as { id: number; workspace_id: number } | undefined;

  if (!project) {
    sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
    return { valid: false };
  }
  if (project.workspace_id !== workspaceId) {
    sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Project does not belong to the active workspace.');
    return { valid: false };
  }
  return { valid: true, projectId: project.id };
}

function parseFilters(raw: unknown): ReportFiltersInput {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  return {
    range: typeof obj.range === 'string' ? obj.range.trim() : undefined,
    fromUtc: typeof obj.fromUtc === 'string'
      ? obj.fromUtc.trim()
      : typeof obj.from_utc === 'string'
        ? obj.from_utc.trim()
        : undefined,
    toUtc: typeof obj.toUtc === 'string'
      ? obj.toUtc.trim()
      : typeof obj.to_utc === 'string'
        ? obj.to_utc.trim()
        : undefined,
    utmSource: typeof obj.utmSource === 'string'
      ? obj.utmSource.trim()
      : typeof obj.utm_source === 'string'
        ? obj.utm_source.trim()
        : undefined,
    utmCampaign: typeof obj.utmCampaign === 'string'
      ? obj.utmCampaign.trim()
      : typeof obj.utm_campaign === 'string'
        ? obj.utm_campaign.trim()
        : undefined,
    deviceType: typeof obj.deviceType === 'string'
      ? obj.deviceType.trim()
      : typeof obj.device_type === 'string'
        ? obj.device_type.trim()
        : undefined,
    pageHost: typeof obj.pageHost === 'string'
      ? obj.pageHost.trim()
      : typeof obj.page_host === 'string'
        ? obj.page_host.trim()
        : undefined,
    eventType: typeof obj.eventType === 'string'
      ? obj.eventType.trim()
      : typeof obj.event_type === 'string'
        ? obj.event_type.trim()
        : undefined,
    search: typeof obj.search === 'string' ? obj.search.trim() : undefined,
  };
}

export function createReportsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig
): express.Router {
  const router = express.Router();
  router.use(requireAuth(db, config));

  // GET /api/v1/reports/catalog — supported report types & formats
  router.get('/catalog', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      report_types: REPORT_TYPES,
      formats: ['csv', 'xlsx', 'pdf', 'json'],
      schema_version: 'tps.report.v1',
    });
  });

  // POST /api/v1/reports/preview — live query capped at 100 preview rows
  router.post('/preview', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const workspaceId = body.workspace_id ? Number(body.workspace_id) : auth.activeWorkspaceId;

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const reportType = String(body.report_type || 'utm_summary') as ReportType;
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported report_type.');
    }

    const projCheck = validateOptionalProject(db, workspaceId, body.project_id, res);
    if (!projCheck.valid) return;

    const rawMode = String(body.traffic_mode || 'live').toLowerCase();
    const trafficMode: TrafficMode = rawMode === 'test' ? 'test' : 'live';
    const filters = parseFilters(body.filters);
    const selectedColumns = Array.isArray(body.columns) ? body.columns.map(String) : undefined;
    const timezoneOverride =
      typeof body.timezone === 'string' && isValidTimezone(body.timezone.trim())
        ? body.timezone.trim()
        : undefined;

    const result = buildReportDataset(db, {
      workspaceId,
      projectId: projCheck.projectId,
      reportType,
      reportTitle: typeof body.report_name === 'string' ? body.report_name : undefined,
      trafficMode,
      filters,
      selectedColumns,
      timezoneOverride,
      maxRows: 100,
    });

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      dataset: result.dataset,
      total_rows: result.totalRows,
      truncated: result.truncated,
      preview_limit: 100,
      resolved_timezone: result.resolvedTimezone,
    });
  });

  // GET /api/v1/reports/definitions — list saved report filters
  router.get('/definitions', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = req.query.workspace_id
      ? Number(req.query.workspace_id)
      : auth.activeWorkspaceId;

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const projCheck = validateOptionalProject(db, workspaceId, req.query.project_id, res);
    if (!projCheck.valid) return;

    const items = listReportDefinitions(db, workspaceId, projCheck.projectId);
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, { items });
  });

  // POST /api/v1/reports/definitions — save report filter preset
  router.post('/definitions', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const workspaceId = body.workspace_id ? Number(body.workspace_id) : auth.activeWorkspaceId;

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role === 'read_only') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Saving report presets requires Owner/Admin, Analyst, or Developer/Tester role.'
      );
    }

    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (name.length < 2 || name.length > 120) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Report preset name must be between 2 and 120 characters.'
      );
    }

    const reportType = String(body.report_type || '') as ReportType;
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported report_type.');
    }

    const defaultFormat = String(body.default_format || 'csv').toLowerCase() as ReportFormat;
    if (!VALID_REPORT_FORMATS.has(defaultFormat)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported default_format.');
    }

    const projCheck = validateOptionalProject(db, workspaceId, body.project_id, res);
    if (!projCheck.valid) return;

    const trafficMode: TrafficMode =
      String(body.traffic_mode || 'live').toLowerCase() === 'test' ? 'test' : 'live';
    const filters = parseFilters(body.filters);
    const columns = Array.isArray(body.columns) ? body.columns.map(String) : [];

    const created = createReportDefinition(db, {
      workspaceId,
      projectId: projCheck.projectId,
      name,
      reportType,
      trafficMode,
      filters,
      columns,
      defaultFormat,
      createdBy: auth.userId,
    });

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'report.definition_created',
      targetType: 'report_definition',
      targetId: created.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        report_type: created.report_type,
        traffic_mode: created.traffic_mode,
        default_format: created.default_format,
      },
    });

    return sendApiSuccess(res, { definition: created }, 201);
  });

  // PATCH /api/v1/reports/definitions/:id
  router.patch('/definitions/:id', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const defId = Number(req.params.id);
    if (!Number.isInteger(defId) || defId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid definition ID.');
    }

    const existing = getReportDefinitionById(db, defId);
    if (!existing) {
      return sendApiError(res, 404, 'REPORT_DEFINITION_NOT_FOUND', 'Report preset not found.');
    }

    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role === 'read_only') {
      return sendApiError(res, 403, 'FORBIDDEN', 'Your workspace role cannot edit report presets.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    if (body.name !== undefined) {
      const n = String(body.name).trim();
      if (n.length < 2 || n.length > 120) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Preset name must be 2–120 characters.');
      }
    }

    let projectIdPatch: number | null | undefined = undefined;
    if (body.project_id !== undefined) {
      const projCheck = validateOptionalProject(db, existing.workspace_id, body.project_id, res);
      if (!projCheck.valid) return;
      projectIdPatch = projCheck.projectId;
    }

    let formatPatch: ReportFormat | undefined = undefined;
    if (body.default_format !== undefined) {
      const f = String(body.default_format).toLowerCase() as ReportFormat;
      if (!VALID_REPORT_FORMATS.has(f)) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported default_format.');
      }
      formatPatch = f;
    }

    const updated = updateReportDefinition(db, defId, {
      name: body.name !== undefined ? String(body.name) : undefined,
      projectId: projectIdPatch,
      trafficMode:
        body.traffic_mode !== undefined
          ? String(body.traffic_mode).toLowerCase() === 'test'
            ? 'test'
            : 'live'
          : undefined,
      filters: body.filters !== undefined ? parseFilters(body.filters) : undefined,
      columns: Array.isArray(body.columns) ? body.columns.map(String) : undefined,
      defaultFormat: formatPatch,
    });

    return sendApiSuccess(res, { definition: updated });
  });

  // DELETE /api/v1/reports/definitions/:id
  router.delete('/definitions/:id', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const defId = Number(req.params.id);
    if (!Number.isInteger(defId) || defId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid definition ID.');
    }

    const existing = getReportDefinitionById(db, defId);
    if (!existing) {
      return sendApiError(res, 404, 'REPORT_DEFINITION_NOT_FOUND', 'Report preset not found.');
    }

    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin' && access.role !== 'analyst') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Deleting saved report presets requires Owner/Admin or Analyst role.'
      );
    }

    deleteReportDefinition(db, existing.workspace_id, defId);
    recordAuditLog(db, {
      workspaceId: existing.workspace_id,
      actorUserId: auth.userId,
      action: 'report.definition_deleted',
      targetType: 'report_definition',
      targetId: defId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { deleted: true, id: defId });
  });

  // GET /api/v1/reports/exports — list export jobs
  router.get('/exports', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = req.query.workspace_id
      ? Number(req.query.workspace_id)
      : auth.activeWorkspaceId;

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const projCheck = validateOptionalProject(db, workspaceId, req.query.project_id, res);
    if (!projCheck.valid) return;

    const page = req.query.page ? Number(req.query.page) : 1;
    const limit = req.query.limit ? Number(req.query.limit) : 25;
    const result = listExportJobs(db, workspaceId, {
      projectId: projCheck.projectId,
      page: Number.isFinite(page) ? page : 1,
      limit: Number.isFinite(limit) ? limit : 25,
    });

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, result);
  });

  // POST /api/v1/reports/exports — generate & store export artifact
  router.post('/exports', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const workspaceId = body.workspace_id ? Number(body.workspace_id) : auth.activeWorkspaceId;

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role === 'read_only') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Generating new exports requires Owner/Admin, Analyst, or Developer/Tester role.'
      );
    }

    let reportDefinitionId: number | null = null;
    let reportType = String(body.report_type || '') as ReportType;
    let reportName = typeof body.report_name === 'string' ? body.report_name.trim() : '';
    let trafficMode: TrafficMode =
      String(body.traffic_mode || 'live').toLowerCase() === 'test' ? 'test' : 'live';
    let filters = parseFilters(body.filters);
    let selectedColumns = Array.isArray(body.columns) ? body.columns.map(String) : undefined;
    let rawProjectId = body.project_id;
    let format = String(body.format || '').toLowerCase() as ReportFormat;

    // Optionally hydrate from a saved report_definition_id
    if (body.report_definition_id !== undefined && body.report_definition_id !== null) {
      const defId = Number(body.report_definition_id);
      if (!Number.isInteger(defId) || defId <= 0) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid report_definition_id.');
      }
      const def = getReportDefinitionById(db, defId);
      if (!def) {
        return sendApiError(res, 404, 'REPORT_DEFINITION_NOT_FOUND', 'Report preset not found.');
      }
      if (def.workspace_id !== workspaceId) {
        return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Report preset belongs to another workspace.');
      }
      reportDefinitionId = def.id;
      reportType = reportType || def.report_type;
      reportName = reportName || def.name;
      if (body.traffic_mode === undefined) trafficMode = def.traffic_mode;
      if (body.filters === undefined) filters = def.filters;
      if (body.columns === undefined && def.columns.length > 0) selectedColumns = def.columns;
      if (rawProjectId === undefined) rawProjectId = def.project_id;
      if (!format) format = def.default_format;
    }

    if (!reportType) reportType = 'utm_summary';
    if (!VALID_REPORT_TYPES.has(reportType)) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Unsupported report_type.');
    }

    if (!format) format = 'csv';
    if (!VALID_REPORT_FORMATS.has(format)) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'Unsupported export format. Allowed formats: csv, xlsx, pdf, json.'
      );
    }

    const projCheck = validateOptionalProject(db, workspaceId, rawProjectId, res);
    if (!projCheck.valid) return;

    const timezoneOverride =
      typeof body.timezone === 'string' && isValidTimezone(body.timezone.trim())
        ? body.timezone.trim()
        : undefined;

    let expiresInSeconds = 86_400; // 24 hours default
    if (body.expires_in_seconds !== undefined && Number.isFinite(Number(body.expires_in_seconds))) {
      expiresInSeconds = Number(body.expires_in_seconds);
    } else if (
      body.expires_in_hours !== undefined &&
      Number.isFinite(Number(body.expires_in_hours))
    ) {
      expiresInSeconds = Number(body.expires_in_hours) * 3600;
    }

    const job = createAndRunExportJob(db, {
      workspaceId,
      projectId: projCheck.projectId,
      reportDefinitionId,
      reportName:
        reportName ||
        REPORT_TYPES.find((r) => r.id === reportType)?.label ||
        'TPS Attribution Report',
      reportType,
      format,
      trafficMode,
      filters,
      selectedColumns,
      timezoneOverride,
      expiresInSeconds,
      createdBy: auth.userId,
    });

    recordAuditLog(db, {
      workspaceId,
      actorUserId: auth.userId,
      action: 'report.export_created',
      targetType: 'report_export_job',
      targetId: job.id,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        report_type: job.report_type,
        format: job.format,
        traffic_mode: job.traffic_mode,
        row_count: job.row_count,
        byte_size: job.byte_size,
        expires_at: job.expires_at,
      },
    });

    return sendApiSuccess(res, { export_job: job }, 201);
  });

  // GET /api/v1/reports/exports/:id — metadata inspection
  router.get('/exports/:id', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid export job ID.');
    }

    const job = getExportJobPublicById(db, jobId);
    if (!job) {
      return sendApiError(res, 404, 'EXPORT_NOT_FOUND', 'Export job not found.');
    }

    const access = assertWorkspaceAccess(db, auth, job.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'You do not have access to this export.');
    }

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, { export_job: job });
  });

  // GET /api/v1/reports/exports/:id/download — expiring permission-checked stream
  router.get('/exports/:id/download', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid export job ID.');
    }

    const found = getExportJobForDownload(db, jobId);
    if (!found) {
      return sendApiError(res, 404, 'EXPORT_NOT_FOUND', 'Export job not found.');
    }

    // Re-verify workspace access BEFORE revealing expiry or streaming bytes
    const access = assertWorkspaceAccess(db, auth, found.meta.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(
        res,
        403,
        'WORKSPACE_FORBIDDEN',
        'You do not have permission to download this workspace export.'
      );
    }

    if (found.meta.is_expired) {
      return sendApiError(
        res,
        410,
        'EXPORT_EXPIRED',
        'This export download link has expired. Generate a fresh export to continue.'
      );
    }

    if (found.meta.status !== 'completed') {
      return sendApiError(res, 409, 'EXPORT_NOT_READY', 'Export artifact is not ready for download.');
    }

    recordExportDownload(db, jobId);
    recordAuditLog(db, {
      workspaceId: found.meta.workspace_id,
      actorUserId: auth.userId,
      action: 'report.export_downloaded',
      targetType: 'report_export_job',
      targetId: jobId,
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        format: found.meta.format,
        file_name: found.meta.file_name,
        byte_size: found.meta.byte_size,
      },
    });

    res.setHeader('Content-Type', found.meta.mime_type);
    res.setHeader('Content-Disposition', `attachment; filename="${found.meta.file_name}"`);
    res.setHeader('Content-Length', String(found.contentBuffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Report-SHA256', found.meta.sha256);
    res.setHeader('X-Report-Schema', found.meta.schema_version);

    if (found.meta.format === 'csv') {
      // Stream CSV artifact in bounded chunks
      const stream = Readable.from(found.contentBuffer);
      stream.pipe(res);
      return;
    }

    return res.status(200).send(found.contentBuffer);
  });

  // DELETE /api/v1/reports/exports/:id
  router.delete('/exports/:id', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const jobId = Number(req.params.id);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid export job ID.');
    }

    const existing = getExportJobPublicById(db, jobId);
    if (!existing) {
      return sendApiError(res, 404, 'EXPORT_NOT_FOUND', 'Export job not found.');
    }

    const access = assertWorkspaceAccess(db, auth, existing.workspace_id, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }
    if (access.role !== 'owner_admin' && access.role !== 'analyst') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Deleting export artifacts requires Owner/Admin or Analyst role.'
      );
    }

    deleteExportJob(db, existing.workspace_id, jobId);
    recordAuditLog(db, {
      workspaceId: existing.workspace_id,
      actorUserId: auth.userId,
      action: 'report.export_deleted',
      targetType: 'report_export_job',
      targetId: jobId,
      ipAddress: extractClientIp(req),
    });

    return sendApiSuccess(res, { deleted: true, id: jobId });
  });

  return router;
}
