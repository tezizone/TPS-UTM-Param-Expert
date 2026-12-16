import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../config/env.ts';
import { redactUrlForLogs } from '../worker/egressGuard.ts';

export type AnalyticsEventType =
  | 'page_view'
  | 'landing_open'
  | 'cta_click'
  | 'redirect_hit'
  | 'iframe_src_updated'
  | 'iframe_loaded'
  | 'iframe_ready'
  | 'conversion_verified'
  | 'ad_click_imported';

export type AnalyticsEventSource = 'sdk' | 'redirect' | 'integration';
export type TrafficMode = 'live' | 'test';
export type DeviceType = 'desktop' | 'mobile' | 'tablet' | 'unknown';
export type ConsentState = 'granted' | 'denied' | 'not_required';

export const VALID_EVENT_TYPES = new Set<AnalyticsEventType>([
  'page_view',
  'landing_open',
  'cta_click',
  'redirect_hit',
  'iframe_src_updated',
  'iframe_loaded',
  'iframe_ready',
  'conversion_verified',
  'ad_click_imported',
]);

export const MAX_BATCH_EVENTS = 50;
export const MAX_INGEST_PAYLOAD_BYTES = 64 * 1024;
export const MAX_PAST_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_FUTURE_SKEW_MS = 10 * 60 * 1000;

export interface ResolvedIngestProject {
  id: number;
  workspaceId: number;
  publicIngestKey: string;
  name: string;
  primaryLandingUrl: string;
  timezone: string;
  consentRequired: boolean;
  isDemoSandbox: boolean;
  allowedOrigins: Set<string>;
  verifiedHosts: Set<string>;
  nonProdTestOrigins: Set<string>;
}

export interface IncomingRawEvent {
  event_id?: unknown;
  id?: unknown;
  event_type?: unknown;
  type?: unknown;
  event_source?: unknown;
  session_id?: unknown;
  page_url?: unknown;
  referrer?: unknown;
  referrer_host?: unknown;
  iframe_dom_id?: unknown;
  iframe_origin?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  utm_term?: unknown;
  utm_content?: unknown;
  click_id_type?: unknown;
  device_type?: unknown;
  browser_family?: unknown;
  consent_state?: unknown;
  is_test?: unknown;
  occurred_at?: unknown;
  timestamp?: unknown;
  payload?: unknown;
}

export interface IngestBatchResult {
  projectId: number;
  workspaceId: number;
  trafficMode: TrafficMode;
  accepted: number;
  deduplicated: number;
  droppedConsent: number;
  rejectedSchema: number;
  rejectionReasons: string[];
}

export interface RetentionPolicy {
  workspace_id: number;
  raw_event_retention_days: number;
  rollup_retention_days: number;
  max_events_per_minute: number;
  updated_at: string;
}

const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id'];

export class IngestionRateLimiter {
  private windows = new Map<number, Array<{ ts: number; count: number }>>();

  checkAndConsume(
    projectId: number,
    eventCount: number,
    limitPerMinute: number,
    nowMs = Date.now()
  ): { allowed: boolean; remaining: number; retryAfterSeconds: number; limit: number } {
    const windowMs = 60_000;
    const cutoff = nowMs - windowMs;
    const existing = (this.windows.get(projectId) || []).filter((e) => e.ts > cutoff);
    const used = existing.reduce((sum, e) => sum + e.count, 0);

    if (used + eventCount > limitPerMinute) {
      const oldestTs = existing[0]?.ts ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestTs + windowMs - nowMs) / 1000));
      this.windows.set(projectId, existing);
      return {
        allowed: false,
        remaining: Math.max(0, limitPerMinute - used),
        retryAfterSeconds,
        limit: limitPerMinute,
      };
    }

    existing.push({ ts: nowMs, count: eventCount });
    this.windows.set(projectId, existing);
    return {
      allowed: true,
      remaining: Math.max(0, limitPerMinute - used - eventCount),
      retryAfterSeconds: 0,
      limit: limitPerMinute,
    };
  }

  reset(): void {
    this.windows.clear();
  }
}

export function getWorkspaceRetentionPolicy(db: DatabaseSync, workspaceId: number): RetentionPolicy {
  const row = db
    .prepare(
      `SELECT workspace_id, raw_event_retention_days, rollup_retention_days, max_events_per_minute, updated_at
       FROM analytics_retention_policies
       WHERE workspace_id = ?`
    )
    .get(workspaceId) as unknown as RetentionPolicy | undefined;

  if (row) return row;
  return {
    workspace_id: workspaceId,
    raw_event_retention_days: 90,
    rollup_retention_days: 365,
    max_events_per_minute: 600,
    updated_at: new Date().toISOString(),
  };
}

