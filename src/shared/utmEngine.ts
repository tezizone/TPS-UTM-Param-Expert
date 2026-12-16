export const STANDARD_UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
] as const;

export const OPTIONAL_CLICK_ID_KEYS = [
  'gclid',
  'gbraid',
  'wbraid',
  'fbclid',
  'msclkid',
  'li_fat_id',
  'ttclid',
] as const;

export const DEFAULT_SIGNED_URL_KEYS = [
  'signature',
  'sig',
  'x-amz-signature',
  'x-amz-credential',
  'x-goog-signature',
  'hmac',
  'key-pair-id',
  'policy',
] as const;

export interface UtmParameterRules {
  includeStandardUtms: boolean;
  enabledStandardUtms?: string[];
  approvedClickIds: string[];
  customAllowlistKeys: string[];
  allowSignedUrlMutation: boolean;
  signedUrlIndicatorKeys?: string[];
}

export interface UtmTransformInput {
  landingUrl: string;
  iframeSrc: string;
  approvedOrigins?: string[];
  rules?: Partial<UtmParameterRules>;
}

export type UtmTransformStatus =
  | 'transformed'
  | 'unchanged_no_approved_keys'
  | 'skipped_signed_url'
  | 'rejected_invalid_url'
  | 'rejected_unsafe_scheme'
  | 'rejected_origin_not_approved';

export interface UtmTransformResult {
  status: UtmTransformStatus;
  outputUrl: string;
  resolvedIframeUrl: string | null;
  mutated: boolean;
  appliedParams: Record<string, string>;
  preservedParams: Array<{ key: string; value: string }>;
  skippedBlankKeys: string[];
  removedDuplicateKeys: string[];
  signedUrlIndicators: string[];
  fragmentPreserved: string;
  validationError: string | null;
}

export const DEFAULT_UTM_RULES: UtmParameterRules = {
  includeStandardUtms: true,
  enabledStandardUtms: [...STANDARD_UTM_KEYS],
  approvedClickIds: ['gclid', 'fbclid', 'msclkid', 'li_fat_id'],
  customAllowlistKeys: [],
  allowSignedUrlMutation: false,
  signedUrlIndicatorKeys: [...DEFAULT_SIGNED_URL_KEYS],
};

const SAFE_KEY_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;
const SCHEME_REGEX = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

export function normalizeAllowlistKeys(keys: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed || !SAFE_KEY_REGEX.test(trimmed)) continue;
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function normalizeOriginList(origins: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of origins) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      const origin = parsed.origin.toLowerCase();
      if (!seen.has(origin)) {
        seen.add(origin);
        out.push(origin);
      }
    } catch {
      // Skip invalid origin strings
    }
  }
  return out;
}

function decodeQueryComponent(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, '%20'));
  } catch {
    return raw;
  }
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

interface RawParamPair {
  key: string;
  lowerKey: string;
  value: string;
}

function parseRawQueryPairs(searchString: string): RawParamPair[] {
  const stripped = searchString.startsWith('?') ? searchString.slice(1) : searchString;
  if (!stripped) return [];
  const pairs: RawParamPair[] = [];

  for (const segment of stripped.split('&')) {
    if (!segment) continue;
    const eqIdx = segment.indexOf('=');
    const rawKey = eqIdx === -1 ? segment : segment.slice(0, eqIdx);
    const rawVal = eqIdx === -1 ? '' : segment.slice(eqIdx + 1);
    const key = decodeQueryComponent(rawKey);
    const value = decodeQueryComponent(rawVal);
    if (!key) continue;
    pairs.push({
      key,
      lowerKey: key.toLowerCase(),
      value,
    });
  }
  return pairs;
}

function hasExplicitUnsafeScheme(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  const match = trimmed.match(SCHEME_REGEX);
  if (!match) return false;
  const scheme = match[1].toLowerCase();
  return scheme !== 'http' && scheme !== 'https';
}

