import type { DatabaseSync } from 'node:sqlite';
import {
  queryAnalyticsBreakdowns,
  queryAnalyticsEventsStream,
  queryAnalyticsOverview,
  type AnalyticsQueryParams,
} from '../analytics/analyticsService.ts';
import type { TrafficMode } from '../analytics/ingestionService.ts';
import {
  REPORT_SCHEMA_VERSION,
  renderReportArtifact,
  type ReportColumn,
  type ReportDataset,
  type ReportFormat,
} from './exportGenerators.ts';

export type ReportType =
  | 'utm_summary'
  | 'campaign_performance'
  | 'iframe_health'
  | 'conversion_audit'
  | 'events_detail'
  | 'test_runs_history';

export interface ReportFiltersInput {
  range?: string;
  fromUtc?: string;
  toUtc?: string;
  utmSource?: string;
  utmCampaign?: string;
  deviceType?: string;
  pageHost?: string;
  eventType?: string;
  search?: string;
}

export interface ReportTypeMeta {
  id: ReportType;
  label: string;
  description: string;
  supportsTrafficModeToggle: boolean;
  defaultColumns: string[];
}

export const REPORT_TYPES: readonly ReportTypeMeta[] = [
  {
    id: 'utm_summary',
    label: 'UTM Source & Medium Summary',
    description:
      'Attribution performance grouped by utm_source and utm_medium with views, clicks, iframe readiness, and verified conversions.',
    supportsTrafficModeToggle: true,
    defaultColumns: [
      'utm_source',
      'utm_medium',
      'views',
      'unique_views',
      'landing_opens',
      'redirect_hits',
      'cta_clicks',
      'iframe_loads',
      'iframe_ready',
      'verified_conversions',
      'conversion_rate_pct',
      'total_events',
    ],
  },
  {
    id: 'campaign_performance',
    label: 'Campaign Attribution Performance',
    description:
      'Campaign-level breakdown reconciling directly with Analytics rollups and verified CRM conversions.',
    supportsTrafficModeToggle: true,
    defaultColumns: [
      'utm_campaign',
      'utm_source',
      'utm_medium',
      'views',
      'unique_views',
      'landing_opens',
      'redirect_hits',
      'cta_clicks',
      'iframe_src_updated',
      'iframe_loads',
      'iframe_ready',
      'verified_conversions',
      'total_events',
    ],
  },
  {
    id: 'iframe_health',
    label: 'Iframe Readiness & Load Health',
    description:
      'Monitors iframe_src_updated vs iframe_loaded vs verified postMessage iframe_ready rates per DOM ID and origin.',
    supportsTrafficModeToggle: true,
    defaultColumns: [
      'iframe_dom_id',
      'iframe_origin',
      'iframe_src_updated',
      'iframe_loads',
      'iframe_ready',
      'load_rate_pct',
      'readiness_rate_pct',
      'verified_conversions',
    ],
  },
  {
    id: 'conversion_audit',
    label: 'Conversion Verification Audit',
    description:
      'Audits conversion correlation chains separating confirmed CRM webhooks from unconfirmed client submits (zero PII).',
    supportsTrafficModeToggle: true,
    defaultColumns: [
      'correlation_id',
      'project_name',
      'traffic_mode',
      'chain_status',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'click_id_type',
      'iframe_dom_id',
      'client_submit_local',
      'crm_confirmed_local',
      'updated_at_local',
    ],
  },
  {
    id: 'events_detail',
    label: 'Telemetry Event Stream (PII-Free)',
    description:
      'Detailed pseudonymous event ledger projected in workspace/project display timezone with UTC timestamps preserved.',
    supportsTrafficModeToggle: true,
    defaultColumns: [
      'occurred_at_local',
      'occurred_at_utc',
      'project_name',
      'traffic_mode',
      'event_type',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'page_host',
      'page_path',
      'iframe_dom_id',
      'device_type',
      'session_id',
    ],
  },
  {
    id: 'test_runs_history',
    label: 'UTM Tester & Diagnostics History',
    description:
      'Historical record of UTM Tester simulations, manual DevTools checks, and browser worker runs (always isolated as test traffic).',
    supportsTrafficModeToggle: false,
    defaultColumns: [
      'run_id',
      'project_name',
      'mode',
      'overall_status',
      'landing_url',
      'iframe_dom_id',
      'created_at_local',
      'created_at_utc',
      'notes',
    ],
  },
] as const;

export const VALID_REPORT_TYPES = new Set<ReportType>(REPORT_TYPES.map((r) => r.id));
export const VALID_REPORT_FORMATS = new Set<ReportFormat>(['csv', 'xlsx', 'pdf', 'json']);

export function isValidTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

export function formatTimestampInZone(isoUtc: string | null | undefined, timezone: string): string {
  if (!isoUtc) return '';
  const ts = Date.parse(isoUtc);
  if (!Number.isFinite(ts)) return '';
  const safeTz = isValidTimezone(timezone) ? timezone : 'Asia/Kolkata';
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: safeTz,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString();
  }
}

