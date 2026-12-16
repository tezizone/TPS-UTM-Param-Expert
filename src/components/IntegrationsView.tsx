import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  FileUp,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
  X,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';

interface ProjectOption {
  id: number;
  name: string;
  public_ingest_key: string;
  primary_landing_url: string;
}

interface IntegrationHealth {
  workspace_id: number;
  project_id: number | null;
  traffic_mode_filter: string;
  contract_schema: string;
  replay_window_seconds: number;
  webhooks: { total: number; enabled: number };
  deliveries: {
    total: number;
    accepted: number;
    security_rejected: number;
    duplicate_rejected: number;
    failed: number;
    acceptance_rate_pct: number | null;
  };
  conversion_chains: {
    confirmed_chain: number;
    confirmed_crm_only: number;
    client_submit_only_unconfirmed: number;
    missing_evidence: number;
  };
  evidence_totals: {
    confirmed_conversions: number;
    unconfirmed_client_submits: number;
    missing_evidence_records: number;
  };
  alerts: { enabled_rules: number; unacknowledged: number };
}

interface WebhookItem {
  id: number;
  project_id: number;
  project_name: string;
  endpoint_key: string;
  receive_path: string;
  name: string;
  provider_type: string;
  secret_prefix: string;
  default_traffic_mode: 'live' | 'test';
  store_pii_explicit: boolean;
  enabled: boolean;
  last_delivery_at: string | null;
  accepted_count: number;
  rejected_count: number;
  created_at: string;
}

interface WebhookDeliveryItem {
  id: number;
  webhook_id: number;
  delivery_id: string;
  status: string;
  http_status: number;
  error_code: string;
  error_message: string;
  traffic_mode: 'live' | 'test';
  correlation_id: string;
  attempt_count: number;
  sanitized_payload: Record<string, unknown>;
  received_at: string;
}

interface CorrelationRow {
  id: number;
  project_id: number;
  project_name: string;
  correlation_id: string;
  traffic_mode: 'live' | 'test';
  parent_url: string;
  iframe_dom_id: string;
  iframe_origin: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  click_id_type: string;
  click_id_value: string;
  iframe_request_at: string | null;
  iframe_ready_at: string | null;
  client_submit_at: string | null;
  crm_confirmed_at: string | null;
  chain_status:
    | 'confirmed_chain'
    | 'confirmed_crm_only'
    | 'client_submit_only_unconfirmed'
    | 'missing_evidence';
  evidence_count: number;
  missing_steps: string[];
  updated_at: string;
}

interface EvidenceRecord {
  id: number;
  project_id: number;
  project_name?: string;
  correlation_id: string;
  event_id: string;
  traffic_mode: 'live' | 'test';
  evidence_kind: string;
  confirmation_status: 'confirmed' | 'unconfirmed_client_only' | 'missing_evidence';
  external_lead_ref: string;
  utm_source: string;
  utm_medium: string;
  utm_campaign: string;
  click_id_type: string;
  click_id_value: string;
  pii_redacted: number;
  attachment_name: string;
  attachment_mime: string;
  attachment_size: number;
  attachment_sha256: string;
  notes: string;
  occurred_at: string;
}

interface AlertRuleItem {
  rule_type: 'transfer_failure_spike' | 'missing_utm_coverage';
  description: string;
  enabled: boolean;
  threshold_pct: number;
  window_hours: number;
  last_evaluated_at: string | null;
}

interface AlertItem {
  id: number;
  rule_type: string;
  severity: 'warning' | 'critical';
  summary: string;
  metric_value: number;
  threshold_value: number;
  acknowledged_at: string | null;
  created_at: string;
}

type SubTab = 'chains' | 'webhooks' | 'postmessage' | 'manual' | 'alerts';

const CHAIN_STATUS_META: Record<
  CorrelationRow['chain_status'],
  { label: string; tone: string }
> = {
  confirmed_chain: {
    label: 'Confirmed Full Chain',
    tone: 'text-emerald-700 dark:text-emerald-400',
  },
  confirmed_crm_only: {
    label: 'Confirmed (CRM Only)',
    tone: 'text-blue-700 dark:text-blue-400',
  },
  client_submit_only_unconfirmed: {
    label: 'Client Submit Only (Unconfirmed)',
    tone: 'text-amber-700 dark:text-amber-400',
  },
  missing_evidence: {
    label: 'Missing Evidence',
    tone: 'text-slate-600 dark:text-slate-400',
  },
};