export function buildApprovedKeySet(rules?: Partial<UtmParameterRules>): Set<string> {
  const merged: UtmParameterRules = {
    ...DEFAULT_UTM_RULES,
    ...rules,
  };
  const set = new Set<string>();
  if (merged.includeStandardUtms) {
    const stdList =
      merged.enabledStandardUtms && merged.enabledStandardUtms.length > 0
        ? merged.enabledStandardUtms
        : [...STANDARD_UTM_KEYS];
    for (const k of normalizeAllowlistKeys(stdList)) {
      set.add(k);
    }
  }
  for (const k of normalizeAllowlistKeys(merged.approvedClickIds || [])) {
    set.add(k);
  }
  for (const k of normalizeAllowlistKeys(merged.customAllowlistKeys || [])) {
    set.add(k);
  }
  return set;
}

export function transformIframeUrl(input: UtmTransformInput): UtmTransformResult {
  const mergedRules: UtmParameterRules = {
    ...DEFAULT_UTM_RULES,
    ...input.rules,
  };

  const landingRaw = (input.landingUrl || '').trim();
  const iframeRaw = (input.iframeSrc || '').trim();

  const emptyResult = (
    status: UtmTransformStatus,
    outputUrl: string,
    resolvedIframeUrl: string | null,
    validationError: string | null
  ): UtmTransformResult => ({
    status,
    outputUrl,
    resolvedIframeUrl,
    mutated: false,
    appliedParams: {},
    preservedParams: [],
    skippedBlankKeys: [],
    removedDuplicateKeys: [],
    signedUrlIndicators: [],
    fragmentPreserved: '',
    validationError,
  });

  if (!landingRaw || !iframeRaw) {
    return emptyResult(
      'rejected_invalid_url',
      iframeRaw,
      null,
      'Both landing URL and iframe SRC are required.'
    );
  }

  // Reject unsafe schemes explicitly before URL construction
  if (hasExplicitUnsafeScheme(landingRaw)) {
    return emptyResult(
      'rejected_unsafe_scheme',
      iframeRaw,
      null,
      'Landing URL uses a disallowed scheme. Only HTTP(S) URLs are permitted.'
    );
  }
  if (hasExplicitUnsafeScheme(iframeRaw)) {
    return emptyResult(
      'rejected_unsafe_scheme',
      iframeRaw,
      null,
      'Iframe SRC uses a disallowed scheme. Only HTTP(S) URLs are permitted.'
    );
  }

  let landingParsed: URL;
  try {
    landingParsed = new URL(landingRaw);
  } catch {
    return emptyResult(
      'rejected_invalid_url',
      iframeRaw,
      null,
      'Landing URL is not a valid absolute HTTP(S) URL.'
    );
  }

  if (landingParsed.protocol !== 'http:' && landingParsed.protocol !== 'https:') {
    return emptyResult(
      'rejected_unsafe_scheme',
      iframeRaw,
      null,
      'Landing URL must use http:// or https://.'
    );
  }

  // Resolve relative or absolute iframe SRC against the landing URL
  let iframeParsed: URL;
  try {
    iframeParsed = new URL(iframeRaw, landingParsed);
  } catch {
    return emptyResult(
      'rejected_invalid_url',
      iframeRaw,
      null,
      'Iframe SRC could not be parsed as a valid URL.'
    );
  }

  if (iframeParsed.protocol !== 'http:' && iframeParsed.protocol !== 'https:') {
    return emptyResult(
      'rejected_unsafe_scheme',
      iframeRaw,
      null,
      'Resolved iframe SRC must use http:// or https://.'
    );
  }

  const resolvedIframeHref = iframeParsed.href;
  const fragment = iframeParsed.hash || '';

  // Validate approved destination origins if configured
  const approvedOrigins = normalizeOriginList(input.approvedOrigins || []);
  if (
    approvedOrigins.length > 0 &&
    !approvedOrigins.includes(iframeParsed.origin.toLowerCase())
  ) {
    return emptyResult(
      'rejected_origin_not_approved',
      resolvedIframeHref,
      resolvedIframeHref,
      `Destination origin "${iframeParsed.origin}" is not in the project's approved origins list.`
    );
  }

  const existingPairs = parseRawQueryPairs(iframeParsed.search);
  const incomingPairs = parseRawQueryPairs(landingParsed.search);

  // Detect signed URL indicators on destination iframe URL
  const signedIndicators = new Set(
    normalizeAllowlistKeys(
      mergedRules.signedUrlIndicatorKeys || [...DEFAULT_SIGNED_URL_KEYS]
    )
  );
  const detectedSignedKeys = Array.from(
    new Set(
      existingPairs
        .map((p) => p.lowerKey)
        .filter((k) => signedIndicators.has(k))
    )
  );

  if (detectedSignedKeys.length > 0 && !mergedRules.allowSignedUrlMutation) {
    return {
      status: 'skipped_signed_url',
      outputUrl: resolvedIframeHref,
      resolvedIframeUrl: resolvedIframeHref,
      mutated: false,
      appliedParams: {},
      preservedParams: existingPairs.map((p) => ({ key: p.key, value: p.value })),
      skippedBlankKeys: [],
      removedDuplicateKeys: [],
      signedUrlIndicators: detectedSignedKeys,
      fragmentPreserved: fragment,
      validationError:
        'Signed URL parameters detected; URL left unchanged because signed URL mutation is disabled.',
    };
  }

  const approvedKeys = buildApprovedKeySet(mergedRules);

  // Incoming first nonempty approved value wins; skip blank values; track duplicate removals
  const incomingApproved = new Map<string, string>();
  const skippedBlankSet = new Set<string>();
  const removedDupSet = new Set<string>();

  for (const pair of incomingPairs) {
    if (!approvedKeys.has(pair.lowerKey)) continue;
    if (pair.value.trim() === '') {
      skippedBlankSet.add(pair.lowerKey);
      continue;
    }
    if (incomingApproved.has(pair.lowerKey)) {
      removedDupSet.add(pair.lowerKey);
      continue;
    }
    incomingApproved.set(pair.lowerKey, pair.value);
  }

  // If no approved incoming keys exist, leave URL completely unchanged
  if (incomingApproved.size === 0) {
    return {
      status: 'unchanged_no_approved_keys',
      outputUrl: resolvedIframeHref,
      resolvedIframeUrl: resolvedIframeHref,
      mutated: false,
      appliedParams: {},
      preservedParams: existingPairs.map((p) => ({ key: p.key, value: p.value })),
      skippedBlankKeys: Array.from(skippedBlankSet),
      removedDuplicateKeys: Array.from(removedDupSet),
      signedUrlIndicators: detectedSignedKeys,
      fragmentPreserved: fragment,
      validationError: null,
    };
  }

  // Merge: preserve unrelated existing query parameters; remove existing duplicates/overrides of incoming keys
  const finalPairs: Array<{ key: string; value: string }> = [];
  const preservedParams: Array<{ key: string; value: string }> = [];

  for (const pair of existingPairs) {
    if (incomingApproved.has(pair.lowerKey)) {
      removedDupSet.add(pair.lowerKey);
      continue;
    }
    finalPairs.push({ key: pair.key, value: pair.value });
    preservedParams.push({ key: pair.key, value: pair.value });
  }

  const appliedParams: Record<string, string> = {};
  for (const [k, v] of incomingApproved.entries()) {
    finalPairs.push({ key: k, value: v });
    appliedParams[k] = v;
  }

  const serializedQuery = finalPairs
    .map((p) => `${encodeRfc3986(p.key)}=${encodeRfc3986(p.value)}`)
    .join('&');

  const baseWithoutQueryOrHash = `${iframeParsed.origin}${iframeParsed.pathname}`;
  const outputUrl = `${baseWithoutQueryOrHash}${serializedQuery ? `?${serializedQuery}` : ''}${fragment}`;

  return {
    status: 'transformed',
    outputUrl,
    resolvedIframeUrl: resolvedIframeHref,
    mutated: outputUrl !== resolvedIframeHref,
    appliedParams,
    preservedParams,
    skippedBlankKeys: Array.from(skippedBlankSet),
    removedDuplicateKeys: Array.from(removedDupSet),
    signedUrlIndicators: detectedSignedKeys,
    fragmentPreserved: fragment,
    validationError: null,
  };
}
