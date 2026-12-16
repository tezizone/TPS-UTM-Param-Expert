import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import {
  transformIframeUrl,
  type UtmTransformInput,
} from '../src/shared/utmEngine.ts';
import {
  isRestrictedIpAddress,
  verifyDomainOwnership,
  type DomainVerifierAdapters,
} from '../src/server/projects/domainVerifier.ts';

function startBatch03Server(
  verifierAdapters?: DomainVerifierAdapters,
  envOverrides: Record<string, string | undefined> = {}
) {
  const { app, db } = createApp(
    {
      SQLITE_DB_PATH: ':memory:',
      APP_ENV: 'local',
      DEMO_PROFILE_ENABLED: 'false',
      ...envOverrides,
    },
    verifierAdapters
  );
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

async function setupWorkspaceOwner(baseUrl: string) {
  const res = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'owner_b3',
      email: 'owner_b3@tezizone.in',
      full_name: 'Owner Batch 3',
      password: 'StrongPassword#2026',
      workspace_name: 'Tenant Alpha',
      timezone: 'Asia/Kolkata',
      enable_mfa: false,
    }),
  });
  assert.equal(res.status, 201);
  const json = await res.json();
  return {
    workspaceId: json.data.workspace.id as number,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${json.data.session_token as string}`,
      'X-CSRF-Token': json.data.csrf_token as string,
    },
  };
}

test('Batch 03: TypeScript UTM transfer engine passes all shared JSON fixtures', () => {
  const fixturePath = path.resolve('fixtures/utm-transfer-fixtures.json');
  const raw = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as {
    fixtures: Array<{
      id: string;
      name: string;
      input: UtmTransformInput;
      expected: {
        status: string;
        outputUrl?: string;
        mutated: boolean;
        appliedParams?: Record<string, string>;
        skippedBlankKeys?: string[];
        removedDuplicateKeys?: string[];
        signedUrlIndicators?: string[];
      };
    }>;
  };

  assert.ok(raw.fixtures.length >= 11, 'Expected at least 11 shared fixtures');

  for (const fx of raw.fixtures) {
    const result = transformIframeUrl(fx.input);
    assert.equal(result.status, fx.expected.status, `[${fx.id}] status mismatch`);
    assert.equal(result.mutated, fx.expected.mutated, `[${fx.id}] mutated mismatch`);
    if (fx.expected.outputUrl !== undefined) {
      assert.equal(result.outputUrl, fx.expected.outputUrl, `[${fx.id}] outputUrl mismatch`);
    }
    if (fx.expected.appliedParams !== undefined) {
      assert.deepEqual(
        result.appliedParams,
        fx.expected.appliedParams,
        `[${fx.id}] appliedParams mismatch`
      );
    }
    if (fx.expected.skippedBlankKeys !== undefined) {
      assert.deepEqual(
        result.skippedBlankKeys,
        fx.expected.skippedBlankKeys,
        `[${fx.id}] skippedBlankKeys mismatch`
      );
    }
    if (fx.expected.removedDuplicateKeys !== undefined) {
      assert.deepEqual(
        result.removedDuplicateKeys,
        fx.expected.removedDuplicateKeys,
        `[${fx.id}] removedDuplicateKeys mismatch`
      );
    }
    if (fx.expected.signedUrlIndicators !== undefined) {
      assert.deepEqual(
        result.signedUrlIndicators,
        fx.expected.signedUrlIndicators,
        `[${fx.id}] signedUrlIndicators mismatch`
      );
    }
  }
});

test('Batch 03: domain verifier enforces SSRF / egress IP blocks and evidence-based verification', async () => {
  // Restricted IP helper checks
  assert.equal(isRestrictedIpAddress('127.0.0.1'), true);
  assert.equal(isRestrictedIpAddress('10.0.0.5'), true);
  assert.equal(isRestrictedIpAddress('169.254.169.254'), true);
  assert.equal(isRestrictedIpAddress('192.168.1.10'), true);
  assert.equal(isRestrictedIpAddress('::1'), true);
  assert.equal(isRestrictedIpAddress('fe80::1'), true);
  assert.equal(isRestrictedIpAddress('93.184.216.34'), false);

  // Localhost rejected before lookup
  const localCheck = await verifyDomainOwnership('localhost', 'dns_txt', 'tps-utm-verify=abc');
  assert.equal(localCheck.verified, false);
  assert.match(localCheck.failure_reason || '', /egress policy/i);

  // SSRF metadata IP blocked on well_known_file
  let fetchCalled = false;
  const ssrfCheck = await verifyDomainOwnership(
    'evil-rebind.example.com',
    'well_known_file',
    'tps-utm-verify=secret',
    {
      lookupIps: async () => [{ address: '169.254.169.254', family: 4 }],
      fetchText: async () => {
        fetchCalled = true;
        return { status: 200, body: 'tps-utm-verify=secret' };
      },
    }
  );
  assert.equal(ssrfCheck.verified, false);
  assert.equal(fetchCalled, false, 'Must never fetch HTTP when resolved IP is private/metadata');
  assert.match(ssrfCheck.failure_reason || '', /blocked loopback, private, or link-local/i);

  // Valid public IP + exact token succeeds
  const validFileCheck = await verifyDomainOwnership(
    'landing.example.com',
    'well_known_file',
    'tps-utm-verify=tok123',
    {
      lookupIps: async () => [{ address: '93.184.216.34', family: 4 }],
      fetchText: async () => ({ status: 200, body: 'tps-utm-verify=tok123\n' }),
    }
  );
  assert.equal(validFileCheck.verified, true);
  assert.equal(validFileCheck.http_status, 200);
});

test('Batch 03: project CRUD, evidence-based domain verification, iframe validation, fixtures, and /api/v1/utm/transform', async () => {
  const txtRecords = new Map<string, string[][]>();
  const { server, baseUrl, db } = await startBatch03Server({
    resolveTxt: async (host) => {
      const rec = txtRecords.get(host);
      if (!rec) {
        const err = new Error('NXDOMAIN') as NodeJS.ErrnoException;
        err.code = 'ENOTFOUND';
        throw err;
      }
      return rec;
    },
    lookupIps: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchText: async () => ({ status: 404, body: 'Not Found' }),
  });

  try {
    const owner = await setupWorkspaceOwner(baseUrl);

    // 1. Create Project
    const createRes = await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        name: 'India Lead Funnel',
        primary_landing_url: 'https://landing.tezizone.in',
        timezone: 'Asia/Kolkata',
        parameter_rules: {
          includeStandardUtms: true,
          approvedClickIds: ['gclid'],
          customAllowlistKeys: ['partner_ref'],
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const project = (await createRes.json()).data;
    assert.equal(project.name, 'India Lead Funnel');
    assert.deepEqual(project.parameter_rules.customAllowlistKeys, ['partner_ref']);

    // 2. Add Domain — client attempting to spoof status='verified' MUST still get 'pending'
    const domRes = await fetch(`${baseUrl}/api/v1/projects/${project.id}/domains`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        hostname: 'landing.tezizone.in',
        verification_method: 'dns_txt',
        status: 'verified',
      }),
    });
    assert.equal(domRes.status, 201);
    const dom = (await domRes.json()).data;
    assert.equal(dom.status, 'pending', 'New domain must never start verified from user input');
    assert.ok(dom.verification_token.startsWith('tps-utm-verify='));

    // 3. Verify BEFORE publishing DNS TXT -> MUST fail with evidence
    const failVerify = await fetch(
      `${baseUrl}/api/v1/projects/${project.id}/domains/${dom.id}/verify`,
      { method: 'POST', headers: owner.headers }
    );
    assert.equal(failVerify.status, 200);
    const failBody = (await failVerify.json()).data;
    assert.equal(failBody.status, 'failed');
    assert.equal(failBody.evidence.verified, false);

    // 4. Publish DNS TXT token & verify -> MUST succeed with evidence
    txtRecords.set(`_tps-utm-verify.${dom.hostname}`, [[dom.verification_token]]);
    const passVerify = await fetch(
      `${baseUrl}/api/v1/projects/${project.id}/domains/${dom.id}/verify`,
      { method: 'POST', headers: owner.headers }
    );
    assert.equal(passVerify.status, 200);
    const passBody = (await passVerify.json()).data;
    assert.equal(passBody.status, 'verified');
    assert.equal(passBody.evidence.verified, true);
    assert.equal(passBody.evidence.lookup_target, `_tps-utm-verify.${dom.hostname}`);

    // 5. Iframe validation rejects unsafe javascript: SRC and accepts valid config
    const badIframe = await fetch(`${baseUrl}/api/v1/projects/${project.id}/iframes`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        dom_element_id: 'lead-frame',
        original_src: 'javascript:alert(1)',
        approved_origins: ['https://forms.partner.example'],
      }),
    });
    assert.equal(badIframe.status, 422);

    const goodIframe = await fetch(`${baseUrl}/api/v1/projects/${project.id}/iframes`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        dom_element_id: 'lead-frame',
        original_src: 'https://forms.partner.example/embed?form_id=10#step1',
        approved_origins: ['https://forms.partner.example'],
      }),
    });
    assert.equal(goodIframe.status, 201);

    // 6. Server-side /api/v1/utm/transform uses project's customAllowlistKeys and approvedOrigins
    const transformRes = await fetch(`${baseUrl}/api/v1/utm/transform`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: project.id,
        landing_url:
          'https://landing.tezizone.in/?utm_source=google&partner_ref=p99&ignored=secret',
        iframe_src: 'https://forms.partner.example/embed?form_id=10#step1',
      }),
    });
    assert.equal(transformRes.status, 200);
    const transformed = (await transformRes.json()).data;
    assert.equal(transformed.status, 'transformed');
    assert.equal(
      transformed.outputUrl,
      'https://forms.partner.example/embed?form_id=10&utm_source=google&partner_ref=p99#step1'
    );

    // 7. Save project fixture & verify project detail includes integration_settings & audit_history
    const fxRes = await fetch(`${baseUrl}/api/v1/projects/${project.id}/fixtures`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        name: 'Partner ref happy path',
        landing_url: 'https://landing.tezizone.in/?utm_source=google&partner_ref=p99',
        iframe_src: 'https://forms.partner.example/embed?form_id=10',
      }),
    });
    assert.equal(fxRes.status, 201);

    const detailRes = await fetch(`${baseUrl}/api/v1/projects/${project.id}`, {
      headers: owner.headers,
    });
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()).data;
    assert.equal(detail.domains.length, 1);
    assert.equal(detail.domains[0].status, 'verified');
    assert.equal(detail.iframes.length, 1);
    assert.equal(detail.fixtures.length, 1);
    assert.equal(detail.integration_settings.publicIngestKey, project.public_ingest_key);
    assert.ok(detail.audit_history.some((a: { action: string }) => a.action === 'domain.verified'));
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 03: cross-tenant project isolation and read_only RBAC boundaries are strictly enforced', async () => {
  const { server, baseUrl, db } = await startBatch03Server();
  try {
    const owner = await setupWorkspaceOwner(baseUrl);

    // Create a project in Workspace Alpha
    const alphaProject = (
      await fetch(`${baseUrl}/api/v1/projects`, {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({ name: 'Alpha Secret Project' }),
      }).then((r) => r.json())
    ).data;

    // Create Workspace Beta and add beta_user strictly to Beta
    const betaWs = (
      await fetch(`${baseUrl}/api/v1/workspaces`, {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({ name: 'Tenant Beta', timezone: 'UTC' }),
      }).then((r) => r.json())
    ).data;

    await fetch(`${baseUrl}/api/v1/workspaces/${betaWs.id}/members`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        username: 'beta_admin',
        email: 'beta@example.com',
        full_name: 'Beta Admin',
        password: 'BetaPassword#2026',
        role: 'owner_admin',
      }),
    });

    // Also add read_only viewer inside Alpha
    await fetch(`${baseUrl}/api/v1/workspaces/${owner.workspaceId}/members`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        username: 'alpha_viewer',
        email: 'viewer@example.com',
        full_name: 'Alpha Viewer',
        password: 'ViewerPassword#2026',
        role: 'read_only',
      }),
    });

    const betaLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'beta_admin', password: 'BetaPassword#2026' }),
      }).then((r) => r.json())
    ).data;

    const betaHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${betaLogin.session_token as string}`,
      'X-CSRF-Token': betaLogin.csrf_token as string,
    };

    // Beta Admin MUST NOT read, mutate, or transform against Alpha's project
    const crossGet = await fetch(`${baseUrl}/api/v1/projects/${alphaProject.id}`, {
      headers: betaHeaders,
    });
    assert.equal(crossGet.status, 403);
    assert.equal((await crossGet.json()).error.code, 'WORKSPACE_FORBIDDEN');

    const crossDomain = await fetch(`${baseUrl}/api/v1/projects/${alphaProject.id}/domains`, {
      method: 'POST',
      headers: betaHeaders,
      body: JSON.stringify({ hostname: 'hijack.example.com' }),
    });
    assert.equal(crossDomain.status, 403);

    const crossTransform = await fetch(`${baseUrl}/api/v1/utm/transform`, {
      method: 'POST',
      headers: betaHeaders,
      body: JSON.stringify({
        project_id: alphaProject.id,
        landing_url: 'https://landing.example.com/?utm_source=google',
        iframe_src: 'https://forms.example.net/form',
      }),
    });
    assert.equal(crossTransform.status, 403);
    assert.equal((await crossTransform.json()).error.code, 'WORKSPACE_FORBIDDEN');

    // Alpha read_only viewer CAN inspect Alpha's project, CANNOT mutate
    const viewerLogin = (
      await fetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: 'alpha_viewer', password: 'ViewerPassword#2026' }),
      }).then((r) => r.json())
    ).data;
    const viewerHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${viewerLogin.session_token as string}`,
      'X-CSRF-Token': viewerLogin.csrf_token as string,
    };

    const viewerRead = await fetch(`${baseUrl}/api/v1/projects/${alphaProject.id}`, {
      headers: viewerHeaders,
    });
    assert.equal(viewerRead.status, 200);

    const viewerCreate = await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers: viewerHeaders,
      body: JSON.stringify({ name: 'Should Fail' }),
    });
    assert.equal(viewerCreate.status, 403);
    assert.equal((await viewerCreate.json()).error.code, 'FORBIDDEN');
  } finally {
    server.close();
    db.close();
  }
});
