import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { createApp } from '../server.ts';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { canonicalManifestSigningPayload } from '../src/server/operations/operationsService.ts';

function startTestServer(envOverrides: Record<string, string | undefined> = {}) {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'true',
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

async function setupOwnerWithProject(baseUrl: string) {
  const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'ops_owner',
      email: 'ops@tezizone.in',
      full_name: 'Operations Owner',
      password: 'OpsStrongPassword123!',
      workspace_name: 'Ops Primary Workspace',
      timezone: 'Asia/Kolkata',
    }),
  });
  assert.equal(setupRes.status, 201);

  const loginJson = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'ops_owner',
      password: 'OpsStrongPassword123!',
    }),
  }).then((r) => r.json());

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${loginJson.data.session_token}`,
    'X-CSRF-Token': loginJson.data.csrf_token,
  };
  const workspaceId = loginJson.data.workspace.id as number;

  const projJson = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Verified Ops Funnel',
      primary_landing_url: 'https://ops.tezizone.in/offer',
      timezone: 'Asia/Kolkata',
    }),
  }).then((r) => r.json());

  return { headers, workspaceId, projectId: projJson.data.id as number };
}

test('Batch 11: production profile enforces security config locks against unsigned updates and demo flags', () => {
  assert.throws(
    () =>
      validateEnvironmentConfig({
        APP_ENV: 'production',
        ALLOW_UNSIGNED_UPDATES: 'true',
      }),
    /SECURITY_CONFIG_ERROR/
  );
  assert.throws(
    () =>
      validateEnvironmentConfig({
        APP_ENV: 'production',
        WORKER_ALLOWED_TEST_ORIGINS: 'http://localhost:3999',
      }),
    /SECURITY_CONFIG_ERROR/
  );
  const safe = validateEnvironmentConfig({ APP_ENV: 'production' });
  assert.equal(safe.allowUnsignedUpdates, false);
  assert.equal(safe.demoProfileEnabled, false);
});

test('Batch 11: security hardening audit, signed gzipped backup, restore rehearsal, and tamper detection', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    const { headers, workspaceId, projectId } = await setupOwnerWithProject(baseUrl);

    // Create a campaign inside the workspace so backup captures non-trivial relational rows
    await fetch(`${baseUrl}/api/v1/campaigns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        name: 'Ops Launch Campaign',
        destination_url: 'https://ops.tezizone.in/offer',
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'ops_launch',
      }),
    });

    // 1. Live Hardening Audit
    const auditRes = await fetch(`${baseUrl}/api/v1/operations/audit?workspace_id=${workspaceId}`, {
      headers,
    });
    assert.equal(auditRes.status, 200);
    const auditJson = (await auditRes.json()) as {
      data: {
        summary: { fail: number; pass: number; total: number };
        checks: Array<{ id: string; status: string }>;
      };
    };
    assert.equal(auditJson.data.summary.fail, 0);
    assert.ok(auditJson.data.checks.some((c) => c.id === 'unsigned_update_guard' && c.status === 'pass'));
    assert.ok(auditJson.data.checks.some((c) => c.id === 'db_integrity_migrations' && c.status === 'pass'));

    // 2. Create signed snapshot backup
    const createRes = await fetch(`${baseUrl}/api/v1/operations/backups`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspace_id: workspaceId,
        scope: 'workspace',
        notes: 'Batch 11 verified checkpoint',
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson = (await createRes.json()) as {
      data: {
        backup: {
          id: number;
          sha256: string;
          signature_hmac: string;
          row_counts: { projects: number; campaigns: number };
        };
      };
    };
    const backupId = createJson.data.backup.id;
    assert.equal(createJson.data.backup.row_counts.projects, 1);
    assert.equal(createJson.data.backup.row_counts.campaigns, 1);

    // 3. Isolated restore rehearsal passes
    const rehearseRes = await fetch(
      `${baseUrl}/api/v1/operations/backups/${backupId}/rehearse`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    );
    assert.equal(rehearseRes.status, 200);
    const rehearseJson = (await rehearseRes.json()) as {
      data: { valid: boolean; rehearsal_passed: boolean; sha256_match: boolean; hmac_match: boolean };
    };
    assert.equal(rehearseJson.data.valid, true);
    assert.equal(rehearseJson.data.rehearsal_passed, true);
    assert.equal(rehearseJson.data.sha256_match, true);
    assert.equal(rehearseJson.data.hmac_match, true);

    // 4. Download backup archive and confirm no plaintext credentials
    const dlRes = await fetch(
      `${baseUrl}/api/v1/operations/backups/${backupId}/download?workspace_id=${workspaceId}`,
      { headers: { Authorization: headers.Authorization } }
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(dlRes.headers.get('cache-control'), 'no-store');
    const gzBuf = Buffer.from(await dlRes.arrayBuffer());
    const unpackedText = zlib.gunzipSync(gzBuf).toString('utf8');
    assert.ok(unpackedText.includes('"schema_version":"tps.backup.v1"'));
    assert.ok(unpackedText.includes('"credentials_redacted":true'));
    assert.ok(!unpackedText.includes('OpsStrongPassword123!'));
    assert.ok(!unpackedText.includes('scrypt$'));

    // 5. Tamper detection: corrupt a byte in payload_blob and re-test rehearsal/download
    const corrupted = Buffer.from(gzBuf);
    corrupted[corrupted.length - 1] ^= 0xff;
    db.prepare('UPDATE system_backups SET payload_blob = ? WHERE id = ?').run(corrupted, backupId);

    const tamperRehearse = await fetch(
      `${baseUrl}/api/v1/operations/backups/${backupId}/rehearse`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    ).then((r) => r.json());
    assert.equal(tamperRehearse.data.valid, false);
    assert.equal(tamperRehearse.data.verification_status, 'tampered');

    const tamperDownload = await fetch(
      `${baseUrl}/api/v1/operations/backups/${backupId}/download?workspace_id=${workspaceId}`,
      { headers: { Authorization: headers.Authorization } }
    );
    assert.equal(tamperDownload.status, 422);
    assert.equal((await tamperDownload.json()).error.code, 'BACKUP_TAMPERED');
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 11: Update Center blocks unsigned/untrusted manifests, accepts Ed25519 signed release with preflight backup, and enforces RBAC', async () => {
  const { server, baseUrl, db } = await startTestServer();
  try {
    const { headers, workspaceId } = await setupOwnerWithProject(baseUrl);
    const artifactSha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

    // 1. Unsigned remote update is strictly blocked
    const unsignedRes = await fetch(`${baseUrl}/api/v1/operations/updates/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspace_id: workspaceId,
        version: '1.0.1',
        channel: 'security_patch',
        source_url: 'https://releases.tezizone.in/v1.0.1.tar.gz',
        artifact_sha256: artifactSha,
        signature_alg: 'none',
        signature_value: '',
        release_notes: 'Unsigned test',
      }),
    });
    assert.equal(unsignedRes.status, 422);
    assert.equal((await unsignedRes.json()).error.code, 'UNSIGNED_UPDATE_BLOCKED');

    // 2. Untrusted host blocked even if signed
    const untrustedRes = await fetch(`${baseUrl}/api/v1/operations/updates/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspace_id: workspaceId,
        version: '1.0.1',
        channel: 'stable',
        source_url: 'https://evil-cdn.example.net/v1.0.1.tar.gz',
        artifact_sha256: artifactSha,
        signature_alg: 'ed25519',
        signature_value: 'ZmFrZQ==',
        release_notes: 'Untrusted origin',
      }),
    });
    assert.equal(untrustedRes.status, 422);
    assert.equal((await untrustedRes.json()).error.code, 'UNTRUSTED_UPDATE_SOURCE');

    // 3. Valid Ed25519 keypair + signed manifest
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const manifestInput = {
      version: '1.0.1',
      channel: 'security_patch' as const,
      source_url: 'https://releases.tezizone.in/tps-utm-expert/v1.0.1.tar.gz',
      artifact_sha256: artifactSha,
      release_notes: 'Verified security patch release',
    };
    const validSig = crypto
      .sign(null, Buffer.from(canonicalManifestSigningPayload(manifestInput), 'utf8'), privateKey)
      .toString('base64');

    // Forged signature first
    const forgedRes = await fetch(`${baseUrl}/api/v1/operations/updates/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspace_id: workspaceId,
        ...manifestInput,
        signature_alg: 'ed25519',
        signature_value: Buffer.from('forged-signature').toString('base64'),
        trusted_public_key_pem: pubPem,
      }),
    });
    assert.equal(forgedRes.status, 422);
    assert.equal((await forgedRes.json()).error.code, 'INVALID_UPDATE_SIGNATURE');

    // Valid Ed25519 signature succeeds
    const validRes = await fetch(`${baseUrl}/api/v1/operations/updates/verify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        workspace_id: workspaceId,
        ...manifestInput,
        signature_alg: 'ed25519',
        signature_value: validSig,
        trusted_public_key_pem: pubPem,
      }),
    });
    assert.equal(validRes.status, 201);
    const validJson = (await validRes.json()) as {
      data: { release: { id: number; status: string; signature_valid: boolean } };
    };
    assert.equal(validJson.data.release.status, 'verified');
    assert.equal(validJson.data.release.signature_valid, true);

    // 4. Apply verified update -> enforces preflight backup
    const applyRes = await fetch(
      `${baseUrl}/api/v1/operations/updates/${validJson.data.release.id}/apply`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    );
    assert.equal(applyRes.status, 200);
    const applyJson = (await applyRes.json()) as {
      data: { release: { status: string; preflight_backup_id: number }; preflightBackup: { id: number } };
    };
    assert.equal(applyJson.data.release.status, 'applied');
    assert.equal(applyJson.data.release.preflight_backup_id, applyJson.data.preflightBackup.id);

    // 5. Rollback rehearsal succeeds on preflight backup & migration reversal
    const rollbackRes = await fetch(
      `${baseUrl}/api/v1/operations/updates/${validJson.data.release.id}/rollback-rehearsal`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ workspace_id: workspaceId }),
      }
    );
    assert.equal(rollbackRes.status, 200);
    const rollbackJson = (await rollbackRes.json()) as {
      data: { rehearsal_passed: boolean; migration_rollback_tested: string; release: { status: string } };
    };
    assert.equal(rollbackJson.data.rehearsal_passed, true);
    assert.equal(rollbackJson.data.migration_rollback_tested, '20261215_013');
    assert.equal(rollbackJson.data.release.status, 'rolled_back');

    // 6. Demo account blocked from backups & updates
    const demoLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    }).then((r) => r.json());
    const demoHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${demoLogin.data.session_token}`,
      'X-CSRF-Token': demoLogin.data.csrf_token,
    };
    const demoBackup = await fetch(`${baseUrl}/api/v1/operations/backups`, {
      method: 'POST',
      headers: demoHeaders,
      body: JSON.stringify({ workspace_id: demoLogin.data.workspace.id }),
    });
    assert.equal(demoBackup.status, 403);
    assert.equal((await demoBackup.json()).error.code, 'DEMO_SANDBOX_RESTRICTED');
  } finally {
    server.close();
    db.close();
  }
});
