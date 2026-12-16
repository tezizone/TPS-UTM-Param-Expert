import express from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { MODULE_BOUNDARIES } from '../../modules/registry.ts';
import type { SafeRuntimeConfig } from '../../config/env.ts';
import type { RateLimiter } from '../../auth/policies.ts';
import type { DomainVerifierAdapters } from '../../projects/domainVerifier.ts';
import type { WorkerRuntimeAdapters } from '../../worker/jobRunner.ts';
import type { AiGatewayAdapters } from '../../ai/aiService.ts';
import { sendApiError, sendApiSuccess } from './errors.ts';
import { createInstallerRouter } from './installerRouter.ts';
import { createAuthRouter } from './authRouter.ts';
import { createWorkspacesRouter } from './workspacesRouter.ts';
import { createProjectsRouter, createUtmEngineRouter } from './projectsRouter.ts';
import { createCampaignsRouter, createSdkRouter } from './campaignsRouter.ts';
import { createTestsRouter } from './testsRouter.ts';
import { createEventsRouter } from './eventsRouter.ts';
import { createAnalyticsRouter } from './analyticsRouter.ts';
import { createIntegrationsRouter } from './integrationsRouter.ts';
import { createReportsRouter } from './reportsRouter.ts';
import { createAiRouter } from './aiRouter.ts';
import { createOperationsRouter } from './operationsRouter.ts';
import { createSettingsRouter } from './settingsRouter.ts';
import { IngestionRateLimiter } from '../../analytics/ingestionService.ts';

export function createApiV1Router(
  config: SafeRuntimeConfig,
  db: DatabaseSync,
  limiter: RateLimiter,
  verifierAdapters?: DomainVerifierAdapters,
  workerAdapters?: WorkerRuntimeAdapters,
  ingestLimiter: IngestionRateLimiter = new IngestionRateLimiter(),
  aiAdapters?: AiGatewayAdapters
): express.Router {
  const router = express.Router();

  // Minimal health endpoint — intentionally omits config, DB state, versions, and secrets
  router.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Batch 01–11 Foundation metadata & module boundary registry (strictly sanitized)
  router.get('/foundation/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return sendApiSuccess(res, {
      application: config.appName,
      target_version: config.targetVersion,
      specification_revision: config.specRevision,
      author: config.author,
      author_url: config.authorUrl,
      batch_completed: 'Batch 12',
      runtime_profile: config.profile,
      default_timezone: config.timezone,
      demo_profile_enabled: config.demoProfileEnabled,
      playwright_worker_enabled: config.playwrightWorkerEnabled,
      api_conventions: {
        base_path: '/api/v1',
        content_type: 'application/json',
        correlation_header: 'X-Request-Id',
        pagination: 'cursor_or_bounded_page (max 100 per page)',
        timestamps: 'ISO-8601 UTC stored; projected to project timezone on display',
        error_envelope: '{ error: { code, message, request_id, details? } }',
      },
      modules: MODULE_BOUNDARIES,
      environment_notes: [
        'All 13 modules (Batches 01–12 & 08A) are active in this Node.js 22 + Express + Vite + SQLite runtime with 13 versioned, reversible migrations.',
        'Batch 12 adds hardened Docker & Compose packaging, CI release checks, OpenAPI/Admin documentation, live Release Readiness inspection, and secret-free release manifest generation.',
        'Target PHP/MySQL LAMP execution and headless Chromium worker binaries remain external to this Node.js preview container and are documented with exact target verification steps.',
      ],
    });
  });

  // Batch 02 Active Modules: Installer, Authentication & Workspaces/RBAC
  router.use('/installer', createInstallerRouter(db, config, limiter));
  router.use('/auth', createAuthRouter(db, config, limiter));
  router.use('/workspaces', createWorkspacesRouter(db, config));

  // Batch 03 Active Modules: Projects, Verified Domains, Iframes & UTM Transfer Engine
  router.use('/projects', createProjectsRouter(db, config, verifierAdapters));
  router.use('/utm', createUtmEngineRouter(db, config));

  // Batch 04 Active Modules: Campaigns, Managed Redirects & Website Tracking SDK
  router.use('/campaigns', createCampaignsRouter(db, config));
  router.use('/sdk', createSdkRouter(db, config));

  // Batch 05 / 06 Active Module: UTM Tester, Simulator, Test History & Isolated Browser Worker
  router.use('/tests', createTestsRouter(db, config, workerAdapters));

  // Batch 07 Active Modules: Event Ingestion Pipeline & Analytics/Rollups
  router.use('/events', createEventsRouter(db, config, ingestLimiter));
  router.use('/analytics', createAnalyticsRouter(db, config));

  // Batch 08 Active Module: Form/CRM Integrations, Signed Webhooks & Conversion Verification
  router.use('/integrations', createIntegrationsRouter(db, config));

  // Batch 09 Active Module: Reports, Saved Filters & Multi-Format Exports
  router.use('/reports', createReportsRouter(db, config));

  // Batch 10 Active Module: AI Provider Gateway & Read-Only Diagnostic Assistant
  router.use('/ai', createAiRouter(db, config, aiAdapters));

  // Batch 11 Active Module: Security Hardening, Signed Backups & Update Center
  router.use('/operations', createOperationsRouter(db, config));

  // Settings Module: Multi-Provider SMTP Configuration
  router.use('/settings', createSettingsRouter(db, config));

  // Explicit 501 responses for future batch module prefixes so nothing pretends to work prematurely
  for (const mod of MODULE_BOUNDARIES) {
    if (mod.availability === 'unavailable_until_batch') {
      const subPath = mod.apiPrefix.replace(/^\/api\/v1/, '');
      router.all([subPath, `${subPath}/*`], (_req, res) => {
        return sendApiError(
          res,
          501,
          'MODULE_UNAVAILABLE',
          `${mod.name} is not implemented yet and is scheduled for ${mod.targetBatch}.`,
          {
            module: mod.id,
            scheduled_batch: mod.targetBatch,
          }
        );
      });
    }
  }

  // Catch-all for unknown /api/v1 routes
  router.use((_req, res) => {
    return sendApiError(
      res,
      404,
      'ENDPOINT_NOT_FOUND',
      'The requested /api/v1 endpoint does not exist.'
    );
  });

  return router;
}
