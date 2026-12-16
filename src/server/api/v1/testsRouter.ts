import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  assertWorkspaceAccess,
  extractClientIp,
  requireAuth,
  type AuthenticatedSession,
} from '../../auth/policies.ts';
import { recordAuditLog, type WorkspaceRole } from '../../db/auditAndDemo.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';
import {
  DEFAULT_UTM_RULES,
  normalizeOriginList,
  type UtmParameterRules,
} from '../../../shared/utmEngine.ts';
import {
  buildJsonEvidenceExport,
  evaluatePreviewPermission,
  recomputeOverallEvidenceStatus,
  runOfflineSimulation,
  SIMULATED_DEVICE_PROFILES,
  type DeviceProfile,
  type EvidenceStageId,
  type EvidenceStageRecord,
  type EvidenceState,
  type OfflineSimulationOutput,
} from '../../../shared/utmTester.ts';
import {
  redactSensitiveText,
  redactUrlForLogs,
  validateWorkerEgressUrl,
  type WorkerEgressPolicy,
} from '../../worker/egressGuard.ts';
import {
  getWorkerHealthStatus,
  MAX_JOB_ATTEMPTS,
  persistWorkerExecutionResult,
  verifyWorkerToken,
  type WorkerExecutionReport,
  type WorkerRuntimeAdapters,
} from '../../worker/jobRunner.ts';

interface ProjectRow {
  id: number;
  workspace_id: number;
  name: string;
  primary_landing_url: string;
  allow_signed_url_mutation: number;
  parameter_rules_json: string;
}

interface TestRunRow {
  id: number;
  workspace_id: number;
  project_id: number;
  project_name?: string;
  mode: 'simulation' | 'manual_devtools' | 'worker_job';
  overall_status: EvidenceState;
  landing_url: string;
  iframe_dom_id: string;
  original_iframe_src: string;
  selected_keys_json: string;
  device_profile_json: string;
  notes: string;
  expected_iframe_src: string;
  simulation_result_json: string;
  stages_json: string;
  is_live_analytics: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
  observation_count?: number;
}

interface ObservationRow {
  id: number;
  workspace_id: number;
  test_run_id: number;
  stage: EvidenceStageId;
  state: EvidenceState;
  source: string;
  observed_value: string;
  notes: string;
  recorded_by: number | null;
  actor_username: string | null;
  created_at: string;
}

interface WorkerJobJoinedRow {
  id: number;
  workspace_id: number;
  project_id: number;
  project_name?: string;
  test_run_id: number | null;
  status: string;
  target_url: string;
  iframe_dom_id: string;
  requested_by: number | null;
  error_code: string;
  error_message: string;
  created_at: string;
  updated_at: string;
  retry_of_job_id?: number | null;
  attempt_number?: number;
  timeout_ms?: number;
  allow_submission_approved?: number;
  approved_by_user_id?: number | null;
  worker_id?: string | null;
  overall_status?: EvidenceState;
  termination_reason?: string;
  expected_iframe_src?: string;
  observed_parent_url?: string;
  observed_iframe_src?: string;
  egress_policy_json?: string;
  stages_json?: string;
  result_json?: string;
  redacted_console_json?: string;
  started_at?: string | null;
  completed_at?: string | null;
  cancelled_at?: string | null;
  artifact_count?: number;
}

interface WorkerArtifactRow {
  id: number;
  job_id: number;
  workspace_id: number;
  artifact_type: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
  redacted: number;
  summary: string;
  content_text: string;
  created_at: string;
}

const VALID_STAGES = new Set<EvidenceStageId>([
  'expected_url',
  'observed_iframe_src',
  'iframe_network_request',
  'iframe_readiness',
  'final_lead_evidence',
]);

const VALID_STATES = new Set<EvidenceState>([
  'Pass',
  'Fail',
  'Partial',
  'Blocked',
  'Not tested',
]);

const ALLOWED_MANUAL_SOURCES = new Set<string>(['manual_devtools', 'manual_user']);

const VALID_DEVICE_IDS = new Set<string>(SIMULATED_DEVICE_PROFILES.map((d) => d.id));

function parseJsonSafe<T>(raw: string | undefined | null, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseProjectRules(project: ProjectRow): UtmParameterRules {
  const parsed = parseJsonSafe<Partial<UtmParameterRules>>(project.parameter_rules_json, {});
  return {
    ...DEFAULT_UTM_RULES,
    ...parsed,
    allowSignedUrlMutation: project.allow_signed_url_mutation === 1,
  };
}

function getProjectVerifiedTargetOrigins(db: DatabaseSync, projectId: number): string[] {
  const origins = new Set<string>();
  const domainRows = db
    .prepare(
      "SELECT hostname FROM verified_domains WHERE project_id = ? AND status = 'verified'"
    )
    .all(projectId) as unknown as Array<{ hostname: string }>;

  for (const d of domainRows) {
    if (d.hostname) {
      const host = d.hostname.toLowerCase();
      origins.add(`https://${host}`);
      origins.add(`http://${host}`);
    }
  }
  return Array.from(origins);
}

function getProjectApprovedOrigins(
  db: DatabaseSync,
  projectId: number,
  iframeDomId?: string
): string[] {
  const origins = new Set<string>();

  const iframeRows = db
    .prepare(
      'SELECT dom_element_id, original_src, approved_origins_json FROM iframe_configs WHERE project_id = ? AND enabled = 1'
    )
    .all(projectId) as unknown as Array<{
    dom_element_id: string;
    original_src: string;
    approved_origins_json: string;
  }>;

  const matchingIframes = iframeDomId
    ? iframeRows.filter((row) => row.dom_element_id === iframeDomId)
    : [];
  const sourceRows = matchingIframes.length > 0 ? matchingIframes : iframeRows;

  for (const row of sourceRows) {
    const parsed = parseJsonSafe<string[]>(row.approved_origins_json, []);
    for (const o of normalizeOriginList(parsed)) {
      origins.add(o);
    }
    try {
      const u = new URL(row.original_src);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        origins.add(u.origin.toLowerCase());
      }
    } catch {
      // Relative original_src has no standalone origin
    }
  }

  for (const origin of getProjectVerifiedTargetOrigins(db, projectId)) {
    origins.add(origin);
  }

  return Array.from(origins);
}

function getRequestOrigin(req: express.Request): string | undefined {
  const appUrl = (process.env.APP_URL || '').trim();
  if (appUrl) {
    try {
      return new URL(appUrl).origin;
    } catch {
      // fall back to request host
    }
  }
  const host = req.get('host');
  if (!host) return undefined;
  const proto = req.protocol || 'http';
  return `${proto}://${host}`;
}

