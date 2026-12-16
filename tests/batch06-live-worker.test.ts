import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../server.ts';
import { validateEnvironmentConfig } from '../src/server/config/env.ts';
import { transformIframeUrl } from '../src/shared/utmEngine.ts';
import {
  parseFrameBlockingHeaders,
  redactSensitiveText,
  redactUrlForLogs,
  validateWorkerEgressUrl,
  type WorkerEgressPolicy,
} from '../src/server/worker/egressGuard.ts';
import {
  evaluateWorkerReportToEvidence,
  type BrowserRunnerAdapter,
  type FrameRequestHop,
  type WorkerExecutionInput,
  type WorkerExecutionReport,
  type WorkerRuntimeAdapters,
} from '../src/server/worker/jobRunner.ts';

function listenHttpServer(handler: http.RequestListener) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; origin: string; port: number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        server,
        port: addr.port,
        origin: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function startBatch06App(
  envOverrides: Record<string, string | undefined> = {},
  workerAdapters?: WorkerRuntimeAdapters
) {
  const { app, db } = createApp(
    {
      SQLITE_DB_PATH: ':memory:',
      APP_ENV: 'local',
      DEMO_PROFILE_ENABLED: 'false',
      ...envOverrides,
    },
    undefined,
    workerAdapters
  );
  const server = http.createServer(app);
  return new Promise<{ server: http.Server; baseUrl: string; db: typeof db }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}`, db });
    });
  });
}

async function setupWorkspaceAndProject(
  baseUrl: string,
  opts: {
    username: string;
    workspaceName: string;
    landingUrl: string;
    iframeDomId: string;
    iframeSrc: string;
    approvedOrigins: string[];
  }
) {
  const setup = (
    await fetch(`${baseUrl}/api/v1/installer/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: opts.username,
        email: `${opts.username}@tezizone.in`,
        full_name: `Owner ${opts.username}`,
        password: 'StrongPassword#2026',
        workspace_name: opts.workspaceName,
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
        name: 'Two-Origin QA Project',
        primary_landing_url: opts.landingUrl,
        timezone: 'Asia/Kolkata',
        consent_required: false,
      }),
    }).then((r) => r.json())
  ).data;

  await fetch(`${baseUrl}/api/v1/projects/${project.id}/iframes`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      dom_element_id: opts.iframeDomId,
      original_src: opts.iframeSrc,
      approved_origins: opts.approvedOrigins,
      enabled: true,
    }),
  });

  return {
    headers,
    workspaceId: setup.workspace.id as number,
    projectId: project.id as number,
  };
}

/**
 * Controlled two-origin HTTP+DOM BrowserRunnerAdapter for automated integration testing
 * in environments where Chromium binaries are absent.
 * Performs real HTTP requests against the two-origin fixture servers, applies the real
 * deterministic SDK transform to the discovered <iframe id="...">, follows redirects
 * hop-by-hop with validateWorkerEgressUrl on EVERY hop, and inspects real framing headers.
 */
