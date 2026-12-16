import {
  buildApprovedKeySet,
  DEFAULT_UTM_RULES,
  OPTIONAL_CLICK_ID_KEYS,
  STANDARD_UTM_KEYS,
  transformIframeUrl,
  type UtmParameterRules,
  type UtmTransformResult,
} from './utmEngine.ts';

export type EvidenceState = 'Pass' | 'Fail' | 'Partial' | 'Blocked' | 'Not tested';

export type EvidenceStageId =
  | 'expected_url'
  | 'observed_iframe_src'
  | 'iframe_network_request'
  | 'iframe_readiness'
  | 'final_lead_evidence';

export type ObservationSource =
  | 'simulation'
  | 'manual_devtools'
  | 'manual_user'
  | 'automated_worker';

export interface EvidenceStageRecord {
  stage: EvidenceStageId;
  label: string;
  state: EvidenceState;
  source: ObservationSource | 'none';
  automated: boolean;
  summary: string;
  observedValue: string;
  restrictionNote: string;
  updatedAt: string | null;
}

export interface DeviceProfile {
  id: 'desktop_chrome' | 'mobile_ios_safari' | 'mobile_android_chrome' | 'tablet_ipad';
  label: string;
  viewport: string;
  userAgentSummary: string;
  privacyNote: string;
}

export const SIMULATED_DEVICE_PROFILES: readonly DeviceProfile[] = [
  {
    id: 'desktop_chrome',
    label: 'Desktop Chrome (1440x900)',
    viewport: '1440x900',
    userAgentSummary: 'Desktop Chromium — standard third-party iframe isolation',
    privacyNote:
      'Cross-origin iframe DOM is unreadable from parent scripts due to browser Same-Origin Policy.',
  },
  {
    id: 'mobile_ios_safari',
    label: 'Mobile iOS Safari (390x844)',
    viewport: '390x844',
    userAgentSummary: 'iOS WebKit Safari — Intelligent Tracking Prevention (ITP)',
    privacyNote:
      'Safari ITP caps script-writable storage to 7 days and strips known click IDs in Private Browsing.',
  },
  {
    id: 'mobile_android_chrome',
    label: 'Mobile Android Chrome (412x915)',
    viewport: '412x915',
    userAgentSummary: 'Android Chromium — mobile viewport & lazy iframe loading',
    privacyNote:
      'Lazy-loaded below-the-fold iframes may defer initial navigation; use data-src with the SDK.',
  },
  {
    id: 'tablet_ipad',
    label: 'Tablet iPadOS (820x1180)',
    viewport: '820x1180',
    userAgentSummary: 'iPadOS Safari — desktop-class UA with WebKit storage partitioning',
    privacyNote:
      'Third-party iframe storage is partitioned by top-level site; pass UTMs explicitly in iframe SRC.',
  },
] as const;

export interface DetectedParamRow {
  key: string;
  value: string;
  classification:
    | 'standard_utm'
    | 'click_id'
    | 'custom_allowlisted'
    | 'unapproved_ignored'
    | 'blank_skipped'
    | 'duplicate_overridden';
  willTransfer: boolean;
  note: string;
}

export interface QueryComparisonItem {
  key: string;
  originalValue: string | null;
  expectedValue: string | null;
  change: 'added' | 'replaced' | 'preserved' | 'removed_duplicate';
}

export interface OfflineSimulationInput {
  landingUrl: string;
  iframeDomId: string;
  originalIframeSrc: string;
  selectedKeys?: string[];
  approvedOrigins?: string[];
  projectRules?: Partial<UtmParameterRules>;
  deviceProfileId?: DeviceProfile['id'];
}

export interface OfflineSimulationOutput {
  transform: UtmTransformResult;
  detectedParams: DetectedParamRow[];
  comparison: QueryComparisonItem[];
  stages: EvidenceStageRecord[];
  overallStatus: EvidenceState;
  deviceProfile: DeviceProfile;
  devtoolsSteps: string[];
  browserRestrictions: string[];
  countedAsLiveAnalytics: false;
}