export function IntegrationsView({
  me,
  creds,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
}) {
  const [subTab, setSubTab] = useState<SubTab>('chains');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [trafficFilter, setTrafficFilter] = useState<'all' | 'live' | 'test'>('all');

  const [health, setHealth] = useState<IntegrationHealth | null>(null);
  const [webhooks, setWebhooks] = useState<WebhookItem[]>([]);
  const [correlations, setCorrelations] = useState<CorrelationRow[]>([]);
  const [evidenceList, setEvidenceList] = useState<EvidenceRecord[]>([]);
  const [alertRules, setAlertRules] = useState<AlertRuleItem[]>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Drill-down drawer state
  const [drilldownId, setDrilldownId] = useState<string | null>(null);
  const [drilldownData, setDrilldownData] = useState<{
    correlation: CorrelationRow;
    missing_steps: string[];
    evidence: EvidenceRecord[];
    deliveries: WebhookDeliveryItem[];
  } | null>(null);

  // Webhook creation & secret reveal
  const [whName, setWhName] = useState('');
  const [whProvider, setWhProvider] = useState('hubspot');
  const [whTrafficMode, setWhTrafficMode] = useState<'live' | 'test'>(
    me.active_workspace.is_demo_sandbox ? 'test' : 'live'
  );
  const [whStorePii, setWhStorePii] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<{
    title: string;
    secret: string;
    path?: string;
  } | null>(null);
  const [selectedWebhookId, setSelectedWebhookId] = useState<number | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryItem[]>([]);

  // postMessage correlation generator
  const [pmParentUrl, setPmParentUrl] = useState('');
  const [pmIframeId, setPmIframeId] = useState('lead-form-frame');
  const [pmIframeOrigin, setPmIframeOrigin] = useState('');
  const [pmTrafficMode, setPmTrafficMode] = useState<'live' | 'test'>('test');
  const [generatedContract, setGeneratedContract] = useState<{
    correlation_id: string;
    correlation_token: string;
    parent_snippet: string;
    child_snippet: string;
  } | null>(null);

  // Manual evidence form
  const [manLeadRef, setManLeadRef] = useState('');
  const [manCorrId, setManCorrId] = useState('');
  const [manStatus, setManStatus] = useState<'confirmed' | 'missing_evidence'>('confirmed');
  const [manTrafficMode, setManTrafficMode] = useState<'live' | 'test'>(
    me.active_workspace.is_demo_sandbox ? 'test' : 'test'
  );
  const [manSource, setManSource] = useState('');
  const [manMedium, setManMedium] = useState('');
  const [manCampaign, setManCampaign] = useState('');
  const [manClickType, setManClickType] = useState('');
  const [manClickVal, setManClickVal] = useState('');
  const [manNotes, setManNotes] = useState('');
  const [manFile, setManFile] = useState<{
    filename: string;
    mime_type: string;
    content_base64: string;
    size: number;
  } | null>(null);

  const canMutate = ['owner_admin', 'developer_tester'].includes(me.active_workspace.role);
  const canRecordEvidence = ['owner_admin', 'developer_tester', 'analyst'].includes(
    me.active_workspace.role
  );

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const loadProjects = useCallback(async () => {
    try {
      const res = await apiRequest<ProjectOption[]>(
        `/api/v1/projects?workspace_id=${me.active_workspace.id}`,
        { creds }
      );
      const list = Array.isArray(res) ? res : [];
      setProjects(list);
      if (list.length > 0 && !selectedProjectId) {
        setSelectedProjectId(String(list[0].id));
        if (list[0].primary_landing_url) setPmParentUrl(list[0].primary_landing_url);
      }
    } catch {
      setProjects([]);
    }
  }, [creds, me.active_workspace.id, selectedProjectId]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    const qs = new URLSearchParams({
      workspace_id: String(me.active_workspace.id),
      traffic_mode: trafficFilter,
    });
    if (selectedProjectId) qs.set('project_id', selectedProjectId);

    try {
      const [h, wh, corrs, evs, al] = await Promise.all([
        apiRequest<IntegrationHealth>(`/api/v1/integrations/health?${qs.toString()}`, { creds }),
        apiRequest<{ webhooks: WebhookItem[] }>(`/api/v1/integrations/webhooks?${qs.toString()}`, {
          creds,
        }),
        apiRequest<{ correlations: CorrelationRow[] }>(
          `/api/v1/integrations/correlations?${qs.toString()}`,
          { creds }
        ),
        apiRequest<{ evidence: EvidenceRecord[] }>(
          `/api/v1/integrations/evidence?${qs.toString()}`,
          { creds }
        ),
        apiRequest<{ alerts: AlertItem[] }>(`/api/v1/integrations/alerts?${qs.toString()}`, {
          creds,
        }),
      ]);
      setHealth(h);
      setWebhooks(wh.webhooks || []);
      setCorrelations(corrs.correlations || []);
      setEvidenceList(evs.evidence || []);
      setAlerts(al.alerts || []);

      if (selectedProjectId) {
        const rulesRes = await apiRequest<{ rules: AlertRuleItem[] }>(
          `/api/v1/integrations/alerts/rules?workspace_id=${me.active_workspace.id}&project_id=${selectedProjectId}`,
          { creds }
        );
        setAlertRules(rulesRes.rules || []);
      } else {
        setAlertRules([]);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to load integrations data.');
    } finally {
      setLoading(false);
    }
  }, [creds, me.active_workspace.id, selectedProjectId, trafficFilter]);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openDrilldown = async (correlationId: string) => {
    setDrilldownId(correlationId);
    setDrilldownData(null);
    try {
      const data = await apiRequest<{
        correlation: CorrelationRow;
        missing_steps: string[];
        evidence: EvidenceRecord[];
        deliveries: WebhookDeliveryItem[];
      }>(
        `/api/v1/integrations/correlations/${encodeURIComponent(correlationId)}?workspace_id=${me.active_workspace.id}`,
        { creds }
      );
      setDrilldownData(data);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Unable to load correlation drill-down.');
    }
  };

  const loadDeliveries = async (webhookId: number) => {
    setSelectedWebhookId(webhookId);
    try {
      const res = await apiRequest<{ deliveries: WebhookDeliveryItem[] }>(
        `/api/v1/integrations/webhooks/${webhookId}/deliveries?workspace_id=${me.active_workspace.id}`,
        { creds }
      );
      setDeliveries(res.deliveries || []);
    } catch {
      setDeliveries([]);
    }
  };

  const handleCreateWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) {
      setErrorMsg('Select a project before creating a webhook endpoint.');
      return;
    }
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        webhook: WebhookItem & { signing_secret_once: string };
      }>('/api/v1/integrations/webhooks', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: Number(selectedProjectId),
          name: whName,
          provider_type: whProvider,
          default_traffic_mode: whTrafficMode,
          store_pii_explicit: whStorePii,
        },
      });
      setRevealedSecret({
        title: `Signing secret for "${res.webhook.name}"`,
        secret: res.webhook.signing_secret_once,
        path: res.webhook.receive_path,
      });
      setWhName('');
      setNotice('Webhook created. Copy the signing secret now — it is encrypted at rest and never shown again.');
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to create webhook.');
    }
  };

  const handleRotateSecret = async (wh: WebhookItem) => {
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ secret_prefix: string; signing_secret_once: string }>(
        `/api/v1/integrations/webhooks/${wh.id}/rotate-secret`,
        {
          method: 'POST',
          creds,
          body: { workspace_id: me.active_workspace.id },
        }
      );
      setRevealedSecret({
        title: `Rotated secret for "${wh.name}"`,
        secret: res.signing_secret_once,
        path: wh.receive_path,
      });
      setNotice(`Rotated signing secret for "${wh.name}". Previous secret is immediately invalid.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to rotate secret.');
    }
  };

  const handleToggleWebhook = async (wh: WebhookItem) => {
    try {
      await apiRequest(`/api/v1/integrations/webhooks/${wh.id}`, {
        method: 'PATCH',
        creds,
        body: { workspace_id: me.active_workspace.id, enabled: !wh.enabled },
      });
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update webhook.');
    }
  };

  const handleDeleteWebhook = async (wh: WebhookItem) => {
    try {
      await apiRequest(
        `/api/v1/integrations/webhooks/${wh.id}?workspace_id=${me.active_workspace.id}`,
        { method: 'DELETE', creds }
      );
      if (selectedWebhookId === wh.id) {
        setSelectedWebhookId(null);
        setDeliveries([]);
      }
      setNotice(`Deleted webhook "${wh.name}".`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to delete webhook.');
    }
  };

  const handleGenerateContract = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) {
      setErrorMsg('Select a project first.');
      return;
    }
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        correlation_id: string;
        correlation_token: string;
        contract: { parent_snippet: string; child_snippet: string };
      }>('/api/v1/integrations/postmessage/correlation', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: Number(selectedProjectId),
          parent_url: pmParentUrl,
          iframe_dom_id: pmIframeId,
          iframe_origin: pmIframeOrigin,
          traffic_mode: pmTrafficMode,
          mark_iframe_requested: true,
        },
      });
      setGeneratedContract({
        correlation_id: res.correlation_id,
        correlation_token: res.correlation_token,
        parent_snippet: res.contract.parent_snippet,
        child_snippet: res.contract.child_snippet,
      });
      setNotice(`Issued project-scoped correlation token ${res.correlation_id}.`);
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to issue correlation token.');
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) {
      setManFile(null);
      return;
    }
    if (file.size > 512 * 1024) {
      setErrorMsg('Attachment exceeds the 512 KB manual evidence upload limit.');
      setManFile(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      setManFile({
        filename: file.name,
        mime_type: file.type || 'text/plain',
        content_base64: base64,
        size: file.size,
      });
    };
    reader.readAsDataURL(file);
  };

  const handleUploadManualEvidence = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) {
      setErrorMsg('Select a project before uploading manual evidence.');
      return;
    }
    setErrorMsg(null);
    setNotice(null);
    try {
      await apiRequest('/api/v1/integrations/evidence/manual', {
        method: 'POST',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: Number(selectedProjectId),
          correlation_id: manCorrId || undefined,
          external_lead_ref: manLeadRef,
          confirmation_status: manStatus,
          traffic_mode: manTrafficMode,
          utm_source: manSource,
          utm_medium: manMedium,
          utm_campaign: manCampaign,
          click_id_type: manClickType,
          click_id_value: manClickVal,
          notes: manNotes,
          attachment: manFile
            ? {
                filename: manFile.filename,
                mime_type: manFile.mime_type,
                content_base64: manFile.content_base64,
              }
            : undefined,
        },
      });
      setManLeadRef('');
      setManCorrId('');
      setManNotes('');
      setManFile(null);
      setNotice(
        manStatus === 'confirmed'
          ? 'Manual conversion evidence recorded and reconciled with Analytics.'
          : 'Missing evidence audit note recorded (not counted as a verified conversion).'
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Manual evidence upload rejected.');
    }
  };

  const handleUpdateAlertRule = async (rule: AlertRuleItem, patch: Partial<AlertRuleItem>) => {
    if (!selectedProjectId) return;
    setErrorMsg(null);
    try {
      await apiRequest('/api/v1/integrations/alerts/rules', {
        method: 'PUT',
        creds,
        body: {
          workspace_id: me.active_workspace.id,
          project_id: Number(selectedProjectId),
          rule_type: rule.rule_type,
          enabled: patch.enabled ?? rule.enabled,
          threshold_pct: patch.threshold_pct ?? rule.threshold_pct,
          window_hours: patch.window_hours ?? rule.window_hours,
        },
      });
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to update alert rule.');
    }
  };

  const handleEvaluateAlerts = async () => {
    if (!selectedProjectId) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ evaluated_rules: number; triggered_count: number }>(
        '/api/v1/integrations/alerts/evaluate',
        {
          method: 'POST',
          creds,
          body: {
            workspace_id: me.active_workspace.id,
            project_id: Number(selectedProjectId),
            traffic_mode: trafficFilter === 'test' ? 'test' : 'live',
          },
        }
      );
      setNotice(
        `Evaluated ${res.evaluated_rules} enabled alert rule(s); ${res.triggered_count} new alert(s) triggered.`
      );
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Alert evaluation failed.');
    }
  };

  const handleAcknowledgeAlert = async (alertId: number) => {
    try {
      await apiRequest(`/api/v1/integrations/alerts/${alertId}/acknowledge`, {
        method: 'POST',
        creds,
        body: { workspace_id: me.active_workspace.id },
      });
      await loadAll();
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to acknowledge alert.');
    }
  };

  return (
    <div className="space-y-6">
      {/* Header & Filters */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Form/CRM Integrations &amp; Conversion Verification
          </h1>
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
            Origin-checked <span className="font-mono">postMessage</span> contracts, HMAC-signed
            replay-protected webhooks, manual evidence uploads, and end-to-end conversion chains.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by project"
            value={selectedProjectId}
            onChange={(e) => setSelectedProjectId(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="">All workspace projects</option>
            {projects.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
              </option>
            ))}
          </select>

          <div
            className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5 text-xs"
            role="group"
            aria-label="Traffic mode filter"
          >
            {(['all', 'live', 'test'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setTrafficFilter(m)}
                className={`px-2.5 py-1 rounded-md capitalize cursor-pointer ${
                  trafficFilter === m
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-medium'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {m}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => loadAll()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </section>

      {errorMsg && (
        <div className="p-3.5 rounded-xl border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)} aria-label="Dismiss error">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-800 dark:text-emerald-200 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss notice">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 4-Card Integration Health Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Active Signed Webhooks</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {health?.webhooks.enabled ?? 0}
            <span className="text-sm font-normal text-slate-400"> / {health?.webhooks.total ?? 0}</span>
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {health?.deliveries.accepted ?? 0} accepted · {health?.deliveries.security_rejected ?? 0} security blocked
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Confirmed CRM Conversions</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
            {health?.evidence_totals.confirmed_conversions ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Reconciled with Analytics verified totals
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Unconfirmed Client Submits</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-amber-700 dark:text-amber-400">
            {health?.evidence_totals.unconfirmed_client_submits ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Isolated from verified CRM conversions
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Opt-In Alerts</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {health?.alerts.unacknowledged ?? 0}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {health?.alerts.enabled_rules ?? 0} opt-in rule(s) enabled
          </p>
        </div>
      </section>

      {/* Sub-Navigation */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            { id: 'chains', label: 'Conversion Chains & Drill-Down', icon: ShieldCheck },
            { id: 'webhooks', label: 'Signed Webhooks', icon: Webhook },
            { id: 'postmessage', label: 'postMessage Contract', icon: Code2 },
            { id: 'manual', label: 'Manual Evidence', icon: FileUp },
            { id: 'alerts', label: 'Opt-In Alerts & GA4/GTM', icon: Bell },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSubTab(tab.id)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium border-b-2 transition-colors cursor-pointer ${
                active
                  ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400'
                  : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: CONVERSION CHAINS & DRILL-DOWN */}
      {subTab === 'chains' && (
        <section className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  End-to-End Conversion Verification Chains
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Client-side <span className="font-mono">client_form_submit</span> signals never
                  mark a conversion confirmed until backed by a signed CRM webhook or manual evidence.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                {correlations.length} chain(s)
              </span>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading conversion chains…</div>
            ) : correlations.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500 dark:text-slate-400">
                No conversion correlation chains recorded for this filter yet. Issue a postMessage
                correlation token, deliver a signed CRM webhook, or upload manual evidence.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                    <tr>
                      <th className="py-3 px-4 font-medium">Correlation ID</th>
                      <th className="py-3 px-4 font-medium">Mode</th>
                      <th className="py-3 px-4 font-medium">Attribution (UTM / Click ID)</th>
                      <th className="py-3 px-4 font-medium">4-Stage Chain</th>
                      <th className="py-3 px-4 font-medium">Verification Status</th>
                      <th className="py-3 px-4 font-medium text-right">Drill-Down</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {correlations.map((c) => {
                      const meta = CHAIN_STATUS_META[c.chain_status];
                      return (
                        <tr
                          key={c.correlation_id}
                          className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30"
                        >
                          <td className="py-3 px-4 font-mono text-slate-900 dark:text-white">
                            <div>{c.correlation_id}</div>
                            <div className="text-[11px] text-slate-500 font-sans">
                              {c.project_name}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono uppercase text-[11px] text-slate-600 dark:text-slate-300">
                            {c.traffic_mode}
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                            <div>
                              {c.utm_source || '—'} / {c.utm_medium || '—'} / {c.utm_campaign || '—'}
                            </div>
                            {c.click_id_type && (
                              <div className="text-slate-500">
                                {c.click_id_type}: {c.click_id_value.slice(0, 18)}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-2 text-[11px] font-mono">
                              <span className={c.parent_url ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}>
                                [1:URL]
                              </span>
                              <span
                                className={
                                  c.iframe_ready_at || c.iframe_request_at
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-slate-400'
                                }
                              >
                                [2:Frame]
                              </span>
                              <span
                                className={
                                  c.client_submit_at
                                    ? 'text-amber-600 dark:text-amber-400'
                                    : 'text-slate-400'
                                }
                              >
                                [3:Submit]
                              </span>
                              <span
                                className={
                                  c.crm_confirmed_at
                                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                                    : 'text-rose-500 dark:text-rose-400'
                                }
                              >
                                [4:CRM]
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <span className={`font-medium ${meta.tone}`}>{meta.label}</span>
                            {c.missing_steps.length > 0 && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                Missing: {c.missing_steps.join(', ')}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => openDrilldown(c.correlation_id)}
                              className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              Inspect ({c.evidence_count})
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {drilldownId && (
            <div className="bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900 dark:text-white font-mono">
                    Evidence Drill-Down · {drilldownId}
                  </h3>
                  {drilldownData && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Parent URL: {drilldownData.correlation.parent_url || 'Not captured'} · Iframe:{' '}
                      {drilldownData.correlation.iframe_dom_id || '—'} ({drilldownData.correlation.iframe_origin || '—'})
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setDrilldownId(null);
                    setDrilldownData(null);
                  }}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {!drilldownData ? (
                <p className="text-xs text-slate-500">Loading evidence records…</p>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Conversion Evidence Records ({drilldownData.evidence.length})
                    </h4>
                    {drilldownData.evidence.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No confirmation evidence recorded yet. Missing:{' '}
                        {drilldownData.missing_steps.join(', ')}.
                      </p>
                    ) : (
                      drilldownData.evidence.map((ev) => (
                        <div
                          key={ev.id}
                          className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-medium text-slate-900 dark:text-white">
                              {ev.evidence_kind}
                            </span>
                            <span
                              className={
                                ev.confirmation_status === 'confirmed'
                                  ? 'text-emerald-700 dark:text-emerald-400 font-medium'
                                  : 'text-amber-700 dark:text-amber-400 font-medium'
                              }
                            >
                              {ev.confirmation_status}
                            </span>
                          </div>
                          <div className="text-slate-500 dark:text-slate-400">
                            Lead Ref: <span className="font-mono">{ev.external_lead_ref || '—'}</span>{' '}
                            · PII Redacted: {ev.pii_redacted ? 'Yes' : 'No'}
                          </div>
                          {ev.attachment_name && (
                            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
                              Attachment: {ev.attachment_name} ({ev.attachment_size} B, SHA-256:{' '}
                              {ev.attachment_sha256.slice(0, 14)}…)
                            </div>
                          )}
                          {ev.notes && <div className="text-slate-600 dark:text-slate-300">{ev.notes}</div>}
                        </div>
                      ))
                    )}
                  </div>

                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Linked Webhook Deliveries ({drilldownData.deliveries.length})
                    </h4>
                    {drilldownData.deliveries.length === 0 ? (
                      <p className="text-xs text-slate-500">No webhook deliveries linked to this correlation.</p>
                    ) : (
                      drilldownData.deliveries.map((d) => (
                        <div
                          key={d.id}
                          className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between font-mono">
                            <span>{d.delivery_id}</span>
                            <span className={d.status === 'accepted' ? 'text-emerald-600' : 'text-rose-600'}>
                              {d.status} ({d.http_status})
                            </span>
                          </div>
                          <pre className="mt-1 p-2 rounded bg-slate-50 dark:bg-slate-950 text-[11px] overflow-x-auto font-mono text-slate-700 dark:text-slate-300">
                            {JSON.stringify(d.sanitized_payload, null, 2)}
                          </pre>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TAB 2: SIGNED WEBHOOKS */}
      {subTab === 'webhooks' && (
        <section className="space-y-5">
          {revealedSecret && (
            <div className="p-4 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {revealedSecret.title} (Displayed Once Only)
                </p>
                <button
                  type="button"
                  onClick={() => setRevealedSecret(null)}
                  className="text-amber-700 dark:text-amber-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code className="px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900 font-mono text-xs text-slate-900 dark:text-white break-all">
                  {revealedSecret.secret}
                </code>
                <button
                  type="button"
                  onClick={() => copyText('wh-secret', revealedSecret.secret)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded-lg bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 cursor-pointer"
                >
                  {copiedKey === 'wh-secret' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy Secret
                </button>
              </div>
              {revealedSecret.path && (
                <p className="text-[11px] font-mono text-amber-900 dark:text-amber-300">
                  Endpoint: {window.location.origin}
                  {revealedSecret.path} · Headers: X-TPS-Timestamp, X-TPS-Signature
                  (sha256=HMAC_SHA256(secret, &quot;timestamp.rawBody&quot;)), X-TPS-Delivery-Id
                </p>
              )}
            </div>
          )}

          {canMutate && (
            <form
              onSubmit={handleCreateWebhook}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Create Signed CRM / Form Webhook Connector
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Requires HMAC-SHA256 signature over raw request body, ±300s timestamp replay window,
                  and idempotent <span className="font-mono">X-TPS-Delivery-Id</span>. Raw lead PII
                  is stripped by default.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={whName}
                  onChange={(e) => setWhName(e.target.value)}
                  placeholder="Connector name (e.g. HubSpot Lead Sync)"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <select
                  value={whProvider}
                  onChange={(e) => setWhProvider(e.target.value)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="hubspot">HubSpot CRM</option>
                  <option value="salesforce">Salesforce</option>
                  <option value="zoho">Zoho CRM</option>
                  <option value="form_provider">Embedded Form Provider</option>
                  <option value="webhook_generic">Generic Signed Webhook</option>
                </select>
                <select
                  value={whTrafficMode}
                  onChange={(e) => setWhTrafficMode(e.target.value as 'live' | 'test')}
                  disabled={me.active_workspace.is_demo_sandbox}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="live">Default Traffic: Live</option>
                  <option value="test">Default Traffic: Test</option>
                </select>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Create Signed Webhook
                </button>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={whStorePii}
                  onChange={(e) => setWhStorePii(e.target.checked)}
                />
                Store hashed/masked lead identifier summary (raw cleartext email/phone is never stored)
              </label>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Configured Webhook Endpoints ({webhooks.length})
              </h3>
            </div>
            {webhooks.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No signed webhooks configured yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-medium">Connector</th>
                      <th className="py-3 px-4 font-medium">Receive Path</th>
                      <th className="py-3 px-4 font-medium">Secret</th>
                      <th className="py-3 px-4 font-medium">Deliveries</th>
                      <th className="py-3 px-4 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {webhooks.map((w) => (
                      <tr key={w.id}>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-900 dark:text-white">{w.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {w.provider_type} · {w.project_name} · default {w.default_traffic_mode}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          {w.receive_path}
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          {w.secret_prefix}
                        </td>
                        <td className="py-3 px-4 font-mono tabular-nums text-[11px]">
                          <span className="text-emerald-600 dark:text-emerald-400">{w.accepted_count} ok</span>
                          {' · '}
                          <span className="text-rose-600 dark:text-rose-400">{w.rejected_count} rejected</span>
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => loadDeliveries(w.id)}
                            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                          >
                            Logs
                          </button>
                          {canMutate && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleRotateSecret(w)}
                                title="Rotate signing secret"
                                className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                <KeyRound className="w-3 h-3" />
                                Rotate
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleWebhook(w)}
                                className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
                              >
                                {w.enabled ? 'Disable' : 'Enable'}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteWebhook(w)}
                                aria-label={`Delete ${w.name}`}
                                className="p-1 rounded border border-rose-200 dark:border-rose-900 text-rose-600 dark:text-rose-400 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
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
          </div>

          {selectedWebhookId && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Delivery Diagnostics (Webhook #{selectedWebhookId})
                </h3>
                <button
                  type="button"
                  onClick={() => setSelectedWebhookId(null)}
                  className="text-xs text-slate-500 cursor-pointer"
                >
                  Close
                </button>
              </div>
              {deliveries.length === 0 ? (
                <p className="text-xs text-slate-500">No deliveries logged for this webhook yet.</p>
              ) : (
                <div className="space-y-2">
                  {deliveries.map((d) => (
                    <div
                      key={d.id}
                      className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <div className="font-mono text-slate-900 dark:text-white">
                          {d.delivery_id} · HTTP {d.http_status} · {d.status}
                        </div>
                        {d.error_message && (
                          <div className="text-rose-600 dark:text-rose-400 mt-0.5">
                            {d.error_code}: {d.error_message}
                          </div>
                        )}
                      </div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {formatUtcInTimezone(d.received_at, me.active_workspace.timezone)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* TAB 3: POSTMESSAGE CONTRACT */}
      {subTab === 'postmessage' && (
        <section className="space-y-5">
          <form
            onSubmit={handleGenerateContract}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
          >
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                Origin-Validated postMessage Contract (<span className="font-mono">tps.iframe.v1</span>)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Generates a project-scoped HMAC correlation token linking the parent landing page,
                iframe readiness, and client form-submit signals. Client submit events are stored
                strictly as <span className="font-mono">unconfirmed_client_only</span> until a
                signed CRM webhook confirms the lead.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <input
                type="url"
                required
                value={pmParentUrl}
                onChange={(e) => setPmParentUrl(e.target.value)}
                placeholder="https://example.com/offer?utm_source=google"
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <input
                type="text"
                required
                value={pmIframeId}
                onChange={(e) => setPmIframeId(e.target.value)}
                placeholder="Configured iframe DOM ID"
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <input
                type="url"
                required
                value={pmIframeOrigin}
                onChange={(e) => setPmIframeOrigin(e.target.value)}
                placeholder="https://forms.example-crm.com"
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                disabled={!canRecordEvidence}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                Issue Correlation Token
              </button>
            </div>
            <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
              <span>Traffic Label:</span>
              <select
                value={pmTrafficMode}
                onChange={(e) => setPmTrafficMode(e.target.value as 'live' | 'test')}
                className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="test">Test verification</option>
                <option value="live">Live production</option>
              </select>
            </div>
          </form>

          {generatedContract && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                    Parent Page Listener (SDK Bridge)
                  </h3>
                  <button
                    type="button"
                    onClick={() => copyText('pm-parent', generatedContract.parent_snippet)}
                    className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 cursor-pointer"
                  >
                    {copiedKey === 'pm-parent' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
                <p className="text-[11px] font-mono text-slate-500">
                  Correlation ID: {generatedContract.correlation_id}
                </p>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 text-[11px] font-mono overflow-x-auto text-slate-800 dark:text-slate-200">
                  {generatedContract.parent_snippet}
                </pre>
              </div>

              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                    Child Iframe Destination Snippet
                  </h3>
                  <button
                    type="button"
                    onClick={() => copyText('pm-child', generatedContract.child_snippet)}
                    className="inline-flex items-center gap-1 text-xs text-blue-600 dark:text-blue-400 cursor-pointer"
                  >
                    {copiedKey === 'pm-child' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    Copy
                  </button>
                </div>
                <p className="text-[11px] text-slate-500">
                  Include <span className="font-mono">correlation_id</span> in a hidden CRM form
                  field so the signed webhook closes the 4-stage chain.
                </p>
                <pre className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 text-[11px] font-mono overflow-x-auto text-slate-800 dark:text-slate-200">
                  {generatedContract.child_snippet}
                </pre>
              </div>
            </div>
          )}
        </section>
      )}

      {/* TAB 4: MANUAL EVIDENCE */}
      {subTab === 'manual' && (
        <section className="space-y-5">
          {canRecordEvidence && (
            <form
              onSubmit={handleUploadManualEvidence}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Upload Manual Destination / CRM Evidence
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  For providers without webhook APIs. Accepts non-executable JSON, CSV, TXT, PNG, or
                  JPEG files up to 512 KB with magic-byte and SHA-256 verification.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <input
                  type="text"
                  required
                  value={manLeadRef}
                  onChange={(e) => setManLeadRef(e.target.value)}
                  placeholder="External CRM Lead Ref (e.g. CRM-9042)"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={manCorrId}
                  onChange={(e) => setManCorrId(e.target.value)}
                  placeholder="Correlation ID (optional)"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <select
                  value={manStatus}
                  onChange={(e) =>
                    setManStatus(e.target.value as 'confirmed' | 'missing_evidence')
                  }
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="confirmed">Confirmed CRM Record</option>
                  <option value="missing_evidence">Missing Evidence (Do Not Count)</option>
                </select>
                <select
                  value={manTrafficMode}
                  onChange={(e) => setManTrafficMode(e.target.value as 'live' | 'test')}
                  disabled={me.active_workspace.is_demo_sandbox}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  <option value="test">Test Conversion</option>
                  <option value="live">Live Conversion</option>
                </select>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                <input
                  type="text"
                  value={manSource}
                  onChange={(e) => setManSource(e.target.value)}
                  placeholder="utm_source"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={manMedium}
                  onChange={(e) => setManMedium(e.target.value)}
                  placeholder="utm_medium"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={manCampaign}
                  onChange={(e) => setManCampaign(e.target.value)}
                  placeholder="utm_campaign"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={manClickType}
                  onChange={(e) => setManClickType(e.target.value)}
                  placeholder="Click ID type (e.g. gclid)"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="text"
                  value={manClickVal}
                  onChange={(e) => setManClickVal(e.target.value)}
                  placeholder="Click ID value"
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-center">
                <input
                  type="text"
                  value={manNotes}
                  onChange={(e) => setManNotes(e.target.value)}
                  placeholder="Verification notes (no raw lead PII)"
                  className="md:col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
                <input
                  type="file"
                  accept=".json,.csv,.txt,.png,.jpg,.jpeg"
                  onChange={handleFileChange}
                  className="text-xs text-slate-600 dark:text-slate-300"
                />
              </div>

              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-500">
                  {manFile
                    ? `Selected: ${manFile.filename} (${manFile.size} bytes)`
                    : 'Optional attachment: JSON, CSV, TXT, PNG, JPEG (max 512 KB)'}
                </span>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Record Manual Evidence
                </button>
              </div>
            </form>
          )}

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-4 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Recorded Conversion Evidence Ledger ({evidenceList.length})
              </h3>
            </div>
            {evidenceList.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                No evidence records stored yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <tr>
                      <th className="py-3 px-4 font-medium">Type &amp; Status</th>
                      <th className="py-3 px-4 font-medium">Correlation / Lead Ref</th>
                      <th className="py-3 px-4 font-medium">Mode</th>
                      <th className="py-3 px-4 font-medium">UTMs</th>
                      <th className="py-3 px-4 font-medium">Attachment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {evidenceList.map((e) => (
                      <tr key={e.id}>
                        <td className="py-3 px-4">
                          <div className="font-mono text-slate-900 dark:text-white">{e.evidence_kind}</div>
                          <div
                            className={`text-[11px] font-medium ${
                              e.confirmation_status === 'confirmed'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-amber-600 dark:text-amber-400'
                            }`}
                          >
                            {e.confirmation_status}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px]">
                          <div>{e.correlation_id}</div>
                          <div className="text-slate-500">{e.external_lead_ref || '—'}</div>
                        </td>
                        <td className="py-3 px-4 font-mono uppercase text-[11px]">{e.traffic_mode}</td>
                        <td className="py-3 px-4 font-mono text-[11px]">
                          {e.utm_source || '—'} / {e.utm_medium || '—'} / {e.utm_campaign || '—'}
                        </td>
                        <td className="py-3 px-4 font-mono text-[11px] text-slate-600 dark:text-slate-400">
                          {e.attachment_name
                            ? `${e.attachment_name} (${e.attachment_sha256.slice(0, 10)}…)`
                            : 'None'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      )}

      {/* TAB 5: OPT-IN ALERTS & GA4/GTM GUIDE */}
      {subTab === 'alerts' && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Opt-In Health Alerts (Disabled by Default)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Evaluates real UTM test failures, webhook rejections, and missing UTM coverage.
                </p>
              </div>
              <button
                type="button"
                disabled={!selectedProjectId || !canRecordEvidence}
                onClick={handleEvaluateAlerts}
                className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
              >
                Run Evaluation
              </button>
            </div>

            {!selectedProjectId ? (
              <p className="text-xs text-slate-500">Select a specific project to manage opt-in alert rules.</p>
            ) : (
              <div className="space-y-3">
                {alertRules.map((rule) => (
                  <div
                    key={rule.rule_type}
                    className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-mono font-semibold text-slate-900 dark:text-white">
                        {rule.rule_type}
                      </span>
                      <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                        <input
                          type="checkbox"
                          disabled={!canMutate}
                          checked={rule.enabled}
                          onChange={(e) =>
                            handleUpdateAlertRule(rule, { enabled: e.target.checked })
                          }
                        />
                        {rule.enabled ? 'Enabled' : 'Disabled'}
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {rule.description}
                    </p>
                    <div className="flex items-center gap-3 text-xs">
                      <label className="flex items-center gap-1.5">
                        Threshold %:
                        <input
                          type="number"
                          min={1}
                          max={100}
                          disabled={!canMutate}
                          defaultValue={rule.threshold_pct}
                          onBlur={(e) =>
                            handleUpdateAlertRule(rule, {
                              threshold_pct: Number(e.target.value) || rule.threshold_pct,
                            })
                          }
                          className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                        />
                      </label>
                      <label className="flex items-center gap-1.5">
                        Window (h):
                        <input
                          type="number"
                          min={1}
                          max={168}
                          disabled={!canMutate}
                          defaultValue={rule.window_hours}
                          onBlur={(e) =>
                            handleUpdateAlertRule(rule, {
                              window_hours: Number(e.target.value) || rule.window_hours,
                            })
                          }
                          className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                        />
                      </label>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="pt-2 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Triggered Alerts ({alerts.length})
              </h3>
              {alerts.length === 0 ? (
                <p className="text-xs text-slate-500">No alerts triggered.</p>
              ) : (
                alerts.map((a) => (
                  <div
                    key={a.id}
                    className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 text-xs flex items-start justify-between gap-3"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-slate-900 dark:text-white">
                        {a.severity === 'critical' ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                        ) : (
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                        )}
                        <span className="font-mono">{a.rule_type}</span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">{a.summary}</p>
                    </div>
                    {a.acknowledged_at ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-emerald-600 dark:text-emerald-400 shrink-0">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Ack
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleAcknowledgeAlert(a.id)}
                        className="px-2.5 py-1 text-[11px] rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer shrink-0"
                      >
                        Acknowledge
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* GA4/GTM & External Destination Verification Guide */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                GA4 / GTM &amp; External Destination Verification Requirements
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Full guide stored in <span className="font-mono">docs/INTEGRATIONS_GA4_GTM.md</span>.
              </p>
            </div>
            <div className="space-y-3 text-xs text-slate-700 dark:text-slate-300">
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-white">
                  1. Cross-Origin Browser Reality
                </p>
                <p>
                  Browsers block parent pages from reading cross-origin iframe DOM or hidden form
                  inputs. TPS-UTM-Param Expert transfers UTMs into the iframe URL, then relies on
                  cooperative <span className="font-mono">tps.iframe.v1</span> postMessage events
                  for readiness and signed server webhooks for confirmed conversions.
                </p>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-white">
                  2. GA4 &amp; GTM Cross-Domain / Iframe Verification
                </p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    Configure GA4 cross-domain linker domains for both the parent landing domain and
                    embedded form host so <span className="font-mono">_gl</span> and UTMs persist.
                  </li>
                  <li>
                    Add the parent domain to GA4 &quot;List unwanted referrals&quot; so embedded form
                    conversions are not misattributed to self-referrals.
                  </li>
                  <li>
                    In GTM Preview / GA4 DebugView, verify the parent landing hit carries UTMs and
                    the iframe hit preserves UTMs + <span className="font-mono">correlation_id</span>.
                  </li>
                </ul>
              </div>
              <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-white">
                  3. External CRM Requirements (HubSpot / Salesforce / Zoho / Custom)
                </p>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    Map hidden fields (<span className="font-mono">utm_source</span>,{' '}
                    <span className="font-mono">utm_medium</span>,{' '}
                    <span className="font-mono">utm_campaign</span>, click IDs, and{' '}
                    <span className="font-mono">correlation_id</span>) into CRM contact properties.
                  </li>
                  <li>
                    Dispatch a signed POST webhook with <span className="font-mono">X-TPS-Timestamp</span>,{' '}
                    <span className="font-mono">X-TPS-Signature</span>, and{' '}
                    <span className="font-mono">X-TPS-Delivery-Id</span>. Avoid sending raw lead PII.
                  </li>
                  <li>
                    If the provider has no webhook API, export a redacted JSON/CSV/PNG confirmation
                    and upload it under <strong>Manual Evidence</strong>.
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