function createControlledHttpBrowserAdapter(): BrowserRunnerAdapter {
  return {
    workerId: 'controlled-fixture-runner-01',
    browserEngine: 'controlled-http-dom-fixture',
    browserVersion: 'node-22',
    async execute(input: WorkerExecutionInput): Promise<WorkerExecutionReport> {
      const startedAt = Date.now();
      const previousIps = new Map<string, string[]>();
      const frameRequests: FrameRequestHop[] = [];
      const consoleErrors: WorkerExecutionReport['consoleErrors'] = [];

      // 1. Validate landing page egress
      const parentCheck = await validateWorkerEgressUrl(input.targetUrl, input.policy, {
        lookupIps: input.lookupIps,
        previousResolvedIpsByHost: previousIps,
        requireOriginAllowlist: true,
      });
      if (!parentCheck.allowed) {
        return {
          observedParentUrl: input.targetUrl,
          observedIframeSrc: '',
          iframeFound: false,
          frameRequests: [],
          timedOut: false,
          egressBlocked: {
            blocked: true,
            blockCode: parentCheck.blockCode || 'EGRESS_BLOCKED',
            url: input.targetUrl,
            reason: parentCheck.reason || 'Landing URL blocked by egress policy.',
          },
          consoleErrors,
          timingMs: { totalMs: Date.now() - startedAt },
          terminationReason: 'egress_blocked',
        };
      }

      // 2. Fetch landing page over real HTTP
      let parentHtml = '';
      try {
        const parentRes = await fetch(input.targetUrl, {
          redirect: 'manual',
          signal: input.signal,
        });
        parentHtml = await parentRes.text();
      } catch (err) {
        const aborted = Boolean(input.signal?.aborted);
        return {
          observedParentUrl: input.targetUrl,
          observedIframeSrc: '',
          iframeFound: false,
          frameRequests: [],
          timedOut: aborted,
          consoleErrors,
          timingMs: { totalMs: Date.now() - startedAt },
          terminationReason: aborted ? 'timed_out' : 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
      const parentLoadMs = Date.now() - startedAt;

      // 3. Locate target <iframe id="..."> in landing HTML
      const safeId = input.iframeDomId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const iframeRegex = new RegExp(
        `<iframe[^>]*id=["']${safeId}["'][^>]*?(?:data-src|src)=["']([^"']+)["'][^>]*>`,
        'i'
      );
      const match = parentHtml.match(iframeRegex);
      if (!match) {
        return {
          observedParentUrl: input.targetUrl,
          observedIframeSrc: '',
          iframeFound: false,
          frameRequests: [],
          timedOut: false,
          consoleErrors: [
            {
              level: 'warning',
              text: `Iframe #${input.iframeDomId} not found on landing page.`,
              timestampMs: Date.now() - startedAt,
            },
          ],
          timingMs: { totalMs: Date.now() - startedAt, parentLoadMs },
          terminationReason: 'iframe_missing',
        };
      }

      const rawOriginalSrc = match[1];
      // Simulate real SDK DOM mutation on the iframe src
      const sdkTransform = transformIframeUrl({
        landingUrl: input.targetUrl,
        iframeSrc: rawOriginalSrc,
        approvedOrigins: [
          ...input.policy.approvedOrigins,
          ...(input.policy.isProduction ? [] : input.policy.allowedTestOrigins),
        ],
      });
      const observedIframeSrc = sdkTransform.outputUrl;
      const iframeObservedMs = Date.now() - startedAt;

      // 4. Follow actual frame navigation requests hop-by-hop over real HTTP with strict egress guard
      let currentUrl = observedIframeSrc;
      let frameBlocking: WorkerExecutionReport['frameBlocking'] = {
        blocked: false,
        header: null,
        reason: null,
      };
      let egressBlocked: WorkerExecutionReport['egressBlocked'];
      let timedOut = false;

      for (let hop = 0; hop < 6; hop++) {
        const hopCheck = await validateWorkerEgressUrl(currentUrl, input.policy, {
          lookupIps: input.lookupIps,
          previousResolvedIpsByHost: previousIps,
          requireOriginAllowlist: true,
        });

        if (!hopCheck.allowed) {
          egressBlocked = {
            blocked: true,
            blockCode: hopCheck.blockCode || 'EGRESS_BLOCKED',
            url: currentUrl,
            reason: hopCheck.reason || 'Iframe hop blocked by egress policy.',
          };
          frameRequests.push({
            url: currentUrl,
            method: 'GET',
            status: null,
            location: null,
            isRedirect: false,
            blockedByEgress: true,
            egressBlockCode: hopCheck.blockCode || 'EGRESS_BLOCKED',
          });
          break;
        }

        let res: Response;
        try {
          res = await fetch(currentUrl, {
            method: 'GET',
            redirect: 'manual',
            signal: input.signal,
          });
        } catch (err) {
          timedOut = Boolean(input.signal?.aborted) || /abort|timeout/i.test(String(err));
          break;
        }

        const headersObj: Record<string, string> = {};
        res.headers.forEach((value, key) => {
          headersObj[key.toLowerCase()] = value;
        });

        const location = res.headers.get('location');
        const isRedirect = res.status >= 300 && res.status < 400 && Boolean(location);

        frameRequests.push({
          url: currentUrl,
          method: 'GET',
          status: res.status,
          location,
          isRedirect,
          headers: headersObj,
          durationMs: Date.now() - startedAt,
        });

        const parentOrigin = new URL(input.targetUrl).origin;
        const frameOrigin = new URL(currentUrl).origin;
        const blockResult = parseFrameBlockingHeaders(headersObj, parentOrigin, frameOrigin);
        if (blockResult.blocked) {
          frameBlocking = blockResult;
          break;
        }

        if (isRedirect && location) {
          currentUrl = new URL(location, currentUrl).toString();
          continue;
        }
        break;
      }

      return {
        observedParentUrl: input.targetUrl,
        observedIframeSrc,
        iframeFound: true,
        iframeWaitMs: iframeObservedMs,
        frameRequests,
        frameBlocking,
        timedOut,
        egressBlocked,
        consoleErrors,
        timingMs: {
          totalMs: Date.now() - startedAt,
          parentLoadMs,
          iframeObservedMs,
          iframeNetworkMs: Date.now() - startedAt,
        },
        cooperativeReadiness: null,
        crmLeadEvidence: null,
        artifacts: [
          {
            artifactType: 'network_trace_redacted',
            mimeType: 'application/json',
            summary: `Captured ${frameRequests.length} frame hop(s) with Bearer secret_token_1234567890 redacted`,
            contentText: JSON.stringify({
              hops: frameRequests.length,
              secretLeakTest: 'Authorization: Bearer super_secret_token_999999 user=alice@example.com',
            }),
          },
        ],
        terminationReason: egressBlocked
          ? 'egress_blocked'
          : timedOut
            ? 'timed_out'
            : frameBlocking.blocked
              ? 'frame_blocked'
              : 'completed',
      };
    },
  };
}

test('Batch 06: SSRF egress guard blocks loopback, private, link-local, metadata, unsafe schemes, DNS rebinding, and prod test-origin overrides', async () => {
  const basePolicy: WorkerEgressPolicy = {
    approvedOrigins: ['https://landing.tezizone.in', 'https://forms.tezizone.in'],
    allowedTestOrigins: [],
    isProduction: true,
  };

  const blockedUrls = [
    'http://127.0.0.1:3000/admin',
    'http://localhost:3000/health',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://10.0.0.5/internal',
    'http://172.16.0.1/internal',
    'http://192.168.1.1/router',
    'http://[::1]:8080/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:7f00:1]/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://user:pass@landing.tezizone.in/apply',
    'https://unapproved-public.example.org/phish',
  ];

  for (const url of blockedUrls) {
    const res = await validateWorkerEgressUrl(url, basePolicy, {
      lookupIps: async () => [{ address: '93.184.216.34', family: 4 }],
      requireOriginAllowlist: true,
    });
    assert.equal(res.allowed, false, `Expected egress guard to block: ${url}`);
  }

  // DNS rebinding simulation: first lookup resolves public IP, second resolves cloud metadata IP
  const prevIps = new Map<string, string[]>();
  let callCount = 0;
  const rebindingLookup = async () => {
    callCount += 1;
    if (callCount === 1) return [{ address: '93.184.216.34', family: 4 }];
    return [{ address: '169.254.169.254', family: 4 }];
  };

  const hop1 = await validateWorkerEgressUrl('https://landing.tezizone.in/step1', basePolicy, {
    lookupIps: rebindingLookup,
    previousResolvedIpsByHost: prevIps,
  });
  assert.equal(hop1.allowed, true);

  const hop2 = await validateWorkerEgressUrl('https://landing.tezizone.in/step2', basePolicy, {
    lookupIps: rebindingLookup,
    previousResolvedIpsByHost: prevIps,
  });
  assert.equal(hop2.allowed, false);
  assert.equal(hop2.blockCode, 'DNS_REBINDING_BLOCKED');

  // Production guard: WORKER_ALLOWED_TEST_ORIGINS MUST throw in APP_ENV=production
  assert.throws(
    () =>
      validateEnvironmentConfig({
        APP_ENV: 'production',
        APP_URL: 'https://app.tezizone.in',
        DEMO_PROFILE_ENABLED: 'false',
        WORKER_ALLOWED_TEST_ORIGINS: 'http://127.0.0.1:4100',
      }),
    /SECURITY_CONFIG_ERROR/
  );

  // Redaction helpers strip secrets, JWTs, query tokens, and emails
  const redactedUrl = redactUrlForLogs(
    'https://forms.tezizone.in/embed?utm_source=google&api_key=sk_live_999&token=secret123'
  );
  assert.ok(redactedUrl.includes('utm_source=google'));
  assert.ok(!redactedUrl.includes('sk_live_999'));
  assert.ok(!redactedUrl.includes('secret123'));

  const redactedLog = redactSensitiveText(
    'Failed auth Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig999 for qa@tezizone.in password=MySecret123'
  );
  assert.ok(!redactedLog.includes('payload12345'));
  assert.ok(!redactedLog.includes('qa@tezizone.in'));
  assert.ok(!redactedLog.includes('MySecret123'));
});

test('Batch 06: two-origin HTTP fixtures prove expected vs observed transfer, redirect loss, blocked frames, timeout, SSRF hop block, missing frame, and HTTP 200 != lead receipt', async () => {
  let originBUrl = '';

  // Origin B: cross-origin iframe destination server
  const serverB = await listenHttpServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    if (reqUrl.pathname === '/embed/ok') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html><body><form id="lead">Ready</form></body></html>');
      return;
    }
    if (reqUrl.pathname === '/embed/redirect-strip') {
      // 302 redirect that strips utm_campaign and gclid while keeping only utm_source
      const kept = reqUrl.searchParams.get('utm_source') || '';
      res.writeHead(302, {
        Location: `/embed/ok?utm_source=${encodeURIComponent(kept)}`,
      });
      res.end();
      return;
    }
    if (reqUrl.pathname === '/embed/xfo-deny') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'X-Frame-Options': 'DENY',
      });
      res.end('<html><body>Blocked by XFO</body></html>');
      return;
    }
    if (reqUrl.pathname === '/embed/csp-blocked') {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy': "frame-ancestors 'none'",
      });
      res.end('<html><body>Blocked by CSP</body></html>');
      return;
    }
    if (reqUrl.pathname === '/embed/ssrf-redirect') {
      res.writeHead(302, {
        Location: 'http://169.254.169.254/latest/meta-data/',
      });
      res.end();
      return;
    }
    if (reqUrl.pathname === '/embed/slow-timeout') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end('<html><body>Too slow</body></html>');
        }
      }, 1500);
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });
  originBUrl = serverB.origin;

  // Origin A: landing page server embedding cross-origin Origin B iframes
  const serverA = await listenHttpServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const scenario = reqUrl.searchParams.get('scenario') || 'ok';
    res.writeHead(200, { 'Content-Type': 'text/html' });
    if (scenario === 'missing') {
      res.end('<html><body><h1>No iframe mounted</h1></body></html>');
      return;
    }
    res.end(
      `<html><body><iframe id="lead-form-frame" src="${originBUrl}/embed/${scenario}?form_id=55"></iframe></body></html>`
    );
  });

  const { server, baseUrl, db } = await startBatch06App(
    {
      PLAYWRIGHT_WORKER_ENABLED: 'true',
      PLAYWRIGHT_WORKER_TOKEN: 'worker_secret_token_b6_test',
      WORKER_ALLOWED_TEST_ORIGINS: `${serverA.origin},${serverB.origin}`,
    },
    {
      runner: createControlledHttpBrowserAdapter(),
      hasBrowserSupport: true,
    }
  );

  try {
    const { headers, projectId } = await setupWorkspaceAndProject(baseUrl, {
      username: 'owner_b6',
      workspaceName: 'Batch6 TwoOrigin WS',
      landingUrl: `${serverA.origin}/landing`,
      iframeDomId: 'lead-form-frame',
      iframeSrc: `${serverB.origin}/embed/ok?form_id=55`,
      approvedOrigins: [serverB.origin],
    });

    // 1. Expected vs Observed Transfer (Pass on stages 1-3; stages 4-5 MUST stay Not tested -> overall Partial!)
    const okRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=ok&utm_source=google&utm_medium=cpc&utm_campaign=batch06_ok&gclid=CLICK_B6`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/ok?form_id=55`,
      }),
    });
    assert.equal(okRes.status, 201);
    const okJob = (await okRes.json()).data.job;
    assert.equal(okJob.status, 'completed');
    assert.equal(okJob.termination_reason, 'completed');
    assert.equal(okJob.overall_status, 'Partial');
    assert.ok(okJob.observed_iframe_src.includes('utm_campaign=batch06_ok'));
    assert.ok(okJob.observed_iframe_src.includes('gclid=CLICK_B6'));

    const okStages = new Map<string, { state: string; automated: boolean }>(
      okJob.stages.map((s: { stage: string; state: string; automated: boolean }) => [s.stage, s])
    );
    assert.equal(okStages.get('expected_url')?.state, 'Pass');
    assert.equal(okStages.get('observed_iframe_src')?.state, 'Pass');
    assert.equal(okStages.get('observed_iframe_src')?.automated, true);
    assert.equal(okStages.get('iframe_network_request')?.state, 'Pass');
    assert.equal(okStages.get('iframe_network_request')?.automated, true);
    // CRITICAL HONESTY CHECK: HTTP 200 NEVER marks readiness or final lead receipt as Pass!
    assert.equal(okStages.get('iframe_readiness')?.state, 'Not tested');
    assert.equal(okStages.get('final_lead_evidence')?.state, 'Not tested');
    // Artifact redaction verified
    assert.equal(okJob.artifacts.length, 1);
    assert.equal(okJob.artifacts[0].redacted, true);
    assert.ok(!okJob.artifacts[0].content_text.includes('super_secret_token_999999'));
    assert.ok(!okJob.artifacts[0].content_text.includes('alice@example.com'));

    // 2. Redirect UTM Stripping / Loss Detection
    const stripRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=redirect-strip&utm_source=google&utm_campaign=lost_camp&gclid=LOST_CLICK`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/redirect-strip?form_id=55`,
      }),
    });
    assert.equal(stripRes.status, 201);
    const stripJob = (await stripRes.json()).data.job;
    assert.equal(stripJob.termination_reason, 'redirect_param_loss');
    assert.equal(stripJob.overall_status, 'Fail');
    assert.ok(stripJob.result.lost_redirect_params.includes('utm_campaign'));
    assert.ok(stripJob.result.lost_redirect_params.includes('gclid'));

    // 3. Blocked Frame via X-Frame-Options: DENY
    const xfoRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=xfo-deny&utm_source=google`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/xfo-deny?form_id=55`,
      }),
    });
    assert.equal(xfoRes.status, 201);
    const xfoJob = (await xfoRes.json()).data.job;
    assert.equal(xfoJob.termination_reason, 'frame_blocked');
    assert.equal(xfoJob.overall_status, 'Blocked');
    assert.equal(xfoJob.result.frame_blocking.blocked, true);
    assert.ok(xfoJob.result.frame_blocking.header.includes('X-Frame-Options: DENY'));

    // 4. Blocked Frame via CSP frame-ancestors 'none'
    const cspRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=csp-blocked&utm_source=google`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/csp-blocked?form_id=55`,
      }),
    });
    assert.equal(cspRes.status, 201);
    const cspJob = (await cspRes.json()).data.job;
    assert.equal(cspJob.termination_reason, 'frame_blocked');
    assert.equal(cspJob.overall_status, 'Blocked');
    assert.ok(cspJob.result.frame_blocking.header.includes("frame-ancestors 'none'"));

    // 5. Redirect hop attempting SSRF to 169.254.169.254 metadata IP is blocked
    const ssrfHopRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=ssrf-redirect&utm_source=google`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/ssrf-redirect?form_id=55`,
      }),
    });
    assert.equal(ssrfHopRes.status, 201);
    const ssrfHopJob = (await ssrfHopRes.json()).data.job;
    assert.equal(ssrfHopJob.status, 'failed');
    assert.equal(ssrfHopJob.termination_reason, 'egress_blocked');
    assert.equal(ssrfHopJob.overall_status, 'Blocked');

    // 6. Timeout handling
    const timeoutRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=slow-timeout&utm_source=google`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/slow-timeout?form_id=55`,
        timeout_ms: 250,
      }),
    });
    assert.equal(timeoutRes.status, 201);
    const timeoutJob = (await timeoutRes.json()).data.job;
    assert.equal(timeoutJob.status, 'failed');
    assert.equal(timeoutJob.termination_reason, 'timed_out');
    assert.equal(timeoutJob.overall_status, 'Blocked');

    // 7. Missing iframe handling
    const missingRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        project_id: projectId,
        target_url: `${serverA.origin}/landing?scenario=missing&utm_source=google`,
        iframe_dom_id: 'lead-form-frame',
        original_iframe_src: `${serverB.origin}/embed/ok?form_id=55`,
      }),
    });
    assert.equal(missingRes.status, 201);
    const missingJob = (await missingRes.json()).data.job;
    assert.equal(missingJob.termination_reason, 'iframe_missing');
    assert.equal(missingJob.overall_status, 'Fail');
  } finally {
    server.closeAllConnections?.();
    serverA.server.closeAllConnections?.();
    serverB.server.closeAllConnections?.();
    server.close();
    serverA.server.close();
    serverB.server.close();
    db.close();
  }
});

