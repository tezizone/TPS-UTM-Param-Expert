import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { buildCampaignUrl, previewCampaignCsvImport } from '../src/shared/campaigns.ts';
import { generateQrSvg } from '../src/shared/qrSvg.ts';
import {
  createTpsUtmSdk,
  type IframeElementLike,
  type ObserverLike,
  type StorageLike,
} from '../src/sdk/tps-utm-sdk.ts';
import { getCompiledSdkArtifact } from '../src/server/sdk/sdkBundle.ts';

function startBatch04Server() {
  const { app, db } = createApp({
    SQLITE_DB_PATH: ':memory:',
    APP_ENV: 'local',
    DEMO_PROFILE_ENABLED: 'false',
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
  const setup = (
    await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'owner_b4',
        email: 'owner_b4@tezizone.in',
        full_name: 'Owner Batch 4',
        password: 'StrongPassword#2026',
        workspace_name: 'Batch4 Workspace',
        timezone: 'Asia/Kolkata',
        enable_mfa: false,
      }),
    }).then((r) => r.json())
  ).data;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${setup.session_token as string}`,
    'X-CSRF-Token': setup.csrf_token as string,
  };

  const project = (
    await fetch(`${baseUrl}/api/v1/projects`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Lead Portal',
        primary_landing_url: 'https://landing.tezizone.in/offer',
        timezone: 'Asia/Kolkata',
        consent_required: true,
      }),
    }).then((r) => r.json())
  ).data;

  return { headers, workspaceId: setup.workspace.id as number, project };
}

function makeMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => (store.has(k) ? store.get(k)! : null),
    setItem: (k, v) => {
      store.set(k, v);
    },
    removeItem: (k) => {
      store.delete(k);
    },
  };
}

function makeMockIframe(id: string, initialAttrs: Record<string, string> = {}): IframeElementLike & {
  attrs: Record<string, string>;
  srcWriteCount: number;
} {
  const attrs: Record<string, string> = { ...initialAttrs };
  const frame = {
    id,
    tagName: 'IFRAME',
    attrs,
    srcWriteCount: 0,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      if (name === 'src') frame.srcWriteCount++;
      attrs[name] = value;
    },
    removeAttribute(name: string) {
      delete attrs[name];
    },
  };
  return frame;
}

test('Batch 04: UTM URL builder, naming warnings, CSV import formula safety, and local QR SVG generation', () => {
  const built = buildCampaignUrl({
    destinationUrl: 'https://landing.tezizone.in/offer?plan=pro&utm_source=old#checkout',
    utmSource: 'Google Ads',
    utmMedium: 'cpc',
    utmCampaign: 'Q4 Launch',
    utmContent: 'hero banner',
    clickIdKey: 'gclid',
    clickIdValue: 'SYNTH_999',
  });

  assert.equal(built.valid, true);
  assert.ok(built.warnings.length >= 2, 'Expected naming normalization warnings for uppercase/spaces');
  assert.equal(built.normalized.utmSource, 'google_ads');
  assert.equal(built.normalized.utmCampaign, 'q4_launch');
  assert.equal(
    built.generatedUrl,
    'https://landing.tezizone.in/offer?plan=pro&utm_source=Google%20Ads&utm_medium=cpc&utm_campaign=Q4%20Launch&utm_content=hero%20banner&gclid=SYNTH_999#checkout'
  );

  // CSV formula-injection prefix stripped & unsafe scheme rejected
  const csv = [
    'name,destination_url,utm_source,utm_medium,utm_campaign',
    '=HYPERLINK(evil),https://landing.tezizone.in/,google,cpc,q4_clean',
    'Bad Scheme,javascript:alert(1),google,cpc,bad_row',
  ].join('\n');
  const preview = previewCampaignCsvImport(csv);
  assert.equal(preview.rows.length, 2);
  assert.equal(preview.rows[0].valid, true);
  assert.ok(!preview.rows[0].name.startsWith('='), 'Formula prefix must be stripped');
  assert.equal(preview.rows[1].valid, false);

  // Scannable QR SVG generated locally
  const svg = generateQrSvg(built.generatedUrl!, 200);
  assert.ok(svg.startsWith('<svg ') && svg.includes('</svg>'));
  assert.ok(svg.includes('<path d="M'));
});

test('Batch 04: Core SDK gzip size is strictly <= 15 KB and HTTP endpoints serve SDK + demo fixtures', async () => {
  const artifact = getCompiledSdkArtifact();
  assert.equal(artifact.withinBudget, true, `SDK gzip size ${artifact.gzipBytes} exceeds 15 KB budget`);
  assert.ok(artifact.gzipBytes > 500 && artifact.gzipBytes <= 15 * 1024);
  assert.ok(artifact.sriSha256.startsWith('sha256-'));

  const { server, baseUrl, db } = await startBatch04Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl);

    const scriptRes = await fetch(`${baseUrl}/sdk/v1/tps-utm.min.js`);
    assert.equal(scriptRes.status, 200);
    assert.match(scriptRes.headers.get('content-type') || '', /application\/javascript/);
    const js = await scriptRes.text();
    assert.ok(js.includes('TPSUtmSDK'));

    const metaRes = await fetch(`${baseUrl}/api/v1/sdk/metadata`);
    assert.equal(metaRes.status, 200);
    const meta = (await metaRes.json()).data;
    assert.equal(meta.within_budget, true);
    assert.equal(meta.gzip_bytes, artifact.gzipBytes);

    const snippetRes = await fetch(`${baseUrl}/api/v1/sdk/projects/${owner.project.id}/snippet`, {
      headers: owner.headers,
    });
    assert.equal(snippetRes.status, 200);
    const snippet = (await snippetRes.json()).data;
    assert.ok(snippet.html_snippet.includes(owner.project.public_ingest_key));
    assert.ok(snippet.php_snippet.includes(owner.project.public_ingest_key));

    // Local two-origin demonstration pages served cleanly
    const landingRes = await fetch(`${baseUrl}/demo-fixtures/landing.html`);
    assert.equal(landingRes.status, 200);
    assert.ok((await landingRes.text()).includes('/sdk/v1/tps-utm.min.js'));

    const formRes = await fetch(`${baseUrl}/demo-fixtures/iframe-form.html`);
    assert.equal(formRes.status, 200);
    assert.ok((await formRes.text()).includes('Sample Embedded Form Fixture'));
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 04: Managed redirects block open redirects, safely merge allowlisted params, and separately count hits', async () => {
  const { server, baseUrl, db } = await startBatch04Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl);

    // 1. Create a campaign & bulk CSV import
    const campRes = await fetch(`${baseUrl}/api/v1/campaigns`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        name: 'Google Brand',
        platform_preset: 'google',
        destination_url: 'https://landing.tezizone.in/offer?plan=pro#signup',
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'q4_brand',
      }),
    });
    assert.equal(campRes.status, 201);
    const campaign = (await campRes.json()).data;

    const csvCommit = await fetch(`${baseUrl}/api/v1/campaigns/import/commit`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        csv_text:
          'name,destination_url,utm_source,utm_medium,utm_campaign\n' +
          'CSV Row 1,https://landing.tezizone.in/offer,linkedin,paid_social,b2b_q4\n' +
          'Invalid Row,javascript:alert(1),google,cpc,bad',
      }),
    });
    assert.equal(csvCommit.status, 201);
    const csvData = (await csvCommit.json()).data;
    assert.equal(csvData.imported_count, 1);
    assert.equal(csvData.skipped_count, 1);

    // 2. Open redirect attempt to unapproved host MUST be rejected (422 DESTINATION_NOT_APPROVED)
    const openRedirAttempt = await fetch(`${baseUrl}/api/v1/campaigns/redirects`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        slug: 'evil-link',
        destination_url: 'https://unapproved-attacker.example.org/phish',
      }),
    });
    assert.equal(openRedirAttempt.status, 422);
    assert.equal((await openRedirAttempt.json()).error.code, 'DESTINATION_NOT_APPROVED');

    // Protocol-relative redirect attempt MUST be rejected
    const protoRelAttempt = await fetch(`${baseUrl}/api/v1/campaigns/redirects`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        slug: 'proto-rel',
        destination_url: '//evil.example.org/phish',
      }),
    });
    assert.equal(protoRelAttempt.status, 422);

    // 3. Approved project destination succeeds
    const validRedirRes = await fetch(`${baseUrl}/api/v1/campaigns/redirects`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        campaign_id: campaign.id,
        slug: 'q4-brand',
      }),
    });
    assert.equal(validRedirRes.status, 201);
    const redir = (await validRedirRes.json()).data;

    // 4. Hit /r/q4-brand with extra allowlisted utm_content + malicious redirect override param
    const hitRes = await fetch(
      `${baseUrl}/r/q4-brand?utm_content=hero_cta&redirect=https://evil.example&next=//evil.example`,
      { redirect: 'manual' }
    );
    assert.equal(hitRes.status, 302);
    const location = hitRes.headers.get('location') || '';
    assert.ok(location.startsWith('https://landing.tezizone.in/offer?'));
    assert.ok(location.includes('utm_content=hero_cta'), 'Allowlisted param should merge safely');
    assert.ok(!location.includes('evil.example'), 'Unapproved override params must be dropped');
    assert.ok(location.endsWith('#signup'), 'Destination fragment must be preserved');

    // 5. Verify hit counted separately
    const hitsRes = await fetch(`${baseUrl}/api/v1/campaigns/redirects/${redir.id}/hits`, {
      headers: owner.headers,
    });
    assert.equal(hitsRes.status, 200);
    const hitsData = (await hitsRes.json()).data;
    assert.equal(hitsData.total_hits, 1);
    assert.equal(hitsData.hits.length, 1);
  } finally {
    server.close();
    db.close();
  }
});

