import { useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { BatchStatus, DomainKey, ExtractedTarget, ParsedSpecAnalysis } from '../types/spec';
import { BatchComplexityChart } from './BatchComplexityChart';
import { DomainBreakdownChart } from './DomainBreakdownChart';

interface OverviewViewProps {
  analysis: ParsedSpecAnalysis;
  batchStatuses: Record<string, BatchStatus>;
  checkedItems: Record<string, boolean>;
  onSelectBatch: (batchId: string) => void;
  onFilterByDomain: (domain: DomainKey) => void;
  onNavigateTab: (tab: 'overview' | 'batches' | 'security' | 'architecture' | 'checklist') => void;
}

export function OverviewView({
  analysis,
  batchStatuses,
  checkedItems,
  onSelectBatch,
  onFilterByDomain,
  onNavigateTab,
}: OverviewViewProps) {
  const [targetFilter, setTargetFilter] = useState<'All' | ExtractedTarget['category']>('All');

  const verifiedBatches = analysis.batches.filter(
    (b) => batchStatuses[b.id] === 'verified'
  ).length;
  const inProgressBatches = analysis.batches.filter(
    (b) => batchStatuses[b.id] === 'in_progress'
  ).length;
  const completedChecklist = analysis.checklist.filter((c) => checkedItems[c.id]).length;

  const filteredTargets =
    targetFilter === 'All'
      ? analysis.extractedTargets
      : analysis.extractedTargets.filter((t) => t.category === targetFilter);

  const fileKb = (analysis.metadata.rawByteSize / 1024).toFixed(1);

  return (
    <div className="space-y-8">
      {/* Executive Header & Unboxed Metadata */}
      <section className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-3xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
            {analysis.metadata.title}
          </h1>
          <div className="mt-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>Author: {analysis.metadata.author}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">Target v{analysis.metadata.targetVersion}</span>
            <span aria-hidden="true">·</span>
            <span>Rev {analysis.metadata.specRevision}</span>
            <span aria-hidden="true">·</span>
            <span>{analysis.metadata.dateUpdated}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums">
              {fileKb} KB ({analysis.metadata.lineCount} lines)
            </span>
          </div>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">
            {analysis.metadata.status}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigateTab('batches')}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Inspect All {analysis.totals.totalBatches} Batches
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('checklist')}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Release Checklist ({completedChecklist}/{analysis.totals.totalChecklistItems})
          </button>
        </div>
      </section>

      {/* 4-Column Quantitative KPI Strip */}
      <section
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
        aria-label="Key specification metrics"
      >
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Sequential Build Batches
          </p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {analysis.totals.totalBatches}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {verifiedBatches} verified · {inProgressBatches} active · {analysis.totals.totalRules} master rules
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Parsed Specification Volume
          </p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {analysis.totals.totalWords.toLocaleString()}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {analysis.totals.totalPromptWords.toLocaleString()} prompt · {analysis.totals.totalGateWords.toLocaleString()} gate words
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Average Gate Criteria Share
          </p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {analysis.totals.avgGateRatioPct}%
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            Avg {analysis.totals.avgWordsPerBatch} words/batch · {analysis.totals.explicitCrossRefs} cross-refs
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Security Controls Tracked
          </p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {analysis.securityMatrix.filter((s) => s.batches.length > 0).length}
            <span className="text-base font-normal text-slate-400 dark:text-slate-500">
              /{analysis.securityMatrix.length}
            </span>
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {analysis.totals.totalSecurityMentions} mentions across {analysis.batches.filter((b) => b.domainCounts.security > 0).length} batches
          </p>
        </div>
      </section>

      {/* Primary Charts Split */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-8">
          <BatchComplexityChart
            batches={analysis.batches}
            avgWordsPerBatch={analysis.totals.avgWordsPerBatch}
            onSelectBatch={onSelectBatch}
          />
        </div>
        <div className="xl:col-span-4 flex flex-col">
          <div className="flex-1">
            <DomainBreakdownChart
              domainTotals={analysis.totals.domainTotals}
              batches={analysis.batches}
              onFilterByDomain={onFilterByDomain}
            />
          </div>
        </div>
      </section>

      {/* Computed Analytical Insights */}
      {analysis.insights.length > 0 && (
        <section>
          <div className="flex items-baseline justify-between gap-4 mb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Key Analytical Findings
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Derived directly from word counts, gate ratios, security hits, and cross-batch links in the parsed document.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {analysis.insights.map((insight) => (
              <div
                key={insight.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-3 text-xs text-slate-500 dark:text-slate-400">
                    <span>{insight.category}</span>
                    <span className="font-mono tabular-nums font-medium text-slate-800 dark:text-slate-200">
                      {insight.metricValue}
                    </span>
                  </div>
                  <h3 className="mt-2 text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                    {insight.headline}
                  </h3>
                  <p className="mt-1.5 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                    {insight.detail}
                  </p>
                </div>

                {insight.relatedBatch && (
                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      Primary source: Batch {insight.relatedBatch}
                    </span>
                    <button
                      type="button"
                      onClick={() => onSelectBatch(insight.relatedBatch!)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
                    >
                      Inspect Batch {insight.relatedBatch}
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Extracted Quantitative Benchmarks & Hard Constraints */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Extracted Engineering Targets &amp; Hard Constraints
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Concrete SLO ceilings, taxonomies, and architectural limits parsed directly from batch prompts and gates.
            </p>
          </div>

          <div
            className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start sm:self-auto"
            role="tablist"
            aria-label="Filter targets by category"
          >
            {(['All', 'Performance', 'Architecture', 'Security', 'Scope'] as const).map(
              (cat) => (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={targetFilter === cat}
                  onClick={() => setTargetFilter(cat)}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    targetFilter === cat
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {cat}
                </button>
              )
            )}
          </div>
        </div>

        {filteredTargets.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500 dark:text-slate-400">
            No extracted targets match the selected category in this specification.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-6">Constraint / Target</th>
                  <th className="py-3 px-4">Category</th>
                  <th className="py-3 px-4 text-right">Required Value</th>
                  <th className="py-3 px-6 text-right">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {filteredTargets.map((item) => (
                  <tr
                    key={item.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <td className="py-3.5 px-6">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {item.metric}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        {item.context}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
                      {item.category}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                      {item.value}
                    </td>
                    <td className="py-3.5 px-6 text-right whitespace-nowrap">
                      {item.sourceBatch.startsWith('Batch ') ? (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectBatch(item.sourceBatch.replace('Batch ', ''))
                          }
                          className="font-mono text-xs text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                        >
                          {item.sourceBatch}
                        </button>
                      ) : (
                        <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
                          {item.sourceBatch}
                        </span>
                      )}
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