export function updateWorkspaceRetentionPolicy(
  db: DatabaseSync,
  workspaceId: number,
  userId: number,
  patch: {
    raw_event_retention_days?: number;
    rollup_retention_days?: number;
    max_events_per_minute?: number;
  }
): RetentionPolicy {
  const current = getWorkspaceRetentionPolicy(db, workspaceId);
  const rawDays =
    typeof patch.raw_event_retention_days === 'number' &&
    Number.isInteger(patch.raw_event_retention_days)
      ? Math.min(730, Math.max(7, patch.raw_event_retention_days))
      : current.raw_event_retention_days;
  const rollupDays =
    typeof patch.rollup_retention_days === 'number' &&
    Number.isInteger(patch.rollup_retention_days)
      ? Math.min(1825, Math.max(30, patch.rollup_retention_days))
      : current.rollup_retention_days;
  const maxPerMin =
    typeof patch.max_events_per_minute === 'number' &&
    Number.isInteger(patch.max_events_per_minute)
      ? Math.min(10000, Math.max(60, patch.max_events_per_minute))
      : current.max_events_per_minute;

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO analytics_retention_policies (
       workspace_id, raw_event_retention_days, rollup_retention_days, max_events_per_minute, updated_by, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(workspace_id) DO UPDATE SET
       raw_event_retention_days = excluded.raw_event_retention_days,
       rollup_retention_days = excluded.rollup_retention_days,
       max_events_per_minute = excluded.max_events_per_minute,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(workspaceId, rawDays, rollupDays, maxPerMin, userId, now);

  return {
    workspace_id: workspaceId,
    raw_event_retention_days: rawDays,
    rollup_retention_days: rollupDays,
    max_events_per_minute: maxPerMin,
    updated_at: now,
  };
}

export function pruneExpiredAnalyticsData(
  db: DatabaseSync,
  workspaceId: number,
  nowMs = Date.now()
): { deletedEvents: number; deletedSessions: number; deletedHourlyRollups: number; deletedDailyRollups: number } {
  const policy = getWorkspaceRetentionPolicy(db, workspaceId);
  const rawCutoff = new Date(nowMs - policy.raw_event_retention_days * 86_400_000).toISOString();
  const rollupCutoff = new Date(nowMs - policy.rollup_retention_days * 86_400_000).toISOString();

  let deletedEvents = 0;
  let deletedSessions = 0;
  let deletedHourlyRollups = 0;
  let deletedDailyRollups = 0;

  db.exec('BEGIN');
  try {
    deletedEvents = Number(
      db
        .prepare('DELETE FROM analytics_events WHERE workspace_id = ? AND occurred_at < ?')
        .run(workspaceId, rawCutoff).changes
    );
    deletedSessions = Number(
      db
        .prepare('DELETE FROM analytics_sessions WHERE workspace_id = ? AND last_seen_at < ?')
        .run(workspaceId, rawCutoff).changes
    );
    deletedHourlyRollups = Number(
      db
        .prepare('DELETE FROM analytics_rollups_hourly WHERE workspace_id = ? AND bucket_start_utc < ?')
        .run(workspaceId, rollupCutoff).changes
    );
    deletedDailyRollups = Number(
      db
        .prepare('DELETE FROM analytics_rollups_daily WHERE workspace_id = ? AND bucket_start_utc < ?')
        .run(workspaceId, rollupCutoff).changes
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    deletedEvents,
    deletedSessions,
    deletedHourlyRollups,
    deletedDailyRollups,
  };
}

/**
 * Resolves a project by its public ingestion identifier (`public_ingest_key` or `project_id`).
 * Browser ingestion identifiers are strictly PUBLIC routing identifiers, never authentication secrets.
 */
export function resolveProjectByPublicIdentifier(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  identifier: { projectKey?: string; projectId?: number },
  requestAppOrigin?: string
): ResolvedIngestProject | null {
  let row:
    | {
        id: number;
        workspace_id: number;
        public_ingest_key: string;
        name: string;
        primary_landing_url: string;
        timezone: string;
        consent_required: number;
        is_demo_sandbox: number;
      }
    | undefined;

  if (identifier.projectKey && identifier.projectKey.trim()) {
    row = db
      .prepare(
        `SELECT p.id, p.workspace_id, p.public_ingest_key, p.name, p.primary_landing_url,
                p.timezone, p.consent_required, w.is_demo_sandbox
         FROM projects p
         JOIN workspaces w ON w.id = p.workspace_id
         WHERE p.public_ingest_key = ? AND p.status = 'active'`
      )
      .get(identifier.projectKey.trim()) as unknown as typeof row;
  } else if (
    typeof identifier.projectId === 'number' &&
    Number.isInteger(identifier.projectId) &&
    identifier.projectId > 0
  ) {
    row = db
      .prepare(
        `SELECT p.id, p.workspace_id, p.public_ingest_key, p.name, p.primary_landing_url,
                p.timezone, p.consent_required, w.is_demo_sandbox
         FROM projects p
         JOIN workspaces w ON w.id = p.workspace_id
         WHERE p.id = ? AND p.status = 'active'`
      )
      .get(identifier.projectId) as unknown as typeof row;
  }

  if (!row) return null;

  const allowedOrigins = new Set<string>();
  const verifiedHosts = new Set<string>();
  const nonProdTestOrigins = new Set<string>();

  if (row.primary_landing_url) {
    try {
      const parsed = new URL(row.primary_landing_url);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        allowedOrigins.add(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed stored URL
    }
  }

  const verifiedRows = db
    .prepare(
      "SELECT hostname FROM verified_domains WHERE project_id = ? AND workspace_id = ? AND status = 'verified'"
    )
    .all(row.id, row.workspace_id) as unknown as Array<{ hostname: string }>;
  for (const d of verifiedRows) {
    verifiedHosts.add(d.hostname.toLowerCase());
  }

  const iframeRows = db
    .prepare(
      'SELECT approved_origins_json FROM iframe_configs WHERE project_id = ? AND workspace_id = ? AND enabled = 1'
    )
    .all(row.id, row.workspace_id) as unknown as Array<{ approved_origins_json: string }>;
  for (const ifr of iframeRows) {
    try {
      const origins = JSON.parse(ifr.approved_origins_json || '[]') as string[];
      for (const o of origins) {
        if (typeof o === 'string' && /^https?:\/\//i.test(o)) {
          allowedOrigins.add(new URL(o).origin.toLowerCase());
        }
      }
    } catch {
      // Ignore malformed JSON
    }
  }

  // Non-production test origins are permitted ONLY outside production and are forced to traffic_mode = 'test'
  if (config.profile !== 'production') {
    for (const testOrigin of config.workerAllowedTestOrigins) {
      nonProdTestOrigins.add(testOrigin.toLowerCase());
    }
    if (requestAppOrigin && /^https?:\/\//i.test(requestAppOrigin)) {
      try {
        const u = new URL(requestAppOrigin);
        if (
          u.hostname === 'localhost' ||
          u.hostname === '127.0.0.1' ||
          row.is_demo_sandbox === 1
        ) {
          nonProdTestOrigins.add(u.origin.toLowerCase());
        }
      } catch {
        // Ignore
      }
    }
  }

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    publicIngestKey: row.public_ingest_key,
    name: row.name,
    primaryLandingUrl: row.primary_landing_url,
    timezone: row.timezone || 'Asia/Kolkata',
    consentRequired: row.consent_required === 1,
    isDemoSandbox: row.is_demo_sandbox === 1,
    allowedOrigins,
    verifiedHosts,
    nonProdTestOrigins,
  };
}

export function validateIngestionOrigin(
  originHeader: string | undefined,
  refererHeader: string | undefined,
  project: ResolvedIngestProject
): { allowed: boolean; resolvedOrigin: string | null; forceTestMode: boolean; reason?: string } {
  let candidateRaw = (originHeader || '').trim();
  if (!candidateRaw && refererHeader) {
    try {
      candidateRaw = new URL(refererHeader).origin;
    } catch {
      candidateRaw = '';
    }
  }

  if (!candidateRaw || candidateRaw === 'null') {
    return {
      allowed: false,
      resolvedOrigin: null,
      forceTestMode: false,
      reason: 'A valid Origin or Referer header matching an approved project domain is required.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateRaw);
  } catch {
    return {
      allowed: false,
      resolvedOrigin: null,
      forceTestMode: false,
      reason: 'Malformed Origin header.',
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      resolvedOrigin: null,
      forceTestMode: false,
      reason: 'Only http:// and https:// origins are permitted for telemetry ingestion.',
    };
  }

  const originLower = parsed.origin.toLowerCase();
  const hostLower = parsed.hostname.toLowerCase();

  if (project.allowedOrigins.has(originLower) || project.verifiedHosts.has(hostLower)) {
    return {
      allowed: true,
      resolvedOrigin: parsed.origin,
      forceTestMode: project.isDemoSandbox,
    };
  }

  if (project.nonProdTestOrigins.has(originLower)) {
    return {
      allowed: true,
      resolvedOrigin: parsed.origin,
      forceTestMode: true,
    };
  }

  return {
    allowed: false,
    resolvedOrigin: parsed.origin,
    forceTestMode: false,
    reason: `Origin ${parsed.origin} is not authorized for project "${project.name}". Add and verify the domain first.`,
  };
}

export function parseDeviceAndBrowser(userAgentRaw: string | undefined): {
  deviceType: DeviceType;
  browserFamily: string;
} {
  const ua = (userAgentRaw || '').toLowerCase();
  if (!ua) {
    return { deviceType: 'unknown', browserFamily: 'unknown' };
  }

  let deviceType: DeviceType = 'desktop';
  if (/ipad|tablet|playbook|silk|(android(?!.*mobile))/i.test(ua)) {
    deviceType = 'tablet';
  } else if (/mobi|iphone|ipod|android.*mobile|windows phone/i.test(ua)) {
    deviceType = 'mobile';
  } else if (/bot|crawler|spider|curl|node|undici/i.test(ua)) {
    deviceType = 'unknown';
  }

  let browserFamily = 'Other';
  if (ua.includes('edg/') || ua.includes('edge/')) {
    browserFamily = 'Edge';
  } else if (ua.includes('chrome/') || ua.includes('crios/')) {
    browserFamily = 'Chrome';
  } else if (ua.includes('firefox/') || ua.includes('fxios/')) {
    browserFamily = 'Firefox';
  } else if (ua.includes('safari/') && !ua.includes('chrome/')) {
    browserFamily = 'Safari';
  } else if (ua.includes('curl') || ua.includes('node') || ua.includes('undici')) {
    browserFamily = 'unknown';
  }

  return { deviceType, browserFamily };
}

function sanitizeSessionId(raw: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) {
    return `ps_${crypto.randomBytes(10).toString('hex')}`;
  }
  // Reject PII-like strings (emails or IP addresses) by hashing them into pseudonymous tokens
  if (s.includes('@') || /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || !/^[a-zA-Z0-9_-]{4,64}$/.test(s)) {
    const hash = crypto.createHash('sha256').update(s).digest('hex').slice(0, 24);
    return `ps_${hash}`;
  }
  return s;
}

function sanitizeEventId(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s || s.length < 4 || s.length > 96 || !/^[a-zA-Z0-9_.:-]+$/.test(s)) {
    return null;
  }
  return s;
}

function sanitizeShortField(raw: unknown, maxLen = 80): string {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/[\r\n\t]+/g, ' ')
    .slice(0, maxLen);
}

