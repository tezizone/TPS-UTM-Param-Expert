import dns from 'node:dns/promises';
import net from 'node:net';
import {
  isRestrictedHostname,
  isRestrictedIpAddress,
} from '../projects/domainVerifier.ts';

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface WorkerEgressPolicy {
  approvedOrigins: string[];
  allowedTestOrigins: string[];
  isProduction: boolean;
  allowSubresourceOrigins?: string[];
}

export interface EgressCheckResult {
  allowed: boolean;
  normalizedUrl: string;
  origin: string;
  hostname: string;
  resolvedIps: string[];
  isIsolatedTestOrigin: boolean;
  blockCode?:
    | 'INVALID_URL'
    | 'UNSAFE_SCHEME'
    | 'EMBEDDED_CREDENTIALS_BLOCKED'
    | 'METADATA_OR_PRIVATE_IP_BLOCKED'
    | 'RESTRICTED_HOST_BLOCKED'
    | 'DNS_RESOLUTION_FAILED'
    | 'DNS_REBINDING_BLOCKED'
    | 'ORIGIN_NOT_APPROVED';
  reason?: string;
}

const METADATA_IPS = new Set<string>([
  '169.254.169.254',
  '169.254.170.2',
  'fd00:ec2::254',
  'metadata.google.internal',
]);