function decodeSafe(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, '%20'));
  } catch {
    return raw;
  }
}

function parseQueryList(urlRaw: string, base?: string): Array<{ key: string; value: string }> {
  try {
    const parsed = base ? new URL(urlRaw, base) : new URL(urlRaw);
    const search = parsed.search.startsWith('?') ? parsed.search.slice(1) : parsed.search;
    if (!search) return [];
    const out: Array<{ key: string; value: string }> = [];
    for (const seg of search.split('&')) {
      if (!seg) continue;
      const eq = seg.indexOf('=');
      const key = decodeSafe(eq === -1 ? seg : seg.slice(0, eq));
      const value = decodeSafe(eq === -1 ? '' : seg.slice(eq + 1));
      if (key) out.push({ key, value });
    }
    return out;
  } catch {
    return [];
  }
}

export function buildRulesFromSelectedKeys(
  selectedKeys: string[] | undefined,
  baseRules?: Partial<UtmParameterRules>
): UtmParameterRules {
  const merged: UtmParameterRules = {
    ...DEFAULT_UTM_RULES,
    ...baseRules,
  };

  if (!selectedKeys || selectedKeys.length === 0) {
    return merged;
  }

  const normalized = selectedKeys.map((k) => k.trim().toLowerCase()).filter(Boolean);
  const stdSet = new Set<string>(STANDARD_UTM_KEYS);
  const clickSet = new Set<string>(OPTIONAL_CLICK_ID_KEYS);

  const enabledStandardUtms = normalized.filter((k) => stdSet.has(k));
  const approvedClickIds = normalized.filter((k) => clickSet.has(k));
  const customAllowlistKeys = normalized.filter((k) => !stdSet.has(k) && !clickSet.has(k));

  return {
    ...merged,
    includeStandardUtms: enabledStandardUtms.length > 0,
    enabledStandardUtms,
    approvedClickIds,
    customAllowlistKeys,
  };
}

export function recomputeOverallEvidenceStatus(stages: EvidenceStageRecord[]): EvidenceState {
  const expected = stages.find((s) => s.stage === 'expected_url');
  if (expected?.state === 'Blocked') return 'Blocked';
  if (stages.some((s) => s.state === 'Fail')) return 'Fail';
  if (stages.some((s) => s.state === 'Blocked')) return 'Blocked';
  if (stages.every((s) => s.state === 'Pass')) return 'Pass';
  if (stages.every((s) => s.state === 'Not tested')) return 'Not tested';
  // If expected URL passed offline simulation but live stages remain unverified/partial -> Partial
  return 'Partial';
}

export function buildDevToolsInstructions(params: {
  landingUrl: string;
  iframeDomId: string;
  expectedIframeSrc: string;
}): string[] {
  const safeId = params.iframeDomId.replace(/[^a-zA-Z0-9_.:-]/g, '') || 'target-iframe';
  return [
    `Open a fresh private/incognito browser window and open DevTools (F12 -> Network tab, enable "Preserve log").`,
    `Navigate directly to the landing URL: ${params.landingUrl || '(enter landing URL)'}`,
    `In DevTools Console, inspect the iframe DOM attribute with: document.getElementById('${safeId}')?.getAttribute('src')`,
    `Compare the observed DOM src against Expected Iframe SRC: ${params.expectedIframeSrc || '(run simulation first)'}`,
    `In DevTools Network tab, filter by "Doc" or the iframe host to verify the actual browser document request URL and inspect any 301/302 redirects that could strip query parameters.`,
    `If the iframe is cross-origin, do not expect parent JS to read iframe.contentWindow.location—verify destination readiness or form receipt via the embedded frame or CRM logs, then record each manual observation below.`,
  ];
}

