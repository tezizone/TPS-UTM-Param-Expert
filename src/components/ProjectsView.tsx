import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Code2,
  Copy,
  Globe,
  Layers,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sliders,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  COMMON_TIMEZONES,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';
import {
  OPTIONAL_CLICK_ID_KEYS,
  STANDARD_UTM_KEYS,
  type UtmParameterRules,
  type UtmTransformResult,
} from '../shared/utmEngine';

interface ProjectListItem {
  id: number;
  workspace_id: number;
  public_ingest_key: string;
  slug: string;
  name: string;
  primary_landing_url: string;
  timezone: string;
  consent_required: boolean;
  allow_signed_url_mutation: boolean;
  parameter_rules: UtmParameterRules;
  status: 'active' | 'archived';
  verified_domain_count: number;
  total_domain_count: number;
  active_iframe_count: number;
  created_at: string;
  updated_at: string;
}

interface VerifiedDomainItem {
  id: number;
  hostname: string;
  verification_method: 'dns_txt' | 'well_known_file';
  verification_token: string;
  dns_record_host: string;
  well_known_url: string;
  status: 'pending' | 'verified' | 'failed';
  evidence: {
    lookup_target?: string;
    http_status?: number;
    observed_values?: string[];
    resolved_ips?: string[];
    failure_reason?: string;
    checked_at?: string;
    verified?: boolean;
  };
  last_checked_at: string | null;
  verified_at: string | null;
  created_at: string;
}

interface IframeConfigItem {
  id: number;
  dom_element_id: string;
  original_src: string;
  approved_origins: string[];
  enabled: boolean;
  notes: string;
  created_at: string;
  updated_at: string;
}

interface SavedFixtureItem {
  id: number;
  name: string;
  landing_url: string;
  iframe_src: string;
  expected_src: string;
  expected_status: string;
  last_result: Partial<UtmTransformResult>;
  created_at: string;
}

interface ProjectAuditItem {
  id: number;
  action: string;
  target_type: string;
  target_id: string | null;
  actor_username: string;
  meta: Record<string, unknown>;
  created_at: string;
}

interface ProjectDetailPayload {
  project: Omit<
    ProjectListItem,
    'verified_domain_count' | 'total_domain_count' | 'active_iframe_count'
  >;
  domains: VerifiedDomainItem[];
  iframes: IframeConfigItem[];
  fixtures: SavedFixtureItem[];
  integration_settings: Record<string, unknown>;
  audit_history: ProjectAuditItem[];
}

type DetailTab = 'overview' | 'domains' | 'iframes' | 'rules' | 'audit';

