import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Upload } from 'lucide-react';
import type { BatchStatus, DomainKey, ParsedSpecAnalysis } from '../types/spec';
import { DEFAULT_SPEC_PATH, parseSpecificationMarkdown } from '../lib/specParser';
import { OverviewView } from './OverviewView';
import { BatchMatrixView } from './BatchMatrixView';
import { SecurityMatrixView } from './SecurityMatrixView';
import { ArchitectureView } from './ArchitectureView';
import { ReleaseChecklistView } from './ReleaseChecklistView';

type SpecSubTab = 'overview' | 'batches' | 'security' | 'architecture' | 'checklist';

const STORAGE_KEYS = {
  batchStatuses: 'tps-spec-batch-statuses',
  checklist: 'tps-spec-checklist',
};

export function SpecInsightsWorkspace() {
  const [subTab, setSubTab] = useState<SpecSubTab>('overview');
  const [analysis, setAnalysis] = useState<ParsedSpecAnalysis | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isCustomFile, setIsCustomFile] = useState(false);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [domainFilter, setDomainFilter] = useState<DomainKey | 'all'>('all');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [batchStatuses, setBatchStatuses] = useState<Record<string, BatchStatus>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.batchStatuses);
      return raw ? JSON.parse(raw) : { '01': 'verified', '02': 'verified' };
    } catch {
      return { '01': 'verified', '02': 'verified' };
    }
  });

  const [checkedItems, setCheckedItems] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.checklist);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.batchStatuses, JSON.stringify(batchStatuses));
    } catch {
      // Ignore storage errors
    }
  }, [batchStatuses]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.checklist, JSON.stringify(checkedItems));
    } catch {
      // Ignore storage errors
    }
  }, [checkedItems]);

  const loadDefaultSpec = async () => {
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const res = await fetch(DEFAULT_SPEC_PATH);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      const parsed = parseSpecificationMarkdown(
        text,
        'TPS-UTM-Param-Expert-Batch-Prompts-v1.1.md'
      );
      setAnalysis(parsed);
      setIsCustomFile(false);
      setSelectedBatchId(parsed.batches[0]?.id ?? null);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to load spec file.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadDefaultSpec();
  }, []);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      if (!text.trim()) return;
      const parsed = parseSpecificationMarkdown(text, file.name);
      setAnalysis(parsed);
      setIsCustomFile(true);
      setSelectedBatchId(parsed.batches[0]?.id ?? null);
      setDomainFilter('all');
      setSubTab('overview');
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  if (isLoading) {
    return (
      <div className="space-y-4" aria-busy="true">
        <div className="h-14 bg-slate-200/70 dark:bg-slate-800/70 rounded-xl animate-pulse" />
        <div className="h-64 bg-slate-200/70 dark:bg-slate-800/70 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (errorMessage || !analysis) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-center">
        <p className="text-sm text-slate-600 dark:text-slate-300">{errorMessage}</p>
        <button
          type="button"
          onClick={loadDefaultSpec}
          className="mt-4 px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".md,.markdown,.txt"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Sub-navigation bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap items-center p-1 bg-slate-100 dark:bg-slate-800 rounded-lg"
          role="tablist"
        >
          {(
            [
              { id: 'overview', label: 'Spec Overview' },
              { id: 'batches', label: 'Batch Matrix' },
              { id: 'security', label: 'Security Matrix' },
              { id: 'architecture', label: 'Dependencies' },
              { id: 'checklist', label: 'Release Checklist' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={subTab === t.id}
              onClick={() => setSubTab(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === t.id
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {isCustomFile && (
            <button
              type="button"
              onClick={loadDefaultSpec}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Restore attached file
            </button>
          )}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            Analyze Markdown
          </button>
        </div>
      </div>

      {subTab === 'overview' && (
        <OverviewView
          analysis={analysis}
          batchStatuses={batchStatuses}
          checkedItems={checkedItems}
          onSelectBatch={(id) => {
            setSelectedBatchId(id);
            setSubTab('batches');
          }}
          onFilterByDomain={(dom) => {
            setDomainFilter(dom);
            setSubTab('batches');
          }}
          onNavigateTab={(t) => setSubTab(t)}
        />
      )}

      {subTab === 'batches' && (
        <BatchMatrixView
          analysis={analysis}
          selectedBatchId={selectedBatchId}
          domainFilter={domainFilter}
          batchStatuses={batchStatuses}
          onSelectBatch={setSelectedBatchId}
          onChangeDomainFilter={setDomainFilter}
          onUpdateBatchStatus={(id, status) =>
            setBatchStatuses((prev) => ({ ...prev, [id]: status }))
          }
        />
      )}

      {subTab === 'security' && (
        <SecurityMatrixView
          analysis={analysis}
          onSelectBatch={(id) => {
            setSelectedBatchId(id);
            setSubTab('batches');
          }}
        />
      )}

      {subTab === 'architecture' && (
        <ArchitectureView
          analysis={analysis}
          onSelectBatch={(id) => {
            setSelectedBatchId(id);
            setSubTab('batches');
          }}
        />
      )}

      {subTab === 'checklist' && (
        <ReleaseChecklistView
          analysis={analysis}
          checkedItems={checkedItems}
          batchStatuses={batchStatuses}
          onToggleChecklistItem={(id) =>
            setCheckedItems((prev) => ({ ...prev, [id]: !prev[id] }))
          }
          onResetProgress={() => {
            setBatchStatuses({});
            setCheckedItems({});
          }}
          onSelectBatch={(id) => {
            setSelectedBatchId(id);
            setSubTab('batches');
          }}
        />
      )}
    </div>
  );
}
