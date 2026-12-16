import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

interface FoundationModule {
  id: string;
  name: string;
  targetBatch: string;
  availability: 'foundation_ready' | 'active' | 'unavailable_until_batch';
  apiPrefix: string;
  responsibilities: string;
  tenantScoped: boolean;
}

interface FoundationStatusData {
  application: string;
  target_version: string;
  specification_revision: string;
  author: string;
  author_url: string;
  batch_completed: string;
  runtime_profile: string;
  default_timezone: string;
  demo_profile_enabled: boolean;
  playwright_worker_enabled: boolean;
  api_conventions: {
    base_path: string;
    content_type: string;
    correlation_header: string;
    pagination: string;
    timestamps: string;
    error_envelope: string;
  };
  modules: FoundationModule[];
  environment_notes: string[];
}

interface ProbeResult {
  endpoint: string;
  status: number;
  durationMs: number;
  requestId: string | null;
  body: string;
}

export function FoundationView() {
  const [statusData, setStatusData] = useState<FoundationStatusData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);
  const [isProbing, setIsProbing] = useState(false);

  const loadFoundationStatus = async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/v1/foundation/status');
      if (!res.ok) {
        throw new Error(`Foundation status endpoint returned HTTP ${res.status}`);
      }
      const json = (await res.json()) as { data: FoundationStatusData };
      setStatusData(json.data);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to reach /api/v1/foundation/status. Restart the dev server to activate Express routes.'
      );
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadFoundationStatus();
  }, []);

  const runLiveProbe = async (endpoint: string) => {
    setIsProbing(true);
    const start = performance.now();
    try {
      const res = await fetch(endpoint);
      const durationMs = Math.round(performance.now() - start);
      const text = await res.text();
      let formatted = text;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        // Leave plain text as-is
      }
      setProbeResult({
        endpoint,
        status: res.status,
        durationMs,
        requestId: res.headers.get('x-request-id'),
        body: formatted,
      });
    } catch (err) {
      setProbeResult({
        endpoint,
        status: 0,
        durationMs: Math.round(performance.now() - start),
        requestId: null,
        body: err instanceof Error ? err.message : 'Request failed',
      });
    } finally {
      setIsProbing(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6" aria-busy="true">
        <div className="h-14 bg-slate-200/70 dark:bg-slate-800/70 rounded-xl animate-pulse" />
        <div className="h-44 bg-slate-200/70 dark:bg-slate-800/70 rounded-xl animate-pulse" />
        <div className="h-72 bg-slate-200/70 dark:bg-slate-800/70 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (loadError || !statusData) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 max-w-xl">
        <h1 className="text-lg font-semibold text-slate-900 dark:text-white">
          Batch 01 Foundation API Offline
        </h1>
        <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{loadError}</p>
        <button
          type="button"
          onClick={loadFoundationStatus}
          className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry connection
        </button>
      </div>
    );
  }

  const readyModules = statusData.modules.filter(
    (m) => m.availability === 'foundation_ready' || m.availability === 'active'
  ).length;

  return (
    <div className="space-y-8">
      {/* Header */}
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Batch 01 — Architecture &amp; Foundation
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>{statusData.application}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Target v{statusData.target_version}</span>
            <span aria-hidden="true">·</span>
            <span>Profile: {statusData.runtime_profile}</span>
            <span aria-hidden="true">·</span>
            <span>Timezone: {statusData.default_timezone}</span>
            <span aria-hidden="true">·</span>
            <span>Demo profile: {statusData.demo_profile_enabled ? 'Enabled' : 'Disabled'}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isProbing}
            onClick={() => runLiveProbe('/health')}
            className="px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            Test /health
          </button>
          <button
            type="button"
            disabled={isProbing}
            onClick={() => runLiveProbe('/api/v1/analytics/overview')}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            Test 501 Module Guard
          </button>
          <button
            type="button"
            disabled={isProbing}
            onClick={() => runLiveProbe('/api/v1/unknown-route')}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
          >
            Test 404 Envelope
          </button>
        </div>
      </section>

      {/* Live API Probe Inspector */}
      {probeResult && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs pb-3 border-b border-slate-100 dark:border-slate-800">
            <div className="flex items-center gap-3 font-mono tabular-nums">
              <span className="font-semibold text-slate-900 dark:text-white">
                GET {probeResult.endpoint}
              </span>
              <span
                className={
                  probeResult.status === 200
                    ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                    : probeResult.status === 501 || probeResult.status === 404
                      ? 'text-amber-600 dark:text-amber-400 font-semibold'
                      : 'text-red-600 dark:text-red-400 font-semibold'
                }
              >
                HTTP {probeResult.status}
              </span>
              <span className="text-slate-500 dark:text-slate-400">
                {probeResult.durationMs} ms
              </span>
            </div>
            {probeResult.requestId && (
              <span className="font-mono text-slate-500 dark:text-slate-400">
                X-Request-Id: {probeResult.requestId}
              </span>
            )}
          </div>
          <pre className="mt-3 text-xs font-mono text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-lg overflow-x-auto">
            {probeResult.body}
          </pre>
        </section>
      )}

      {/* Environment Notes & Conventions Split */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            /api/v1 Contract Conventions
          </h2>
          <dl className="mt-4 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Base Path</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {statusData.api_conventions.base_path}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Correlation Header</dt>
              <dd className="font-mono text-slate-900 dark:text-slate-100">
                {statusData.api_conventions.correlation_header}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Pagination Policy</dt>
              <dd className="font-mono text-right text-slate-900 dark:text-slate-100">
                {statusData.api_conventions.pagination}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Timestamps</dt>
              <dd className="text-right text-slate-800 dark:text-slate-200">
                {statusData.api_conventions.timestamps}
              </dd>
            </div>
            <div className="py-2.5 flex justify-between gap-4">
              <dt className="text-slate-500 dark:text-slate-400">Error Format</dt>
              <dd className="font-mono text-right text-slate-900 dark:text-slate-100">
                {statusData.api_conventions.error_envelope}
              </dd>
            </div>
          </dl>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Environment Scope &amp; Documented Blockers
          </h2>
          <ul className="mt-4 space-y-2.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            {statusData.environment_notes.map((note, idx) => (
              <li key={idx} className="flex gap-2.5">
                <span className="font-mono text-xs text-slate-400 mt-0.5 tabular-nums">
                  0{idx + 1}.
                </span>
                <span>{note}</span>
              </li>
            ))}
          </ul>
          <div className="mt-5 pt-4 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
            Generated artifacts in repository:{' '}
            <span className="font-mono text-slate-700 dark:text-slate-300">
              docs/ARCHITECTURE.md · docs/DATA_MODEL.md · docs/THREAT_MODEL.md · docs/DEPLOYMENT.md · docs/BUILD_STATUS.md
            </span>
          </div>
        </div>
      </section>

      {/* All 13 Module Boundaries Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Module Boundaries ({statusData.modules.length} Defined)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Future modules remain explicitly unavailable (HTTP 501) until their scheduled batch.
            </p>
          </div>
          <span className="font-mono tabular-nums text-xs text-slate-500 dark:text-slate-400">
            {readyModules} active · {statusData.modules.length - readyModules} scheduled
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6">Module</th>
                <th className="py-3 px-4">API Prefix</th>
                <th className="py-3 px-4">Scheduled</th>
                <th className="py-3 px-4">Tenant Scope</th>
                <th className="py-3 px-6 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {statusData.modules.map((mod) => (
                <tr
                  key={mod.id}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <td className="py-3.5 px-6">
                    <div className="font-medium text-slate-900 dark:text-white">
                      {mod.name}
                    </div>
                    <div className="text-slate-500 dark:text-slate-400 mt-0.5 max-w-xl">
                      {mod.responsibilities}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-slate-700 dark:text-slate-300 whitespace-nowrap">
                    {mod.apiPrefix}
                  </td>
                  <td className="py-3.5 px-4 font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {mod.targetBatch}
                  </td>
                  <td className="py-3.5 px-4 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {mod.tenantScoped ? 'Workspace-scoped' : 'System-level'}
                  </td>
                  <td className="py-3.5 px-6 text-right whitespace-nowrap">
                    <span
                      className={
                        mod.availability === 'foundation_ready' || mod.availability === 'active'
                          ? 'font-semibold text-emerald-600 dark:text-emerald-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }
                    >
                      {mod.availability === 'active'
                        ? 'Active'
                        : mod.availability === 'foundation_ready'
                          ? 'Foundation ready'
                          : 'Unavailable (501)'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