export function resolveDateRange(filters: ReportFiltersInput): {
  range: string;
  fromUtc: string;
  toUtc: string;
} {
  const now = Date.now();
  const range = (filters.range || '7d').trim().toLowerCase();
  const parsedTo =
    filters.toUtc && Number.isFinite(Date.parse(filters.toUtc)) ? Date.parse(filters.toUtc) : now;

  let parsedFrom: number;
  if (filters.fromUtc && Number.isFinite(Date.parse(filters.fromUtc))) {
    parsedFrom = Date.parse(filters.fromUtc);
  } else {
    const presetDays: Record<string, number> = {
      '24h': 1,
      '1d': 1,
      '7d': 7,
      '14d': 14,
      '30d': 30,
      '90d': 90,
    };
    const days = presetDays[range] ?? 7;
    parsedFrom = parsedTo - days * 86_400_000;
  }

  if (parsedFrom >= parsedTo) {
    parsedFrom = parsedTo - 86_400_000;
  }

  return {
    range,
    fromUtc: new Date(parsedFrom).toISOString(),
    toUtc: new Date(parsedTo).toISOString(),
  };
}

function safeRatePct(num: number, den: number): number | null {
  if (!den || den <= 0) return null;
  return Math.round((num / den) * 1000) / 10;
}

export function sanitizeReportFilename(baseName: string, extension: string): string {
  const slug = baseName
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  const safeSlug = slug || 'tps_report';
  const safeExt = extension.toLowerCase().replace(/[^a-z0-9]/g, '');
  return `${safeSlug}.${safeExt}`;
}

