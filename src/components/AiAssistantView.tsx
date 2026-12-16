import { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Cpu,
  Eye,
  KeyRound,
  Lock,
  MessageSquarePlus,
  Play,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';

type AiTab = 'assistant' | 'providers';
type TrafficMode = 'live' | 'test';

interface ProjectOption {
  id: number;
  name: string;
}

interface AiProviderPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  requiresApiKey: boolean;
  isPrivateDefault: boolean;
  notes: string;
}

interface AiProviderItem {
  id: number;
  workspace_id: number;
  name: string;
  provider_preset: string;
  base_url: string;
  model_id: string;
  has_api_key: boolean;
  api_key_masked: string;
  allow_private_endpoint: boolean;
  timeout_ms: number;
  max_tokens: number;
  is_default: boolean;
  enabled: boolean;
  last_test_status: string;
  last_test_message: string;
  last_tested_at: string | null;
  created_at: string;
  updated_at: string;
}

interface AiConversationItem {
  id: number;
  workspace_id: number;
  project_id: number | null;
  project_name: string | null;
  title: string;
  traffic_mode: TrafficMode;
  created_at: string;
  updated_at: string;
}

interface SharedContextDisclosure {
  workspace_id?: number;
  project_id?: number | null;
  project_name?: string;
  traffic_mode?: TrafficMode;
  pii_included?: boolean;
  tools_executed?: Array<{ name: string; record_count: number; summary: string }>;
  provider_endpoint_host?: string;
  prompt_injection_boundaries?: string;
}

interface AiMessageItem {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  content: string;
  execution_mode: 'user_prompt' | 'live_provider' | 'offline_diagnostic';
  provider_name: string;
  model_id: string;
  tools_invoked: Array<{ name: string; record_count: number; summary: string }>;
  shared_context: SharedContextDisclosure;
  offline_reason: string;
  created_at: string;
}

const QUICK_PROMPTS: Array<{ label: string; prompt: string }> = [
  {
    label: 'Diagnose Missing UTMs',
    prompt:
      'Analyze our project readiness, recent test runs, and funnel metrics to explain why UTM parameters might be missing across landing pages and iframes.',
  },
  {
    label: 'Audit Iframe Readiness',
    prompt:
      'Compare iframe loads against verified tps.iframe.v1 readiness signals and suggest concrete steps to fix drop-off.',
  },
  {
    label: 'Verify Conversion Chains',
    prompt:
      'Summarize confirmed CRM webhook conversions vs unconfirmed client-only form submissions and highlight any gaps.',
  },
  {
    label: 'Review Recent Test Runs',
    prompt:
      'Inspect recent non-live UTM Tester runs and identify the top blocked or failing stages.',
  },
];

