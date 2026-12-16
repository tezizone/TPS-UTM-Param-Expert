import type { DatabaseSync } from 'node:sqlite';
import type { TrafficMode } from './ingestionService.ts';

export interface AnalyticsQueryParams {
  workspaceId: number;
  projectId?: number | null;
  trafficMode: TrafficMode;
  fromUtc: string;
  toUtc: string;
  timezone: string;
  utmSource?: string;
  utmCampaign?: string;
  deviceType?: string;
  pageHost?: string;
  eventType?: string;
}

export interface PeriodSummaryMetrics {
  total_events: number;
  total_views: number;
  unique_views: number;
  distinct_sessions: number;
  landing_opens: number;
  redirect_hits: number;
  cta_clicks: number;
  imported_ad_clicks: number;
  iframe_src_updated: number;
  iframe_loads: number;
  iframe_ready: number;
  verified_conversions: number;
  views_with_utm: number;
  views_missing_utm: number;
  unknown_device_events: number;
}

function safeRatePct(numerator: number, denominator: number): number | null {
  if (!denominator || denominator <= 0) return null;
  return Math.round((numerator / denominator) * 1000) / 10;
}

function computeDelta(current: number, previous: number): {
  current: number;
  previous: number;
  diff: number;
  pct_change: number | null;
} {
  const diff = current - previous;
  const pct_change =
    previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
  return { current, previous, diff, pct_change };
}

function buildWhereClause(
  params: AnalyticsQueryParams,
  fromUtc: string,
  toUtc: string,
  alias = ''
): { sql: string; args: Array<string | number> } {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  const clauses: string[] = [
    `${col('workspace_id')} = ?`,
    `${col('traffic_mode')} = ?`,
    `${col('occurred_at')} >= ?`,
    `${col('occurred_at')} <= ?`,
  ];
  const args: Array<string | number> = [
    params.workspaceId,
    params.trafficMode,
    fromUtc,
    toUtc,
  ];

  if (params.projectId) {
    clauses.push(`${col('project_id')} = ?`);
    args.push(params.projectId);
  }
  if (params.utmSource) {
    clauses.push(`LOWER(${col('utm_source')}) = LOWER(?)`);
    args.push(params.utmSource);
  }
  if (params.utmCampaign) {
    clauses.push(`${col('utm_campaign')} = ?`);
    args.push(params.utmCampaign);
  }
  if (params.deviceType) {
    clauses.push(`${col('device_type')} = ?`);
    args.push(params.deviceType);
  }
  if (params.pageHost) {
    clauses.push(`LOWER(${col('page_host')}) = LOWER(?)`);
    args.push(params.pageHost);
  }
  if (params.eventType) {
    clauses.push(`${col('event_type')} = ?`);
    args.push(params.eventType);
  }

  return { sql: clauses.join(' AND '), args };
}

