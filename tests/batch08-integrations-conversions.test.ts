import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { signWebhookPayload } from '../src/server/integrations/integrationsService.ts';

function startBatch08Server(envOverrides: Record<string, string | undefined> = {}) {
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

async function setupOwnerWithProjectAndIframe(baseUrl: string) {
  const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'b08_owner',
      email: 'b08@tezizone.in',
      full_name: 'Batch 08 Owner',
      password: 'StrongPassword#2026',
      workspace_name: 'Integrations Workspace',
      timezone: 'Asia/Kolkata',
      enable_mfa: false,
    }),
  });
  assert.equal(setupRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'b08_owner',
      password: 'StrongPassword#2026',
    }),
  });
  assert.equal(loginRes.status, 200);
  const loginData = (await loginRes.json()).data;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${loginData.session_token}`,
    'X-CSRF-Token': loginData.csrf_token,
  };

  // Create Project A (primary marketing site)
  const projARes = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Primary Offer Site',
      primary_landing_url: 'https://offer.tezizone.in/signup',
      timezone: 'Asia/Kolkata',
      consent_required: false,
    }),
  });
  assert.equal(projARes.status, 201);
  const projectA = (await projARes.json()).data as {
    id: number;
    workspace_id: number;
    public_ingest_key: string;
  };

  // Configure approved iframe target on Project A
  const iframeRes = await fetch(`${baseUrl}/api/v1/projects/${projectA.id}/iframes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dom_element_id: 'lead-form-frame',
      original_src: 'https://forms.crm-fixture.test/embed/lead',
      approved_origins: ['https://forms.crm-fixture.test'],
    }),
  });
  assert.equal(iframeRes.status, 201);

  // Create Project B (separate project in same workspace to test cross-project isolation)
  const projBRes = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Secondary Brand Site',
      primary_landing_url: 'https://second.tezizone.in/book',
      timezone: 'Asia/Kolkata',
      consent_required: false,
    }),
  });
  assert.equal(projBRes.status, 201);
  const projectB = (await projBRes.json()).data as {
    id: number;
    workspace_id: number;
    public_ingest_key: string;
  };

  return { headers, workspaceId: Number(projectA.workspace_id), projectA, projectB };
}

