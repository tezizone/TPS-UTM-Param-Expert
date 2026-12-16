import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { createTpsUtmSdk } from '../src/sdk/tps-utm-sdk.ts';
import { pruneExpiredAnalyticsData } from '../src/server/analytics/ingestionService.ts';

function startBatch07Server(envOverrides: Record<string, string | undefined> = {}) {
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

async function setupOwnerWithProject(baseUrl: string, consentRequired = true) {
  const setupRes = await fetch(`${baseUrl}/api/v1/installer/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'b07_owner',
      email: 'b07@tezizone.in',
      full_name: 'Batch 07 Owner',
      password: 'StrongPassword#2026',
      workspace_name: 'Analytics Workspace',
      timezone: 'Asia/Kolkata',
      enable_mfa: false,
    }),
  });
  assert.equal(setupRes.status, 201);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      identifier: 'b07_owner',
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

  const projRes = await fetch(`${baseUrl}/api/v1/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      name: 'Primary Marketing Site',
      primary_landing_url: 'https://landing.tezizone.in/offer',
      timezone: 'Asia/Kolkata',
      consent_required: consentRequired,
    }),
  });
  assert.equal(projRes.status, 201);
  const project = (await projRes.json()).data;

  return {
    headers,
    workspaceId: Number(project.workspace_id),
    project: project as {
      id: number;
      public_ingest_key: string;
      name: string;
      workspace_id: number;
    },
  };
}