export function runOfflineSimulation(input: OfflineSimulationInput): OfflineSimulationOutput {
  const rules = buildRulesFromSelectedKeys(input.selectedKeys, input.projectRules);
  const approvedSet = buildApprovedKeySet(rules);
  const stdSet = new Set<string>(STANDARD_UTM_KEYS);
  const clickSet = new Set<string>(OPTIONAL_CLICK_ID_KEYS);

  const transform = transformIframeUrl({
    landingUrl: input.landingUrl,
    iframeSrc: input.originalIframeSrc,
    approvedOrigins: input.approvedOrigins,
    rules,
  });

  // Build detected-parameter table from incoming landing URL
  const incomingPairs = parseQueryList(input.landingUrl);
  const seenAccepted = new Set<string>();
  const detectedParams: DetectedParamRow[] = incomingPairs.map((pair) => {
    const lower = pair.key.toLowerCase();
    if (!approvedSet.has(lower)) {
      return {
        key: pair.key,
        value: pair.value,
        classification: 'unapproved_ignored',
        willTransfer: false,
        note: 'Not in selected/allowlisted tracking keys; left on parent page only.',
      };
    }
    if (pair.value.trim() === '') {
      return {
        key: pair.key,
        value: pair.value,
        classification: 'blank_skipped',
        willTransfer: false,
        note: 'Blank value skipped by deterministic UTM transfer engine.',
      };
    }
    if (seenAccepted.has(lower)) {
      return {
        key: pair.key,
        value: pair.value,
        classification: 'duplicate_overridden',
        willTransfer: false,
        note: 'Duplicate key ignored; incoming first non-empty value wins.',
      };
    }
    seenAccepted.add(lower);
    const classification = stdSet.has(lower)
      ? 'standard_utm'
      : clickSet.has(lower)
        ? 'click_id'
        : 'custom_allowlisted';
    const transferred = Object.prototype.hasOwnProperty.call(transform.appliedParams, lower);
    return {
      key: pair.key,
      value: pair.value,
      classification,
      willTransfer: transferred,
      note: transferred
        ? 'Selected & transferred into expected iframe SRC.'
        : transform.validationError || 'Blocked by destination URL validation.',
    };
  });

  // Build comparison highlighting (original iframe query vs expected iframe query)
  const originalPairs = parseQueryList(input.originalIframeSrc, input.landingUrl || undefined);
  const expectedPairs = parseQueryList(transform.outputUrl, input.landingUrl || undefined);
  const originalMap = new Map<string, string[]>();
  for (const p of originalPairs) {
    const k = p.key.toLowerCase();
    const list = originalMap.get(k) || [];
    list.push(p.value);
    originalMap.set(k, list);
  }
  const expectedMap = new Map<string, string>();
  for (const p of expectedPairs) {
    expectedMap.set(p.key.toLowerCase(), p.value);
  }

  const comparison: QueryComparisonItem[] = [];
  const allKeys = new Set<string>([...originalMap.keys(), ...expectedMap.keys()]);
  for (const k of allKeys) {
    const origVals = originalMap.get(k);
    const expVal = expectedMap.has(k) ? expectedMap.get(k)! : null;
    if (!origVals && expVal !== null) {
      comparison.push({ key: k, originalValue: null, expectedValue: expVal, change: 'added' });
    } else if (origVals && expVal !== null) {
      const origJoined = origVals.join(', ');
      if (origVals.length > 1 || origVals[0] !== expVal) {
        comparison.push({
          key: k,
          originalValue: origJoined,
          expectedValue: expVal,
          change: 'replaced',
        });
      } else {
        comparison.push({
          key: k,
          originalValue: origVals[0],
          expectedValue: expVal,
          change: 'preserved',
        });
      }
    } else if (origVals && expVal === null) {
      comparison.push({
        key: k,
        originalValue: origVals.join(', '),
        expectedValue: null,
        change: 'removed_duplicate',
      });
    }
  }

  const nowIso = new Date().toISOString();
  let expectedState: EvidenceState = 'Pass';
  let expectedSummary = 'Deterministic offline simulation computed expected iframe SRC.';
  if (transform.status === 'unchanged_no_approved_keys') {
    expectedState = 'Pass';
    expectedSummary =
      'No approved incoming tracking keys detected; iframe SRC intentionally left unchanged (direct visit behavior).';
  } else if (
    transform.status === 'skipped_signed_url' ||
    transform.status === 'rejected_origin_not_approved' ||
    transform.status === 'rejected_unsafe_scheme'
  ) {
    expectedState = 'Blocked';
    expectedSummary = transform.validationError || `Transfer blocked (${transform.status}).`;
  } else if (transform.status === 'rejected_invalid_url') {
    expectedState = 'Fail';
    expectedSummary = transform.validationError || 'Invalid landing URL or iframe SRC.';
  }

  const stages: EvidenceStageRecord[] = [
    {
      stage: 'expected_url',
      label: '1. Simulated Expected Iframe SRC',
      state: expectedState,
      source: 'simulation',
      automated: false,
      summary: expectedSummary,
      observedValue: transform.outputUrl,
      restrictionNote:
        'Computed deterministically offline without network access; does not verify live browser execution.',
      updatedAt: nowIso,
    },
    {
      stage: 'observed_iframe_src',
      label: '2. Observed Browser Iframe DOM SRC',
      state: 'Not tested',
      source: 'none',
      automated: false,
      summary: 'Not yet observed in a real browser DOM. Record manually from DevTools or enable Batch 06 worker.',
      observedValue: '',
      restrictionNote:
        'Offline simulation cannot verify whether the live page installed the SDK or mutated the iframe element.',
      updatedAt: null,
    },
    {
      stage: 'iframe_network_request',
      label: '3. Observed Iframe Network Request',
      state: 'Not tested',
      source: 'none',
      automated: false,
      summary: 'Actual browser network request and redirect chain have not been verified yet.',
      observedValue: '',
      restrictionNote:
        'Same-Origin Policy blocks parent JS from reading cross-origin iframe redirects or HTTP responses.',
      updatedAt: null,
    },
    {
      stage: 'iframe_readiness',
      label: '4. Embedded Frame Readiness Signal',
      state: 'Not tested',
      source: 'none',
      automated: false,
      summary: 'No cooperative postMessage or destination readiness evidence recorded.',
      observedValue: '',
      restrictionNote:
        'HTTP 200 or iframe load does not confirm the destination form script parsed UTM parameters.',
      updatedAt: null,
    },
    {
      stage: 'final_lead_evidence',
      label: '5. Final Lead / CRM Attribution Receipt',
      state: 'Not tested',
      source: 'none',
      automated: false,
      summary: 'No matching destination form submission or CRM attribution record confirmed.',
      observedValue: '',
      restrictionNote:
        'End-to-end conversion attribution requires destination/CRM verification (Batch 08) or manual CRM check.',
      updatedAt: null,
    },
  ];

  const deviceProfile =
    SIMULATED_DEVICE_PROFILES.find((d) => d.id === input.deviceProfileId) ||
    SIMULATED_DEVICE_PROFILES[0];

  const browserRestrictions = [
    'Simulation runs offline with zero network calls and is NEVER counted in live or production analytics.',
    'Browser Same-Origin Policy prevents inspecting a cross-origin iframe DOM or internal redirect chain from parent scripts.',
    'Destination headers (CSP frame-ancestors or X-Frame-Options: DENY/SAMEORIGIN) may block iframe rendering even when the simulated URL is valid.',
    'Stages 2–5 remain "Not tested" until verified via recorded manual DevTools evidence or an optional Batch 06 browser worker.',
  ];

  return {
    transform,
    detectedParams,
    comparison,
    stages,
    overallStatus: recomputeOverallEvidenceStatus(stages),
    deviceProfile,
    devtoolsSteps: buildDevToolsInstructions({
      landingUrl: input.landingUrl,
      iframeDomId: input.iframeDomId,
      expectedIframeSrc: transform.outputUrl,
    }),
    browserRestrictions,
    countedAsLiveAnalytics: false,
  };
}

