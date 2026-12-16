import { useState } from 'react';
import type { ParsedSpecAnalysis, SecurityControlCoverage } from '../types/spec';

interface SecurityMatrixViewProps {
  analysis: ParsedSpecAnalysis;
  onSelectBatch: (batchId: string) => void;
}

export function SecurityMatrixView({
  analysis,
  onSelectBatch,
}: SecurityMatrixViewProps) {
  const [categoryFilter, setCategoryFilter] = useState<
    'All' | SecurityControlCoverage['category']
  >('All');

  const categories: Array<'All' | SecurityControlCoverage['category']> = [
    'All',
    'Identity & Access',
    'Network & Egress',
    'Data & Isolation',
    'Input & Output Safety',
    'Supply Chain & Ops',
  ];

  const filteredControls =
    categoryFilter === 'All'
      ? analysis.securityMatrix
      : analysis.securityMatrix.filter((c) => c.category === categoryFilter);

  const totalControlBatches = analysis.securityMatrix.reduce(
    (sum, c) => sum + c.batches.length,
    0
  );

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Security Posture &amp; Governance Rules
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Trace how security controls are introduced from Batch 01 and hardened through Batch 11 across every phase.
          </p>
        </div>

        <div className="flex items-center gap-4 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
          <span>{analysis.securityMatrix.length} control families</span>
          <span aria-hidden="true">·</span>
          <span>{totalControlBatches} batch checkpoints</span>
          <span aria-hidden="true">·</span>
          <span>{analysis.masterRules.length} master rules</span>
        </div>
      </div>

      {/* Category Filter Bar */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg w-fit">
        {categories.map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setCategoryFilter(cat)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              categoryFilter === cat
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Security Control x Batch Coverage Matrix */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Security Control Coverage Across Batches
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Filled cells indicate batches that explicitly specify or test each control. Select any active cell to inspect that batch.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6 min-w-[260px]">Security Control</th>
                {analysis.batches.map((b) => (
                  <th
                    key={b.id}
                    className="py-3 px-1.5 text-center font-mono tabular-nums text-[11px]"
                    title={`${b.code}: ${b.title}`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBatch(b.id)}
                      className="hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                    >
                      {b.id}
                    </button>
                  </th>
                ))}
                <th className="py-3 px-4 text-right whitespace-nowrap">Mentions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {filteredControls.map((control) => {
                const batchSet = new Set(control.batches);
                return (
                  <tr
                    key={control.id}
                    className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                  >
                    <td className="py-3.5 px-6">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {control.name}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {control.category} · First in {control.firstIntroduced} · Last in{' '}
                        {control.hardenedIn}
                      </div>
                    </td>

                    {analysis.batches.map((b) => {
                      const active = batchSet.has(b.id);
                      return (
                        <td key={b.id} className="py-3.5 px-1.5 text-center">
                          {active ? (
                            <button
                              type="button"
                              onClick={() => onSelectBatch(b.id)}
                              title={`${control.name} verified in ${b.code}`}
                              aria-label={`${control.name} in ${b.code}`}
                              className="w-6 h-6 mx-auto rounded-md bg-red-600/90 dark:bg-red-500/85 hover:bg-red-700 dark:hover:bg-red-400 text-white font-mono text-[10px] font-semibold flex items-center justify-center transition-colors cursor-pointer"
                            >
                              ✓
                            </button>
                          ) : (
                            <span
                              className="inline-block w-6 h-6 rounded-md bg-slate-100 dark:bg-slate-800/70"
                              aria-hidden="true"
                            />
                          )}
                        </td>
                      );
                    })}

                    <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-slate-800 dark:text-slate-200 whitespace-nowrap">
                      {control.mentionCount}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Master Governance Rules */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Master Prompt Governance Rules ({analysis.masterRules.length})
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Non-negotiable engineering constraints applied uniformly across every sequential batch.
          </p>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {analysis.masterRules.map((rule) => (
            <div
              key={rule.id}
              className="p-5 sm:px-6 flex flex-col sm:flex-row sm:items-start gap-3 sm:gap-6"
            >
              <div className="sm:w-56 shrink-0">
                <div className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  Rule {String(rule.index).padStart(2, '0')} · {rule.category}
                </div>
                <div className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                  {rule.title}
                </div>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {rule.text}
              </p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
