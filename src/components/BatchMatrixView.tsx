import { useMemo, useState } from 'react';
import { Check, Copy, Search, ArrowUpDown, ArrowUpRight, X } from 'lucide-react';
import type { BatchStatus, DomainKey, ParsedBatch, ParsedSpecAnalysis } from '../types/spec';
import { DOMAIN_CONFIGS } from '../lib/specParser';

interface BatchMatrixViewProps {
  analysis: ParsedSpecAnalysis;
  selectedBatchId: string | null;
  domainFilter: DomainKey | 'all';
  batchStatuses: Record<string, BatchStatus>;
  onSelectBatch: (batchId: string) => void;
  onChangeDomainFilter: (domain: DomainKey | 'all') => void;
  onUpdateBatchStatus: (batchId: string, status: BatchStatus) => void;
}

type SortField = 'order' | 'totalWords' | 'gateRatioPct' | 'security';

const STATUS_LABELS: Record<BatchStatus, string> = {
  not_started: 'Not started',
  in_progress: 'In progress',
  verified: 'Gate verified',
};

const STATUS_COLORS: Record<BatchStatus, string> = {
  not_started: 'text-slate-500 dark:text-slate-400',
  in_progress: 'text-amber-600 dark:text-amber-400 font-medium',
  verified: 'text-emerald-600 dark:text-emerald-400 font-medium',
};