export function evaluatePreviewPermission(
  expectedIframeSrc: string,
  approvedOrigins: string[],
  currentAppOrigin?: string
): { permitted: boolean; reason: string; isLocalDemoFixture: boolean } {
  const trimmed = (expectedIframeSrc || '').trim();
  if (!trimmed) {
    return { permitted: false, reason: 'No expected iframe SRC available to preview.', isLocalDemoFixture: false };
  }
  if (/^(javascript|data|vbscript|file):/i.test(trimmed)) {
    return {
      permitted: false,
      reason: 'Preview blocked: unsafe URL scheme.',
      isLocalDemoFixture: false,
    };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { permitted: false, reason: 'Preview blocked: invalid absolute URL.', isLocalDemoFixture: false };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { permitted: false, reason: 'Preview blocked: only HTTP(S) URLs are allowed.', isLocalDemoFixture: false };
  }

  const originLower = parsed.origin.toLowerCase();
  const isLocalFixture =
    Boolean(currentAppOrigin && originLower === currentAppOrigin.toLowerCase()) &&
    parsed.pathname.startsWith('/demo-fixtures/');

  const normalizedApproved = approvedOrigins.map((o) => o.toLowerCase());
  if (isLocalFixture || normalizedApproved.includes(originLower)) {
    return {
      permitted: true,
      reason: isLocalFixture
        ? 'Local controlled demo fixture permitted for sandboxed preview.'
        : 'Destination origin is in project approved origins; external CSP/X-Frame-Options headers may still block framing.',
      isLocalDemoFixture: isLocalFixture,
    };
  }

  return {
    permitted: false,
    reason:
      'Preview disabled: destination origin is not in the project approved origins allowlist (or local /demo-fixtures/).',
    isLocalDemoFixture: false,
  };
}

