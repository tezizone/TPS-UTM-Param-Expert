import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FlaskConical,
  History,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  ServerOff,
  ShieldAlert,
  Terminal,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';
import {
  OPTIONAL_CLICK_ID_KEYS,
  STANDARD_UTM_KEYS,
  type UtmParameterRules,
} from '../shared/utmEngine';
import {
  evaluatePreviewPermission,
  runOfflineSimulation,
  SIMULATED_DEVICE_PROFILES,
  type DeviceProfile,
  type EvidenceStageId,
  type EvidenceStageRecord,
  type EvidenceState,
  type OfflineSimulationOutput,
} from '../shared/utmTester';

interface ProjectItem {
  id: number;
  name: string;
  primary_landing_url: string;
  timezone: string;
  allow_signed_url_mutation: boolean;
  parameter_rules: UtmParameterRules;
}

interface ProjectIframeConfig {
  id: number;
  dom_element_id: string;
  original_src: string;
  approved_origins: string[];
  enabled: boolean;
}

interface ProjectDetailResponse {
  id: number;
  name: string;
  primary_landing_url: string;
  allow_signed_url_mutation: boolean;
  parameter_rules: UtmParameterRules;
  domains: Array<{ id: number; hostname: string; status: string }>;
  iframes: ProjectIframeConfig[];
}

interface ManualObservationRecord {
  id: number;
  stage: EvidenceStageId;
  state: EvidenceState;
  source: string;
  automated: boolean;
  observed_value: string;
  notes: string;
  actor_username: string | null;
  created_at: string;
}

interface SavedTestRunSummary {
  id: number;
  workspace_id: number;
  project_id: number;
  project_name: string | null;
  mode: 'simulation' | 'manual_devtools' | 'worker_job';
  overall_status: EvidenceState;
  landing_url: string;
  iframe_dom_id: string;
  original_iframe_src: string;
  expected_iframe_src: string;
  selected_keys: string[];
  device_profile: Record<string, unknown>;
  notes: string;
  stages: EvidenceStageRecord[];
  is_live_analytics: false;
  observation_count: number;
  created_at: string;
  updated_at: string;
}

interface SavedTestRunDetail extends SavedTestRunSummary {
  simulation_result: Partial<OfflineSimulationOutput>;
  observations: ManualObservationRecord[];
  preview_permission: {
    permitted: boolean;
    reason: string;
    isLocalDemoFixture: boolean;
  };
}

interface WorkerStatusData {
  worker_available: boolean;
  browser_support_available: boolean;
  playwright_worker_enabled: boolean;
  scheduled_batch: string;
  status: string;
  active_workers: Array<{
    worker_id: string;
    status: string;
    browser_engine: string;
    browser_version: string;
    max_concurrency: number;
    active_jobs: number;
    last_seen_at: string;
  }>;
  max_concurrency: number;
  default_timeout_ms: number;
  active_jobs: number;
  message: string;
}

interface WorkerJobRecord {
  id: number;
  workspace_id: number;
  project_id: number;
  project_name: string | null;
  test_run_id: number | null;
  status: string;
  overall_status: EvidenceState;
  termination_reason: string;
  target_url: string;
  iframe_dom_id: string;
  expected_iframe_src: string;
  observed_parent_url: string;
  observed_iframe_src: string;
  attempt_number: number;
  retry_of_job_id: number | null;
  timeout_ms: number;
  worker_id: string | null;
  error_code: string;
  error_message: string;
  stages: EvidenceStageRecord[];
  result: {
    frame_requests?: Array<{
      url: string;
      method: string;
      status: number | null;
      location: string | null;
      isRedirect: boolean;
      blockedByEgress?: boolean;
      egressBlockCode?: string;
    }>;
    lost_redirect_params?: string[];
    frame_blocking?: { blocked: boolean; header: string | null; reason: string | null };
    timing_ms?: { totalMs?: number; parentLoadMs?: number; iframeObservedMs?: number };
    timed_out?: boolean;
  };
  redacted_console: Array<{ level: string; text: string; timestampMs?: number }>;
  artifact_count: number;
  artifacts?: Array<{
    id: number;
    artifact_type: string;
    mime_type: string;
    byte_size: number;
    sha256: string;
    redacted: boolean;
    summary: string;
    content_text: string;
    created_at: string;
  }>;
  created_at: string;
  completed_at: string | null;
}

const DEFAULT_SELECTED_KEYS = [...STANDARD_UTM_KEYS, 'gclid', 'fbclid'];
const EVIDENCE_STATES: readonly EvidenceState[] = ['Pass', 'Fail', 'Partial', 'Blocked', 'Not tested'];

function statusTextClass(state: EvidenceState): string {
  switch (state) {
    case 'Pass':
      return 'text-emerald-700 dark:text-emerald-400';
    case 'Fail':
      return 'text-rose-700 dark:text-rose-400';
    case 'Blocked':
      return 'text-amber-700 dark:text-amber-400';
    case 'Partial':
      return 'text-blue-700 dark:text-blue-400';
    default:
      return 'text-slate-500 dark:text-slate-400';
  }
}

function sourceLabel(source: string): string {
  switch (source) {
    case 'simulation':
      return 'Offline Simulation';
    case 'manual_devtools':
      return 'Manual DevTools';
    case 'manual_user':
      return 'Manual User';
    case 'automated_worker':
      return 'Automated Worker';
    default:
      return 'Unverified';
  }
}

