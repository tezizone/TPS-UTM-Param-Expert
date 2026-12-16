import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { MODULE_BOUNDARIES } from '../src/server/modules/registry.ts';

function startTestServer(envOverrides?: Record<string, string | undefined>) {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    ...envOverrides,
  });
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

test('Batch 01: /health returns minimal ok payload without leaking configuration or secrets', async () => {
  const { server, baseUrl, db } = await startTestServer({
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'false',
    DB_PASSWORD: 'super-secret-value-never-leak',
  });

  try {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.get('x-request-id'), 'Expected X-Request-Id header');
    assert.equal(res.headers.get('x-powered-by'), null, 'x-powered-by must be disabled');

    const body = (await res.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['status', 'timestamp']);
    assert.equal(body.status, 'ok');
    assert.equal(typeof body.timestamp, 'string');

    const serialized = JSON.stringify(body);
    assert.ok(!serialized.includes('super-secret'), 'Health must never leak secrets');
    assert.ok(!serialized.includes('mysql'), 'Health must not leak DB engine config');
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 01: /api/v1/foundation/status exposes all 13 module boundaries with Batches 05-12 marked unavailable', async () => {
  const { server, baseUrl, db } = await startTestServer({
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'false',
  });

  try {
    const res = await fetch(`${baseUrl}/api/v1/foundation/status`);
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      data: {
        modules: Array<{ id: string; availability: string }>;
        default_timezone: string;
      };
      meta: { api_version: string; request_id: string };
    };

    assert.equal(json.meta.api_version, 'v1');
    assert.ok(json.meta.request_id.length >= 8);
    assert.equal(json.data.default_timezone, 'Asia/Kolkata');
    assert.equal(json.data.modules.length, 13);

    const unavailableCount = json.data.modules.filter(
      (m) => m.availability === 'unavailable_until_batch'
    ).length;
    assert.equal(unavailableCount, 0, 'All 13 module boundaries must be active or foundation_ready after Batch 10');
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 01: active /api/v1 module endpoints enforce auth before handling requests', async () => {
  const { server, baseUrl, db } = await startTestServer({ APP_ENV: 'local' });

  try {
    // Batch 09 Reports enforces auth (401 without session)
    const reportsRes = await fetch(`${baseUrl}/api/v1/reports/exports`);
    assert.equal(reportsRes.status, 401);
    const reportsBody = (await reportsRes.json()) as {
      error: { code: string; request_id: string };
    };
    assert.equal(reportsBody.error.code, 'UNAUTHENTICATED');
    assert.ok(reportsBody.error.request_id);

    // Batch 10 AI Gateway is now active and enforces auth (401 without session)
    const aiRes = await fetch(`${baseUrl}/api/v1/ai/chat`, { method: 'POST' });
    assert.equal(aiRes.status, 401);
    const aiBody = (await aiRes.json()) as {
      error: { code: string; request_id: string };
    };
    assert.equal(aiBody.error.code, 'UNAUTHENTICATED');
    assert.ok(aiBody.error.request_id);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 01: unknown /api/v1 endpoints return standardized 404 ENDPOINT_NOT_FOUND error', async () => {
  const { server, baseUrl, db } = await startTestServer({ APP_ENV: 'local' });

  try {
    const res = await fetch(`${baseUrl}/api/v1/does-not-exist`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as { error: { code: string; request_id: string } };
    assert.equal(body.error.code, 'ENDPOINT_NOT_FOUND');
    assert.ok(body.error.request_id);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 01: production profile refuses DEMO_PROFILE_ENABLED=true', () => {
  assert.throws(
    () =>
      validateEnvironmentConfig({
        APP_ENV: 'production',
        DEMO_PROFILE_ENABLED: 'true',
      }),
    /SECURITY_CONFIG_ERROR/
  );

  const safeProd = validateEnvironmentConfig({
    APP_ENV: 'production',
    DEMO_PROFILE_ENABLED: 'false',
  });
  assert.equal(safeProd.profile, 'production');
  assert.equal(safeProd.demoProfileEnabled, false);
});

test('Batch 01: module registry contains all 13 specified architectural boundaries', () => {
  const ids = MODULE_BOUNDARIES.map((m) => m.id);
  for (const required of [
    'authentication',
    'workspaces',
    'projects',
    'campaigns',
    'utm-engine',
    'sdk',
    'test-runner',
    'event-ingestion',
    'analytics',
    'integrations',
    'ai',
    'reports',
    'operations',
  ]) {
    assert.ok(ids.includes(required), `Missing required module boundary: ${required}`);
  }
});
