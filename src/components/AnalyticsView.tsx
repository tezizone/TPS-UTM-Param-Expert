import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Database,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';

type AnalyticsTabKey =
  | 'overview'
  | 'views'
  | 'clicks'
  | 'opens'
  | 'iframes'
  | 'conversions'
  | 'sources'
  | 'campaigns'
  | 'devices'
  | 'events';

interface ProjectOption {
  id: number;
  name: string;
  timezone: string;
  public_ingest_key: string;
}

interface DeltaMetric {
  current: number;
  previous: number;
  diff: number;
  pct_change: number | null;
}

interface OverviewPayload {
  scope: {
    workspace_id: number;
    project_id: number | null;
    traffic_mode: 'live' | 'test';
    from_utc: string;
    to_utc: string;
    timezone: string;
    granularity: 'hourly' | 'daily';
    test_events_in_range: number;
  };
  views: {
    total_views: number;
    unique_views: number;
    unique_views_definition: string;
    views_per_session: number | null;
  };
  clicks: {
    redirect_hits: number;
    cta_clicks: number;
    total_first_party_clicks: number;
    imported_ad_clicks: { available: boolean; value: number | null; reason: string | null };
  };
  opens: {
    landing_opens: number;
    iframe_src_updated: number;
    iframe_loads: number;
    iframe_loads_note: string;
    iframe_verified_readiness: number;
  };
  conversions: {
    verified_conversions: number;
    conversion_rate_from_opens_pct: number | null;
    denominator: number;
    denominator_label: string;
    note: string;
  };
  unavailable_external_metrics: Array<{
    key: string;
    label: string;
    available: boolean;
    value: number | null;
    reason: string;
  }>;
  funnel: Array<{
    step: string;
    label: string;
    count: number;
    denominator: number;
    denominator_label: string;
    rate_pct: number | null;
  }>;
  coverage: {
    total_events: number;
    distinct_sessions: number;
    views_with_utm: number;
    views_missing_utm: number;
    utm_coverage_pct: number | null;
    utm_coverage_denominator: number;
    unknown_device_events: number;
    unknown_device_pct: number | null;
    unknown_device_denominator: number;
  };
  comparison: {
    previous_from_utc: string;
    previous_to_utc: string;
    deltas: {
      total_views: DeltaMetric;
      unique_views: DeltaMetric;
      redirect_hits: DeltaMetric;
      cta_clicks: DeltaMetric;
      landing_opens: DeltaMetric;
      iframe_loads: DeltaMetric;
      iframe_ready: DeltaMetric;
      verified_conversions: DeltaMetric;
    };
  };
  time_series: Array<{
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
  }>;
}

interface BreakdownsPayload {
  sources: Array<{
    utm_source: string;
    utm_medium: string;
    views: number;
    unique_views: number;
    landing_opens: number;
    redirect_hits: number;
    cta_clicks: number;
    iframe_loads: number;
    iframe_ready: number;
    verified_conversions: number;
    total_events: number;
  }>;
  campaigns: Array<{
    utm_campaign: string;
    utm_source: string;
    utm_medium: string;
    views: number;
    unique_views: number;
    landing_opens: number;
    redirect_hits: number;
    cta_clicks: number;
    iframe_src_updated: number;
    iframe_loads: number;
    iframe_ready: number;
    verified_conversions: number;
    total_events: number;
  }>;
  devices: Array<{
    device_type: string;
    browser_family: string;
    views: number;
    unique_views: number;
    cta_clicks: number;
    redirect_hits: number;
    iframe_loads: number;
    total_events: number;
  }>;
  iframes: Array<{
    iframe_dom_id: string;
    iframe_origin: string;
    iframe_src_updated: number;
    iframe_loads: number;
    iframe_ready: number;
    verified_conversions: number;
    load_rate_pct: number | null;
    readiness_rate_pct: number | null;
  }>;
  pages: Array<{
    page_host: string;
    page_path: string;
    views: number;
    unique_views: number;
    landing_opens: number;
    cta_clicks: number;
    iframe_loads: number;
    verified_conversions: number;
  }>;
}

interface EventsStreamPayload {
  pagination: {
    page: number;
    limit: number;
    total: number;
    total_pages: number;
  };
  items: Array<{
    id: number;
    project_id: number;
    project_name: string;
    event_id: string;
    traffic_mode: string;
    event_type: string;
    event_source: string;
    session_id: string;
    page_url: string;
    page_host: string;
    page_path: string;
    referrer_host: string;
    iframe_dom_id: string;
    iframe_origin: string;
    utm_source: string;
    utm_medium: string;
    utm_campaign: string;
    click_id_type: string;
    device_type: string;
    browser_family: string;
    consent_state: string;
    is_unique_session_page: boolean;
    payload: Record<string, unknown>;
    occurred_at: string;
    ingested_at: string;
  }>;
}

interface RetentionPolicyData {
  workspace_id: number;
  raw_event_retention_days: number;
  rollup_retention_days: number;
  max_events_per_minute: number;
  updated_at: string;
}

const SUB_TABS: Array<{ id: AnalyticsTabKey; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'views', label: 'Views' },
  { id: 'clicks', label: 'Clicks' },
  { id: 'opens', label: 'Opens' },
  { id: 'iframes', label: 'Iframes' },
  { id: 'conversions', label: 'Conversions' },
  { id: 'sources', label: 'Sources' },
  { id: 'campaigns', label: 'Campaigns' },
  { id: 'devices', label: 'Devices' },
  { id: 'events', label: 'Events' },
];

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function formatPct(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '—';
  return `${pct.toFixed(1)}%`;
}

function formatDeltaLabel(delta: DeltaMetric): string {
  const sign = delta.diff > 0 ? '+' : '';
  if (delta.pct_change !== null) {
    return `${sign}${delta.diff} (${sign}${delta.pct_change.toFixed(1)}%) vs prev`;
  }
  return `${sign}${delta.diff} vs prev (${delta.previous})`;
}