function normalizeIpv6Mapped(ip: string): string {
  const lower = ip.trim().toLowerCase();
  // Handle hex IPv4-mapped IPv6 forms like ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:1
  const hexMatch = lower.match(/(?:^|:)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hexMatch) {
    const hi = parseInt(hexMatch[1], 16);
    const lo = parseInt(hexMatch[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  const dottedMatch = lower.match(/(?:^|:)ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (dottedMatch) {
    return dottedMatch[1];
  }
  return lower;
}

export function isStrictlyRestrictedIp(rawIp: string): boolean {
  const clean = normalizeIpv6Mapped(rawIp);
  if (METADATA_IPS.has(clean)) return true;
  if (isRestrictedIpAddress(clean)) return true;
  // Also catch IPv6 loopback expanded form 0:0:0:0:0:0:0:1
  if (/^(0+:){7}0*1$/.test(clean) || /^(0+:){7}0+$/.test(clean)) return true;
  return false;
}

export function isMetadataHostOrIp(hostname: string, ips: string[] = []): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'metadata.google.internal' ||
    lower === 'metadata' ||
    lower === '169.254.169.254' ||
    lower === '169.254.170.2' ||
    lower === 'fd00:ec2::254'
  ) {
    return true;
  }
  for (const ip of ips) {
    const norm = normalizeIpv6Mapped(ip);
    if (METADATA_IPS.has(norm) || norm.startsWith('169.254.')) return true;
  }
  return false;
}

/**
 * Validates any URL (landing URL, redirect hop, iframe navigation, or subresource)
 * against strict egress rules:
 * - Only http: and https: schemes without embedded credentials
 * - Blocks loopback, private RFC1918, link-local, cloud metadata, CGNAT, ULA, IPv4-mapped IPv6
 * - Performs DNS resolution and detects DNS rebinding when previous IPs for the same host exist
 * - Enforces destination origin allowlist (verified project domains / approved iframe origins)
 * - Allows non-production isolated test-origin fixtures ONLY when explicitly listed in allowedTestOrigins
 */
export async function validateWorkerEgressUrl(
  rawUrl: string,
  policy: WorkerEgressPolicy,
  options: {
    lookupIps?: DnsLookupFn;
    previousResolvedIpsByHost?: Map<string, string[]>;
    requireOriginAllowlist?: boolean;
  } = {}
): Promise<EgressCheckResult> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return {
      allowed: false,
      normalizedUrl: '',
      origin: '',
      hostname: '',
      resolvedIps: [],
      isIsolatedTestOrigin: false,
      blockCode: 'INVALID_URL',
      reason: 'Empty URL rejected.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      allowed: false,
      normalizedUrl: trimmed,
      origin: '',
      hostname: '',
      resolvedIps: [],
      isIsolatedTestOrigin: false,
      blockCode: 'INVALID_URL',
      reason: 'Malformed URL rejected.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      normalizedUrl: parsed.toString(),
      origin: '',
      hostname: parsed.hostname,
      resolvedIps: [],
      isIsolatedTestOrigin: false,
      blockCode: 'UNSAFE_SCHEME',
      reason: `Scheme "${parsed.protocol}" is blocked; only http: and https: are permitted.`,
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      normalizedUrl: parsed.toString(),
      origin: parsed.origin.toLowerCase(),
      hostname: parsed.hostname.toLowerCase(),
      resolvedIps: [],
      isIsolatedTestOrigin: false,
      blockCode: 'EMBEDDED_CREDENTIALS_BLOCKED',
      reason: 'URLs containing embedded credentials are blocked.',
    };
  }

  const originLower = parsed.origin.toLowerCase();
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // Cloud metadata addresses are ALWAYS blocked, even in non-production test modes
  if (isMetadataHostOrIp(hostname)) {
    return {
      allowed: false,
      normalizedUrl: parsed.toString(),
      origin: originLower,
      hostname,
      resolvedIps: [hostname],
      isIsolatedTestOrigin: false,
      blockCode: 'METADATA_OR_PRIVATE_IP_BLOCKED',
      reason: `Metadata host "${hostname}" is unconditionally blocked.`,
    };
  }

  const allowedTestSet = new Set(
    policy.isProduction ? [] : policy.allowedTestOrigins.map((o) => o.toLowerCase())
  );
  const isIsolatedTestOrigin = !policy.isProduction && allowedTestSet.has(originLower);

  const approvedSet = new Set(
    [
      ...policy.approvedOrigins,
      ...(policy.allowSubresourceOrigins || []),
      ...(policy.isProduction ? [] : policy.allowedTestOrigins),
    ].map((o) => o.toLowerCase())
  );

  // If NOT an explicitly permitted non-production isolated test fixture origin, enforce full egress & DNS checks
  if (!isIsolatedTestOrigin) {
    if (net.isIP(hostname) !== 0) {
      if (isStrictlyRestrictedIp(hostname)) {
        return {
          allowed: false,
          normalizedUrl: parsed.toString(),
          origin: originLower,
          hostname,
          resolvedIps: [hostname],
          isIsolatedTestOrigin: false,
          blockCode: 'METADATA_OR_PRIVATE_IP_BLOCKED',
          reason: `Direct loopback/private/link-local IP "${hostname}" is blocked by egress policy.`,
        };
      }
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps: [hostname],
        isIsolatedTestOrigin: false,
        blockCode: 'RESTRICTED_HOST_BLOCKED',
        reason: 'Raw IP targets are blocked; use a verified project domain hostname.',
      };
    }

    if (isRestrictedHostname(hostname)) {
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps: [],
        isIsolatedTestOrigin: false,
        blockCode: 'RESTRICTED_HOST_BLOCKED',
        reason: `Restricted hostname "${hostname}" is blocked by egress policy.`,
      };
    }

    const lookupIps =
      options.lookupIps ?? ((h: string) => dns.lookup(h, { all: true }));

    let resolvedIps: string[] = [];
    try {
      const records = await lookupIps(hostname);
      resolvedIps = records.map((r) => r.address);
    } catch {
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps: [],
        isIsolatedTestOrigin: false,
        blockCode: 'DNS_RESOLUTION_FAILED',
        reason: `DNS lookup failed for "${hostname}".`,
      };
    }

    if (resolvedIps.length === 0) {
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps: [],
        isIsolatedTestOrigin: false,
        blockCode: 'DNS_RESOLUTION_FAILED',
        reason: `No DNS A/AAAA records resolved for "${hostname}".`,
      };
    }

    if (isMetadataHostOrIp(hostname, resolvedIps) || resolvedIps.some((ip) => isStrictlyRestrictedIp(ip))) {
      const hadPriorPublicIps = options.previousResolvedIpsByHost?.has(hostname) ?? false;
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps,
        isIsolatedTestOrigin: false,
        blockCode: hadPriorPublicIps ? 'DNS_REBINDING_BLOCKED' : 'METADATA_OR_PRIVATE_IP_BLOCKED',
        reason: hadPriorPublicIps
          ? `DNS rebinding detected for "${hostname}": resolved to restricted IP(s) ${resolvedIps.join(', ')}.`
          : `Hostname "${hostname}" resolved to restricted/private/metadata IP(s): ${resolvedIps.join(', ')}.`,
      };
    }

    if (options.previousResolvedIpsByHost) {
      const prev = options.previousResolvedIpsByHost.get(hostname);
      if (prev && prev.length > 0) {
        const prevSet = new Set(prev);
        const changed = resolvedIps.some((ip) => !prevSet.has(ip));
        if (changed) {
          return {
            allowed: false,
            normalizedUrl: parsed.toString(),
            origin: originLower,
            hostname,
            resolvedIps,
            isIsolatedTestOrigin: false,
            blockCode: 'DNS_REBINDING_BLOCKED',
            reason: `DNS rebinding guard: "${hostname}" changed resolved IP from [${prev.join(', ')}] to [${resolvedIps.join(', ')}] mid-run.`,
          };
        }
      } else {
        options.previousResolvedIpsByHost.set(hostname, resolvedIps);
      }
    }

    if (options.requireOriginAllowlist !== false && !approvedSet.has(originLower)) {
      return {
        allowed: false,
        normalizedUrl: parsed.toString(),
        origin: originLower,
        hostname,
        resolvedIps,
        isIsolatedTestOrigin: false,
        blockCode: 'ORIGIN_NOT_APPROVED',
        reason: `Destination origin "${originLower}" is not in the project's verified domains or approved iframe origins.`,
      };
    }

    return {
      allowed: true,
      normalizedUrl: parsed.toString(),
      origin: originLower,
      hostname,
      resolvedIps,
      isIsolatedTestOrigin: false,
    };
  }

  // Isolated non-production test fixture origin: still enforce no metadata IP & origin allowlist
  return {
    allowed: true,
    normalizedUrl: parsed.toString(),
    origin: originLower,
    hostname,
    resolvedIps: [hostname],
    isIsolatedTestOrigin: true,
  };
}

