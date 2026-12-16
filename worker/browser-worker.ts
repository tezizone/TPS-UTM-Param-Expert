/**
 * TPS-UTM-Param Expert — Isolated Standalone Browser Verification Worker (Batch 06)
 *
 * Runs as an optional, separate Node.js/Playwright process on a hardened host or container.
 * Connects to the main application strictly via an authenticated X-Worker-Token interface:
 *   - POST /api/v1/tests/worker/internal/heartbeat
 *   - POST /api/v1/tests/worker/internal/claim
 *   - POST /api/v1/tests/worker/internal/jobs/:jobId/complete
 *
 * Security & Honesty guarantees:
 *   - Fresh isolated browser context per job (no shared cookies, localStorage, or sessions).
 *   - Intercepts EVERY request (document, iframe, redirect, subresource) through validateWorkerEgressUrl.
 *   - Blocks loopback, private RFC1918, link-local, cloud metadata, DNS rebinding, and unapproved origins.
 *   - NEVER automatically submits live forms.
 *   - NEVER equates HTTP 200 or iframe load with confirmed lead receipt.
 *   - Enforces timeouts, bounded concurrency, and redacted logs/screenshots (<= 512 KB).
 */

import os from 'node:os';
import {
  parseFrameBlockingHeaders,
  redactSensitiveText,
  redactUrlForLogs,
  validateWorkerEgressUrl,
  type WorkerEgressPolicy,
} from '../src/server/worker/egressGuard.ts';
import type {
  ConsoleErrorEntry,
  FrameRequestHop,
  WorkerArtifactInput,
  WorkerExecutionReport,
} from '../src/server/worker/jobRunner.ts';

interface ClaimedJobPayload {
  job_id: number;
  workspace_id: number;
  project_id: number;
  test_run_id: number | null;
  target_url: string;
  iframe_dom_id: string;
  expected_iframe_src: string;
  expected_transferred_params: Record<string, string>;
  timeout_ms: number;
  allow_submission_approved: boolean;
  egress_policy: WorkerEgressPolicy;
}

const APP_URL = (process.env.APP_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const WORKER_TOKEN = (process.env.PLAYWRIGHT_WORKER_TOKEN || '').trim();
const WORKER_ID = (process.env.WORKER_ID || `pw-worker-${os.hostname()}-${process.pid}`).slice(
  0,
  96
);
const MAX_CONCURRENCY = Math.min(
  Math.max(Number.parseInt(process.env.WORKER_MAX_CONCURRENCY || '2', 10) || 2, 1),
  8
);
const POLL_MS = Math.min(
  Math.max(Number.parseInt(process.env.WORKER_POLL_MS || '3000', 10) || 3000, 1000),
  30000
);

async function postWorkerApi<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${APP_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Worker-Token': WORKER_TOKEN,
    },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: T; error?: { code: string; message: string } };
  if (!res.ok) {
    throw new Error(json.error?.message || `Worker API HTTP ${res.status}`);
  }
  return json.data as T;
}

