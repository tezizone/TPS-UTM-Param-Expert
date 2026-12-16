import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../config/env.ts';
import {
  recomputeOverallEvidenceStatus,
  type EvidenceStageRecord,
  type EvidenceState,
} from '../../shared/utmTester.ts';
import {
  redactSensitiveText,
  redactUrlForLogs,
  type DnsLookupFn,
  type WorkerEgressPolicy,
} from './egressGuard.ts';

export const MAX_ARTIFACTS_PER_JOB = 3;
export const MAX_ARTIFACT_BYTES = 524_288; // 512 KB hard cap per artifact
export const MAX_CONSOLE_ERRORS = 50;
export const WORKER_HEARTBEAT_TTL_MS = 60_000;
export const MAX_JOB_ATTEMPTS = 3;

export interface FrameRequestHop {
  url: string;
  method: string;
  status: number | null;
  location: string | null;
  isRedirect: boolean;
  blockedByEgress?: boolean;
  egressBlockCode?: string;
  headers?: Record<string, string>;
  durationMs?: number;
}

export interface ConsoleErrorEntry {
  level: 'error' | 'warning' | 'pageerror';
  text: string;
  timestampMs?: number;
}

export interface WorkerArtifactInput {
  artifactType:
    | 'screenshot_redacted'
    | 'console_log_redacted'
    | 'network_trace_redacted'
    | 'dom_summary_redacted';
  mimeType: string;
  summary: string;
  contentText: string;
}

export interface SanitizedWorkerArtifact {
  artifactType: WorkerArtifactInput['artifactType'];
  mimeType: string;
  byteSize: number;
  sha256: string;
  redacted: 1;
  summary: string;
  contentText: string;
}

export interface CooperativeEvidenceInput {
  authenticated: boolean;
  signalType: 'postmessage_ack' | 'crm_webhook_receipt';
  verifiedOrigin?: string;
  receivedParams?: Record<string, string>;
  referenceId?: string;
  summary?: string;
}

export interface WorkerExecutionInput {
  jobId: number;
  targetUrl: string;
  iframeDomId: string;
  expectedIframeSrc: string;
  expectedTransferredParams: Record<string, string>;
  timeoutMs: number;
  allowSubmissionApproved: boolean;
  policy: WorkerEgressPolicy;
  lookupIps?: DnsLookupFn;
  signal?: AbortSignal;
}

export interface WorkerExecutionReport {
  observedParentUrl: string;
  observedIframeSrc: string;
  iframeFound: boolean;
  iframeWaitMs?: number;
  frameRequests: FrameRequestHop[];
  frameBlocking?: {
    blocked: boolean;
    header: string | null;
    reason: string | null;
  };
  timedOut: boolean;
  egressBlocked?: {
    blocked: boolean;
    blockCode: string;
    url: string;
    reason: string;
  };
  consoleErrors: ConsoleErrorEntry[];
  timingMs: {
    totalMs: number;
    parentLoadMs?: number;
    iframeObservedMs?: number;
    iframeNetworkMs?: number;
  };
  cooperativeReadiness?: CooperativeEvidenceInput | null;
  crmLeadEvidence?: CooperativeEvidenceInput | null;
  artifacts?: WorkerArtifactInput[];
  terminationReason:
    | 'completed'
    | 'frame_blocked'
    | 'redirect_param_loss'
    | 'iframe_missing'
    | 'timed_out'
    | 'egress_blocked'
    | 'cancelled'
    | 'error';
  errorMessage?: string;
}

export interface BrowserRunnerAdapter {
  workerId: string;
  browserEngine: string;
  browserVersion: string;
  execute(input: WorkerExecutionInput): Promise<WorkerExecutionReport>;
}

export interface WorkerRuntimeAdapters {
  lookupIps?: DnsLookupFn;
  runner?: BrowserRunnerAdapter;
  hasBrowserSupport?: boolean;
}

export interface WorkerHealthSummary {
  worker_available: boolean;
  browser_support_available: boolean;
  playwright_worker_enabled: boolean;
  status: 'healthy' | 'unavailable';
  active_workers: Array<{
    worker_id: string;
    status: string;
    browser_engine: string;
    browser_version: string;
    max_concurrency: number;
    active_jobs: number;
    last_seen_at: string;
  }>;
  max_concurrency: number;
  default_timeout_ms: number;
  active_jobs: number;
  message: string;
}