function mapEventType(rawType: unknown): AnalyticsEventType | null {
  const normalized = typeof rawType === 'string' ? rawType.trim().toLowerCase() : '';
  if (VALID_EVENT_TYPES.has(normalized as AnalyticsEventType)) {
    return normalized as AnalyticsEventType;
  }
  // Map Batch 04 SDK native lifecycle events to Batch 07 analytics event types
  if (normalized === 'sdk_initialized') return 'landing_open';
  if (normalized === 'iframe_transformed') return 'iframe_src_updated';
  return null;
}

function parseSafePageUrl(rawUrl: unknown, fallbackOrigin?: string | null): {
  pageUrl: string;
  pageHost: string;
  pagePath: string;
  queryUtms: Record<string, string>;
  clickIdType: string;
} {
  const queryUtms: Record<string, string> = {};
  let clickIdType = '';
  const candidate = typeof rawUrl === 'string' ? rawUrl.trim() : '';

  if (!candidate) {
    if (fallbackOrigin) {
      try {
        const u = new URL(fallbackOrigin);
        return {
          pageUrl: u.origin + '/',
          pageHost: u.hostname.toLowerCase(),
          pagePath: '/',
          queryUtms,
          clickIdType,
        };
      } catch {
        // Fallback empty
      }
    }
    return { pageUrl: '', pageHost: '', pagePath: '/', queryUtms, clickIdType };
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { pageUrl: '', pageHost: '', pagePath: '/', queryUtms, clickIdType };
    }
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
      const v = parsed.searchParams.get(key);
      if (v) queryUtms[key] = v.trim().slice(0, 80);
    }
    for (const cid of CLICK_ID_KEYS) {
      if (parsed.searchParams.get(cid)) {
        clickIdType = cid;
        break;
      }
    }
    const redacted = redactUrlForLogs(parsed.href).slice(0, 500);
    return {
      pageUrl: redacted,
      pageHost: parsed.hostname.toLowerCase(),
      pagePath: (parsed.pathname || '/').slice(0, 200),
      queryUtms,
      clickIdType,
    };
  } catch {
    return { pageUrl: '', pageHost: '', pagePath: '/', queryUtms, clickIdType };
  }
}

