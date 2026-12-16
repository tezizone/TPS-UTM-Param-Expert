import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  FileSpreadsheet,
  Link2,
  QrCode,
  Route,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';
import {
  buildCampaignUrl,
  PLATFORM_PRESETS,
  type CsvPreviewRow,
  type PlatformPresetKey,
} from '../shared/campaigns';
import { generateQrMatrix, generateQrSvg } from '../shared/qrSvg';
import type { UtmParameterRules } from '../shared/utmEngine';

interface ProjectSummary {
  id: number;
  name: string;
  primary_landing_url: string;
  timezone: string;
  consent_required: boolean;
  parameter_rules: UtmParameterRules;
}

interface CampaignRecord {
  id: number;
  project_id: number;
  project_name: string;
  name: string;
  platform_preset: PlatformPresetKey;
  destination_url: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  utm_term: string;
  utm_content: string;
  utm_id: string;
  click_id_key: string;
  click_id_value: string;
  generated_url: string;
  status: 'active' | 'paused' | 'archived';
  redirect_slug: string | null;
  redirect_hits: number;
  created_at: string;
}

interface TemplateRecord {
  id: number;
  project_id: number;
  name: string;
  platform_preset: PlatformPresetKey;
  utm_source: string;
  utm_medium: string;
  utm_campaign_pattern: string;
  utm_term: string;
  utm_content: string;
  created_at: string;
}

interface ManagedRedirectRecord {
  id: number;
  project_id: number;
  project_name: string;
  campaign_id: number | null;
  campaign_name: string | null;
  slug: string;
  redirect_path: string;
  destination_url: string;
  allow_query_merge: boolean;
  hit_count: number;
  last_hit_at: string | null;
  enabled: boolean;
  created_at: string;
}

interface RedirectHitItem {
  id: number;
  resolved_url: string;
  referer_host: string;
  user_agent: string;
  is_test: number;
  created_at: string;
}

interface SdkSnippetPayload {
  project_id: number;
  project_name: string;
  sdk: {
    version: string;
    script_url: string;
    raw_bytes: number;
    gzip_bytes: number;
    target_max_gzip_bytes: number;
    within_budget: boolean;
    sri_sha256: string;
  };
  html_snippet: string;
  php_snippet: string;
  demo_fixtures: {
    landing_page: string;
    iframe_form: string;
  };
}

type CampaignsTab = 'builder' | 'templates_csv' | 'redirects' | 'sdk';