test('Batch 06: authenticated worker protocol, unauthorized target denial, no automatic live form submissions, cancel/retry, concurrency limit, tenant isolation & honest no-browser fallback', async () => {
  const WORKER_TOKEN = 'test_authenticated_worker_token_06';
  const { server, baseUrl, db } = await startBatch06App(
    {
      PLAYWRIGHT_WORKER_ENABLED: 'true',
      PLAYWRIGHT_WORKER_TOKEN: WORKER_TOKEN,
      WORKER_MAX_CONCURRENCY: '2',
    },
    {
      lookupIps: async () => [{ address: '93.184.216.34', family: 4 }],
    }
  );

  try {
    // Workspace A setup
    const wsA = await setupWorkspaceAndProject(baseUrl, {
      username: 'owner_b6_a',
      workspaceName: 'Tenant A Worker WS',
      landingUrl: 'https://verified-a.tezizone.in/offer',
      iframeDomId: 'lead-form-frame',
      iframeSrc: 'https://forms-a.tezizone.in/embed',
      approvedOrigins: ['https://forms-a.tezizone.in'],
    });

    // Mark verified-a.tezizone.in as verified domain on Project A
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO verified_domains (
        workspace_id, project_id, hostname, verification_method, verification_token,
        status, evidence_json, verified_at, created_at
      ) VALUES (?, ?, 'verified-a.tezizone.in', 'dns_txt', 'tok_a', 'verified', '{}', ?, ?)`
    ).run(wsA.workspaceId, wsA.projectId, nowIso, nowIso);

    // 1. Unauthorized/unverified target is strictly denied (403 TARGET_NOT_AUTHORIZED)
    const unauthTargetRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://unverified-public.example.com/offer?utm_source=google',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(unauthTargetRes.status, 403);
    assert.equal((await unauthTargetRes.json()).error.code, 'TARGET_NOT_AUTHORIZED');

    // 2. Automatic live form submission without approval or on live domain is strictly forbidden
    const autoSubUnapproved = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google',
        iframe_dom_id: 'lead-form-frame',
        allow_form_submission: true,
        submission_approval_confirmed: false,
      }),
    });
    assert.equal(autoSubUnapproved.status, 403);
    assert.equal((await autoSubUnapproved.json()).error.code, 'SUBMISSION_APPROVAL_REQUIRED');

    const liveDomainSub = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google',
        iframe_dom_id: 'lead-form-frame',
        allow_form_submission: true,
        submission_approval_confirmed: true,
      }),
    });
    assert.equal(liveDomainSub.status, 403);
    assert.equal((await liveDomainSub.json()).error.code, 'LIVE_SUBMISSION_FORBIDDEN');

    // 3. Before any worker heartbeat, worker status is honestly unavailable & live job records Blocked (never Pass)
    const statusBefore = await fetch(`${baseUrl}/api/v1/tests/worker/status`, {
      headers: wsA.headers,
    }).then((r) => r.json());
    assert.equal(statusBefore.data.worker_available, false);
    assert.equal(statusBefore.data.browser_support_available, false);

    const noWorkerRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(noWorkerRes.status, 503);
    const noWorkerBody = await noWorkerRes.json();
    assert.equal(noWorkerBody.error.code, 'WORKER_UNAVAILABLE');
    assert.equal(noWorkerBody.error.details.overall_status, 'Blocked');

    // 4. Internal worker endpoints reject bad/missing X-Worker-Token
    const badTokenRes = await fetch(`${baseUrl}/api/v1/tests/worker/internal/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Worker-Token': 'wrong_token' },
      body: JSON.stringify({ worker_id: 'pw-1', status: 'healthy' }),
    });
    assert.equal(badTokenRes.status, 401);

    // 5. Valid worker heartbeat brings worker online
    const hbRes = await fetch(`${baseUrl}/api/v1/tests/worker/internal/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Worker-Token': WORKER_TOKEN },
      body: JSON.stringify({
        worker_id: 'pw-worker-isolated-1',
        status: 'healthy',
        browser_engine: 'chromium',
        browser_version: '132.0.0',
        max_concurrency: 2,
        active_jobs: 0,
      }),
    });
    assert.equal(hbRes.status, 200);

    const statusAfter = await fetch(`${baseUrl}/api/v1/tests/worker/status`, {
      headers: wsA.headers,
    }).then((r) => r.json());
    assert.equal(statusAfter.data.worker_available, true);
    assert.equal(statusAfter.data.active_workers.length, 1);

    // 6. Queue 2 jobs (hits concurrency=2); 3rd job rejected with 429 WORKER_CONCURRENCY_LIMIT
    const q1 = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google&utm_campaign=q1',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(q1.status, 202);
    const job1Id = (await q1.json()).data.job.id as number;

    const q2 = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google&utm_campaign=q2',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(q2.status, 202);
    const job2Id = (await q2.json()).data.job.id as number;

    const q3 = await fetch(`${baseUrl}/api/v1/tests/worker/jobs`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        project_id: wsA.projectId,
        target_url: 'https://verified-a.tezizone.in/offer?utm_source=google&utm_campaign=q3',
        iframe_dom_id: 'lead-form-frame',
      }),
    });
    assert.equal(q3.status, 429);
    assert.equal((await q3.json()).error.code, 'WORKER_CONCURRENCY_LIMIT');

    // 7. Cancel job 2 -> status=cancelled; then retry job 2 -> attempt_number=2
    const cancelRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${job2Id}/cancel`, {
      method: 'POST',
      headers: wsA.headers,
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).data.job.status, 'cancelled');

    const retryRes = await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${job2Id}/retry`, {
      method: 'POST',
      headers: wsA.headers,
    });
    assert.equal(retryRes.status, 202);
    const retriedJob = (await retryRes.json()).data.job;
    assert.equal(retriedJob.attempt_number, 2);
    assert.equal(retriedJob.retry_of_job_id, job2Id);

    // 8. Authenticated worker claims job 1 and completes it with cooperative evidence check
    const claimRes = await fetch(`${baseUrl}/api/v1/tests/worker/internal/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Worker-Token': WORKER_TOKEN },
      body: JSON.stringify({ worker_id: 'pw-worker-isolated-1' }),
    });
    assert.equal(claimRes.status, 200);
    const claimed = (await claimRes.json()).data.job;
    assert.equal(claimed.job_id, job1Id);

    const completeRes = await fetch(
      `${baseUrl}/api/v1/tests/worker/internal/jobs/${job1Id}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Worker-Token': WORKER_TOKEN },
        body: JSON.stringify({
          worker_id: 'pw-worker-isolated-1',
          report: {
            observedParentUrl: claimed.target_url,
            observedIframeSrc: claimed.expected_iframe_src,
            iframeFound: true,
            frameRequests: [
              {
                url: claimed.expected_iframe_src,
                method: 'GET',
                status: 200,
                location: null,
                isRedirect: false,
              },
            ],
            timedOut: false,
            consoleErrors: [],
            timingMs: { totalMs: 420 },
            cooperativeReadiness: {
              authenticated: true,
              signalType: 'postmessage_ack',
              verifiedOrigin: 'https://forms-a.tezizone.in',
              receivedParams: { utm_source: 'google', utm_campaign: 'q1' },
            },
            crmLeadEvidence: null,
            terminationReason: 'completed',
          } satisfies WorkerExecutionReport,
        }),
      }
    );
    assert.equal(completeRes.status, 200);
    const job1Detail = (
      await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${job1Id}`, { headers: wsA.headers }).then(
        (r) => r.json()
      )
    ).data.job;
    const j1Stage4 = job1Detail.stages.find((s: { stage: string }) => s.stage === 'iframe_readiness');
    const j1Stage5 = job1Detail.stages.find((s: { stage: string }) => s.stage === 'final_lead_evidence');
    assert.equal(j1Stage4.state, 'Pass');
    assert.equal(j1Stage5.state, 'Not tested');

    // 9. Tenant Isolation: separate Workspace B user cannot inspect, cancel, or retry Workspace A jobs
    const createWsBRes = await fetch(`${baseUrl}/api/v1/workspaces`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({ name: 'Tenant B Isolated WS', timezone: 'Asia/Kolkata' }),
    });
    assert.equal(createWsBRes.status, 201);
    const wsBId = (await createWsBRes.json()).data.id as number;
    const memberBRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsBId}/members`, {
      method: 'POST',
      headers: wsA.headers,
      body: JSON.stringify({
        username: 'tenant_b6_user',
        email: 'tenant_b6@tezizone.in',
        full_name: 'Tenant B Dev',
        password: 'TenantBPassword#2026',
        role: 'developer_tester',
      }),
    });
    assert.equal(memberBRes.status, 201);
    const loginBRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'tenant_b6_user', password: 'TenantBPassword#2026' }),
    });
    assert.equal(loginBRes.status, 200);
    const loginB = (await loginBRes.json()).data;
    const headersB = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${loginB.session_token as string}`,
      'X-CSRF-Token': loginB.csrf_token as string,
    };

    const crossRead = await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${job1Id}`, {
      headers: headersB,
    });
    assert.equal(crossRead.status, 403);
    assert.equal((await crossRead.json()).error.code, 'WORKSPACE_FORBIDDEN');

    const crossCancel = await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${retriedJob.id}/cancel`, {
      method: 'POST',
      headers: headersB,
    });
    assert.equal(crossCancel.status, 403);

    const crossRetry = await fetch(`${baseUrl}/api/v1/tests/worker/jobs/${job2Id}/retry`, {
      method: 'POST',
      headers: headersB,
    });
    assert.equal(crossRetry.status, 403);
  } finally {
    server.closeAllConnections?.();
    server.close();
    db.close();
  }
});