export interface EvaluatedWorkerEvidence {
  stages: EvidenceStageRecord[];
  overallStatus: EvidenceState;
  jobStatus: 'completed' | 'failed' | 'cancelled';
  terminationReason: WorkerExecutionReport['terminationReason'];
  observedParentUrl: string;
  observedIframeSrc: string;
  redactedFrameRequests: FrameRequestHop[];
  redactedConsoleErrors: ConsoleErrorEntry[];
  lostRedirectParams: string[];
  missingDomParams: string[];
  missingNetworkParams: string[];
  artifacts: SanitizedWorkerArtifact[];
  resultSummary: Record<string, unknown>;
}

export function verifyWorkerToken(providedToken: string, expectedToken: string): boolean {
  const a = (providedToken || '').trim();
  const b = (expectedToken || '').trim();
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function parseQueryParamsLower(urlStr: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!urlStr) return map;
  try {
    const parsed = new URL(urlStr);
    for (const [k, v] of parsed.searchParams.entries()) {
      const lower = k.toLowerCase();
      if (!map.has(lower)) {
        map.set(lower, v);
      }
    }
  } catch {
    // ignore invalid URLs
  }
  return map;
}

function compareExpectedParams(
  expected: Record<string, string>,
  observedUrl: string
): { matched: string[]; missing: string[]; mismatched: string[] } {
  const observed = parseQueryParamsLower(observedUrl);
  const matched: string[] = [];
  const missing: string[] = [];
  const mismatched: string[] = [];

  for (const [rawKey, expectedVal] of Object.entries(expected)) {
    const key = rawKey.toLowerCase();
    if (!observed.has(key)) {
      missing.push(key);
    } else if (observed.get(key) !== expectedVal) {
      mismatched.push(key);
    } else {
      matched.push(key);
    }
  }

  return { matched, missing, mismatched };
}

export function sanitizeWorkerArtifacts(
  inputs: WorkerArtifactInput[] | undefined
): SanitizedWorkerArtifact[] {
  if (!Array.isArray(inputs) || inputs.length === 0) return [];
  const allowedTypes = new Set<WorkerArtifactInput['artifactType']>([
    'screenshot_redacted',
    'console_log_redacted',
    'network_trace_redacted',
    'dom_summary_redacted',
  ]);

  const out: SanitizedWorkerArtifact[] = [];
  for (const item of inputs.slice(0, MAX_ARTIFACTS_PER_JOB)) {
    if (!item || !allowedTypes.has(item.artifactType)) continue;
    const mimeType = String(item.mimeType || 'text/plain').slice(0, 64);
    const isBinaryImage = mimeType.startsWith('image/');
    let content = String(item.contentText || '');
    if (!isBinaryImage) {
      content = redactSensitiveText(content, MAX_ARTIFACT_BYTES - 128);
    }

    let buf = Buffer.from(content, 'utf8');
    if (buf.byteLength > MAX_ARTIFACT_BYTES) {
      if (isBinaryImage) {
        // Never persist corrupted/oversized image artifact beyond limit
        continue;
      }
      content = buf.subarray(0, MAX_ARTIFACT_BYTES - 32).toString('utf8') + '\n[TRUNCATED]';
      buf = Buffer.from(content, 'utf8');
    }

    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    out.push({
      artifactType: item.artifactType,
      mimeType,
      byteSize: buf.byteLength,
      sha256,
      redacted: 1,
      summary: redactSensitiveText(item.summary || item.artifactType, 240),
      contentText: content,
    });
  }
  return out;
}

