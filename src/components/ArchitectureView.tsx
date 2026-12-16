import { ArrowRight, ArrowUpRight } from 'lucide-react';
import type { ParsedBatch, ParsedSpecAnalysis } from '../types/spec';

interface ArchitectureViewProps {
  analysis: ParsedSpecAnalysis;
  onSelectBatch: (batchId: string) => void;
}

const PHASES: ParsedBatch['phase'][] = [
  'Foundation',
  'Core Engine',
  'Testing & Telemetry',
  'Ecosystem & Lab',
  'Release & Hardening',
];

export function ArchitectureView({
  analysis,
  onSelectBatch,
}: ArchitectureViewProps) {
  const explicitDeps = analysis.dependencies.filter((d) => d.type === 'explicit');

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Architecture, Dependencies &amp; Stack Policy
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Sequential phase pipeline, explicit cross-batch contracts parsed from prompt text, and technology adoption boundaries.
        </p>
      </div>

      {/* 5-Phase Delivery Pipeline */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Sequential Delivery Pipeline by Phase
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Batches execute sequentially in a single repository with git snapshots and docs/BUILD_STATUS.md handoffs at every boundary.
        </p>

        <div className="mt-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4">
          {PHASES.map((phase, idx) => {
            const phaseBatches = analysis.batches.filter((b) => b.phase === phase);
            const phaseWords = phaseBatches.reduce((sum, b) => sum + b.totalWords, 0);

            return (
              <div
                key={phase}
                className="flex flex-col justify-between bg-slate-50/70 dark:bg-slate-800/40 rounded-lg p-4 border border-slate-200/80 dark:border-slate-800"
              >
                <div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    0{idx + 1}. Phase · {phaseWords.toLocaleString()}w
                  </div>
                  <h3 className="mt-1 text-sm font-semibold text-slate-900 dark:text-white">
                    {phase}
                  </h3>

                  <div className="mt-3 divide-y divide-slate-200/70 dark:divide-slate-700/60">
                    {phaseBatches.map((b) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => onSelectBatch(b.id)}
                        className="w-full py-2.5 text-left group cursor-pointer"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-mono font-semibold text-blue-600 dark:text-blue-400 group-hover:underline">
                            {b.code}
                          </span>
                          <span className="font-mono tabular-nums text-[11px] text-slate-500 dark:text-slate-400">
                            {b.totalWords}w
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-300 leading-snug line-clamp-2">
                          {b.title}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Explicit Cross-Batch Contracts */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-200 dark:border-slate-800 flex items-baseline justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Explicit Cross-Batch Contracts ({explicitDeps.length})
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Direct references where one batch defers wiring, reconciliation, or follow-on verification to another named batch.
            </p>
          </div>
        </div>

        {explicitDeps.length === 0 ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            No explicit cross-batch references detected in this markdown document.
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {explicitDeps.map((dep, idx) => {
              const fromBatch = analysis.batches.find((b) => b.id === dep.from);
              const toBatch = analysis.batches.find((b) => b.id === dep.to);

              return (
                <div
                  key={`${dep.from}-${dep.to}-${idx}`}
                  className="p-5 sm:px-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                      <button
                        type="button"
                        onClick={() => onSelectBatch(dep.from)}
                        className="font-semibold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        Batch {dep.from} ({fromBatch?.title})
                      </button>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <button
                        type="button"
                        onClick={() => onSelectBatch(dep.to)}
                        className="font-semibold text-slate-900 dark:text-white hover:underline cursor-pointer"
                      >
                        Batch {dep.to} ({toBatch?.title})
                      </button>
                    </div>
                    <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      &ldquo;{dep.evidence}&rdquo;
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => onSelectBatch(dep.to)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline shrink-0 cursor-pointer self-start lg:self-center"
                  >
                    Open Batch {dep.to}
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Technology Stack & Adoption Boundaries */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-6 pb-4 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Technology Stack &amp; Deployment Profile Boundaries
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Distinguishes mandatory standalone stack components from optional workers and strictly conditional technologies.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-6">Technology</th>
                <th className="py-3 px-4">Adoption Tier</th>
                <th className="py-3 px-4">Architectural Role &amp; Constraints</th>
                <th className="py-3 px-6 text-right">Spec Mentions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {analysis.techStack.map((item) => (
                <tr
                  key={item.name}
                  className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <td className="py-3.5 px-6 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                    {item.name}
                  </td>
                  <td className="py-3.5 px-4 text-xs whitespace-nowrap">
                    <span
                      className={
                        item.adoption === 'Core Required'
                          ? 'font-semibold text-emerald-700 dark:text-emerald-400'
                          : item.adoption === 'Optional Worker'
                            ? 'font-semibold text-blue-700 dark:text-blue-400'
                            : 'font-semibold text-amber-700 dark:text-amber-400'
                      }
                    >
                      {item.adoption}
                    </span>
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="text-sm text-slate-800 dark:text-slate-200">
                      {item.role}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {item.policy}
                    </div>
                  </td>
                  <td className="py-3.5 px-6 text-right font-mono tabular-nums text-xs font-semibold text-slate-800 dark:text-slate-200">
                    {item.mentions}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Execution Playbook ("How to use" + Master Prompt Intro) */}
      {(analysis.howToUse || analysis.masterPromptIntro) && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {analysis.howToUse && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Execution Protocol (How to Use)
              </h2>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {analysis.howToUse}
              </p>
            </div>
          )}
          {analysis.masterPromptIntro && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Master System Directive
              </h2>
              <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {analysis.masterPromptIntro}
              </p>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