export function buildReportDataset(
  db: DatabaseSync,
  params: {
    workspaceId: number;
    projectId?: number | null;
    reportType: ReportType;
    reportTitle?: string;
    trafficMode: TrafficMode;
    filters: ReportFiltersInput;
    timezoneOverride?: string;
    selectedColumns?: string[];
    maxRows?: number;
  }
): {
  dataset: ReportDataset;
  totalRows: number;
  truncated: boolean;
  resolvedTimezone: string;
} {
  const ws = db
    .prepare('SELECT id, name, timezone FROM workspaces WHERE id = ?')
    .get(params.workspaceId) as unknown as
    | { id: number; name: string; timezone: string }
    | undefined;

  if (!ws) {
    throw new Error('Workspace not found');
  }

  let projectName = 'All Workspace Projects';
  let timezone = ws.timezone || 'Asia/Kolkata';

  if (params.projectId) {
    const project = db
      .prepare('SELECT id, workspace_id, name, timezone FROM projects WHERE id = ?')
      .get(params.projectId) as unknown as
      | { id: number; workspace_id: number; name: string; timezone: string }
      | undefined;

    if (!project || project.workspace_id !== params.workspaceId) {
      throw new Error('Project does not belong to workspace');
    }
    projectName = project.name;
    if (project.timezone) {
      timezone = project.timezone;
    }
  }

  if (params.timezoneOverride && isValidTimezone(params.timezoneOverride)) {
    timezone = params.timezoneOverride;
  }

  const { fromUtc, toUtc } = resolveDateRange(params.filters);
  const nowIso = new Date().toISOString();
  const generatedAtLocal = formatTimestampInZone(nowIso, timezone);

  // test_runs_history strictly represents non-live diagnostic runs
  const effectiveTrafficMode: TrafficMode =
    params.reportType === 'test_runs_history' ? 'test' : params.trafficMode;

  const analyticsParams: AnalyticsQueryParams = {
    workspaceId: params.workspaceId,
    projectId: params.projectId ?? null,
    trafficMode: effectiveTrafficMode,
    fromUtc,
    toUtc,
    timezone,
    utmSource: params.filters.utmSource?.trim() || undefined,
    utmCampaign: params.filters.utmCampaign?.trim() || undefined,
    deviceType: params.filters.deviceType?.trim() || undefined,
    pageHost: params.filters.pageHost?.trim() || undefined,
    eventType: params.filters.eventType?.trim() || undefined,
  };

  const rowCap = Math.min(10_000, Math.max(1, params.maxRows ?? 5000));
  const typeMeta = REPORT_TYPES.find((r) => r.id === params.reportType)!;
  const reportTitle = params.reportTitle?.trim() || typeMeta.label;

  let allColumns: ReportColumn[] = [];
  let rows: Array<Record<string, string | number | null>> = [];
  let totalRows = 0;
  let summary: Record<string, string | number | null> = {};

  if (params.reportType === 'utm_summary') {
    const overview = queryAnalyticsOverview(db, analyticsParams);
    const breakdowns = queryAnalyticsBreakdowns(db, analyticsParams);
    allColumns = [
      { key: 'utm_source', label: 'UTM Source', type: 'string' },
      { key: 'utm_medium', label: 'UTM Medium', type: 'string' },
      { key: 'views', label: 'Total Views', type: 'number' },
      { key: 'unique_views', label: 'Unique Views', type: 'number' },
      { key: 'landing_opens', label: 'Landing Opens', type: 'number' },
      { key: 'redirect_hits', label: 'Redirect Hits', type: 'number' },
      { key: 'cta_clicks', label: 'CTA Clicks', type: 'number' },
      { key: 'iframe_loads', label: 'Iframe Loads', type: 'number' },
      { key: 'iframe_ready', label: 'Iframe Ready', type: 'number' },
      { key: 'verified_conversions', label: 'Verified Conversions', type: 'number' },
      { key: 'conversion_rate_pct', label: 'Conv. Rate (%)', type: 'percentage' },
      { key: 'total_events', label: 'Total Events', type: 'number' },
    ];
    rows = breakdowns.sources.map((s) => ({
      utm_source: s.utm_source,
      utm_medium: s.utm_medium,
      views: s.views,
      unique_views: s.unique_views,
      landing_opens: s.landing_opens,
      redirect_hits: s.redirect_hits,
      cta_clicks: s.cta_clicks,
      iframe_loads: s.iframe_loads,
      iframe_ready: s.iframe_ready,
      verified_conversions: s.verified_conversions,
      conversion_rate_pct: safeRatePct(s.verified_conversions, s.landing_opens),
      total_events: s.total_events,
    }));
    totalRows = rows.length;
    summary = {
      total_views: overview.views.total_views,
      unique_views: overview.views.unique_views,
      landing_opens: overview.opens.landing_opens,
      first_party_clicks: overview.clicks.total_first_party_clicks,
      iframe_verified_readiness: overview.opens.iframe_verified_readiness,
      verified_conversions: overview.conversions.verified_conversions,
      utm_coverage_pct: overview.coverage.utm_coverage_pct,
    };
  } else if (params.reportType === 'campaign_performance') {
    const overview = queryAnalyticsOverview(db, analyticsParams);
    const breakdowns = queryAnalyticsBreakdowns(db, analyticsParams);
    allColumns = [
      { key: 'utm_campaign', label: 'UTM Campaign', type: 'string' },
      { key: 'utm_source', label: 'UTM Source', type: 'string' },
      { key: 'utm_medium', label: 'UTM Medium', type: 'string' },
      { key: 'views', label: 'Views', type: 'number' },
      { key: 'unique_views', label: 'Unique Views', type: 'number' },
      { key: 'landing_opens', label: 'Landing Opens', type: 'number' },
      { key: 'redirect_hits', label: 'Redirect Hits', type: 'number' },
      { key: 'cta_clicks', label: 'CTA Clicks', type: 'number' },
      { key: 'iframe_src_updated', label: 'Iframe Updated', type: 'number' },
      { key: 'iframe_loads', label: 'Iframe Loads', type: 'number' },
      { key: 'iframe_ready', label: 'Iframe Ready', type: 'number' },
      { key: 'verified_conversions', label: 'Verified Conversions', type: 'number' },
      { key: 'total_events', label: 'Total Events', type: 'number' },
    ];
    rows = breakdowns.campaigns.map((c) => ({
      utm_campaign: c.utm_campaign,
      utm_source: c.utm_source,
      utm_medium: c.utm_medium,
      views: c.views,
      unique_views: c.unique_views,
      landing_opens: c.landing_opens,
      redirect_hits: c.redirect_hits,
      cta_clicks: c.cta_clicks,
      iframe_src_updated: c.iframe_src_updated,
      iframe_loads: c.iframe_loads,
      iframe_ready: c.iframe_ready,
      verified_conversions: c.verified_conversions,
      total_events: c.total_events,
    }));
    totalRows = rows.length;
    summary = {
      campaigns_count: rows.length,
      total_views: overview.views.total_views,
      landing_opens: overview.opens.landing_opens,
      verified_conversions: overview.conversions.verified_conversions,
      conversion_rate_from_opens_pct: overview.conversions.conversion_rate_from_opens_pct,
    };
  } else if (params.reportType === 'iframe_health') {
    const overview = queryAnalyticsOverview(db, analyticsParams);
    const breakdowns = queryAnalyticsBreakdowns(db, analyticsParams);
    allColumns = [
      { key: 'iframe_dom_id', label: 'Iframe DOM ID', type: 'string' },
      { key: 'iframe_origin', label: 'Iframe Origin', type: 'string' },
      { key: 'iframe_src_updated', label: 'SRC Updated', type: 'number' },
      { key: 'iframe_loads', label: 'Iframe Loads', type: 'number' },
      { key: 'iframe_ready', label: 'Verified Ready', type: 'number' },
      { key: 'load_rate_pct', label: 'Load Rate (%)', type: 'percentage' },
      { key: 'readiness_rate_pct', label: 'Readiness Rate (%)', type: 'percentage' },
      { key: 'verified_conversions', label: 'Verified Conversions', type: 'number' },
    ];
    rows = breakdowns.iframes.map((f) => ({
      iframe_dom_id: f.iframe_dom_id,
      iframe_origin: f.iframe_origin,
      iframe_src_updated: f.iframe_src_updated,
      iframe_loads: f.iframe_loads,
      iframe_ready: f.iframe_ready,
      load_rate_pct: f.load_rate_pct,
      readiness_rate_pct: f.readiness_rate_pct,
      verified_conversions: f.verified_conversions,
    }));
    totalRows = rows.length;
    summary = {
      iframe_targets: rows.length,
      iframe_src_updated: overview.opens.iframe_src_updated,
      iframe_loads: overview.opens.iframe_loads,
      iframe_verified_readiness: overview.opens.iframe_verified_readiness,
      verified_conversions: overview.conversions.verified_conversions,
    };
  } else if (params.reportType === 'conversion_audit') {
    allColumns = [
      { key: 'correlation_id', label: 'Correlation ID', type: 'string' },
      { key: 'project_name', label: 'Project', type: 'string' },
      { key: 'traffic_mode', label: 'Traffic Mode', type: 'string' },
      { key: 'chain_status', label: 'Verification State', type: 'string' },
      { key: 'utm_source', label: 'UTM Source', type: 'string' },
      { key: 'utm_medium', label: 'UTM Medium', type: 'string' },
      { key: 'utm_campaign', label: 'UTM Campaign', type: 'string' },
      { key: 'click_id_type', label: 'Click ID Type', type: 'string' },
      { key: 'iframe_dom_id', label: 'Iframe ID', type: 'string' },
      { key: 'client_submit_local', label: 'Client Submit (Local)', type: 'datetime' },
      { key: 'crm_confirmed_local', label: 'CRM Confirmed (Local)', type: 'datetime' },
      { key: 'updated_at_local', label: 'Last Updated (Local)', type: 'datetime' },
    ];

    const clauses = [
      'c.workspace_id = ?',
      'c.traffic_mode = ?',
      'c.updated_at >= ?',
      'c.updated_at <= ?',
    ];
    const args: Array<string | number> = [
      params.workspaceId,
      effectiveTrafficMode,
      fromUtc,
      toUtc,
    ];
    if (params.projectId) {
      clauses.push('c.project_id = ?');
      args.push(params.projectId);
    }
    if (params.filters.utmSource?.trim()) {
      clauses.push('LOWER(c.utm_source) = LOWER(?)');
      args.push(params.filters.utmSource.trim());
    }
    if (params.filters.utmCampaign?.trim()) {
      clauses.push('c.utm_campaign = ?');
      args.push(params.filters.utmCampaign.trim());
    }

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS total FROM conversion_correlations c WHERE ${clauses.join(' AND ')}`)
      .get(...args) as unknown as { total?: number } | undefined;
    totalRows = Number(totalRow?.total ?? 0);

    const statusSummaryRows = db
      .prepare(
        `SELECT c.chain_status, COUNT(*) AS cnt
         FROM conversion_correlations c
         WHERE ${clauses.join(' AND ')}
         GROUP BY c.chain_status`
      )
      .all(...args) as unknown as Array<{ chain_status: string; cnt: number }>;

    const countsByStatus: Record<string, number> = {
      confirmed_chain: 0,
      confirmed_crm_only: 0,
      client_submit_only_unconfirmed: 0,
      missing_evidence: 0,
    };
    for (const r of statusSummaryRows) {
      countsByStatus[r.chain_status] = Number(r.cnt ?? 0);
    }

    const dbRows = db
      .prepare(
        `SELECT c.correlation_id, p.name AS project_name, c.traffic_mode, c.chain_status,
                c.utm_source, c.utm_medium, c.utm_campaign, c.click_id_type,
                c.iframe_dom_id, c.client_submit_at, c.crm_confirmed_at, c.updated_at
         FROM conversion_correlations c
         JOIN projects p ON p.id = c.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY c.updated_at DESC, c.id DESC
         LIMIT ?`
      )
      .all(...args, rowCap) as unknown as Array<Record<string, unknown>>;

    rows = dbRows.map((r) => ({
      correlation_id: String(r.correlation_id),
      project_name: String(r.project_name || ''),
      traffic_mode: String(r.traffic_mode),
      chain_status: String(r.chain_status),
      utm_source: String(r.utm_source || '(unattributed)'),
      utm_medium: String(r.utm_medium || '(none)'),
      utm_campaign: String(r.utm_campaign || '(unattributed)'),
      click_id_type: String(r.click_id_type || ''),
      iframe_dom_id: String(r.iframe_dom_id || ''),
      client_submit_local: formatTimestampInZone(
        r.client_submit_at ? String(r.client_submit_at) : null,
        timezone
      ),
      crm_confirmed_local: formatTimestampInZone(
        r.crm_confirmed_at ? String(r.crm_confirmed_at) : null,
        timezone
      ),
      updated_at_local: formatTimestampInZone(String(r.updated_at), timezone),
    }));

    summary = {
      total_correlations: totalRows,
      confirmed_chain: countsByStatus.confirmed_chain,
      confirmed_crm_only: countsByStatus.confirmed_crm_only,
      client_submit_only_unconfirmed: countsByStatus.client_submit_only_unconfirmed,
      missing_evidence: countsByStatus.missing_evidence,
      pii_included: 'none',
    };
  } else if (params.reportType === 'events_detail') {
    allColumns = [
      { key: 'occurred_at_local', label: 'Occurred (Local)', type: 'datetime' },
      { key: 'occurred_at_utc', label: 'Occurred (UTC)', type: 'datetime' },
      { key: 'project_name', label: 'Project', type: 'string' },
      { key: 'traffic_mode', label: 'Traffic Mode', type: 'string' },
      { key: 'event_type', label: 'Event Type', type: 'string' },
      { key: 'utm_source', label: 'UTM Source', type: 'string' },
      { key: 'utm_medium', label: 'UTM Medium', type: 'string' },
      { key: 'utm_campaign', label: 'UTM Campaign', type: 'string' },
      { key: 'page_host', label: 'Page Host', type: 'string' },
      { key: 'page_path', label: 'Page Path', type: 'string' },
      { key: 'iframe_dom_id', label: 'Iframe ID', type: 'string' },
      { key: 'device_type', label: 'Device', type: 'string' },
      { key: 'session_id', label: 'Session ID', type: 'string' },
    ];

    // Query direct SQL when rowCap > 100 so full CSV/XLSX/JSON exports are not truncated at 100
    if (rowCap <= 100) {
      const stream = queryAnalyticsEventsStream(db, {
        ...analyticsParams,
        page: 1,
        limit: rowCap,
        search: params.filters.search,
      });
      totalRows = stream.pagination.total;
      rows = stream.items.map((item) => ({
        occurred_at_local: formatTimestampInZone(item.occurred_at, timezone),
        occurred_at_utc: item.occurred_at,
        project_name: item.project_name,
        traffic_mode: item.traffic_mode,
        event_type: item.event_type,
        utm_source: item.utm_source || '(unattributed)',
        utm_medium: item.utm_medium || '(none)',
        utm_campaign: item.utm_campaign || '(unattributed)',
        page_host: item.page_host,
        page_path: item.page_path,
        iframe_dom_id: item.iframe_dom_id,
        device_type: item.device_type,
        session_id: item.session_id,
      }));
    } else {
      const clauses = [
        'e.workspace_id = ?',
        'e.traffic_mode = ?',
        'e.occurred_at >= ?',
        'e.occurred_at <= ?',
      ];
      const args: Array<string | number> = [
        params.workspaceId,
        effectiveTrafficMode,
        fromUtc,
        toUtc,
      ];
      if (params.projectId) {
        clauses.push('e.project_id = ?');
        args.push(params.projectId);
      }
      if (analyticsParams.utmSource) {
        clauses.push('LOWER(e.utm_source) = LOWER(?)');
        args.push(analyticsParams.utmSource);
      }
      if (analyticsParams.utmCampaign) {
        clauses.push('e.utm_campaign = ?');
        args.push(analyticsParams.utmCampaign);
      }
      if (analyticsParams.eventType) {
        clauses.push('e.event_type = ?');
        args.push(analyticsParams.eventType);
      }
      if (params.filters.search?.trim()) {
        const pattern = `%${params.filters.search.trim().slice(0, 80)}%`;
        clauses.push(
          '(e.event_id LIKE ? OR e.page_path LIKE ? OR e.utm_source LIKE ? OR e.utm_campaign LIKE ? OR e.iframe_dom_id LIKE ?)'
        );
        args.push(pattern, pattern, pattern, pattern, pattern);
      }

      const countRow = db
        .prepare(`SELECT COUNT(*) AS total FROM analytics_events e WHERE ${clauses.join(' AND ')}`)
        .get(...args) as unknown as { total?: number } | undefined;
      totalRows = Number(countRow?.total ?? 0);

      const dbRows = db
        .prepare(
          `SELECT e.occurred_at, p.name AS project_name, e.traffic_mode, e.event_type,
                  e.utm_source, e.utm_medium, e.utm_campaign, e.page_host, e.page_path,
                  e.iframe_dom_id, e.device_type, e.session_id
           FROM analytics_events e
           JOIN projects p ON p.id = e.project_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY e.occurred_at DESC, e.id DESC
           LIMIT ?`
        )
        .all(...args, rowCap) as unknown as Array<Record<string, unknown>>;

      rows = dbRows.map((r) => ({
        occurred_at_local: formatTimestampInZone(String(r.occurred_at), timezone),
        occurred_at_utc: String(r.occurred_at),
        project_name: String(r.project_name || ''),
        traffic_mode: String(r.traffic_mode),
        event_type: String(r.event_type),
        utm_source: String(r.utm_source || '(unattributed)'),
        utm_medium: String(r.utm_medium || '(none)'),
        utm_campaign: String(r.utm_campaign || '(unattributed)'),
        page_host: String(r.page_host || ''),
        page_path: String(r.page_path || ''),
        iframe_dom_id: String(r.iframe_dom_id || ''),
        device_type: String(r.device_type || 'unknown'),
        session_id: String(r.session_id || ''),
      }));
    }

    summary = {
      matching_events_total: totalRows,
      exported_rows: rows.length,
      traffic_mode: effectiveTrafficMode,
      pii_redacted: 'strict_zero_pii',
    };
  } else {
    // test_runs_history
    allColumns = [
      { key: 'run_id', label: 'Run ID', type: 'number' },
      { key: 'project_name', label: 'Project', type: 'string' },
      { key: 'mode', label: 'Run Mode', type: 'string' },
      { key: 'overall_status', label: 'Status', type: 'string' },
      { key: 'landing_url', label: 'Landing URL', type: 'string' },
      { key: 'iframe_dom_id', label: 'Iframe ID', type: 'string' },
      { key: 'created_at_local', label: 'Executed (Local)', type: 'datetime' },
      { key: 'created_at_utc', label: 'Executed (UTC)', type: 'datetime' },
      { key: 'notes', label: 'Notes', type: 'string' },
    ];

    const clauses = [
      't.workspace_id = ?',
      't.is_live_analytics = 0',
      't.created_at >= ?',
      't.created_at <= ?',
    ];
    const args: Array<string | number> = [params.workspaceId, fromUtc, toUtc];
    if (params.projectId) {
      clauses.push('t.project_id = ?');
      args.push(params.projectId);
    }

    const countRow = db
      .prepare(`SELECT COUNT(*) AS total FROM test_runs t WHERE ${clauses.join(' AND ')}`)
      .get(...args) as unknown as { total?: number } | undefined;
    totalRows = Number(countRow?.total ?? 0);

    const dbRows = db
      .prepare(
        `SELECT t.id, p.name AS project_name, t.mode, t.overall_status,
                t.landing_url, t.iframe_dom_id, t.notes, t.created_at
         FROM test_runs t
         JOIN projects p ON p.id = t.project_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY t.created_at DESC, t.id DESC
         LIMIT ?`
      )
      .all(...args, rowCap) as unknown as Array<Record<string, unknown>>;

    rows = dbRows.map((r) => ({
      run_id: Number(r.id),
      project_name: String(r.project_name || ''),
      mode: String(r.mode),
      overall_status: String(r.overall_status),
      landing_url: String(r.landing_url || ''),
      iframe_dom_id: String(r.iframe_dom_id || ''),
      created_at_local: formatTimestampInZone(String(r.created_at), timezone),
      created_at_utc: String(r.created_at),
      notes: String(r.notes || ''),
    }));

    const passCount = rows.filter((r) => r.overall_status === 'Pass').length;
    const failCount = rows.filter((r) => r.overall_status === 'Fail').length;
    summary = {
      total_test_runs: totalRows,
      passed_runs: passCount,
      failed_runs: failCount,
      test_data_excluded_from_live: 'yes',
    };
  }

  // Apply explicit column projection if caller provided valid column keys
  let columns = allColumns;
  if (params.selectedColumns && params.selectedColumns.length > 0) {
    const requestedSet = new Set(params.selectedColumns);
    const filtered = allColumns.filter((c) => requestedSet.has(c.key));
    if (filtered.length > 0) {
      columns = filtered;
    }
  }

  const slicedRows = rows.slice(0, rowCap);

  const dataset: ReportDataset = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportTitle,
    reportType: params.reportType,
    workspaceName: ws.name,
    projectName,
    trafficMode: effectiveTrafficMode,
    timezone,
    fromUtc,
    toUtc,
    generatedAtUtc: nowIso,
    generatedAtLocal,
    summary,
    columns,
    rows: slicedRows,
  };

  return {
    dataset,
    totalRows,
    truncated: totalRows > slicedRows.length,
    resolvedTimezone: timezone,
  };
}

// =====================================================================
// SAVED REPORT DEFINITIONS CRUD
// =====================================================================

export interface ReportDefinitionRow {
  id: number;
  workspace_id: number;
  project_id: number | null;
  project_name: string | null;
  name: string;
  report_type: ReportType;
  traffic_mode: TrafficMode;
  filters: ReportFiltersInput;
  columns: string[];
  default_format: ReportFormat;
  last_exported_at: string | null;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

function mapReportDefinition(row: Record<string, unknown>): ReportDefinitionRow {
  let filters: ReportFiltersInput = {};
  let columns: string[] = [];
  try {
    filters = JSON.parse(String(row.filters_json || '{}')) as ReportFiltersInput;
  } catch {
    filters = {};
  }
  try {
    const parsed = JSON.parse(String(row.columns_json || '[]'));
    columns = Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    columns = [];
  }

  return {
    id: Number(row.id),
    workspace_id: Number(row.workspace_id),
    project_id: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    project_name: row.project_name ? String(row.project_name) : null,
    name: String(row.name),
    report_type: String(row.report_type) as ReportType,
    traffic_mode: String(row.traffic_mode) as TrafficMode,
    filters,
    columns,
    default_format: String(row.default_format) as ReportFormat,
    last_exported_at: row.last_exported_at ? String(row.last_exported_at) : null,
    created_by: row.created_by === null || row.created_by === undefined ? null : Number(row.created_by),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export function listReportDefinitions(
  db: DatabaseSync,
  workspaceId: number,
  projectId?: number | null
): ReportDefinitionRow[] {
  const clauses = ['d.workspace_id = ?'];
  const args: Array<number> = [workspaceId];
  if (projectId) {
    clauses.push('d.project_id = ?');
    args.push(projectId);
  }
  const rows = db
    .prepare(
      `SELECT d.*, p.name AS project_name
       FROM report_definitions d
       LEFT JOIN projects p ON p.id = d.project_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY d.updated_at DESC, d.id DESC`
    )
    .all(...args) as unknown as Array<Record<string, unknown>>;
  return rows.map(mapReportDefinition);
}

export function getReportDefinitionById(
  db: DatabaseSync,
  definitionId: number
): ReportDefinitionRow | null {
  const row = db
    .prepare(
      `SELECT d.*, p.name AS project_name
       FROM report_definitions d
       LEFT JOIN projects p ON p.id = d.project_id
       WHERE d.id = ?`
    )
    .get(definitionId) as unknown as Record<string, unknown> | undefined;
  return row ? mapReportDefinition(row) : null;
}

export function createReportDefinition(
  db: DatabaseSync,
  input: {
    workspaceId: number;
    projectId: number | null;
    name: string;
    reportType: ReportType;
    trafficMode: TrafficMode;
    filters: ReportFiltersInput;
    columns: string[];
    defaultFormat: ReportFormat;
    createdBy: number;
  }
): ReportDefinitionRow {
  const now = new Date().toISOString();
  const effectiveMode: TrafficMode =
    input.reportType === 'test_runs_history' ? 'test' : input.trafficMode;

  const result = db
    .prepare(
      `INSERT INTO report_definitions (
         workspace_id, project_id, name, report_type, traffic_mode,
         filters_json, columns_json, default_format, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.workspaceId,
      input.projectId,
      input.name.trim(),
      input.reportType,
      effectiveMode,
      JSON.stringify(input.filters || {}),
      JSON.stringify(input.columns || []),
      input.defaultFormat,
      input.createdBy,
      now,
      now
    );

  return getReportDefinitionById(db, Number(result.lastInsertRowid))!;
}

export function updateReportDefinition(
  db: DatabaseSync,
  definitionId: number,
  patch: {
    name?: string;
    projectId?: number | null;
    trafficMode?: TrafficMode;
    filters?: ReportFiltersInput;
    columns?: string[];
    defaultFormat?: ReportFormat;
  }
): ReportDefinitionRow | null {
  const existing = getReportDefinitionById(db, definitionId);
  if (!existing) return null;

  const nextName = patch.name !== undefined ? patch.name.trim() : existing.name;
  const nextProjectId = patch.projectId !== undefined ? patch.projectId : existing.project_id;
  const nextMode: TrafficMode =
    existing.report_type === 'test_runs_history'
      ? 'test'
      : patch.trafficMode ?? existing.traffic_mode;
  const nextFilters = patch.filters ?? existing.filters;
  const nextColumns = patch.columns ?? existing.columns;
  const nextFormat = patch.defaultFormat ?? existing.default_format;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE report_definitions
     SET name = ?, project_id = ?, traffic_mode = ?, filters_json = ?,
         columns_json = ?, default_format = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    nextName,
    nextProjectId,
    nextMode,
    JSON.stringify(nextFilters),
    JSON.stringify(nextColumns),
    nextFormat,
    now,
    definitionId
  );

  return getReportDefinitionById(db, definitionId);
}