export function evaluateWorkerReportToEvidence(params: {
  expectedIframeSrc: string;
  expectedTransferredParams: Record<string, string>;
  report: WorkerExecutionReport;
  nowIso?: string;
}): EvaluatedWorkerEvidence {
  const now = params.nowIso || new Date().toISOString();
  const { report } = params;
  const expectedKeys = Object.keys(params.expectedTransferredParams).map((k) => k.toLowerCase());

  const redactedParentUrl = redactUrlForLogs(report.observedParentUrl || '');
  const redactedIframeSrc = redactUrlForLogs(report.observedIframeSrc || '');
  const redactedExpectedSrc = redactUrlForLogs(params.expectedIframeSrc || '');

  const redactedFrameRequests: FrameRequestHop[] = (report.frameRequests || [])
    .slice(0, 25)
    .map((hop) => ({
      ...hop,
      url: redactUrlForLogs(hop.url || ''),
      location: hop.location ? redactUrlForLogs(hop.location) : null,
      headers: hop.headers
        ? Object.fromEntries(
            Object.entries(hop.headers)
              .filter(([k]) => !/^(authorization|cookie|set-cookie)$/i.test(k))
              .map(([k, v]) => [k.toLowerCase(), redactSensitiveText(v, 300)])
          )
        : undefined,
    }));

  const redactedConsoleErrors: ConsoleErrorEntry[] = (report.consoleErrors || [])
    .slice(0, MAX_CONSOLE_ERRORS)
    .map((entry) => ({
      level:
        entry.level === 'warning' || entry.level === 'pageerror' ? entry.level : 'error',
      text: redactSensitiveText(entry.text || '', 400),
      timestampMs: entry.timestampMs,
    }));

  // Stage 1: Expected URL (deterministic offline computation)
  const stage1: EvidenceStageRecord = {
    stage: 'expected_url',
    label: '1. Simulated Expected Iframe SRC',
    state: redactedExpectedSrc ? 'Pass' : 'Fail',
    source: 'simulation',
    automated: false,
    summary: redactedExpectedSrc
      ? 'Deterministic expected iframe SRC computed prior to live browser verification.'
      : 'Expected iframe SRC could not be computed.',
    observedValue: redactedExpectedSrc,
    restrictionNote:
      'Baseline deterministic expectation used to compare against live browser observations.',
    updatedAt: now,
  };

  // Stage 2: Observed Browser Iframe DOM SRC
  let stage2State: EvidenceState = 'Not tested';
  let stage2Summary = '';
  let missingDomParams: string[] = [];

  if (report.egressBlocked?.blocked && !report.iframeFound) {
    stage2State = 'Blocked';
    stage2Summary = `Navigation blocked by egress policy (${report.egressBlocked.blockCode}): ${redactSensitiveText(report.egressBlocked.reason, 220)}`;
  } else if (report.timedOut && !report.iframeFound) {
    stage2State = 'Blocked';
    stage2Summary = 'Timed out before target iframe element mounted or received a DOM src attribute.';
  } else if (!report.iframeFound) {
    stage2State = 'Fail';
    stage2Summary =
      'Target iframe element was not found in DOM (missing selector or dynamic frame did not mount before timeout).';
  } else {
    const domCmp = compareExpectedParams(
      params.expectedTransferredParams,
      report.observedIframeSrc
    );
    missingDomParams = [...domCmp.missing, ...domCmp.mismatched];
    if (expectedKeys.length === 0) {
      stage2State = 'Pass';
      stage2Summary = 'Iframe DOM element found and SRC observed (no tracking keys required).';
    } else if (domCmp.missing.length === 0 && domCmp.mismatched.length === 0) {
      stage2State = 'Pass';
      stage2Summary = `Observed iframe DOM SRC matched all ${domCmp.matched.length} expected transferred parameter(s).`;
    } else if (domCmp.matched.length > 0) {
      stage2State = 'Partial';
      stage2Summary = `Observed iframe DOM SRC matched ${domCmp.matched.length}/${expectedKeys.length} parameter(s); missing/mismatched: ${missingDomParams.join(', ')}.`;
    } else {
      stage2State = 'Fail';
      stage2Summary = `Observed iframe DOM SRC did not carry expected parameter(s): ${missingDomParams.join(', ')}.`;
    }
  }

  const stage2: EvidenceStageRecord = {
    stage: 'observed_iframe_src',
    label: '2. Observed Browser Iframe DOM SRC',
    state: stage2State,
    source: 'automated_worker',
    automated: true,
    summary: stage2Summary,
    observedValue: redactedIframeSrc,
    restrictionNote:
      'Captured inside an isolated headless browser context without shared cookies or storage.',
    updatedAt: now,
  };

  // Stage 3: Observed Iframe Network Request & Redirect Chain
  let stage3State: EvidenceState = 'Not tested';
  let stage3Summary = '';
  let stage3ObservedValue = '';
  let lostRedirectParams: string[] = [];
  let missingNetworkParams: string[] = [];
  let effectiveTermination = report.terminationReason;

  const egressBlockedHop = redactedFrameRequests.find((h) => h.blockedByEgress);
  const lastHop = redactedFrameRequests[redactedFrameRequests.length - 1];
  const hadRedirects = redactedFrameRequests.some((h) => h.isRedirect);

  if (report.egressBlocked?.blocked || egressBlockedHop) {
    stage3State = 'Blocked';
    const reason =
      report.egressBlocked?.reason ||
      `Frame request blocked by egress guard (${egressBlockedHop?.egressBlockCode || 'EGRESS_BLOCKED'}).`;
    stage3Summary = redactSensitiveText(reason, 260);
    stage3ObservedValue = egressBlockedHop?.url || redactUrlForLogs(report.egressBlocked?.url || '');
    effectiveTermination = 'egress_blocked';
  } else if (report.frameBlocking?.blocked) {
    stage3State = 'Blocked';
    stage3Summary = `${report.frameBlocking.header || 'Frame Header Block'}: ${report.frameBlocking.reason || 'Iframe blocked by framing policy.'}`;
    stage3ObservedValue = lastHop?.url || redactedIframeSrc;
    effectiveTermination = 'frame_blocked';
  } else if (report.timedOut) {
    stage3State = 'Blocked';
    stage3Summary =
      'Iframe navigation timed out before receiving a completed destination response.';
    stage3ObservedValue = lastHop?.url || redactedIframeSrc;
    effectiveTermination = 'timed_out';
  } else if (redactedFrameRequests.length === 0) {
    stage3State = report.iframeFound ? 'Fail' : 'Blocked';
    stage3Summary = report.iframeFound
      ? 'No browser-observed iframe document navigation request was captured.'
      : 'Skipped frame network check because iframe element was not found.';
    stage3ObservedValue = '';
  } else {
    // Use raw final hop URL for accurate value comparison, then store redacted URL in observedValue
    const rawFinalHop = report.frameRequests[report.frameRequests.length - 1];
    const rawFirstHop = report.frameRequests[0];
    stage3ObservedValue = lastHop.url;

    const firstCmp = compareExpectedParams(params.expectedTransferredParams, rawFirstHop.url);
    const finalCmp = compareExpectedParams(params.expectedTransferredParams, rawFinalHop.url);
    missingNetworkParams = [...finalCmp.missing, ...finalCmp.mismatched];

    if (hadRedirects && missingNetworkParams.length > 0) {
      // Parameters present on initial request (or expected) that disappeared after redirect
      lostRedirectParams = missingNetworkParams.filter(
        (k) => firstCmp.matched.includes(k) || expectedKeys.includes(k)
      );
      stage3State = 'Fail';
      stage3Summary = `Redirect chain (${redactedFrameRequests.length} hops) stripped/altered tracking parameter(s): ${lostRedirectParams.join(', ')}.`;
      effectiveTermination = 'redirect_param_loss';
    } else if (missingNetworkParams.length > 0) {
      stage3State = 'Fail';
      stage3Summary = `Observed frame request (HTTP ${rawFinalHop.status ?? 'unknown'}) missing expected parameter(s): ${missingNetworkParams.join(', ')}.`;
    } else {
      stage3State = 'Pass';
      stage3Summary = hadRedirects
        ? `Observed frame request preserved all ${finalCmp.matched.length} expected parameter(s) across ${redactedFrameRequests.length} hop(s) (final HTTP ${rawFinalHop.status ?? 'ok'}). Network delivery does NOT confirm form parsing or lead receipt.`
        : `Observed frame request carried all ${finalCmp.matched.length} expected parameter(s) (HTTP ${rawFinalHop.status ?? 'ok'}). Network delivery does NOT confirm form parsing or lead receipt.`;
    }
  }

  const stage3: EvidenceStageRecord = {
    stage: 'iframe_network_request',
    label: '3. Observed Iframe Network Request',
    state: stage3State,
    source: 'automated_worker',
    automated: true,
    summary: stage3Summary,
    observedValue: stage3ObservedValue,
    restrictionNote:
      'HTTP 200 or iframe load verifies browser transport only and NEVER proves lead submission or CRM attribution.',
    updatedAt: now,
  };

  // Stage 4: Embedded Frame Readiness Signal (ONLY Pass when authenticated cooperative signal is present)
  let stage4State: EvidenceState = 'Not tested';
  let stage4Source: EvidenceStageRecord['source'] = 'none';
  let stage4Automated = false;
  let stage4Summary =
    'No authenticated cooperative readiness signal received. HTTP 200 or iframe load does not confirm destination form script readiness.';
  let stage4Observed = '';

  if (
    report.cooperativeReadiness &&
    report.cooperativeReadiness.authenticated === true &&
    report.cooperativeReadiness.signalType === 'postmessage_ack'
  ) {
    stage4Source = 'automated_worker';
    stage4Automated = true;
    const rec = report.cooperativeReadiness.receivedParams || {};
    const recLower = new Map<string, string>(
      Object.entries(rec).map(([k, v]) => [k.toLowerCase(), String(v)])
    );
    const missingReadiness = expectedKeys.filter(
      (k) => recLower.get(k) !== params.expectedTransferredParams[k]
    );
    if (missingReadiness.length === 0) {
      stage4State = 'Pass';
      stage4Summary = redactSensitiveText(
        report.cooperativeReadiness.summary ||
          `Authenticated cooperative readiness signal confirmed from ${report.cooperativeReadiness.verifiedOrigin || 'destination frame'}.`,
        240
      );
    } else {
      stage4State = 'Partial';
      stage4Summary = `Authenticated readiness signal received, but missing/mismatched parameter(s): ${missingReadiness.join(', ')}.`;
    }
    stage4Observed = redactSensitiveText(
      JSON.stringify({
        origin: report.cooperativeReadiness.verifiedOrigin || null,
        referenceId: report.cooperativeReadiness.referenceId || null,
        receivedKeys: Array.from(recLower.keys()),
      }),
      300
    );
  }

  const stage4: EvidenceStageRecord = {
    stage: 'iframe_readiness',
    label: '4. Embedded Frame Readiness Signal',
    state: stage4State,
    source: stage4Source,
    automated: stage4Automated,
    summary: stage4Summary,
    observedValue: stage4Observed,
    restrictionNote:
      'Requires explicit authenticated cooperative postMessage/readiness evidence; cross-origin frames are otherwise opaque.',
    updatedAt: stage4Automated ? now : null,
  };

  // Stage 5: Final Lead / CRM Attribution Receipt (NEVER Pass from HTTP 200 or automatic live form submission)
  let stage5State: EvidenceState = 'Not tested';
  let stage5Source: EvidenceStageRecord['source'] = 'none';
  let stage5Automated = false;
  let stage5Summary =
    'No authenticated CRM/lead receipt evidence provided. Automatic live form submissions are forbidden and HTTP 200 is never equated with lead receipt.';
  let stage5Observed = '';

  if (
    report.crmLeadEvidence &&
    report.crmLeadEvidence.authenticated === true &&
    report.crmLeadEvidence.signalType === 'crm_webhook_receipt'
  ) {
    stage5Source = 'automated_worker';
    stage5Automated = true;
    stage5State = 'Pass';
    stage5Summary = redactSensitiveText(
      report.crmLeadEvidence.summary ||
        `Authenticated CRM/webhook attribution receipt matched (${report.crmLeadEvidence.referenceId || 'verified'}).`,
      240
    );
    stage5Observed = redactSensitiveText(report.crmLeadEvidence.referenceId || 'verified_receipt', 160);
  }

  const stage5: EvidenceStageRecord = {
    stage: 'final_lead_evidence',
    label: '5. Final Lead / CRM Attribution Receipt',
    state: stage5State,
    source: stage5Source,
    automated: stage5Automated,
    summary: stage5Summary,
    observedValue: stage5Observed,
    restrictionNote:
      'Live browser tests never auto-submit production forms. Confirmed lead attribution requires authenticated CRM/webhook evidence or manual verification.',
    updatedAt: stage5Automated ? now : null,
  };

  const stages: EvidenceStageRecord[] = [stage1, stage2, stage3, stage4, stage5];
  const overallStatus = recomputeOverallEvidenceStatus(stages);
  const jobStatus: EvaluatedWorkerEvidence['jobStatus'] =
    effectiveTermination === 'cancelled'
      ? 'cancelled'
      : effectiveTermination === 'timed_out' ||
          effectiveTermination === 'egress_blocked' ||
          effectiveTermination === 'error'
        ? 'failed'
        : 'completed';

  const artifacts = sanitizeWorkerArtifacts(report.artifacts);

  return {
    stages,
    overallStatus,
    jobStatus,
    terminationReason: effectiveTermination,
    observedParentUrl: redactedParentUrl,
    observedIframeSrc: redactedIframeSrc,
    redactedFrameRequests,
    redactedConsoleErrors,
    lostRedirectParams,
    missingDomParams,
    missingNetworkParams,
    artifacts,
    resultSummary: {
      observed_parent_url: redactedParentUrl,
      expected_iframe_src: redactedExpectedSrc,
      observed_iframe_src: redactedIframeSrc,
      iframe_found: report.iframeFound,
      iframe_wait_ms: report.iframeWaitMs ?? null,
      frame_requests: redactedFrameRequests,
      redirect_hops: redactedFrameRequests.filter((h) => h.isRedirect).length,
      lost_redirect_params: lostRedirectParams,
      missing_dom_params: missingDomParams,
      missing_network_params: missingNetworkParams,
      frame_blocking: report.frameBlocking ?? { blocked: false, header: null, reason: null },
      timed_out: report.timedOut,
      egress_blocked: report.egressBlocked ?? null,
      timing_ms: report.timingMs,
      console_error_count: redactedConsoleErrors.length,
      cooperative_readiness_verified: stage4State === 'Pass',
      crm_lead_evidence_verified: stage5State === 'Pass',
      counted_as_live_analytics: false,
    },
  };
}

