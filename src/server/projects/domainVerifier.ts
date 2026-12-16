import dns from 'node:dns/promises';
import net from 'node:net';

export type VerificationMethod = 'dns_txt' | 'well_known_file';

export interface DomainVerificationEvidence {
  method: VerificationMethod;
  hostname: string;
  checked_at: string;
  verified: boolean;
  lookup_target: string;
  observed_values?: string[];
  http_status?: number;
  resolved_ips?: string[];
  failure_reason?: string;
}

export interface DomainVerifierAdapters {
  resolveTxt?: (hostname: string) => Promise<string[][]>;
  lookupIps?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  fetchText?: (url: string) => Promise<{ status: number; body: string }>;
}

const HOSTNAME_REGEX =
  /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

export function normalizeDomainHostname(raw: string): string | null {
  let candidate = raw.trim().toLowerCase();
  if (!candidate) return null;
  if (candidate.startsWith('http://') || candidate.startsWith('https://')) {
    try {
      candidate = new URL(candidate).hostname.toLowerCase();
    } catch {
      return null;
    }
  }
  candidate = candidate.replace(/\.+$/, '');
  if (net.isIP(candidate)) return null; // Domains must be hostnames, not raw IPs
  if (!HOSTNAME_REGEX.test(candidate)) return null;
  return candidate;
}

export function isRestrictedIpAddress(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) {
    const parts = clean.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10/8, loopback
    if (a === 169 && b === 254) return true; // link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast/reserved
    return false;
  }

  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) {
      return true;
    }
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice(7);
      if (net.isIPv4(mapped)) return isRestrictedIpAddress(mapped);
    }
    return false;
  }

  return true;
}

export function isRestrictedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal') ||
    net.isIP(lower) !== 0
  );
}

export async function verifyDomainOwnership(
  hostname: string,
  method: VerificationMethod,
  expectedToken: string,
  adapters: DomainVerifierAdapters = {}
): Promise<DomainVerificationEvidence> {
  const checkedAt = new Date().toISOString();

  if (isRestrictedHostname(hostname)) {
    return {
      method,
      hostname,
      checked_at: checkedAt,
      verified: false,
      lookup_target: hostname,
      failure_reason: 'Restricted or non-public hostname rejected by egress policy.',
    };
  }

  if (method === 'dns_txt') {
    const resolveTxt = adapters.resolveTxt ?? ((h: string) => dns.resolveTxt(h));
    const targets = [`_tps-utm-verify.${hostname}`, hostname];
    const observed: string[] = [];
    let lastErr: string | undefined;

    for (const target of targets) {
      try {
        const records = await resolveTxt(target);
        for (const chunks of records) {
          const joined = chunks.join('').trim();
          if (joined) observed.push(joined);
        }
        if (observed.some((val) => val === expectedToken || val.includes(expectedToken))) {
          return {
            method,
            hostname,
            checked_at: checkedAt,
            verified: true,
            lookup_target: target,
            observed_values: observed.slice(0, 10),
          };
        }
      } catch (err) {
        lastErr =
          err instanceof Error && 'code' in err
            ? String((err as NodeJS.ErrnoException).code)
            : 'DNS_LOOKUP_FAILED';
      }
    }

    return {
      method,
      hostname,
      checked_at: checkedAt,
      verified: false,
      lookup_target: targets[0],
      observed_values: observed.slice(0, 10),
      failure_reason:
        observed.length > 0
          ? 'DNS TXT records were retrieved, but the expected verification token was not present.'
          : `DNS TXT lookup did not return the required token (${lastErr || 'NO_MATCH'}).`,
    };
  }

  // well_known_file verification with strict SSRF & IP egress protection
  const lookupUrl = `https://${hostname}/.well-known/tps-utm-verify.txt`;
  const lookupIps =
    adapters.lookupIps ?? ((h: string) => dns.lookup(h, { all: true }));

  let resolvedIps: string[] = [];
  try {
    const records = await lookupIps(hostname);
    resolvedIps = records.map((r) => r.address);
    if (resolvedIps.length === 0) {
      return {
        method,
        hostname,
        checked_at: checkedAt,
        verified: false,
        lookup_target: lookupUrl,
        failure_reason: 'Hostname did not resolve to any IP address.',
      };
    }
    if (resolvedIps.some((ip) => isRestrictedIpAddress(ip))) {
      return {
        method,
        hostname,
        checked_at: checkedAt,
        verified: false,
        lookup_target: lookupUrl,
        resolved_ips: resolvedIps,
        failure_reason:
          'Resolved IP address falls within a blocked loopback, private, or link-local range.',
      };
    }
  } catch (err) {
    return {
      method,
      hostname,
      checked_at: checkedAt,
      verified: false,
      lookup_target: lookupUrl,
      failure_reason:
        err instanceof Error && 'code' in err
          ? `DNS resolution failed (${String((err as NodeJS.ErrnoException).code)}).`
          : 'DNS resolution failed before verification fetch.',
    };
  }

  const fetchText =
    adapters.fetchText ??
    (async (url: string) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const res = await fetch(url, {
          method: 'GET',
          redirect: 'error', // Block arbitrary redirects during ownership verification
          signal: controller.signal,
          headers: { 'User-Agent': 'TPS-UTM-Param-Expert-Verifier/1.0' },
        });
        const text = (await res.text()).slice(0, 16_384);
        return { status: res.status, body: text };
      } finally {
        clearTimeout(timeout);
      }
    });

  try {
    const { status, body } = await fetchText(lookupUrl);
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const matched = status === 200 && lines.includes(expectedToken);

    return {
      method,
      hostname,
      checked_at: checkedAt,
      verified: matched,
      lookup_target: lookupUrl,
      http_status: status,
      resolved_ips: resolvedIps,
      observed_values: lines.slice(0, 5),
      ...(matched
        ? {}
        : {
            failure_reason:
              status !== 200
                ? `Verification file returned HTTP ${status} (expected HTTP 200).`
                : 'Verification file was fetched, but the expected token was not found.',
          }),
    };
  } catch (err) {
    return {
      method,
      hostname,
      checked_at: checkedAt,
      verified: false,
      lookup_target: lookupUrl,
      resolved_ips: resolvedIps,
      failure_reason:
        err instanceof Error
          ? `Verification fetch failed: ${err.message.slice(0, 140)}`
          : 'Verification fetch failed.',
    };
  }
}