export function deleteReportDefinition(
  db: DatabaseSync,
  workspaceId: number,
  definitionId: number
): boolean {
  const res = db
    .prepare('DELETE FROM report_definitions WHERE id = ? AND workspace_id = ?')
    .run(definitionId, workspaceId);
  return Number(res.changes) > 0;
}

// =====================================================================
// EXPORT JOBS & EXPIRING ARTIFACT DOWNLOADS
// =====================================================================

export interface ExportJobPublic {
  id: number;
  workspace_id: number;
  project_id: number | null;
  project_name: string | null;
  report_definition_id: number | null;
  report_name: string;
  report_type: ReportType;
  format: ReportFormat;
  traffic_mode: TrafficMode;
  timezone: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  filters: ReportFiltersInput;
  schema_version: string;
  row_count: number;
  byte_size: number;
  sha256: string;
  file_name: string;
  mime_type: string;
  error_message: string;
  expires_at: string;
  expires_at_local: string;
  is_expired: boolean;
  download_count: number;
  last_downloaded_at: string | null;
  created_by: number | null;
  created_at: string;
  created_at_local: string;
  completed_at: string | null;
  download_path: string;
}

function mapExportJobPublic(row: Record<string, unknown>, nowIso: string): ExportJobPublic {
  let filters: ReportFiltersInput = {};
  try {
    filters = JSON.parse(String(row.filters_json || '{}')) as ReportFiltersInput;
  } catch {
    filters = {};
  }
  const tz = String(row.timezone || 'Asia/Kolkata');
  const expiresAt = String(row.expires_at);
  const createdAt = String(row.created_at);
  const id = Number(row.id);

  return {
    id,
    workspace_id: Number(row.workspace_id),
    project_id: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    project_name: row.project_name ? String(row.project_name) : null,
    report_definition_id:
      row.report_definition_id === null || row.report_definition_id === undefined
        ? null
        : Number(row.report_definition_id),
    report_name: String(row.report_name),
    report_type: String(row.report_type) as ReportType,
    format: String(row.format) as ReportFormat,
    traffic_mode: String(row.traffic_mode) as TrafficMode,
    timezone: tz,
    status: String(row.status) as ExportJobPublic['status'],
    filters,
    schema_version: String(row.schema_version || REPORT_SCHEMA_VERSION),
    row_count: Number(row.row_count ?? 0),
    byte_size: Number(row.byte_size ?? 0),
    sha256: String(row.sha256 || ''),
    file_name: String(row.file_name || ''),
    mime_type: String(row.mime_type || ''),
    error_message: String(row.error_message || ''),
    expires_at: expiresAt,
    expires_at_local: formatTimestampInZone(expiresAt, tz),
    is_expired: expiresAt <= nowIso,
    download_count: Number(row.download_count ?? 0),
    last_downloaded_at: row.last_downloaded_at ? String(row.last_downloaded_at) : null,
    created_by: row.created_by === null || row.created_by === undefined ? null : Number(row.created_by),
    created_at: createdAt,
    created_at_local: formatTimestampInZone(createdAt, tz),
    completed_at: row.completed_at ? String(row.completed_at) : null,
    download_path: `/api/v1/reports/exports/${id}/download`,
  };
}