export function getWorkerHealthStatus(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  adapters?: WorkerRuntimeAdapters
): WorkerHealthSummary {
  const cutoffIso = new Date(Date.now() - WORKER_HEARTBEAT_TTL_MS).toISOString();

  const heartbeatRows = db
    .prepare(
      `SELECT worker_id, status, browser_engine, browser_version, max_concurrency, active_jobs, last_seen_at
       FROM worker_heartbeats
       WHERE status = 'healthy' AND last_seen_at >= ?
       ORDER BY last_seen_at DESC`
    )
    .all(cutoffIso) as unknown as Array<{
    worker_id: string;
    status: string;
    browser_engine: string;
    browser_version: string;
    max_concurrency: number;
    active_jobs: number;
    last_seen_at: string;
  }>;

  const activeJobsRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM worker_jobs WHERE status IN ('queued', 'running')")
    .get() as unknown as { cnt: number } | undefined;
  const activeJobs = Number(activeJobsRow?.cnt ?? 0);

  const activeWorkers = [...heartbeatRows];
  if (adapters?.runner && !activeWorkers.some((w) => w.worker_id === adapters.runner!.workerId)) {
    activeWorkers.push({
      worker_id: adapters.runner.workerId,
      status: 'healthy',
      browser_engine: adapters.runner.browserEngine,
      browser_version: adapters.runner.browserVersion,
      max_concurrency: config.workerMaxConcurrency,
      active_jobs: activeJobs,
      last_seen_at: new Date().toISOString(),
    });
  }

  const browserSupportAvailable =
    typeof adapters?.hasBrowserSupport === 'boolean'
      ? adapters.hasBrowserSupport
      : activeWorkers.length > 0;

  const workerAvailable =
    (config.playwrightWorkerEnabled || Boolean(adapters?.runner)) &&
    activeWorkers.length > 0 &&
    browserSupportAvailable;

  let message: string;
  if (workerAvailable) {
    message = `Isolated live browser worker online (${activeWorkers.length} healthy worker${activeWorkers.length === 1 ? '' : 's'}, max concurrency ${config.workerMaxConcurrency}).`;
  } else if (!config.playwrightWorkerEnabled) {
    message =
      'Live browser worker is disabled (PLAYWRIGHT_WORKER_ENABLED=false) and no isolated Node/Playwright worker is connected. Use offline simulation and manual DevTools verification, or deploy the standalone worker (docs/WORKER_DEPLOYMENT.md).';
  } else {
    message =
      'PLAYWRIGHT_WORKER_ENABLED is true, but no healthy isolated Playwright worker heartbeat has been received within the last 60 seconds (or Chromium binaries are unavailable). Live runs are disabled until a worker connects.';
  }

  return {
    worker_available: workerAvailable,
    browser_support_available: browserSupportAvailable,
    playwright_worker_enabled: config.playwrightWorkerEnabled,
    status: workerAvailable ? 'healthy' : 'unavailable',
    active_workers: activeWorkers,
    max_concurrency: config.workerMaxConcurrency,
    default_timeout_ms: config.workerDefaultTimeoutMs,
    active_jobs: activeJobs,
    message,
  };
}

