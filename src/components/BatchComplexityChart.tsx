import { useState } from 'react';
import type { ParsedBatch } from '../types/spec';
import { DOMAIN_CONFIGS } from '../lib/specParser';

interface BatchComplexityChartProps {
  batches: ParsedBatch[];
  avgWordsPerBatch: number;
  onSelectBatch: (batchId: string) => void;
}

type ChartMode = 'words' | 'domains' | 'security';

export function BatchComplexityChart({
  batches,
  avgWordsPerBatch,
  onSelectBatch,
}: BatchComplexityChartProps) {
  const [mode, setMode] = useState<ChartMode>('words');
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  if (batches.length === 0) {
    return (
      <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
        No batches detected in the uploaded markdown file.
      </div>
    );
  }

  const maxVal = (() => {
    if (mode === 'words') {
      return Math.max(...batches.map((b) => b.totalWords), 100);
    }
    if (mode === 'domains') {
      return Math.max(...batches.map((b) => b.totalDomainHits), 10);
    }
    return Math.max(...batches.map((b) => b.domainCounts.security), 5);
  })();

  // Round up nice ceiling for y-axis
  const yStep = maxVal <= 20 ? 5 : maxVal <= 100 ? 20 : maxVal <= 300 ? 50 : 100;
  const yMax = Math.ceil(maxVal / yStep) * yStep;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(yMax * t));

  const chartWidth = 760;
  const chartHeight = 270;
  const padLeft = 44;
  const padRight = 16;
  const padTop = 18;
  const padBottom = 38;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const colW = plotW / batches.length;
  const barW = Math.min(36, Math.max(18, colW * 0.62));

  const hoveredBatch = batches.find((b) => b.id === hoveredId) || null;
  const avgY =
    mode === 'words'
      ? padTop + plotH - (avgWordsPerBatch / yMax) * plotH
      : null;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            Batch Scope &amp; Specification Density
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Click any batch bar to open its full prompt and acceptance gate inspector.
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg self-start sm:self-auto"
          role="tablist"
          aria-label="Chart metric mode"
        >
          {(
            [
              { id: 'words', label: 'Prompt vs Gate' },
              { id: 'domains', label: 'Domain Mix' },
              { id: 'security', label: 'Security Hits' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={mode === tab.id}
              onClick={() => setMode(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === tab.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Legend & Active Hover Readout Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4 min-h-7 text-xs">
        <div className="flex flex-wrap items-center gap-4 text-slate-600 dark:text-slate-400">
          {mode === 'words' && (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-600 dark:bg-blue-500 inline-block" />
                Prompt words
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-500 inline-block" />
                Gate criteria words
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-4 border-t border-dashed border-slate-400 dark:border-slate-500 inline-block" />
                Batch avg (<span className="font-mono tabular-nums">{avgWordsPerBatch}</span>w)
              </span>
            </>
          )}
          {mode === 'domains' &&
            DOMAIN_CONFIGS.map((d) => (
              <span key={d.key} className="inline-flex items-center gap-1.5">
                <span
                  className="w-2.5 h-2.5 rounded-xs inline-block"
                  style={{ backgroundColor: d.color }}
                />
                {d.shortLabel}
              </span>
            ))}
          {mode === 'security' && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-xs bg-red-600 dark:bg-red-500 inline-block" />
              Security, isolation &amp; privacy term occurrences per batch
            </span>
          )}
        </div>

        <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
          {hoveredBatch ? (
            <span>
              <strong className="font-semibold text-slate-900 dark:text-white">
                {hoveredBatch.code}
              </strong>{' '}
              ·{' '}
              {mode === 'words' && (
                <>
                  {hoveredBatch.promptWords} prompt + {hoveredBatch.gateWords} gate ={' '}
                  {hoveredBatch.totalWords}w ({hoveredBatch.gateRatioPct}% gate)
                </>
              )}
              {mode === 'domains' && (
                <>
                  {hoveredBatch.totalDomainHits} domain signals · Lead:{' '}
                  {DOMAIN_CONFIGS.find((d) => d.key === hoveredBatch.primaryDomain)?.shortLabel}
                </>
              )}
              {mode === 'security' && (
                <>
                  {hoveredBatch.domainCounts.security} mentions ·{' '}
                  {hoveredBatch.securityControls.length} control groups
                </>
              )}
            </span>
          ) : (
            <span className="text-slate-400 dark:text-slate-500">
              Hover a bar for breakdown
            </span>
          )}
        </div>
      </div>

      {/* Responsive SVG Plot */}
      <div className="w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          className="w-full min-w-[540px] h-auto select-none"
          role="img"
          aria-label="Bar chart of batch specification metrics"
        >
          {/* Horizontal gridlines & Y ticks */}
          {ticks.map((tick) => {
            const y = padTop + plotH - (tick / yMax) * plotH;
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  y1={y}
                  x2={chartWidth - padRight}
                  y2={y}
                  className="stroke-slate-100 dark:stroke-slate-800"
                  strokeWidth={1}
                />
                <text
                  x={padLeft - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 dark:fill-slate-500 font-mono text-[10px] tabular-nums"
                >
                  {tick}
                </text>
              </g>
            );
          })}

          {/* Average line for Words mode */}
          {avgY !== null && (
            <line
              x1={padLeft}
              y1={avgY}
              x2={chartWidth - padRight}
              y2={avgY}
              className="stroke-slate-400 dark:stroke-slate-500"
              strokeWidth={1.25}
              strokeDasharray="4 4"
            />
          )}

          {/* Bars */}
          {batches.map((batch, i) => {
            const cx = padLeft + i * colW + colW / 2;
            const x = cx - barW / 2;
            const isHovered = hoveredId === batch.id;

            return (
              <g
                key={batch.id}
                className="cursor-pointer"
                onMouseEnter={() => setHoveredId(batch.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => onSelectBatch(batch.id)}
              >
                {/* Invisible hit column */}
                <rect
                  x={padLeft + i * colW}
                  y={padTop}
                  width={colW}
                  height={plotH + padBottom}
                  fill="transparent"
                />

                {/* Hover column backdrop */}
                {isHovered && (
                  <rect
                    x={x - 4}
                    y={padTop}
                    width={barW + 8}
                    height={plotH}
                    rx={4}
                    className="fill-slate-100/80 dark:fill-slate-800/70"
                  />
                )}

                {mode === 'words' && (() => {
                  const promptH = (batch.promptWords / yMax) * plotH;
                  const gateH = (batch.gateWords / yMax) * plotH;
                  const promptY = padTop + plotH - promptH;
                  const gateY = promptY - gateH;
                  return (
                    <>
                      <rect
                        x={x}
                        y={promptY}
                        width={barW}
                        height={Math.max(0, promptH)}
                        rx={gateH > 0 ? 0 : 3}
                        className={`transition-opacity duration-150 ${
                          isHovered
                            ? 'fill-blue-700 dark:fill-blue-400'
                            : 'fill-blue-600 dark:fill-blue-500'
                        }`}
                      />
                      {gateH > 0 && (
                        <rect
                          x={x}
                          y={gateY}
                          width={barW}
                          height={Math.max(0, gateH)}
                          rx={3}
                          className={`transition-opacity duration-150 ${
                            isHovered
                              ? 'fill-amber-600 dark:fill-amber-400'
                              : 'fill-amber-500'
                          }`}
                        />
                      )}
                      <text
                        x={cx}
                        y={Math.max(padTop + 10, gateY - 5)}
                        textAnchor="middle"
                        className={`font-mono text-[9.5px] tabular-nums transition-opacity ${
                          isHovered
                            ? 'fill-slate-900 dark:fill-white font-semibold'
                            : 'fill-slate-500 dark:fill-slate-400'
                        }`}
                      >
                        {batch.totalWords}
                      </text>
                    </>
                  );
                })()}

                {mode === 'domains' && (() => {
                  let currentBottom = padTop + plotH;
                  return (
                    <>
                      {DOMAIN_CONFIGS.map((dom) => {
                        const val = batch.domainCounts[dom.key];
                        if (val <= 0) return null;
                        const h = (val / yMax) * plotH;
                        const y = currentBottom - h;
                        currentBottom = y;
                        return (
                          <rect
                            key={dom.key}
                            x={x}
                            y={y}
                            width={barW}
                            height={Math.max(1, h)}
                            fill={dom.color}
                            opacity={isHovered ? 1 : 0.88}
                          />
                        );
                      })}
                      <text
                        x={cx}
                        y={Math.max(padTop + 10, currentBottom - 5)}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400 font-mono text-[9.5px] tabular-nums"
                      >
                        {batch.totalDomainHits}
                      </text>
                    </>
                  );
                })()}

                {mode === 'security' && (() => {
                  const val = batch.domainCounts.security;
                  const h = (val / yMax) * plotH;
                  const y = padTop + plotH - h;
                  return (
                    <>
                      <rect
                        x={x}
                        y={y}
                        width={barW}
                        height={Math.max(val > 0 ? 3 : 0, h)}
                        rx={3}
                        className={
                          isHovered
                            ? 'fill-red-700 dark:fill-red-400'
                            : 'fill-red-600 dark:fill-red-500'
                        }
                      />
                      <text
                        x={cx}
                        y={Math.max(padTop + 10, y - 5)}
                        textAnchor="middle"
                        className="fill-slate-500 dark:fill-slate-400 font-mono text-[9.5px] tabular-nums"
                      >
                        {val}
                      </text>
                    </>
                  );
                })()}

                {/* X-Axis Batch Label */}
                <text
                  x={cx}
                  y={padTop + plotH + 18}
                  textAnchor="middle"
                  className={`font-mono text-[10.5px] tabular-nums ${
                    isHovered
                      ? 'fill-blue-600 dark:fill-blue-400 font-semibold'
                      : 'fill-slate-600 dark:fill-slate-400'
                  }`}
                >
                  {batch.id}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