export function createAndRunExportJob(
  db: DatabaseSync,
  input: {
    workspaceId: number;
    projectId: number | null;
    reportDefinitionId?: number | null;
    reportName: string;
    reportType: ReportType;
    format: ReportFormat;
    trafficMode: TrafficMode;
    filters: ReportFiltersInput;
    selectedColumns?: string[];
    timezoneOverride?: string;
    expiresInSeconds?: number;
    createdBy: number;
  }
): ExportJobPublic {
  const ttlSec = Math.min(604_800, Math.max(1, Math.floor(input.expiresInSeconds ?? 86_400)));
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const expiresAtIso = new Date(nowMs + ttlSec * 1000).toISOString();

  const { dataset, resolvedTimezone } = buildReportDataset(db, {
    workspaceId: input.workspaceId,
    projectId: input.projectId,
    reportType: input.reportType,
    reportTitle: input.reportName,
    trafficMode: input.trafficMode,
    filters: input.filters,
    timezoneOverride: input.timezoneOverride,
    selectedColumns: input.selectedColumns,
    maxRows: 10_000,
  });

  const artifact = renderReportArtifact(dataset, input.format);
  const timestampSlug = nowIso.slice(0, 16).replace(/[:T]/g, '-');
  const fileName = sanitizeReportFilename(
    `${input.reportName || input.reportType}_${dataset.trafficMode}_${timestampSlug}`,
    artifact.extension
  );

  const insertRes = db
    .prepare(
      `INSERT INTO report_export_jobs (
         workspace_id, project_id, report_definition_id, report_name, report_type,
         format, traffic_mode, timezone, status, filters_json, schema_version,
         row_count, byte_size, sha256, file_name, mime_type, content_blob,
         expires_at, created_by, created_at, completed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.workspaceId,
      input.projectId,
      input.reportDefinitionId ?? null,
      input.reportName.trim() || dataset.reportTitle,
      input.reportType,
      input.format,
      dataset.trafficMode,
      resolvedTimezone,
      JSON.stringify(input.filters || {}),
      dataset.schemaVersion,
      dataset.rows.length,
      artifact.byteSize,
      artifact.sha256,
      fileName,
      artifact.mimeType,
      new Uint8Array(artifact.buffer),
      expiresAtIso,
      input.createdBy,
      nowIso,
      nowIso
    );

  const jobId = Number(insertRes.lastInsertRowid);

  if (input.reportDefinitionId) {
    db.prepare('UPDATE report_definitions SET last_exported_at = ?, updated_at = ? WHERE id = ?').run(
      nowIso,
      nowIso,
      input.reportDefinitionId
    );
  }

  return getExportJobPublicById(db, jobId)!;
}

export function getExportJobPublicById(db: DatabaseSync, jobId: number): ExportJobPublic | null {
  const row = db
    .prepare(
      `SELECT j.id, j.workspace_id, j.project_id, p.name AS project_name,
              j.report_definition_id, j.report_name, j.report_type, j.format,
              j.traffic_mode, j.timezone, j.status, j.filters_json, j.schema_version,
              j.row_count, j.byte_size, j.sha256, j.file_name, j.mime_type,
              j.error_message, j.expires_at, j.download_count, j.last_downloaded_at,
              j.created_by, j.created_at, j.completed_at
       FROM report_export_jobs j
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.id = ?`
    )
    .get(jobId) as unknown as Record<string, unknown> | undefined;

  return row ? mapExportJobPublic(row, new Date().toISOString()) : null;
}

export function listExportJobs(
  db: DatabaseSync,
  workspaceId: number,
  opts: { projectId?: number | null; page?: number; limit?: number }
): {
  pagination: { page: number; limit: number; total: number; total_pages: number };
  items: ExportJobPublic[];
} {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(opts.limit ?? 25)));
  const safePage = Math.max(1, Math.floor(opts.page ?? 1));
  const offset = (safePage - 1) * safeLimit;

  const clauses = ['j.workspace_id = ?'];
  const args: Array<number> = [workspaceId];
  if (opts.projectId) {
    clauses.push('j.project_id = ?');
    args.push(opts.projectId);
  }

  const countRow = db
    .prepare(`SELECT COUNT(*) AS total FROM report_export_jobs j WHERE ${clauses.join(' AND ')}`)
    .get(...args) as unknown as { total?: number } | undefined;
  const total = Number(countRow?.total ?? 0);

  const rows = db
    .prepare(
      `SELECT j.id, j.workspace_id, j.project_id, p.name AS project_name,
              j.report_definition_id, j.report_name, j.report_type, j.format,
              j.traffic_mode, j.timezone, j.status, j.filters_json, j.schema_version,
              j.row_count, j.byte_size, j.sha256, j.file_name, j.mime_type,
              j.error_message, j.expires_at, j.download_count, j.last_downloaded_at,
              j.created_by, j.created_at, j.completed_at
       FROM report_export_jobs j
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY j.created_at DESC, j.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...args, safeLimit, offset) as unknown as Array<Record<string, unknown>>;

  const nowIso = new Date().toISOString();
  return {
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      total_pages: Math.max(1, Math.ceil(total / safeLimit)),
    },
    items: rows.map((r) => mapExportJobPublic(r, nowIso)),
  };
}