export function persistWorkerExecutionResult(
  db: DatabaseSync,
  params: {
    jobId: number;
    workspaceId: number;
    testRunId: number | null;
    workerId: string;
    expectedIframeSrc: string;
    expectedTransferredParams: Record<string, string>;
    report: WorkerExecutionReport;
  }
): EvaluatedWorkerEvidence {
  const now = new Date().toISOString();
  const evaluated = evaluateWorkerReportToEvidence({
    expectedIframeSrc: params.expectedIframeSrc,
    expectedTransferredParams: params.expectedTransferredParams,
    report: params.report,
    nowIso: now,
  });

  const errorCode =
    evaluated.terminationReason === 'egress_blocked'
      ? params.report.egressBlocked?.blockCode || 'EGRESS_BLOCKED'
      : evaluated.terminationReason === 'timed_out'
        ? 'WORKER_TIMEOUT'
        : evaluated.terminationReason === 'frame_blocked'
          ? 'FRAME_BLOCKED'
          : evaluated.terminationReason === 'redirect_param_loss'
            ? 'REDIRECT_PARAM_LOSS'
            : evaluated.terminationReason === 'error'
              ? 'WORKER_EXECUTION_ERROR'
              : '';

  const errorMessage = redactSensitiveText(
    params.report.errorMessage ||
      params.report.egressBlocked?.reason ||
      params.report.frameBlocking?.reason ||
      '',
    500
  );

  db.prepare(
    `UPDATE worker_jobs
     SET status = ?, error_code = ?, error_message = ?, updated_at = ?
     WHERE id = ?`
  ).run(evaluated.jobStatus, errorCode, errorMessage, now, params.jobId);

  db.prepare(
    `UPDATE worker_job_details
     SET worker_id = ?,
         overall_status = ?,
         termination_reason = ?,
         observed_parent_url = ?,
         observed_iframe_src = ?,
         stages_json = ?,
         result_json = ?,
         redacted_console_json = ?,
         completed_at = ?
     WHERE job_id = ?`
  ).run(
    params.workerId,
    evaluated.overallStatus,
    evaluated.terminationReason,
    evaluated.observedParentUrl,
    evaluated.observedIframeSrc,
    JSON.stringify(evaluated.stages),
    JSON.stringify(evaluated.resultSummary),
    JSON.stringify(evaluated.redactedConsoleErrors),
    now,
    params.jobId
  );

  db.prepare('DELETE FROM worker_artifacts WHERE job_id = ?').run(params.jobId);
  const insertArtifact = db.prepare(
    `INSERT INTO worker_artifacts (
      job_id, workspace_id, artifact_type, mime_type, byte_size,
      sha256, redacted, summary, content_text, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
  );

  for (const art of evaluated.artifacts) {
    insertArtifact.run(
      params.jobId,
      params.workspaceId,
      art.artifactType,
      art.mimeType,
      art.byteSize,
      art.sha256,
      art.summary,
      art.contentText,
      now
    );
  }

  // If linked to a saved test_run, update automated stages without clobbering existing manual observations on stages 4-5
  if (params.testRunId) {
    const runRow = db
      .prepare('SELECT id, stages_json FROM test_runs WHERE id = ? AND workspace_id = ?')
      .get(params.testRunId, params.workspaceId) as unknown as
      | { id: number; stages_json: string }
      | undefined;

    if (runRow) {
      let existingStages: EvidenceStageRecord[] = [];
      try {
        existingStages = JSON.parse(runRow.stages_json) as EvidenceStageRecord[];
      } catch {
        existingStages = [];
      }

      const stageById = new Map(evaluated.stages.map((s) => [s.stage, s]));
      const mergedStages = (existingStages.length === 5 ? existingStages : evaluated.stages).map(
        (existing) => {
          const next = stageById.get(existing.stage);
          if (!next) return existing;
          if (
            existing.stage === 'observed_iframe_src' ||
            existing.stage === 'iframe_network_request'
          ) {
            return next;
          }
          if (
            (existing.stage === 'iframe_readiness' || existing.stage === 'final_lead_evidence') &&
            next.automated &&
            next.state !== 'Not tested'
          ) {
            return next;
          }
          return existing;
        }
      );

      const nextOverall = recomputeOverallEvidenceStatus(mergedStages);
      db.prepare(
        `UPDATE test_runs
         SET stages_json = ?, overall_status = ?, mode = 'worker_job', updated_at = ?
         WHERE id = ?`
      ).run(JSON.stringify(mergedStages), nextOverall, now, runRow.id);
    }
  }

  return evaluated;
}