const SENSITIVE_QUERY_KEY_REGEX =
  /^(token|access_token|id_token|api_key|apikey|secret|password|passwd|auth|authorization|session|session_id|jwt|key|sig|signature|x-amz-signature|x-amz-credential)$/i;

export function redactUrlForLogs(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const key of Array.from(u.searchParams.keys())) {
      if (SENSITIVE_QUERY_KEY_REGEX.test(key)) {
        u.searchParams.set(key, '[REDACTED]');
      }
    }
    return u.toString();
  } catch {
    return redactSensitiveText(rawUrl);
  }
}

export function redactSensitiveText(raw: string, maxLen = 400): string {
  let out = String(raw || '');
  // Redact Bearer tokens and JWT-like strings
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
  out = out.replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g, '[REDACTED_JWT]');
  // Redact key=value secrets
  out = out.replace(
    /\b(api[_-]?key|token|secret|password|authorization|cookie|set-cookie)\s*[:=]\s*([^\s&;,]+)/gi,
    '$1=[REDACTED]'
  );
  // Redact email addresses
  out = out.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[REDACTED_EMAIL]');
  if (out.length > maxLen) {
    out = `${out.slice(0, maxLen)}…`;
  }
  return out;
}

export function parseFrameBlockingHeaders(
  headers: Record<string, string | undefined>,
  parentOrigin: string,
  frameOrigin: string
): { blocked: boolean; header: string | null; reason: string | null } {
  const lowerHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v === 'string') lowerHeaders[k.toLowerCase()] = v;
  }

  const csp = lowerHeaders['content-security-policy'] || '';
  if (csp) {
    const directive = csp
      .split(';')
      .map((s) => s.trim())
      .find((d) => d.toLowerCase().startsWith('frame-ancestors'));
    if (directive) {
      const tokens = directive
        .slice('frame-ancestors'.length)
        .trim()
        .split(/\s+/)
        .map((t) => t.toLowerCase())
        .filter(Boolean);

      const parentLower = parentOrigin.toLowerCase();
      const frameLower = frameOrigin.toLowerCase();

      if (tokens.includes("'none'")) {
        return {
          blocked: true,
          header: `Content-Security-Policy: ${directive}`,
          reason: "Destination sends CSP frame-ancestors 'none', blocking iframe embedding.",
        };
      }

      const permitsSelf = tokens.includes("'self'") && parentLower === frameLower;
      const permitsWildcard = tokens.includes('*');
      const permitsExactOrigin = tokens.includes(parentLower);
      const permitsScheme =
        (parentLower.startsWith('https://') && tokens.includes('https:')) ||
        (parentLower.startsWith('http://') && tokens.includes('http:'));

      if (!permitsSelf && !permitsWildcard && !permitsExactOrigin && !permitsScheme) {
        return {
          blocked: true,
          header: `Content-Security-Policy: ${directive}`,
          reason: `Destination CSP frame-ancestors does not permit parent origin ${parentOrigin}.`,
        };
      }
    }
  }

  const xfo = (lowerHeaders['x-frame-options'] || '').trim().toUpperCase();
  if (xfo === 'DENY') {
    return {
      blocked: true,
      header: 'X-Frame-Options: DENY',
      reason: 'Destination sends X-Frame-Options: DENY, blocking iframe embedding.',
    };
  }
  if (xfo === 'SAMEORIGIN' && parentOrigin.toLowerCase() !== frameOrigin.toLowerCase()) {
    return {
      blocked: true,
      header: 'X-Frame-Options: SAMEORIGIN',
      reason: `Destination sends X-Frame-Options: SAMEORIGIN while parent (${parentOrigin}) and iframe (${frameOrigin}) are cross-origin.`,
    };
  }

  return { blocked: false, header: null, reason: null };
}
