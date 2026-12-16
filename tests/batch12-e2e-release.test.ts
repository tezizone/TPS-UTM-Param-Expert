import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.ts';
import { buildReleaseManifestAndTarball } from '../src/server/operations/releasePackager.ts';

function startTestServer(envOverrides: Record<string, string | undefined> = {}) {
  const { app, db, config } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'true',
    ...envOverrides,
  });
  const server = http.createServer(app);
  return new Promise<{
    server: http.Server;
    baseUrl: string;
    db: typeof db;
    config: typeof config;
  }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db, config });
    });
  });
}

test('Batch 12: End-to-End QA trace across Installer, RBAC, Projects, Redirects, Ingest, CRM Webhook, Analytics, Exports, AI fallback, Backups, and Release Packaging', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    // 1. Fresh Install & Permanent Lock
    const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'release_owner',
        email: 'release@tezizone.in',
        full_name: 'Release QA Owner',
        password: 'ReleaseStrongPassword123!',
        workspace_name: 'Release QA Workspace',
        timezone: 'Asia/Kolkata',
      }),
    });
    assert.equal(setupRes.status, 201);

    const relockRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'attacker',
        email: 'a@example.com',
        full_name: 'Attacker',
        password: 'AnotherPassword123!',
        workspace_name: 'Bad',
        timezone: 'UTC',
      }),
    });
    assert.equal(relockRes.status, 403);

    // 2. Owner Login & Read-Only Member Creation
    const ownerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        identifier: 'release_owner',
        password: 'ReleaseStrongPassword123!',
      }),
    }).then((r) => r.json());

    const ownerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ownerLogin.data.session_token}`,
      'X-CSRF-Token': ownerLogin.data.csrf_token,
    };
    const workspaceId = ownerLogin.data.workspace.id as number;

    const roMemberRes = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/members`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        username: 'qa_viewer',
        email: 'viewer@tezizone.in',
        full_name: 'QA Read Only',
        password: 'ViewerStrongPassword123!',
        role: 'read_only',
      }),
    });
    assert.equal(roMemberRes.status, 201);

    // 3. Create Project, Verified Domain, and Iframe Config
    const projJson = await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        name: 'Release E2E Funnel',
        primary_landing_url: 'https://e2e.tezizone.in/landing',
        timezone: 'Asia/Kolkata',
        consent_required: false,
      }),
    }).then((r) => r.json());
    const projectId = projJson.data.id as number;
    const ingestKey = projJson.data.public_ingest_key as string;

    // Mark domain verified in DB (matching Batch 07/08 test helper pattern for external DNS)
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO verified_domains (workspace_id, project_id, hostname, verification_method, verification_token, status, verified_at, created_at)
       VALUES (?, ?, 'e2e.tezizone.in', 'dns_txt', 'tok_e2e', 'verified', ?, ?)`
    ).run(workspaceId, projectId, nowIso, nowIso);
    db.prepare(
      `INSERT INTO verified_domains (workspace_id, project_id, hostname, verification_method, verification_token, status, verified_at, created_at)
       VALUES (?, ?, 'forms.tezizone.in', 'dns_txt', 'tok_e2e_form', 'verified', ?, ?)`
    ).run(workspaceId, projectId, nowIso, nowIso);

    const iframeRes = await fetch(`${baseUrl}/api/v1/projects/${projectId}/iframes`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        dom_element_id: 'leadFrame',
        original_src: 'https://forms.tezizone.in/embed',
        approved_origins: ['https://forms.tezizone.in'],
        enabled: true,
      }),
    });
    assert.equal(iframeRes.status, 201);

    // 4. Campaign + Managed Redirect + Offline UTM Simulation
    const campJson = await fetch(`${baseUrl}/api/v1/campaigns`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        project_id: projectId,
        name: 'Release Search Campaign',
        platform_preset: 'google',
        destination_url: 'https://e2e.tezizone.in/landing',
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'release_e2e',
      }),
    }).then((r) => r.json());

    const redirJson = await fetch(`${baseUrl}/api/v1/campaigns/redirects`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        project_id: projectId,
        campaign_id: campJson.data.id,
        slug: 'e2e-go',
        destination_url: campJson.data.generated_url,
        allow_query_merge: true,
      }),
    }).then((r) => r.json());
    assert.equal(redirJson.data.slug, 'e2e-go');

    const redirHit = await fetch(`${baseUrl}/r/e2e-go`, { redirect: 'manual' });
    assert.equal(redirHit.status, 302);
    assert.ok(redirHit.headers.get('location')?.includes('utm_campaign=release_e2e'));

    const simJson = await fetch(`${baseUrl}/api/v1/tests/simulate`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        project_id: projectId,
        landing_url: campJson.data.generated_url,
        iframe_dom_id: 'leadFrame',
        original_iframe_src: 'https://forms.tezizone.in/embed',
      }),
    }).then((r) => r.json());
    assert.equal(simJson.data.simulation.transform.status, 'transformed');
    assert.ok(simJson.data.simulation.transform.outputUrl.includes('utm_campaign=release_e2e'));
    assert.equal(simJson.data.counted_as_live_analytics, false);

    // 5. SDK Telemetry Ingest (live) + Correlation + Signed CRM Webhook
    const sessionId = 'e2e_sess_001';
    const ingestRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://e2e.tezizone.in',
      },
      body: JSON.stringify({
        project_key: ingestKey,
        traffic_mode: 'live',
        consent_granted: true,
        events: [
          {
            event_id: 'ev_e2e_1',
            event_type: 'page_view',
            session_id: sessionId,
            page_url: campJson.data.generated_url,
            utm_source: 'google',
            utm_medium: 'cpc',
            utm_campaign: 'release_e2e',
            occurred_at: nowIso,
          },
          {
            event_id: 'ev_e2e_2',
            event_type: 'iframe_ready',
            session_id: sessionId,
            page_url: campJson.data.generated_url,
            iframe_dom_id: 'leadFrame',
            iframe_origin: 'https://forms.tezizone.in',
            utm_source: 'google',
            utm_medium: 'cpc',
            utm_campaign: 'release_e2e',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(ingestRes.status, 202);

    const hookCreate = await fetch(`${baseUrl}/api/v1/integrations/webhooks`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: projectId,
        name: 'Release CRM Hook',
        provider_type: 'hubspot',
        default_traffic_mode: 'live',
        store_pii_explicit: false,
      }),
    }).then((r) => r.json());
    const webhook = hookCreate.data.webhook as {
      signing_secret_once: string;
      receive_path: string;
    };
    assert.ok(webhook.signing_secret_once.startsWith('tps_whsec_'));

    const webhookBody = JSON.stringify({
      lead_id: 'LEAD-E2E-1',
      session_id: sessionId,
      traffic_mode: 'live',
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'release_e2e',
      email: 'private-user@example.com',
      occurred_at: nowIso,
    });
    const tsHeader = String(Math.floor(Date.now() / 1000));
    const sigHex = crypto
      .createHmac('sha256', webhook.signing_secret_once)
      .update(`${tsHeader}.${webhookBody}`)
      .digest('hex');

    const hookIngest = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': tsHeader,
        'X-TPS-Delivery-Id': 'deliv_e2e_001',
        'X-TPS-Signature': `sha256=${sigHex}`,
      },
      body: webhookBody,
    });
    assert.equal(hookIngest.status, 202);

    // 6. Verify Analytics Totals & Report Export Reconciliation
    const overviewJson = await fetch(
      `${baseUrl}/api/v1/analytics/overview?workspace_id=${workspaceId}&project_id=${projectId}&traffic_mode=live&range=30d`,
      { headers: ownerHeaders }
    ).then((r) => r.json());
    assert.equal(overviewJson.data.views.total_views, 1);
    assert.equal(overviewJson.data.clicks.redirect_hits, 1);
    assert.equal(overviewJson.data.opens.iframe_verified_readiness, 1);
    assert.equal(overviewJson.data.conversions.verified_conversions, 1);

    const exportRes = await fetch(`${baseUrl}/api/v1/reports/exports`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: projectId,
        report_name: 'Release E2E JSON',
        report_type: 'utm_summary',
        format: 'json',
        traffic_mode: 'live',
      }),
    });
    assert.equal(exportRes.status, 201);

    // 7. AI Offline Diagnostic Fallback & Signed Backup Rehearsal
    const aiChat = await fetch(`${baseUrl}/api/v1/ai/chat`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({
        workspace_id: workspaceId,
        project_id: projectId,
        prompt: 'Summarize my attribution health',
        prefer_offline: true,
      }),
    });
    assert.equal(aiChat.status, 200);
    const aiJson = (await aiChat.json()) as {
      data: { assistant_message: { execution_mode: string } };
    };
    assert.equal(aiJson.data.assistant_message.execution_mode, 'offline_diagnostic');

    const backupRes = await fetch(`${baseUrl}/api/v1/operations/backups`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ workspace_id: workspaceId, scope: 'workspace', notes: 'E2E Gate' }),
    }).then((r) => r.json());
    const rehearseRes = await fetch(
      `${baseUrl}/api/v1/operations/backups/${backupRes.data.backup.id}/rehearse`,
      {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    ).then((r) => r.json());
    assert.equal(rehearseRes.data.rehearsal_passed, true);

    // 8. Batch 12 Release Readiness & Release Package Endpoints + RBAC Check
    const readinessJson = await fetch(
      `${baseUrl}/api/v1/operations/release-readiness?workspace_id=${workspaceId}`,
      { headers: ownerHeaders }
    ).then((r) => r.json());
    assert.equal(readinessJson.data.modules_active, 13);
    assert.equal(readinessJson.data.modules_total, 13);
    assert.equal(readinessJson.data.migrations_applied, 13);
    assert.equal(readinessJson.data.sdk_within_budget, true);
    assert.equal(readinessJson.data.release_classification, 'ready_for_tested_node_runtime');

    const pkgRes = await fetch(`${baseUrl}/api/v1/operations/release-package`, {
      method: 'POST',
      headers: ownerHeaders,
      body: JSON.stringify({ workspace_id: workspaceId, write_archive: false }),
    });
    assert.equal(pkgRes.status, 200);
    const pkgJson = (await pkgRes.json()) as {
      data: {
        manifest: {
          schema_version: string;
          version: string;
          secret_scan_passed: boolean;
          file_count: number;
          archive_sha256: string;
        };
      };
    };
    assert.equal(pkgJson.data.manifest.schema_version, 'tps.release.v1');
    assert.equal(pkgJson.data.manifest.secret_scan_passed, true);
    assert.ok(pkgJson.data.manifest.file_count >= 20);
    assert.equal(pkgJson.data.manifest.archive_sha256.length, 64);

    // Read-only user cannot trigger release packaging
    const roLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'qa_viewer', password: 'ViewerStrongPassword123!' }),
    }).then((r) => r.json());
    const roPkgRes = await fetch(`${baseUrl}/api/v1/operations/release-package`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${roLogin.data.session_token}`,
        'X-CSRF-Token': roLogin.data.csrf_token,
      },
      body: JSON.stringify({ workspace_id: workspaceId }),
    });
    assert.equal(roPkgRes.status, 403);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 12: Release tarball packager excludes secrets/.env/DBs and verifies SHA-256 + Ed25519 signing', () => {
  const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'tps-release-test-'));
  try {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const { config } = createApp({ SQLITE_DB_PATH: ':memory:', APP_ENV: 'local' });
    const { manifest, archivePath, manifestPath, checksumsPath } = buildReleaseManifestAndTarball(
      process.cwd(),
      config,
      {
        writeArchive: true,
        outputDir: tmpOut,
        signingPrivateKeyPem: privPem,
      }
    );

    assert.ok(archivePath && fs.existsSync(archivePath));
    assert.ok(manifestPath && fs.existsSync(manifestPath));
    assert.ok(checksumsPath && fs.existsSync(checksumsPath));
    assert.equal(manifest.signature_alg, 'ed25519');
    assert.equal(manifest.secret_scan_passed, true);

    const tarDigest = crypto.createHash('sha256').update(fs.readFileSync(archivePath)).digest('hex');
    assert.equal(tarDigest, manifest.archive_sha256);

    const { signature_alg: _alg, signature_value: sigVal, ...signedBody } = manifest;
    const verified = crypto.verify(
      null,
      Buffer.from(JSON.stringify(signedBody), 'utf8'),
      pubPem,
      Buffer.from(sigVal, 'base64')
    );
    assert.equal(verified, true);
    assert.ok(fs.readFileSync(checksumsPath, 'utf8').includes(manifest.archive_sha256));
  } finally {
    fs.rmSync(tmpOut, { recursive: true, force: true });
  }
});
