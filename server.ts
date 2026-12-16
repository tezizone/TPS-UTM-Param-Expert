import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEnvironmentConfig } from './src/server/config/env.ts';
import { attachRequestContext, sendApiError } from './src/server/api/v1/errors.ts';
import { createApiV1Router } from './src/server/api/v1/router.ts';
import { openDatabase, runMigrationsUp } from './src/server/db/database.ts';
import { ensureDemoSandboxFixture } from './src/server/db/auditAndDemo.ts';
import { RateLimiter } from './src/server/auth/policies.ts';
import type { DomainVerifierAdapters } from './src/server/projects/domainVerifier.ts';
import type { WorkerRuntimeAdapters } from './src/server/worker/jobRunner.ts';
import type { AiGatewayAdapters } from './src/server/ai/aiService.ts';
import { createPublicRedirectRouter } from './src/server/api/v1/campaignsRouter.ts';
import { getCompiledSdkArtifact } from './src/server/sdk/sdkBundle.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp(
  envOverrides?: Record<string, string | undefined>,
  verifierAdapters?: DomainVerifierAdapters,
  workerAdapters?: WorkerRuntimeAdapters,
  aiAdapters?: AiGatewayAdapters
) {
  const config = validateEnvironmentConfig(envOverrides ?? process.env);
  const db = openDatabase(config.dbPath);
  runMigrationsUp(db);
  ensureDemoSandboxFixture(db, config);

  const limiter = new RateLimiter();
  const app = express();

  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );
  app.use(attachRequestContext);

  // Root minimal health endpoint — does not leak configuration, versions, or secrets
  app.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok',
      timestamp: new Date().toISOString(),
    });
  });

  // Versioned API v1 router (Batches 01–10)
  app.use(
    '/api/v1',
    createApiV1Router(config, db, limiter, verifierAdapters, workerAdapters, undefined, aiAdapters)
  );

  // Batch 04 Versioned Lightweight Tracking SDK Script
  app.get('/sdk/v1/tps-utm.min.js', (_req, res) => {
    const artifact = getCompiledSdkArtifact();
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-SDK-Version', artifact.version);
    res.status(200).send(artifact.code);
  });

  // Batch 04/07 Allowlisted Managed Redirect Handler (never an open redirect; emits redirect_hit analytics)
  app.use('/r', createPublicRedirectRouter(db, config));

  // Batch 04 Local Two-Origin Demonstration Fixtures
  const demoFixturesDir = path.resolve(__dirname, 'fixtures/demo-two-origin');
  if (fs.existsSync(demoFixturesDir)) {
    app.use('/demo-fixtures', express.static(demoFixturesDir, { index: false }));
  }

  // Standardized JSON parse error handler
  app.use(
    (
      err: Error & { status?: number; type?: string },
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && err.type === 'entity.parse.failed') {
        sendApiError(res, 400, 'INVALID_JSON', 'Request body contains malformed JSON.');
        return;
      }
      if (err) {
        sendApiError(res, 500, 'INTERNAL_ERROR', 'An unexpected server error occurred.');
        return;
      }
      next();
    }
  );

  return { app, config, db };
}

async function startServer() {
  const { app, config } = createApp();
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(config.port, '0.0.0.0', () => {
    console.log(
      `[TPS-UTM-Param Expert] Batch 12 server listening on http://0.0.0.0:${config.port} (profile=${config.profile})`
    );
  });
}

// Only bind network port when executed directly (allows unit/integration tests to import createApp)
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('[TPS-UTM-Param Expert] Startup rejected:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