export function AiAssistantView({
  me,
  creds,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
}) {
  const [activeTab, setActiveTab] = useState<AiTab>('assistant');
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [providers, setProviders] = useState<AiProviderItem[]>([]);
  const [presets, setPresets] = useState<AiProviderPreset[]>([]);
  const [conversations, setConversations] = useState<AiConversationItem[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<number | null>(null);
  const [messages, setMessages] = useState<AiMessageItem[]>([]);
  const [expandedDisclosureId, setExpandedDisclosureId] = useState<number | null>(null);

  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [trafficMode, setTrafficMode] = useState<TrafficMode>('live');
  const [preferOffline, setPreferOffline] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [promptInput, setPromptInput] = useState('');

  const [loadingInit, setLoadingInit] = useState(true);
  const [sending, setSending] = useState(false);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [savingProvider, setSavingProvider] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Provider configuration form
  const [presetId, setPresetId] = useState('openai');
  const [providerName, setProviderName] = useState('OpenAI Primary');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [modelId, setModelId] = useState('gpt-4o-mini');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [allowPrivateEndpoint, setAllowPrivateEndpoint] = useState(false);
  const [timeoutMs, setTimeoutMs] = useState(15000);
  const [maxTokens, setMaxTokens] = useState(900);
  const [isDefaultProvider, setIsDefaultProvider] = useState(true);

  const workspaceId = me.active_workspace.id;
  const tz = me.active_workspace.timezone || 'Asia/Kolkata';
  const canManageProviders =
    me.active_workspace.role === 'owner_admin' && !me.user.is_demo_account;

  const loadWorkspaceData = useCallback(async () => {
    setLoadingInit(true);
    setError(null);
    try {
      const [projRes, provRes, convRes] = await Promise.all([
        apiRequest<ProjectOption[]>(`/api/v1/projects?workspace_id=${workspaceId}`, { creds }).catch(
          () => [] as ProjectOption[]
        ),
        apiRequest<{ providers: AiProviderItem[]; presets: AiProviderPreset[] }>(
          `/api/v1/ai/providers?workspace_id=${workspaceId}`,
          { creds }
        ),
        apiRequest<{ conversations: AiConversationItem[] }>(
          `/api/v1/ai/conversations?workspace_id=${workspaceId}`,
          { creds }
        ),
      ]);

      setProjects(Array.isArray(projRes) ? projRes : []);
      setProviders(provRes.providers || []);
      setPresets(provRes.presets || []);
      setConversations(convRes.conversations || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load AI Gateway data.');
    } finally {
      setLoadingInit(false);
    }
  }, [creds, workspaceId]);

  useEffect(() => {
    setActiveConversationId(null);
    setMessages([]);
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  const loadConversationMessages = useCallback(
    async (convId: number) => {
      setError(null);
      try {
        const res = await apiRequest<{
          conversation: AiConversationItem;
          messages: AiMessageItem[];
        }>(`/api/v1/ai/conversations/${convId}/messages?workspace_id=${workspaceId}`, { creds });
        setActiveConversationId(convId);
        setMessages(res.messages || []);
        const lastAssistant = [...(res.messages || [])].reverse().find((m) => m.role === 'assistant');
        if (lastAssistant) setExpandedDisclosureId(lastAssistant.id);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Unable to load conversation thread.');
      }
    },
    [creds, workspaceId]
  );

  const handleSelectPreset = (nextPresetId: string) => {
    setPresetId(nextPresetId);
    const match = presets.find((p) => p.id === nextPresetId);
    if (match) {
      setProviderName(match.label);
      setBaseUrl(match.baseUrl);
      setModelId(match.defaultModel);
      setAllowPrivateEndpoint(match.isPrivateDefault);
    }
  };

  const handleSendChat = async (overridePrompt?: string) => {
    const prompt = (overridePrompt ?? promptInput).trim();
    if (prompt.length < 2) {
      setError('Enter a diagnostic question (at least 2 characters).');
      return;
    }

    setSending(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        conversation: AiConversationItem;
        user_message: AiMessageItem;
        assistant_message: AiMessageItem;
      }>('/api/v1/ai/chat', {
        method: 'POST',
        creds,
        body: {
          workspace_id: workspaceId,
          conversation_id: activeConversationId,
          project_id: selectedProjectId ? Number(selectedProjectId) : null,
          traffic_mode: trafficMode,
          provider_id: selectedProviderId ? Number(selectedProviderId) : null,
          prefer_offline: preferOffline,
          prompt,
        },
      });

      if (!overridePrompt) setPromptInput('');
      setActiveConversationId(res.conversation.id);
      setMessages((prev) => [...prev, res.user_message, res.assistant_message]);
      setExpandedDisclosureId(res.assistant_message.id);
      setConversations((prev) => {
        const filtered = prev.filter((c) => c.id !== res.conversation.id);
        return [res.conversation, ...filtered];
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to complete AI diagnostic query.');
    } finally {
      setSending(false);
    }
  };

  const handleDeleteConversation = async (convId: number) => {
    setError(null);
    try {
      await apiRequest(`/api/v1/ai/conversations/${convId}?workspace_id=${workspaceId}`, {
        method: 'DELETE',
        creds,
      });
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConversationId === convId) {
        setActiveConversationId(null);
        setMessages([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete conversation.');
    }
  };

  const handleCreateProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProvider(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/v1/ai/providers', {
        method: 'POST',
        creds,
        body: {
          workspace_id: workspaceId,
          name: providerName,
          provider_preset: presetId,
          base_url: baseUrl,
          model_id: modelId,
          api_key: apiKeyInput,
          allow_private_endpoint: allowPrivateEndpoint,
          timeout_ms: Number(timeoutMs),
          max_tokens: Number(maxTokens),
          is_default: isDefaultProvider,
          enabled: true,
        },
      });
      setApiKeyInput('');
      setNotice('AI provider saved with server-side AES-256-GCM encrypted credentials and SSRF validation.');
      await loadWorkspaceData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save AI provider configuration.');
    } finally {
      setSavingProvider(false);
    }
  };

  const handleTestProvider = async (id: number) => {
    setTestingId(id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        status: string;
        message: string;
        provider: AiProviderItem;
      }>(`/api/v1/ai/providers/${id}/test`, {
        method: 'POST',
        creds,
        body: { workspace_id: workspaceId },
      });
      setProviders((prev) => prev.map((p) => (p.id === id ? res.provider : p)));
      if (res.ok) setNotice(res.message);
      else setError(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Connectivity test failed.');
    } finally {
      setTestingId(null);
    }
  };

  const handleToggleProviderDefault = async (provider: AiProviderItem) => {
    setError(null);
    try {
      await apiRequest(`/api/v1/ai/providers/${provider.id}`, {
        method: 'PATCH',
        creds,
        body: {
          workspace_id: workspaceId,
          is_default: true,
          enabled: true,
        },
      });
      setNotice(`"${provider.name}" set as workspace default AI provider.`);
      await loadWorkspaceData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update default provider.');
    }
  };

  const handleDeleteProvider = async (id: number) => {
    setError(null);
    try {
      await apiRequest(`/api/v1/ai/providers/${id}?workspace_id=${workspaceId}`, {
        method: 'DELETE',
        creds,
      });
      setNotice('AI provider configuration deleted.');
      await loadWorkspaceData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete AI provider.');
    }
  };

  const enabledProviders = providers.filter((p) => p.enabled);
  const activeDefaultProvider =
    enabledProviders.find((p) => String(p.id) === selectedProviderId) ||
    enabledProviders.find((p) => p.is_default) ||
    enabledProviders[0] ||
    null;

  return (
    <div className="space-y-6">
      {/* Page Header & Tab Navigation */}
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
            <Bot className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            AI Provider Gateway &amp; Read-Only Assistant
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Strictly read-only attribution diagnosis with encrypted credentials, SSRF egress blocks, prompt-injection boundaries, and offline fallback.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('assistant')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'assistant'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Diagnostic Assistant
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('providers')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'providers'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            AI Provider Gateway ({providers.length})
          </button>
        </div>
      </div>

      {me.user.is_demo_account && (
        <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <Lock className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Demo Sandbox Offline Mode:</strong> Demo accounts operate in read-only offline diagnostic mode and cannot configure or query external AI providers.
          </div>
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

      {loadingInit ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-xs text-slate-500">
          Loading AI gateway state...
        </div>
      ) : activeTab === 'assistant' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Rail: Scope & Conversations */}
          <aside className="lg:col-span-4 space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Diagnosis Scope
                </h2>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  Zero PII
                </span>
              </div>

              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="block text-slate-500 dark:text-slate-400 mb-1">
                    Project Scope
                  </label>
                  <select
                    aria-label="Project Scope"
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                  >
                    <option value="">All Workspace Projects</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">
                      Traffic Slice
                    </label>
                    <select
                      aria-label="Traffic Slice"
                      value={trafficMode}
                      onChange={(e) => setTrafficMode(e.target.value as TrafficMode)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200"
                    >
                      <option value="live">Live Traffic</option>
                      <option value="test">Test Traffic</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-slate-500 dark:text-slate-400 mb-1">
                      Provider Route
                    </label>
                    <select
                      aria-label="Provider Route"
                      disabled={preferOffline || me.user.is_demo_account || enabledProviders.length === 0}
                      value={selectedProviderId}
                      onChange={(e) => setSelectedProviderId(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 disabled:opacity-50"
                    >
                      {enabledProviders.length === 0 ? (
                        <option value="">Offline Engine</option>
                      ) : (
                        <>
                          <option value="">Workspace Default</option>
                          {enabledProviders.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.name} ({p.model_id})
                            </option>
                          ))}
                        </>
                      )}
                    </select>
                  </div>
                </div>

                <label className="flex items-center gap-2 pt-1 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preferOffline || me.user.is_demo_account}
                    disabled={me.user.is_demo_account}
                    onChange={(e) => setPreferOffline(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-600"
                  />
                  <span>Run in deterministic Offline Diagnostic Mode</span>
                </label>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-2">
                  {preferOffline || me.user.is_demo_account || !activeDefaultProvider ? (
                    <>
                      <WifiOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>Using built-in read-only offline diagnostic engine</span>
                    </>
                  ) : (
                    <>
                      <Cpu className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="truncate">
                        Active: {activeDefaultProvider.name} ({activeDefaultProvider.model_id})
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Thread List */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Diagnostic Threads ({conversations.length})
                </h2>
                <button
                  type="button"
                  onClick={() => {
                    setActiveConversationId(null);
                    setMessages([]);
                    setExpandedDisclosureId(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                >
                  <MessageSquarePlus className="w-3.5 h-3.5" />
                  New Thread
                </button>
              </div>
              {conversations.length === 0 ? (
                <div className="p-4 text-xs text-slate-500 dark:text-slate-400">
                  Ask a question or click a quick diagnostic prompt to start an audited thread.
                </div>
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
                  {conversations.map((conv) => {
                    const selected = conv.id === activeConversationId;
                    return (
                      <li
                        key={conv.id}
                        className={`px-4 py-2.5 flex items-center justify-between gap-2 ${
                          selected ? 'bg-slate-100 dark:bg-slate-800/80' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => loadConversationMessages(conv.id)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <div className="text-xs font-medium text-slate-900 dark:text-white truncate">
                            {conv.title}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                            {conv.traffic_mode.toUpperCase()} · {formatUtcInTimezone(conv.updated_at, tz)}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteConversation(conv.id)}
                          aria-label={`Delete conversation ${conv.title}`}
                          className="p-1 text-slate-400 hover:text-red-600 dark:hover:text-red-400 cursor-pointer shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </aside>

          {/* Right Panel: Conversation & Shared-Context Disclosure */}
          <section className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col min-h-[560px]">
            <div className="p-4 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>
                  Read-only telemetry tools only · Zero raw PII · Untrusted evidence wrapped in{' '}
                  <code className="font-mono text-[11px]">&lt;untrusted_telemetry_evidence&gt;</code>
                </span>
              </div>
            </div>

            {/* Quick Starters */}
            <div className="px-4 sm:px-6 py-3 border-b border-slate-100 dark:border-slate-800 flex flex-wrap gap-2">
              {QUICK_PROMPTS.map((qp) => (
                <button
                  key={qp.label}
                  type="button"
                  disabled={sending}
                  onClick={() => handleSendChat(qp.prompt)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-50"
                >
                  {qp.label}
                </button>
              ))}
            </div>

            {/* Messages Stream */}
            <div className="flex-1 p-4 sm:p-6 space-y-5 overflow-y-auto max-h-[540px]">
              {messages.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <Bot className="w-8 h-8 text-slate-400 mx-auto" />
                  <p className="text-sm font-medium text-slate-900 dark:text-white">
                    Ask for an attribution or iframe diagnostics audit
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                    Each query runs 4 read-only workspace inspection tools and discloses the exact non-PII context sent to the configured provider (or local offline engine).
                  </p>
                </div>
              ) : (
                messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  const disclosureOpen = expandedDisclosureId === msg.id;
                  const sc = msg.shared_context || {};
                  return (
                    <div
                      key={msg.id}
                      className={`space-y-2 ${isUser ? 'pl-8 sm:pl-16' : 'pr-4 sm:pr-10'}`}
                    >
                      <div
                        className={`rounded-xl border p-4 text-xs leading-relaxed ${
                          isUser
                            ? 'border-blue-200 dark:border-blue-900/60 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-slate-100'
                            : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 text-slate-800 dark:text-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-200/70 dark:border-slate-800 text-[11px]">
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {isUser
                              ? 'Operator Prompt'
                              : msg.execution_mode === 'live_provider'
                                ? `${msg.provider_name} (${msg.model_id})`
                                : 'Offline Read-Only Diagnostic Engine'}
                          </span>
                          <span className="font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {formatUtcInTimezone(msg.created_at, tz)}
                          </span>
                        </div>

                        {!isUser && msg.offline_reason && (
                          <div className="mb-3 px-3 py-2 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-[11px] text-amber-800 dark:text-amber-300">
                            {msg.offline_reason}
                          </div>
                        )}

                        <div className="whitespace-pre-wrap font-sans text-xs">{msg.content}</div>

                        {!isUser && (
                          <div className="mt-3 pt-2.5 border-t border-slate-200 dark:border-slate-800">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedDisclosureId(disclosureOpen ? null : msg.id)
                              }
                              className="inline-flex items-center gap-1.5 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              {disclosureOpen
                                ? 'Hide Shared-Context Disclosure'
                                : `Inspect Shared-Context Disclosure (${msg.tools_invoked.length} read-only tools · Zero PII)`}
                            </button>

                            {disclosureOpen && (
                              <div className="mt-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 space-y-2 text-[11px]">
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 font-mono text-slate-600 dark:text-slate-300">
                                  <div>Project: {sc.project_name || 'All Projects'}</div>
                                  <div>Traffic: {(sc.traffic_mode || 'live').toUpperCase()}</div>
                                  <div>PII Included: {sc.pii_included ? 'Yes' : 'false (Zero PII)'}</div>
                                  <div>Host: {sc.provider_endpoint_host || 'offline_local_engine'}</div>
                                </div>
                                <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                                  {(msg.tools_invoked || []).map((t) => (
                                    <div
                                      key={t.name}
                                      className="flex flex-wrap items-center justify-between gap-2 text-slate-600 dark:text-slate-300"
                                    >
                                      <span className="font-mono font-medium text-slate-800 dark:text-slate-200">
                                        {t.name}
                                      </span>
                                      <span className="text-slate-500 dark:text-slate-400">
                                        {t.summary}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Prompt Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSendChat();
              }}
              className="p-4 sm:px-6 border-t border-slate-200 dark:border-slate-800 space-y-2.5"
            >
              <textarea
                rows={3}
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault();
                    handleSendChat();
                  }
                }}
                placeholder="Ask about UTM drops, iframe postMessage readiness, redirect stripping, or conversion chain discrepancies..."
                className="w-full px-3.5 py-2.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white resize-y"
              />
              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Ctrl/Cmd + Enter to submit · AI tools cannot edit projects, campaigns, or settings
                </span>
                <button
                  type="submit"
                  disabled={sending}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  {sending ? 'Inspecting Evidence...' : 'Run Diagnosis'}
                </button>
              </div>
            </form>
          </section>
        </div>
      ) : (
        /* AI PROVIDER GATEWAY TAB */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Configured Providers Table / List */}
          <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Configured OpenAI-Compatible Providers ({providers.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Keys are stored encrypted with AES-256-GCM and always returned masked.
                </p>
              </div>
            </div>

            {providers.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No external AI provider configured yet. Built-in offline diagnostic mode remains active until you connect a gateway.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {providers.map((p) => (
                  <div key={p.id} className="p-5 sm:px-6 space-y-3 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-slate-900 dark:text-white">
                            {p.name}
                          </span>
                          {p.is_default && (
                            <span className="font-mono text-[10px] px-2 py-0.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300">
                              DEFAULT
                            </span>
                          )}
                          {p.allow_private_endpoint && (
                            <span className="font-mono text-[10px] px-2 py-0.5 rounded border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300">
                              PRIVATE OPT-IN
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                          {p.base_url} · model={p.model_id}
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 font-mono">
                          <KeyRound className="w-3 h-3 text-slate-400" />
                          <span>API Key: {p.has_api_key ? p.api_key_masked : 'None configured'}</span>
                        </div>
                      </div>

                      {canManageProviders && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={testingId === p.id}
                            onClick={() => handleTestProvider(p.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <Play className="w-3 h-3" />
                            {testingId === p.id ? 'Testing...' : 'Test'}
                          </button>
                          {!p.is_default && (
                            <button
                              type="button"
                              onClick={() => handleToggleProviderDefault(p)}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                            >
                              Set Default
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleDeleteProvider(p.id)}
                            aria-label={`Delete provider ${p.name}`}
                            className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1 font-mono">
                        {p.last_test_status === 'ok' ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        ) : p.last_test_status === 'blocked' ? (
                          <ShieldAlert className="w-3.5 h-3.5 text-red-600 dark:text-red-400" />
                        ) : (
                          <Cpu className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        Status: {p.last_test_status}
                      </span>
                      {p.last_test_message && <span>· {p.last_test_message}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Add Provider Form */}
          <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Add OpenAI-Compatible Provider
            </h2>

            {!canManageProviders ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {me.user.is_demo_account
                  ? 'Demo Sandbox accounts cannot add or test external AI provider gateways.'
                  : 'Only Workspace Owners/Admins can configure AI provider credentials.'}
              </p>
            ) : (
              <form onSubmit={handleCreateProvider} className="space-y-3.5 text-xs">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Provider Preset
                  </label>
                  <select
                    value={presetId}
                    onChange={(e) => handleSelectPreset(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    {presets.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Display Name
                  </label>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={providerName}
                    onChange={(e) => setProviderName(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    OpenAI-Compatible Base URL
                  </label>
                  <input
                    type="url"
                    required
                    value={baseUrl}
                    onChange={(e) => setBaseUrl(e.target.value)}
                    placeholder="https://api.openai.com/v1"
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Model ID
                    </label>
                    <input
                      type="text"
                      required
                      value={modelId}
                      onChange={(e) => setModelId(e.target.value)}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      API Key (Encrypted)
                    </label>
                    <input
                      type="password"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder="sk-..."
                      autoComplete="new-password"
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Timeout (ms)
                    </label>
                    <input
                      type="number"
                      min={3000}
                      max={45000}
                      value={timeoutMs}
                      onChange={(e) => setTimeoutMs(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Max Tokens
                    </label>
                    <input
                      type="number"
                      min={100}
                      max={4096}
                      value={maxTokens}
                      onChange={(e) => setMaxTokens(Number(e.target.value))}
                      className="w-full px-3 py-2 font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2 pt-1 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={allowPrivateEndpoint}
                    onChange={(e) => setAllowPrivateEndpoint(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-600"
                  />
                  <span>
                    Allow isolated private/local network endpoint (for Ollama/self-hosted gateways; cloud metadata IPs stay unconditionally blocked)
                  </span>
                </label>

                <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isDefaultProvider}
                    onChange={(e) => setIsDefaultProvider(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-600"
                  />
                  <span>Set as active workspace default provider</span>
                </label>

                <button
                  type="submit"
                  disabled={savingProvider}
                  className="w-full px-4 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {savingProvider ? 'Validating & Encrypting...' : 'Save AI Provider'}
                </button>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