function sanitizePayload(raw: unknown): string {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return '{}';
  const src = raw as Record<string, unknown>;
  const allowedKeys = [
    'cta_label',
    'cta_href_host',
    'redirect_slug',
    'campaign_id',
    'promoted_from_data_src',
    'sdk_version',
    'readiness_source',
    'conversion_ref',
    'load_ms',
    'iframeId',
    'appliedKeys',
    'status',
  ];
  const out: Record<string, unknown> = {};
  for (const key of allowedKeys) {
    if (src[key] !== undefined && src[key] !== null) {
      const val = src[key];
      if (typeof val === 'string') {
        out[key] = val.slice(0, 120);
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        out[key] = val;
      } else if (Array.isArray(val)) {
        out[key] = val.slice(0, 12).map((x) => String(x).slice(0, 40));
      }
    }
  }
  const serialized = JSON.stringify(out);
  return serialized.length <= 512 ? serialized : '{}';
}

function toHourBucketUtc(isoDate: string): string {
  const d = new Date(isoDate);
  d.setUTCMinutes(0, 0, 0);
  return d.toISOString();
}

function toDayBucketUtc(isoDate: string): string {
  const d = new Date(isoDate);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

export function ingestEventBatch(
  db: DatabaseSync,
  project: ResolvedIngestProject,
  input: {
    events: IncomingRawEvent[];
    defaultSource: AnalyticsEventSource;
    forceTestMode: boolean;
    batchIsTest?: boolean;
    userAgent?: string;
    resolvedOrigin?: string | null;
    nowMs?: number;
  }
): IngestBatchResult {
  const nowMs = input.nowMs ?? Date.now();
  const ingestedAt = new Date(nowMs).toISOString();
  const uaParsed = parseDeviceAndBrowser(input.userAgent);

  let accepted = 0;
  let deduplicated = 0;
  let droppedConsent = 0;
  let rejectedSchema = 0;
  const rejectionReasons: string[] = [];
  let batchEffectiveMode: TrafficMode =
    project.isDemoSandbox || input.forceTestMode || input.batchIsTest ? 'test' : 'live';

  const insertEventStmt = db.prepare(
    `INSERT OR IGNORE INTO analytics_events (
       workspace_id, project_id, event_id, traffic_mode, event_type, event_source,
       session_id, page_url, page_host, page_path, referrer_host,
       iframe_dom_id, iframe_origin,
       utm_source, utm_medium, utm_campaign, utm_term, utm_content, click_id_type,
       device_type, browser_family, consent_state, is_unique_session_page,
       payload_json, occurred_at, ingested_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  const checkUniqueSessionPageStmt = db.prepare(
    `SELECT 1 AS found
     FROM analytics_events
     WHERE project_id = ? AND traffic_mode = ? AND event_type = 'page_view'
       AND session_id = ? AND page_path = ? AND occurred_at >= ? AND occurred_at < ?
     LIMIT 1`
  );

  const upsertSessionStmt = db.prepare(
    `INSERT INTO analytics_sessions (
       workspace_id, project_id, session_id, traffic_mode,
       first_seen_at, last_seen_at, landing_host, landing_path,
       utm_source, utm_medium, utm_campaign, utm_term, utm_content, click_id_type,
       device_type, browser_family, consent_state,
       views_count, cta_clicks_count, iframe_loads_count, iframe_ready_count, conversions_count
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, session_id, traffic_mode) DO UPDATE SET
       first_seen_at = CASE WHEN excluded.first_seen_at < analytics_sessions.first_seen_at THEN excluded.first_seen_at ELSE analytics_sessions.first_seen_at END,
       last_seen_at = CASE WHEN excluded.last_seen_at > analytics_sessions.last_seen_at THEN excluded.last_seen_at ELSE analytics_sessions.last_seen_at END,
       utm_source = CASE WHEN analytics_sessions.utm_source = '' THEN excluded.utm_source ELSE analytics_sessions.utm_source END,
       utm_medium = CASE WHEN analytics_sessions.utm_medium = '' THEN excluded.utm_medium ELSE analytics_sessions.utm_medium END,
       utm_campaign = CASE WHEN analytics_sessions.utm_campaign = '' THEN excluded.utm_campaign ELSE analytics_sessions.utm_campaign END,
       views_count = analytics_sessions.views_count + excluded.views_count,
       cta_clicks_count = analytics_sessions.cta_clicks_count + excluded.cta_clicks_count,
       iframe_loads_count = analytics_sessions.iframe_loads_count + excluded.iframe_loads_count,
       iframe_ready_count = analytics_sessions.iframe_ready_count + excluded.iframe_ready_count,
       conversions_count = analytics_sessions.conversions_count + excluded.conversions_count`
  );

  const makeRollupSql = (table: 'analytics_rollups_hourly' | 'analytics_rollups_daily') =>
    db.prepare(
      `INSERT INTO ${table} (
         bucket_start_utc, workspace_id, project_id, traffic_mode,
         utm_source, utm_medium, utm_campaign, device_type, landing_host,
         views_count, unique_views_count, landing_opens_count,
         redirect_hits_count, cta_clicks_count, imported_ad_clicks_count,
         iframe_updated_count, iframe_loads_count, iframe_ready_count, verified_conversions_count
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(bucket_start_utc, project_id, traffic_mode, utm_source, utm_medium, utm_campaign, device_type, landing_host)
       DO UPDATE SET
         views_count = ${table}.views_count + excluded.views_count,
         unique_views_count = ${table}.unique_views_count + excluded.unique_views_count,
         landing_opens_count = ${table}.landing_opens_count + excluded.landing_opens_count,
         redirect_hits_count = ${table}.redirect_hits_count + excluded.redirect_hits_count,
         cta_clicks_count = ${table}.cta_clicks_count + excluded.cta_clicks_count,
         imported_ad_clicks_count = ${table}.imported_ad_clicks_count + excluded.imported_ad_clicks_count,
         iframe_updated_count = ${table}.iframe_updated_count + excluded.iframe_updated_count,
         iframe_loads_count = ${table}.iframe_loads_count + excluded.iframe_loads_count,
         iframe_ready_count = ${table}.iframe_ready_count + excluded.iframe_ready_count,
         verified_conversions_count = ${table}.verified_conversions_count + excluded.verified_conversions_count`
    );

  const upsertHourlyStmt = makeRollupSql('analytics_rollups_hourly');
  const upsertDailyStmt = makeRollupSql('analytics_rollups_daily');

  db.exec('BEGIN');
  try {
    for (const raw of input.events) {
      if (!raw || typeof raw !== 'object') {
        rejectedSchema++;
        rejectionReasons.push('Non-object event entry skipped.');
        continue;
      }

      const eventId = sanitizeEventId(raw.event_id ?? raw.id);
      if (!eventId) {
        rejectedSchema++;
        rejectionReasons.push('Missing or malformed event_id.');
        continue;
      }

      const eventType = mapEventType(raw.event_type ?? raw.type);
      if (!eventType) {
        rejectedSchema++;
        rejectionReasons.push(`Unsupported event_type for ${eventId}.`);
        continue;
      }

      const rawSource = typeof raw.event_source === 'string' ? raw.event_source.trim().toLowerCase() : '';
      const eventSource: AnalyticsEventSource =
        rawSource === 'redirect' || rawSource === 'integration' || rawSource === 'sdk'
          ? rawSource
          : input.defaultSource;

      // Public SDK endpoint cannot spoof verified integration or redirect events
      if (input.defaultSource === 'sdk' && (eventSource !== 'sdk' || eventType === 'ad_click_imported' || eventType === 'conversion_verified')) {
        rejectedSchema++;
        rejectionReasons.push(
          `Event ${eventId}: ${eventType} requires an authorized server or integration signal, not public browser SDK ingestion.`
        );
        continue;
      }

      const rawTs = raw.occurred_at ?? raw.timestamp;
      let occurredMs = nowMs;
      if (rawTs !== undefined && rawTs !== null && String(rawTs).trim() !== '') {
        const parsedTs = Date.parse(String(rawTs));
        if (!Number.isFinite(parsedTs)) {
          rejectedSchema++;
          rejectionReasons.push(`Invalid occurred_at timestamp for ${eventId}.`);
          continue;
        }
        if (parsedTs < nowMs - MAX_PAST_WINDOW_MS || parsedTs > nowMs + MAX_FUTURE_SKEW_MS) {
          rejectedSchema++;
          rejectionReasons.push(
            `Timestamp out of allowed window [-7d, +10m] for ${eventId}.`
          );
          continue;
        }
        occurredMs = parsedTs;
      }
      const occurredAt = new Date(occurredMs).toISOString();

      // Consent policy enforcement
      const rawConsent = typeof raw.consent_state === 'string' ? raw.consent_state.trim().toLowerCase() : '';
      let consentState: ConsentState;
      if (rawConsent === 'granted' || rawConsent === 'denied' || rawConsent === 'not_required') {
        consentState = rawConsent;
      } else {
        consentState = project.consentRequired ? 'denied' : 'not_required';
      }

      if (eventSource === 'sdk' && project.consentRequired && consentState !== 'granted') {
        droppedConsent++;
        continue;
      }

      // Server-side test/live separation (demo sandbox & non-prod test origins are ALWAYS forced to 'test')
      const trafficMode: TrafficMode =
        project.isDemoSandbox || input.forceTestMode || input.batchIsTest || raw.is_test === true
          ? 'test'
          : 'live';
      if (trafficMode === 'test') batchEffectiveMode = 'test';

      const sessionId = sanitizeSessionId(raw.session_id);
      const parsedPage = parseSafePageUrl(raw.page_url, input.resolvedOrigin);

      const utmSource = sanitizeShortField(raw.utm_source || parsedPage.queryUtms.utm_source || '', 80).toLowerCase();
      const utmMedium = sanitizeShortField(raw.utm_medium || parsedPage.queryUtms.utm_medium || '', 80).toLowerCase();
      const utmCampaign = sanitizeShortField(raw.utm_campaign || parsedPage.queryUtms.utm_campaign || '', 100);
      const utmTerm = sanitizeShortField(raw.utm_term || parsedPage.queryUtms.utm_term || '', 80);
      const utmContent = sanitizeShortField(raw.utm_content || parsedPage.queryUtms.utm_content || '', 80);
      const clickIdType = sanitizeShortField(raw.click_id_type || parsedPage.clickIdType || '', 24).toLowerCase();

      let referrerHost = sanitizeShortField(raw.referrer_host || '', 120).toLowerCase();
      if (!referrerHost && typeof raw.referrer === 'string' && raw.referrer.trim()) {
        try {
          referrerHost = new URL(raw.referrer.trim()).hostname.toLowerCase();
        } catch {
          referrerHost = '';
        }
      }

      const payloadObj = raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {};
      const iframeDomId = sanitizeShortField(raw.iframe_dom_id || payloadObj.iframeId || '', 80);
      let iframeOrigin = sanitizeShortField(raw.iframe_origin || '', 160).toLowerCase();
      if (iframeOrigin && /^https?:\/\//i.test(iframeOrigin)) {
        try {
          iframeOrigin = new URL(iframeOrigin).origin.toLowerCase();
        } catch {
          iframeOrigin = '';
        }
      }

      const rawDevice = typeof raw.device_type === 'string' ? raw.device_type.trim().toLowerCase() : '';
      const deviceType: DeviceType =
        rawDevice === 'desktop' || rawDevice === 'mobile' || rawDevice === 'tablet' || rawDevice === 'unknown'
          ? rawDevice
          : uaParsed.deviceType;
      const browserFamily = sanitizeShortField(raw.browser_family || uaParsed.browserFamily || 'unknown', 40) || 'unknown';
      const payloadJson = sanitizePayload(raw.payload);

      // Unique session/page marker within the UTC day bucket (range-wide unique views are computed dynamically with COUNT(DISTINCT))
      const dayBucketStart = toDayBucketUtc(occurredAt);
      const nextDayBucket = new Date(Date.parse(dayBucketStart) + 86_400_000).toISOString();
      let isUniqueSessionPage = 0;
      if (eventType === 'page_view') {
        const alreadyViewedToday = checkUniqueSessionPageStmt.get(
          project.id,
          trafficMode,
          sessionId,
          parsedPage.pagePath,
          dayBucketStart,
          nextDayBucket
        ) as unknown as { found?: number } | undefined;
        isUniqueSessionPage = alreadyViewedToday?.found ? 0 : 1;
      }

      const insertRes = insertEventStmt.run(
        project.workspaceId,
        project.id,
        eventId,
        trafficMode,
        eventType,
        eventSource,
        sessionId,
        parsedPage.pageUrl,
        parsedPage.pageHost,
        parsedPage.pagePath,
        referrerHost,
        iframeDomId,
        iframeOrigin,
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        utmContent,
        clickIdType,
        deviceType,
        browserFamily,
        consentState,
        isUniqueSessionPage,
        payloadJson,
        occurredAt,
        ingestedAt
      );

      if (Number(insertRes.changes) === 0) {
        // Idempotent duplicate event_id — never double-count sessions or rollups
        deduplicated++;
        continue;
      }

      accepted++;

      const incViews = eventType === 'page_view' ? 1 : 0;
      const incUniqueViews = eventType === 'page_view' && isUniqueSessionPage === 1 ? 1 : 0;
      const incLandingOpens = eventType === 'landing_open' ? 1 : 0;
      const incRedirects = eventType === 'redirect_hit' ? 1 : 0;
      const incCtaClicks = eventType === 'cta_click' ? 1 : 0;
      const incImportedAdClicks = eventType === 'ad_click_imported' ? 1 : 0;
      const incIframeUpdated = eventType === 'iframe_src_updated' ? 1 : 0;
      const incIframeLoads = eventType === 'iframe_loaded' ? 1 : 0;
      const incIframeReady = eventType === 'iframe_ready' ? 1 : 0;
      const incConversions = eventType === 'conversion_verified' ? 1 : 0;

      upsertSessionStmt.run(
        project.workspaceId,
        project.id,
        sessionId,
        trafficMode,
        occurredAt,
        occurredAt,
        parsedPage.pageHost,
        parsedPage.pagePath,
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        utmContent,
        clickIdType,
        deviceType,
        browserFamily,
        consentState,
        incViews,
        incCtaClicks,
        incIframeLoads,
        incIframeReady,
        incConversions
      );

      const hourBucketStart = toHourBucketUtc(occurredAt);
      const rollupArgs = [
        project.workspaceId,
        project.id,
        trafficMode,
        utmSource,
        utmMedium,
        utmCampaign,
        deviceType,
        parsedPage.pageHost,
        incViews,
        incUniqueViews,
        incLandingOpens,
        incRedirects,
        incCtaClicks,
        incImportedAdClicks,
        incIframeUpdated,
        incIframeLoads,
        incIframeReady,
        incConversions,
      ] as const;

      upsertHourlyStmt.run(hourBucketStart, ...rollupArgs);
      upsertDailyStmt.run(dayBucketStart, ...rollupArgs);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return {
    projectId: project.id,
    workspaceId: project.workspaceId,
    trafficMode: batchEffectiveMode,
    accepted,
    deduplicated,
    droppedConsent,
    rejectedSchema,
    rejectionReasons: rejectionReasons.slice(0, 10),
  };
}

/**
 * Server-side hook called by Batch 04 managed redirects (`GET /r/:slug`)
 * to record each real redirect hit into Batch 07 analytics events & rollups.
 */
export function recordServerRedirectEvent(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    projectId: number;
    redirectHitId: number;
    redirectSlug: string;
    campaignId: number | null;
    resolvedUrl: string;
    refererHost: string;
    userAgent: string;
    isTest: boolean;
    occurredAt: string;
  }
): void {
  const project = resolveProjectByPublicIdentifier(db, config, { projectId: params.projectId });
  if (!project) return;

  const sessionHash = crypto
    .createHash('sha256')
    .update(`${params.redirectSlug}:${params.redirectHitId}:${params.occurredAt}`)
    .digest('hex')
    .slice(0, 20);

  ingestEventBatch(db, project, {
    defaultSource: 'redirect',
    forceTestMode: params.isTest || project.isDemoSandbox,
    userAgent: params.userAgent,
    events: [
      {
        event_id: `redir_${params.redirectHitId}`,
        event_type: 'redirect_hit',
        event_source: 'redirect',
        session_id: `rs_${sessionHash}`,
        page_url: params.resolvedUrl,
        referrer_host: params.refererHost,
        consent_state: 'not_required',
        is_test: params.isTest,
        occurred_at: params.occurredAt,
        payload: {
          redirect_slug: params.redirectSlug,
          campaign_id: params.campaignId,
        },
      },
    ],
  });
}