async function downloadRunJsonEvidence(runId: number, creds: ApiCallCredentials): Promise<void> {
  const headers: Record<string, string> = {};
  if (creds.sessionToken) {
    headers.Authorization = `Bearer ${creds.sessionToken}`;
  }
  const response = await fetch(`/api/v1/tests/runs/${runId}/export.json`, { headers });
  if (!response.ok) {
    throw new Error(`Export failed with HTTP ${response.status}.`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tps-utm-evidence-run-${runId}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function UtmTesterView({
  me,
  creds,
  onOpenHistory,
  onNavigateProjects,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onOpenHistory: (runId?: number) => void;
  onNavigateProjects: () => void;
}) {
  const canWrite = me.active_workspace.role !== 'read_only';

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<number | ''>('');
  const [projectDetail, setProjectDetail] = useState<ProjectDetailResponse | null>(null);
  const [workerStatus, setWorkerStatus] = useState<WorkerStatusData | null>(null);
  const [workerJobs, setWorkerJobs] = useState<WorkerJobRecord[]>([]);
  const [selectedWorkerJob, setSelectedWorkerJob] = useState<WorkerJobRecord | null>(null);
  const [runningLiveJob, setRunningLiveJob] = useState(false);
  const [refreshingWorker, setRefreshingWorker] = useState(false);
  const [workerActionMsg, setWorkerActionMsg] = useState<string | null>(null);

  const [landingUrl, setLandingUrl] = useState(
    'https://www.example.com/offer?utm_source=google&utm_medium=cpc&utm_campaign=spring_launch&gclid=demo_gclid_981'
  );
  const [iframeDomId, setIframeDomId] = useState('lead-capture-frame');
  const [originalIframeSrc, setOriginalIframeSrc] = useState(
    'https://forms.example.com/embed/lead?form_id=42#step1'
  );
  const [selectedKeys, setSelectedKeys] = useState<string[]>(DEFAULT_SELECTED_KEYS);
  const [customKeysInput, setCustomKeysInput] = useState('');
  const [deviceProfileId, setDeviceProfileId] = useState<DeviceProfile['id']>('desktop_chrome');
  const [notes, setNotes] = useState('');

  const [simulation, setSimulation] = useState<OfflineSimulationOutput | null>(null);
  const [savedRun, setSavedRun] = useState<SavedTestRunDetail | null>(null);
  const [savingRun, setSavingRun] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [previewEnabled, setPreviewEnabled] = useState(false);

  // Manual observation form state (for the active saved run)
  const [obsStage, setObsStage] = useState<EvidenceStageId>('observed_iframe_src');
  const [obsState, setObsState] = useState<EvidenceState>('Pass');
  const [obsSource, setObsSource] = useState<'manual_devtools' | 'manual_user'>('manual_devtools');
  const [obsValue, setObsValue] = useState('');
  const [obsNotes, setObsNotes] = useState('');
  const [savingObs, setSavingObs] = useState(false);

  const refreshWorkerState = useCallback(async () => {
    setRefreshingWorker(true);
    try {
      const [statusData, jobsData] = await Promise.all([
        apiRequest<WorkerStatusData>('/api/v1/tests/worker/status', { creds }),
        apiRequest<{ jobs: WorkerJobRecord[] }>(
          `/api/v1/tests/worker/jobs?workspace_id=${me.active_workspace.id}`,
          { creds }
        ),
      ]);
      setWorkerStatus(statusData);
      setWorkerJobs(jobsData.jobs || []);
    } catch {
      setWorkerStatus(null);
    } finally {
      setRefreshingWorker(false);
    }
  }, [creds, me.active_workspace.id]);

  useEffect(() => {
    apiRequest<ProjectItem[]>(`/api/v1/projects?workspace_id=${me.active_workspace.id}`, { creds })
      .then((list) => {
        setProjects(list);
        if (list.length > 0) {
          setSelectedProjectId((prev) =>
            prev && list.some((p) => p.id === prev) ? prev : list[0].id
          );
        } else {
          setSelectedProjectId('');
          setProjectDetail(null);
        }
      })
      .catch(() => setProjects([]));

    void refreshWorkerState();
  }, [creds, me.active_workspace.id, refreshWorkerState]);

  useEffect(() => {
    if (!selectedProjectId) {
      setProjectDetail(null);
      return;
    }
    apiRequest<ProjectDetailResponse>(`/api/v1/projects/${selectedProjectId}`, { creds })
      .then(setProjectDetail)
      .catch(() => setProjectDetail(null));
  }, [creds, selectedProjectId]);

  const projectApprovedOrigins = useMemo(() => {
    if (!projectDetail) return [];
    const set = new Set<string>();
    const matching = projectDetail.iframes.filter(
      (i) => i.enabled && i.dom_element_id === iframeDomId.trim()
    );
    const sourceIframes =
      matching.length > 0 ? matching : projectDetail.iframes.filter((i) => i.enabled);
    for (const f of sourceIframes) {
      for (const o of f.approved_origins || []) {
        set.add(o.toLowerCase());
      }
      try {
        const u = new URL(f.original_src);
        if (u.protocol === 'http:' || u.protocol === 'https:') {
          set.add(u.origin.toLowerCase());
        }
      } catch {
        // ignore relative
      }
    }
    for (const d of projectDetail.domains || []) {
      if (d.status === 'verified') {
        set.add(`https://${d.hostname.toLowerCase()}`);
        set.add(`http://${d.hostname.toLowerCase()}`);
      }
    }
    return Array.from(set);
  }, [projectDetail, iframeDomId]);

  const effectiveSelectedKeys = useMemo(() => {
    const extras = customKeysInput
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    return Array.from(new Set([...selectedKeys, ...extras]));
  }, [selectedKeys, customKeysInput]);

  const executeOfflineSimulation = useCallback(() => {
    setErrorMsg(null);
    setStatusMsg(null);
    setPreviewEnabled(false);
    if (!landingUrl.trim() || !iframeDomId.trim() || !originalIframeSrc.trim()) {
      setErrorMsg('Landing URL, Iframe DOM ID, and Original Iframe SRC are required.');
      return;
    }
    const result = runOfflineSimulation({
      landingUrl: landingUrl.trim(),
      iframeDomId: iframeDomId.trim(),
      originalIframeSrc: originalIframeSrc.trim(),
      selectedKeys: effectiveSelectedKeys,
      approvedOrigins: projectApprovedOrigins.length > 0 ? projectApprovedOrigins : undefined,
      projectRules: projectDetail?.parameter_rules,
      deviceProfileId,
    });
    setSimulation(result);
    setSavedRun(null);
  }, [
    landingUrl,
    iframeDomId,
    originalIframeSrc,
    effectiveSelectedKeys,
    projectApprovedOrigins,
    projectDetail,
    deviceProfileId,
  ]);

  // Run initial offline simulation on mount so the workspace opens with immediate value
  useEffect(() => {
    if (!simulation) {
      executeOfflineSimulation();
    }
  }, [simulation, executeOfflineSimulation]);

  const previewPermission = useMemo(() => {
    const targetSrc = savedRun?.expected_iframe_src || simulation?.transform.outputUrl || '';
    const appOrigin = typeof window !== 'undefined' ? window.location.origin : undefined;
    return evaluatePreviewPermission(targetSrc, projectApprovedOrigins, appOrigin);
  }, [savedRun, simulation, projectApprovedOrigins]);

  const toggleKey = (key: string) => {
    setSelectedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleLoadProjectIframe = (iframe: ProjectIframeConfig) => {
    setIframeDomId(iframe.dom_element_id);
    setOriginalIframeSrc(iframe.original_src);
    if (projectDetail?.primary_landing_url) {
      const base = projectDetail.primary_landing_url.replace(/\?.*$/, '');
      setLandingUrl(
        `${base}?utm_source=google&utm_medium=cpc&utm_campaign=qa_verification&gclid=test_gclid_01`
      );
    }
    setPreviewEnabled(false);
    setSavedRun(null);
  };

  const handleLoadLocalDemoFixture = () => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    setLandingUrl(
      `${origin}/demo-fixtures/landing.html?utm_source=google&utm_medium=cpc&utm_campaign=batch05_local_demo&utm_content=hero_cta&gclid=demo_click_123`
    );
    setIframeDomId('lead-capture-frame');
    setOriginalIframeSrc(`${origin}/demo-fixtures/iframe-form.html?form=demo_lead#section-form`);
    setNotes('Controlled local two-origin fixture verification run (Batch 05).');
    setPreviewEnabled(false);
    setSavedRun(null);
    setStatusMsg('Loaded controlled local /demo-fixtures/ pair. Run offline simulation to preview.');
  };

  const handleReset = () => {
    setLandingUrl('');
    setIframeDomId('');
    setOriginalIframeSrc('');
    setSelectedKeys(DEFAULT_SELECTED_KEYS);
    setCustomKeysInput('');
    setDeviceProfileId('desktop_chrome');
    setNotes('');
    setSimulation(null);
    setSavedRun(null);
    setPreviewEnabled(false);
    setErrorMsg(null);
    setStatusMsg(null);
    setWorkerActionMsg(null);
  };

  const handleCopy = async (label: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(label);
      setTimeout(() => setCopiedField(null), 1600);
    } catch {
      setErrorMsg('Clipboard access unavailable in this browser context.');
    }
  };

  const handleSaveRun = async () => {
    if (!canWrite) return;
    if (!selectedProjectId) {
      setErrorMsg('Select or create a project before saving a test run to workspace history.');
      return;
    }
    setSavingRun(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{ run: SavedTestRunDetail }>('/api/v1/tests/runs', {
        method: 'POST',
        creds,
        body: {
          project_id: Number(selectedProjectId),
          landing_url: landingUrl.trim(),
          iframe_dom_id: iframeDomId.trim(),
          original_iframe_src: originalIframeSrc.trim(),
          selected_keys: effectiveSelectedKeys,
          device_profile_id: deviceProfileId,
          notes: notes.trim(),
        },
      });
      setSavedRun(res.run);
      // Keep local simulation synced with server output
      const synced = runOfflineSimulation({
        landingUrl: res.run.landing_url,
        iframeDomId: res.run.iframe_dom_id,
        originalIframeSrc: res.run.original_iframe_src,
        selectedKeys: res.run.selected_keys.length > 0 ? res.run.selected_keys : undefined,
        approvedOrigins: projectApprovedOrigins.length > 0 ? projectApprovedOrigins : undefined,
        projectRules: projectDetail?.parameter_rules,
        deviceProfileId,
      });
      setSimulation(synced);
      setStatusMsg(
        `Saved Test Run #${res.run.id} to workspace history (excluded from live analytics).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save test run.');
    } finally {
      setSavingRun(false);
    }
  };

  const handleRecordObservation = async () => {
    if (!savedRun || !canWrite) return;
    setSavingObs(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        observation: ManualObservationRecord;
        overall_status: EvidenceState;
        mode: SavedTestRunDetail['mode'];
        stages: EvidenceStageRecord[];
      }>(`/api/v1/tests/runs/${savedRun.id}/observations`, {
        method: 'POST',
        creds,
        body: {
          stage: obsStage,
          state: obsState,
          source: obsSource,
          observed_value: obsValue.trim(),
          notes: obsNotes.trim(),
        },
      });
      setSavedRun((prev) =>
        prev
          ? {
              ...prev,
              overall_status: res.overall_status,
              mode: res.mode,
              stages: res.stages,
              observations: [res.observation, ...prev.observations],
              observation_count: prev.observations.length + 1,
            }
          : prev
      );
      setObsValue('');
      setObsNotes('');
      setStatusMsg(
        `Recorded ${sourceLabel(obsSource)} observation on ${obsStage} (never marked automated).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save manual observation.');
    } finally {
      setSavingObs(false);
    }
  };

  const handleRunLiveWorkerJob = async () => {
    if (!selectedProjectId || !canWrite || !workerStatus?.worker_available) return;
    setRunningLiveJob(true);
    setWorkerActionMsg(null);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ job: WorkerJobRecord }>('/api/v1/tests/worker/jobs', {
        method: 'POST',
        creds,
        body: {
          project_id: Number(selectedProjectId),
          test_run_id: savedRun?.id || null,
          target_url: landingUrl.trim(),
          iframe_dom_id: iframeDomId.trim(),
          original_iframe_src: originalIframeSrc.trim(),
          selected_keys: effectiveSelectedKeys,
          allow_form_submission: false,
        },
      });
      setSelectedWorkerJob(res.job);
      setWorkerActionMsg(
        `Worker Job #${res.job.id} (${res.job.status}) — overall evidence: ${res.job.overall_status}.`
      );
      await refreshWorkerState();
    } catch (err) {
      if (err instanceof ApiError) {
        setWorkerActionMsg(`HTTP ${err.status} (${err.code}): ${err.message}`);
      } else {
        setWorkerActionMsg('Live browser worker request failed.');
      }
      await refreshWorkerState();
    } finally {
      setRunningLiveJob(false);
    }
  };

  const handleInspectWorkerJob = async (jobId: number) => {
    setWorkerActionMsg(null);
    try {
      const res = await apiRequest<{ job: WorkerJobRecord }>(
        `/api/v1/tests/worker/jobs/${jobId}`,
        { creds }
      );
      setSelectedWorkerJob(res.job);
    } catch (err) {
      setWorkerActionMsg(err instanceof Error ? err.message : 'Failed to load worker job.');
    }
  };

  const handleCancelWorkerJob = async (jobId: number) => {
    if (!canWrite) return;
    setWorkerActionMsg(null);
    try {
      const res = await apiRequest<{ job: WorkerJobRecord }>(
        `/api/v1/tests/worker/jobs/${jobId}/cancel`,
        { method: 'POST', creds }
      );
      setWorkerActionMsg(`Worker Job #${res.job.id} cancelled.`);
      if (selectedWorkerJob?.id === jobId) setSelectedWorkerJob(res.job);
      await refreshWorkerState();
    } catch (err) {
      setWorkerActionMsg(err instanceof Error ? err.message : 'Unable to cancel job.');
    }
  };

  const handleRetryWorkerJob = async (jobId: number) => {
    if (!canWrite) return;
    setWorkerActionMsg(null);
    try {
      const res = await apiRequest<{ job: WorkerJobRecord }>(
        `/api/v1/tests/worker/jobs/${jobId}/retry`,
        { method: 'POST', creds }
      );
      setSelectedWorkerJob(res.job);
      setWorkerActionMsg(`Retry Job #${res.job.id} created (attempt #${res.job.attempt_number}).`);
      await refreshWorkerState();
    } catch (err) {
      if (err instanceof ApiError) {
        setWorkerActionMsg(`Retry blocked — HTTP ${err.status} (${err.code}): ${err.message}`);
      } else {
        setWorkerActionMsg('Unable to retry worker job.');
      }
      await refreshWorkerState();
    }
  };

  const activeStages = savedRun ? savedRun.stages : simulation?.stages || [];
  const activeOverallStatus = savedRun
    ? savedRun.overall_status
    : simulation?.overallStatus || 'Not tested';
  const expectedSrc = savedRun
    ? savedRun.expected_iframe_src
    : simulation?.transform.outputUrl || '';
  const liveRunEnabled = Boolean(
    workerStatus?.worker_available && canWrite && selectedProjectId !== '' && !runningLiveJob
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            UTM Tester, Simulator &amp; Live Browser Worker
          </h1>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Deterministic offline simulation, expected vs observed iframe SRC diffing, 5-state evidence matrix, manual DevTools fallback, and optional isolated Playwright verification. Never counted as live analytics.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadLocalDemoFixture}
            className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Load Local Fixture
          </button>
          <button
            type="button"
            onClick={() => onOpenHistory(savedRun?.id)}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            Search Test History
          </button>
        </div>
      </section>

      {/* Batch 06 Isolated Live Browser Worker Panel (Honest Availability, Disabled Guard & Job Inspector) */}
      <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="p-4 sm:px-5 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            {workerStatus?.worker_available ? (
              <Server className="w-4 h-4 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
            ) : (
              <ServerOff className="w-4 h-4 text-slate-500 dark:text-slate-400 mt-0.5 shrink-0" />
            )}
            <div className="text-xs space-y-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span className="font-semibold text-slate-900 dark:text-white">
                  Isolated Live Browser Worker (Batch 06):{' '}
                  <span
                    className={
                      workerStatus?.worker_available
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }
                  >
                    {workerStatus?.worker_available ? 'Online & Healthy' : 'Unavailable (Disabled)'}
                  </span>
                </span>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  Concurrency: {workerStatus?.active_jobs ?? 0}/{workerStatus?.max_concurrency ?? 2} · Timeout:{' '}
                  {Math.round((workerStatus?.default_timeout_ms ?? 15000) / 1000)}s
                </span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                {workerStatus?.message ||
                  'No isolated Node.js/Playwright browser worker is connected. Live browser runs are disabled; use Offline Simulation and Manual DevTools evidence recording below, or follow docs/WORKER_DEPLOYMENT.md.'}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Policy: Verified project domains only · Strict SSRF &amp; DNS-rebinding egress guard · Automatic live form submissions disabled · HTTP 200 never equated with lead receipt.
              </p>
              {workerActionMsg && (
                <p className="font-mono text-[11px] text-blue-700 dark:text-blue-400 pt-0.5">
                  {workerActionMsg}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void refreshWorkerState()}
              disabled={refreshingWorker}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshingWorker ? 'animate-spin' : ''}`} />
              Refresh Health
            </button>
            <button
              type="button"
              disabled={!liveRunEnabled}
              onClick={() => void handleRunLiveWorkerJob()}
              title={
                !workerStatus?.worker_available
                  ? 'Live browser run disabled: no isolated Playwright worker is connected in this environment.'
                  : !selectedProjectId
                    ? 'Select a project with a verified domain to run a live browser test.'
                    : !canWrite
                      ? 'Read-only members cannot start browser worker jobs.'
                      : 'Execute isolated headless browser verification (no form submission)'
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              {runningLiveJob
                ? 'Running Live Check...'
                : workerStatus?.worker_available
                  ? 'Run Live Browser Test'
                  : 'Live Run Disabled (No Worker)'}
            </button>
          </div>
        </div>

        {/* Workspace Worker Job History & Detail Inspector */}
        {workerJobs.length > 0 && (
          <div className="border-t border-slate-200 dark:border-slate-800">
            <div className="px-4 sm:px-5 py-2.5 bg-slate-50/70 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] font-medium text-slate-600 dark:text-slate-400">
              <span>Recent Workspace Browser Worker Jobs ({workerJobs.length})</span>
              <span className="font-mono">Tenant-isolated · Redacted Logs &amp; Artifacts</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/40 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 px-4 font-medium">Job</th>
                    <th className="py-2 px-4 font-medium">Status</th>
                    <th className="py-2 px-4 font-medium">Evidence</th>
                    <th className="py-2 px-4 font-medium">Target &amp; Iframe</th>
                    <th className="py-2 px-4 font-medium">Attempt</th>
                    <th className="py-2 px-4 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {workerJobs.slice(0, 8).map((job) => (
                    <tr key={job.id}>
                      <td className="py-2 px-4 font-mono text-slate-900 dark:text-white tabular-nums">
                        #{job.id}
                      </td>
                      <td className="py-2 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                        {job.status}
                      </td>
                      <td className={`py-2 px-4 font-semibold ${statusTextClass(job.overall_status)}`}>
                        {job.overall_status}
                      </td>
                      <td className="py-2 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 max-w-64 truncate">
                        #{job.iframe_dom_id} · {job.target_url}
                      </td>
                      <td className="py-2 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {job.attempt_number}/3
                      </td>
                      <td className="py-2 px-4 text-right whitespace-nowrap space-x-2">
                        <button
                          type="button"
                          onClick={() => void handleInspectWorkerJob(job.id)}
                          className="text-blue-600 dark:text-blue-400 hover:underline font-medium cursor-pointer"
                        >
                          Inspect
                        </button>
                        {canWrite && (job.status === 'queued' || job.status === 'running') && (
                          <button
                            type="button"
                            onClick={() => void handleCancelWorkerJob(job.id)}
                            className="inline-flex items-center gap-0.5 text-rose-600 dark:text-rose-400 hover:underline font-medium cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            Cancel
                          </button>
                        )}
                        {canWrite &&
                          (job.status === 'failed' ||
                            job.status === 'cancelled' ||
                            job.status === 'unavailable_no_worker') && (
                            <button
                              type="button"
                              onClick={() => void handleRetryWorkerJob(job.id)}
                              className="text-slate-700 dark:text-slate-300 hover:underline font-medium cursor-pointer"
                            >
                              Retry
                            </button>
                          )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {selectedWorkerJob && (
              <div className="p-4 sm:px-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-semibold text-slate-900 dark:text-white">
                    Worker Job #{selectedWorkerJob.id} Inspection ·{' '}
                    <span className={statusTextClass(selectedWorkerJob.overall_status)}>
                      {selectedWorkerJob.overall_status}
                    </span>{' '}
                    <span className="font-mono text-[11px] font-normal text-slate-500 dark:text-slate-400">
                      ({selectedWorkerJob.termination_reason || selectedWorkerJob.status}
                      {selectedWorkerJob.result?.timing_ms?.totalMs !== undefined
                        ? ` · ${selectedWorkerJob.result.timing_ms.totalMs}ms`
                        : ''}
                      )
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedWorkerJob(null)}
                    className="text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>

                {selectedWorkerJob.result?.frame_blocking?.blocked && (
                  <div className="p-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200">
                    <strong>Framing Blocked:</strong>{' '}
                    <span className="font-mono">{selectedWorkerJob.result.frame_blocking.header}</span> —{' '}
                    {selectedWorkerJob.result.frame_blocking.reason}
                  </div>
                )}

                {selectedWorkerJob.result?.lost_redirect_params &&
                  selectedWorkerJob.result.lost_redirect_params.length > 0 && (
                    <div className="p-2.5 rounded-lg border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-900 dark:text-rose-200">
                      <strong>Redirect Parameter Loss Detected:</strong> Stripped key(s):{' '}
                      <span className="font-mono">
                        {selectedWorkerJob.result.lost_redirect_params.join(', ')}
                      </span>
                    </div>
                  )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 font-mono text-[11px]">
                  <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="text-slate-500 dark:text-slate-400 mb-0.5">Observed Parent URL</div>
                    <div className="break-all text-slate-800 dark:text-slate-200">
                      {selectedWorkerJob.observed_parent_url || '(not captured)'}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                    <div className="text-slate-500 dark:text-slate-400 mb-0.5">Observed Iframe DOM SRC</div>
                    <div className="break-all text-slate-800 dark:text-slate-200">
                      {selectedWorkerJob.observed_iframe_src || '(not captured)'}
                    </div>
                  </div>
                </div>

                {selectedWorkerJob.result?.frame_requests &&
                  selectedWorkerJob.result.frame_requests.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        Observed Frame Navigation &amp; Redirect Chain ({selectedWorkerJob.result.frame_requests.length} hop
                        {selectedWorkerJob.result.frame_requests.length === 1 ? '' : 's'})
                      </div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {selectedWorkerJob.result.frame_requests.map((hop, idx) => (
                          <div
                            key={idx}
                            className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 break-all"
                          >
                            <span className="font-semibold text-slate-700 dark:text-slate-200">
                              [{idx + 1}] {hop.method} {hop.status ?? 'BLOCKED'}
                            </span>{' '}
                            <span className="text-slate-600 dark:text-slate-300">{hop.url}</span>
                            {hop.location && (
                              <span className="text-amber-700 dark:text-amber-400">
                                {' '}
                                -&gt; {hop.location}
                              </span>
                            )}
                            {hop.blockedByEgress && (
                              <span className="text-rose-700 dark:text-rose-400">
                                {' '}
                                ({hop.egressBlockCode || 'EGRESS_BLOCKED'})
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {selectedWorkerJob.redacted_console &&
                  selectedWorkerJob.redacted_console.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                        Redacted Console Messages ({selectedWorkerJob.redacted_console.length})
                      </div>
                      <div className="space-y-1 font-mono text-[11px]">
                        {selectedWorkerJob.redacted_console.map((entry, idx) => (
                          <div
                            key={idx}
                            className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300"
                          >
                            [{entry.level}] {entry.text}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {selectedWorkerJob.artifacts && selectedWorkerJob.artifacts.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400">
                      Bounded Redacted Artifacts ({selectedWorkerJob.artifacts.length})
                    </div>
                    <div className="space-y-1 font-mono text-[11px]">
                      {selectedWorkerJob.artifacts.map((art) => (
                        <div
                          key={art.id}
                          className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap justify-between gap-2"
                        >
                          <span>
                            {art.artifact_type} ({art.mime_type}) — {art.summary}
                          </span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            {art.byte_size} B · sha256:{art.sha256.slice(0, 10)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
          {statusMsg}
        </div>
      )}

      {/* Main Two-Column Testing Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: Simulation Inputs */}
        <section className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              Test Parameters
            </h2>
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Reset
            </button>
          </div>

          <div className="space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Project (workspace-scoped rules &amp; approved origins)
              </label>
              {projects.length === 0 ? (
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 flex items-center justify-between gap-2">
                  <span>No projects yet. You can simulate offline or create a project to save runs.</span>
                  <button
                    type="button"
                    onClick={onNavigateProjects}
                    className="text-blue-600 dark:text-blue-400 font-medium hover:underline shrink-0 cursor-pointer"
                  >
                    Create Project
                  </button>
                </div>
              ) : (
                <select
                  value={selectedProjectId}
                  onChange={(e) => {
                    const val = e.target.value ? Number(e.target.value) : '';
                    setSelectedProjectId(val);
                    setSavedRun(null);
                    setPreviewEnabled(false);
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="">Ad-hoc offline simulation (no project selected)</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {projectDetail && projectDetail.iframes.length > 0 && (
              <div>
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                  Quick-fill from project iframe targets
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {projectDetail.iframes.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => handleLoadProjectIframe(f)}
                      className="px-2.5 py-1 text-[11px] font-mono rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 hover:border-blue-500 cursor-pointer"
                    >
                      #{f.dom_element_id}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Landing URL (with incoming UTM / click ID parameters)
              </label>
              <textarea
                rows={2}
                value={landingUrl}
                onChange={(e) => {
                  setLandingUrl(e.target.value);
                  setSavedRun(null);
                }}
                placeholder="https://example.com/offer?utm_source=google&utm_medium=cpc&utm_campaign=launch"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Iframe DOM ID
                </label>
                <input
                  type="text"
                  value={iframeDomId}
                  onChange={(e) => {
                    setIframeDomId(e.target.value);
                    setSavedRun(null);
                  }}
                  placeholder="lead-capture-frame"
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Simulated Device Profile
                </label>
                <select
                  value={deviceProfileId}
                  onChange={(e) => {
                    setDeviceProfileId(e.target.value as DeviceProfile['id']);
                    setSavedRun(null);
                  }}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {SIMULATED_DEVICE_PROFILES.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Original Iframe SRC
              </label>
              <textarea
                rows={2}
                value={originalIframeSrc}
                onChange={(e) => {
                  setOriginalIframeSrc(e.target.value);
                  setSavedRun(null);
                }}
                placeholder="https://forms.example.com/embed/lead?form_id=42#step1"
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Selected Tracking Keys
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {[...STANDARD_UTM_KEYS, ...OPTIONAL_CLICK_ID_KEYS].map((key) => {
                  const checked = selectedKeys.includes(key);
                  return (
                    <label
                      key={key}
                      className="flex items-center gap-2 px-2 py-1.5 rounded-md border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleKey(key)}
                        className="rounded border-slate-300"
                      />
                      <span>{key}</span>
                    </label>
                  );
                })}
              </div>
              <input
                type="text"
                value={customKeysInput}
                onChange={(e) => setCustomKeysInput(e.target.value)}
                placeholder="Custom allowlist keys (comma-separated, e.g. ref_partner, promo_code)"
                className="mt-2 w-full px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Test Notes
              </label>
              <textarea
                rows={2}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional QA context, campaign ID, or expected form destination behavior"
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
            </div>

            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={executeOfflineSimulation}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                Run Offline Simulation
              </button>
              <button
                type="button"
                disabled={!canWrite || savingRun || !selectedProjectId}
                onClick={handleSaveRun}
                title={
                  !canWrite
                    ? 'Read-only members cannot save test runs'
                    : !selectedProjectId
                      ? 'Select a project to save run'
                      : 'Save run to workspace history'
                }
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                {savingRun ? 'Saving...' : 'Save Test Run'}
              </button>
            </div>
          </div>
        </section>

        {/* Right: Deterministic Simulation Output, 5-Stage Evidence, DevTools Guide & Safe Preview */}
        <div className="xl:col-span-7 space-y-6">
          {!simulation ? (
            <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center text-xs text-slate-500 dark:text-slate-400">
              Enter a landing URL, iframe DOM ID, and original iframe SRC, then click <strong>Run Offline Simulation</strong>.
            </section>
          ) : (
            <>
              {/* Expected Iframe SRC & Status Summary */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {savedRun
                        ? `Saved Test Run #${savedRun.id} · Offline & Manual Evidence`
                        : 'Unsaved Offline Simulation · Zero Network Access'}
                    </div>
                    <div className="mt-1 flex items-center gap-3">
                      <span className={`text-lg font-bold ${statusTextClass(activeOverallStatus)}`}>
                        Overall Evidence: {activeOverallStatus}
                      </span>
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        Engine: {simulation.transform.status}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleCopy('expected', expectedSrc)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedField === 'expected' ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedField === 'expected' ? 'Copied' : 'Copy Expected SRC'}
                    </button>
                    {savedRun && (
                      <button
                        type="button"
                        onClick={() =>
                          downloadRunJsonEvidence(savedRun.id, creds).catch((err) =>
                            setErrorMsg(err instanceof Error ? err.message : 'Download failed.')
                          )
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download JSON
                      </button>
                    )}
                  </div>
                </div>

                {/* Original vs Expected SRC Box */}
                <div className="grid grid-cols-1 gap-3 text-xs">
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                      Original Iframe SRC
                    </div>
                    <div className="font-mono text-slate-700 dark:text-slate-300 break-all">
                      {originalIframeSrc}
                    </div>
                  </div>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] font-medium text-blue-600 dark:text-blue-400 mb-1">
                      Expected Iframe SRC (Deterministic Output)
                    </div>
                    <div className="font-mono text-slate-900 dark:text-white break-all">
                      {expectedSrc || '(none)'}
                    </div>
                    {simulation.transform.validationError && (
                      <div className="mt-2 text-amber-700 dark:text-amber-400 flex items-center gap-1.5">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{simulation.transform.validationError}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Simulated Device Privacy Note */}
                <div className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-3 border border-slate-200 dark:border-slate-800">
                  <strong className="text-slate-800 dark:text-slate-200">
                    Device Context ({simulation.deviceProfile.label}):
                  </strong>{' '}
                  {simulation.deviceProfile.privacyNote}
                </div>
              </section>

              {/* Detected Incoming Parameters & Query Comparison */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-4 sm:px-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Detected Incoming Parameters ({simulation.detectedParams.length})
                  </h2>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    Excluded from Live Analytics
                  </span>
                </div>
                {simulation.detectedParams.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500 dark:text-slate-400">
                    No query parameters detected on the landing URL (direct visit behavior).
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/50 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                        <tr>
                          <th className="py-2.5 px-4 font-medium">Key</th>
                          <th className="py-2.5 px-4 font-medium">Value</th>
                          <th className="py-2.5 px-4 font-medium">Classification</th>
                          <th className="py-2.5 px-4 font-medium">Transfers</th>
                          <th className="py-2.5 px-4 font-medium">Engine Rule</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                        {simulation.detectedParams.map((row, idx) => (
                          <tr key={`${row.key}-${idx}`}>
                            <td className="py-2.5 px-4 font-mono font-medium text-slate-900 dark:text-white">
                              {row.key}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-300 max-w-44 truncate">
                              {row.value || '(blank)'}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                              {row.classification}
                            </td>
                            <td
                              className={`py-2.5 px-4 font-medium ${
                                row.willTransfer
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              {row.willTransfer ? 'Yes' : 'No'}
                            </td>
                            <td className="py-2.5 px-4 text-slate-500 dark:text-slate-400">
                              {row.note}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {simulation.comparison.length > 0 && (
                  <div className="border-t border-slate-200 dark:border-slate-800">
                    <div className="p-4 sm:px-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/20">
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                        Original vs Expected Iframe Query Comparison
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-50 dark:bg-slate-800/50 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                          <tr>
                            <th className="py-2 px-4 font-medium">Parameter</th>
                            <th className="py-2 px-4 font-medium">Original Iframe</th>
                            <th className="py-2 px-4 font-medium">Expected Iframe</th>
                            <th className="py-2 px-4 font-medium">Diff</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {simulation.comparison.map((item) => (
                            <tr
                              key={item.key}
                              className={
                                item.change === 'added'
                                  ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
                                  : item.change === 'replaced'
                                    ? 'bg-blue-50/50 dark:bg-blue-950/20'
                                    : ''
                              }
                            >
                              <td className="py-2 px-4 font-mono font-medium text-slate-900 dark:text-white">
                                {item.key}
                              </td>
                              <td className="py-2 px-4 font-mono text-slate-500 dark:text-slate-400">
                                {item.originalValue ?? '—'}
                              </td>
                              <td className="py-2 px-4 font-mono text-slate-900 dark:text-white">
                                {item.expectedValue ?? '—'}
                              </td>
                              <td
                                className={`py-2 px-4 font-mono text-[11px] font-medium ${
                                  item.change === 'added'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : item.change === 'replaced'
                                      ? 'text-blue-700 dark:text-blue-400'
                                      : 'text-slate-500 dark:text-slate-400'
                                }`}
                              >
                                {item.change}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>

              {/* 5-Stage Evidence Model & Manual Observation Recording */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="p-4 sm:px-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      5-Stage Verification Evidence Matrix
                    </h2>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      Distinguishes offline simulated URL from observed iframe DOM, browser network request, readiness, and final lead receipt.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    States: Pass · Fail · Partial · Blocked · Not tested
                  </span>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {activeStages.map((st) => (
                    <div key={st.stage} className="p-4 sm:px-5 space-y-1.5 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {st.label}
                        </div>
                        <div className="flex items-center gap-3 font-mono text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            Source: {sourceLabel(st.source)} ({st.automated ? 'Automated' : 'Not automated'})
                          </span>
                          <span className={`font-semibold ${statusTextClass(st.state)}`}>
                            {st.state}
                          </span>
                        </div>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">{st.summary}</p>
                      {st.observedValue && (
                        <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded px-2.5 py-1.5 break-all">
                          {st.observedValue}
                        </div>
                      )}
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        Boundary: {st.restrictionNote}
                      </p>
                    </div>
                  ))}
                </div>

                {/* Record Manual Observation (Available once run is saved) */}
                <div className="p-4 sm:px-5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-3">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white">
                    Record Manual DevTools / User Observation
                  </div>
                  {!savedRun ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Click <strong>Save Test Run</strong> above to attach manual DevTools or CRM observations and export JSON evidence.
                    </p>
                  ) : !canWrite ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Read-only members cannot record manual observations.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <select
                        aria-label="Observation stage"
                        value={obsStage}
                        onChange={(e) => setObsStage(e.target.value as EvidenceStageId)}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        <option value="observed_iframe_src">2. Observed Iframe DOM SRC</option>
                        <option value="iframe_network_request">3. Observed Network Request</option>
                        <option value="iframe_readiness">4. Embedded Frame Readiness</option>
                        <option value="final_lead_evidence">5. Final Lead / CRM Receipt</option>
                        <option value="expected_url">1. Expected URL Override</option>
                      </select>
                      <select
                        aria-label="Observation state"
                        value={obsState}
                        onChange={(e) => setObsState(e.target.value as EvidenceState)}
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        {EVIDENCE_STATES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label="Observation source"
                        value={obsSource}
                        onChange={(e) =>
                          setObsSource(e.target.value as 'manual_devtools' | 'manual_user')
                        }
                        className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      >
                        <option value="manual_devtools">Source: Manual DevTools</option>
                        <option value="manual_user">Source: Manual User</option>
                      </select>
                      <input
                        type="text"
                        value={obsValue}
                        onChange={(e) => setObsValue(e.target.value)}
                        placeholder="Observed URL, network status, or CRM lead reference"
                        className="sm:col-span-3 px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                      <input
                        type="text"
                        value={obsNotes}
                        onChange={(e) => setObsNotes(e.target.value)}
                        placeholder="Observation notes (e.g. verified in Chrome Network tab with zero 302 stripping)"
                        className="sm:col-span-2 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                      <button
                        type="button"
                        disabled={savingObs}
                        onClick={handleRecordObservation}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        {savingObs ? 'Recording...' : 'Record Manual Evidence'}
                      </button>
                    </div>
                  )}
                </div>
              </section>

              {/* Step-by-Step Manual DevTools Guide & Browser Restrictions */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Terminal className="w-4 h-4 text-slate-500 dark:text-slate-400" />
                  Step-by-Step Manual Browser DevTools Instructions
                </h2>
                <ol className="list-decimal list-inside space-y-2 text-xs text-slate-700 dark:text-slate-300">
                  {simulation.devtoolsSteps.map((step, idx) => (
                    <li key={idx} className="leading-relaxed break-words">
                      {step}
                    </li>
                  ))}
                </ol>
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldAlert className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    Browser Security &amp; Scope Boundaries
                  </div>
                  <ul className="list-disc list-inside space-y-1 text-xs text-slate-500 dark:text-slate-400">
                    {simulation.browserRestrictions.map((note, idx) => (
                      <li key={idx}>{note}</li>
                    ))}
                  </ul>
                </div>
              </section>

              {/* Optional Safe Sandboxed Iframe Preview (Only When Permitted) */}
              <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                      Optional Sandboxed Iframe Preview
                    </h2>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {previewPermission.reason}
                    </p>
                  </div>
                  {previewPermission.permitted && (
                    <button
                      type="button"
                      onClick={() => setPreviewEnabled((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {previewEnabled ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          Hide Preview
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          Load Sandboxed Preview
                        </>
                      )}
                    </button>
                  )}
                </div>

                {previewPermission.permitted && previewEnabled && (
                  <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                    <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-900 dark:text-amber-200">
                      <strong>Preview Only — Sandboxed Iframe Preview, Not Live Browser Verification:</strong>{' '}
                      External framing policies (CSP <code className="font-mono">frame-ancestors</code> or{' '}
                      <code className="font-mono">X-Frame-Options</code>) may block third-party destinations.
                    </div>
                    <iframe
                      title="Sandboxed UTM Expected Iframe Preview"
                      src={expectedSrc}
                      sandbox="allow-scripts allow-forms"
                      referrerPolicy="no-referrer-when-downgrade"
                      className="w-full h-72 rounded-lg border border-slate-200 dark:border-slate-700 bg-white"
                    />
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function TestHistoryView({
  me,
  creds,
  initialRunId,
  onOpenTester,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  initialRunId?: number;
  onOpenTester: () => void;
}) {
  const canWrite = me.active_workspace.role !== 'read_only';
  const canDelete = ['owner_admin', 'developer_tester'].includes(me.active_workspace.role);

  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [runs, setRuns] = useState<SavedTestRunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [projectFilter, setProjectFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');

  const [selectedRun, setSelectedRun] = useState<SavedTestRunDetail | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Manual observation form in detail drawer
  const [obsStage, setObsStage] = useState<EvidenceStageId>('observed_iframe_src');
  const [obsState, setObsState] = useState<EvidenceState>('Pass');
  const [obsSource, setObsSource] = useState<'manual_devtools' | 'manual_user'>('manual_devtools');
  const [obsValue, setObsValue] = useState('');
  const [obsNotes, setObsNotes] = useState('');
  const [savingObs, setSavingObs] = useState(false);

  const loadRuns = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const qs = new URLSearchParams({
        workspace_id: String(me.active_workspace.id),
      });
      if (searchQuery.trim()) qs.set('q', searchQuery.trim());
      if (projectFilter) qs.set('project_id', projectFilter);
      if (statusFilter) qs.set('status', statusFilter);

      const data = await apiRequest<{ runs: SavedTestRunSummary[] }>(
        `/api/v1/tests/runs?${qs.toString()}`,
        { creds }
      );
      setRuns(data.runs);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load test history.');
    } finally {
      setLoading(false);
    }
  }, [creds, me.active_workspace.id, searchQuery, projectFilter, statusFilter]);

  const loadRunDetail = useCallback(
    async (runId: number) => {
      setLoadingDetail(true);
      setErrorMsg(null);
      try {
        const data = await apiRequest<{ run: SavedTestRunDetail }>(
          `/api/v1/tests/runs/${runId}`,
          { creds }
        );
        setSelectedRun(data.run);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load test run details.');
      } finally {
        setLoadingDetail(false);
      }
    },
    [creds]
  );

  useEffect(() => {
    apiRequest<ProjectItem[]>(`/api/v1/projects?workspace_id=${me.active_workspace.id}`, { creds })
      .then(setProjects)
      .catch(() => setProjects([]));
  }, [creds, me.active_workspace.id]);

  useEffect(() => {
    loadRuns();
  }, [loadRuns]);

  useEffect(() => {
    if (initialRunId) {
      loadRunDetail(initialRunId);
    }
  }, [initialRunId, loadRunDetail]);

  const handleRecordObservation = async () => {
    if (!selectedRun || !canWrite) return;
    setSavingObs(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const res = await apiRequest<{
        observation: ManualObservationRecord;
        overall_status: EvidenceState;
        mode: SavedTestRunDetail['mode'];
        stages: EvidenceStageRecord[];
      }>(`/api/v1/tests/runs/${selectedRun.id}/observations`, {
        method: 'POST',
        creds,
        body: {
          stage: obsStage,
          state: obsState,
          source: obsSource,
          observed_value: obsValue.trim(),
          notes: obsNotes.trim(),
        },
      });
      setSelectedRun((prev) =>
        prev
          ? {
              ...prev,
              overall_status: res.overall_status,
              mode: res.mode,
              stages: res.stages,
              observations: [res.observation, ...prev.observations],
              observation_count: prev.observations.length + 1,
            }
          : prev
      );
      setObsValue('');
      setObsNotes('');
      setStatusMsg(`Recorded ${sourceLabel(obsSource)} observation on Run #${selectedRun.id}.`);
      loadRuns();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record manual observation.');
    } finally {
      setSavingObs(false);
    }
  };

  const handleDeleteRun = async (runId: number) => {
    if (!canDelete) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await apiRequest(`/api/v1/tests/runs/${runId}`, {
        method: 'DELETE',
        creds,
      });
      if (selectedRun?.id === runId) {
        setSelectedRun(null);
      }
      setStatusMsg(`Deleted Test Run #${runId}.`);
      loadRuns();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to delete test run.');
    }
  };

  const summary = useMemo(() => {
    let pass = 0;
    let partial = 0;
    let blockedOrFail = 0;
    for (const r of runs) {
      if (r.overall_status === 'Pass') pass += 1;
      else if (r.overall_status === 'Partial') partial += 1;
      else if (r.overall_status === 'Fail' || r.overall_status === 'Blocked') blockedOrFail += 1;
    }
    return { total: runs.length, pass, partial, blockedOrFail };
  }, [runs]);

  return (
    <div className="space-y-6">
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Workspace Test History
          </h1>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Searchable saved simulation runs, manual DevTools evidence logs, and single-run JSON evidence exports. Strictly separated from live production analytics.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenTester}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer self-start lg:self-auto"
        >
          <FlaskConical className="w-3.5 h-3.5" />
          New Offline Simulation
        </button>
      </section>

      {/* 4-Card Test History Summary */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Saved Test Runs</div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {summary.total}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Non-analytics QA records
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Fully Verified (Pass)</div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {summary.pass}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            All 5 evidence stages Pass
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Partial Verification</div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-blue-600 dark:text-blue-400">
            {summary.partial}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Awaiting live/manual stages
          </div>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Fail / Blocked</div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {summary.blockedOrFail}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
            Requires remediation
          </div>
        </div>
      </section>

      {errorMsg && (
        <div
          role="alert"
          className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200"
        >
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200">
          {statusMsg}
        </div>
      )}

      {/* Search & Filter Bar */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col md:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by landing URL, iframe ID, expected SRC, or notes..."
            className="w-full pl-8 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
          />
        </div>
        <select
          aria-label="Filter by project"
          value={projectFilter}
          onChange={(e) => setProjectFilter(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
        >
          <option value="">All Projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by evidence status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
        >
          <option value="">All Evidence States</option>
          {EVIDENCE_STATES.map((st) => (
            <option key={st} value={st}>
              {st}
            </option>
          ))}
        </select>
      </section>

      {/* Runs Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        {loading ? (
          <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
            Loading workspace test runs...
          </div>
        ) : runs.length === 0 ? (
          <div className="p-8 text-center space-y-2">
            <p className="text-sm font-medium text-slate-900 dark:text-white">
              No saved test runs match the current filters
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Run an offline simulation in the UTM Tester and save it to build your workspace audit history.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/50 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Run</th>
                  <th className="py-2.5 px-4 font-medium">Project &amp; Iframe</th>
                  <th className="py-2.5 px-4 font-medium">Landing URL</th>
                  <th className="py-2.5 px-4 font-medium">Evidence</th>
                  <th className="py-2.5 px-4 font-medium">Obs.</th>
                  <th className="py-2.5 px-4 font-medium">Saved ({me.active_workspace.timezone})</th>
                  <th className="py-2.5 px-4 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {runs.map((run) => (
                  <tr
                    key={run.id}
                    className={
                      selectedRun?.id === run.id
                        ? 'bg-slate-50 dark:bg-slate-800/60'
                        : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                    }
                  >
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      #{run.id}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900 dark:text-white">
                        {run.project_name || `Project #${run.project_id}`}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        #{run.iframe_dom_id} · {run.mode}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-300 max-w-xs truncate">
                      {run.landing_url}
                    </td>
                    <td className={`py-3 px-4 font-semibold ${statusTextClass(run.overall_status)}`}>
                      {run.overall_status}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                      {run.observation_count}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatUtcInTimezone(run.created_at, me.active_workspace.timezone)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => loadRunDetail(run.id)}
                        className="text-blue-600 dark:text-blue-400 font-medium hover:underline cursor-pointer"
                      >
                        Inspect
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          downloadRunJsonEvidence(run.id, creds).catch((err) =>
                            setErrorMsg(err instanceof Error ? err.message : 'Download failed.')
                          )
                        }
                        className="text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                        title="Download JSON Evidence"
                      >
                        JSON
                      </button>
                      {canDelete && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRun(run.id)}
                          className="text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                          title="Delete saved run"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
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

      {/* Selected Run Inspector */}
      {loadingDetail && (
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-500 dark:text-slate-400">
          Loading saved test run details...
        </div>
      )}

      {selectedRun && !loadingDetail && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200 dark:border-slate-800">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Test Run #{selectedRun.id} — {selectedRun.project_name || `Project #${selectedRun.project_id}`}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                <span className={`font-semibold ${statusTextClass(selectedRun.overall_status)}`}>
                  Status: {selectedRun.overall_status}
                </span>
                <span className="font-mono">Mode: {selectedRun.mode}</span>
                <span className="font-mono">Iframe: #{selectedRun.iframe_dom_id}</span>
                <span>Not counted as live analytics</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadRunJsonEvidence(selectedRun.id, creds).catch((err) =>
                  setErrorMsg(err instanceof Error ? err.message : 'Download failed.')
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download JSON Evidence
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Preserved Landing URL
              </div>
              <div className="font-mono text-slate-800 dark:text-slate-200 break-all">
                {selectedRun.landing_url}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                Original Iframe SRC
              </div>
              <div className="font-mono text-slate-800 dark:text-slate-200 break-all">
                {selectedRun.original_iframe_src}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              <div className="text-[11px] font-medium text-blue-600 dark:text-blue-400 mb-1">
                Expected Iframe SRC
              </div>
              <div className="font-mono text-slate-900 dark:text-white break-all">
                {selectedRun.expected_iframe_src}
              </div>
            </div>
          </div>

          {selectedRun.notes && (
            <div className="text-xs text-slate-600 dark:text-slate-300">
              <strong className="text-slate-900 dark:text-white">Notes:</strong> {selectedRun.notes}
            </div>
          )}

          {/* Stages */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800">
            {selectedRun.stages.map((st) => (
              <div key={st.stage} className="p-3.5 text-xs space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-900 dark:text-white">{st.label}</span>
                  <div className="flex items-center gap-3 font-mono text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      {sourceLabel(st.source)} · {st.automated ? 'Automated' : 'Manual/Offline'}
                    </span>
                    <span className={`font-semibold ${statusTextClass(st.state)}`}>{st.state}</span>
                  </div>
                </div>
                <p className="text-slate-600 dark:text-slate-300">{st.summary}</p>
                {st.observedValue && (
                  <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300 break-all">
                    Observed: {st.observedValue}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Add Manual Observation */}
          {canWrite && (
            <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-2.5">
              <div className="text-xs font-semibold text-slate-900 dark:text-white">
                Add Manual Observation to Run #{selectedRun.id}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  aria-label="History observation stage"
                  value={obsStage}
                  onChange={(e) => setObsStage(e.target.value as EvidenceStageId)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  <option value="observed_iframe_src">2. Observed Iframe DOM SRC</option>
                  <option value="iframe_network_request">3. Observed Network Request</option>
                  <option value="iframe_readiness">4. Embedded Frame Readiness</option>
                  <option value="final_lead_evidence">5. Final Lead / CRM Receipt</option>
                  <option value="expected_url">1. Expected URL</option>
                </select>
                <select
                  aria-label="History observation state"
                  value={obsState}
                  onChange={(e) => setObsState(e.target.value as EvidenceState)}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  {EVIDENCE_STATES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="History observation source"
                  value={obsSource}
                  onChange={(e) =>
                    setObsSource(e.target.value as 'manual_devtools' | 'manual_user')
                  }
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                >
                  <option value="manual_devtools">Manual DevTools</option>
                  <option value="manual_user">Manual User</option>
                </select>
                <input
                  type="text"
                  value={obsValue}
                  onChange={(e) => setObsValue(e.target.value)}
                  placeholder="Observed URL, HTTP status, or CRM reference"
                  className="sm:col-span-3 px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={obsNotes}
                  onChange={(e) => setObsNotes(e.target.value)}
                  placeholder="Manual verification notes"
                  className="sm:col-span-2 px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                />
                <button
                  type="button"
                  disabled={savingObs}
                  onClick={handleRecordObservation}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {savingObs ? 'Saving...' : 'Save Observation'}
                </button>
              </div>
            </div>
          )}

          {/* Recorded Manual Observations Audit Trail */}
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
              Recorded Manual Observations ({selectedRun.observations.length})
            </h3>
            {selectedRun.observations.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No manual observations recorded for this run yet.
              </p>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-lg divide-y divide-slate-200 dark:divide-slate-800 text-xs">
                {selectedRun.observations.map((o) => (
                  <div key={o.id} className="p-3 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-slate-800 dark:text-slate-200">
                        {o.stage} ·{' '}
                        <span className={`font-semibold ${statusTextClass(o.state)}`}>
                          {o.state}
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {sourceLabel(o.source)} (not automated) · {o.actor_username || 'user'} ·{' '}
                        {formatUtcInTimezone(o.created_at, me.active_workspace.timezone)}
                      </span>
                    </div>
                    {o.observed_value && (
                      <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">
                        {o.observed_value}
                      </div>
                    )}
                    {o.notes && <p className="text-slate-600 dark:text-slate-400">{o.notes}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