function queryPeriodSummary(
  db: DatabaseSync,
  params: AnalyticsQueryParams,
  fromUtc: string,
  toUtc: string
): PeriodSummaryMetrics {
  const where = buildWhereClause(params, fromUtc, toUtc);

  const row = db
    .prepare(
      `SELECT
         COUNT(*) AS total_events,
         SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS total_views,
         COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id || char(31) || page_path END) AS unique_views,
         COUNT(DISTINCT session_id) AS distinct_sessions,
         SUM(CASE WHEN event_type = 'landing_open' THEN 1 ELSE 0 END) AS landing_opens,
         SUM(CASE WHEN event_type = 'redirect_hit' THEN 1 ELSE 0 END) AS redirect_hits,
         SUM(CASE WHEN event_type = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks,
         SUM(CASE WHEN event_type = 'ad_click_imported' THEN 1 ELSE 0 END) AS imported_ad_clicks,
         SUM(CASE WHEN event_type = 'iframe_src_updated' THEN 1 ELSE 0 END) AS iframe_src_updated,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         SUM(CASE WHEN event_type = 'iframe_ready' THEN 1 ELSE 0 END) AS iframe_ready,
         SUM(CASE WHEN event_type = 'conversion_verified' THEN 1 ELSE 0 END) AS verified_conversions,
         SUM(CASE WHEN event_type = 'page_view' AND utm_source != '' THEN 1 ELSE 0 END) AS views_with_utm,
         SUM(CASE WHEN event_type = 'page_view' AND utm_source = '' THEN 1 ELSE 0 END) AS views_missing_utm,
         SUM(CASE WHEN device_type = 'unknown' THEN 1 ELSE 0 END) AS unknown_device_events
       FROM analytics_events
       WHERE ${where.sql}`
    )
    .get(...where.args) as unknown as Record<string, number | null> | undefined;

  return {
    total_events: Number(row?.total_events ?? 0),
    total_views: Number(row?.total_views ?? 0),
    unique_views: Number(row?.unique_views ?? 0),
    distinct_sessions: Number(row?.distinct_sessions ?? 0),
    landing_opens: Number(row?.landing_opens ?? 0),
    redirect_hits: Number(row?.redirect_hits ?? 0),
    cta_clicks: Number(row?.cta_clicks ?? 0),
    imported_ad_clicks: Number(row?.imported_ad_clicks ?? 0),
    iframe_src_updated: Number(row?.iframe_src_updated ?? 0),
    iframe_loads: Number(row?.iframe_loads ?? 0),
    iframe_ready: Number(row?.iframe_ready ?? 0),
    verified_conversions: Number(row?.verified_conversions ?? 0),
    views_with_utm: Number(row?.views_with_utm ?? 0),
    views_missing_utm: Number(row?.views_missing_utm ?? 0),
    unknown_device_events: Number(row?.unknown_device_events ?? 0),
  };
}

function queryRollupTimeSeries(
  db: DatabaseSync,
  params: AnalyticsQueryParams,
  granularity: 'hourly' | 'daily'
): Array<{
  bucket_start_utc: string;
  views: number;
  unique_views: number;
  landing_opens: number;
  redirect_hits: number;
  cta_clicks: number;
  iframe_src_updated: number;
  iframe_loads: number;
  iframe_ready: number;
  verified_conversions: number;
}> {
  const table = granularity === 'hourly' ? 'analytics_rollups_hourly' : 'analytics_rollups_daily';
  const fromDate = new Date(params.fromUtc);
  const toDate = new Date(params.toUtc);
  if (granularity === 'hourly') {
    fromDate.setUTCMinutes(0, 0, 0);
  } else {
    fromDate.setUTCHours(0, 0, 0, 0);
  }

  const clauses: string[] = [
    'workspace_id = ?',
    'traffic_mode = ?',
    'bucket_start_utc >= ?',
    'bucket_start_utc <= ?',
  ];
  const args: Array<string | number> = [
    params.workspaceId,
    params.trafficMode,
    fromDate.toISOString(),
    toDate.toISOString(),
  ];

  if (params.projectId) {
    clauses.push('project_id = ?');
    args.push(params.projectId);
  }
  if (params.utmSource) {
    clauses.push('LOWER(utm_source) = LOWER(?)');
    args.push(params.utmSource);
  }
  if (params.utmCampaign) {
    clauses.push('utm_campaign = ?');
    args.push(params.utmCampaign);
  }
  if (params.deviceType) {
    clauses.push('device_type = ?');
    args.push(params.deviceType);
  }
  if (params.pageHost) {
    clauses.push('LOWER(landing_host) = LOWER(?)');
    args.push(params.pageHost);
  }

  const rows = db
    .prepare(
      `SELECT
         bucket_start_utc,
         SUM(views_count) AS views,
         SUM(unique_views_count) AS unique_views,
         SUM(landing_opens_count) AS landing_opens,
         SUM(redirect_hits_count) AS redirect_hits,
         SUM(cta_clicks_count) AS cta_clicks,
         SUM(iframe_updated_count) AS iframe_src_updated,
         SUM(iframe_loads_count) AS iframe_loads,
         SUM(iframe_ready_count) AS iframe_ready,
         SUM(verified_conversions_count) AS verified_conversions
       FROM ${table}
       WHERE ${clauses.join(' AND ')}
       GROUP BY bucket_start_utc
       ORDER BY bucket_start_utc ASC`
    )
    .all(...args) as unknown as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    bucket_start_utc: String(r.bucket_start_utc),
    views: Number(r.views ?? 0),
    unique_views: Number(r.unique_views ?? 0),
    landing_opens: Number(r.landing_opens ?? 0),
    redirect_hits: Number(r.redirect_hits ?? 0),
    cta_clicks: Number(r.cta_clicks ?? 0),
    iframe_src_updated: Number(r.iframe_src_updated ?? 0),
    iframe_loads: Number(r.iframe_loads ?? 0),
    iframe_ready: Number(r.iframe_ready ?? 0),
    verified_conversions: Number(r.verified_conversions ?? 0),
  }));
}