export function getExportJobForDownload(
  db: DatabaseSync,
  jobId: number
): {
  meta: ExportJobPublic;
  contentBuffer: Buffer;
} | null {
  const row = db
    .prepare(
      `SELECT j.*, p.name AS project_name
       FROM report_export_jobs j
       LEFT JOIN projects p ON p.id = j.project_id
       WHERE j.id = ?`
    )
    .get(jobId) as unknown as Record<string, unknown> | undefined;

  if (!row) return null;

  const nowIso = new Date().toISOString();
  const meta = mapExportJobPublic(row, nowIso);
  const rawBlob = row.content_blob;
  let contentBuffer: Buffer = Buffer.alloc(0);
  if (rawBlob instanceof Uint8Array) {
    contentBuffer = Buffer.from(rawBlob);
  } else if (typeof rawBlob === 'string') {
    contentBuffer = Buffer.from(rawBlob, 'utf8');
  }

  return { meta, contentBuffer };
}

export function recordExportDownload(db: DatabaseSync, jobId: number): void {
  const nowIso = new Date().toISOString();
  db.prepare(
    `UPDATE report_export_jobs
     SET download_count = download_count + 1, last_downloaded_at = ?
     WHERE id = ?`
  ).run(nowIso, jobId);
}

export function deleteExportJob(
  db: DatabaseSync,
  workspaceId: number,
  jobId: number
): boolean {
  const res = db
    .prepare('DELETE FROM report_export_jobs WHERE id = ? AND workspace_id = ?')
    .run(jobId, workspaceId);
  return Number(res.changes) > 0;
}
