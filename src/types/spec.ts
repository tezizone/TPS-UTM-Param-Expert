export type DomainKey =
  | 'security'
  | 'utmSdk'
  | 'analytics'
  | 'testing'
  | 'integrations'
  | 'operations';

export type BatchStatus = 'not_started' | 'in_progress' | 'verified';

export interface DomainConfig {
  key: DomainKey;
  label: string;
  shortLabel: string;
  color: string;
  darkColor: string;
  keywords: string[];
}

export interface SpecMetadata {
  title: string;
  author: string;
  authorUrl: string;
  dateUpdated: string;
  targetVersion: string;
  specRevision: string;
  status: string;
  sourceFileName: string;
  rawByteSize: number;
  lineCount: number;
}

export interface MasterRule {
  id: string;
  index: number;
  title: string;
  text: string;
  category: string;
}

export interface BatchDependency {
  from: string;
  to: string;
  type: 'explicit' | 'sequential';
  evidence: string;
}

export interface ParsedBatch {
  id: string; // e.g. "01", "08A", "12"
  code: string; // e.g. "Batch 01"
  order: number;
  phase: 'Foundation' | 'Core Engine' | 'Testing & Telemetry' | 'Ecosystem & Lab' | 'Release & Hardening';
  title: string;
  prompt: string;
  gate: string;
  promptWords: number;
  gateWords: number;
  totalWords: number;
  sentenceCount: number;
  gateRatioPct: number;
  domainCounts: Record<DomainKey, number>;
  primaryDomain: DomainKey;
  totalDomainHits: number;
  securityControls: string[];
  explicitRefs: string[];
  keyCapabilities: string[];
  gateChecks: string[];
  hasNegativeGuardrails: number;
}

export interface SecurityControlCoverage {
  id: string;
  name: string;
  category: 'Identity & Access' | 'Network & Egress' | 'Data & Isolation' | 'Input & Output Safety' | 'Supply Chain & Ops';
  description: string;
  batches: string[];
  mentionCount: number;
  firstIntroduced: string;
  hardenedIn: string;
}

export interface ExtractedTarget {
  id: string;
  metric: string;
  value: string;
  context: string;
  sourceBatch: string;
  category: 'Performance' | 'Architecture' | 'Security' | 'Scope';
}

export interface ChecklistItem {
  id: string;
  index: number;
  text: string;
  defaultChecked: boolean;
  relatedBatches: string[];
  domain: DomainKey;
}

export interface ComputedInsight {
  id: string;
  category: string;
  headline: string;
  detail: string;
  metricLabel: string;
  metricValue: string;
  relatedBatch?: string;
}

export interface TechStackItem {
  name: string;
  role: string;
  adoption: 'Core Required' | 'Optional Worker' | 'Conditional Only';
  policy: string;
  mentions: number;
}

export interface ParsedSpecAnalysis {
  metadata: SpecMetadata;
  howToUse: string;
  masterPromptIntro: string;
  masterRules: MasterRule[];
  batches: ParsedBatch[];
  dependencies: BatchDependency[];
  securityMatrix: SecurityControlCoverage[];
  extractedTargets: ExtractedTarget[];
  checklist: ChecklistItem[];
  insights: ComputedInsight[];
  techStack: TechStackItem[];
  totals: {
    totalBatches: number;
    totalWords: number;
    totalPromptWords: number;
    totalGateWords: number;
    avgWordsPerBatch: number;
    avgGateRatioPct: number;
    totalRules: number;
    totalChecklistItems: number;
    explicitCrossRefs: number;
    totalSecurityMentions: number;
    domainTotals: Record<DomainKey, number>;
  };
  rawMarkdown: string;
}
