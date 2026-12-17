import { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  Download,
  LifeBuoy,
  Play,
  Search,
} from 'lucide-react';
import { ROLE_LABELS, type AuthMeData } from '../lib/apiClient';
import {
  buildDownloadableGuideMarkdown,
  ERROR_REFERENCE_ROWS,
  HELP_WORKFLOW_STEPS,
  KB_ARTICLES,
  UTM_PLAYGROUND_SAMPLES,
  type KbCategory,
} from '../lib/helpKnowledgeBaseData';
import {
  DEFAULT_UTM_RULES,
  normalizeAllowlistKeys,
  transformIframeUrl,
} from '../shared/utmEngine';

const KB_CATEGORIES: ReadonlyArray<{ id: KbCategory; label: string }> = [
  { id: 'all', label: 'All Topics' },
  { id: 'utm_samples', label: 'UTM Rules & Sandbox' },
  { id: 'sdk_consent', label: 'SDK & Consent' },
  { id: 'domains_csv', label: 'Domains & CSV' },
  { id: 'webhooks_iframes', label: 'Webhooks & Iframes' },
  { id: 'troubleshooting', label: 'Troubleshooting' },
];

function downloadGuideMarkdown() {
  const md = buildDownloadableGuideMarkdown();
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'TPS-UTM-Param-Expert-Help-KB-v1.0.0.md';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function HelpGuideView({
  me,
  onNavigate,
}: {
  me: AuthMeData;
  onNavigate: (tab: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [completedIds, setCompletedIds] = useState<string[]>([]);

  const filteredSteps = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return HELP_WORKFLOW_STEPS;
    return HELP_WORKFLOW_STEPS.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.summary.toLowerCase().includes(q) ||
        s.sampleInput.toLowerCase().includes(q) ||
        s.steps.some((item) => item.toLowerCase().includes(q))
    );
  }, [query]);

  const toggleCompleted = (id: string) => {
    setCompletedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <LifeBuoy className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Operator Handbook</span>
            <span aria-hidden="true">·</span>
            <span>Version 1.0.0</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {completedIds.length}/{HELP_WORKFLOW_STEPS.length} steps checked
            </span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Help &amp; Quick-Start Guide
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Step-by-step instructions for setting up projects, verifying domains, installing the
            lightweight SDK, auditing UTM transfer, and confirming CRM conversions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={downloadGuideMarkdown}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Download Guide (.md)</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('knowledge_base')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5 shrink-0" />
            <span>Open Knowledge Base &amp; Samples</span>
          </button>
        </div>
      </section>

      {/* Filter & Active Role Context */}
      <section className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter workflow steps (e.g. SMTP, webhook, data-src, backup)..."
            aria-label="Filter workflow steps"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2">
          <span>Active Workspace:</span>
          <strong className="text-slate-800 dark:text-slate-200 font-medium">
            {me.active_workspace.name}
          </strong>
          <span aria-hidden="true">·</span>
          <span>Your Role: {ROLE_LABELS[me.active_workspace.role]}</span>
        </div>
      </section>

      {/* Workflow Steps */}
      {filteredSteps.length === 0 ? (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            No workflow steps match &ldquo;{query}&rdquo;
          </p>
          <button
            type="button"
            onClick={() => setQuery('')}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Reset Filter
          </button>
        </section>
      ) : (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredSteps.map((step) => {
            const isChecked = completedIds.includes(step.id);
            return (
              <article
                key={step.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between gap-5"
              >
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                        <span className="font-mono tabular-nums font-semibold text-blue-600 dark:text-blue-400">
                          Step {step.number}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{step.roles}</span>
                      </div>
                      <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
                        {step.title}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleCompleted(step.id)}
                      aria-pressed={isChecked}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        isChecked
                          ? 'border-emerald-600 bg-emerald-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{isChecked ? 'Completed' : 'Mark Done'}</span>
                    </button>
                  </div>

                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {step.summary}
                  </p>

                  <ol className="space-y-1.5 text-xs text-slate-700 dark:text-slate-200 list-decimal list-inside">
                    {step.steps.map((sub, idx) => (
                      <li key={idx} className="leading-relaxed">
                        {sub}
                      </li>
                    ))}
                  </ol>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs">
                    <div className="text-slate-500 dark:text-slate-400">
                      Sample Input:{' '}
                      <code className="font-mono text-slate-800 dark:text-slate-200 break-all">
                        {step.sampleInput}
                      </code>
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">
                      Expected Outcome: {step.sampleOutcome}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-end pt-2">
                  <button
                    type="button"
                    onClick={() => onNavigate(step.targetNav)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>{step.targetLabel}</span>
                    <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </div>
              </article>
            );
          })}
        </section>
      )}

      {/* Role Access Matrix */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Workspace Role Access Matrix
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            All API endpoints and UI workflows enforce workspace isolation and role policies server-side.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 pr-4 font-medium">Role</th>
                <th className="py-2.5 pr-4 font-medium">Projects, Campaigns &amp; Webhooks</th>
                <th className="py-2.5 pr-4 font-medium">UTM Tester, Analytics &amp; Reports</th>
                <th className="py-2.5 font-medium">Settings, SMTP, Backups &amp; Releases</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-200">
              <tr>
                <td className="py-2.5 pr-4 font-medium whitespace-nowrap">Owner / Admin</td>
                <td className="py-2.5 pr-4">Full read/write</td>
                <td className="py-2.5 pr-4">Full read/write</td>
                <td className="py-2.5">Full read/write (non-demo accounts only)</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-medium whitespace-nowrap">Developer / Tester</td>
                <td className="py-2.5 pr-4">Create &amp; verify domains, SDK &amp; tests</td>
                <td className="py-2.5 pr-4">Full tester, analytics &amp; exports</td>
                <td className="py-2.5">Personal MFA &amp; channels only</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-medium whitespace-nowrap">Analyst</td>
                <td className="py-2.5 pr-4">Campaigns &amp; read project config</td>
                <td className="py-2.5 pr-4">Full analytics, AI &amp; report exports</td>
                <td className="py-2.5">Personal MFA &amp; channels only</td>
              </tr>
              <tr>
                <td className="py-2.5 pr-4 font-medium whitespace-nowrap">Read Only</td>
                <td className="py-2.5 pr-4">View only</td>
                <td className="py-2.5 pr-4">View analytics &amp; test history</td>
                <td className="py-2.5">View profile; blocked from workspace admin</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function KnowledgeBaseView({
  onNavigate,
}: {
  onNavigate: (tab: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<KbCategory>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Interactive UTM Playground State (runs real shared transformIframeUrl)
  const [selectedSampleId, setSelectedSampleId] = useState<string>(UTM_PLAYGROUND_SAMPLES[0].id);
  const [landingUrl, setLandingUrl] = useState<string>(UTM_PLAYGROUND_SAMPLES[0].landingUrl);
  const [iframeSrc, setIframeSrc] = useState<string>(UTM_PLAYGROUND_SAMPLES[0].iframeSrc);
  const [approvedOrigins, setApprovedOrigins] = useState<string>(
    UTM_PLAYGROUND_SAMPLES[0].approvedOrigins
  );
  const [customAllowlistKeys, setCustomAllowlistKeys] = useState<string>(
    UTM_PLAYGROUND_SAMPLES[0].customAllowlistKeys
  );

  const loadPlaygroundSample = (sampleId: string) => {
    const found = UTM_PLAYGROUND_SAMPLES.find((s) => s.id === sampleId);
    if (!found) return;
    setSelectedSampleId(found.id);
    setLandingUrl(found.landingUrl);
    setIframeSrc(found.iframeSrc);
    setApprovedOrigins(found.approvedOrigins);
    setCustomAllowlistKeys(found.customAllowlistKeys);
  };

  const playgroundResult = useMemo(() => {
    const origins = approvedOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const customKeys = normalizeAllowlistKeys(customAllowlistKeys.split(','));
    return transformIframeUrl({
      landingUrl,
      iframeSrc,
      approvedOrigins: origins,
      rules: {
        ...DEFAULT_UTM_RULES,
        customAllowlistKeys: customKeys,
      },
    });
  }, [approvedOrigins, customAllowlistKeys, iframeSrc, landingUrl]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
    } catch {
      // Clipboard blocked in restricted browser contexts
    }
  };

  const filteredArticles = useMemo(() => {
    const q = search.trim().toLowerCase();
    return KB_ARTICLES.filter((art) => {
      if (category !== 'all' && art.category !== category) return false;
      if (!q) return true;
      return (
        art.title.toLowerCase().includes(q) ||
        art.summary.toLowerCase().includes(q) ||
        art.codeSample.toLowerCase().includes(q) ||
        art.notes.some((n) => n.toLowerCase().includes(q))
      );
    });
  }, [category, search]);

  const filteredErrors = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ERROR_REFERENCE_ROWS;
    return ERROR_REFERENCE_ROWS.filter(
      (r) =>
        r.code.toLowerCase().includes(q) ||
        r.cause.toLowerCase().includes(q) ||
        r.resolution.toLowerCase().includes(q)
    );
  }, [search]);

  const showPlayground = category === 'all' || category === 'utm_samples';
  const showErrors = category === 'all' || category === 'troubleshooting';

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <BookOpen className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>Reference Documentation</span>
            <span aria-hidden="true">·</span>
            <span>Interactive Samples &amp; Payloads</span>
            <span aria-hidden="true">·</span>
            <span>v1.0.0</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Knowledge Base &amp; Working Samples
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400 max-w-2xl">
            Test UTM transformation rules live against sample URLs and copy verified HTML, PHP,
            CSV, DNS, postMessage, and HMAC-SHA256 CRM webhook snippets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={downloadGuideMarkdown}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Download KB (.md)</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('help')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
          >
            <LifeBuoy className="w-3.5 h-3.5 shrink-0" />
            <span>Step-by-Step Help</span>
          </button>
        </div>
      </section>

      {/* Search + Segmented Category Tabs */}
      <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search samples, error codes, SDK methods, webhooks..."
            aria-label="Search knowledge base"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
          />
        </div>

        <div
          className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800/80 rounded-lg"
          role="tablist"
          aria-label="Knowledge base categories"
        >
          {KB_CATEGORIES.map((cat) => {
            const active = category === cat.id;
            return (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(cat.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {cat.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Live Interactive UTM Engine Sample Playground */}
      {showPlayground && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                <Play className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Interactive UTM Transfer Sandbox</span>
                <span aria-hidden="true">·</span>
                <span>Zero network calls</span>
              </div>
              <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
                Try Built-In UTM Rules &amp; Samples Live
              </h2>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('utm_tester')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0 self-start md:self-auto"
            >
              <span>Open Full UTM Tester</span>
              <ArrowRight className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>

          {/* Preset Selector Buttons */}
          <div className="flex flex-wrap gap-2">
            {UTM_PLAYGROUND_SAMPLES.map((sample) => {
              const isSelected = selectedSampleId === sample.id;
              return (
                <button
                  key={sample.id}
                  type="button"
                  onClick={() => loadPlaygroundSample(sample.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    isSelected
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {sample.title}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Sample Landing Page URL
                </label>
                <input
                  type="text"
                  value={landingUrl}
                  onChange={(e) => setLandingUrl(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Base Iframe SRC
                </label>
                <input
                  type="text"
                  value={iframeSrc}
                  onChange={(e) => setIframeSrc(e.target.value)}
                  className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Approved Origins (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={approvedOrigins}
                    onChange={(e) => setApprovedOrigins(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Custom Allowlist Keys
                  </label>
                  <input
                    type="text"
                    value={customAllowlistKeys}
                    onChange={(e) => setCustomAllowlistKeys(e.target.value)}
                    placeholder="e.g. partner_id, ref_code"
                    className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            </div>

            {/* Live Engine Output */}
            <div className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-slate-500 dark:text-slate-400">Engine Status:</span>
                  <span
                    className={`font-mono font-semibold ${
                      playgroundResult.status === 'transformed'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : playgroundResult.status.startsWith('rejected')
                        ? 'text-rose-700 dark:text-rose-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {playgroundResult.status}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => handleCopy('playground-out', playgroundResult.outputUrl)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                >
                  {copiedId === 'playground-out' ? (
                    <>
                      <Check className="w-3 h-3 text-emerald-600" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy Output</span>
                    </>
                  )}
                </button>
              </div>

              <div>
                <div className="text-slate-500 dark:text-slate-400 mb-1">Resulting Iframe URL:</div>
                <div className="p-2.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 font-mono text-[11px] break-all text-slate-900 dark:text-slate-100">
                  {playgroundResult.outputUrl || '—'}
                </div>
              </div>

              {playgroundResult.validationError && (
                <div className="text-rose-700 dark:text-rose-400 font-medium">
                  {playgroundResult.validationError}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1 text-[11px] text-slate-600 dark:text-slate-300">
                <div>
                  Applied Params:{' '}
                  <span className="font-mono">
                    {Object.keys(playgroundResult.appliedParams).length > 0
                      ? Object.entries(playgroundResult.appliedParams)
                          .map(([k, v]) => `${k}=${v}`)
                          .join(', ')
                      : 'None'}
                  </span>
                </div>
                <div>
                  Preserved Params:{' '}
                  <span className="font-mono">
                    {playgroundResult.preservedParams.length > 0
                      ? playgroundResult.preservedParams
                          .map((p) => `${p.key}=${p.value}`)
                          .join(', ')
                      : 'None'}
                  </span>
                </div>
                <div>
                  Removed Duplicates:{' '}
                  <span className="font-mono">
                    {playgroundResult.removedDuplicateKeys.join(', ') || 'None'}
                  </span>
                </div>
                <div>
                  Skipped Blank Keys:{' '}
                  <span className="font-mono">
                    {playgroundResult.skippedBlankKeys.join(', ') || 'None'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Copyable Code & Configuration Samples */}
      {filteredArticles.length > 0 && (
        <section className="space-y-4">
          {filteredArticles.map((article) => (
            <article
              key={article.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                <div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
                    <span>{article.categoryLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{article.languageLabel}</span>
                  </div>
                  <h2 className="mt-1 text-base font-semibold text-slate-900 dark:text-white">
                    {article.title}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 max-w-3xl">
                    {article.summary}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => handleCopy(article.id, article.codeSample)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0 self-start"
                >
                  {copiedId === article.id ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>Copied Sample</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 shrink-0" />
                      <span>Copy Sample</span>
                    </>
                  )}
                </button>
              </div>

              <div className="text-xs text-slate-500 dark:text-slate-400">
                When to use: <span className="text-slate-700 dark:text-slate-200">{article.whenToUse}</span>
              </div>

              <pre className="p-4 rounded-lg bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
                <code>{article.codeSample}</code>
              </pre>

              {article.notes.length > 0 && (
                <ul className="space-y-1 text-xs text-slate-600 dark:text-slate-300 list-disc list-inside">
                  {article.notes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              )}
            </article>
          ))}
        </section>
      )}

      {/* Troubleshooting & Error Reference Table */}
      {showErrors && filteredErrors.length > 0 && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              API &amp; Runtime Error Reference
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Standardized error codes returned by /api/v1 endpoints and startup checks.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Error Code</th>
                  <th className="py-2.5 pr-4 font-medium">Status</th>
                  <th className="py-2.5 pr-4 font-medium">Cause</th>
                  <th className="py-2.5 font-medium">Resolution</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-slate-700 dark:text-slate-200">
                {filteredErrors.map((row) => (
                  <tr key={row.code}>
                    <td className="py-2.5 pr-4 font-mono font-medium whitespace-nowrap text-slate-900 dark:text-white">
                      {row.code}
                    </td>
                    <td className="py-2.5 pr-4 font-mono tabular-nums whitespace-nowrap">
                      {row.httpStatus}
                    </td>
                    <td className="py-2.5 pr-4">{row.cause}</td>
                    <td className="py-2.5">{row.resolution}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {filteredArticles.length === 0 && !showPlayground && (!showErrors || filteredErrors.length === 0) && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center space-y-3">
          <p className="text-sm font-medium text-slate-900 dark:text-white">
            No knowledge base items match your current filter.
          </p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setCategory('all');
            }}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Show All Topics
          </button>
        </section>
      )}
    </div>
  );
}