export function createTestsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  workerAdapters?: WorkerRuntimeAdapters
): express.Router {
  const router = express.Router();

  // ---------------------------------------------------------------------------
  // Batch 06 Internal Authenticated Worker Interface (X-Worker-Token, no user session)
  // ---------------------------------------------------------------------------
  const requireWorkerToken: express.RequestHandler = (req, res, next) => {
    const provided = req.header('x-worker-token') || '';
    if (!verifyWorkerToken(provided, config.playwrightWorkerToken)) {
      return sendApiError(
        res,
        401,
        'WORKER_UNAUTHORIZED',
        'Valid X-Worker-Token header is required for worker internal endpoints.'
      );
    }
    return next();
  };

  // POST /api/v1/tests/worker/internal/heartbeat — isolated worker health registration
  router.post('/worker/internal/heartbeat', requireWorkerToken, (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const workerId =
      typeof body.worker_id === 'string' ? body.worker_id.trim().slice(0, 96) : '';
    const statusRaw = typeof body.status === 'string' ? body.status.trim() : 'healthy';
    const status =
      statusRaw === 'healthy' || statusRaw === 'draining' || statusRaw === 'unavailable'
        ? statusRaw
        : 'unavailable';

    if (!workerId) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'worker_id is required.');
    }

    const browserEngine =
      typeof body.browser_engine === 'string'
        ? body.browser_engine.trim().slice(0, 48)
        : 'chromium';
    const browserVersion =
      typeof body.browser_version === 'string'
        ? body.browser_version.trim().slice(0, 64)
        : 'unknown';
    const maxConcurrency = Math.min(
      Math.max(Number(body.max_concurrency) || config.workerMaxConcurrency, 1),
      8
    );
    const activeJobs = Math.max(Number(body.active_jobs) || 0, 0);
    const capabilitiesJson = JSON.stringify(
      body.capabilities && typeof body.capabilities === 'object' ? body.capabilities : {}
    );
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO worker_heartbeats (
        worker_id, status, browser_engine, browser_version,
        max_concurrency, active_jobs, capabilities_json, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(worker_id) DO UPDATE SET
        status = excluded.status,
        browser_engine = excluded.browser_engine,
        browser_version = excluded.browser_version,
        max_concurrency = excluded.max_concurrency,
        active_jobs = excluded.active_jobs,
        capabilities_json = excluded.capabilities_json,
        last_seen_at = excluded.last_seen_at`
    ).run(
      workerId,
      status,
      browserEngine,
      browserVersion,
      maxConcurrency,
      activeJobs,
      capabilitiesJson,
      now
    );

    return sendApiSuccess(res, {
      acknowledged: true,
      worker_id: workerId,
      status,
      last_seen_at: now,
    });
  });

  // POST /api/v1/tests/worker/internal/claim — claim oldest queued job for isolated execution
  router.post('/worker/internal/claim', requireWorkerToken, (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const workerId =
      typeof body.worker_id === 'string' ? body.worker_id.trim().slice(0, 96) : '';
    if (!workerId) {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'worker_id is required.');
    }

    const candidate = db
      .prepare(
        `SELECT wj.*, d.timeout_ms, d.allow_submission_approved, d.expected_iframe_src,
                d.egress_policy_json, d.result_json
         FROM worker_jobs wj
         JOIN worker_job_details d ON d.job_id = wj.id
         WHERE wj.status = 'queued'
         ORDER BY wj.created_at ASC, wj.id ASC
         LIMIT 1`
      )
      .get() as unknown as WorkerJobJoinedRow | undefined;

    if (!candidate) {
      return sendApiSuccess(res, { job: null });
    }

    const now = new Date().toISOString();
    const updateRes = db
      .prepare(
        `UPDATE worker_jobs
         SET status = 'running', updated_at = ?
         WHERE id = ? AND status = 'queued'`
      )
      .run(now, candidate.id);

    if (Number(updateRes.changes) === 0) {
      return sendApiSuccess(res, { job: null });
    }

    db.prepare(
      `UPDATE worker_job_details
       SET worker_id = ?, started_at = ?
       WHERE job_id = ?`
    ).run(workerId, now, candidate.id);

    const meta = parseJsonSafe<{ expected_transferred_params?: Record<string, string> }>(
      candidate.result_json,
      {}
    );
    const egressPolicy = parseJsonSafe<WorkerEgressPolicy>(candidate.egress_policy_json, {
      approvedOrigins: [],
      allowedTestOrigins: [],
      isProduction: config.profile === 'production',
    });

    return sendApiSuccess(res, {
      job: {
        job_id: candidate.id,
        workspace_id: candidate.workspace_id,
        project_id: candidate.project_id,
        test_run_id: candidate.test_run_id,
        target_url: candidate.target_url,
        iframe_dom_id: candidate.iframe_dom_id,
        expected_iframe_src: candidate.expected_iframe_src || '',
        expected_transferred_params: meta.expected_transferred_params || {},
        timeout_ms: candidate.timeout_ms || config.workerDefaultTimeoutMs,
        allow_submission_approved: candidate.allow_submission_approved === 1,
        egress_policy: egressPolicy,
      },
    });
  });

  // POST /api/v1/tests/worker/internal/jobs/:jobId/complete — submit worker execution report
  router.post('/worker/internal/jobs/:jobId/complete', requireWorkerToken, (req, res) => {
    const jobId = Number(req.params.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 400, 'INVALID_JOB_ID', 'Invalid worker job ID.');
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const workerId =
      typeof body.worker_id === 'string' ? body.worker_id.trim().slice(0, 96) : 'external-worker';
    const report = body.report as WorkerExecutionReport | undefined;

    if (!report || typeof report !== 'object') {
      return sendApiError(res, 422, 'VALIDATION_ERROR', 'report payload is required.');
    }

    const job = db
      .prepare(
        `SELECT wj.*, d.expected_iframe_src, d.result_json
         FROM worker_jobs wj
         JOIN worker_job_details d ON d.job_id = wj.id
         WHERE wj.id = ?`
      )
      .get(jobId) as unknown as WorkerJobJoinedRow | undefined;

    if (!job) {
      return sendApiError(res, 404, 'WORKER_JOB_NOT_FOUND', 'Worker job not found.');
    }

    if (job.status === 'cancelled') {
      return sendApiError(
        res,
        409,
        'JOB_ALREADY_CANCELLED',
        'Worker job was cancelled before completion.'
      );
    }

    const meta = parseJsonSafe<{ expected_transferred_params?: Record<string, string> }>(
      job.result_json,
      {}
    );

    const evaluated = persistWorkerExecutionResult(db, {
      jobId: job.id,
      workspaceId: job.workspace_id,
      testRunId: job.test_run_id,
      workerId,
      expectedIframeSrc: job.expected_iframe_src || '',
      expectedTransferredParams: meta.expected_transferred_params || {},
      report,
    });

    recordAuditLog(db, {
      workspaceId: job.workspace_id,
      actorUserId: job.requested_by,
      action:
        evaluated.jobStatus === 'completed' ? 'worker_job.completed' : 'worker_job.failed',
      targetType: 'worker_job',
      targetId: String(job.id),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        worker_id: workerId,
        overall_status: evaluated.overallStatus,
        termination_reason: evaluated.terminationReason,
        artifact_count: evaluated.artifacts.length,
        is_live_analytics: false,
      },
    });

    return sendApiSuccess(res, {
      job_id: job.id,
      status: evaluated.jobStatus,
      overall_status: evaluated.overallStatus,
      termination_reason: evaluated.terminationReason,
    });
  });

  // ---------------------------------------------------------------------------
  // Authenticated User Routes (Session + Workspace RBAC)
  // ---------------------------------------------------------------------------
  router.use(requireAuth(db, config));

  const loadAuthorizedProject = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession,
    projectId: number
  ): { project: ProjectRow; role: WorkspaceRole } | null => {
    const project = db
      .prepare(
        'SELECT id, workspace_id, name, primary_landing_url, allow_signed_url_mutation, parameter_rules_json FROM projects WHERE id = ?'
      )
      .get(projectId) as unknown as ProjectRow | undefined;

    if (!project) {
      sendApiError(res, 404, 'PROJECT_NOT_FOUND', 'Project not found.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, project.workspace_id, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
      return null;
    }

    return { project, role: access.role };
  };

  const loadAuthorizedRun = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession,
    runId: number
  ): { run: TestRunRow; role: WorkspaceRole } | null => {
    const run = db
      .prepare(
        `SELECT tr.*, p.name AS project_name
         FROM test_runs tr
         LEFT JOIN projects p ON p.id = tr.project_id
         WHERE tr.id = ?`
      )
      .get(runId) as unknown as TestRunRow | undefined;

    if (!run) {
      sendApiError(res, 404, 'TEST_RUN_NOT_FOUND', 'Test run not found.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, run.workspace_id, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
      return null;
    }

    return { run, role: access.role };
  };

  const loadAuthorizedWorkerJob = (
    req: express.Request,
    res: express.Response,
    auth: AuthenticatedSession,
    jobId: number
  ): { job: WorkerJobJoinedRow; role: WorkspaceRole } | null => {
    const job = db
      .prepare(
        `SELECT wj.*, p.name AS project_name,
                d.retry_of_job_id, d.attempt_number, d.timeout_ms,
                d.allow_submission_approved, d.approved_by_user_id, d.worker_id,
                d.overall_status, d.termination_reason, d.expected_iframe_src,
                d.observed_parent_url, d.observed_iframe_src, d.egress_policy_json,
                d.stages_json, d.result_json, d.redacted_console_json,
                d.started_at, d.completed_at, d.cancelled_at,
                (SELECT COUNT(*) FROM worker_artifacts a WHERE a.job_id = wj.id) AS artifact_count
         FROM worker_jobs wj
         LEFT JOIN projects p ON p.id = wj.project_id
         LEFT JOIN worker_job_details d ON d.job_id = wj.id
         WHERE wj.id = ?`
      )
      .get(jobId) as unknown as WorkerJobJoinedRow | undefined;

    if (!job) {
      sendApiError(res, 404, 'WORKER_JOB_NOT_FOUND', 'Worker job not found.');
      return null;
    }

    const access = assertWorkspaceAccess(db, auth, job.workspace_id, req);
    if (!access.allowed) {
      sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
      return null;
    }

    return { job, role: access.role };
  };

  const formatWorkerJob = (row: WorkerJobJoinedRow, includeArtifacts = false) => {
    const artifacts = includeArtifacts
      ? (db
          .prepare(
            `SELECT id, job_id, workspace_id, artifact_type, mime_type, byte_size,
                    sha256, redacted, summary, content_text, created_at
             FROM worker_artifacts
             WHERE job_id = ?
             ORDER BY id ASC`
          )
          .all(row.id) as unknown as WorkerArtifactRow[])
      : undefined;

    return {
      id: row.id,
      workspace_id: row.workspace_id,
      project_id: row.project_id,
      project_name: row.project_name || null,
      test_run_id: row.test_run_id,
      status: row.status,
      overall_status: row.overall_status || 'Blocked',
      termination_reason: row.termination_reason || '',
      target_url: redactUrlForLogs(row.target_url),
      iframe_dom_id: row.iframe_dom_id,
      expected_iframe_src: redactUrlForLogs(row.expected_iframe_src || ''),
      observed_parent_url: redactUrlForLogs(row.observed_parent_url || ''),
      observed_iframe_src: redactUrlForLogs(row.observed_iframe_src || ''),
      attempt_number: row.attempt_number ?? 1,
      retry_of_job_id: row.retry_of_job_id ?? null,
      timeout_ms: row.timeout_ms ?? config.workerDefaultTimeoutMs,
      allow_submission_approved: row.allow_submission_approved === 1,
      worker_id: row.worker_id || null,
      error_code: row.error_code,
      error_message: row.error_message,
      stages: parseJsonSafe<EvidenceStageRecord[]>(row.stages_json, []),
      result: parseJsonSafe<Record<string, unknown>>(row.result_json, {}),
      redacted_console: parseJsonSafe<Array<Record<string, unknown>>>(
        row.redacted_console_json,
        []
      ),
      artifact_count: row.artifact_count ?? (artifacts ? artifacts.length : 0),
      ...(artifacts
        ? {
            artifacts: artifacts.map((a) => ({
              id: a.id,
              artifact_type: a.artifact_type,
              mime_type: a.mime_type,
              byte_size: a.byte_size,
              sha256: a.sha256,
              redacted: a.redacted === 1,
              summary: a.summary,
              content_text: a.content_text,
              created_at: a.created_at,
            })),
          }
        : {}),
      is_live_analytics: false as const,
      started_at: row.started_at || null,
      completed_at: row.completed_at || null,
      cancelled_at: row.cancelled_at || null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  };

  const formatRunSummary = (row: TestRunRow) => ({
    id: row.id,
    workspace_id: row.workspace_id,
    project_id: row.project_id,
    project_name: row.project_name || null,
    mode: row.mode,
    overall_status: row.overall_status,
    landing_url: row.landing_url,
    iframe_dom_id: row.iframe_dom_id,
    original_iframe_src: row.original_iframe_src,
    expected_iframe_src: row.expected_iframe_src,
    selected_keys: parseJsonSafe<string[]>(row.selected_keys_json, []),
    device_profile: parseJsonSafe<Record<string, unknown>>(row.device_profile_json, {}),
    notes: row.notes,
    stages: parseJsonSafe<EvidenceStageRecord[]>(row.stages_json, []),
    is_live_analytics: false as const,
    observation_count: row.observation_count ?? 0,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  });

  // POST /api/v1/tests/simulate — purely offline deterministic simulation (zero network access, never live analytics)
  router.post('/simulate', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = body.project_id ? Number(body.project_id) : null;
    const landingUrl = typeof body.landing_url === 'string' ? body.landing_url.trim() : '';
    const iframeDomId = typeof body.iframe_dom_id === 'string' ? body.iframe_dom_id.trim() : '';
    const originalIframeSrc =
      typeof body.original_iframe_src === 'string' ? body.original_iframe_src.trim() : '';

    if (!landingUrl || !iframeDomId || !originalIframeSrc) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'landing_url, iframe_dom_id, and original_iframe_src are required.'
      );
    }

    let projectRules: Partial<UtmParameterRules> | undefined;
    let approvedOrigins: string[] = [];

    if (projectId !== null && Number.isInteger(projectId) && projectId > 0) {
      const authorized = loadAuthorizedProject(req, res, auth, projectId);
      if (!authorized) return;
      projectRules = parseProjectRules(authorized.project);
      approvedOrigins = getProjectApprovedOrigins(db, authorized.project.id, iframeDomId);
    } else if (Array.isArray(body.approved_origins)) {
      approvedOrigins = normalizeOriginList(body.approved_origins.map(String));
    }

    const selectedKeys = Array.isArray(body.selected_keys)
      ? body.selected_keys.map((k) => String(k).trim()).filter(Boolean)
      : undefined;

    const deviceProfileId =
      typeof body.device_profile_id === 'string' && VALID_DEVICE_IDS.has(body.device_profile_id)
        ? (body.device_profile_id as DeviceProfile['id'])
        : 'desktop_chrome';

    const simulation = runOfflineSimulation({
      landingUrl,
      iframeDomId,
      originalIframeSrc,
      selectedKeys,
      approvedOrigins: approvedOrigins.length > 0 ? approvedOrigins : undefined,
      projectRules,
      deviceProfileId,
    });

    const previewPermission = evaluatePreviewPermission(
      simulation.transform.outputUrl,
      approvedOrigins,
      getRequestOrigin(req)
    );

    return sendApiSuccess(res, {
      simulation,
      approved_origins_applied: approvedOrigins,
      preview_permission: previewPermission,
      counted_as_live_analytics: false,
    });
  });

  // GET /api/v1/tests/runs — searchable workspace-scoped test history
  router.get('/runs', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.query.workspace_id || auth.activeWorkspaceId);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 400, 'INVALID_WORKSPACE', 'A valid workspace_id is required.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const projectIdParam = req.query.project_id ? Number(req.query.project_id) : null;
    const statusParam = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const queryParam = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const rawLimit = Number(req.query.limit || 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50;

    const clauses: string[] = ['tr.workspace_id = ?'];
    const params: Array<string | number> = [workspaceId];

    if (projectIdParam !== null && Number.isInteger(projectIdParam) && projectIdParam > 0) {
      clauses.push('tr.project_id = ?');
      params.push(projectIdParam);
    }

    if (statusParam && VALID_STATES.has(statusParam as EvidenceState)) {
      clauses.push('tr.overall_status = ?');
      params.push(statusParam);
    }

    if (queryParam) {
      const likePattern = `%${queryParam}%`;
      clauses.push(
        '(tr.landing_url LIKE ? OR tr.iframe_dom_id LIKE ? OR tr.original_iframe_src LIKE ? OR tr.expected_iframe_src LIKE ? OR tr.notes LIKE ?)'
      );
      params.push(likePattern, likePattern, likePattern, likePattern, likePattern);
    }

    params.push(limit);

    const rows = db
      .prepare(
        `SELECT tr.*, p.name AS project_name,
          (SELECT COUNT(*) FROM test_observations obs WHERE obs.test_run_id = tr.id) AS observation_count
         FROM test_runs tr
         LEFT JOIN projects p ON p.id = tr.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY tr.created_at DESC, tr.id DESC
         LIMIT ?`
      )
      .all(...params) as unknown as TestRunRow[];

    return sendApiSuccess(res, {
      workspace_id: workspaceId,
      runs: rows.map(formatRunSummary),
      counted_as_live_analytics: false,
    });
  });

  // POST /api/v1/tests/runs — save a test run preserving inputs & expected simulation evidence
  router.post('/runs', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const body = (req.body || {}) as Record<string, unknown>;
    const projectId = Number(body.project_id);

    if (!Number.isInteger(projectId) || projectId <= 0) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'A valid project_id is required to save a test run.'
      );
    }

    const authorized = loadAuthorizedProject(req, res, auth, projectId);
    if (!authorized) return;

    if (authorized.role === 'read_only') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Read-only workspace members cannot save test runs.'
      );
    }

    const landingUrl = typeof body.landing_url === 'string' ? body.landing_url.trim() : '';
    const iframeDomId = typeof body.iframe_dom_id === 'string' ? body.iframe_dom_id.trim() : '';
    const originalIframeSrc =
      typeof body.original_iframe_src === 'string' ? body.original_iframe_src.trim() : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';

    if (!landingUrl || !iframeDomId || !originalIframeSrc) {
      return sendApiError(
        res,
        422,
        'VALIDATION_ERROR',
        'landing_url, iframe_dom_id, and original_iframe_src are required.'
      );
    }

    const selectedKeys = Array.isArray(body.selected_keys)
      ? body.selected_keys.map((k) => String(k).trim()).filter(Boolean)
      : [];

    const deviceProfileId =
      typeof body.device_profile_id === 'string' && VALID_DEVICE_IDS.has(body.device_profile_id)
        ? (body.device_profile_id as DeviceProfile['id'])
        : 'desktop_chrome';

    const projectRules = parseProjectRules(authorized.project);
    const approvedOrigins = getProjectApprovedOrigins(db, authorized.project.id, iframeDomId);

    const simulation = runOfflineSimulation({
      landingUrl,
      iframeDomId,
      originalIframeSrc,
      selectedKeys: selectedKeys.length > 0 ? selectedKeys : undefined,
      approvedOrigins: approvedOrigins.length > 0 ? approvedOrigins : undefined,
      projectRules,
      deviceProfileId,
    });

    const now = new Date().toISOString();
    const insertResult = db
      .prepare(
        `INSERT INTO test_runs (
          workspace_id, project_id, mode, overall_status,
          landing_url, iframe_dom_id, original_iframe_src,
          selected_keys_json, device_profile_json, notes,
          expected_iframe_src, simulation_result_json, stages_json,
          is_live_analytics, created_by, created_at, updated_at
        ) VALUES (?, ?, 'simulation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      )
      .run(
        authorized.project.workspace_id,
        authorized.project.id,
        simulation.overallStatus,
        landingUrl,
        iframeDomId,
        originalIframeSrc,
        JSON.stringify(selectedKeys),
        JSON.stringify(simulation.deviceProfile),
        notes,
        simulation.transform.outputUrl,
        JSON.stringify({
          transform: simulation.transform,
          detectedParams: simulation.detectedParams,
          comparison: simulation.comparison,
          devtoolsSteps: simulation.devtoolsSteps,
          browserRestrictions: simulation.browserRestrictions,
        }),
        JSON.stringify(simulation.stages),
        auth.userId,
        now,
        now
      );

    const runId = Number(insertResult.lastInsertRowid);

    recordAuditLog(db, {
      workspaceId: authorized.project.workspace_id,
      actorUserId: auth.userId,
      action: 'test_run.created',
      targetType: 'test_run',
      targetId: String(runId),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        project_id: authorized.project.id,
        iframe_dom_id: iframeDomId,
        overall_status: simulation.overallStatus,
        is_live_analytics: false,
      },
    });

    const created = db
      .prepare(
        `SELECT tr.*, p.name AS project_name, 0 AS observation_count
         FROM test_runs tr
         LEFT JOIN projects p ON p.id = tr.project_id
         WHERE tr.id = ?`
      )
      .get(runId) as unknown as TestRunRow;

    const previewPermission = evaluatePreviewPermission(
      created.expected_iframe_src,
      approvedOrigins,
      getRequestOrigin(req)
    );

    return sendApiSuccess(
      res,
      {
        run: {
          ...formatRunSummary(created),
          simulation_result: parseJsonSafe<Partial<OfflineSimulationOutput>>(
            created.simulation_result_json,
            {}
          ),
          observations: [],
          preview_permission: previewPermission,
        },
      },
      201
    );
  });

  // GET /api/v1/tests/runs/:runId — inspect full saved run and manual observations
  router.get('/runs/:runId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      return sendApiError(res, 400, 'INVALID_RUN_ID', 'Invalid test run ID.');
    }

    const authorized = loadAuthorizedRun(req, res, auth, runId);
    if (!authorized) return;

    const observations = db
      .prepare(
        `SELECT o.*, u.username AS actor_username
         FROM test_observations o
         LEFT JOIN users u ON u.id = o.recorded_by
         WHERE o.test_run_id = ?
         ORDER BY o.id DESC`
      )
      .all(runId) as unknown as ObservationRow[];

    const approvedOrigins = getProjectApprovedOrigins(
      db,
      authorized.run.project_id,
      authorized.run.iframe_dom_id
    );

    const previewPermission = evaluatePreviewPermission(
      authorized.run.expected_iframe_src,
      approvedOrigins,
      getRequestOrigin(req)
    );

    return sendApiSuccess(res, {
      run: {
        ...formatRunSummary({
          ...authorized.run,
          observation_count: observations.length,
        }),
        simulation_result: parseJsonSafe<Partial<OfflineSimulationOutput>>(
          authorized.run.simulation_result_json,
          {}
        ),
        observations: observations.map((o) => ({
          id: o.id,
          stage: o.stage,
          state: o.state,
          source: o.source,
          automated: false,
          observed_value: o.observed_value,
          notes: o.notes,
          actor_username: o.actor_username || null,
          created_at: o.created_at,
        })),
        preview_permission: previewPermission,
      },
    });
  });

  // POST /api/v1/tests/runs/:runId/observations — record manual observation with explicit manual source
  router.post('/runs/:runId/observations', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      return sendApiError(res, 400, 'INVALID_RUN_ID', 'Invalid test run ID.');
    }

    const authorized = loadAuthorizedRun(req, res, auth, runId);
    if (!authorized) return;

    if (authorized.role === 'read_only') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Read-only workspace members cannot record manual observations.'
      );
    }

    const body = (req.body || {}) as Record<string, unknown>;
    const stage = typeof body.stage === 'string' ? body.stage.trim() : '';
    const state = typeof body.state === 'string' ? body.state.trim() : '';
    const source = typeof body.source === 'string' ? body.source.trim() : 'manual_devtools';
    const observedValue =
      typeof body.observed_value === 'string' ? body.observed_value.trim().slice(0, 2000) : '';
    const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';

    if (!VALID_STAGES.has(stage as EvidenceStageId)) {
      return sendApiError(
        res,
        422,
        'INVALID_STAGE',
        'stage must be one of expected_url, observed_iframe_src, iframe_network_request, iframe_readiness, or final_lead_evidence.'
      );
    }

    if (!VALID_STATES.has(state as EvidenceState)) {
      return sendApiError(
        res,
        422,
        'INVALID_STATE',
        'state must be one of Pass, Fail, Partial, Blocked, or Not tested.'
      );
    }

    if (!ALLOWED_MANUAL_SOURCES.has(source)) {
      return sendApiError(
        res,
        422,
        'INVALID_OBSERVATION_SOURCE',
        'Manual observation source must be manual_devtools or manual_user. Automated worker checks cannot be spoofed through manual endpoints.'
      );
    }

    const now = new Date().toISOString();
    const obsInsert = db
      .prepare(
        `INSERT INTO test_observations (
          workspace_id, test_run_id, stage, state, source,
          observed_value, notes, recorded_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        authorized.run.workspace_id,
        runId,
        stage,
        state,
        source,
        observedValue,
        notes,
        auth.userId,
        now
      );

    const observationId = Number(obsInsert.lastInsertRowid);

    const stages = parseJsonSafe<EvidenceStageRecord[]>(authorized.run.stages_json, []);
    const updatedStages = stages.map((item) => {
      if (item.stage !== stage) return item;
      const sourceLabel = source === 'manual_devtools' ? 'Manual DevTools' : 'Manual User';
      return {
        ...item,
        state: state as EvidenceState,
        source: source as 'manual_devtools' | 'manual_user',
        automated: false,
        observedValue: observedValue || item.observedValue,
        summary: notes
          ? `[${sourceLabel}] ${notes}`
          : `[${sourceLabel}] Recorded as ${state}.`,
        updatedAt: now,
      };
    });

    const nextOverallStatus = recomputeOverallEvidenceStatus(updatedStages);
    const nextMode =
      authorized.run.mode === 'simulation' ? 'manual_devtools' : authorized.run.mode;

    db.prepare(
      `UPDATE test_runs
       SET stages_json = ?, overall_status = ?, mode = ?, updated_at = ?
       WHERE id = ?`
    ).run(JSON.stringify(updatedStages), nextOverallStatus, nextMode, now, runId);

    recordAuditLog(db, {
      workspaceId: authorized.run.workspace_id,
      actorUserId: auth.userId,
      action: 'test_run.observation_recorded',
      targetType: 'test_run',
      targetId: String(runId),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        observation_id: observationId,
        stage,
        state,
        source,
        automated: false,
        overall_status: nextOverallStatus,
      },
    });

    return sendApiSuccess(
      res,
      {
        observation: {
          id: observationId,
          test_run_id: runId,
          stage,
          state,
          source,
          automated: false,
          observed_value: observedValue,
          notes,
          actor_username: auth.username,
          created_at: now,
        },
        overall_status: nextOverallStatus,
        mode: nextMode,
        stages: updatedStages,
      },
      201
    );
  });

  // GET /api/v1/tests/runs/:runId/export.json — single-run JSON evidence export
  router.get('/runs/:runId/export.json', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      return sendApiError(res, 400, 'INVALID_RUN_ID', 'Invalid test run ID.');
    }

    const authorized = loadAuthorizedRun(req, res, auth, runId);
    if (!authorized) return;

    const observations = db
      .prepare(
        `SELECT o.*, u.username AS actor_username
         FROM test_observations o
         LEFT JOIN users u ON u.id = o.recorded_by
         WHERE o.test_run_id = ?
         ORDER BY o.id ASC`
      )
      .all(runId) as unknown as ObservationRow[];

    const payload = buildJsonEvidenceExport({
      id: authorized.run.id,
      workspace_id: authorized.run.workspace_id,
      project_id: authorized.run.project_id,
      project_name: authorized.run.project_name,
      mode: authorized.run.mode,
      overall_status: authorized.run.overall_status,
      landing_url: authorized.run.landing_url,
      iframe_dom_id: authorized.run.iframe_dom_id,
      original_iframe_src: authorized.run.original_iframe_src,
      expected_iframe_src: authorized.run.expected_iframe_src,
      selected_keys: parseJsonSafe<string[]>(authorized.run.selected_keys_json, []),
      device_profile: parseJsonSafe<Record<string, unknown>>(
        authorized.run.device_profile_json,
        {}
      ),
      notes: authorized.run.notes,
      stages: parseJsonSafe<EvidenceStageRecord[]>(authorized.run.stages_json, []),
      observations: observations.map((o) => ({
        id: o.id,
        stage: o.stage,
        state: o.state,
        source: o.source,
        observed_value: o.observed_value,
        notes: o.notes,
        actor_username: o.actor_username || undefined,
        created_at: o.created_at,
      })),
      created_at: authorized.run.created_at,
      updated_at: authorized.run.updated_at,
    });

    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="tps-utm-evidence-run-${authorized.run.id}.json"`
    );
    return res.status(200).send(JSON.stringify(payload, null, 2));
  });

  // DELETE /api/v1/tests/runs/:runId — delete saved test run (owner_admin / developer_tester)
  router.delete('/runs/:runId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const runId = Number(req.params.runId);
    if (!Number.isInteger(runId) || runId <= 0) {
      return sendApiError(res, 400, 'INVALID_RUN_ID', 'Invalid test run ID.');
    }

    const authorized = loadAuthorizedRun(req, res, auth, runId);
    if (!authorized) return;

    if (authorized.role !== 'owner_admin' && authorized.role !== 'developer_tester') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Only workspace owners/admins or developer/testers can delete saved test runs.'
      );
    }

    db.prepare('DELETE FROM test_runs WHERE id = ?').run(runId);

    recordAuditLog(db, {
      workspaceId: authorized.run.workspace_id,
      actorUserId: auth.userId,
      action: 'test_run.deleted',
      targetType: 'test_run',
      targetId: String(runId),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        project_id: authorized.run.project_id,
      },
    });

    return sendApiSuccess(res, { deleted: true, id: runId });
  });

  // ---------------------------------------------------------------------------
  // Batch 06 Automated Live Browser Testing Worker APIs
  // ---------------------------------------------------------------------------

  // GET /api/v1/tests/worker/status — honest worker & browser health check
  router.get('/worker/status', (_req, res) => {
    const health = getWorkerHealthStatus(db, config, workerAdapters);
    return sendApiSuccess(res, {
      ...health,
      scheduled_batch: 'Batch 06',
    });
  });

  const enqueueOrExecuteWorkerJob = async (params: {
    req: express.Request;
    res: express.Response;
    auth: AuthenticatedSession;
    project: ProjectRow;
    targetUrl: string;
    iframeDomId: string;
    originalIframeSrc?: string;
    selectedKeys?: string[];
    testRunId: number | null;
    timeoutMs: number;
    allowFormSubmission: boolean;
    submissionApprovalConfirmed: boolean;
    retryOfJobId: number | null;
    attemptNumber: number;
  }) => {
    const {
      req,
      res,
      auth,
      project,
      targetUrl,
      iframeDomId,
      testRunId,
      timeoutMs,
      allowFormSubmission,
      submissionApprovalConfirmed,
      retryOfJobId,
      attemptNumber,
    } = params;

    const isProduction = config.profile === 'production';

    // 1. Strictly enforce no automatic live form submissions
    if (allowFormSubmission) {
      if (isProduction) {
        return sendApiError(
          res,
          403,
          'LIVE_SUBMISSION_FORBIDDEN',
          'Automated live form submissions are strictly forbidden in production environments.'
        );
      }
      if (!submissionApprovalConfirmed) {
        return sendApiError(
          res,
          403,
          'SUBMISSION_APPROVAL_REQUIRED',
          'Explicit submission_approval_confirmed=true is required for controlled fixture test submissions.'
        );
      }
    }

    // 2. Build strict egress policy: target MUST be a verified project domain (or non-prod isolated test fixture origin)
    const verifiedLandingOrigins = getProjectVerifiedTargetOrigins(db, project.id);
    const allApprovedOrigins = Array.from(
      new Set([
        ...verifiedLandingOrigins,
        ...getProjectApprovedOrigins(db, project.id, iframeDomId),
      ])
    );

    const landingPolicy: WorkerEgressPolicy = {
      approvedOrigins: verifiedLandingOrigins,
      allowedTestOrigins: config.workerAllowedTestOrigins,
      isProduction,
    };

    const egressCheck = await validateWorkerEgressUrl(targetUrl, landingPolicy, {
      lookupIps: workerAdapters?.lookupIps,
      requireOriginAllowlist: true,
    });

    if (!egressCheck.allowed) {
      if (egressCheck.blockCode === 'ORIGIN_NOT_APPROVED') {
        recordAuditLog(db, {
          workspaceId: project.workspace_id,
          actorUserId: auth.userId,
          action: 'worker_job.rejected_unauthorized_target',
          targetType: 'project',
          targetId: String(project.id),
          ipAddress: extractClientIp(req),
          sanitizedMeta: {
            target_origin: egressCheck.origin,
            reason: egressCheck.reason,
          },
        });
        return sendApiError(
          res,
          403,
          'TARGET_NOT_AUTHORIZED',
          'Target URL origin is not a verified domain for this project. Verify domain ownership before running automated browser tests.',
          {
            target_origin: egressCheck.origin,
            block_code: egressCheck.blockCode,
          }
        );
      }

      recordAuditLog(db, {
        workspaceId: project.workspace_id,
        actorUserId: auth.userId,
        action: 'worker_job.rejected_egress_policy',
        targetType: 'project',
        targetId: String(project.id),
        ipAddress: extractClientIp(req),
        sanitizedMeta: {
          block_code: egressCheck.blockCode,
          target_host: egressCheck.hostname,
        },
      });
      return sendApiError(
        res,
        422,
        'EGRESS_BLOCKED',
        egressCheck.reason || 'Target URL blocked by strict SSRF and network egress policy.',
        {
          block_code: egressCheck.blockCode,
        }
      );
    }

    if (allowFormSubmission && !egressCheck.isIsolatedTestOrigin) {
      return sendApiError(
        res,
        403,
        'LIVE_SUBMISSION_FORBIDDEN',
        'Test form submissions are only permitted on explicitly configured non-production controlled test fixture origins, never on live external domains.'
      );
    }

    // 3. Resolve iframe config and compute deterministic expected iframe SRC + transferred params
    let resolvedOriginalIframeSrc = (params.originalIframeSrc || '').trim();
    if (!resolvedOriginalIframeSrc) {
      const iframeRow = db
        .prepare(
          'SELECT original_src FROM iframe_configs WHERE project_id = ? AND dom_element_id = ? AND enabled = 1 LIMIT 1'
        )
        .get(project.id, iframeDomId) as unknown as { original_src: string } | undefined;
      resolvedOriginalIframeSrc = iframeRow?.original_src || '';
    }

    const projectRules = parseProjectRules(project);
    const fullEgressPolicy: WorkerEgressPolicy = {
      approvedOrigins: allApprovedOrigins,
      allowedTestOrigins: config.workerAllowedTestOrigins,
      isProduction,
    };

    const simulation = resolvedOriginalIframeSrc
      ? runOfflineSimulation({
          landingUrl: targetUrl,
          iframeDomId,
          originalIframeSrc: resolvedOriginalIframeSrc,
          selectedKeys:
            params.selectedKeys && params.selectedKeys.length > 0
              ? params.selectedKeys
              : undefined,
          approvedOrigins: [
            ...allApprovedOrigins,
            ...(isProduction ? [] : config.workerAllowedTestOrigins),
          ],
          projectRules,
        })
      : null;

    const expectedIframeSrc = simulation?.transform.outputUrl || resolvedOriginalIframeSrc;
    const expectedTransferredParams = simulation?.transform.appliedParams || {};

    // 4. Enforce bounded concurrency
    const health = getWorkerHealthStatus(db, config, workerAdapters);
    if (health.active_jobs >= config.workerMaxConcurrency) {
      return sendApiError(
        res,
        429,
        'WORKER_CONCURRENCY_LIMIT',
        `Worker concurrency limit (${config.workerMaxConcurrency}) reached. Wait for active jobs to finish or cancel queued jobs.`,
        {
          active_jobs: health.active_jobs,
          max_concurrency: config.workerMaxConcurrency,
        }
      );
    }

    const now = new Date().toISOString();

    // 5. Honest unavailable worker handling: record Blocked job and return 503 (never mark as Pass)
    if (!health.worker_available) {
      const errorMessage = health.message;
      const insert = db
        .prepare(
          `INSERT INTO worker_jobs (
            workspace_id, project_id, test_run_id, status,
            target_url, iframe_dom_id, requested_by,
            error_code, error_message, created_at, updated_at
          ) VALUES (?, ?, ?, 'unavailable_no_worker', ?, ?, ?, 'WORKER_UNAVAILABLE', ?, ?, ?)`
        )
        .run(
          project.workspace_id,
          project.id,
          testRunId,
          targetUrl,
          iframeDomId,
          auth.userId,
          errorMessage,
          now,
          now
        );

      const jobId = Number(insert.lastInsertRowid);
      db.prepare(
        `INSERT INTO worker_job_details (
          job_id, workspace_id, retry_of_job_id, attempt_number, timeout_ms,
          allow_submission_approved, approved_by_user_id, overall_status,
          termination_reason, expected_iframe_src, egress_policy_json,
          stages_json, result_json, redacted_console_json, is_live_analytics
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Blocked', 'worker_unavailable', ?, ?, ?, ?, '[]', 0)`
      ).run(
        jobId,
        project.workspace_id,
        retryOfJobId,
        attemptNumber,
        timeoutMs,
        allowFormSubmission ? 1 : 0,
        allowFormSubmission ? auth.userId : null,
        expectedIframeSrc,
        JSON.stringify(fullEgressPolicy),
        JSON.stringify(simulation?.stages || []),
        JSON.stringify({
          expected_transferred_params: expectedTransferredParams,
          blocked_reason: 'worker_unavailable',
          browser_support_available: health.browser_support_available,
          counted_as_live_analytics: false,
        })
      );

      return sendApiError(res, 503, 'WORKER_UNAVAILABLE', errorMessage, {
        job_id: jobId,
        status: 'unavailable_no_worker',
        overall_status: 'Blocked',
        worker_available: false,
        browser_support_available: health.browser_support_available,
        scheduled_batch: 'Batch 06',
      });
    }

    // 6. Queue job for worker execution
    const insert = db
      .prepare(
        `INSERT INTO worker_jobs (
          workspace_id, project_id, test_run_id, status,
          target_url, iframe_dom_id, requested_by,
          error_code, error_message, created_at, updated_at
        ) VALUES (?, ?, ?, 'queued', ?, ?, ?, '', '', ?, ?)`
      )
      .run(
        project.workspace_id,
        project.id,
        testRunId,
        targetUrl,
        iframeDomId,
        auth.userId,
        now,
        now
      );

    const jobId = Number(insert.lastInsertRowid);
    db.prepare(
      `INSERT INTO worker_job_details (
        job_id, workspace_id, retry_of_job_id, attempt_number, timeout_ms,
        allow_submission_approved, approved_by_user_id, overall_status,
        termination_reason, expected_iframe_src, egress_policy_json,
        stages_json, result_json, redacted_console_json, is_live_analytics
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'Not tested', 'queued', ?, ?, ?, ?, '[]', 0)`
    ).run(
      jobId,
      project.workspace_id,
      retryOfJobId,
      attemptNumber,
      timeoutMs,
      allowFormSubmission ? 1 : 0,
      allowFormSubmission ? auth.userId : null,
      expectedIframeSrc,
      JSON.stringify(fullEgressPolicy),
      JSON.stringify(simulation?.stages || []),
      JSON.stringify({
        expected_transferred_params: expectedTransferredParams,
        counted_as_live_analytics: false,
      })
    );

    recordAuditLog(db, {
      workspaceId: project.workspace_id,
      actorUserId: auth.userId,
      action: retryOfJobId ? 'worker_job.retried' : 'worker_job.created',
      targetType: 'worker_job',
      targetId: String(jobId),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        project_id: project.id,
        iframe_dom_id: iframeDomId,
        attempt_number: attemptNumber,
        retry_of_job_id: retryOfJobId,
        timeout_ms: timeoutMs,
        allow_submission_approved: allowFormSubmission,
        is_live_analytics: false,
      },
    });

    // If an inline controlled runner adapter is attached (e.g., controlled integration fixtures), execute synchronously with bounded timeout
    if (workerAdapters?.runner) {
      const runner = workerAdapters.runner;
      const runStart = new Date().toISOString();
      db.prepare("UPDATE worker_jobs SET status = 'running', updated_at = ? WHERE id = ?").run(
        runStart,
        jobId
      );
      db.prepare(
        'UPDATE worker_job_details SET worker_id = ?, started_at = ? WHERE job_id = ?'
      ).run(runner.workerId, runStart, jobId);

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let report: WorkerExecutionReport;
      try {
        report = await runner.execute({
          jobId,
          targetUrl,
          iframeDomId,
          expectedIframeSrc,
          expectedTransferredParams,
          timeoutMs,
          allowSubmissionApproved: allowFormSubmission,
          policy: fullEgressPolicy,
          lookupIps: workerAdapters.lookupIps,
          signal: controller.signal,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        report = {
          observedParentUrl: targetUrl,
          observedIframeSrc: '',
          iframeFound: false,
          frameRequests: [],
          timedOut: controller.signal.aborted || /abort|timeout/i.test(msg),
          consoleErrors: [],
          timingMs: { totalMs: timeoutMs },
          terminationReason: controller.signal.aborted ? 'timed_out' : 'error',
          errorMessage: redactSensitiveText(msg, 300),
        };
      } finally {
        clearTimeout(timer);
      }

      persistWorkerExecutionResult(db, {
        jobId,
        workspaceId: project.workspace_id,
        testRunId,
        workerId: runner.workerId,
        expectedIframeSrc,
        expectedTransferredParams,
        report,
      });

      const finished = loadAuthorizedWorkerJob(req, res, auth, jobId);
      if (!finished) return;
      return sendApiSuccess(res, { job: formatWorkerJob(finished.job, true) }, 201);
    }

    const queued = loadAuthorizedWorkerJob(req, res, auth, jobId);
    if (!queued) return;
    return sendApiSuccess(res, { job: formatWorkerJob(queued.job, false) }, 202);
  };

  // POST /api/v1/tests/worker/jobs — request an isolated live browser verification job
  router.post('/worker/jobs', async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthenticatedSession;
      const body = (req.body || {}) as Record<string, unknown>;
      const projectId = Number(body.project_id);

      if (!Number.isInteger(projectId) || projectId <= 0) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'A valid project_id is required.');
      }

      const authorized = loadAuthorizedProject(req, res, auth, projectId);
      if (!authorized) return;

      if (authorized.role === 'read_only') {
        return sendApiError(
          res,
          403,
          'FORBIDDEN',
          'Read-only workspace members cannot request browser worker jobs.'
        );
      }

      const targetUrl = typeof body.target_url === 'string' ? body.target_url.trim() : '';
      const iframeDomId = typeof body.iframe_dom_id === 'string' ? body.iframe_dom_id.trim() : '';
      const originalIframeSrc =
        typeof body.original_iframe_src === 'string' ? body.original_iframe_src.trim() : undefined;
      const selectedKeys = Array.isArray(body.selected_keys)
        ? body.selected_keys.map((k) => String(k).trim()).filter(Boolean)
        : undefined;
      const testRunId = body.test_run_id ? Number(body.test_run_id) : null;
      const rawTimeout = Number(body.timeout_ms || config.workerDefaultTimeoutMs);
      const timeoutMs = Number.isFinite(rawTimeout)
        ? Math.min(Math.max(Math.trunc(rawTimeout), 200), 30_000)
        : config.workerDefaultTimeoutMs;

      if (!targetUrl || !iframeDomId) {
        return sendApiError(
          res,
          422,
          'VALIDATION_ERROR',
          'target_url and iframe_dom_id are required.'
        );
      }

      if (testRunId !== null && (!Number.isInteger(testRunId) || testRunId <= 0)) {
        return sendApiError(res, 422, 'VALIDATION_ERROR', 'Invalid test_run_id.');
      }

      return await enqueueOrExecuteWorkerJob({
        req,
        res,
        auth,
        project: authorized.project,
        targetUrl,
        iframeDomId,
        originalIframeSrc,
        selectedKeys,
        testRunId,
        timeoutMs,
        allowFormSubmission: body.allow_form_submission === true,
        submissionApprovalConfirmed: body.submission_approval_confirmed === true,
        retryOfJobId: null,
        attemptNumber: 1,
      });
    } catch (err) {
      return next(err);
    }
  });

  // GET /api/v1/tests/worker/jobs — workspace-scoped worker job history
  router.get('/worker/jobs', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const workspaceId = Number(req.query.workspace_id || auth.activeWorkspaceId);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      return sendApiError(res, 400, 'INVALID_WORKSPACE', 'A valid workspace_id is required.');
    }

    const access = assertWorkspaceAccess(db, auth, workspaceId, req);
    if (!access.allowed) {
      return sendApiError(res, 403, 'WORKSPACE_FORBIDDEN', 'Workspace access denied.');
    }

    const projectIdParam = req.query.project_id ? Number(req.query.project_id) : null;
    const clauses = ['wj.workspace_id = ?'];
    const params: Array<number> = [workspaceId];
    if (projectIdParam !== null && Number.isInteger(projectIdParam) && projectIdParam > 0) {
      clauses.push('wj.project_id = ?');
      params.push(projectIdParam);
    }

    const rows = db
      .prepare(
        `SELECT wj.*, p.name AS project_name,
                d.retry_of_job_id, d.attempt_number, d.timeout_ms,
                d.allow_submission_approved, d.approved_by_user_id, d.worker_id,
                d.overall_status, d.termination_reason, d.expected_iframe_src,
                d.observed_parent_url, d.observed_iframe_src, d.egress_policy_json,
                d.stages_json, d.result_json, d.redacted_console_json,
                d.started_at, d.completed_at, d.cancelled_at,
                (SELECT COUNT(*) FROM worker_artifacts a WHERE a.job_id = wj.id) AS artifact_count
         FROM worker_jobs wj
         LEFT JOIN projects p ON p.id = wj.project_id
         LEFT JOIN worker_job_details d ON d.job_id = wj.id
         WHERE ${clauses.join(' AND ')}
         ORDER BY wj.created_at DESC, wj.id DESC
         LIMIT 50`
      )
      .all(...params) as unknown as WorkerJobJoinedRow[];

    const health = getWorkerHealthStatus(db, config, workerAdapters);

    return sendApiSuccess(res, {
      workspace_id: workspaceId,
      worker_available: health.worker_available,
      browser_support_available: health.browser_support_available,
      scheduled_batch: 'Batch 06',
      jobs: rows.map((row) => formatWorkerJob(row, false)),
    });
  });

  // GET /api/v1/tests/worker/jobs/:jobId — inspect full tenant-isolated worker job evidence & redacted artifacts
  router.get('/worker/jobs/:jobId', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const jobId = Number(req.params.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 400, 'INVALID_JOB_ID', 'Invalid worker job ID.');
    }

    const authorized = loadAuthorizedWorkerJob(req, res, auth, jobId);
    if (!authorized) return;

    return sendApiSuccess(res, {
      job: formatWorkerJob(authorized.job, true),
    });
  });

  // POST /api/v1/tests/worker/jobs/:jobId/cancel — cancel queued or running job
  router.post('/worker/jobs/:jobId/cancel', (req, res) => {
    const auth = res.locals.auth as AuthenticatedSession;
    const jobId = Number(req.params.jobId);
    if (!Number.isInteger(jobId) || jobId <= 0) {
      return sendApiError(res, 400, 'INVALID_JOB_ID', 'Invalid worker job ID.');
    }

    const authorized = loadAuthorizedWorkerJob(req, res, auth, jobId);
    if (!authorized) return;

    if (authorized.role === 'read_only') {
      return sendApiError(
        res,
        403,
        'FORBIDDEN',
        'Read-only workspace members cannot cancel browser worker jobs.'
      );
    }

    if (authorized.job.status !== 'queued' && authorized.job.status !== 'running') {
      return sendApiError(
        res,
        409,
        'JOB_NOT_CANCELLABLE',
        `Job in status "${authorized.job.status}" cannot be cancelled.`
      );
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE worker_jobs
       SET status = 'cancelled', error_code = 'CANCELLED_BY_USER', error_message = 'Job cancelled by workspace operator.', updated_at = ?
       WHERE id = ?`
    ).run(now, jobId);

    db.prepare(
      `UPDATE worker_job_details
       SET overall_status = 'Blocked', termination_reason = 'cancelled', cancelled_at = ?
       WHERE job_id = ?`
    ).run(now, jobId);

    recordAuditLog(db, {
      workspaceId: authorized.job.workspace_id,
      actorUserId: auth.userId,
      action: 'worker_job.cancelled',
      targetType: 'worker_job',
      targetId: String(jobId),
      ipAddress: extractClientIp(req),
      sanitizedMeta: {
        previous_status: authorized.job.status,
      },
    });

    const updated = loadAuthorizedWorkerJob(req, res, auth, jobId);
    if (!updated) return;
    return sendApiSuccess(res, { job: formatWorkerJob(updated.job, false) });
  });

  // POST /api/v1/tests/worker/jobs/:jobId/retry — retry failed, cancelled, or unavailable job (bounded attempts)
  router.post('/worker/jobs/:jobId/retry', async (req, res, next) => {
    try {
      const auth = res.locals.auth as AuthenticatedSession;
      const jobId = Number(req.params.jobId);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        return sendApiError(res, 400, 'INVALID_JOB_ID', 'Invalid worker job ID.');
      }

      const authorized = loadAuthorizedWorkerJob(req, res, auth, jobId);
      if (!authorized) return;

      if (authorized.role === 'read_only') {
        return sendApiError(
          res,
          403,
          'FORBIDDEN',
          'Read-only workspace members cannot retry browser worker jobs.'
        );
      }

      if (
        authorized.job.status !== 'failed' &&
        authorized.job.status !== 'cancelled' &&
        authorized.job.status !== 'unavailable_no_worker'
      ) {
        return sendApiError(
          res,
          409,
          'JOB_NOT_RETRYABLE',
          `Job in status "${authorized.job.status}" cannot be retried.`
        );
      }

      const currentAttempt = authorized.job.attempt_number ?? 1;
      if (currentAttempt >= MAX_JOB_ATTEMPTS) {
        return sendApiError(
          res,
          422,
          'MAX_RETRIES_EXCEEDED',
          `Job reached maximum retry limit (${MAX_JOB_ATTEMPTS} attempts).`
        );
      }

      const projectAuth = loadAuthorizedProject(req, res, auth, authorized.job.project_id);
      if (!projectAuth) return;

      return await enqueueOrExecuteWorkerJob({
        req,
        res,
        auth,
        project: projectAuth.project,
        targetUrl: authorized.job.target_url,
        iframeDomId: authorized.job.iframe_dom_id,
        testRunId: authorized.job.test_run_id,
        timeoutMs: authorized.job.timeout_ms ?? config.workerDefaultTimeoutMs,
        allowFormSubmission: authorized.job.allow_submission_approved === 1,
        submissionApprovalConfirmed: authorized.job.allow_submission_approved === 1,
        retryOfJobId: authorized.job.id,
        attemptNumber: currentAttempt + 1,
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