test('Batch 07: Known event fixtures reconcile 100% with Overview, unique views, separated clicks/opens/iframes, rollups, comparison deltas, breakdowns, and paginated stream', async () => {
  const { server, baseUrl, db } = await startBatch07Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl, true);
    const nowMs = Date.now();
    const curTime = new Date(nowMs - 2 * 3_600_000).toISOString(); // 2h ago (inside last 24h)
    const prevTime = new Date(nowMs - 30 * 3_600_000).toISOString(); // 30h ago (inside previous 24h comparison window)

    // Create a managed redirect and hit it twice (1 live, 1 test)
    const redirRes = await fetch(`${baseUrl}/api/v1/campaigns/redirects`, {
      method: 'POST',
      headers: owner.headers,
      body: JSON.stringify({
        project_id: owner.project.id,
        slug: 'b07-launch',
        destination_url:
          'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
      }),
    });
    assert.equal(redirRes.status, 201);

    const hit1 = await fetch(`${baseUrl}/r/b07-launch`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0.0.0 Safari/537.36' },
    });
    assert.equal(hit1.status, 302);

    const hit2 = await fetch(`${baseUrl}/r/b07-launch`, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile Safari/604.1' },
    });
    assert.equal(hit2.status, 302);

    // Hit once with tps_test=1 -> MUST stay out of live totals
    const hitTest = await fetch(`${baseUrl}/r/b07-launch?tps_test=1`, { redirect: 'manual' });
    assert.equal(hitTest.status, 302);

    // Ingest known live fixture events
    const ingestRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/122.0.0.0 Safari/537.36',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          // Current 24h window: 5 page_views across 2 sessions & 2 paths => unique_views = 3:
          // (sess_a, /offer) x2, (sess_a, /pricing) x1, (sess_b, /offer) x2 (one missing UTM)
          {
            event_id: 'fx_pv_1',
            event_type: 'page_view',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_pv_2',
            event_type: 'page_view',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_pv_3',
            event_type: 'page_view',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/pricing?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_pv_4',
            event_type: 'page_view',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer?utm_source=meta&utm_medium=paid_social&utm_campaign=retarget',
            consent_state: 'granted',
            device_type: 'mobile',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_pv_5',
            event_type: 'page_view',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer',
            consent_state: 'granted',
            device_type: 'unknown',
            occurred_at: curTime,
          },
          // Opens & Iframe stages: 3 landing opens -> 2 src updates -> 2 loads -> 1 verified ready
          {
            event_id: 'fx_open_1',
            event_type: 'landing_open',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_open_2',
            event_type: 'landing_open',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer?utm_source=meta&utm_medium=paid_social&utm_campaign=retarget',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_open_3',
            event_type: 'landing_open',
            session_id: 'sess_c',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          // 2 CTA clicks (separate from redirect hits)
          {
            event_id: 'fx_cta_1',
            event_type: 'cta_click',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            payload: { cta_label: 'Book Demo' },
            occurred_at: curTime,
          },
          {
            event_id: 'fx_cta_2',
            event_type: 'cta_click',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer?utm_source=meta&utm_medium=paid_social&utm_campaign=retarget',
            consent_state: 'granted',
            payload: { cta_label: 'Start Trial' },
            occurred_at: curTime,
          },
          // Iframes
          {
            event_id: 'fx_ifr_upd_1',
            event_type: 'iframe_src_updated',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            iframe_dom_id: 'lead-form',
            iframe_origin: 'https://forms.partner.example',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_ifr_upd_2',
            event_type: 'iframe_src_updated',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer?utm_source=meta&utm_medium=paid_social&utm_campaign=retarget',
            iframe_dom_id: 'lead-form',
            iframe_origin: 'https://forms.partner.example',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_ifr_load_1',
            event_type: 'iframe_loaded',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            iframe_dom_id: 'lead-form',
            iframe_origin: 'https://forms.partner.example',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_ifr_load_2',
            event_type: 'iframe_loaded',
            session_id: 'sess_b',
            page_url: 'https://landing.tezizone.in/offer?utm_source=meta&utm_medium=paid_social&utm_campaign=retarget',
            iframe_dom_id: 'lead-form',
            iframe_origin: 'https://forms.partner.example',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          {
            event_id: 'fx_ifr_ready_1',
            event_type: 'iframe_ready',
            session_id: 'sess_a',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            iframe_dom_id: 'lead-form',
            iframe_origin: 'https://forms.partner.example',
            consent_state: 'granted',
            occurred_at: curTime,
          },
          // Previous 24h comparison window: 2 views
          {
            event_id: 'fx_prev_pv_1',
            event_type: 'page_view',
            session_id: 'sess_prev_1',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: prevTime,
          },
          {
            event_id: 'fx_prev_pv_2',
            event_type: 'page_view',
            session_id: 'sess_prev_2',
            page_url: 'https://landing.tezizone.in/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch',
            consent_state: 'granted',
            occurred_at: prevTime,
          },
        ],
      }),
    });
    assert.equal(ingestRes.status, 202);
    const ingestData = (await ingestRes.json()).data;
    assert.equal(ingestData.accepted, 17);
    assert.equal(ingestData.traffic_mode, 'live');
    assert.equal(ingestData.deduplicated, 0);

    // Query Overview for last 24h (live traffic)
    const ovRes = await fetch(
      `${baseUrl}/api/v1/analytics/overview?project_id=${owner.project.id}&range=24h&traffic_mode=live`,
      { headers: owner.headers }
    );
    assert.equal(ovRes.status, 200);
    const ov = (await ovRes.json()).data;

    assert.equal(ov.views.total_views, 5);
    assert.equal(ov.views.unique_views, 3, 'Unique views must equal distinct (session_id, page_path)');
    assert.equal(ov.clicks.redirect_hits, 2, 'Live redirect hits must exclude tps_test=1 hit');
    assert.equal(ov.clicks.cta_clicks, 2, 'CTA clicks must be tracked separately from redirect hits');
    assert.equal(ov.clicks.imported_ad_clicks.available, false);
    assert.equal(ov.clicks.imported_ad_clicks.value, null);
    assert.equal(ov.opens.landing_opens, 3);
    assert.equal(ov.opens.iframe_src_updated, 2);
    assert.equal(ov.opens.iframe_loads, 2);
    assert.equal(ov.opens.iframe_verified_readiness, 1);
    assert.equal(ov.conversions.verified_conversions, 0);
    assert.equal(ov.scope.test_events_in_range, 1, '1 test redirect hit exists in test mode');

    // Honest unavailable external metrics
    for (const key of ['ad_impressions', 'email_opens', 'ad_spend', 'identified_users']) {
      const m = ov.unavailable_external_metrics.find((x: { key: string }) => x.key === key);
      assert.ok(m, `Expected unavailable external metric ${key}`);
      assert.equal(m.available, false);
      assert.equal(m.value, null);
    }

    // Coverage & Unknowns
    assert.equal(ov.coverage.views_with_utm, 4);
    assert.equal(ov.coverage.views_missing_utm, 1);
    assert.equal(ov.coverage.utm_coverage_pct, 80);

    // Explicit Funnel denominators
    const funnelReady = ov.funnel.find((f: { step: string }) => f.step === 'iframe_ready');
    assert.equal(funnelReady.count, 1);
    assert.equal(funnelReady.denominator, 2);
    assert.equal(funnelReady.rate_pct, 50);

    // Comparison Period Deltas (current 5 views vs previous 2 views => +3, +150%)
    assert.equal(ov.comparison.deltas.total_views.current, 5);
    assert.equal(ov.comparison.deltas.total_views.previous, 2);
    assert.equal(ov.comparison.deltas.total_views.diff, 3);
    assert.equal(ov.comparison.deltas.total_views.pct_change, 150);

    // Rollup reconciliation (hourly time series sum === current period totals)
    const rollupViewsSum = ov.time_series.reduce((s: number, b: { views: number }) => s + b.views, 0);
    const rollupRedirectsSum = ov.time_series.reduce(
      (s: number, b: { redirect_hits: number }) => s + b.redirect_hits,
      0
    );
    assert.equal(rollupViewsSum, 5, 'Hourly rollup views must reconcile with overview totals');
    assert.equal(rollupRedirectsSum, 2, 'Hourly rollup redirect hits must reconcile with overview totals');

    // Breakdowns reconciliation
    const bkRes = await fetch(
      `${baseUrl}/api/v1/analytics/breakdowns?project_id=${owner.project.id}&range=24h&traffic_mode=live`,
      { headers: owner.headers }
    );
    assert.equal(bkRes.status, 200);
    const bk = (await bkRes.json()).data;
    const googleSource = bk.sources.find((s: { utm_source: string }) => s.utm_source === 'google');
    assert.equal(googleSource.views, 3);
    assert.equal(googleSource.unique_views, 2);
    assert.equal(googleSource.redirect_hits, 2);
    const leadIframe = bk.iframes.find((i: { iframe_dom_id: string }) => i.iframe_dom_id === 'lead-form');
    assert.equal(leadIframe.iframe_src_updated, 2);
    assert.equal(leadIframe.iframe_loads, 2);
    assert.equal(leadIframe.iframe_ready, 1);
    assert.equal(leadIframe.load_rate_pct, 100);
    assert.equal(leadIframe.readiness_rate_pct, 50);

    // Paginated & filtered event stream
    const evPage1 = await fetch(
      `${baseUrl}/api/v1/analytics/events?project_id=${owner.project.id}&range=24h&event_type=page_view&limit=2&page=1`,
      { headers: owner.headers }
    );
    assert.equal(evPage1.status, 200);
    const evData = (await evPage1.json()).data;
    assert.equal(evData.pagination.total, 5);
    assert.equal(evData.pagination.total_pages, 3);
    assert.equal(evData.items.length, 2);
    assert.ok(evData.items.every((i: { event_type: string }) => i.event_type === 'page_view'));
  } finally {
    server.closeAllConnections?.();
    server.close();
    db.close();
  }
});

