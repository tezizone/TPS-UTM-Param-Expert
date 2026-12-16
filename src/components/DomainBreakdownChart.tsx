import type { DomainKey, ParsedBatch } from '../types/spec';
import { DOMAIN_CONFIGS } from '../lib/specParser';

interface DomainBreakdownChartProps {
  domainTotals: Record<DomainKey, number>;
  batches: ParsedBatch[];
  onFilterByDomain: (domain: DomainKey) => void;
}

export function DomainBreakdownChart({
  domainTotals,
  batches,
  onFilterByDomain,
}: DomainBreakdownChartProps) {
  const grandTotal = Object.values(domainTotals).reduce((a, b) => a + b, 0) || 1;

  const rows = DOMAIN_CONFIGS.map((cfg) => {
    const hits = domainTotals[cfg.key] || 0;
    const pct = Math.round((hits / grandTotal) * 100);
    const activeBatches = batches.filter((b) => b.domainCounts[cfg.key] > 0).length;
    const leadBatches = batches.filter((b) => b.primaryDomain === cfg.key).length;
    return {
      ...cfg,
      hits,
      pct,
      activeBatches,
      leadBatches,
    };
  }).sort((a, b) => b.hits - a.hits);

  const maxHits = rows[0]?.hits || 1;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 flex flex-col justify-between">
      <div>
        <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
          Engineering Domain Distribution
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
          Keyword-weighted coverage across all {batches.length} batches. Select a domain to filter the Batch Matrix.
        </p>

        {/* Stacked Proportional Bar */}
        <div
          className="mt-5 h-2.5 w-full rounded-full overflow-hidden flex bg-slate-100 dark:bg-slate-800"
          role="img"
          aria-label="Proportional bar of domain coverage"
        >
          {rows.map((row) => (
            <div
              key={row.key}
              style={{
                width: `${(row.hits / grandTotal) * 100}%`,
                backgroundColor: row.color,
              }}
              title={`${row.label}: ${row.hits} signals (${row.pct}%)`}
            />
          ))}
        </div>

        {/* Rows */}
        <div className="mt-6 space-y-3.5">
          {rows.map((row) => (
            <button
              key={row.key}
              type="button"
              onClick={() => onFilterByDomain(row.key)}
              className="w-full text-left group cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 rounded-md"
            >
              <div className="flex items-baseline justify-between gap-2 text-xs mb-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-xs shrink-0"
                    style={{ backgroundColor: row.color }}
                  />
                  <span className="font-medium text-slate-800 dark:text-slate-200 group-hover:text-blue-600 dark:group-hover:text-blue-400 transition-colors truncate">
                    {row.label}
                  </span>
                </div>
                <div className="font-mono tabular-nums text-slate-600 dark:text-slate-400 shrink-0">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {row.pct}%
                  </span>{' '}
                  <span className="text-slate-400 dark:text-slate-500">·</span>{' '}
                  {row.hits} hits
                </div>
              </div>

              <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(3, (row.hits / maxHits) * 100)}%`,
                    backgroundColor: row.color,
                  }}
                />
              </div>

              <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <span>Active in {row.activeBatches}/{batches.length} batches</span>
                <span aria-hidden="true">·</span>
                <span>Primary focus in {row.leadBatches}</span>
              </div>
            </button>
          ))}
        </div>
      </div>

      <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
        <span>Total extracted domain signals</span>
        <span className="font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100">
          {grandTotal}
        </span>
      </div>
    </div>
  );
}