export function buildJsonEvidenceExport(run: {
  id: number;
  workspace_id: number;
  project_id: number;
  project_name?: string;
  mode: string;
  overall_status: EvidenceState;
  landing_url: string;
  iframe_dom_id: string;
  original_iframe_src: string;
  expected_iframe_src: string;
  selected_keys: string[];
  device_profile: Record<string, unknown>;
  notes: string;
  stages: EvidenceStageRecord[];
  observations: Array<{
    id: number;
    stage: string;
    state: string;
    source: string;
    observed_value: string;
    notes: string;
    actor_username?: string;
    created_at: string;
  }>;
  created_at: string;
  updated_at: string;
}) {
  return {
    schema_version: '1.0.0',
    application: 'TPS-UTM-Param Expert',
    export_type: 'utm_test_run_evidence',
    counted_as_live_analytics: false,
    exported_at_utc: new Date().toISOString(),
    note: 'Single-run JSON evidence export (Batch 05). Full CSV/XLSX/PDF report exports follow in Batch 09.',
    test_run: {
      id: run.id,
      workspace_id: run.workspace_id,
      project_id: run.project_id,
      project_name: run.project_name || null,
      mode: run.mode,
      overall_status: run.overall_status,
      inputs: {
        landing_url: run.landing_url,
        iframe_dom_id: run.iframe_dom_id,
        original_iframe_src: run.original_iframe_src,
        selected_keys: run.selected_keys,
        device_profile: run.device_profile,
        notes: run.notes,
      },
      expected_iframe_src: run.expected_iframe_src,
      evidence_stages: run.stages,
      manual_observations: run.observations,
      created_at_utc: run.created_at,
      updated_at_utc: run.updated_at,
    },
  };
}
