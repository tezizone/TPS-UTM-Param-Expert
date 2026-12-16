import { useState } from 'react';
import { Check, Download, RotateCcw } from 'lucide-react';
import type { BatchStatus, ParsedSpecAnalysis } from '../types/spec';
import { DOMAIN_CONFIGS } from '../lib/specParser';

interface ReleaseChecklistViewProps {
  analysis: ParsedSpecAnalysis;
  checkedItems: Record<string, boolean>;
  batchStatuses: Record<string, BatchStatus>;
  onToggleChecklistItem: (id: string) => void;
  onResetProgress: () => void;
  onSelectBatch: (batchId: string) => void;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value);
  // Mitigate spreadsheet formula injection (mirrors Batch 09 rule)
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function downloadBlob(content: string, filename: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ReleaseChecklistView({
  analysis,
  checkedItems,
  batchStatuses,
  onToggleChecklistItem,
  onResetProgress,
  onSelectBatch,
}: ReleaseChecklistViewProps) {
  const [filter, setFilter] = useState<'all' | 'remaining' | 'completed'>('all');

  const completedCount = analysis.checklist.filter((c) => checkedItems[c.id]).length;
  const totalCount = analysis.checklist.length;
  const pct = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  const verifiedBatches = analysis.batches.filter(
    (b) => batchStatuses[b.id] === 'verified'
  ).length;
  const batchPct =
    analysis.batches.length > 0
      ? Math.round((verifiedBatches / analysis.batches.length) * 100)
      : 0;

  const visibleItems = analysis.checklist.filter((item) => {
    const done = Boolean(checkedItems[item.id]);
    if (filter === 'remaining') return !done;
    if (filter === 'completed') return done;
    return true;
  });

  const handleExportJson = () => {
    const payload = {
      schemaVersion: '1.0.0',
      exportedAt: new Date().toISOString(),
      metadata: analysis.metadata,
      totals: analysis.totals,
      readiness: {
        verifiedBatches,
        totalBatches: analysis.batches.length,
        completedChecklistItems: completedCount,
        totalChecklistItems: totalCount,
      },
      batches: analysis.batches.map((b) => ({
        id: b.id,
        code: b.code,
        phase: b.phase,
        title: b.title,
        status: batchStatuses[b.id] || 'not_started',
        promptWords: b.promptWords,
        gateWords: b.gateWords,
        totalWords: b.totalWords,
        gateRatioPct: b.gateRatioPct,
        domainCounts: b.domainCounts,
        securityControls: b.securityControls,
        explicitRefs: b.explicitRefs,
      })),
      checklist: analysis.checklist.map((c) => ({
        index: c.index,
        completed: Boolean(checkedItems[c.id]),
        text: c.text,
        relatedBatches: c.relatedBatches,
      })),
    };
    downloadBlob(
      JSON.stringify(payload, null, 2),
      'tps-utm-spec-analysis.json',
      'application/json'
    );
  };

  const handleExportCsv = () => {
    const headers = [
      'Batch ID',
      'Phase',
      'Title',
      'Delivery Status',
      'Prompt Words',
      'Gate Words',
      'Total Words',
      'Gate Share %',
      'Security Mentions',
      'Explicit References',
    ];
    const rows = analysis.batches.map((b) => [
      b.code,
      b.phase,
      b.title,
      batchStatuses[b.id] || 'not_started',
      b.promptWords,
      b.gateWords,
      b.totalWords,
      b.gateRatioPct,
      b.domainCounts.security,
      b.explicitRefs.join('; '),
    ]);
    const csv = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((r) => r.map(escapeCsvCell).join(',')),
    ].join('\n');

    downloadBlob(csv, 'tps-utm-batch-metrics.csv', 'text/csv;charset=utf-8');
  };

  const handleExportMarkdown = () => {
    const lines = [
      `# ${analysis.metadata.title} — Readiness Summary`,
      '',
      `- **Source:** ${analysis.metadata.sourceFileName}`,
      `- **Target version:** ${analysis.metadata.targetVersion} (${analysis.metadata.specRevision})`,
      `- **Batch Gates Verified:** ${verifiedBatches} / ${analysis.batches.length} (${batchPct}%)`,
      `- **Release Checklist:** ${completedCount} / ${totalCount} (${pct}%)`,
      '',
      '## Batch Gate Status',
      '',
      ...analysis.batches.map(
        (b) =>
          `- [${batchStatuses[b.id] === 'verified' ? 'x' : ' '}] **${b.code} — ${b.title}** (${batchStatuses[b.id] || 'not_started'} · ${b.totalWords} words)`
      ),
      '',
      '## Release Checklist',
      '',
      ...analysis.checklist.map(
        (c) => `- [${checkedItems[c.id] ? 'x' : ' '}] ${c.text}`
      ),
    ];
    downloadBlob(lines.join('\n'), 'tps-utm-readiness-report.md', 'text/markdown;charset=utf-8');
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Release Readiness &amp; Export Center
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Track post-Batch 12 release criteria locally and export structured analysis reports in JSON, CSV, or Markdown.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export JSON
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export Markdown
          </button>
        </div>
      </div>

      {/* Progress Strip */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Release Checklist Completion
            </span>
            <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-white">
              {completedCount}/{totalCount} ({pct}%)
            </span>
          </div>
          <div className="mt-3 h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-blue-600 dark:bg-blue-500 rounded-full transition-all duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Sequential Batch Gates Verified
            </span>
            <span className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-white">
              {verifiedBatches}/{analysis.batches.length} ({batchPct}%)
            </span>
          </div>
          <div className="mt-3 h-2 w-full bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600 dark:bg-emerald-500 rounded-full transition-all duration-200"
              style={{ width: `${batchPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Checklist Card */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start">
            {(
              [
                { id: 'all', label: `All (${totalCount})` },
                { id: 'remaining', label: `Remaining (${totalCount - completedCount})` },
                { id: 'completed', label: `Completed (${completedCount})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  filter === tab.id
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onResetProgress}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset local progress
          </button>
        </div>

        {visibleItems.length === 0 ? (
          <div className="p-10 text-center text-sm text-slate-500 dark:text-slate-400">
            {totalCount === 0
              ? 'No release checklist items (- [ ]) were found in this document.'
              : 'No checklist items match this status filter.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleItems.map((item) => {
              const isChecked = Boolean(checkedItems[item.id]);
              const dom = DOMAIN_CONFIGS.find((d) => d.key === item.domain);

              return (
                <div
                  key={item.id}
                  className="p-4 sm:px-6 flex items-start gap-4 hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors"
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={isChecked}
                    aria-label={`Mark item ${item.index} complete`}
                    onClick={() => onToggleChecklistItem(item.id)}
                    className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                      isChecked
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 hover:border-blue-500'
                    }`}
                  >
                    {isChecked && <Check className="w-3.5 h-3.5 stroke-[2.5]" />}
                  </button>

                  <div className="min-w-0 flex-1">
                    <p
                      onClick={() => onToggleChecklistItem(item.id)}
                      className={`text-sm leading-relaxed cursor-pointer ${
                        isChecked
                          ? 'line-through text-slate-400 dark:text-slate-500'
                          : 'text-slate-800 dark:text-slate-200'
                      }`}
                    >
                      {item.text}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                      <span className="font-mono tabular-nums">
                        Item {String(item.index).padStart(2, '0')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{dom?.label}</span>
                      {item.relatedBatches.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1.5">
                            <span>Verified in:</span>
                            {item.relatedBatches.map((bid) => (
                              <button
                                key={bid}
                                type="button"
                                onClick={() => onSelectBatch(bid)}
                                className="font-mono text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                              >
                                Batch {bid}
                              </button>
                            ))}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