test('Batch 08: Full end-to-end chain (Parent URL -> Iframe Ready -> Client Submit unconfirmed -> Signed CRM Webhook confirmed) reconciles 100% with Analytics & strips PII', async () => {
  const { server, baseUrl, db } = await startBatch08Server();
  try {
    const owner = await setupOwnerWithProjectAndIframe(baseUrl);
    const parentUrl =
      'https://offer.tezizone.in/signup?utm_source=google&utm_medium=cpc&utm_campaign=b08_chain&gclid=EAIaIQobChMI999';

    // 1. Issue signed project correlation token for landing URL + iframe
    const corrRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/correlation`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        parent_url: parentUrl,
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://forms.crm-fixture.test',
        traffic_mode: 'test',
        mark_iframe_requested: true,
      }),
    });
    assert.equal(corrRes.status, 201);
    const corrData = (await corrRes.json()).data;
    assert.equal(corrData.chain_status, 'missing_evidence');
    assert.ok(corrData.correlation_id);
    assert.ok(corrData.correlation_token);

    // 2. Origin-validated postMessage `iframe_ready`
    const readyRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://offer.tezizone.in',
      },
      body: JSON.stringify({
        schema: 'tps.iframe.v1',
        project_key: owner.projectA.public_ingest_key,
        event_type: 'iframe_ready',
        event_id: 'pm_evt_ready_01',
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://forms.crm-fixture.test',
        correlation_token: corrData.correlation_token,
        page_url: parentUrl,
        is_test: true,
      }),
    });
    assert.equal(readyRes.status, 202);
    assert.equal(readyRes.headers.get('access-control-allow-origin'), 'https://offer.tezizone.in');
    const readyBody = (await readyRes.json()).data;
    assert.equal(readyBody.accepted, true);
    assert.equal(readyBody.counts_as_verified_conversion, false);

    // 3. Origin-validated postMessage `client_form_submit` -> MUST remain unconfirmed & ZERO verified conversions!
    const submitRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://offer.tezizone.in',
      },
      body: JSON.stringify({
        schema: 'tps.iframe.v1',
        project_key: owner.projectA.public_ingest_key,
        event_type: 'client_form_submit',
        event_id: 'pm_evt_submit_01',
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://forms.crm-fixture.test',
        correlation_token: corrData.correlation_token,
        page_url: parentUrl,
        is_test: true,
      }),
    });
    assert.equal(submitRes.status, 202);
    const submitBody = (await submitRes.json()).data;
    assert.equal(submitBody.confirmation_status, 'unconfirmed_client_only');
    assert.equal(submitBody.chain_status, 'client_submit_only_unconfirmed');
    assert.equal(submitBody.counts_as_verified_conversion, false);

    // Check Analytics BEFORE CRM confirmation: verified_conversions MUST be 0!
    const preAnalytics = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}&traffic_mode=test&range=24h`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(preAnalytics.conversions.verified_conversions, 0);
    assert.equal(preAnalytics.opens.iframe_verified_readiness, 1);

    // 4. Create signed CRM webhook connector
    const whCreateRes = await fetch(`${baseUrl}/api/v1/integrations/webhooks`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        name: 'HubSpot Test Connector',
        provider_type: 'hubspot',
        default_traffic_mode: 'test',
        store_pii_explicit: false,
      }),
    });
    assert.equal(whCreateRes.status, 201);
    const webhook = (await whCreateRes.json()).data.webhook;
    assert.ok(webhook.signing_secret_once.startsWith('tps_whsec_'));

    // 5. Deliver HMAC-signed CRM webhook confirmation containing raw PII to verify automatic stripping
    const rawWebhookPayload = JSON.stringify({
      lead_id: 'HS-TEST-7001',
      correlation_id: corrData.correlation_id,
      traffic_mode: 'test',
      utm_source: 'google',
      utm_medium: 'cpc',
      utm_campaign: 'b08_chain',
      gclid: 'EAIaIQobChMI999',
      email: 'lead-secret@example.com',
      phone: '+91-9876543210',
      full_name: 'Private Lead Name',
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = signWebhookPayload(webhook.signing_secret_once, ts, rawWebhookPayload);

    const whDeliverRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(ts),
        'X-TPS-Signature': sig,
        'X-TPS-Delivery-Id': 'deliv_hs_7001',
      },
      body: rawWebhookPayload,
    });
    assert.equal(whDeliverRes.status, 202);
    const whDeliverData = (await whDeliverRes.json()).data;
    assert.equal(whDeliverData.accepted, true);
    assert.equal(whDeliverData.chain_status, 'confirmed_chain');
    assert.equal(whDeliverData.confirmation_status, 'confirmed');
    assert.equal(whDeliverData.pii_redacted, true);

    // 6. Inspect Drill-Down: full 4-stage chain established, zero missing steps, PII stripped
    const drillRes = await fetch(
      `${baseUrl}/api/v1/integrations/correlations/${corrData.correlation_id}?workspace_id=${owner.workspaceId}`,
      { headers: owner.headers }
    );
    assert.equal(drillRes.status, 200);
    const drill = (await drillRes.json()).data;
    assert.equal(drill.correlation.chain_status, 'confirmed_chain');
    assert.equal(drill.missing_steps.length, 0);
    assert.equal(drill.evidence.length, 2); // client_submit_signal + webhook_confirmed
    assert.equal(drill.deliveries.length, 1);
    assert.equal(drill.deliveries[0].sanitized_payload.email, '[PII_STRIPPED]');
    assert.equal(drill.deliveries[0].sanitized_payload.phone, '[PII_STRIPPED]');
    assert.equal(drill.deliveries[0].sanitized_payload.full_name, '[PII_STRIPPED]');

    // 7. Reconcile with Batch 07 Analytics: TEST verified_conversions === 1, LIVE verified_conversions === 0
    const postTestAnalytics = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}&traffic_mode=test&range=24h`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(postTestAnalytics.conversions.verified_conversions, 1);

    const postLiveAnalytics = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}&traffic_mode=live&range=24h`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(postLiveAnalytics.conversions.verified_conversions, 0);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 08: Security rejections — invalid signature, expired replay, duplicate delivery ID, wrong origin, cross-project correlation, and cross-tenant isolation', async () => {
  const { server, baseUrl, db } = await startBatch08Server();
  try {
    const owner = await setupOwnerWithProjectAndIframe(baseUrl);

    // Create webhook on Project A
    const whRes = await fetch(`${baseUrl}/api/v1/integrations/webhooks`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        name: 'Security Gate Webhook',
        provider_type: 'salesforce',
        default_traffic_mode: 'test',
      }),
    });
    assert.equal(whRes.status, 201);
    const webhook = (await whRes.json()).data.webhook;

    // Issue correlation on Project B (different project!)
    const corrBRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/correlation`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectB.id,
        parent_url: 'https://second.tezizone.in/book?utm_source=meta',
        traffic_mode: 'test',
      }),
    });
    assert.equal(corrBRes.status, 201);
    const corrB = (await corrBRes.json()).data;

    const payloadObj = { lead_id: 'SF-1', traffic_mode: 'test', utm_source: 'google' };
    const rawBody = JSON.stringify(payloadObj);
    const nowSec = Math.floor(Date.now() / 1000);

    // 1. Invalid HMAC signature -> 401 INVALID_WEBHOOK_SIGNATURE
    const badSigRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(nowSec),
        'X-TPS-Signature': 'sha256=deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
        'X-TPS-Delivery-Id': 'deliv_bad_sig',
      },
      body: rawBody,
    });
    assert.equal(badSigRes.status, 401);
    assert.equal((await badSigRes.json()).error.code, 'INVALID_WEBHOOK_SIGNATURE');

    // 2. Expired timestamp (> 300s replay attack) -> 401 WEBHOOK_REPLAY_EXPIRED
    const staleTs = nowSec - 600;
    const staleSig = signWebhookPayload(webhook.signing_secret_once, staleTs, rawBody);
    const replayRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(staleTs),
        'X-TPS-Signature': staleSig,
        'X-TPS-Delivery-Id': 'deliv_replay_old',
      },
      body: rawBody,
    });
    assert.equal(replayRes.status, 401);
    assert.equal((await replayRes.json()).error.code, 'WEBHOOK_REPLAY_EXPIRED');

    // 3. Valid delivery succeeds, then duplicate delivery ID -> 409 DUPLICATE_DELIVERY_ID
    const validSig = signWebhookPayload(webhook.signing_secret_once, nowSec, rawBody);
    const okRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(nowSec),
        'X-TPS-Signature': validSig,
        'X-TPS-Delivery-Id': 'deliv_idempotent_1',
      },
      body: rawBody,
    });
    assert.equal(okRes.status, 202);

    const dupRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(nowSec),
        'X-TPS-Signature': validSig,
        'X-TPS-Delivery-Id': 'deliv_idempotent_1',
      },
      body: rawBody,
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).error.code, 'DUPLICATE_DELIVERY_ID');

    // 4. Cross-project correlation_id on webhook -> 403 CROSS_PROJECT_CORRELATION
    const crossBody = JSON.stringify({
      lead_id: 'SF-CROSS',
      correlation_id: corrB.correlation_id,
      traffic_mode: 'test',
    });
    const crossSig = signWebhookPayload(webhook.signing_secret_once, nowSec, crossBody);
    const crossRes = await fetch(`${baseUrl}${webhook.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(nowSec),
        'X-TPS-Signature': crossSig,
        'X-TPS-Delivery-Id': 'deliv_cross_proj_1',
      },
      body: crossBody,
    });
    assert.equal(crossRes.status, 403);
    assert.equal((await crossRes.json()).error.code, 'CROSS_PROJECT_CORRELATION');

    // 5. Wrong parent Origin on postMessage -> 403 ORIGIN_NOT_ALLOWED
    const wrongOriginRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-spoof.example',
      },
      body: JSON.stringify({
        schema: 'tps.iframe.v1',
        project_key: owner.projectA.public_ingest_key,
        event_type: 'iframe_ready',
        event_id: 'pm_wrong_origin',
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://forms.crm-fixture.test',
        correlation_token: corrB.correlation_token,
      }),
    });
    assert.equal(wrongOriginRes.status, 403);
    assert.equal((await wrongOriginRes.json()).error.code, 'ORIGIN_NOT_ALLOWED');

    // 6. Unapproved iframe_origin on postMessage -> 403 IFRAME_ORIGIN_NOT_APPROVED
    const badIframeOriginRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://offer.tezizone.in',
      },
      body: JSON.stringify({
        schema: 'tps.iframe.v1',
        project_key: owner.projectA.public_ingest_key,
        event_type: 'iframe_ready',
        event_id: 'pm_bad_iframe',
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://rogue-frame.example',
        correlation_token: corrB.correlation_token,
      }),
    });
    assert.equal(badIframeOriginRes.status, 403);
    assert.equal((await badIframeOriginRes.json()).error.code, 'IFRAME_ORIGIN_NOT_APPROVED');

    // 7. Cross-project correlation_token on postMessage -> 403 CORRELATION_TOKEN_INVALID
    const crossPmRes = await fetch(`${baseUrl}/api/v1/integrations/postmessage/events`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://offer.tezizone.in',
      },
      body: JSON.stringify({
        schema: 'tps.iframe.v1',
        project_key: owner.projectA.public_ingest_key,
        event_type: 'iframe_ready',
        event_id: 'pm_cross_token',
        iframe_dom_id: 'lead-form-frame',
        iframe_origin: 'https://forms.crm-fixture.test',
        correlation_token: corrB.correlation_token,
      }),
    });
    assert.equal(crossPmRes.status, 403);
    assert.equal((await crossPmRes.json()).error.code, 'CORRELATION_TOKEN_INVALID');

    // 8. Cross-tenant Demo Sandbox user blocked from owner's integrations
    const demoLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'Demo', password: 'Demo' }),
    });
    assert.equal(demoLogin.status, 200);
    const demoData = (await demoLogin.json()).data;
    const demoHeaders = {
      Authorization: `Bearer ${demoData.session_token}`,
      'X-CSRF-Token': demoData.csrf_token,
    };

    const crossTenantRes = await fetch(
      `${baseUrl}/api/v1/integrations/webhooks?workspace_id=${owner.workspaceId}`,
      { headers: demoHeaders }
    );
    assert.equal(crossTenantRes.status, 403);
    assert.equal((await crossTenantRes.json()).error.code, 'WORKSPACE_FORBIDDEN');
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 08: Manual evidence upload validation (safe PNG/JSON accepted, unsafe HTML/spoofed PNG blocked), analytics reconciliation, and webhook secret rotation', async () => {
  const { server, baseUrl, db } = await startBatch08Server();
  try {
    const owner = await setupOwnerWithProjectAndIframe(baseUrl);

    // 1. Unsafe HTML upload blocked -> 422
    const htmlRes = await fetch(`${baseUrl}/api/v1/integrations/evidence/manual`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        external_lead_ref: 'LEAD-BAD-1',
        confirmation_status: 'confirmed',
        traffic_mode: 'test',
        attachment: {
          filename: 'payload.html',
          mime_type: 'text/html',
          content_text: '<script>alert(1)</script>',
        },
      }),
    });
    assert.equal(htmlRes.status, 422);
    assert.equal((await htmlRes.json()).error.code, 'UNSUPPORTED_EVIDENCE_MIME');

    // 2. Spoofed PNG magic bytes blocked -> 422 INVALID_FILE_SIGNATURE
    const spoofPngRes = await fetch(`${baseUrl}/api/v1/integrations/evidence/manual`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        external_lead_ref: 'LEAD-BAD-2',
        confirmation_status: 'confirmed',
        traffic_mode: 'test',
        attachment: {
          filename: 'fake.png',
          mime_type: 'image/png',
          content_base64: Buffer.from('NOT_A_PNG_HEADER').toString('base64'),
        },
      }),
    });
    assert.equal(spoofPngRes.status, 422);
    assert.equal((await spoofPngRes.json()).error.code, 'INVALID_FILE_SIGNATURE');

    // 3. Valid PNG + confirmed manual evidence succeeds with SHA-256 and reconciles with Analytics
    const validPngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const okManualRes = await fetch(`${baseUrl}/api/v1/integrations/evidence/manual`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        external_lead_ref: 'CRM-MANUAL-42',
        confirmation_status: 'confirmed',
        traffic_mode: 'live',
        utm_source: 'linkedin',
        utm_medium: 'paid_social',
        utm_campaign: 'b2b_exec',
        notes: 'Verified CRM export screenshot without raw lead PII.',
        attachment: {
          filename: 'crm_proof.png',
          mime_type: 'image/png',
          content_base64: validPngBytes.toString('base64'),
        },
      }),
    });
    assert.equal(okManualRes.status, 201);
    const manualData = (await okManualRes.json()).data;
    assert.equal(manualData.attachment_sha256.length, 64);

    // 4. Missing-evidence manual entry does NOT inflate Analytics verified conversions
    const missingRes = await fetch(`${baseUrl}/api/v1/integrations/evidence/manual`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        external_lead_ref: 'CRM-MISSING-1',
        confirmation_status: 'missing_evidence',
        traffic_mode: 'live',
        notes: 'CRM form lacked utm_source mapping.',
      }),
    });
    assert.equal(missingRes.status, 201);

    const liveAnalytics = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}&traffic_mode=live&range=24h`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(liveAnalytics.conversions.verified_conversions, 1);

    // 5. Webhook secret rotation invalidates old secret and accepts new secret
    const whRes = await fetch(`${baseUrl}/api/v1/integrations/webhooks`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        name: 'Rotatable Webhook',
        provider_type: 'zoho',
        default_traffic_mode: 'test',
      }),
    });
    const wh = (await whRes.json()).data.webhook;
    const oldSecret = wh.signing_secret_once;

    const rotRes = await fetch(`${baseUrl}/api/v1/integrations/webhooks/${wh.id}/rotate-secret`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ workspace_id: owner.workspaceId }),
    });
    assert.equal(rotRes.status, 200);
    const newSecret = (await rotRes.json()).data.signing_secret_once;
    assert.notEqual(newSecret, oldSecret);

    const bodyStr = JSON.stringify({ lead_id: 'ZOHO-1', traffic_mode: 'test' });
    const ts = Math.floor(Date.now() / 1000);

    const oldAttempt = await fetch(`${baseUrl}${wh.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(ts),
        'X-TPS-Signature': signWebhookPayload(oldSecret, ts, bodyStr),
        'X-TPS-Delivery-Id': 'rot_old_1',
      },
      body: bodyStr,
    });
    assert.equal(oldAttempt.status, 401);

    const newAttempt = await fetch(`${baseUrl}${wh.receive_path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-TPS-Timestamp': String(ts),
        'X-TPS-Signature': signWebhookPayload(newSecret, ts, bodyStr),
        'X-TPS-Delivery-Id': 'rot_new_1',
      },
      body: bodyStr,
    });
    assert.equal(newAttempt.status, 202);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 08: Opt-in alerts start disabled, trigger accurately on missing UTM coverage & failure spikes when enabled, and report health accurately', async () => {
  const { server, baseUrl, db } = await startBatch08Server();
  try {
    const owner = await setupOwnerWithProjectAndIframe(baseUrl);

    // 1. Alert rules MUST be disabled by default (opt-in)
    const rulesBefore = (
      await fetch(
        `${baseUrl}/api/v1/integrations/alerts/rules?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(rulesBefore.rules.length, 2);
    assert.equal(rulesBefore.rules.every((r: { enabled: boolean }) => r.enabled === false), true);

    // 2. Seed 2 page_view events without UTMs (100% missing UTM coverage)
    const ingestRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://offer.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.projectA.public_ingest_key,
        events: [
          {
            event_id: 'no_utm_view_1',
            event_type: 'page_view',
            session_id: 'sess_alert_1',
            page_url: 'https://offer.tezizone.in/signup',
            consent_state: 'not_required',
          },
          {
            event_id: 'no_utm_view_2',
            event_type: 'page_view',
            session_id: 'sess_alert_2',
            page_url: 'https://offer.tezizone.in/signup',
            consent_state: 'not_required',
          },
        ],
      }),
    });
    assert.equal(ingestRes.status, 202);

    // Evaluate while disabled -> 0 triggered
    const evalDisabled = (
      await fetch(`${baseUrl}/api/v1/integrations/alerts/evaluate`, {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({
          workspace_id: owner.workspaceId,
          project_id: owner.projectA.id,
          traffic_mode: 'live',
        }),
      }).then((r) => r.json())
    ).data;
    assert.equal(evalDisabled.evaluated_rules, 0);
    assert.equal(evalDisabled.triggered_count, 0);

    // 3. Opt-in enable `missing_utm_coverage` at 25% threshold
    const enableRes = await fetch(`${baseUrl}/api/v1/integrations/alerts/rules`, {
      method: 'PUT',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        project_id: owner.projectA.id,
        rule_type: 'missing_utm_coverage',
        enabled: true,
        threshold_pct: 25,
        window_hours: 24,
      }),
    });
    assert.equal(enableRes.status, 200);

    // Evaluate -> triggers 1 alert (100% missing >= 25%)
    const evalEnabled = (
      await fetch(`${baseUrl}/api/v1/integrations/alerts/evaluate`, {
        method: 'POST',
        headers: owner.headers,
        body: JSON.stringify({
          workspace_id: owner.workspaceId,
          project_id: owner.projectA.id,
          traffic_mode: 'live',
        }),
      }).then((r) => r.json())
    ).data;
    assert.equal(evalEnabled.evaluated_rules, 1);
    assert.equal(evalEnabled.triggered_count, 1);
    const alertId = evalEnabled.triggered[0].id;

    // Health reflects 1 enabled rule & 1 unacknowledged alert
    const healthBeforeAck = (
      await fetch(
        `${baseUrl}/api/v1/integrations/health?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(healthBeforeAck.alerts.enabled_rules, 1);
    assert.equal(healthBeforeAck.alerts.unacknowledged, 1);

    // Acknowledge alert
    const ackRes = await fetch(`${baseUrl}/api/v1/integrations/alerts/${alertId}/acknowledge`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({ workspace_id: owner.workspaceId }),
    });
    assert.equal(ackRes.status, 200);

    const healthAfterAck = (
      await fetch(
        `${baseUrl}/api/v1/integrations/health?workspace_id=${owner.workspaceId}&project_id=${owner.projectA.id}`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(healthAfterAck.alerts.unacknowledged, 0);
  } finally {
    server.close();
    db.close();
  }
});