export function ProjectsView({
  me,
  creds,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
}) {
  const [projects, setProjects] = useState<ProjectListItem[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null);
  const [detail, setDetail] = useState<ProjectDetailPayload | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create project form
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newLandingUrl, setNewLandingUrl] = useState('');
  const [newTimezone, setNewTimezone] = useState(me.active_workspace.timezone || 'Asia/Kolkata');
  const [newConsent, setNewConsent] = useState(true);
  const [creating, setCreating] = useState(false);

  // Detail edit state
  const [editName, setEditName] = useState('');
  const [editLandingUrl, setEditLandingUrl] = useState('');
  const [editTimezone, setEditTimezone] = useState('Asia/Kolkata');
  const [editConsent, setEditConsent] = useState(true);
  const [editAllowSigned, setEditAllowSigned] = useState(false);
  const [editStatus, setEditStatus] = useState<'active' | 'archived'>('active');
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Rules edit state
  const [includeStandardUtms, setIncludeStandardUtms] = useState(true);
  const [enabledStandardUtms, setEnabledStandardUtms] = useState<string[]>([...STANDARD_UTM_KEYS]);
  const [approvedClickIds, setApprovedClickIds] = useState<string[]>([
    'gclid',
    'fbclid',
    'msclkid',
    'li_fat_id',
  ]);
  const [customKeysInput, setCustomKeysInput] = useState('');

  // Add domain state
  const [domainHostname, setDomainHostname] = useState('');
  const [domainMethod, setDomainMethod] = useState<'dns_txt' | 'well_known_file'>('dns_txt');
  const [verifyingDomainId, setVerifyingDomainId] = useState<number | null>(null);

  // Add iframe state
  const [iframeDomId, setIframeDomId] = useState('');
  const [iframeOriginalSrc, setIframeOriginalSrc] = useState('');
  const [iframeOriginsInput, setIframeOriginsInput] = useState('');
  const [iframeNotes, setIframeNotes] = useState('');

  // Live UTM Transform Preview & Fixture Save
  const [testLandingUrl, setTestLandingUrl] = useState(
    'https://landing.example.com/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch&gclid=abc123'
  );
  const [testIframeSrc, setTestIframeSrc] = useState(
    'https://forms.partner.example/embed?form_id=42#step-1'
  );
  const [transformResult, setTransformResult] = useState<UtmTransformResult | null>(null);
  const [runningTransform, setRunningTransform] = useState(false);
  const [fixtureName, setFixtureName] = useState('');

  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const canWrite = ['owner_admin', 'developer_tester'].includes(me.active_workspace.role);
  const isOwner = me.active_workspace.role === 'owner_admin';

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value).catch(() => {});
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey(null), 1600);
  };

  const loadProjects = useCallback(async () => {
    setLoadingList(true);
    setError(null);
    try {
      const list = await apiRequest<ProjectListItem[]>('/api/v1/projects', { creds });
      setProjects(list);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load projects.');
    } finally {
      setLoadingList(false);
    }
  }, [creds]);

  const loadProjectDetail = useCallback(
    async (projectId: number) => {
      setLoadingDetail(true);
      setError(null);
      try {
        const data = await apiRequest<ProjectDetailPayload>(`/api/v1/projects/${projectId}`, {
          creds,
        });
        setDetail(data);
        setEditName(data.project.name);
        setEditLandingUrl(data.project.primary_landing_url);
        setEditTimezone(data.project.timezone);
        setEditConsent(data.project.consent_required);
        setEditAllowSigned(data.project.allow_signed_url_mutation);
        setEditStatus(data.project.status);
        setIncludeStandardUtms(data.project.parameter_rules.includeStandardUtms);
        setEnabledStandardUtms(
          data.project.parameter_rules.enabledStandardUtms || [...STANDARD_UTM_KEYS]
        );
        setApprovedClickIds(data.project.parameter_rules.approvedClickIds || []);
        setCustomKeysInput((data.project.parameter_rules.customAllowlistKeys || []).join(', '));
        if (data.project.primary_landing_url) {
          setTestLandingUrl(
            `${data.project.primary_landing_url.replace(/\/+$/, '')}/?utm_source=google&utm_medium=cpc&utm_campaign=launch`
          );
        }
        if (data.iframes[0]?.original_src) {
          setTestIframeSrc(data.iframes[0].original_src);
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load project details.');
      } finally {
        setLoadingDetail(false);
      }
    },
    [creds]
  );

  // Reload list & clear selection when active workspace changes
  useEffect(() => {
    setSelectedProjectId(null);
    setDetail(null);
    setNewTimezone(me.active_workspace.timezone || 'Asia/Kolkata');
    loadProjects();
  }, [loadProjects, me.active_workspace.id, me.active_workspace.timezone]);

  useEffect(() => {
    if (selectedProjectId !== null) {
      setConfirmDelete(false);
      setTransformResult(null);
      loadProjectDetail(selectedProjectId);
    }
  }, [selectedProjectId, loadProjectDetail]);

  const handleCreateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setCreating(true);
    try {
      const created = await apiRequest<ProjectListItem>('/api/v1/projects', {
        method: 'POST',
        creds,
        body: {
          name: newName,
          primary_landing_url: newLandingUrl,
          timezone: newTimezone,
          consent_required: newConsent,
        },
      });
      setNewName('');
      setNewLandingUrl('');
      setShowCreateForm(false);
      setNotice(`Project "${created.name}" created.`);
      await loadProjects();
      setSelectedProjectId(created.id);
      setActiveTab('overview');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create project.');
    } finally {
      setCreating(false);
    }
  };

  const handleUpdateProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}`, {
        method: 'PATCH',
        creds,
        body: {
          name: editName,
          primary_landing_url: editLandingUrl,
          timezone: editTimezone,
          consent_required: editConsent,
          allow_signed_url_mutation: editAllowSigned,
          status: editStatus,
        },
      });
      setNotice('Project configuration updated.');
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update project.');
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setNotice(null);
    const customAllowlistKeys = customKeysInput
      .split(/[\s,]+/)
      .map((k) => k.trim())
      .filter(Boolean);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}`, {
        method: 'PATCH',
        creds,
        body: {
          allow_signed_url_mutation: editAllowSigned,
          parameter_rules: {
            includeStandardUtms,
            enabledStandardUtms,
            approvedClickIds,
            customAllowlistKeys,
          },
        },
      });
      setNotice('Parameter transfer rules saved.');
      await loadProjectDetail(detail.project.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save parameter rules.');
    }
  };

  const handleDeleteProject = async () => {
    if (!detail) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}`, {
        method: 'DELETE',
        creds,
      });
      setSelectedProjectId(null);
      setDetail(null);
      setNotice(`Project "${detail.project.name}" deleted.`);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete project.');
    }
  };

  const handleAddDomain = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/domains`, {
        method: 'POST',
        creds,
        body: {
          hostname: domainHostname,
          verification_method: domainMethod,
        },
      });
      setDomainHostname('');
      setNotice('Domain registered in pending state. Publish the token and run ownership verification.');
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add domain.');
    }
  };

  const handleVerifyDomain = async (domainId: number) => {
    if (!detail) return;
    setError(null);
    setNotice(null);
    setVerifyingDomainId(domainId);
    try {
      const res = await apiRequest<{ status: string; hostname: string }>(
        `/api/v1/projects/${detail.project.id}/domains/${domainId}/verify`,
        { method: 'POST', creds }
      );
      setNotice(
        res.status === 'verified'
          ? `Ownership verified for ${res.hostname}.`
          : `Verification check completed for ${res.hostname}: status is ${res.status}. See recorded evidence below.`
      );
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Domain verification request failed.');
    } finally {
      setVerifyingDomainId(null);
    }
  };

  const handleDeleteDomain = async (domainId: number) => {
    if (!detail) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/domains/${domainId}`, {
        method: 'DELETE',
        creds,
      });
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete domain.');
    }
  };

  const handleAddIframe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/iframes`, {
        method: 'POST',
        creds,
        body: {
          dom_element_id: iframeDomId,
          original_src: iframeOriginalSrc,
          approved_origins: iframeOriginsInput,
          enabled: true,
          notes: iframeNotes,
        },
      });
      setIframeDomId('');
      setIframeOriginalSrc('');
      setIframeOriginsInput('');
      setIframeNotes('');
      setNotice('Iframe target configuration saved.');
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add iframe configuration.');
    }
  };

  const handleToggleIframe = async (iframe: IframeConfigItem) => {
    if (!detail) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/iframes/${iframe.id}`, {
        method: 'PATCH',
        creds,
        body: { enabled: !iframe.enabled },
      });
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update iframe status.');
    }
  };

  const handleDeleteIframe = async (iframeId: number) => {
    if (!detail) return;
    setError(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/iframes/${iframeId}`, {
        method: 'DELETE',
        creds,
      });
      await loadProjectDetail(detail.project.id);
      await loadProjects();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove iframe configuration.');
    }
  };

  const handleRunTransform = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    setRunningTransform(true);
    try {
      const result = await apiRequest<UtmTransformResult>('/api/v1/utm/transform', {
        method: 'POST',
        creds,
        body: {
          project_id: detail.project.id,
          landing_url: testLandingUrl,
          iframe_src: testIframeSrc,
        },
      });
      setTransformResult(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'UTM transformation request failed.');
    } finally {
      setRunningTransform(false);
    }
  };

  const handleSaveFixture = async () => {
    if (!detail || !fixtureName.trim()) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/fixtures`, {
        method: 'POST',
        creds,
        body: {
          name: fixtureName.trim(),
          landing_url: testLandingUrl,
          iframe_src: testIframeSrc,
        },
      });
      setFixtureName('');
      setNotice('Fixture evaluated and saved to project.');
      await loadProjectDetail(detail.project.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save fixture.');
    }
  };

  const handleDeleteFixture = async (fixtureId: number) => {
    if (!detail) return;
    try {
      await apiRequest(`/api/v1/projects/${detail.project.id}/fixtures/${fixtureId}`, {
        method: 'DELETE',
        creds,
      });
      await loadProjectDetail(detail.project.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete fixture.');
    }
  };

  const toggleKey = (list: string[], setList: (next: string[]) => void, key: string) => {
    if (list.includes(key)) setList(list.filter((k) => k !== key));
    else setList([...list, key]);
  };

  // ==================== PROJECT LIST VIEW ====================
  if (selectedProjectId === null) {
    return (
      <div className="space-y-6">
        <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Projects &amp; Verified Domains
            </h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
              Workspace-isolated project registries, DNS/file domain ownership verification, iframe targets, and deterministic UTM transfer rules.
            </p>
          </div>
          {canWrite && (
            <button
              type="button"
              onClick={() => setShowCreateForm((v) => !v)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {showCreateForm ? 'Cancel' : 'New Project'}
            </button>
          )}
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

        {showCreateForm && canWrite && (
          <form
            onSubmit={handleCreateProject}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Create Project in {me.active_workspace.name}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="proj-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Project Name
                </label>
                <input
                  id="proj-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  placeholder="e.g. Q4 Lead Generation Portal"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="proj-url" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Primary Landing URL (Optional)
                </label>
                <input
                  id="proj-url"
                  type="url"
                  placeholder="https://landing.example.com"
                  value={newLandingUrl}
                  onChange={(e) => setNewLandingUrl(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <div>
                <label htmlFor="proj-tz" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Project Display Timezone
                </label>
                <select
                  id="proj-tz"
                  value={newTimezone}
                  onChange={(e) => setNewTimezone(e.target.value)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz}>
                      {tz}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newConsent}
                  onChange={(e) => setNewConsent(e.target.checked)}
                />
                Require visitor consent before analytics tracking (recommended default)
              </label>
              <button
                type="submit"
                disabled={creating}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {creating ? 'Creating...' : 'Create Project'}
              </button>
            </div>
          </form>
        )}

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Workspace Projects ({projects.length})
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400">
              Scoped to {me.active_workspace.name}
            </span>
          </div>

          {loadingList ? (
            <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
              Loading projects...
            </div>
          ) : projects.length === 0 ? (
            <div className="p-8 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                No projects configured in this workspace yet
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create a project to verify authorized domains, configure iframe targets, and test deterministic UTM transfer rules.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-6">Project</th>
                    <th className="py-3 px-4">Verified Domains</th>
                    <th className="py-3 px-4">Active Iframes</th>
                    <th className="py-3 px-4">Timezone</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-6 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {projects.map((p) => (
                    <tr
                      key={p.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                    >
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-slate-900 dark:text-white">{p.name}</div>
                        <div className="text-slate-500 dark:text-slate-400 font-mono text-[11px] mt-0.5">
                          {p.primary_landing_url || 'No primary landing URL set'} · {p.public_ingest_key.slice(0, 14)}…
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {p.verified_domain_count} / {p.total_domain_count}
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                        {p.active_iframe_count}
                      </td>
                      <td className="py-3.5 px-4 font-mono text-slate-600 dark:text-slate-400">
                        {p.timezone}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={
                            p.status === 'active'
                              ? 'font-medium text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {p.status === 'active' ? 'Active' : 'Archived'}
                        </span>
                      </td>
                      <td className="py-3.5 px-6 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedProjectId(p.id);
                            setActiveTab('overview');
                          }}
                          className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          Manage Project
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  // ==================== PROJECT DETAIL VIEW ====================
  const integrationJson = detail ? JSON.stringify(detail.integration_settings, null, 2) : '';
  const exampleIframeMarkup = detail
    ? (detail.iframes.length > 0
        ? detail.iframes
            .map(
              (f) =>
                `<iframe\n  id="${f.dom_element_id}"\n  src="${f.original_src}"\n  data-tps-project="${detail.project.public_ingest_key}"\n  loading="lazy"\n></iframe>`
            )
            .join('\n\n')
        : `<iframe\n  id="lead-capture-frame"\n  src="https://forms.partner.example/embed"\n  data-tps-project="${detail.project.public_ingest_key}"\n  loading="lazy"\n></iframe>`)
    : '';

  return (
    <div className="space-y-6">
      {/* Header & Back Breadcrumb */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 space-y-3">
        <button
          type="button"
          onClick={() => {
            setSelectedProjectId(null);
            setDetail(null);
          }}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Back to Projects
        </button>

        {detail && (
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                {detail.project.name}
              </h1>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono">Key: {detail.project.public_ingest_key}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">TZ: {detail.project.timezone}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {detail.domains.filter((d) => d.status === 'verified').length} verified domains
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  {detail.iframes.filter((i) => i.enabled).length} enabled iframes
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadProjectDetail(detail.project.id)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer self-start lg:self-auto"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Refresh
            </button>
          </div>
        )}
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

      {/* Detail Tabs */}
      <nav
        className="flex flex-wrap items-center gap-1 border-b border-slate-200 dark:border-slate-800"
        aria-label="Project detail sections"
      >
        {(
          [
            { id: 'overview', label: 'Overview & Integration', icon: Code2 },
            {
              id: 'domains',
              label: `Verified Domains (${detail?.domains.length ?? 0})`,
              icon: Globe,
            },
            {
              id: 'iframes',
              label: `Iframe Targets (${detail?.iframes.length ?? 0})`,
              icon: Layers,
            },
            { id: 'rules', label: 'Parameter Rules & Engine', icon: Sliders },
            {
              id: 'audit',
              label: `Audit History (${detail?.audit_history.length ?? 0})`,
              icon: ShieldCheck,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer whitespace-nowrap ${
                active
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

      {loadingDetail || !detail ? (
        <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
          Loading project detail...
        </div>
      ) : (
        <>
          {/* TAB 1: OVERVIEW & COPYABLE INTEGRATION SETTINGS */}
          {activeTab === 'overview' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <form
                onSubmit={handleUpdateProject}
                className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
              >
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Project Settings
                </h2>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Project Name
                  </label>
                  <input
                    type="text"
                    required
                    disabled={!canWrite}
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Primary Landing URL
                  </label>
                  <input
                    type="url"
                    disabled={!canWrite}
                    value={editLandingUrl}
                    onChange={(e) => setEditLandingUrl(e.target.value)}
                    placeholder="https://landing.example.com"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Display Timezone
                    </label>
                    <select
                      disabled={!canWrite}
                      value={editTimezone}
                      onChange={(e) => setEditTimezone(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                    >
                      {COMMON_TIMEZONES.map((tz) => (
                        <option key={tz} value={tz}>
                          {tz}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Status
                    </label>
                    <select
                      disabled={!canWrite}
                      value={editStatus}
                      onChange={(e) => setEditStatus(e.target.value as 'active' | 'archived')}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                    >
                      <option value="active">Active</option>
                      <option value="archived">Archived</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canWrite}
                      checked={editConsent}
                      onChange={(e) => setEditConsent(e.target.checked)}
                    />
                    Require visitor consent before analytics ingestion
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canWrite}
                      checked={editAllowSigned}
                      onChange={(e) => setEditAllowSigned(e.target.checked)}
                    />
                    Explicitly allow mutating signed iframe URLs (leave unchecked unless target validates unsigned UTM additions)
                  </label>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
                  {canWrite && (
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                    >
                      Save Project Settings
                    </button>
                  )}

                  {isOwner && (
                    <div>
                      {!confirmDelete ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDelete(true)}
                          className="text-xs font-medium text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                        >
                          Delete Project
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleDeleteProject}
                            className="px-3 py-1.5 text-xs font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 cursor-pointer"
                          >
                            Confirm Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDelete(false)}
                            className="text-xs text-slate-500 hover:underline cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </form>

              <div className="lg:col-span-6 space-y-6">
                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Example Integration Settings (JSON)
                    </h2>
                    <button
                      type="button"
                      onClick={() => copyText('integration-json', integrationJson)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'integration-json' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'integration-json' ? 'Copied' : 'Copy JSON'}
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Share this configuration contract with frontend engineers. The downloadable ≤15 KB tracking SDK script is scheduled for Batch 04.
                  </p>
                  <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800/60 p-4 rounded-lg overflow-x-auto text-slate-700 dark:text-slate-200 max-h-64">
                    {integrationJson}
                  </pre>
                </section>

                <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Example Target Iframe Markup
                    </h2>
                    <button
                      type="button"
                      onClick={() => copyText('iframe-html', exampleIframeMarkup)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {copiedKey === 'iframe-html' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedKey === 'iframe-html' ? 'Copied' : 'Copy HTML'}
                    </button>
                  </div>
                  <pre className="text-[11px] font-mono bg-slate-50 dark:bg-slate-800/60 p-4 rounded-lg overflow-x-auto text-slate-700 dark:text-slate-200">
                    {exampleIframeMarkup}
                  </pre>
                </section>
              </div>
            </div>
          )}

          {/* TAB 2: VERIFIED DOMAINS */}
          {activeTab === 'domains' && (
            <div className="space-y-6">
              {canWrite && (
                <form
                  onSubmit={handleAddDomain}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
                >
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Register Authorized Domain
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Domains always start in pending state and transition to verified strictly upon live DNS TXT or HTTPS .well-known file evidence.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
                    <input
                      type="text"
                      required
                      placeholder="landing.example.com"
                      value={domainHostname}
                      onChange={(e) => setDomainHostname(e.target.value)}
                      className="md:col-span-6 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <select
                      value={domainMethod}
                      onChange={(e) =>
                        setDomainMethod(e.target.value as 'dns_txt' | 'well_known_file')
                      }
                      className="md:col-span-4 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="dns_txt">DNS TXT Record (_tps-utm-verify)</option>
                      <option value="well_known_file">HTTPS .well-known Verification File</option>
                    </select>
                    <button
                      type="submit"
                      className="md:col-span-2 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                    >
                      Add Domain
                    </button>
                  </div>
                </form>
              )}

              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Authorized Domains ({detail.domains.length})
                  </h2>
                </div>
                {detail.domains.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                    No authorized domains added yet.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {detail.domains.map((dom) => (
                      <div key={dom.id} className="p-5 sm:px-6 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2.5 text-sm">
                              <span className="font-mono font-semibold text-slate-900 dark:text-white">
                                {dom.hostname}
                              </span>
                              <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                                ·
                              </span>
                              <span
                                className={`text-xs font-semibold ${
                                  dom.status === 'verified'
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : dom.status === 'failed'
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {dom.status === 'verified'
                                  ? 'Verified'
                                  : dom.status === 'failed'
                                    ? 'Verification Failed'
                                    : 'Pending Verification'}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                              Method:{' '}
                              {dom.verification_method === 'dns_txt'
                                ? `DNS TXT on ${dom.dns_record_host}`
                                : `HTTPS File at ${dom.well_known_url}`}
                              {dom.last_checked_at && (
                                <>
                                  {' · '}Last checked:{' '}
                                  <span className="font-mono tabular-nums">
                                    {formatUtcInTimezone(
                                      dom.last_checked_at,
                                      detail.project.timezone
                                    )}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>

                          {canWrite && (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={verifyingDomainId === dom.id}
                                onClick={() => handleVerifyDomain(dom.id)}
                                className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                              >
                                {verifyingDomainId === dom.id
                                  ? 'Checking Live Evidence...'
                                  : 'Verify Ownership'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteDomain(dom.id)}
                                aria-label={`Remove ${dom.hostname}`}
                                className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="p-3.5 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-500 dark:text-slate-400">
                              Required Ownership Token
                            </span>
                            <button
                              type="button"
                              onClick={() => copyText(`dom-${dom.id}`, dom.verification_token)}
                              className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 cursor-pointer"
                            >
                              {copiedKey === `dom-${dom.id}` ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              {copiedKey === `dom-${dom.id}` ? 'Copied' : 'Copy Token'}
                            </button>
                          </div>
                          <code className="block font-mono text-slate-900 dark:text-white break-all">
                            {dom.verification_token}
                          </code>
                          {dom.evidence?.failure_reason && (
                            <p className="text-red-600 dark:text-red-400 pt-1">
                              Evidence: {dom.evidence.failure_reason}
                            </p>
                          )}
                          {dom.evidence?.verified && (
                            <p className="text-emerald-600 dark:text-emerald-400 pt-1 font-mono">
                              Verified against {dom.evidence.lookup_target}
                              {dom.evidence.http_status
                                ? ` (HTTP ${dom.evidence.http_status})`
                                : ''}
                            </p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 3: IFRAME TARGETS */}
          {activeTab === 'iframes' && (
            <div className="space-y-6">
              {canWrite && (
                <form
                  onSubmit={handleAddIframe}
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
                >
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Add Iframe Target Configuration
                  </h2>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Custom DOM Element ID
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="e.g. booking-iframe-main"
                        value={iframeDomId}
                        onChange={(e) => setIframeDomId(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Original Iframe SRC (HTTP(S) or Relative Path)
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="https://forms.partner.example/embed?form_id=42"
                        value={iframeOriginalSrc}
                        onChange={(e) => setIframeOriginalSrc(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Approved Destination Origins (comma-separated)
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="https://forms.partner.example, https://checkout.partner.example"
                        value={iframeOriginsInput}
                        onChange={(e) => setIframeOriginsInput(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Notes (Optional)
                      </label>
                      <input
                        type="text"
                        placeholder="Primary lead capture embed"
                        value={iframeNotes}
                        onChange={(e) => setIframeNotes(e.target.value)}
                        className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                  >
                    Save Iframe Configuration
                  </button>
                </form>
              )}

              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Configured Iframes ({detail.iframes.length})
                  </h2>
                </div>
                {detail.iframes.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                    No iframe targets configured yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-3 px-6">DOM ID</th>
                          <th className="py-3 px-4">Original SRC</th>
                          <th className="py-3 px-4">Approved Origins</th>
                          <th className="py-3 px-4">Enabled</th>
                          {canWrite && <th className="py-3 px-6 text-right">Actions</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {detail.iframes.map((ifr) => (
                          <tr key={ifr.id}>
                            <td className="py-3.5 px-6 font-mono font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                              #{ifr.dom_element_id}
                            </td>
                            <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300 max-w-xs truncate">
                              {ifr.original_src}
                            </td>
                            <td className="py-3.5 px-4 font-mono text-slate-500 dark:text-slate-400">
                              {ifr.approved_origins.join(', ')}
                            </td>
                            <td className="py-3.5 px-4">
                              <span
                                className={
                                  ifr.enabled
                                    ? 'font-medium text-emerald-600 dark:text-emerald-400'
                                    : 'text-slate-500'
                                }
                              >
                                {ifr.enabled ? 'Enabled' : 'Disabled'}
                              </span>
                            </td>
                            {canWrite && (
                              <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                                <button
                                  type="button"
                                  onClick={() => handleToggleIframe(ifr)}
                                  className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                                >
                                  {ifr.enabled ? 'Disable' : 'Enable'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteIframe(ifr.id)}
                                  className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                >
                                  Remove
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 4: PARAMETER RULES, LIVE ENGINE & SAVED FIXTURES */}
          {activeTab === 'rules' && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Parameter Rules Editor */}
                <form
                  onSubmit={handleSaveRules}
                  className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
                >
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Parameter Transfer Rules
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Incoming first non-empty approved value wins; unrelated iframe params and #fragments are preserved.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="flex items-center gap-2 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canWrite}
                        checked={includeStandardUtms}
                        onChange={(e) => setIncludeStandardUtms(e.target.checked)}
                      />
                      Include Standard UTM Keys
                    </label>
                    {includeStandardUtms && (
                      <div className="grid grid-cols-2 gap-1.5 pl-5">
                        {STANDARD_UTM_KEYS.map((key) => (
                          <label
                            key={key}
                            className="flex items-center gap-1.5 text-xs font-mono text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              disabled={!canWrite}
                              checked={enabledStandardUtms.includes(key)}
                              onChange={() =>
                                toggleKey(enabledStandardUtms, setEnabledStandardUtms, key)
                              }
                            />
                            {key}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="space-y-2">
                    <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                      Approved Optional Click IDs
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {OPTIONAL_CLICK_ID_KEYS.map((key) => (
                        <label
                          key={key}
                          className="flex items-center gap-1.5 text-xs font-mono text-slate-600 dark:text-slate-300 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            disabled={!canWrite}
                            checked={approvedClickIds.includes(key)}
                            onChange={() => toggleKey(approvedClickIds, setApprovedClickIds, key)}
                          />
                          {key}
                        </label>
                      ))}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Custom Allowlisted Parameter Keys (comma-separated)
                    </label>
                    <input
                      type="text"
                      disabled={!canWrite}
                      placeholder="partner_id, ref_code, campaign_tier"
                      value={customKeysInput}
                      onChange={(e) => setCustomKeysInput(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canWrite}
                      checked={editAllowSigned}
                      onChange={(e) => setEditAllowSigned(e.target.checked)}
                    />
                    Allow mutating signed URLs (signature / X-Amz-Signature / hmac)
                  </label>

                  {canWrite && (
                    <button
                      type="submit"
                      className="w-full px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                    >
                      Save Parameter Rules
                    </button>
                  )}
                </form>

                {/* Live Server-Side UTM Transfer Tester */}
                <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
                  <div>
                    <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                      Deterministic UTM Transfer Engine Preview
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Executes <code className="font-mono">POST /api/v1/utm/transform</code> using this project&apos;s saved rules and enabled iframe approved origins.
                    </p>
                  </div>

                  <form onSubmit={handleRunTransform} className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Incoming Landing Page URL
                      </label>
                      <input
                        type="text"
                        required
                        value={testLandingUrl}
                        onChange={(e) => setTestLandingUrl(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Target Iframe SRC (absolute or relative)
                      </label>
                      <input
                        type="text"
                        required
                        value={testIframeSrc}
                        onChange={(e) => setTestIframeSrc(e.target.value)}
                        className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="submit"
                        disabled={runningTransform}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5" />
                        {runningTransform ? 'Evaluating...' : 'Run Transform'}
                      </button>
                      {canWrite && (
                        <>
                          <input
                            type="text"
                            placeholder="Fixture name to save..."
                            value={fixtureName}
                            onChange={(e) => setFixtureName(e.target.value)}
                            className="flex-1 min-w-44 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                          />
                          <button
                            type="button"
                            disabled={!fixtureName.trim()}
                            onClick={handleSaveFixture}
                            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                          >
                            Save Fixture
                          </button>
                        </>
                      )}
                    </div>
                  </form>

                  {transformResult && (
                    <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-800/60 space-y-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-slate-900 dark:text-white">
                          Status: {transformResult.status} · Mutated:{' '}
                          {transformResult.mutated ? 'Yes' : 'No'}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyText('output-url', transformResult.outputUrl)}
                          className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 cursor-pointer"
                        >
                          {copiedKey === 'output-url' ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedKey === 'output-url' ? 'Copied' : 'Copy Output URL'}
                        </button>
                      </div>

                      <div className="font-mono break-all p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100">
                        {transformResult.outputUrl}
                      </div>

                      {transformResult.validationError && (
                        <p className="text-red-600 dark:text-red-400">
                          Validation Note: {transformResult.validationError}
                        </p>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] font-mono">
                        <div>
                          <span className="text-slate-500 block mb-1">Applied Params</span>
                          <pre className="text-slate-700 dark:text-slate-300 overflow-x-auto">
                            {JSON.stringify(transformResult.appliedParams, null, 2)}
                          </pre>
                        </div>
                        <div className="space-y-1 text-slate-600 dark:text-slate-300">
                          <div>
                            Preserved existing params: {transformResult.preservedParams.length}
                          </div>
                          <div>
                            Skipped blanks:{' '}
                            {transformResult.skippedBlankKeys.length > 0
                              ? transformResult.skippedBlankKeys.join(', ')
                              : 'none'}
                          </div>
                          <div>
                            Removed duplicates:{' '}
                            {transformResult.removedDuplicateKeys.length > 0
                              ? transformResult.removedDuplicateKeys.join(', ')
                              : 'none'}
                          </div>
                          <div>
                            Fragment: {transformResult.fragmentPreserved || 'none'}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              </div>

              {/* Saved Project Fixtures */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                    Saved Project Test Fixtures ({detail.fixtures.length})
                  </h2>
                </div>
                {detail.fixtures.length === 0 ? (
                  <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                    No saved project fixtures yet. Use the preview above to evaluate and store regression fixtures.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                          <th className="py-2.5 px-6">Fixture</th>
                          <th className="py-2.5 px-4">Expected Status</th>
                          <th className="py-2.5 px-4">Expected Output</th>
                          {canWrite && <th className="py-2.5 px-6 text-right">Action</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {detail.fixtures.map((f) => (
                          <tr key={f.id}>
                            <td className="py-3 px-6 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                              {f.name}
                            </td>
                            <td className="py-3 px-4 font-mono text-slate-600 dark:text-slate-300">
                              {f.expected_status}
                            </td>
                            <td className="py-3 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400 max-w-md truncate">
                              {f.expected_src}
                            </td>
                            {canWrite && (
                              <td className="py-3 px-6 text-right">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteFixture(f.id)}
                                  className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                                >
                                  Delete
                                </button>
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </div>
          )}

          {/* TAB 5: PROJECT AUDIT HISTORY */}
          {activeTab === 'audit' && (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Project Configuration &amp; Verification Audit History
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Stored in UTC and displayed in project timezone ({detail.project.timezone}).
                </p>
              </div>
              {detail.audit_history.length === 0 ? (
                <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                  No project audit events recorded yet.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                        <th className="py-2.5 px-6">Action</th>
                        <th className="py-2.5 px-4">Actor</th>
                        <th className="py-2.5 px-4">Sanitized Details</th>
                        <th className="py-2.5 px-6 text-right">
                          Timestamp ({detail.project.timezone})
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {detail.audit_history.map((log) => (
                        <tr key={log.id}>
                          <td className="py-3 px-6 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap">
                            {log.action}
                          </td>
                          <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {log.actor_username}
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {Object.keys(log.meta).length > 0 ? JSON.stringify(log.meta) : '—'}
                          </td>
                          <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatUtcInTimezone(log.created_at, detail.project.timezone)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