function formatBucketLabel(isoUtc: string, granularity: 'hourly' | 'daily', timezone: string): string {
  try {
    const d = new Date(isoUtc);
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone || 'Asia/Kolkata',
      month: 'short',
      day: '2-digit',
      ...(granularity === 'hourly' ? { hour: '2-digit', hour12: false } : {}),
    }).format(d);
  } catch {
    return isoUtc.slice(5, 16);
  }
}

function TrendSvgChart({
  series,
  granularity,
  timezone,
  primaryKey,
  primaryLabel,
  secondaryKey,
  secondaryLabel,
}: {
  series: OverviewPayload['time_series'];
  granularity: 'hourly' | 'daily';
  timezone: string;
  primaryKey: keyof OverviewPayload['time_series'][number];
  primaryLabel: string;
  secondaryKey?: keyof OverviewPayload['time_series'][number];
  secondaryLabel?: string;
}) {
  if (series.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
        No time-series buckets recorded for this scope and traffic mode.
      </div>
    );
  }

  const width = 760;
  const height = 180;
  const padLeft = 38;
  const padRight = 16;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxVal = Math.max(
    1,
    ...series.map((d) =>
      Math.max(Number(d[primaryKey] || 0), secondaryKey ? Number(d[secondaryKey] || 0) : 0)
    )
  );

  const stepX = series.length > 1 ? plotW / (series.length - 1) : plotW / 2;
  const toPoint = (idx: number, val: number) => {
    const x = series.length > 1 ? padLeft + idx * stepX : padLeft + plotW / 2;
    const y = padTop + plotH - (val / maxVal) * plotH;
    return { x, y };
  };

  const primaryPoints = series.map((d, i) => toPoint(i, Number(d[primaryKey] || 0)));
  const primaryPath = primaryPoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  const secondaryPoints = secondaryKey
    ? series.map((d, i) => toPoint(i, Number(d[secondaryKey] || 0)))
    : [];
  const secondaryPath = secondaryPoints
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  const yTicks = [0, Math.round(maxVal / 2), maxVal];
  const labelIndices =
    series.length <= 6
      ? series.map((_, i) => i)
      : [0, Math.floor(series.length / 2), series.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 bg-blue-600 dark:bg-blue-400 inline-block" />
            {primaryLabel}
          </span>
          {secondaryLabel && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-0.5 bg-teal-600 dark:bg-teal-400 inline-block" />
              {secondaryLabel}
            </span>
          )}
        </div>
        <span className="font-mono">
          {granularity === 'hourly' ? 'Hourly' : 'Daily'} rollups · {timezone}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-44 overflow-visible"
        role="img"
        aria-label={`${primaryLabel} trend chart`}
      >
        {yTicks.map((tick) => {
          const y = padTop + plotH - (tick / maxVal) * plotH;
          return (
            <g key={tick}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="currentColor"
                className="text-slate-200 dark:text-slate-800"
                strokeDasharray="3 3"
              />
              <text
                x={padLeft - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {secondaryPath && (
          <path
            d={secondaryPath}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            className="text-teal-600 dark:text-teal-400"
          />
        )}
        <path
          d={primaryPath}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          className="text-blue-600 dark:text-blue-400"
        />

        {primaryPoints.map((p, idx) => (
          <circle
            key={`p-${idx}`}
            cx={p.x}
            cy={p.y}
            r="3"
            className="fill-blue-600 dark:fill-blue-400"
          >
            <title>
              {formatBucketLabel(series[idx].bucket_start_utc, granularity, timezone)} —{' '}
              {primaryLabel}: {String(series[idx][primaryKey])}
            </title>
          </circle>
        ))}

        {labelIndices.map((idx) => (
          <text
            key={`x-${idx}`}
            x={primaryPoints[idx].x}
            y={height - 6}
            textAnchor={idx === 0 ? 'start' : idx === series.length - 1 ? 'end' : 'middle'}
            className="fill-slate-400 dark:fill-slate-500 text-[10px] font-mono"
          >
            {formatBucketLabel(series[idx].bucket_start_utc, granularity, timezone)}
          </text>
        ))}
      </svg>
    </div>
  );
}

export function AnalyticsView({
  me,
  creds,
  globalDateRange,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  globalDateRange: string;
}) {
  const mapGlobalRange = (label: string): string => {
    if (label.includes('30')) return '30d';
    if (label.includes('90')) return '90d';
    return '7d';
  };

  const [activeTab, setActiveTab] = useState<AnalyticsTabKey>('overview');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [rangePreset, setRangePreset] = useState<string>(() => mapGlobalRange(globalDateRange));
  const [trafficMode, setTrafficMode] = useState<'live' | 'test'>(
    me.active_workspace.is_demo_sandbox ? 'test' : 'live'
  );
  const [showCompare, setShowCompare] = useState<boolean>(true);

  const [overview, setOverview] = useState<OverviewPayload | null>(null);
  const [breakdowns, setBreakdowns] = useState<BreakdownsPayload | null>(null);
  const [eventsData, setEventsData] = useState<EventsStreamPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Event stream filters & pagination
  const [eventTypeFilter, setEventTypeFilter] = useState<string>('');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [campaignFilter, setCampaignFilter] = useState<string>('');
  const [deviceFilter, setDeviceFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [eventsPage, setEventsPage] = useState<number>(1);
  const [expandedEventId, setExpandedEventId] = useState<number | null>(null);

  // Owner/Admin retention policy controls
  const [showRetentionPanel, setShowRetentionPanel] = useState(false);
  const [retention, setRetention] = useState<RetentionPolicyData | null>(null);
  const [rawRetentionDays, setRawRetentionDays] = useState(90);
  const [rollupRetentionDays, setRollupRetentionDays] = useState(365);
  const [maxEventsPerMin, setMaxEventsPerMin] = useState(600);
  const [retentionMsg, setRetentionMsg] = useState<string | null>(null);
  const [savingRetention, setSavingRetention] = useState(false);

  const isOwner = me.active_workspace.role === 'owner_admin';

  useEffect(() => {
    setRangePreset(mapGlobalRange(globalDateRange));
  }, [globalDateRange]);

  useEffect(() => {
    setTrafficMode(me.active_workspace.is_demo_sandbox ? 'test' : 'live');
    setSelectedProjectId('');
    setEventsPage(1);
  }, [me.active_workspace.id, me.active_workspace.is_demo_sandbox]);

  // Load workspace projects
  useEffect(() => {
    apiRequest<ProjectOption[]>('/api/v1/projects', { creds })
      .then((list) => setProjects(list))
      .catch(() => setProjects([]));
  }, [creds, me.active_workspace.id]);

  const baseQueryString = useMemo(() => {
    const qs = new URLSearchParams();
    qs.set('workspace_id', String(me.active_workspace.id));
    if (selectedProjectId) qs.set('project_id', selectedProjectId);
    qs.set('traffic_mode', trafficMode);
    qs.set('range', rangePreset);
    if (sourceFilter.trim()) qs.set('utm_source', sourceFilter.trim());
    if (campaignFilter.trim()) qs.set('utm_campaign', campaignFilter.trim());
    if (deviceFilter) qs.set('device_type', deviceFilter);
    return qs.toString();
  }, [
    me.active_workspace.id,
    selectedProjectId,
    trafficMode,
    rangePreset,
    sourceFilter,
    campaignFilter,
    deviceFilter,
  ]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, bk] = await Promise.all([
        apiRequest<OverviewPayload>(`/api/v1/analytics/overview?${baseQueryString}`, { creds }),
        apiRequest<BreakdownsPayload>(`/api/v1/analytics/breakdowns?${baseQueryString}`, { creds }),
      ]);
      setOverview(ov);
      setBreakdowns(bk);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load analytics data.');
    } finally {
      setLoading(false);
    }
  }, [baseQueryString, creds]);

  const loadEventsStream = useCallback(async () => {
    try {
      const qs = new URLSearchParams(baseQueryString);
      qs.set('page', String(eventsPage));
      qs.set('limit', '25');
      if (eventTypeFilter) qs.set('event_type', eventTypeFilter);
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      const res = await apiRequest<EventsStreamPayload>(`/api/v1/analytics/events?${qs.toString()}`, {
        creds,
      });
      setEventsData(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load event stream.');
    }
  }, [baseQueryString, creds, eventsPage, eventTypeFilter, searchQuery]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    if (activeTab === 'events') {
      void loadEventsStream();
    }
  }, [activeTab, loadEventsStream]);

  useEffect(() => {
    if (!showRetentionPanel) return;
    apiRequest<RetentionPolicyData>(
      `/api/v1/analytics/retention?workspace_id=${me.active_workspace.id}`,
      { creds }
    )
      .then((pol) => {
        setRetention(pol);
        setRawRetentionDays(pol.raw_event_retention_days);
        setRollupRetentionDays(pol.rollup_retention_days);
        setMaxEventsPerMin(pol.max_events_per_minute);
      })
      .catch(() => {});
  }, [showRetentionPanel, me.active_workspace.id, creds]);

  const handleSaveRetention = async () => {
    setSavingRetention(true);
    setRetentionMsg(null);
    try {
      const updated = await apiRequest<RetentionPolicyData>('/api/v1/analytics/retention', {
        method: 'PATCH',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          raw_event_retention_days: rawRetentionDays,
          rollup_retention_days: rollupRetentionDays,
          max_events_per_minute: maxEventsPerMin,
        },
      });
      setRetention(updated);
      setRetentionMsg('Retention & ingestion backpressure policy saved.');
    } catch (err) {
      setRetentionMsg(err instanceof ApiError ? err.message : 'Unable to update policy.');
    } finally {
      setSavingRetention(false);
    }
  };

  const handlePruneRetention = async () => {
    setSavingRetention(true);
    setRetentionMsg(null);
    try {
      const res = await apiRequest<{
        deletedEvents: number;
        deletedSessions: number;
        deletedHourlyRollups: number;
        deletedDailyRollups: number;
      }>('/api/v1/analytics/retention/prune', {
        method: 'POST',
        creds,
        body: { workspace_id: me.active_workspace.id },
      });
      setRetentionMsg(
        `Pruned ${res.deletedEvents} raw events, ${res.deletedSessions} sessions, and ${
          res.deletedHourlyRollups + res.deletedDailyRollups
        } expired rollup rows.`
      );
      void loadAnalytics();
    } catch (err) {
      setRetentionMsg(err instanceof ApiError ? err.message : 'Unable to prune expired records.');
    } finally {
      setSavingRetention(false);
    }
  };

  const activeTimezone = overview?.scope.timezone || me.active_workspace.timezone || 'Asia/Kolkata';

  return (
    <div className="space-y-6">
      {/* Header & Global Controls */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Analytics
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              First-party views, separated redirect/CTA clicks, landing &amp; iframe load evidence, and explicit denominators. Unconnected external metrics are shown honestly as Unavailable.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by project"
              value={selectedProjectId}
              onChange={(e) => {
                setSelectedProjectId(e.target.value);
                setEventsPage(1);
              }}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <option value="">All Projects ({projects.length})</option>
              {projects.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                </option>
              ))}
            </select>

            <select
              aria-label="Analytics range"
              value={rangePreset}
              onChange={(e) => {
                setRangePreset(e.target.value);
                setEventsPage(1);
              }}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 cursor-pointer"
            >
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="14d">Last 14 days</option>
              <option value="30d">Last 30 days</option>
              <option value="90d">Last 90 days</option>
            </select>

            {/* Strict Live / Test Traffic Toggle */}
            <div
              role="group"
              aria-label="Traffic mode"
              className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-900 p-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => {
                  setTrafficMode('live');
                  setEventsPage(1);
                }}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  trafficMode === 'live'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Live Traffic
              </button>
              <button
                type="button"
                onClick={() => {
                  setTrafficMode('test');
                  setEventsPage(1);
                }}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  trafficMode === 'test'
                    ? 'bg-amber-600 text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Test Traffic
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowCompare((c) => !c)}
              className={`px-2.5 py-1.5 text-xs rounded-lg border cursor-pointer ${
                showCompare
                  ? 'border-blue-300 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300'
              }`}
            >
              Compare Period
            </button>

            <button
              type="button"
              onClick={() => setShowRetentionPanel((s) => !s)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Retention
            </button>

            <button
              type="button"
              onClick={() => {
                void loadAnalytics();
                if (activeTab === 'events') void loadEventsStream();
              }}
              aria-label="Refresh analytics"
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* 10 Sub-Views Navigation Bar */}
        <nav
          aria-label="Analytics sections"
          className="flex items-center gap-1 overflow-x-auto pb-0.5"
        >
          {SUB_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap cursor-pointer transition-colors ${
                  active
                    ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                    : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>
      </section>

      {/* Test Traffic / Isolation Notice */}
      {trafficMode === 'test' ? (
        <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Test Traffic Mode Active:</strong> Showing isolated verification, demo sandbox, and <code className="font-mono">is_test=true</code> events only. Test traffic is strictly separated server-side and never enters Live Traffic totals.
          </div>
        </div>
      ) : (
        overview &&
        overview.scope.test_events_in_range > 0 && (
          <div className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs text-slate-600 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
            <span>
              Viewing <strong>Live Traffic</strong> ({activeTimezone}).{' '}
              <span className="font-mono tabular-nums">
                {formatNumber(overview.scope.test_events_in_range)}
              </span>{' '}
              isolated test events in this window are excluded.
            </span>
            <button
              type="button"
              onClick={() => setTrafficMode('test')}
              className="text-blue-600 dark:text-blue-400 font-medium hover:underline cursor-pointer"
            >
              Inspect Test Traffic
            </button>
          </div>
        )
      )}

      {/* Optional Retention & Ingestion Backpressure Policy Drawer */}
      {showRetentionPanel && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-slate-500" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Retention &amp; Ingestion Quota Policy
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              TZ: {activeTimezone}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">
                Raw Event Retention (7–730 days)
              </span>
              <input
                type="number"
                min={7}
                max={730}
                disabled={!isOwner}
                value={rawRetentionDays}
                onChange={(e) => setRawRetentionDays(Number(e.target.value))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">
                Rollup Retention (30–1825 days)
              </span>
              <input
                type="number"
                min={30}
                max={1825}
                disabled={!isOwner}
                value={rollupRetentionDays}
                onChange={(e) => setRollupRetentionDays(Number(e.target.value))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-slate-600 dark:text-slate-400 block">
                Backpressure Limit (events/min/project)
              </span>
              <input
                type="number"
                min={60}
                max={10000}
                disabled={!isOwner}
                value={maxEventsPerMin}
                onChange={(e) => setMaxEventsPerMin(Number(e.target.value))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              {retentionMsg ||
                (retention
                  ? `Last updated ${formatUtcInTimezone(retention.updated_at, activeTimezone)}`
                  : 'Loading workspace policy...')}
            </div>
            {isOwner ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={savingRetention}
                  onClick={handlePruneRetention}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  Prune Expired Now
                </button>
                <button
                  type="button"
                  disabled={savingRetention}
                  onClick={handleSaveRetention}
                  className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Save Policy
                </button>
              </div>
            ) : (
              <span className="text-xs text-slate-400">Owner/Admin role required to edit policy.</span>
            )}
          </div>
        </section>
      )}

      {error && (
        <div className="p-4 rounded-xl border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {loading && !overview ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4" aria-busy="true">
          {[1, 2, 3, 4].map((i) => (
            <div
              key={i}
              className="h-28 rounded-xl bg-slate-200/70 dark:bg-slate-800/70 animate-pulse"
            />
          ))}
        </div>
      ) : (
        overview &&
        breakdowns && (
          <>
            {/* ==================== TAB 1: OVERVIEW ==================== */}
            {activeTab === 'overview' && (
              <div className="space-y-6">
                {/* 4-Column Primary KPI Strip */}
                <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Views / Unique Views</p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.views.total_views)}{' '}
                      <span className="text-base font-medium text-slate-400">
                        / {formatNumber(overview.views.unique_views)}
                      </span>
                    </p>
                    <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Unique = distinct (session, page) in range
                    </p>
                    {showCompare && (
                      <p className="mt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        {formatDeltaLabel(overview.comparison.deltas.total_views)}
                      </p>
                    )}
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      First-Party Clicks (Separated)
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.clicks.total_first_party_clicks)}
                    </p>
                    <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Redirects: {formatNumber(overview.clicks.redirect_hits)} · CTA:{' '}
                      {formatNumber(overview.clicks.cta_clicks)}
                    </p>
                    {showCompare && (
                      <p className="mt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        Redirects {formatDeltaLabel(overview.comparison.deltas.redirect_hits)}
                      </p>
                    )}
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Opens &amp; Iframe Evidence
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.opens.landing_opens)}
                    </p>
                    <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Loaded: {formatNumber(overview.opens.iframe_loads)} · Ready:{' '}
                      {formatNumber(overview.opens.iframe_verified_readiness)}
                    </p>
                    {showCompare && (
                      <p className="mt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        {formatDeltaLabel(overview.comparison.deltas.landing_opens)}
                      </p>
                    )}
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Verified Conversions
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.conversions.verified_conversions)}
                    </p>
                    <p className="mt-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                      Rate: {formatPct(overview.conversions.conversion_rate_from_opens_pct)} (denom:{' '}
                      {formatNumber(overview.conversions.denominator)} opens)
                    </p>
                    {showCompare && (
                      <p className="mt-1 text-[11px] font-mono text-slate-600 dark:text-slate-300">
                        {formatDeltaLabel(overview.comparison.deltas.verified_conversions)}
                      </p>
                    )}
                  </div>
                </section>

                {/* Primary Trend Chart + Attribution Funnel */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                  <section className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Views &amp; Unique Views Trend
                        </h2>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          Indexed {overview.scope.granularity} rollups in {activeTimezone}
                        </p>
                      </div>
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        {formatNumber(overview.coverage.total_events)} total events
                      </span>
                    </div>
                    <TrendSvgChart
                      series={overview.time_series}
                      granularity={overview.scope.granularity}
                      timezone={activeTimezone}
                      primaryKey="views"
                      primaryLabel="Total Views"
                      secondaryKey="unique_views"
                      secondaryLabel="Unique Views (per bucket)"
                    />
                  </section>

                  <section className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Attribution Funnel (Explicit Denominators)
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Separates landing opens, iframe src updates, load evidence, readiness, and verified conversions.
                      </p>
                    </div>
                    <div className="space-y-3">
                      {overview.funnel.map((step) => {
                        const widthPct =
                          step.rate_pct !== null ? Math.min(100, Math.max(2, step.rate_pct)) : 0;
                        return (
                          <div key={step.step} className="space-y-1">
                            <div className="flex items-baseline justify-between gap-2 text-xs">
                              <span className="font-medium text-slate-800 dark:text-slate-200">
                                {step.label}
                              </span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {formatNumber(step.count)}{' '}
                                <span className="text-[11px] text-slate-400">
                                  / {formatNumber(step.denominator)} {step.denominator_label} (
                                  {formatPct(step.rate_pct)})
                                </span>
                              </span>
                            </div>
                            <div className="h-2 rounded-sm bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-blue-600 dark:bg-blue-500 transition-all"
                                style={{ width: `${widthPct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </div>

                {/* Coverage & Unknowns + Honest Unavailable External Metrics */}
                <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                  <section className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Coverage &amp; Unknowns
                    </h2>
                    <div className="grid grid-cols-2 gap-3 text-xs">
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                        <p className="text-slate-500 dark:text-slate-400">UTM Attribution Coverage</p>
                        <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatPct(overview.coverage.utm_coverage_pct)}
                        </p>
                        <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {formatNumber(overview.coverage.views_with_utm)} /{' '}
                          {formatNumber(overview.coverage.utm_coverage_denominator)} views
                        </p>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                        <p className="text-slate-500 dark:text-slate-400">Views Missing UTM</p>
                        <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatNumber(overview.coverage.views_missing_utm)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          Direct / organic / untagged
                        </p>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                        <p className="text-slate-500 dark:text-slate-400">Pseudonymous Sessions</p>
                        <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatNumber(overview.coverage.distinct_sessions)}
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          Zero raw IPs or PII stored
                        </p>
                      </div>
                      <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                        <p className="text-slate-500 dark:text-slate-400">Unknown Device Events</p>
                        <p className="mt-1 text-lg font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                          {formatNumber(overview.coverage.unknown_device_events)}{' '}
                          <span className="text-xs font-normal text-slate-400">
                            ({formatPct(overview.coverage.unknown_device_pct)})
                          </span>
                        </p>
                        <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          Denom: {formatNumber(overview.coverage.unknown_device_denominator)} events
                        </p>
                      </div>
                    </div>
                  </section>

                  <section className="xl:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                        Unconnected External Metrics
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Never invented or estimated. Values appear only after authorized integrations connect.
                      </p>
                    </div>
                    <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                      <div className="py-2.5 flex items-center justify-between gap-4">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          Imported Ad Clicks
                        </span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 text-right">
                          {overview.clicks.imported_ad_clicks.available
                            ? formatNumber(overview.clicks.imported_ad_clicks.value || 0)
                            : overview.clicks.imported_ad_clicks.reason}
                        </span>
                      </div>
                      {overview.unavailable_external_metrics.map((item) => (
                        <div
                          key={item.key}
                          className="py-2.5 flex items-center justify-between gap-4"
                        >
                          <span className="font-medium text-slate-800 dark:text-slate-200">
                            {item.label}
                          </span>
                          <span className="font-mono text-slate-500 dark:text-slate-400 text-right">
                            {item.reason}
                          </span>
                        </div>
                      ))}
                    </div>
                  </section>
                </div>
              </div>
            )}

            {/* ==================== TAB 2: VIEWS ==================== */}
            {activeTab === 'views' && (
              <div className="space-y-6">
                <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Total Page Views</p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.views.total_views)}
                    </p>
                    {showCompare && (
                      <p className="mt-1 text-xs font-mono text-slate-500">
                        {formatDeltaLabel(overview.comparison.deltas.total_views)}
                      </p>
                    )}
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Unique Views (Distinct Session / Page)
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.views.unique_views)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {overview.views.unique_views_definition}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Views per Session</p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {overview.views.views_per_session !== null
                        ? overview.views.views_per_session.toFixed(2)
                        : '—'}
                    </p>
                    <p className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">
                      Denom: {formatNumber(overview.coverage.distinct_sessions)} sessions
                    </p>
                  </div>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
                    Page Views vs Unique Views Over Time
                  </h2>
                  <TrendSvgChart
                    series={overview.time_series}
                    granularity={overview.scope.granularity}
                    timezone={activeTimezone}
                    primaryKey="views"
                    primaryLabel="Total Views"
                    secondaryKey="unique_views"
                    secondaryLabel="Unique Views"
                  />
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Views by Landing Page
                    </h2>
                  </div>
                  {breakdowns.pages.length === 0 ? (
                    <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                      No page view records found in this range.
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                            <th className="py-2.5 px-5">Host</th>
                            <th className="py-2.5 px-4">Path</th>
                            <th className="py-2.5 px-4 text-right">Total Views</th>
                            <th className="py-2.5 px-4 text-right">Unique Views</th>
                            <th className="py-2.5 px-4 text-right">Landing Opens</th>
                            <th className="py-2.5 px-5 text-right">CTA Clicks</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {breakdowns.pages.map((row) => (
                            <tr key={`${row.page_host}${row.page_path}`}>
                              <td className="py-2.5 px-5 font-mono text-slate-700 dark:text-slate-300">
                                {row.page_host}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-slate-900 dark:text-white">
                                {row.page_path}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                                {formatNumber(row.views)}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                                {formatNumber(row.unique_views)}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                                {formatNumber(row.landing_opens)}
                              </td>
                              <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                                {formatNumber(row.cta_clicks)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* ==================== TAB 3: CLICKS ==================== */}
            {activeTab === 'clicks' && (
              <div className="space-y-6">
                <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Managed Redirect Hits (/r/:slug)
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.clicks.redirect_hits)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Server-verified HTTP 302 redirect clicks
                    </p>
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Tracked CTA Clicks (SDK)
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.clicks.cta_clicks)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      On-page calls to <code className="font-mono">trackCtaClick()</code>
                    </p>
                  </div>

                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Imported Ad Clicks (External)
                    </p>
                    <p className="mt-2 text-xl font-semibold font-mono text-slate-500 dark:text-slate-400">
                      {overview.clicks.imported_ad_clicks.available
                        ? formatNumber(overview.clicks.imported_ad_clicks.value || 0)
                        : 'Unavailable'}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {overview.clicks.imported_ad_clicks.reason ||
                        'Imported from authorized ad integration'}
                    </p>
                  </div>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white mb-4">
                    Redirect Hits vs Tracked CTA Clicks Trend
                  </h2>
                  <TrendSvgChart
                    series={overview.time_series}
                    granularity={overview.scope.granularity}
                    timezone={activeTimezone}
                    primaryKey="redirect_hits"
                    primaryLabel="Managed Redirect Hits"
                    secondaryKey="cta_clicks"
                    secondaryLabel="Tracked CTA Clicks"
                  />
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Clicks by Campaign (Redirects &amp; CTA Separated)
                    </h2>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-5">Campaign</th>
                          <th className="py-2.5 px-4">Source / Medium</th>
                          <th className="py-2.5 px-4 text-right">Redirect Hits</th>
                          <th className="py-2.5 px-4 text-right">CTA Clicks</th>
                          <th className="py-2.5 px-5 text-right">Imported Ad Clicks</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {breakdowns.campaigns.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 px-5 text-slate-500">
                              No click events recorded for this scope.
                            </td>
                          </tr>
                        ) : (
                          breakdowns.campaigns.map((row) => (
                            <tr key={`${row.utm_campaign}|${row.utm_source}|${row.utm_medium}`}>
                              <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-white">
                                {row.utm_campaign}
                              </td>
                              <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                                {row.utm_source} / {row.utm_medium}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                                {formatNumber(row.redirect_hits)}
                              </td>
                              <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                                {formatNumber(row.cta_clicks)}
                              </td>
                              <td className="py-2.5 px-5 text-right font-mono text-slate-400">
                                Unavailable
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* ==================== TAB 4: OPENS ==================== */}
            {activeTab === 'opens' && (
              <div className="space-y-6">
                <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">Landing Page Opens</p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.opens.landing_opens)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      First-party SDK initialization on landing page
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Iframe Load Evidence
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.opens.iframe_loads)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      {overview.opens.iframe_loads_note}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Verified Iframe Readiness
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.opens.iframe_verified_readiness)}
                    </p>
                    <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                      Explicit readiness handshake (distinct from load event)
                    </p>
                  </div>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                  <div className="flex items-center justify-between gap-2 mb-4">
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Landing Opens vs Iframe Loads Over Time
                    </h2>
                    <span className="text-xs font-mono text-slate-400">
                      Email Opens: Unavailable (not connected)
                    </span>
                  </div>
                  <TrendSvgChart
                    series={overview.time_series}
                    granularity={overview.scope.granularity}
                    timezone={activeTimezone}
                    primaryKey="landing_opens"
                    primaryLabel="Landing Page Opens"
                    secondaryKey="iframe_loads"
                    secondaryLabel="Iframe Load Evidence"
                  />
                </section>
              </div>
            )}

            {/* ==================== TAB 5: IFRAMES ==================== */}
            {activeTab === 'iframes' && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Iframe Transfer, Load Evidence &amp; Verified Readiness
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Load rate uses SRC Updates as denominator; Readiness rate uses Iframe Loads as denominator.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-500">
                    SRC Updated: {formatNumber(overview.opens.iframe_src_updated)}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-5">Iframe DOM ID</th>
                        <th className="py-2.5 px-4">Approved Origin</th>
                        <th className="py-2.5 px-4 text-right">SRC Updated</th>
                        <th className="py-2.5 px-4 text-right">Load Evidence</th>
                        <th className="py-2.5 px-4 text-right">Load Rate</th>
                        <th className="py-2.5 px-4 text-right">Verified Ready</th>
                        <th className="py-2.5 px-5 text-right">Readiness Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {breakdowns.iframes.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 px-5 text-slate-500">
                            No iframe telemetry events recorded in this scope.
                          </td>
                        </tr>
                      ) : (
                        breakdowns.iframes.map((row) => (
                          <tr key={`${row.iframe_dom_id}|${row.iframe_origin}`}>
                            <td className="py-2.5 px-5 font-mono font-medium text-slate-900 dark:text-white">
                              {row.iframe_dom_id}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                              {row.iframe_origin}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.iframe_src_updated)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.iframe_loads)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatPct(row.load_rate_pct)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.iframe_ready)}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                              {formatPct(row.readiness_rate_pct)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* ==================== TAB 6: CONVERSIONS ==================== */}
            {activeTab === 'conversions' && (
              <div className="space-y-6">
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Verified Conversions
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatNumber(overview.conversions.verified_conversions)}
                    </p>
                    <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                      {overview.conversions.note}
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Conversion Rate (Verified / Landing Opens)
                    </p>
                    <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                      {formatPct(overview.conversions.conversion_rate_from_opens_pct)}
                    </p>
                    <p className="mt-1.5 text-xs font-mono text-slate-500 dark:text-slate-400">
                      Numerator: {formatNumber(overview.conversions.verified_conversions)} ·
                      Denominator: {formatNumber(overview.conversions.denominator)}{' '}
                      {overview.conversions.denominator_label}
                    </p>
                  </div>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 text-xs text-slate-600 dark:text-slate-400 space-y-2">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Conversion Verification Boundary
                  </h2>
                  <p>
                    Public browser SDK requests cannot self-report verified conversions. Verified conversion signals require origin-checked <code className="font-mono">postMessage</code> contracts or signed, replay-protected CRM webhooks (scheduled for Batch 08).
                  </p>
                </section>
              </div>
            )}

            {/* ==================== TAB 7: SOURCES ==================== */}
            {activeTab === 'sources' && (
              <div className="space-y-6">
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Top Sources / Mediums by Views
                  </h2>
                  {breakdowns.sources.length === 0 ? (
                    <p className="text-xs text-slate-500">No source attribution data recorded yet.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {breakdowns.sources.slice(0, 8).map((s) => {
                        const maxViews = Math.max(1, ...breakdowns.sources.map((x) => x.views || x.total_events));
                        const pct = Math.min(
                          100,
                          Math.round(((s.views || s.total_events) / maxViews) * 100)
                        );
                        return (
                          <div key={`${s.utm_source}/${s.utm_medium}`} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-mono text-slate-800 dark:text-slate-200">
                                {s.utm_source} / {s.utm_medium}
                              </span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {formatNumber(s.views)} views · {formatNumber(s.unique_views)} unique
                              </span>
                            </div>
                            <div className="h-2 rounded-sm bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-blue-600 dark:bg-blue-500"
                                style={{ width: `${Math.max(2, pct)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-5">UTM Source</th>
                          <th className="py-2.5 px-4">UTM Medium</th>
                          <th className="py-2.5 px-4 text-right">Views</th>
                          <th className="py-2.5 px-4 text-right">Unique Views</th>
                          <th className="py-2.5 px-4 text-right">Redirect Hits</th>
                          <th className="py-2.5 px-4 text-right">CTA Clicks</th>
                          <th className="py-2.5 px-5 text-right">Iframe Loads</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {breakdowns.sources.map((row) => (
                          <tr key={`${row.utm_source}|${row.utm_medium}`}>
                            <td className="py-2.5 px-5 font-mono font-medium text-slate-900 dark:text-white">
                              {row.utm_source}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                              {row.utm_medium}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.unique_views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.redirect_hits)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.cta_clicks)}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                              {formatNumber(row.iframe_loads)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* ==================== TAB 8: CAMPAIGNS ==================== */}
            {activeTab === 'campaigns' && (
              <div className="space-y-6">
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Campaign Performance Distribution
                  </h2>
                  {breakdowns.campaigns.length === 0 ? (
                    <p className="text-xs text-slate-500">No campaign events recorded in this scope.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {breakdowns.campaigns.slice(0, 8).map((c) => {
                        const maxVal = Math.max(
                          1,
                          ...breakdowns.campaigns.map((x) => x.views + x.redirect_hits)
                        );
                        const pct = Math.min(
                          100,
                          Math.round(((c.views + c.redirect_hits) / maxVal) * 100)
                        );
                        return (
                          <div
                            key={`${c.utm_campaign}|${c.utm_source}|${c.utm_medium}`}
                            className="space-y-1"
                          >
                            <div className="flex justify-between text-xs">
                              <span className="font-medium text-slate-800 dark:text-slate-200">
                                {c.utm_campaign}{' '}
                                <span className="font-mono text-[11px] text-slate-400">
                                  ({c.utm_source}/{c.utm_medium})
                                </span>
                              </span>
                              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                                {formatNumber(c.views)} views · {formatNumber(c.redirect_hits)}{' '}
                                redirects · {formatNumber(c.cta_clicks)} CTAs
                              </span>
                            </div>
                            <div className="h-2 rounded-sm bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className="h-full bg-teal-600 dark:bg-teal-500"
                                style={{ width: `${Math.max(2, pct)}%` }}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-5">UTM Campaign</th>
                          <th className="py-2.5 px-4">Source / Medium</th>
                          <th className="py-2.5 px-4 text-right">Views</th>
                          <th className="py-2.5 px-4 text-right">Unique</th>
                          <th className="py-2.5 px-4 text-right">Redirects</th>
                          <th className="py-2.5 px-4 text-right">CTA Clicks</th>
                          <th className="py-2.5 px-4 text-right">Iframe Loads</th>
                          <th className="py-2.5 px-5 text-right">Verified Conv.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {breakdowns.campaigns.map((row) => (
                          <tr key={`${row.utm_campaign}|${row.utm_source}|${row.utm_medium}`}>
                            <td className="py-2.5 px-5 font-medium text-slate-900 dark:text-white">
                              {row.utm_campaign}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                              {row.utm_source} / {row.utm_medium}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.unique_views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.redirect_hits)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.cta_clicks)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.iframe_loads)}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                              {formatNumber(row.verified_conversions)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            )}

            {/* ==================== TAB 9: DEVICES ==================== */}
            {activeTab === 'devices' && (
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Device &amp; Browser Distribution
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Minimal data collection: raw User-Agent headers are collapsed to device category and browser family at ingestion.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-500">
                    Unknown device share: {formatPct(overview.coverage.unknown_device_pct)}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-5">Device Type</th>
                        <th className="py-2.5 px-4">Browser Family</th>
                        <th className="py-2.5 px-4 text-right">Total Events</th>
                        <th className="py-2.5 px-4 text-right">Views</th>
                        <th className="py-2.5 px-4 text-right">Unique Views</th>
                        <th className="py-2.5 px-4 text-right">Redirect Hits</th>
                        <th className="py-2.5 px-5 text-right">CTA Clicks</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {breakdowns.devices.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-6 px-5 text-slate-500">
                            No device records in this scope.
                          </td>
                        </tr>
                      ) : (
                        breakdowns.devices.map((row) => (
                          <tr key={`${row.device_type}|${row.browser_family}`}>
                            <td className="py-2.5 px-5 font-medium capitalize text-slate-900 dark:text-white">
                              {row.device_type}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                              {row.browser_family}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.total_events)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.unique_views)}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono tabular-nums">
                              {formatNumber(row.redirect_hits)}
                            </td>
                            <td className="py-2.5 px-5 text-right font-mono tabular-nums">
                              {formatNumber(row.cta_clicks)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {/* ==================== TAB 10: EVENTS STREAM ==================== */}
            {activeTab === 'events' && (
              <div className="space-y-4">
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-wrap items-center gap-3 text-xs">
                  <div className="relative flex-1 min-w-48">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Search event ID, path, UTM, iframe ID..."
                      value={searchQuery}
                      onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setEventsPage(1);
                      }}
                      className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                  </div>
                  <select
                    aria-label="Filter by event type"
                    value={eventTypeFilter}
                    onChange={(e) => {
                      setEventTypeFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">All Event Types</option>
                    <option value="page_view">page_view</option>
                    <option value="landing_open">landing_open</option>
                    <option value="cta_click">cta_click</option>
                    <option value="redirect_hit">redirect_hit</option>
                    <option value="iframe_src_updated">iframe_src_updated</option>
                    <option value="iframe_loaded">iframe_loaded</option>
                    <option value="iframe_ready">iframe_ready</option>
                    <option value="conversion_verified">conversion_verified</option>
                  </select>
                  <input
                    type="text"
                    placeholder="utm_source"
                    value={sourceFilter}
                    onChange={(e) => {
                      setSourceFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="w-32 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                  <input
                    type="text"
                    placeholder="utm_campaign"
                    value={campaignFilter}
                    onChange={(e) => {
                      setCampaignFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="w-36 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  />
                  <select
                    aria-label="Filter by device"
                    value={deviceFilter}
                    onChange={(e) => {
                      setDeviceFilter(e.target.value);
                      setEventsPage(1);
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="">All Devices</option>
                    <option value="desktop">desktop</option>
                    <option value="mobile">mobile</option>
                    <option value="tablet">tablet</option>
                    <option value="unknown">unknown</option>
                  </select>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      Ingested Event Stream ({eventsData ? formatNumber(eventsData.pagination.total) : '0'})
                    </span>
                    <span className="font-mono text-slate-500">Displayed in {activeTimezone}</span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-4">Timestamp</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3">Source</th>
                          <th className="py-2.5 px-3">Path / Iframe</th>
                          <th className="py-2.5 px-3">UTM (Source / Campaign)</th>
                          <th className="py-2.5 px-3">Device</th>
                          <th className="py-2.5 px-4 text-right">Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {!eventsData || eventsData.items.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="py-6 px-5 text-slate-500">
                              No matching events recorded in this scope.
                            </td>
                          </tr>
                        ) : (
                          eventsData.items.map((ev) => (
                            <Fragment key={ev.id}>
                              <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                                <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                                  {formatUtcInTimezone(ev.occurred_at, activeTimezone)}
                                </td>
                                <td className="py-2.5 px-3 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap">
                                  {ev.event_type}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-500 whitespace-nowrap">
                                  {ev.event_source}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-700 dark:text-slate-300 max-w-56 truncate">
                                  {ev.page_path}
                                  {ev.iframe_dom_id ? ` · #${ev.iframe_dom_id}` : ''}
                                </td>
                                <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-400">
                                  {ev.utm_source || '(none)'} / {ev.utm_campaign || '(none)'}
                                </td>
                                <td className="py-2.5 px-3 capitalize text-slate-600 dark:text-slate-400">
                                  {ev.device_type}
                                </td>
                                <td className="py-2.5 px-4 text-right">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedEventId(expandedEventId === ev.id ? null : ev.id)
                                    }
                                    className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer font-mono"
                                  >
                                    {expandedEventId === ev.id ? 'Hide' : 'Inspect'}
                                  </button>
                                </td>
                              </tr>
                              {expandedEventId === ev.id && (
                                <tr className="bg-slate-50/70 dark:bg-slate-950/60">
                                  <td colSpan={7} className="p-4">
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] font-mono">
                                      <div className="space-y-1 text-slate-600 dark:text-slate-400">
                                        <div>event_id: {ev.event_id}</div>
                                        <div>session_id: {ev.session_id}</div>
                                        <div>traffic_mode: {ev.traffic_mode}</div>
                                        <div>consent_state: {ev.consent_state}</div>
                                        <div>page_url: {ev.page_url || '—'}</div>
                                      </div>
                                      <pre className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-x-auto text-slate-700 dark:text-slate-300">
                                        {JSON.stringify(ev.payload, null, 2)}
                                      </pre>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>

                  {eventsData && eventsData.pagination.total_pages > 1 && (
                    <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
                      <span className="font-mono text-slate-500">
                        Page {eventsData.pagination.page} of {eventsData.pagination.total_pages}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={eventsPage <= 1}
                          onClick={() => setEventsPage((p) => Math.max(1, p - 1))}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                          Prev
                        </button>
                        <button
                          type="button"
                          disabled={eventsPage >= eventsData.pagination.total_pages}
                          onClick={() =>
                            setEventsPage((p) => Math.min(eventsData.pagination.total_pages, p + 1))
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 disabled:opacity-40 cursor-pointer"
                        >
                          Next
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </div>
            )}
          </>
        )
      )}
    </div>
  );
}
