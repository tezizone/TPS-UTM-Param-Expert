import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookmarkPlus,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderKanban,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';

type ReportsTab = 'builder' | 'presets' | 'exports';
type ReportType =
  | 'utm_summary'
  | 'campaign_performance'
  | 'iframe_health'
  | 'conversion_audit'
  | 'events_detail'
  | 'test_runs_history';
type ReportFormat = 'csv' | 'xlsx' | 'pdf' | 'json';

interface ProjectOption {
  id: number;
  name: string;
  timezone: string;
}

interface ReportTypeMeta {
  id: ReportType;
  label: string;
  description: string;
  supportsTrafficModeToggle: boolean;
  defaultColumns: string[];
}

interface ReportColumn {
  key: string;
  label: string;
  type: 'string' | 'number' | 'percentage' | 'datetime';
}

interface ReportDatasetPreview {
  schemaVersion: string;
  reportTitle: string;
  reportType: ReportType;
  workspaceName: string;
  projectName: string;
  trafficMode: 'live' | 'test';
  timezone: string;
  fromUtc: string;
  toUtc: string;
  generatedAtUtc: string;
  generatedAtLocal: string;
  summary: Record<string, string | number | null>;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | null>>;
}

interface SavedDefinition {
  id: number;
  workspace_id: number;
  project_id: number | null;
  project_name: string | null;
  name: string;
  report_type: ReportType;
  traffic_mode: 'live' | 'test';
  filters: {
    range?: string;
    utmSource?: string;
    utmCampaign?: string;
  };
  columns: string[];
  default_format: ReportFormat;
  last_exported_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ExportJobItem {
  id: number;
  workspace_id: number;
  project_id: number | null;
  project_name: string | null;
  report_definition_id: number | null;
  report_name: string;
  report_type: ReportType;
  format: ReportFormat;
  traffic_mode: 'live' | 'test';
  timezone: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  schema_version: string;
  row_count: number;
  byte_size: number;
  sha256: string;
  file_name: string;
  mime_type: string;
  expires_at: string;
  expires_at_local: string;
  is_expired: boolean;
  download_count: number;
  last_downloaded_at: string | null;
  created_at: string;
  created_at_local: string;
  download_path: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mapGlobalRangeToPreset(globalDateRange: string): string {
  if (globalDateRange.includes('90')) return '90d';
  if (globalDateRange.includes('30')) return '30d';
  return '7d';
}

export function ReportsView({
  me,
  creds,
  globalDateRange,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  globalDateRange: string;
}) {
  const [activeTab, setActiveTab] = useState<ReportsTab>('builder');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [catalog, setCatalog] = useState<ReportTypeMeta[]>([]);

  // Filter / Builder state
  const [reportType, setReportType] = useState<ReportType>('utm_summary');
  const [projectId, setProjectId] = useState<string>('');
  const [trafficMode, setTrafficMode] = useState<'live' | 'test'>('live');
  const [rangePreset, setRangePreset] = useState<string>(() =>
    mapGlobalRangeToPreset(globalDateRange)
  );
  const [utmSource, setUtmSource] = useState('');
  const [utmCampaign, setUtmCampaign] = useState('');
  const [expiryHours, setExpiryHours] = useState<number>(24);

  // Preview, Presets & Export Jobs state
  const [preview, setPreview] = useState<{
    dataset: ReportDatasetPreview;
    total_rows: number;
    truncated: boolean;
    resolved_timezone: string;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [definitions, setDefinitions] = useState<SavedDefinition[]>([]);
  const [loadingDefs, setLoadingDefs] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [presetFormat, setPresetFormat] = useState<ReportFormat>('csv');
  const [savingPreset, setSavingPreset] = useState(false);

  const [exportsList, setExportsList] = useState<ExportJobItem[]>([]);
  const [loadingExports, setLoadingExports] = useState(false);
  const [generatingFormat, setGeneratingFormat] = useState<ReportFormat | null>(null);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canWrite = me.active_workspace.role !== 'read_only';
  const canDelete = ['owner_admin', 'analyst'].includes(me.active_workspace.role);

  const selectedMeta = useMemo(
    () => catalog.find((c) => c.id === reportType) || null,
    [catalog, reportType]
  );

  // Keep globalDateRange synced if user changes top bar dropdown
  useEffect(() => {
    setRangePreset(mapGlobalRangeToPreset(globalDateRange));
  }, [globalDateRange]);

  const loadBootstrap = useCallback(async () => {
    try {
      const [catRes, projRes] = await Promise.all([
        apiRequest<{ report_types: ReportTypeMeta[] }>('/api/v1/reports/catalog', { creds }),
        apiRequest<ProjectOption[]>(
          `/api/v1/projects?workspace_id=${me.active_workspace.id}`,
          { creds }
        ),
      ]);
      setCatalog(catRes.report_types);
      setProjects(projRes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load reports metadata.');
    }
  }, [creds, me.active_workspace.id]);

  const loadDefinitions = useCallback(async () => {
    setLoadingDefs(true);
    try {
      const res = await apiRequest<{ items: SavedDefinition[] }>(
        `/api/v1/reports/definitions?workspace_id=${me.active_workspace.id}`,
        { creds }
      );
      setDefinitions(res.items);
    } catch {
      setDefinitions([]);
    } finally {
      setLoadingDefs(false);
    }
  }, [creds, me.active_workspace.id]);

  const loadExports = useCallback(async () => {
    setLoadingExports(true);
    try {
      const res = await apiRequest<{ items: ExportJobItem[] }>(
        `/api/v1/reports/exports?workspace_id=${me.active_workspace.id}&limit=50`,
        { creds }
      );
      setExportsList(res.items);
    } catch {
      setExportsList([]);
    } finally {
      setLoadingExports(false);
    }
  }, [creds, me.active_workspace.id]);

  const runPreview = useCallback(async () => {
    setLoadingPreview(true);
    setError(null);
    try {
      const res = await apiRequest<{
        dataset: ReportDatasetPreview;
        total_rows: number;
        truncated: boolean;
        resolved_timezone: string;
      }>('/api/v1/reports/preview', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: projectId ? Number(projectId) : null,
          report_type: reportType,
          traffic_mode: reportType === 'test_runs_history' ? 'test' : trafficMode,
          filters: {
            range: rangePreset,
            utmSource: utmSource.trim() || undefined,
            utmCampaign: utmCampaign.trim() || undefined,
          },
        },
      });
      setPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to generate live report preview.');
    } finally {
      setLoadingPreview(false);
    }
  }, [
    creds,
    me.active_workspace.id,
    projectId,
    rangePreset,
    reportType,
    trafficMode,
    utmCampaign,
    utmSource,
  ]);

  useEffect(() => {
    loadBootstrap();
    loadDefinitions();
    loadExports();
  }, [loadBootstrap, loadDefinitions, loadExports]);

  useEffect(() => {
    runPreview();
  }, [runPreview]);

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    setSavingPreset(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/v1/reports/definitions', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: projectId ? Number(projectId) : null,
          name: presetName.trim(),
          report_type: reportType,
          traffic_mode: reportType === 'test_runs_history' ? 'test' : trafficMode,
          default_format: presetFormat,
          filters: {
            range: rangePreset,
            utmSource: utmSource.trim() || undefined,
            utmCampaign: utmCampaign.trim() || undefined,
          },
        },
      });
      setPresetName('');
      setNotice('Saved report filter preset.');
      await loadDefinitions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save report preset.');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleGenerateExport = async (
    format: ReportFormat,
    override?: {
      reportDefinitionId?: number;
      reportName?: string;
      reportType?: ReportType;
      projectId?: number | null;
      trafficMode?: 'live' | 'test';
      filters?: SavedDefinition['filters'];
    }
  ) => {
    if (!canWrite) return;
    setGeneratingFormat(format);
    setError(null);
    setNotice(null);
    try {
      const targetType = override?.reportType ?? reportType;
      const res = await apiRequest<{ export_job: ExportJobItem }>('/api/v1/reports/exports', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id:
            override?.projectId !== undefined
              ? override.projectId
              : projectId
                ? Number(projectId)
                : null,
          report_definition_id: override?.reportDefinitionId ?? null,
          report_name:
            override?.reportName ??
            selectedMeta?.label ??
            'TPS Attribution Report',
          report_type: targetType,
          format,
          traffic_mode:
            targetType === 'test_runs_history'
              ? 'test'
              : (override?.trafficMode ?? trafficMode),
          expires_in_hours: expiryHours,
          filters: override?.filters ?? {
            range: rangePreset,
            utmSource: utmSource.trim() || undefined,
            utmCampaign: utmCampaign.trim() || undefined,
          },
        },
      });
      setNotice(
        `Generated ${res.export_job.file_name} (${formatBytes(res.export_job.byte_size)}, ${res.export_job.row_count} rows). Download link expires in ${expiryHours}h.`
      );
      await loadExports();
      setActiveTab('exports');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Unable to generate ${format.toUpperCase()} export.`);
    } finally {
      setGeneratingFormat(null);
    }
  };

  const handleAuthenticatedDownload = async (job: ExportJobItem) => {
    setDownloadingId(job.id);
    setError(null);
    try {
      const res = await fetch(job.download_path, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${creds.sessionToken || ''}`,
        },
      });
      if (!res.ok) {
        let message = `Download failed (HTTP ${res.status}).`;
        try {
          const json = (await res.json()) as { error?: { message?: string } };
          if (json.error?.message) message = json.error.message;
        } catch {
          // ignore non-json error body
        }
        throw new Error(message);
      }

      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = job.file_name;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
      await loadExports();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download export artifact.');
      await loadExports();
    } finally {
      setDownloadingId(null);
    }
  };

  const handleDeleteDefinition = async (id: number) => {
    if (!canDelete) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/reports/definitions/${id}`, {
        method: 'DELETE',
        creds,
      });
      setNotice('Report preset removed.');
      await loadDefinitions();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete report preset.');
    }
  };

  const handleDeleteExport = async (id: number) => {
    if (!canDelete) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/reports/exports/${id}`, {
        method: 'DELETE',
        creds,
      });
      setNotice('Export artifact deleted.');
      await loadExports();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete export.');
    }
  };

  const applyPresetToBuilder = (def: SavedDefinition) => {
    setReportType(def.report_type);
    setProjectId(def.project_id ? String(def.project_id) : '');
    setTrafficMode(def.traffic_mode);
    setRangePreset(def.filters.range || '7d');
    setUtmSource(def.filters.utmSource || '');
    setUtmCampaign(def.filters.utmCampaign || '');
    setActiveTab('builder');
  };

  const effectiveMode = reportType === 'test_runs_history' ? 'test' : trafficMode;

  return (
    <div className="space-y-6">
      {/* Header & Sub-Tab Strip */}
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Reports &amp; Exports
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Save attribution filters, preview PII-free datasets, and export CSV, XLSX, PDF, or versioned JSON artifacts ({me.active_workspace.timezone}).
          </p>
        </div>

        <div className="flex items-center gap-1.5 border border-slate-200 dark:border-slate-800 rounded-lg p-1 bg-white dark:bg-slate-900 shrink-0">
          {(
            [
              { id: 'builder', label: 'Report Builder' },
              { id: 'presets', label: `Saved Filters (${definitions.length})` },
              { id: 'exports', label: `Export Queue (${exportsList.length})` },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                activeTab === t.id
                  ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {!canWrite && (
        <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
          Your workspace role is Read-Only. You can inspect report previews and download active export artifacts, but creating presets or generating new exports is disabled.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* TAB 1: REPORT BUILDER & PREVIEW */}
      {activeTab === 'builder' && (
        <div className="space-y-6">
          {/* Controls Surface */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Report Dataset
                </label>
                <select
                  aria-label="Report dataset"
                  value={reportType}
                  onChange={(e) => setReportType(e.target.value as ReportType)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {catalog.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Project Scope
                </label>
                <select
                  aria-label="Project scope"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="">All Workspace Projects</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.timezone})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Traffic Mode
                </label>
                <div className="grid grid-cols-2 gap-1 p-0.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
                  <button
                    type="button"
                    disabled={reportType === 'test_runs_history'}
                    onClick={() => setTrafficMode('live')}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap disabled:opacity-40 ${
                      effectiveMode === 'live'
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white border border-slate-200 dark:border-slate-700'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Live Traffic
                  </button>
                  <button
                    type="button"
                    onClick={() => setTrafficMode('test')}
                    className={`py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                      effectiveMode === 'test'
                        ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    Test / Demo Lab
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Time Window
                </label>
                <select
                  aria-label="Time window"
                  value={rangePreset}
                  onChange={(e) => setRangePreset(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  <option value="24h">Last 24 hours</option>
                  <option value="7d">Last 7 days</option>
                  <option value="14d">Last 14 days</option>
                  <option value="30d">Last 30 days</option>
                  <option value="90d">Last 90 days</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end pt-1">
              <div className="md:col-span-3">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Filter UTM Source (optional)
                </label>
                <input
                  type="text"
                  value={utmSource}
                  onChange={(e) => setUtmSource(e.target.value)}
                  placeholder="e.g. google, meta"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div className="md:col-span-3">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Filter UTM Campaign (optional)
                </label>
                <input
                  type="text"
                  value={utmCampaign}
                  onChange={(e) => setUtmCampaign(e.target.value)}
                  placeholder="e.g. q4_launch"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div className="md:col-span-2">
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Link Expiry
                </label>
                <select
                  aria-label="Export link expiry"
                  value={expiryHours}
                  onChange={(e) => setExpiryHours(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value={1}>1 hour</option>
                  <option value={24}>24 hours</option>
                  <option value={72}>72 hours</option>
                  <option value={168}>7 days</option>
                </select>
              </div>

              <div className="md:col-span-4 flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={runPreview}
                  disabled={loadingPreview}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingPreview ? 'animate-spin' : ''}`} />
                  Refresh Preview
                </button>
                {canWrite && (
                  <>
                    <button
                      type="button"
                      disabled={generatingFormat !== null}
                      onClick={() => handleGenerateExport('csv')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5" />
                      CSV
                    </button>
                    <button
                      type="button"
                      disabled={generatingFormat !== null}
                      onClick={() => handleGenerateExport('xlsx')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <FileSpreadsheet className="w-3.5 h-3.5" />
                      XLSX
                    </button>
                    <button
                      type="button"
                      disabled={generatingFormat !== null}
                      onClick={() => handleGenerateExport('pdf')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      PDF
                    </button>
                    <button
                      type="button"
                      disabled={generatingFormat !== null}
                      onClick={() => handleGenerateExport('json')}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      JSON
                    </button>
                  </>
                )}
              </div>
            </div>

            {selectedMeta && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>{selectedMeta.description}</span>
                <span className="font-mono text-[11px] shrink-0">
                  CSV/XLSX formulas neutralized · Zero raw PII
                </span>
              </div>
            )}
          </section>

          {/* Save Preset Strip */}
          {canWrite && (
            <form
              onSubmit={handleSavePreset}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-3.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-3"
            >
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 shrink-0">
                <BookmarkPlus className="w-4 h-4 text-blue-600" />
                Save current filter as preset:
              </div>
              <input
                type="text"
                required
                minLength={2}
                maxLength={120}
                value={presetName}
                onChange={(e) => setPresetName(e.target.value)}
                placeholder="Preset name (e.g. Monthly Paid Social Attribution)"
                className="flex-1 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                aria-label="Default preset format"
                value={presetFormat}
                onChange={(e) => setPresetFormat(e.target.value as ReportFormat)}
                className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="csv">Default: CSV</option>
                <option value="xlsx">Default: XLSX</option>
                <option value="pdf">Default: PDF</option>
                <option value="json">Default: JSON</option>
              </select>
              <button
                type="submit"
                disabled={savingPreset}
                className="px-4 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {savingPreset ? 'Saving...' : 'Save Preset'}
              </button>
            </form>
          )}

          {/* Summary Strip + Live Preview Table */}
          {preview && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    {preview.dataset.reportTitle}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                    {preview.dataset.projectName} · Mode: {preview.dataset.trafficMode.toUpperCase()} · TZ:{' '}
                    {preview.resolved_timezone} · Schema: {preview.dataset.schemaVersion}
                  </p>
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  Showing {preview.dataset.rows.length} of {preview.total_rows} rows
                </div>
              </div>

              {/* Summary Key Metrics */}
              {Object.keys(preview.dataset.summary).length > 0 && (
                <div className="px-6 py-3.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 flex flex-wrap gap-x-6 gap-y-2 text-xs">
                  {Object.entries(preview.dataset.summary).map(([k, v]) => (
                    <div key={k} className="flex items-center gap-1.5">
                      <span className="text-slate-500 dark:text-slate-400">
                        {k.replace(/_/g, ' ')}:
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-white">
                        {v === null || v === undefined ? '—' : String(v)}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {loadingPreview ? (
                <div className="p-8 text-xs text-slate-500 dark:text-slate-400">
                  Querying real report data...
                </div>
              ) : preview.dataset.rows.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Filter className="w-6 h-6 mx-auto text-slate-400" />
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    No matching records in {preview.dataset.trafficMode.toUpperCase()} mode
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Adjust the time window, project scope, or switch between Live Traffic and Test / Demo Lab.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                        {preview.dataset.columns.map((col) => (
                          <th
                            key={col.key}
                            className={`py-2.5 px-4 whitespace-nowrap ${
                              col.type === 'number' || col.type === 'percentage'
                                ? 'text-right'
                                : 'text-left'
                            }`}
                          >
                            {col.label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {preview.dataset.rows.map((row, idx) => (
                        <tr
                          key={idx}
                          className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                        >
                          {preview.dataset.columns.map((col) => {
                            const val = row[col.key];
                            const isNum = col.type === 'number' || col.type === 'percentage';
                            return (
                              <td
                                key={col.key}
                                className={`py-2.5 px-4 whitespace-nowrap ${
                                  isNum
                                    ? 'text-right font-mono tabular-nums text-slate-900 dark:text-white'
                                    : col.type === 'datetime'
                                      ? 'font-mono tabular-nums text-slate-600 dark:text-slate-300'
                                      : 'text-slate-700 dark:text-slate-200 max-w-xs truncate'
                                }`}
                              >
                                {val === null || val === undefined || val === ''
                                  ? '—'
                                  : col.type === 'percentage'
                                    ? `${val}%`
                                    : String(val)}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* TAB 2: SAVED REPORT FILTERS */}
      {activeTab === 'presets' && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Saved Report Filter Presets ({definitions.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Workspace-scoped filter configurations for one-click preview or scheduled artifact generation.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveTab('builder')}
              className="px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap"
            >
              New Filter in Builder
            </button>
          </div>

          {loadingDefs ? (
            <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
              Loading saved presets...
            </div>
          ) : definitions.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <FolderKanban className="w-6 h-6 mx-auto text-slate-400" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No saved report presets yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Configure filters in the Report Builder tab and save a preset for recurring exports.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-6">Preset Name</th>
                    <th className="py-2.5 px-4">Dataset</th>
                    <th className="py-2.5 px-4">Scope &amp; Mode</th>
                    <th className="py-2.5 px-4">Default Format</th>
                    <th className="py-2.5 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {definitions.map((def) => (
                    <tr key={def.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="py-3 px-6 font-medium text-slate-900 dark:text-white">
                        {def.name}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300">
                        {def.report_type}
                      </td>
                      <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
                        {def.project_name || 'All Projects'} ·{' '}
                        <span className="font-mono uppercase">{def.traffic_mode}</span> ·{' '}
                        <span className="font-mono">{def.filters.range || '7d'}</span>
                      </td>
                      <td className="py-3 px-4 font-mono uppercase text-slate-700 dark:text-slate-300">
                        {def.default_format}
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          onClick={() => applyPresetToBuilder(def)}
                          className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Load
                        </button>
                        {canWrite && (
                          <button
                            type="button"
                            disabled={generatingFormat !== null}
                            onClick={() =>
                              handleGenerateExport(def.default_format, {
                                reportDefinitionId: def.id,
                                reportName: def.name,
                                reportType: def.report_type,
                                projectId: def.project_id,
                                trafficMode: def.traffic_mode,
                                filters: def.filters,
                              })
                            }
                            className="text-slate-800 dark:text-slate-200 hover:underline cursor-pointer"
                          >
                            Export {def.default_format.toUpperCase()}
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteDefinition(def.id)}
                            className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 3: EXPORT QUEUE & EXPIRING DOWNLOADS */}
      {activeTab === 'exports' && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                Generated Export Artifacts ({exportsList.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Every download re-verifies workspace authorization and link expiry before streaming. Expired artifacts return HTTP 410.
              </p>
            </div>
            <button
              type="button"
              onClick={loadExports}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingExports ? 'animate-spin' : ''}`} />
              Refresh Queue
            </button>
          </div>

          {loadingExports ? (
            <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
              Loading export queue...
            </div>
          ) : exportsList.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <Download className="w-6 h-6 mx-auto text-slate-400" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No exports generated yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Use the Report Builder tab to export CSV, XLSX, PDF, or JSON reports.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                    <th className="py-2.5 px-6">Artifact File</th>
                    <th className="py-2.5 px-4">Scope &amp; Schema</th>
                    <th className="py-2.5 px-4 text-right">Rows / Size</th>
                    <th className="py-2.5 px-4">Expires ({me.active_workspace.timezone})</th>
                    <th className="py-2.5 px-4 text-right">Downloads</th>
                    <th className="py-2.5 px-6 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {exportsList.map((job) => (
                    <tr key={job.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                      <td className="py-3 px-6">
                        <div className="font-mono font-medium text-slate-900 dark:text-white">
                          {job.file_name}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                          SHA-256: {job.sha256.slice(0, 14)}...
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-700 dark:text-slate-200">
                          {job.project_name || 'All Projects'} ·{' '}
                          <span className="font-mono uppercase">{job.traffic_mode}</span>
                        </div>
                        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                          {job.format.toUpperCase()} · {job.schema_version} · {job.timezone}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-200 whitespace-nowrap">
                        <div>{job.row_count} rows</div>
                        <div className="text-[11px] text-slate-500">{formatBytes(job.byte_size)}</div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          {job.expires_at_local}
                        </div>
                        <div
                          className={`text-[11px] font-medium ${
                            job.is_expired
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {job.is_expired ? 'Expired (410)' : 'Available'}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {job.download_count}
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap space-x-3">
                        <button
                          type="button"
                          disabled={job.is_expired || downloadingId === job.id}
                          onClick={() => handleAuthenticatedDownload(job)}
                          className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline disabled:opacity-40 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {downloadingId === job.id ? 'Fetching...' : 'Download'}
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => handleDeleteExport(job.id)}
                            className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