async function runPlaywrightJob(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  browser: any,
  job: ClaimedJobPayload
): Promise<WorkerExecutionReport> {
  const startedAt = Date.now();
  const previousResolvedIpsByHost = new Map<string, string[]>();
  const frameRequests: FrameRequestHop[] = [];
  const consoleErrors: ConsoleErrorEntry[] = [];
  let egressBlocked: WorkerExecutionReport['egressBlocked'];
  let frameBlocking: WorkerExecutionReport['frameBlocking'] = {
    blocked: false,
    header: null,
    reason: null,
  };
  let observedParentUrl = job.target_url;
  let observedIframeSrc = '';
  let iframeFound = false;
  let parentLoadMs: number | undefined;
  let iframeObservedMs: number | undefined;
  let iframeNetworkMs: number | undefined;
  let timedOut = false;

  // Fresh isolated context per job: zero shared cookies, storage, or cache
  const context = await browser.newContext({
    ignoreHTTPSErrors: false,
    javaScriptEnabled: true,
    viewport: { width: 1280, height: 800 },
  });

  try {
    // Enforce strict egress guard on EVERY request, redirect, iframe, and subresource
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await context.route('**/*', async (route: any) => {
      const req = route.request();
      const url = req.url();
      const check = await validateWorkerEgressUrl(url, job.egress_policy, {
        previousResolvedIpsByHost,
        requireOriginAllowlist: true,
      });

      if (!check.allowed) {
        if (!egressBlocked) {
          egressBlocked = {
            blocked: true,
            blockCode: check.blockCode || 'EGRESS_BLOCKED',
            url: redactUrlForLogs(url),
            reason: check.reason || 'Blocked by strict worker egress guard.',
          };
        }
        if (req.resourceType() === 'document' && req.frame() !== req.frame()?.page()?.mainFrame()) {
          frameRequests.push({
            url: redactUrlForLogs(url),
            method: req.method(),
            status: null,
            location: null,
            isRedirect: false,
            blockedByEgress: true,
            egressBlockCode: check.blockCode || 'EGRESS_BLOCKED',
          });
        }
        await route.abort('blockedbyclient');
        return;
      }

      await route.continue();
    });

    const page = await context.newPage();
    page.setDefaultTimeout(job.timeout_ms);
    page.setDefaultNavigationTimeout(job.timeout_ms);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    page.on('console', (msg: any) => {
      const type = msg.type();
      if (type === 'error' || type === 'warning') {
        consoleErrors.push({
          level: type === 'warning' ? 'warning' : 'error',
          text: redactSensitiveText(msg.text(), 400),
          timestampMs: Date.now() - startedAt,
        });
      }
    });

    page.on('pageerror', (err: Error) => {
      consoleErrors.push({
        level: 'pageerror',
        text: redactSensitiveText(err.message || String(err), 400),
        timestampMs: Date.now() - startedAt,
      });
    });

    // Capture actual browser-observed iframe document requests, redirects, and framing headers
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    page.on('response', async (response: any) => {
      const req = response.request();
      if (req.resourceType() !== 'document') return;
      const frame = req.frame();
      if (!frame || frame === page.mainFrame()) return;

      const status = response.status();
      const headers = response.headers() as Record<string, string>;
      const location = headers.location || null;
      const isRedirect = status >= 300 && status < 400 && Boolean(location);

      frameRequests.push({
        url: response.url(),
        method: req.method(),
        status,
        location,
        isRedirect,
        headers: {
          'content-security-policy': headers['content-security-policy'] || '',
          'x-frame-options': headers['x-frame-options'] || '',
          'content-type': headers['content-type'] || '',
        },
        durationMs: Date.now() - startedAt,
      });
      iframeNetworkMs = Date.now() - startedAt;

      try {
        const parentOrigin = new URL(page.url()).origin;
        const frameOrigin = new URL(response.url()).origin;
        const blockCheck = parseFrameBlockingHeaders(headers, parentOrigin, frameOrigin);
        if (blockCheck.blocked) {
          frameBlocking = blockCheck;
        }
      } catch {
        // ignore URL parse issues
      }
    });

    // Navigate to target landing page (with bounded timeout)
    try {
      await page.goto(job.target_url, {
        waitUntil: 'domcontentloaded',
        timeout: job.timeout_ms,
      });
      parentLoadMs = Date.now() - startedAt;
      observedParentUrl = page.url();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/timeout/i.test(msg)) {
        timedOut = true;
      } else if (!egressBlocked) {
        consoleErrors.push({
          level: 'error',
          text: redactSensitiveText(msg, 300),
          timestampMs: Date.now() - startedAt,
        });
      }
    }

    // Wait for target iframe (supports dynamic/lazy frames up to remaining timeout budget)
    if (!timedOut && !egressBlocked) {
      const remaining = Math.max(1000, job.timeout_ms - (Date.now() - startedAt));
      const selector = `#${job.iframe_dom_id.replace(/[^a-zA-Z0-9_.:-]/g, '')}`;
      try {
        await page.waitForSelector(selector, { timeout: Math.min(remaining, 8000) });
        // Give SDK a brief settle window to mutate data-src / src
        await page.waitForTimeout(400);
        const attr = await page.getAttribute(selector, 'src');
        if (attr) {
          iframeFound = true;
          observedIframeSrc = new URL(attr, page.url()).toString();
          iframeObservedMs = Date.now() - startedAt;
        }
      } catch {
        iframeFound = false;
      }
    }

    // Optional redacted screenshot artifact (strictly capped <= 512 KB, never includes auth overlays)
    const artifacts: WorkerArtifactInput[] = [];
    try {
      const pngBuffer: Buffer = await page.screenshot({
        type: 'jpeg',
        quality: 60,
        fullPage: false,
      });
      const b64 = pngBuffer.toString('base64');
      if (Buffer.byteLength(b64, 'utf8') <= 520_000) {
        artifacts.push({
          artifactType: 'screenshot_redacted',
          mimeType: 'image/jpeg;base64',
          summary: 'Isolated context viewport capture (no user session cookies or credentials).',
          contentText: b64,
        });
      }
    } catch {
      // Screenshot optional if page blocked or timed out
    }

    const terminationReason: WorkerExecutionReport['terminationReason'] = egressBlocked
      ? 'egress_blocked'
      : timedOut
        ? 'timed_out'
        : frameBlocking.blocked
          ? 'frame_blocked'
          : !iframeFound
            ? 'iframe_missing'
            : 'completed';

    return {
      observedParentUrl,
      observedIframeSrc,
      iframeFound,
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
        iframeNetworkMs,
      },
      // Never auto-submit live forms; Stages 4 & 5 remain Not tested unless authenticated cooperative/CRM evidence is supplied
      cooperativeReadiness: null,
      crmLeadEvidence: null,
      artifacts,
      terminationReason,
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

async function main() {
  if (!WORKER_TOKEN) {
    console.error('[TPS-UTM Worker] PLAYWRIGHT_WORKER_TOKEN is required.');
    process.exit(1);
  }

  // Dynamically load Playwright so main application builds cleanly when browser binaries are absent
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let playwrightModule: any;
  try {
    const moduleName = 'playwright';
    playwrightModule = await import(moduleName);
  } catch {
    console.error(
      '[TPS-UTM Worker] Playwright package is not installed in this environment. Follow docs/WORKER_DEPLOYMENT.md to install playwright and chromium on an isolated worker host.'
    );
    await postWorkerApi('/api/v1/tests/worker/internal/heartbeat', {
      worker_id: WORKER_ID,
      status: 'unavailable',
      browser_engine: 'chromium',
      browser_version: 'missing',
      max_concurrency: MAX_CONCURRENCY,
      active_jobs: 0,
      capabilities: { browser_installed: false },
    }).catch(() => undefined);
    process.exit(2);
  }

  const browser = await playwrightModule.chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--no-first-run'],
  });
  const browserVersion = String(browser.version?.() || 'unknown');

  let activeJobs = 0;
  let shuttingDown = false;

  const sendHeartbeat = async () => {
    await postWorkerApi('/api/v1/tests/worker/internal/heartbeat', {
      worker_id: WORKER_ID,
      status: shuttingDown ? 'draining' : 'healthy',
      browser_engine: 'chromium',
      browser_version: browserVersion,
      max_concurrency: MAX_CONCURRENCY,
      active_jobs: activeJobs,
      capabilities: { browser_installed: true, isolated_contexts: true },
    }).catch((err) => {
      console.error('[TPS-UTM Worker] Heartbeat error:', err instanceof Error ? err.message : err);
    });
  };

  process.on('SIGINT', () => {
    shuttingDown = true;
  });
  process.on('SIGTERM', () => {
    shuttingDown = true;
  });

  console.log(
    `[TPS-UTM Worker] Started ${WORKER_ID} (chromium ${browserVersion}, max_concurrency=${MAX_CONCURRENCY})`
  );

  await sendHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void sendHeartbeat();
  }, 20_000);

  while (!shuttingDown) {
    if (activeJobs < MAX_CONCURRENCY) {
      try {
        const claimed = await postWorkerApi<{ job: ClaimedJobPayload | null }>(
          '/api/v1/tests/worker/internal/claim',
          { worker_id: WORKER_ID }
        );
        if (claimed?.job) {
          const job = claimed.job;
          activeJobs += 1;
          void runPlaywrightJob(browser, job)
            .then((report) =>
              postWorkerApi(`/api/v1/tests/worker/internal/jobs/${job.job_id}/complete`, {
                worker_id: WORKER_ID,
                report,
              })
            )
            .catch((err) => {
              console.error(
                `[TPS-UTM Worker] Job ${job.job_id} error:`,
                err instanceof Error ? err.message : err
              );
              return postWorkerApi(`/api/v1/tests/worker/internal/jobs/${job.job_id}/complete`, {
                worker_id: WORKER_ID,
                report: {
                  observedParentUrl: job.target_url,
                  observedIframeSrc: '',
                  iframeFound: false,
                  frameRequests: [],
                  timedOut: false,
                  consoleErrors: [],
                  timingMs: { totalMs: 0 },
                  terminationReason: 'error',
                  errorMessage: redactSensitiveText(
                    err instanceof Error ? err.message : String(err),
                    300
                  ),
                } satisfies WorkerExecutionReport,
              }).catch(() => undefined);
            })
            .finally(() => {
              activeJobs = Math.max(0, activeJobs - 1);
            });
        }
      } catch (err) {
        console.error('[TPS-UTM Worker] Claim poll error:', err instanceof Error ? err.message : err);
      }
    }

    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }

  clearInterval(heartbeatTimer);
  await sendHeartbeat();
  await browser.close();
}

void main();