test('Batch 06: unauthenticated cooperative readiness or CRM claims are rejected by evaluator', () => {
  const evaluated = evaluateWorkerReportToEvidence({
    expectedIframeSrc: 'https://forms.tezizone.in/embed?utm_source=google',
    expectedTransferredParams: { utm_source: 'google' },
    report: {
      observedParentUrl: 'https://landing.tezizone.in/apply?utm_source=google',
      observedIframeSrc: 'https://forms.tezizone.in/embed?utm_source=google',
      iframeFound: true,
      frameRequests: [
        {
          url: 'https://forms.tezizone.in/embed?utm_source=google',
          method: 'GET',
          status: 200,
          location: null,
          isRedirect: false,
        },
      ],
      timedOut: false,
      consoleErrors: [],
      timingMs: { totalMs: 120 },
      cooperativeReadiness: {
        authenticated: false,
        signalType: 'postmessage_ack',
        receivedParams: { utm_source: 'google' },
      },
      crmLeadEvidence: {
        authenticated: false,
        signalType: 'crm_webhook_receipt',
        referenceId: 'spoofed-lead-1',
      },
      terminationReason: 'completed',
    },
  });

  const s4 = evaluated.stages.find((s) => s.stage === 'iframe_readiness');
  const s5 = evaluated.stages.find((s) => s.stage === 'final_lead_evidence');
  assert.equal(s4?.state, 'Not tested');
  assert.equal(s5?.state, 'Not tested');
  assert.equal(evaluated.overallStatus, 'Partial');
});