test('Batch 04: SDK handles data-src, multiple/dynamic iframes, bounded observer, active form protection, no redundant reloads, and strict consent/revocation', async () => {
  const localStore = makeMemoryStorage();
  const sessionStore = makeMemoryStorage();
  const frames = new Map<string, ReturnType<typeof makeMockIframe>>();
  let activeElement: unknown = null;
  let currentHref =
    'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=sdk_gate&gclid=SYNTH_1';
  let virtualNow = Date.parse('2026-12-11T00:00:00.000Z');
  let observerCallback: (() => void) | null = null;
  let observerDisconnected = false;
  const sentNetworkPayloads: Array<{ url: string; body: string }> = [];

  const frame1 = makeMockIframe('frame-datasrc', {
    'data-src': 'https://forms.partner.example/embed?form_id=1#step1',
  });
  const frame2 = makeMockIframe('frame-active-form', {
    src: 'https://forms.partner.example/active?form_id=2',
    'data-tps-form-active': 'true',
  });
  const frameUnapproved = makeMockIframe('frame-evil', {
    src: 'https://unapproved.example.org/form',
  });
  frames.set(frame1.id, frame1);
  frames.set(frame2.id, frame2);
  frames.set(frameUnapproved.id, frameUnapproved);

  const sdk = createTpsUtmSdk(
    {
      projectKey: 'pk_test_sdk',
      consentRequired: true,
      consentGranted: false,
      iframes: [
        { id: 'frame-datasrc', approvedOrigins: ['https://forms.partner.example'] },
        { id: 'frame-active-form', approvedOrigins: ['https://forms.partner.example'] },
        { id: 'frame-dynamic', approvedOrigins: ['https://forms.partner.example'] },
        { id: 'frame-evil', approvedOrigins: ['https://forms.partner.example'] },
      ],
      persistence: { enabled: true, firstTouchTtlDays: 7, lastTouchTtlDays: 7 },
      observer: { enabled: true, maxMutations: 3, timeoutMs: 10000 },
      telemetry: { enabled: true, collectorUrl: 'https://collector.invalid/ingest', batchSize: 10 },
    },
    {
      getLocationHref: () => currentHref,
      getElementById: (id) => frames.get(id) ?? null,
      getActiveElement: () => activeElement,
      getDocumentRoot: () => ({}),
      localStorage: localStore,
      sessionStorage: sessionStore,
      now: () => virtualNow,
      createMutationObserver: (cb): ObserverLike => {
        observerCallback = cb;
        observerDisconnected = false;
        return {
          observe() {},
          disconnect() {
            observerDisconnected = true;
          },
        };
      },
      sendBatch: async (url, body) => {
        sentNetworkPayloads.push({ url, body });
      },
      setTimeoutFn: () => 1,
      clearTimeoutFn: () => {},
    }
  );

  // 1. Init BEFORE consent: data-src promoted cleanly, active form untouched, unapproved origin rejected, ZERO storage/network writes
  sdk.init();
  assert.equal(
    frame1.getAttribute('src'),
    'https://forms.partner.example/embed?form_id=1&utm_source=google&utm_medium=cpc&utm_campaign=sdk_gate&gclid=SYNTH_1#step1'
  );
  assert.equal(frame1.getAttribute('data-src'), null, 'data-src should be removed after promotion');
  assert.equal(frame1.srcWriteCount, 1);
  assert.equal(
    frame2.getAttribute('src'),
    'https://forms.partner.example/active?form_id=2',
    'Active form must not be interrupted'
  );
  assert.equal(
    frameUnapproved.getAttribute('src'),
    'https://unapproved.example.org/form',
    'Unapproved origin must not be mutated'
  );
  assert.equal(localStore.store.size, 0, 'No localStorage writes permitted before consent');
  assert.equal(sessionStore.store.size, 0, 'No sessionStorage writes permitted before consent');
  assert.equal(await sdk.flush(), 0, 'No network telemetry allowed before consent');
  assert.equal(sentNetworkPayloads.length, 0);

  // 2. SPA reinit with unchanged URL MUST NOT redundantly reload frame1
  sdk.reinit();
  assert.equal(frame1.srcWriteCount, 1, 'Must avoid redundant iframe reloads');

  // 3. Dynamic iframe inserted -> bounded MutationObserver catches it and disconnects after maxMutations
  const dynamicFrame = makeMockIframe('frame-dynamic', {
    'data-src': 'https://forms.partner.example/late',
  });
  frames.set(dynamicFrame.id, dynamicFrame);
  const triggerMutation = observerCallback as (() => void) | null;
  assert.ok(triggerMutation);
  triggerMutation();
  assert.equal(
    dynamicFrame.getAttribute('src'),
    'https://forms.partner.example/late?utm_source=google&utm_medium=cpc&utm_campaign=sdk_gate&gclid=SYNTH_1'
  );
  triggerMutation();
  triggerMutation();
  assert.equal(observerDisconnected, true, 'Bounded observer must disconnect after maxMutations');

  // 4. Grant consent -> persists firstTouch, lastTouch, sessionTouch and allows SPA fallback + flush
  sdk.setConsent(true);
  const touches = sdk.getStoredTouches();
  assert.equal(touches.firstTouch?.params.utm_source, 'google');
  assert.equal(touches.lastTouch?.params.utm_campaign, 'sdk_gate');
  assert.equal(touches.sessionTouch?.params.gclid, 'SYNTH_1');

  // Navigate to clean URL with no UTMs -> falls back to persisted touch for new iframe
  currentHref = 'https://landing.tezizone.in/thank-you';
  const laterFrame = makeMockIframe('frame-after-nav', {
    'data-src': 'https://forms.partner.example/step2',
  });
  frames.set(laterFrame.id, laterFrame);
  sdk.reinit({
    iframes: [{ id: 'frame-after-nav', approvedOrigins: ['https://forms.partner.example'] }],
  });
  assert.ok(
    (laterFrame.getAttribute('src') || '').includes('utm_campaign=sdk_gate'),
    'Consent-persisted touch should propagate across internal SPA navigation'
  );

  // Flush transmits queued events once consent is granted
  const flushed = await sdk.flush();
  assert.ok(flushed > 0);
  assert.equal(sentNetworkPayloads.length, 1);

  // 5. Revoke consent -> clears all persisted touches & drops queue immediately
  sdk.setConsent(false);
  assert.equal(localStore.store.size, 0, 'Revocation must clear localStorage touch keys');
  assert.equal(sessionStore.store.size, 0, 'Revocation must clear sessionStorage touch keys');
  assert.equal(sdk.getQueuedEvents().length, 0, 'Revocation must clear queued telemetry');

  // 6. Expiry check: grant consent again, advance clock 8 days (> 7d TTL) -> stored touches expire
  currentHref = 'https://landing.tezizone.in/offer?utm_source=bing&utm_campaign=ttl_test';
  sdk.setConsent(true);
  assert.equal(sdk.getStoredTouches().firstTouch?.params.utm_source, 'bing');
  virtualNow += 8 * 86_400_000;
  assert.equal(sdk.getStoredTouches().firstTouch, null, 'Expired touch must return null');

  sdk.destroy();
});