test('Batch 07: Idempotent deduplication, consent denial, test traffic isolation, and SDK flush collector integration', async () => {
  const { server, baseUrl, db } = await startBatch07Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl, true);
    const nowIso = new Date().toISOString();

    // 1. Send event once, then replay exact same event_id -> deduplicated, never double counted
    const first = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          {
            event_id: 'dup_evt_001',
            event_type: 'page_view',
            session_id: 'sess_dedup',
            page_url: 'https://landing.tezizone.in/offer?utm_source=bing&utm_campaign=dedup',
            consent_state: 'granted',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(first.status, 202);
    assert.equal((await first.json()).data.accepted, 1);

    const replay = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          {
            event_id: 'dup_evt_001',
            event_type: 'page_view',
            session_id: 'sess_dedup',
            page_url: 'https://landing.tezizone.in/offer?utm_source=bing&utm_campaign=dedup',
            consent_state: 'granted',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(replay.status, 202);
    const replayData = (await replay.json()).data;
    assert.equal(replayData.accepted, 0);
    assert.equal(replayData.deduplicated, 1);

    // 2. Consent denial -> dropped cleanly, zero contamination
    const denied = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          {
            event_id: 'denied_evt_1',
            event_type: 'page_view',
            session_id: 'sess_denied',
            page_url: 'https://landing.tezizone.in/offer',
            consent_state: 'denied',
            occurred_at: nowIso,
          },
          {
            event_id: 'missing_consent_evt_2',
            event_type: 'cta_click',
            session_id: 'sess_denied',
            page_url: 'https://landing.tezizone.in/offer',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(denied.status, 202);
    const deniedData = (await denied.json()).data;
    assert.equal(deniedData.accepted, 0);
    assert.equal(deniedData.dropped_consent, 2);

    // 3. Test traffic event -> isolated from live metrics, visible in test mode
    const testTraffic = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        is_test: true,
        events: [
          {
            event_id: 'test_evt_1',
            event_type: 'page_view',
            session_id: 'sess_qa',
            page_url: 'https://landing.tezizone.in/offer?utm_source=qa&utm_campaign=smoke',
            consent_state: 'granted',
            occurred_at: nowIso,
          },
        ],
      }),
    });
    assert.equal(testTraffic.status, 202);
    assert.equal((await testTraffic.json()).data.traffic_mode, 'test');

    // 4. Wire real Batch 04/07 SDK instance directly to POST /api/v1/events/ingest
    const sdk = createTpsUtmSdk(
      {
        projectKey: owner.project.public_ingest_key,
        consentRequired: true,
        consentGranted: true,
        iframes: [],
        telemetry: {
          enabled: true,
          collectorUrl: `${baseUrl}/api/v1/events/ingest`,
          batchSize: 20,
        },
      },
      {
        getLocationHref: () =>
          'https://landing.tezizone.in/offer?utm_source=sdk_test&utm_medium=organic&utm_campaign=sdk_wired',
        getElementById: () => null,
        getActiveElement: () => null,
        getDocumentRoot: () => null,
        localStorage: null,
        sessionStorage: null,
        sendBatch: async (url, body) => {
          const r = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: 'https://landing.tezizone.in',
            },
            body,
          });
          assert.equal(r.status, 202);
        },
      }
    );
    sdk.init();
    sdk.trackCtaClick('Get Started', 'https://landing.tezizone.in/signup');
    const flushedCount = await sdk.flush();
    assert.equal(flushedCount, 3, 'SDK should flush landing_open + page_view + cta_click');
    sdk.destroy();

    // Verify live totals: 1 (dup_evt_001) + 1 (sdk page_view) = 2 views, 1 landing_open, 1 cta_click
    const liveOv = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?project_id=${owner.project.id}&range=24h&traffic_mode=live`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(liveOv.views.total_views, 2);
    assert.equal(liveOv.opens.landing_opens, 1);
    assert.equal(liveOv.clicks.cta_clicks, 1);

    // Verify test mode shows only the 1 isolated test event
    const testOv = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?project_id=${owner.project.id}&range=24h&traffic_mode=test`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    assert.equal(testOv.views.total_views, 1);
  } finally {
    server.closeAllConnections?.();
    server.close();
    db.close();
  }
});