export function queryAnalyticsOverview(db: DatabaseSync, params: AnalyticsQueryParams) {
  const fromMs = Date.parse(params.fromUtc);
  const toMs = Date.parse(params.toUtc);
  const durationMs = Math.max(60_000, toMs - fromMs);
  const prevFromUtc = new Date(fromMs - durationMs).toISOString();
  const prevToUtc = new Date(fromMs - 1).toISOString();

  const current = queryPeriodSummary(db, params, params.fromUtc, params.toUtc);
  const previous = queryPeriodSummary(db, params, prevFromUtc, prevToUtc);

  const granularity: 'hourly' | 'daily' = durationMs <= 48 * 3_600_000 ? 'hourly' : 'daily';
  const timeSeries = queryRollupTimeSeries(db, params, granularity);

  // Also check if test traffic exists when viewing live mode (helpful truthful indicator)
  const testTrafficRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM analytics_events
       WHERE workspace_id = ? AND traffic_mode = 'test' AND occurred_at >= ? AND occurred_at <= ?
         ${params.projectId ? 'AND project_id = ?' : ''}`
    )
    .get(
      ...(params.projectId
        ? [params.workspaceId, params.fromUtc, params.toUtc, params.projectId]
        : [params.workspaceId, params.fromUtc, params.toUtc])
    ) as unknown as { cnt?: number } | undefined;

  return {
    scope: {
      workspace_id: params.workspaceId,
      project_id: params.projectId ?? null,
      traffic_mode: params.trafficMode,
      from_utc: params.fromUtc,
      to_utc: params.toUtc,
      timezone: params.timezone,
      granularity,
      test_events_in_range: Number(testTrafficRow?.cnt ?? 0),
    },
    views: {
      total_views: current.total_views,
      unique_views: current.unique_views,
      unique_views_definition: 'Distinct (session_id, page_path) within selected range',
      views_per_session:
        current.distinct_sessions > 0
          ? Math.round((current.total_views / current.distinct_sessions) * 100) / 100
          : null,
    },
    clicks: {
      redirect_hits: current.redirect_hits,
      cta_clicks: current.cta_clicks,
      total_first_party_clicks: current.redirect_hits + current.cta_clicks,
      imported_ad_clicks:
        current.imported_ad_clicks > 0
          ? { available: true, value: current.imported_ad_clicks, reason: null }
          : {
              available: false,
              value: null,
              reason: 'Unavailable — External ad platform integration not connected',
            },
    },
    opens: {
      landing_opens: current.landing_opens,
      iframe_src_updated: current.iframe_src_updated,
      iframe_loads: current.iframe_loads,
      iframe_loads_note: 'Iframe load evidence only; does not prove embedded form readiness.',
      iframe_verified_readiness: current.iframe_ready,
    },
    conversions: {
      verified_conversions: current.verified_conversions,
      conversion_rate_from_opens_pct: safeRatePct(
        current.verified_conversions,
        current.landing_opens
      ),
      denominator: current.landing_opens,
      denominator_label: 'landing opens',
      note: 'Verified conversions reconcile exclusively with HMAC-signed CRM webhooks or confirmed manual evidence (Batch 08). Client-side postMessage form submits remain unconfirmed until backed by destination records.',
    },
    unavailable_external_metrics: [
      {
        key: 'ad_impressions',
        label: 'Ad Impressions',
        available: false,
        value: null,
        reason: 'Unavailable — Ad platform connector not configured',
      },
      {
        key: 'email_opens',
        label: 'Email Opens',
        available: false,
        value: null,
        reason: 'Unavailable — Email provider not connected',
      },
      {
        key: 'ad_spend',
        label: 'Ad Spend & CPC',
        available: false,
        value: null,
        reason: 'Unavailable — Ad platform connector not configured',
      },
      {
        key: 'identified_users',
        label: 'Identified Users',
        available: false,
        value: null,
        reason: 'Unavailable — Minimal pseudonymous session tracking only',
      },
    ],
    funnel: [
      {
        step: 'landing_opens',
        label: 'Landing Page Opens',
        count: current.landing_opens,
        denominator: current.landing_opens,
        denominator_label: 'landing opens',
        rate_pct: current.landing_opens > 0 ? 100 : null,
      },
      {
        step: 'iframe_src_updated',
        label: 'Iframe SRC Updated',
        count: current.iframe_src_updated,
        denominator: current.landing_opens,
        denominator_label: 'landing opens',
        rate_pct: safeRatePct(current.iframe_src_updated, current.landing_opens),
      },
      {
        step: 'iframe_loaded',
        label: 'Iframe Load Evidence',
        count: current.iframe_loads,
        denominator: current.iframe_src_updated,
        denominator_label: 'iframe src updates',
        rate_pct: safeRatePct(current.iframe_loads, current.iframe_src_updated),
      },
      {
        step: 'iframe_ready',
        label: 'Verified Iframe Readiness',
        count: current.iframe_ready,
        denominator: current.iframe_loads,
        denominator_label: 'iframe loads',
        rate_pct: safeRatePct(current.iframe_ready, current.iframe_loads),
      },
      {
        step: 'conversion_verified',
        label: 'Verified Conversions',
        count: current.verified_conversions,
        denominator: current.landing_opens,
        denominator_label: 'landing opens',
        rate_pct: safeRatePct(current.verified_conversions, current.landing_opens),
      },
    ],
    coverage: {
      total_events: current.total_events,
      distinct_sessions: current.distinct_sessions,
      views_with_utm: current.views_with_utm,
      views_missing_utm: current.views_missing_utm,
      utm_coverage_pct: safeRatePct(current.views_with_utm, current.total_views),
      utm_coverage_denominator: current.total_views,
      unknown_device_events: current.unknown_device_events,
      unknown_device_pct: safeRatePct(current.unknown_device_events, current.total_events),
      unknown_device_denominator: current.total_events,
    },
    comparison: {
      previous_from_utc: prevFromUtc,
      previous_to_utc: prevToUtc,
      deltas: {
        total_views: computeDelta(current.total_views, previous.total_views),
        unique_views: computeDelta(current.unique_views, previous.unique_views),
        redirect_hits: computeDelta(current.redirect_hits, previous.redirect_hits),
        cta_clicks: computeDelta(current.cta_clicks, previous.cta_clicks),
        landing_opens: computeDelta(current.landing_opens, previous.landing_opens),
        iframe_loads: computeDelta(current.iframe_loads, previous.iframe_loads),
        iframe_ready: computeDelta(current.iframe_ready, previous.iframe_ready),
        verified_conversions: computeDelta(
          current.verified_conversions,
          previous.verified_conversions
        ),
      },
    },
    time_series: timeSeries,
  };
}

export function queryAnalyticsBreakdowns(db: DatabaseSync, params: AnalyticsQueryParams) {
  const where = buildWhereClause(params, params.fromUtc, params.toUtc);

  const sourcesRows = db
    .prepare(
      `SELECT
         CASE WHEN utm_source = '' THEN '(unattributed)' ELSE utm_source END AS utm_source,
         CASE WHEN utm_medium = '' THEN '(none)' ELSE utm_medium END AS utm_medium,
         SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS views,
         COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id || char(31) || page_path END) AS unique_views,
         SUM(CASE WHEN event_type = 'landing_open' THEN 1 ELSE 0 END) AS landing_opens,
         SUM(CASE WHEN event_type = 'redirect_hit' THEN 1 ELSE 0 END) AS redirect_hits,
         SUM(CASE WHEN event_type = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         SUM(CASE WHEN event_type = 'iframe_ready' THEN 1 ELSE 0 END) AS iframe_ready,
         SUM(CASE WHEN event_type = 'conversion_verified' THEN 1 ELSE 0 END) AS verified_conversions,
         COUNT(*) AS total_events
       FROM analytics_events
       WHERE ${where.sql}
       GROUP BY utm_source, utm_medium
       ORDER BY views DESC, redirect_hits DESC, total_events DESC
       LIMIT 50`
    )
    .all(...where.args) as unknown as Array<Record<string, unknown>>;

  const campaignsRows = db
    .prepare(
      `SELECT
         CASE WHEN utm_campaign = '' THEN '(unattributed)' ELSE utm_campaign END AS utm_campaign,
         CASE WHEN utm_source = '' THEN '(unattributed)' ELSE utm_source END AS utm_source,
         CASE WHEN utm_medium = '' THEN '(none)' ELSE utm_medium END AS utm_medium,
         SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS views,
         COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id || char(31) || page_path END) AS unique_views,
         SUM(CASE WHEN event_type = 'landing_open' THEN 1 ELSE 0 END) AS landing_opens,
         SUM(CASE WHEN event_type = 'redirect_hit' THEN 1 ELSE 0 END) AS redirect_hits,
         SUM(CASE WHEN event_type = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks,
         SUM(CASE WHEN event_type = 'iframe_src_updated' THEN 1 ELSE 0 END) AS iframe_src_updated,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         SUM(CASE WHEN event_type = 'iframe_ready' THEN 1 ELSE 0 END) AS iframe_ready,
         SUM(CASE WHEN event_type = 'conversion_verified' THEN 1 ELSE 0 END) AS verified_conversions,
         COUNT(*) AS total_events
       FROM analytics_events
       WHERE ${where.sql}
       GROUP BY utm_campaign, utm_source, utm_medium
       ORDER BY views DESC, redirect_hits DESC, total_events DESC
       LIMIT 50`
    )
    .all(...where.args) as unknown as Array<Record<string, unknown>>;

  const devicesRows = db
    .prepare(
      `SELECT
         device_type,
         browser_family,
         SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS views,
         COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id || char(31) || page_path END) AS unique_views,
         SUM(CASE WHEN event_type = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks,
         SUM(CASE WHEN event_type = 'redirect_hit' THEN 1 ELSE 0 END) AS redirect_hits,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         COUNT(*) AS total_events
       FROM analytics_events
       WHERE ${where.sql}
       GROUP BY device_type, browser_family
       ORDER BY total_events DESC
       LIMIT 30`
    )
    .all(...where.args) as unknown as Array<Record<string, unknown>>;

  const iframesRows = db
    .prepare(
      `SELECT
         CASE WHEN iframe_dom_id = '' THEN '(unspecified-id)' ELSE iframe_dom_id END AS iframe_dom_id,
         CASE WHEN iframe_origin = '' THEN '(unknown-origin)' ELSE iframe_origin END AS iframe_origin,
         SUM(CASE WHEN event_type = 'iframe_src_updated' THEN 1 ELSE 0 END) AS iframe_src_updated,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         SUM(CASE WHEN event_type = 'iframe_ready' THEN 1 ELSE 0 END) AS iframe_ready,
         SUM(CASE WHEN event_type = 'conversion_verified' THEN 1 ELSE 0 END) AS verified_conversions
       FROM analytics_events
       WHERE ${where.sql}
         AND event_type IN ('iframe_src_updated', 'iframe_loaded', 'iframe_ready', 'conversion_verified')
       GROUP BY iframe_dom_id, iframe_origin
       ORDER BY iframe_src_updated DESC, iframe_loads DESC
       LIMIT 50`
    )
    .all(...where.args) as unknown as Array<Record<string, unknown>>;

  const pagesRows = db
    .prepare(
      `SELECT
         CASE WHEN page_host = '' THEN '(unknown-host)' ELSE page_host END AS page_host,
         page_path,
         SUM(CASE WHEN event_type = 'page_view' THEN 1 ELSE 0 END) AS views,
         COUNT(DISTINCT CASE WHEN event_type = 'page_view' THEN session_id || char(31) || page_path END) AS unique_views,
         SUM(CASE WHEN event_type = 'landing_open' THEN 1 ELSE 0 END) AS landing_opens,
         SUM(CASE WHEN event_type = 'cta_click' THEN 1 ELSE 0 END) AS cta_clicks,
         SUM(CASE WHEN event_type = 'iframe_loaded' THEN 1 ELSE 0 END) AS iframe_loads,
         SUM(CASE WHEN event_type = 'conversion_verified' THEN 1 ELSE 0 END) AS verified_conversions
       FROM analytics_events
       WHERE ${where.sql}
       GROUP BY page_host, page_path
       ORDER BY views DESC, landing_opens DESC
       LIMIT 50`
    )
    .all(...where.args) as unknown as Array<Record<string, unknown>>;

  return {
    sources: sourcesRows.map((r) => ({
      utm_source: String(r.utm_source),
      utm_medium: String(r.utm_medium),
      views: Number(r.views ?? 0),
      unique_views: Number(r.unique_views ?? 0),
      landing_opens: Number(r.landing_opens ?? 0),
      redirect_hits: Number(r.redirect_hits ?? 0),
      cta_clicks: Number(r.cta_clicks ?? 0),
      iframe_loads: Number(r.iframe_loads ?? 0),
      iframe_ready: Number(r.iframe_ready ?? 0),
      verified_conversions: Number(r.verified_conversions ?? 0),
      total_events: Number(r.total_events ?? 0),
    })),
    campaigns: campaignsRows.map((r) => ({
      utm_campaign: String(r.utm_campaign),
      utm_source: String(r.utm_source),
      utm_medium: String(r.utm_medium),
      views: Number(r.views ?? 0),
      unique_views: Number(r.unique_views ?? 0),
      landing_opens: Number(r.landing_opens ?? 0),
      redirect_hits: Number(r.redirect_hits ?? 0),
      cta_clicks: Number(r.cta_clicks ?? 0),
      iframe_src_updated: Number(r.iframe_src_updated ?? 0),
      iframe_loads: Number(r.iframe_loads ?? 0),
      iframe_ready: Number(r.iframe_ready ?? 0),
      verified_conversions: Number(r.verified_conversions ?? 0),
      total_events: Number(r.total_events ?? 0),
    })),
    devices: devicesRows.map((r) => ({
      device_type: String(r.device_type),
      browser_family: String(r.browser_family),
      views: Number(r.views ?? 0),
      unique_views: Number(r.unique_views ?? 0),
      cta_clicks: Number(r.cta_clicks ?? 0),
      redirect_hits: Number(r.redirect_hits ?? 0),
      iframe_loads: Number(r.iframe_loads ?? 0),
      total_events: Number(r.total_events ?? 0),
    })),
    iframes: iframesRows.map((r) => {
      const updated = Number(r.iframe_src_updated ?? 0);
      const loads = Number(r.iframe_loads ?? 0);
      const ready = Number(r.iframe_ready ?? 0);
      return {
        iframe_dom_id: String(r.iframe_dom_id),
        iframe_origin: String(r.iframe_origin),
        iframe_src_updated: updated,
        iframe_loads: loads,
        iframe_ready: ready,
        verified_conversions: Number(r.verified_conversions ?? 0),
        load_rate_pct: safeRatePct(loads, updated),
        readiness_rate_pct: safeRatePct(ready, loads),
      };
    }),
    pages: pagesRows.map((r) => ({
      page_host: String(r.page_host),
      page_path: String(r.page_path),
      views: Number(r.views ?? 0),
      unique_views: Number(r.unique_views ?? 0),
      landing_opens: Number(r.landing_opens ?? 0),
      cta_clicks: Number(r.cta_clicks ?? 0),
      iframe_loads: Number(r.iframe_loads ?? 0),
      verified_conversions: Number(r.verified_conversions ?? 0),
    })),
  };
}

export function queryAnalyticsEventsStream(
  db: DatabaseSync,
  params: AnalyticsQueryParams & { page: number; limit: number; search?: string }
) {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit || 25)));
  const safePage = Math.max(1, Math.floor(params.page || 1));
  const offset = (safePage - 1) * safeLimit;

  const where = buildWhereClause(params, params.fromUtc, params.toUtc, 'e');
  let searchSql = '';
  const searchArgs: Array<string | number> = [];
  if (params.search && params.search.trim()) {
    const pattern = `%${params.search.trim().slice(0, 80)}%`;
    searchSql =
      ' AND (e.event_id LIKE ? OR e.page_path LIKE ? OR e.utm_source LIKE ? OR e.utm_campaign LIKE ? OR e.iframe_dom_id LIKE ?)';
    searchArgs.push(pattern, pattern, pattern, pattern, pattern);
  }

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM analytics_events e
       WHERE ${where.sql}${searchSql}`
    )
    .get(...where.args, ...searchArgs) as unknown as { total?: number } | undefined;

  const total = Number(countRow?.total ?? 0);
  const rows = db
    .prepare(
      `SELECT
         e.id, e.project_id, p.name AS project_name, e.event_id, e.traffic_mode,
         e.event_type, e.event_source, e.session_id, e.page_url, e.page_host,
         e.page_path, e.referrer_host, e.iframe_dom_id, e.iframe_origin,
         e.utm_source, e.utm_medium, e.utm_campaign, e.utm_term, e.utm_content,
         e.click_id_type, e.device_type, e.browser_family, e.consent_state,
         e.is_unique_session_page, e.payload_json, e.occurred_at, e.ingested_at
       FROM analytics_events e
       JOIN projects p ON p.id = e.project_id
       WHERE ${where.sql}${searchSql}
       ORDER BY e.occurred_at DESC, e.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...where.args, ...searchArgs, safeLimit, offset) as unknown as Array<
    Record<string, unknown>
  >;

  return {
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      total_pages: Math.max(1, Math.ceil(total / safeLimit)),
    },
    items: rows.map((r) => {
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(String(r.payload_json || '{}')) as Record<string, unknown>;
      } catch {
        payload = {};
      }
      return {
        id: Number(r.id),
        project_id: Number(r.project_id),
        project_name: String(r.project_name || ''),
        event_id: String(r.event_id),
        traffic_mode: String(r.traffic_mode),
        event_type: String(r.event_type),
        event_source: String(r.event_source),
        session_id: String(r.session_id),
        page_url: String(r.page_url),
        page_host: String(r.page_host),
        page_path: String(r.page_path),
        referrer_host: String(r.referrer_host),
        iframe_dom_id: String(r.iframe_dom_id),
        iframe_origin: String(r.iframe_origin),
        utm_source: String(r.utm_source),
        utm_medium: String(r.utm_medium),
        utm_campaign: String(r.utm_campaign),
        utm_term: String(r.utm_term),
        utm_content: String(r.utm_content),
        click_id_type: String(r.click_id_type),
        device_type: String(r.device_type),
        browser_family: String(r.browser_family),
        consent_state: String(r.consent_state),
        is_unique_session_page: Number(r.is_unique_session_page) === 1,
        payload,
        occurred_at: String(r.occurred_at),
        ingested_at: String(r.ingested_at),
      };
    }),
  };
}