function QrVectorPreview({ value, size = 168 }: { value: string; size?: number }) {
  const { dim, pathData } = useMemo(() => {
    const matrix = generateQrMatrix(value);
    const quiet = 4;
    const parts: string[] = [];
    for (let r = 0; r < matrix.length; r++) {
      for (let c = 0; c < matrix.length; c++) {
        if (matrix[r][c]) {
          parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return { dim: matrix.length + quiet * 2, pathData: parts.join('') };
  }, [value]);

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${dim} ${dim}`}
      width={size}
      height={size}
      role="img"
      aria-label="Scannable QR code for generated campaign URL"
      className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white shrink-0"
    >
      <rect width="100%" height="100%" fill="#ffffff" />
      <path d={pathData} fill="#0f172a" />
    </svg>
  );
}

const SAMPLE_CSV = `name,platform_preset,destination_url,utm_source,utm_medium,utm_campaign,utm_content
Q4 Search Core,google,https://landing.example.com/demo,google,cpc,q4_search_core,headline_a
Meta Retargeting,meta,https://landing.example.com/demo?plan=pro#signup,meta,paid_social,q4_retargeting,video_1
LinkedIn Exec,linkedin,https://landing.example.com/demo,linkedin,paid_social,q4_exec_brief,carousel_b`;

export function CampaignsView({
  me,
  creds,
  onNavigateProjects,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onNavigateProjects: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [activeTab, setActiveTab] = useState<CampaignsTab>('builder');

  const [campaigns, setCampaigns] = useState<CampaignRecord[]>([]);
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [redirects, setRedirects] = useState<ManagedRedirectRecord[]>([]);
  const [sdkSnippet, setSdkSnippet] = useState<SdkSnippetPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Builder form state
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<PlatformPresetKey>('google');
  const [destinationUrl, setDestinationUrl] = useState('');
  const [utmSource, setUtmSource] = useState('google');
  const [utmMedium, setUtmMedium] = useState('cpc');
  const [utmCampaign, setUtmCampaign] = useState('');
  const [utmTerm, setUtmTerm] = useState('');
  const [utmContent, setUtmContent] = useState('');
  const [utmId, setUtmId] = useState('');
  const [clickIdKey, setClickIdKey] = useState('');
  const [clickIdValue, setClickIdValue] = useState('');
  const [showQrModalUrl, setShowQrModalUrl] = useState<string | null>(null);

  // Template form state
  const [tplName, setTplName] = useState('');
  const [tplPreset, setTplPreset] = useState<PlatformPresetKey>('google');
  const [tplSource, setTplSource] = useState('google');
  const [tplMedium, setTplMedium] = useState('cpc');
  const [tplPattern, setTplPattern] = useState('q4_launch');

  // CSV Bulk import state
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [csvPreview, setCsvPreview] = useState<{
    valid_count: number;
    invalid_count: number;
    rows: CsvPreviewRow[];
  } | null>(null);

  // Managed Redirect state
  const [redirSlug, setRedirSlug] = useState('');
  const [redirCampaignId, setRedirCampaignId] = useState<string>('');
  const [redirDestUrl, setRedirDestUrl] = useState('');
  const [redirMerge, setRedirMerge] = useState(true);
  const [selectedRedirectHits, setSelectedRedirectHits] = useState<{
    slug: string;
    total_hits: number;
    hits: RedirectHitItem[];
  } | null>(null);

  const [snippetFormat, setSnippetFormat] = useState<'html' | 'php'>('html');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const canCreateCampaigns = ['owner_admin', 'developer_tester', 'analyst'].includes(
    me.active_workspace.role
  );
  const canManageRedirects = ['owner_admin', 'developer_tester'].includes(me.active_workspace.role);

  const activeProject = useMemo(
    () => projects.find((p) => p.id === selectedProjectId) || null,
    [projects, selectedProjectId]
  );

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const downloadQrSvg = (url: string, label: string) => {
    const svg = generateQrSvg(url, 320);
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `${label.replace(/[^a-z0-9_-]+/gi, '-').toLowerCase() || 'campaign'}-qr.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(blobUrl);
  };

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiRequest<ProjectSummary[]>('/api/v1/projects', { creds });
      setProjects(list);
      if (list.length > 0) {
        setSelectedProjectId((prev) =>
          prev && list.some((p) => p.id === prev) ? prev : list[0].id
        );
      } else {
        setSelectedProjectId(null);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workspace projects.');
    } finally {
      setLoading(false);
    }
  }, [creds]);

  const loadProjectCampaignData = useCallback(
    async (projectId: number) => {
      setError(null);
      try {
        const [campList, tplList, redirList, snippet] = await Promise.all([
          apiRequest<CampaignRecord[]>(`/api/v1/campaigns?project_id=${projectId}`, { creds }),
          apiRequest<TemplateRecord[]>(`/api/v1/campaigns/templates?project_id=${projectId}`, {
            creds,
          }),
          apiRequest<ManagedRedirectRecord[]>(
            `/api/v1/campaigns/redirects?project_id=${projectId}`,
            { creds }
          ),
          apiRequest<SdkSnippetPayload>(`/api/v1/sdk/projects/${projectId}/snippet`, { creds }),
        ]);
        setCampaigns(campList);
        setTemplates(tplList);
        setRedirects(redirList);
        setSdkSnippet(snippet);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load campaign workspace data.');
      }
    },
    [creds]
  );

  useEffect(() => {
    loadProjects();
  }, [loadProjects, me.active_workspace.id]);

  useEffect(() => {
    if (selectedProjectId !== null) {
      loadProjectCampaignData(selectedProjectId);
      const proj = projects.find((p) => p.id === selectedProjectId);
      if (proj?.primary_landing_url && !destinationUrl) {
        setDestinationUrl(proj.primary_landing_url);
      }
    }
  }, [selectedProjectId, loadProjectCampaignData, projects, destinationUrl]);

  const liveBuild = useMemo(
    () =>
      buildCampaignUrl(
        {
          destinationUrl,
          utmSource,
          utmMedium,
          utmCampaign,
          utmTerm,
          utmContent,
          utmId,
          clickIdKey,
          clickIdValue,
        },
        activeProject?.parameter_rules
      ),
    [
      destinationUrl,
      utmSource,
      utmMedium,
      utmCampaign,
      utmTerm,
      utmContent,
      utmId,
      clickIdKey,
      clickIdValue,
      activeProject?.parameter_rules,
    ]
  );

  const applyPreset = (id: PlatformPresetKey) => {
    setPreset(id);
    const found = PLATFORM_PRESETS.find((p) => p.id === id);
    if (!found) return;
    if (found.defaultSource) setUtmSource(found.defaultSource);
    if (found.defaultMedium) setUtmMedium(found.defaultMedium);
    setClickIdKey(found.suggestedClickId);
  };

  const applyNormalizedNames = () => {
    setUtmSource(liveBuild.normalized.utmSource);
    setUtmMedium(liveBuild.normalized.utmMedium);
    setUtmCampaign(liveBuild.normalized.utmCampaign);
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<CampaignRecord>('/api/v1/campaigns', {
        method: 'POST',
        creds,
        body: {
          project_id: selectedProjectId,
          name,
          platform_preset: preset,
          destination_url: destinationUrl,
          utm_source: utmSource,
          utm_medium: utmMedium,
          utm_campaign: utmCampaign,
          utm_term: utmTerm,
          utm_content: utmContent,
          utm_id: utmId,
          click_id_key: clickIdKey,
          click_id_value: clickIdValue,
        },
      });
      setName('');
      setUtmCampaign('');
      setUtmTerm('');
      setUtmContent('');
      setUtmId('');
      setClickIdValue('');
      setNotice(`Campaign "${created.name}" created with validated UTM URL.`);
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save campaign.');
    }
  };

  const handleDeleteCampaign = async (id: number) => {
    if (!selectedProjectId) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/campaigns/${id}`, { method: 'DELETE', creds });
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete campaign.');
    }
  };

  const handleCreateTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/v1/campaigns/templates', {
        method: 'POST',
        creds,
        body: {
          project_id: selectedProjectId,
          name: tplName,
          platform_preset: tplPreset,
          utm_source: tplSource,
          utm_medium: tplMedium,
          utm_campaign_pattern: tplPattern,
        },
      });
      setTplName('');
      setNotice('Reusable campaign template saved.');
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save template.');
    }
  };

  const handleApplyTemplate = (tpl: TemplateRecord) => {
    setPreset(tpl.platform_preset);
    setUtmSource(tpl.utm_source);
    setUtmMedium(tpl.utm_medium);
    setUtmCampaign(tpl.utm_campaign_pattern);
    setUtmTerm(tpl.utm_term);
    setUtmContent(tpl.utm_content);
    setName(`${tpl.name} Campaign`);
    setActiveTab('builder');
    setNotice(`Template "${tpl.name}" loaded into UTM Builder.`);
  };

  const handleDeleteTemplate = async (id: number) => {
    if (!selectedProjectId) return;
    try {
      await apiRequest(`/api/v1/campaigns/templates/${id}`, { method: 'DELETE', creds });
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete template.');
    }
  };

  const handlePreviewCsv = async () => {
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        valid_count: number;
        invalid_count: number;
        rows: CsvPreviewRow[];
      }>('/api/v1/campaigns/import/preview', {
        method: 'POST',
        creds,
        body: { project_id: selectedProjectId, csv_text: csvText },
      });
      setCsvPreview(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'CSV preview failed.');
    }
  };

  const handleCommitCsv = async () => {
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ imported_count: number; skipped_count: number }>(
        '/api/v1/campaigns/import/commit',
        {
          method: 'POST',
          creds,
          body: { project_id: selectedProjectId, csv_text: csvText },
        }
      );
      setCsvPreview(null);
      setNotice(
        `Imported ${res.imported_count} valid campaigns (${res.skipped_count} invalid rows skipped).`
      );
      await loadProjectCampaignData(selectedProjectId);
      setActiveTab('builder');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'CSV import failed.');
    }
  };

  const handleCreateRedirect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return;
    setError(null);
    setNotice(null);
    try {
      const created = await apiRequest<ManagedRedirectRecord>('/api/v1/campaigns/redirects', {
        method: 'POST',
        creds,
        body: {
          project_id: selectedProjectId,
          campaign_id: redirCampaignId ? Number(redirCampaignId) : null,
          slug: redirSlug || undefined,
          destination_url: redirDestUrl || undefined,
          allow_query_merge: redirMerge,
        },
      });
      setRedirSlug('');
      setRedirDestUrl('');
      setRedirCampaignId('');
      setNotice(`Allowlisted redirect /r/${created.slug} created.`);
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create managed redirect.');
    }
  };

  const handleToggleRedirect = async (r: ManagedRedirectRecord) => {
    if (!selectedProjectId) return;
    try {
      await apiRequest(`/api/v1/campaigns/redirects/${r.id}`, {
        method: 'PATCH',
        creds,
        body: { enabled: !r.enabled },
      });
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update redirect.');
    }
  };

  const handleInspectHits = async (r: ManagedRedirectRecord) => {
    try {
      const data = await apiRequest<{ total_hits: number; hits: RedirectHitItem[] }>(
        `/api/v1/campaigns/redirects/${r.id}/hits`,
        { creds }
      );
      setSelectedRedirectHits({ slug: r.slug, ...data });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load redirect hits.');
    }
  };

  const handleDeleteRedirect = async (id: number) => {
    if (!selectedProjectId) return;
    try {
      await apiRequest(`/api/v1/campaigns/redirects/${id}`, { method: 'DELETE', creds });
      setSelectedRedirectHits(null);
      await loadProjectCampaignData(selectedProjectId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete redirect.');
    }
  };

  if (loading) {
    return <div className="p-6 text-xs text-slate-500">Loading campaign manager...</div>;
  }

  if (projects.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 max-w-xl space-y-4">
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">
          Create a Project First
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Campaigns, allowlisted managed redirects, and website tracking SDK snippets are scoped to a project. Create your first project to unlock the UTM Builder and SDK generator.
        </p>
        <button
          type="button"
          onClick={onNavigateProjects}
          className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
        >
          Go to Projects
        </button>
      </div>
    );
  }

  const originBase = typeof window !== 'undefined' ? window.location.origin : '';

  return (
    <div className="space-y-6">
      {/* Header + Project Picker */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Campaigns, UTM Builder &amp; Tracking SDK
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Platform presets, naming validation, bulk CSV import, scannable QR codes, allowlisted managed redirects, and lightweight consent-aware SDK snippets.
          </p>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <label htmlFor="camp-project-select" className="text-xs text-slate-500 dark:text-slate-400">
            Project
          </label>
          <select
            id="camp-project-select"
            value={selectedProjectId ?? ''}
            onChange={(e) => {
              const id = Number(e.target.value);
              setSelectedProjectId(id);
              const found = projects.find((p) => p.id === id);
              if (found?.primary_landing_url) setDestinationUrl(found.primary_landing_url);
            }}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
      </section>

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

      {/* Workspace Tabs */}
      <nav
        className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800"
        aria-label="Campaigns and SDK sections"
      >
        {(
          [
            { id: 'builder', label: `Campaigns & Builder (${campaigns.length})`, icon: Link2 },
            {
              id: 'templates_csv',
              label: `Templates & Bulk CSV (${templates.length})`,
              icon: FileSpreadsheet,
            },
            { id: 'redirects', label: `Managed Redirects (${redirects.length})`, icon: Route },
            { id: 'sdk', label: 'Website Tracking SDK', icon: Code2 },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                isActive
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* ==================== TAB 1: CAMPAIGNS & UTM BUILDER ==================== */}
      {activeTab === 'builder' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Builder Form */}
            <form
              onSubmit={handleCreateCampaign}
              className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  UTM Link Builder
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Select a platform preset, validate naming conventions, and generate a deterministic campaign URL.
                </p>
              </div>

              {/* Platform Presets */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {PLATFORM_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className={`px-3 py-2 text-left text-xs rounded-lg border transition-colors cursor-pointer ${
                      preset === p.id
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Campaign Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    placeholder="e.g. Q4 Brand Search"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Destination URL (HTTP/HTTPS)
                  </label>
                  <input
                    type="url"
                    required
                    placeholder="https://landing.example.com/offer?ref=home#form"
                    value={destinationUrl}
                    onChange={(e) => setDestinationUrl(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    utm_source *
                  </label>
                  <input
                    type="text"
                    required
                    value={utmSource}
                    onChange={(e) => setUtmSource(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    utm_medium *
                  </label>
                  <input
                    type="text"
                    required
                    value={utmMedium}
                    onChange={(e) => setUtmMedium(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    utm_campaign *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="q4_brand_launch"
                    value={utmCampaign}
                    onChange={(e) => setUtmCampaign(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  placeholder="utm_term (optional)"
                  value={utmTerm}
                  onChange={(e) => setUtmTerm(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="text"
                  placeholder="utm_content (optional)"
                  value={utmContent}
                  onChange={(e) => setUtmContent(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="text"
                  placeholder="utm_id (optional)"
                  value={utmId}
                  onChange={(e) => setUtmId(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Optional click ID key (e.g. gclid)"
                  value={clickIdKey}
                  onChange={(e) => setClickIdKey(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="text"
                  placeholder="Optional test click ID value"
                  value={clickIdValue}
                  onChange={(e) => setClickIdValue(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              {liveBuild.warnings.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-300 space-y-1.5">
                  {liveBuild.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                  <button
                    type="button"
                    onClick={applyNormalizedNames}
                    className="inline-flex items-center gap-1 font-medium text-amber-900 dark:text-amber-200 underline cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    Normalize lowercase snake_case tokens
                  </button>
                </div>
              )}

              {canCreateCampaigns && (
                <button
                  type="submit"
                  disabled={!liveBuild.valid}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  Save Campaign
                </button>
              )}
            </form>

            {/* Live Generated URL + Scannable QR Preview */}
            <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-4">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Generated URL &amp; QR Code
                  </h2>
                  {liveBuild.generatedUrl && (
                    <button
                      type="button"
                      onClick={() => copyText('live-url', liveBuild.generatedUrl!)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'live-url' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'live-url' ? 'Copied' : 'Copy URL'}
                    </button>
                  )}
                </div>

                {liveBuild.generatedUrl ? (
                  <>
                    <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 font-mono text-xs break-all text-slate-800 dark:text-slate-100">
                      {liveBuild.generatedUrl}
                    </div>
                    <div className="flex flex-col sm:flex-row items-center gap-4 pt-2">
                      <QrVectorPreview value={liveBuild.generatedUrl} size={156} />
                      <div className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
                        <p>
                          ISO/IEC 18004 QR SVG generated locally in-browser with zero external QR API calls.
                        </p>
                        <button
                          type="button"
                          onClick={() =>
                            downloadQrSvg(liveBuild.generatedUrl!, utmCampaign || 'campaign')
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Download SVG
                        </button>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs text-slate-500 dark:text-slate-400">
                    Enter a valid HTTP(S) destination URL, utm_source, utm_medium, and utm_campaign to preview the generated URL and scannable QR code.
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Saved Campaigns Table */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Saved Campaigns ({campaigns.length})
              </h2>
            </div>
            {campaigns.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No campaigns saved for {activeProject?.name} yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-6">Campaign</th>
                      <th className="py-3 px-4">Source / Medium / Campaign</th>
                      <th className="py-3 px-4">Redirect Hits</th>
                      <th className="py-3 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {campaigns.map((c) => (
                      <tr key={c.id}>
                        <td className="py-3.5 px-6">
                          <div className="font-medium text-slate-900 dark:text-white">{c.name}</div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 max-w-sm truncate">
                            {c.generated_url}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {c.utm_source} · {c.utm_medium} · {c.utm_campaign}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          {c.redirect_slug ? `/r/${c.redirect_slug} (${c.redirect_hits})` : '—'}
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => copyText(`camp-${c.id}`, c.generated_url)}
                            className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            {copiedKey === `camp-${c.id}` ? 'Copied' : 'Copy'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setShowQrModalUrl(c.generated_url)}
                            className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            QR
                          </button>
                          {canManageRedirects && (
                            <button
                              type="button"
                              onClick={() => handleDeleteCampaign(c.id)}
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

          {showQrModalUrl && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <QrVectorPreview value={showQrModalUrl} size={140} />
                <div className="space-y-1.5 max-w-lg">
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Campaign QR Code
                  </h3>
                  <p className="font-mono text-[11px] break-all text-slate-600 dark:text-slate-400">
                    {showQrModalUrl}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => downloadQrSvg(showQrModalUrl, 'campaign')}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white cursor-pointer"
                >
                  Download SVG
                </button>
                <button
                  type="button"
                  onClick={() => setShowQrModalUrl(null)}
                  className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 2: TEMPLATES & BULK CSV IMPORT ==================== */}
      {activeTab === 'templates_csv' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Reusable Templates */}
            <div className="lg:col-span-5 space-y-4">
              {canCreateCampaigns && (
                <form
                  onSubmit={handleCreateTemplate}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3"
                >
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Save Reusable Template
                  </h2>
                  <input
                    type="text"
                    required
                    placeholder="Template name (e.g. LinkedIn B2B Standard)"
                    value={tplName}
                    onChange={(e) => setTplName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={tplPreset}
                      onChange={(e) => setTplPreset(e.target.value as PlatformPresetKey)}
                      className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      {PLATFORM_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="utm_source"
                      value={tplSource}
                      onChange={(e) => setTplSource(e.target.value)}
                      className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      placeholder="utm_medium"
                      value={tplMedium}
                      onChange={(e) => setTplMedium(e.target.value)}
                      className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <input
                    type="text"
                    placeholder="Default utm_campaign pattern"
                    value={tplPattern}
                    onChange={(e) => setTplPattern(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    Save Template
                  </button>
                </form>
              )}

              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-4 px-6 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Saved Templates ({templates.length})
                  </h2>
                </div>
                {templates.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500">No templates saved yet.</div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {templates.map((t) => (
                      <div key={t.id} className="p-4 px-6 flex items-center justify-between gap-2">
                        <div>
                          <div className="font-medium text-slate-900 dark:text-white">{t.name}</div>
                          <div className="font-mono text-[11px] text-slate-500">
                            {t.utm_source} · {t.utm_medium} · {t.utm_campaign_pattern}
                          </div>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleApplyTemplate(t)}
                            className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            Use
                          </button>
                          {canCreateCampaigns && (
                            <button
                              type="button"
                              onClick={() => handleDeleteTemplate(t.id)}
                              className="text-red-600 dark:text-red-400 cursor-pointer"
                              aria-label={`Delete ${t.name}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            {/* Bulk CSV Import with Preview */}
            <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Bulk CSV Import with Validation Preview
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Required headers: <code className="font-mono">destination_url, utm_source, utm_medium, utm_campaign</code> (optional: <code className="font-mono">name, platform_preset, utm_term, utm_content, utm_id</code>). Formula-injection prefixes are stripped automatically.
                </p>
              </div>

              <textarea
                rows={6}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                className="w-full p-3 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
              />

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handlePreviewCsv}
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
                >
                  Preview CSV Import
                </button>
                {canCreateCampaigns && csvPreview && csvPreview.valid_count > 0 && (
                  <button
                    type="button"
                    onClick={handleCommitCsv}
                    className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    Import {csvPreview.valid_count} Valid Rows
                  </button>
                )}
              </div>

              {csvPreview && (
                <div className="space-y-2">
                  <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
                    Valid: {csvPreview.valid_count} · Invalid: {csvPreview.invalid_count}
                  </div>
                  <div className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-lg">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-800/40 text-slate-500">
                          <th className="py-2 px-3">Row</th>
                          <th className="py-2 px-3">Name</th>
                          <th className="py-2 px-3">Status</th>
                          <th className="py-2 px-3">Generated URL / Errors</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {csvPreview.rows.map((r) => (
                          <tr key={r.rowNumber}>
                            <td className="py-2 px-3 font-mono tabular-nums">{r.rowNumber}</td>
                            <td className="py-2 px-3 font-medium">{r.name}</td>
                            <td className="py-2 px-3">
                              <span
                                className={
                                  r.valid
                                    ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                    : 'text-red-600 dark:text-red-400 font-medium'
                                }
                              >
                                {r.valid ? 'Valid' : 'Invalid'}
                              </span>
                            </td>
                            <td className="py-2 px-3 font-mono text-[11px] max-w-xs truncate">
                              {r.valid ? r.generatedUrl : r.errors.join('; ')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: MANAGED REDIRECTS ==================== */}
      {activeTab === 'redirects' && (
        <div className="space-y-6">
          {canManageRedirects && (
            <form
              onSubmit={handleCreateRedirect}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
            >
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Create Allowlisted Managed Redirect
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Open-redirect protection: destinations must match a verified project domain, the project&apos;s primary landing URL origin, or an approved iframe origin. Redirect hits are counted separately from page views.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  placeholder="Custom slug (e.g. q4-offer) or leave blank"
                  value={redirSlug}
                  onChange={(e) => setRedirSlug(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  value={redirCampaignId}
                  onChange={(e) => setRedirCampaignId(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="">Link to Campaign (Optional)</option>
                  {campaigns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
                <input
                  type="url"
                  placeholder="Approved destination URL (or uses linked campaign)"
                  value={redirDestUrl}
                  onChange={(e) => setRedirDestUrl(e.target.value)}
                  className="px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={redirMerge}
                    onChange={(e) => setRedirMerge(e.target.checked)}
                  />
                  Safely merge allowlisted incoming query parameters onto redirect destination
                </label>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Create Redirect
                </button>
              </div>
            </form>
          )}

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Managed Redirects ({redirects.length})
              </h2>
            </div>
            {redirects.length === 0 ? (
              <div className="p-6 text-xs text-slate-500">
                No managed redirects created for this project yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-6">Short Path</th>
                      <th className="py-3 px-4">Approved Destination</th>
                      <th className="py-3 px-4">Hits</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {redirects.map((r) => (
                      <tr key={r.id}>
                        <td className="py-3.5 px-6 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                          {r.redirect_path}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-600 dark:text-slate-300 max-w-xs truncate">
                          {r.destination_url}
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-900 dark:text-white">
                          {r.hit_count}
                        </td>
                        <td className="py-3.5 px-4">
                          <span
                            className={
                              r.enabled
                                ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                : 'text-slate-500'
                            }
                          >
                            {r.enabled ? 'Enabled' : 'Disabled'}
                          </span>
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                          <button
                            type="button"
                            onClick={() => copyText(`redir-${r.id}`, `${originBase}${r.redirect_path}`)}
                            className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            {copiedKey === `redir-${r.id}` ? 'Copied' : 'Copy Link'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleInspectHits(r)}
                            className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                          >
                            Hits
                          </button>
                          {canManageRedirects && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleRedirect(r)}
                                className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                {r.enabled ? 'Disable' : 'Enable'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteRedirect(r.id)}
                                className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedRedirectHits && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Recent Redirect Hits for /r/{selectedRedirectHits.slug} ({selectedRedirectHits.total_hits} total)
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedRedirectHits(null)}
                  className="text-xs text-slate-500 hover:underline cursor-pointer"
                >
                  Close
                </button>
              </div>
              {selectedRedirectHits.hits.length === 0 ? (
                <p className="text-xs text-slate-500">No redirect hits recorded yet.</p>
              ) : (
                <div className="space-y-2 text-xs font-mono">
                  {selectedRedirectHits.hits.map((h) => (
                    <div
                      key={h.id}
                      className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 flex flex-wrap justify-between gap-2"
                    >
                      <span className="truncate max-w-2xl text-slate-800 dark:text-slate-200">
                        {h.resolved_url}
                      </span>
                      <span className="text-slate-500 tabular-nums">
                        {formatUtcInTimezone(
                          h.created_at,
                          activeProject?.timezone || me.active_workspace.timezone
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* ==================== TAB 4: WEBSITE TRACKING SDK ==================== */}
      {activeTab === 'sdk' && sdkSnippet && (
        <div className="space-y-6">
          {/* Measured Bundle Metrics Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">SDK Version</p>
              <p className="mt-2 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                v{sdkSnippet.sdk.version}
              </p>
              <p className="mt-1 text-xs text-slate-500">IIFE · Zero runtime deps</p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Measured Gzip Size</p>
              <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {(sdkSnippet.sdk.gzip_bytes / 1024).toFixed(2)} KB
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                {sdkSnippet.sdk.gzip_bytes} B / {sdkSnippet.sdk.target_max_gzip_bytes} B budget
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Minified Raw Size</p>
              <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {(sdkSnippet.sdk.raw_bytes / 1024).toFixed(2)} KB
              </p>
              <p className="mt-1 text-xs font-mono tabular-nums text-slate-500">
                {sdkSnippet.sdk.raw_bytes} bytes minified
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Consent &amp; Telemetry</p>
              <p className="mt-2 text-base font-bold text-slate-900 dark:text-white">
                {activeProject?.consent_required ? 'Consent-Gated' : 'Opt-Out Ready'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Network collector wired in Batch 07
              </p>
            </div>
          </section>

          {/* Copyable Installation Snippet */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Copyable Installation Snippet — {sdkSnippet.project_name}
                </h2>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSnippetFormat('html')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                    snippetFormat === 'html'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  Ordinary HTML
                </button>
                <button
                  type="button"
                  onClick={() => setSnippetFormat('php')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                    snippetFormat === 'php'
                      ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                      : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                  }`}
                >
                  PHP Page
                </button>
                <button
                  type="button"
                  onClick={() =>
                    copyText(
                      'sdk-snippet',
                      snippetFormat === 'html' ? sdkSnippet.html_snippet : sdkSnippet.php_snippet
                    )
                  }
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  {copiedKey === 'sdk-snippet' ? (
                    <Check className="w-3.5 h-3.5" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  {copiedKey === 'sdk-snippet' ? 'Copied' : 'Copy Snippet'}
                </button>
              </div>
            </div>

            <div className="text-xs font-mono text-slate-500 dark:text-slate-400 break-all">
              SRI Integrity: {sdkSnippet.sdk.sri_sha256}
            </div>

            <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800/60 p-4 rounded-lg overflow-x-auto text-slate-800 dark:text-slate-200">
              {snippetFormat === 'html' ? sdkSnippet.html_snippet : sdkSnippet.php_snippet}
            </pre>
          </section>

          {/* Local Two-Origin Demonstration Fixtures */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Local Two-Origin Demonstration Pages &amp; Sample Form Fixtures
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Verify <code>data-src</code> pre-navigation promotion, bounded MutationObserver dynamic frame handling, consent-gated first/last/session persistence, and revocation clearing locally without external network calls:
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 space-y-1.5">
                <div className="font-semibold text-slate-900 dark:text-white">
                  Origin A — Landing Page Fixture
                </div>
                <a
                  href={sdkSnippet.demo_fixtures.landing_page}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-blue-600 dark:text-blue-400 hover:underline break-all block"
                >
                  {sdkSnippet.demo_fixtures.landing_page}
                </a>
              </div>
              <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 space-y-1.5">
                <div className="font-semibold text-slate-900 dark:text-white">
                  Origin B — Sample Embedded Form Fixture
                </div>
                <a
                  href={sdkSnippet.demo_fixtures.iframe_form}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-blue-600 dark:text-blue-400 hover:underline break-all block"
                >
                  {sdkSnippet.demo_fixtures.iframe_form}
                </a>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