test('Batch 07: Security controls — origin abuse blocked, forged integration events rejected, timestamp bounds, backpressure 429, retention prune, and cross-tenant isolation', async () => {
  const { server, baseUrl, db } = await startBatch07Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl, false);

    // 1. Origin abuse rejected on OPTIONS and POST (no wildcard CORS)
    const evilPreflight = await fetch(
      `${baseUrl}/api/v1/events/ingest?project_key=${owner.project.public_ingest_key}`,
      {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil-attacker.example.org' },
      }
    );
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers.get('access-control-allow-origin'), null);

    const evilPost = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil-attacker.example.org',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          {
            event_id: 'evil_1',
            event_type: 'page_view',
            page_url: 'https://landing.tezizone.in/offer',
          },
        ],
      }),
    });
    assert.equal(evilPost.status, 403);
    assert.equal((await evilPost.json()).error.code, 'ORIGIN_NOT_ALLOWED');

    // Approved origin preflight reflects exact origin (never *)
    const goodPreflight = await fetch(
      `${baseUrl}/api/v1/events/ingest?project_key=${owner.project.public_ingest_key}`,
      {
        method: 'OPTIONS',
        headers: { Origin: 'https://landing.tezizone.in' },
      }
    );
    assert.equal(goodPreflight.status, 204);
    assert.equal(
      goodPreflight.headers.get('access-control-allow-origin'),
      'https://landing.tezizone.in'
    );

    // 2. Spoofed conversion_verified / ad_click_imported + out-of-window timestamps rejected
    const staleIso = new Date(Date.now() - 10 * 86_400_000).toISOString();
    const futureIso = new Date(Date.now() + 60 * 60_000).toISOString();
    const badSchemaRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: [
          { event_id: 'spoof_conv', event_type: 'conversion_verified' },
          { event_id: 'spoof_ad', event_type: 'ad_click_imported' },
          { event_id: 'stale_ev', event_type: 'page_view', occurred_at: staleIso },
          { event_id: 'future_ev', event_type: 'page_view', occurred_at: futureIso },
        ],
      }),
    });
    assert.equal(badSchemaRes.status, 202);
    const badSchemaData = (await badSchemaRes.json()).data;
    assert.equal(badSchemaData.accepted, 0);
    assert.equal(badSchemaData.rejected_schema, 4);

    // 3. Batch size > 50 rejected
    const oversizedBatch = Array.from({ length: 51 }, (_, i) => ({
      event_id: `over_${i}`,
      event_type: 'page_view',
    }));
    const overRes = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://landing.tezizone.in',
      },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: oversizedBatch,
      }),
    });
    assert.equal(overRes.status, 422);
    assert.equal((await overRes.json()).error.code, 'BATCH_TOO_LARGE');

    // 4. Backpressure quota limit (set max_events_per_minute = 60, send 40 then 30 -> 429)
    const patchRet = await fetch(`${baseUrl}/api/v1/analytics/retention`, {
      method: 'PATCH',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        raw_event_retention_days: 30,
        rollup_retention_days: 180,
        max_events_per_minute: 60,
      }),
    });
    assert.equal(patchRet.status, 200);

    const mkBatch = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        event_id: `${prefix}_${i}`,
        event_type: 'page_view',
        session_id: `sess_${prefix}`,
        page_url: 'https://landing.tezizone.in/offer',
      }));

    const batchOk = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://landing.tezizone.in' },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: mkBatch('q1', 40),
      }),
    });
    assert.equal(batchOk.status, 202);

    const batch429 = await fetch(`${baseUrl}/api/v1/events/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://landing.tezizone.in' },
      body: JSON.stringify({
        project_key: owner.project.public_ingest_key,
        events: mkBatch('q2', 30),
      }),
    });
    assert.equal(batch429.status, 429);
    assert.ok(Number(batch429.headers.get('retry-after')) >= 1);
    assert.equal((await batch429.json()).error.code, 'INGESTION_RATE_LIMITED');

    // 5. Retention pruning removes records older than 30 days without touching recent events
    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
    db.prepare(
      `INSERT INTO analytics_events (
         workspace_id, project_id, event_id, traffic_mode, event_type, event_source,
         session_id, page_url, page_host, page_path, occurred_at, ingested_at
       ) VALUES (?, ?, 'ancient_evt_1', 'live', 'page_view', 'sdk', 'sess_old', 'https://landing.tezizone.in/', 'landing.tezizone.in', '/', ?, ?)`
    ).run(owner.workspaceId, owner.project.id, oldDate, oldDate);

    const pruned = pruneExpiredAnalyticsData(db, owner.workspaceId);
    assert.equal(pruned.deletedEvents, 1);

    // 6. Cross-tenant isolation: Demo Sandbox user cannot access Owner's workspace/project analytics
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

    for (const endpoint of [
      `/api/v1/analytics/overview?workspace_id=${owner.workspaceId}`,
      `/api/v1/analytics/breakdowns?project_id=${owner.project.id}`,
      `/api/v1/analytics/events?workspace_id=${owner.workspaceId}`,
      `/api/v1/analytics/retention?workspace_id=${owner.workspaceId}`,
    ]) {
      const forbidden = await fetch(`${baseUrl}${endpoint}`, { headers: demoHeaders });
      assert.equal(forbidden.status, 403, `Expected 403 cross-tenant block on ${endpoint}`);
      assert.equal((await forbidden.json()).error.code, 'WORKSPACE_FORBIDDEN');
    }
  } finally {
    server.closeAllConnections?.();
    server.close();
    db.close();
  }
});

test('Batch 07: Ingestion and dashboard load benchmark (500 batched events + overview/breakdowns/stream queries)', async () => {
  const { server, baseUrl, db } = await startBatch07Server();
  try {
    const owner = await setupOwnerWithProject(baseUrl, false);

    // Allow high burst quota for benchmark
    await fetch(`${baseUrl}/api/v1/analytics/retention`, {
      method: 'PATCH',
      headers: owner.headers,
      body: JSON.stringify({
        workspace_id: owner.workspaceId,
        max_events_per_minute: 5000,
      }),
    });

    const totalEvents = 500;
    const batchSize = 50;
    const sources = ['google', 'meta', 'linkedin', 'bing', 'email'];
    const nowMs = Date.now();

    const tIngestStart = performance.now();
    for (let b = 0; b < totalEvents / batchSize; b++) {
      const events = Array.from({ length: batchSize }, (_, i) => {
        const idx = b * batchSize + i;
        const src = sources[idx % sources.length];
        return {
          event_id: `bench_evt_${idx}`,
          event_type: idx % 5 === 0 ? 'landing_open' : idx % 7 === 0 ? 'cta_click' : 'page_view',
          session_id: `bench_sess_${idx % 80}`,
          page_url: `https://landing.tezizone.in/p/${idx % 5}?utm_source=${src}&utm_medium=cpc&utm_campaign=bench_${idx % 4}`,
          device_type: idx % 3 === 0 ? 'mobile' : 'desktop',
          occurred_at: new Date(nowMs - (idx % 12) * 600_000).toISOString(),
        };
      });
      const res = await fetch(`${baseUrl}/api/v1/events/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://landing.tezizone.in' },
        body: JSON.stringify({
          project_key: owner.project.public_ingest_key,
          events,
        }),
      });
      assert.equal(res.status, 202);
      assert.equal((await res.json()).data.accepted, batchSize);
    }
    const ingestMs = performance.now() - tIngestStart;
    const eventsPerSec = Math.round((totalEvents / ingestMs) * 1000);

    const tOvStart = performance.now();
    const ov = (
      await fetch(
        `${baseUrl}/api/v1/analytics/overview?project_id=${owner.project.id}&range=24h&traffic_mode=live`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    const ovMs = performance.now() - tOvStart;

    const tBkStart = performance.now();
    const bk = (
      await fetch(
        `${baseUrl}/api/v1/analytics/breakdowns?project_id=${owner.project.id}&range=24h&traffic_mode=live`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    const bkMs = performance.now() - tBkStart;

    const tStreamStart = performance.now();
    const stream = (
      await fetch(
        `${baseUrl}/api/v1/analytics/events?project_id=${owner.project.id}&range=24h&limit=25&page=1`,
        { headers: owner.headers }
      ).then((r) => r.json())
    ).data;
    const streamMs = performance.now() - tStreamStart;

    assert.equal(ov.coverage.total_events, totalEvents);
    assert.equal(bk.sources.length, 5);
    assert.equal(stream.pagination.total, totalEvents);
    assert.ok(ingestMs < 5000, `Expected 500-event batch ingest < 5000ms, got ${ingestMs.toFixed(1)}ms`);
    assert.ok(ovMs < 500, `Expected overview query < 500ms, got ${ovMs.toFixed(1)}ms`);
    assert.ok(bkMs < 500, `Expected breakdowns query < 500ms, got ${bkMs.toFixed(1)}ms`);
    assert.ok(streamMs < 500, `Expected paginated event stream query < 500ms, got ${streamMs.toFixed(1)}ms`);

    console.log(
      `[Batch 07 Benchmark] 500 events ingested in ${ingestMs.toFixed(1)}ms (${eventsPerSec} events/s) | overview=${ovMs.toFixed(1)}ms | breakdowns=${bkMs.toFixed(1)}ms | stream=${streamMs.toFixed(1)}ms`
    );
  } finally {
    server.closeAllConnections?.();
    server.close();
    db.close();
  }
});