export function BatchMatrixView({
  analysis,
  selectedBatchId,
  domainFilter,
  batchStatuses,
  onSelectBatch,
  onChangeDomainFilter,
  onUpdateBatchStatus,
}: BatchMatrixViewProps) {
  const [query, setQuery] = useState('');
  const [sortField, setSortField] = useState<SortField>('order');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [copiedMode, setCopiedMode] = useState<'prompt' | 'bundle' | null>(null);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir(field === 'order' ? 'asc' : 'desc');
    }
  };

  const filteredBatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return analysis.batches
      .filter((b) => {
        if (domainFilter !== 'all' && b.domainCounts[domainFilter] === 0) {
          return false;
        }
        if (!q) return true;
        return (
          b.code.toLowerCase().includes(q) ||
          b.title.toLowerCase().includes(q) ||
          b.prompt.toLowerCase().includes(q) ||
          b.gate.toLowerCase().includes(q) ||
          b.phase.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        let diff = 0;
        if (sortField === 'order') diff = a.order - b.order;
        if (sortField === 'totalWords') diff = a.totalWords - b.totalWords;
        if (sortField === 'gateRatioPct') diff = a.gateRatioPct - b.gateRatioPct;
        if (sortField === 'security') diff = a.domainCounts.security - b.domainCounts.security;
        return sortDir === 'asc' ? diff : -diff;
      });
  }, [analysis.batches, domainFilter, query, sortField, sortDir]);

  const activeBatch: ParsedBatch | null =
    analysis.batches.find((b) => b.id === selectedBatchId) ||
    filteredBatches[0] ||
    analysis.batches[0] ||
    null;

  const copyText = async (mode: 'prompt' | 'bundle') => {
    if (!activeBatch) return;
    const masterRulesText = analysis.masterRules.map((r) => `- ${r.text}`).join('\n');
    const content =
      mode === 'prompt'
        ? `## ${activeBatch.code} — ${activeBatch.title}\n\n**Prompt:**\n${activeBatch.prompt}\n\n**Gate:**\n${activeBatch.gate}`
        : `## Master Prompt\n${analysis.masterPromptIntro}\n\n**Rules for every batch:**\n${masterRulesText}\n\n## ${activeBatch.code} — ${activeBatch.title}\n\n**Prompt:**\n${activeBatch.prompt}\n\n**Gate:**\n${activeBatch.gate}`;

    try {
      await navigator.clipboard.writeText(content);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      // Clipboard fallback unavailable in restricted frames
      setCopiedMode(null);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Filters */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Batch Matrix &amp; Prompt Workbench
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Search, sort, and inspect all {analysis.batches.length} development batches, acceptance gates, and copy-ready prompt bundles.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search prompts, gates, keywords..."
              aria-label="Search batches"
              className="w-full sm:w-64 pl-9 pr-8 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <select
            value={domainFilter}
            onChange={(e) => onChangeDomainFilter(e.target.value as DomainKey | 'all')}
            aria-label="Filter by architectural domain"
            className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 cursor-pointer"
          >
            <option value="all">All domains ({analysis.batches.length})</option>
            {DOMAIN_CONFIGS.map((d) => (
              <option key={d.key} value={d.key}>
                {d.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: High-Density Batch Table */}
        <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          {filteredBatches.length === 0 ? (
            <div className="p-10 text-center">
              <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                No batches match your filter
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Try clearing your search query or selecting All domains.
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  onChangeDomainFilter('all');
                }}
                className="mt-4 px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 cursor-pointer"
              >
                Reset filters
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                    <th className="py-3 px-4">
                      <button
                        type="button"
                        onClick={() => toggleSort('order')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Batch
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('totalWords')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Words
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('gateRatioPct')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Gate %
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('security')}
                        className="inline-flex items-center gap-1 hover:text-slate-900 dark:hover:text-white cursor-pointer whitespace-nowrap"
                      >
                        Security
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Progress</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {filteredBatches.map((batch) => {
                    const isSelected = activeBatch?.id === batch.id;
                    const status = batchStatuses[batch.id] || 'not_started';
                    const leadDom = DOMAIN_CONFIGS.find((d) => d.key === batch.primaryDomain);

                    return (
                      <tr
                        key={batch.id}
                        onClick={() => onSelectBatch(batch.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-3 px-4">
                          <div className="flex items-baseline gap-2">
                            <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums shrink-0">
                              {batch.id}
                            </span>
                            <span className="font-medium text-slate-800 dark:text-slate-100 line-clamp-1">
                              {batch.title}
                            </span>
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                            {batch.phase} · {leadDom?.shortLabel}
                            {batch.explicitRefs.length > 0 && (
                              <> · Refs {batch.explicitRefs.join(', ')}</>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {batch.totalWords}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {batch.gateRatioPct}%
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {batch.domainCounts.security}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <span className={STATUS_COLORS[status]}>
                            {STATUS_LABELS[status]}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Right: Detailed Batch Inspector */}
        {activeBatch && (
          <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
            <div>
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-mono tabular-nums">
                  {activeBatch.code} · {activeBatch.phase}
                </span>
                <span className="font-mono tabular-nums">
                  {activeBatch.promptWords} prompt · {activeBatch.gateWords} gate words
                </span>
              </div>
              <h2 className="mt-2 text-lg font-bold text-slate-900 dark:text-white leading-snug">
                {activeBatch.title}
              </h2>

              {/* Status selector & copy actions */}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
                <div
                  className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
                  role="group"
                  aria-label="Batch delivery status"
                >
                  {(['not_started', 'in_progress', 'verified'] as const).map((st) => {
                    const current = batchStatuses[activeBatch.id] || 'not_started';
                    return (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onUpdateBatchStatus(activeBatch.id, st)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          current === st
                            ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                        }`}
                      >
                        {STATUS_LABELS[st]}
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => copyText('prompt')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {copiedMode === 'prompt' ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedMode === 'prompt' ? 'Copied' : 'Copy Batch'}
                  </button>
                  <button
                    type="button"
                    onClick={() => copyText('bundle')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {copiedMode === 'bundle' ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copiedMode === 'bundle' ? 'Bundle Copied' : 'Copy + Master'}
                  </button>
                </div>
              </div>
            </div>

            {/* Domain Profile Bars for this Batch */}
            <div className="space-y-2">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Domain Signal Footprint
              </h3>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2.5 text-xs">
                {DOMAIN_CONFIGS.map((dom) => {
                  const val = activeBatch.domainCounts[dom.key];
                  return (
                    <div key={dom.key} className="flex items-center justify-between gap-2">
                      <span className="text-slate-600 dark:text-slate-400 truncate">
                        {dom.shortLabel}
                      </span>
                      <span className="font-mono tabular-nums font-medium text-slate-900 dark:text-slate-100">
                        {val}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Security Controls & Cross-Batch Links */}
            {(activeBatch.securityControls.length > 0 || activeBatch.explicitRefs.length > 0) && (
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
                {activeBatch.securityControls.length > 0 && (
                  <div>
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Security controls referenced:{' '}
                    </span>
                    <span className="text-slate-600 dark:text-slate-400">
                      {activeBatch.securityControls.join(' · ')}
                    </span>
                  </div>
                )}

                {activeBatch.explicitRefs.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Explicit batch references:
                    </span>
                    {activeBatch.explicitRefs.map((refId) => (
                      <button
                        key={refId}
                        type="button"
                        onClick={() => onSelectBatch(refId)}
                        className="inline-flex items-center gap-0.5 font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Batch {refId}
                        <ArrowUpRight className="w-3 h-3" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Full Prompt Text */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Development Prompt
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                  {activeBatch.hasNegativeGuardrails} negative guardrails
                </span>
              </div>
              <div className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line max-h-64 overflow-y-auto pr-1">
                {activeBatch.prompt}
              </div>
            </div>

            {/* Acceptance Gate */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Acceptance Gate Criteria
                </h3>
                <span className="text-[11px] font-mono tabular-nums text-amber-700 dark:text-amber-400">
                  {activeBatch.gateWords} words ({activeBatch.gateRatioPct}%)
                </span>
              </div>
              <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-lg">
                {activeBatch.gate || 'No explicit gate block parsed for this batch.'}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
