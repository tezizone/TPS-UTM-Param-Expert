import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import {
  IngestionRateLimiter,
  MAX_BATCH_EVENTS,
  MAX_INGEST_PAYLOAD_BYTES,
  getWorkspaceRetentionPolicy,
  ingestEventBatch,
  resolveProjectByPublicIdentifier,
  validateIngestionOrigin,
  type IncomingRawEvent,
} from '../../analytics/ingestionService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';

function setValidatedCorsHeaders(res: express.Response, allowedOrigin: string): void {
  res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

export function createEventsRouter(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  ingestLimiter: IngestionRateLimiter
): express.Router {
  const router = express.Router();

  // CORS preflight — strictly validates origin against project or known active project origins (never wildcard *)
  router.options('/ingest', (req, res) => {
    const originHeader = req.header('origin');
    if (!originHeader) {
      return res.status(403).end();
    }
    const projectKey =
      typeof req.query.project_key === 'string' ? req.query.project_key.trim() : undefined;
    const projectId = req.query.project_id ? Number(req.query.project_id) : undefined;
    const requestAppOrigin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

    if (projectKey || projectId) {
      const project = resolveProjectByPublicIdentifier(
        db,
        config,
        { projectKey, projectId },
        requestAppOrigin
      );
      if (!project) return res.status(403).end();
      const check = validateIngestionOrigin(originHeader, req.header('referer'), project);
      if (!check.allowed || !check.resolvedOrigin) return res.status(403).end();
      setValidatedCorsHeaders(res, check.resolvedOrigin);
      return res.status(204).end();
    }

    // Without query project_key on preflight, verify origin against any active project's verified domains / primary URL
    try {
      const parsed = new URL(originHeader);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return res.status(403).end();
      }
      const hostLower = parsed.hostname.toLowerCase();
      const originLower = parsed.origin.toLowerCase();

      const matchedDomain = db
        .prepare("SELECT 1 AS ok FROM verified_domains WHERE LOWER(hostname) = ? AND status = 'verified' LIMIT 1")
        .get(hostLower) as unknown as { ok?: number } | undefined;

      const matchedProject = db
        .prepare("SELECT primary_landing_url FROM projects WHERE status = 'active' AND primary_landing_url != ''")
        .all() as unknown as Array<{ primary_landing_url: string }>;

      const hasMatchingPrimary = matchedProject.some((p) => {
        try {
          return new URL(p.primary_landing_url).origin.toLowerCase() === originLower;
        } catch {
          return false;
        }
      });

      const isNonProdTest =
        config.profile !== 'production' &&
        (config.workerAllowedTestOrigins.includes(originLower) ||
          hostLower === 'localhost' ||
          hostLower === '127.0.0.1');

      if (matchedDomain?.ok || hasMatchingPrimary || isNonProdTest) {
        setValidatedCorsHeaders(res, parsed.origin);
        return res.status(204).end();
      }
    } catch {
      return res.status(403).end();
    }

    return res.status(403).end();
  });

  /**
   * POST /api/v1/events/ingest
   * Public browser SDK & event collector endpoint.
   * Treats `project_key` / `project_id` strictly as PUBLIC routing identifiers (never auth secrets).
   * Validates origin, payload size, schema, timestamp windows, consent policy, quota/backpressure,
   * idempotent event IDs, and server-side test/live traffic separation.
   */
  router.post('/ingest', (req, res) => {
    const rawByteLength = Buffer.byteLength(JSON.stringify(req.body || {}), 'utf8');
    if (rawByteLength > MAX_INGEST_PAYLOAD_BYTES) {
      return sendApiError(
        res,
        413,
        'PAYLOAD_TOO_LARGE',
        `Event ingestion payload exceeds the ${MAX_INGEST_PAYLOAD_BYTES} byte limit.`
      );
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;

    const projectKey =
      typeof body.project_key === 'string'
        ? body.project_key.trim()
        : typeof body.projectKey === 'string'
          ? body.projectKey.trim()
          : undefined;
    const projectId =
      body.project_id !== undefined && body.project_id !== null
        ? Number(body.project_id)
        : undefined;

    if (!projectKey && (!projectId || !Number.isInteger(projectId) || projectId <= 0)) {
      return sendApiError(
        res,
        422,
        'PROJECT_IDENTIFIER_REQUIRED',
        'A valid public project_key (or project_id) is required for event ingestion.'
      );
    }

    const requestAppOrigin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
    const project = resolveProjectByPublicIdentifier(
      db,
      config,
      { projectKey, projectId },
      requestAppOrigin
    );
    if (!project) {
      return sendApiError(
        res,
        404,
        'PROJECT_NOT_FOUND',
        'No active project matched the provided public ingestion identifier.'
      );
    }

    // Strict origin validation (blocks unauthorized origins & prevents wildcard CORS abuse)
    const originCheck = validateIngestionOrigin(
      req.header('origin'),
      req.header('referer'),
      project
    );
    if (!originCheck.allowed || !originCheck.resolvedOrigin) {
      return sendApiError(
        res,
        403,
        'ORIGIN_NOT_ALLOWED',
        originCheck.reason || 'Request origin is not authorized for this project.'
      );
    }
    setValidatedCorsHeaders(res, originCheck.resolvedOrigin);

    const rawEvents = Array.isArray(body.events)
      ? (body.events as IncomingRawEvent[])
      : body.event && typeof body.event === 'object'
        ? [body.event as IncomingRawEvent]
        : null;

    if (!rawEvents || rawEvents.length === 0) {
      return sendApiError(
        res,
        422,
        'EVENTS_REQUIRED',
        'Request body must contain a non-empty events array.'
      );
    }

    if (rawEvents.length > MAX_BATCH_EVENTS) {
      return sendApiError(
        res,
        422,
        'BATCH_TOO_LARGE',
        `A single ingestion request may contain at most ${MAX_BATCH_EVENTS} events.`
      );
    }

    // Backpressure & per-project quota enforcement
    const policy = getWorkspaceRetentionPolicy(db, project.workspaceId);
    const rateCheck = ingestLimiter.checkAndConsume(
      project.id,
      rawEvents.length,
      policy.max_events_per_minute
    );
    res.setHeader('X-RateLimit-Limit', String(rateCheck.limit));
    res.setHeader('X-RateLimit-Remaining', String(rateCheck.remaining));

    if (!rateCheck.allowed) {
      res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
      return sendApiError(
        res,
        429,
        'INGESTION_RATE_LIMITED',
        'Project ingestion quota exceeded. Retry after the backpressure window.',
        {
          retry_after_seconds: rateCheck.retryAfterSeconds,
          limit_per_minute: rateCheck.limit,
        }
      );
    }

    const result = ingestEventBatch(db, project, {
      events: rawEvents,
      defaultSource: 'sdk',
      forceTestMode: originCheck.forceTestMode,
      batchIsTest: body.is_test === true,
      userAgent: req.header('user-agent'),
      resolvedOrigin: originCheck.resolvedOrigin,
    });

    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(
      res,
      {
        project_id: result.projectId,
        traffic_mode: result.trafficMode,
        accepted: result.accepted,
        deduplicated: result.deduplicated,
        dropped_consent: result.droppedConsent,
        rejected_schema: result.rejectedSchema,
        rejection_reasons: result.rejectionReasons,
      },
      202
    );
  });

  return router;
}
