import type {
  BatchDependency,
  ChecklistItem,
  ComputedInsight,
  DomainConfig,
  DomainKey,
  ExtractedTarget,
  MasterRule,
  ParsedBatch,
  ParsedSpecAnalysis,
  SecurityControlCoverage,
  SpecMetadata,
  TechStackItem,
} from '../types/spec';

export const DEFAULT_SPEC_PATH =
  '/assets/aistudio/TPS-UTM-Param-Expert-Batch-Prompts-v1.1_8a3e3a29.md';

export const DOMAIN_CONFIGS: DomainConfig[] = [
  {
    key: 'security',
    label: 'Security & Isolation',
    shortLabel: 'Security',
    color: '#DC2626',
    darkColor: '#F87171',
    keywords: [
      'security', 'ssrf', 'mfa', 'csrf', 'xss', 'sql injection', 'tenant', 'isolation',
      'encrypt', 'secret', 'credential', 'rate limit', 'session', 'cookie', 'cors',
      'csp', 'hsts', 'nosniff', 'dns rebinding', 'egress', 'replay', 'signature',
      'signed', 'prompt injection', 'open redirect', 'formula injection', 'redacted',
      'demo/demo', 'sandbox', 'consent', 'revocation', 'authorization', 'unauthorized',
      'permissions', 'least-privilege', 'harden', 'threat model',
    ],
  },
  {
    key: 'utmSdk',
    label: 'UTM & SDK Engine',
    shortLabel: 'UTM / SDK',
    color: '#2563EB',
    darkColor: '#60A5FA',
    keywords: [
      'utm', 'iframe', 'src', 'data-src', 'mutationobserver', 'click id', 'click identifier',
      'redirect', 'first-touch', 'last-touch', 'query', 'fragment', 'origin', 'sdk',
      'parameter', 'campaign', 'preset', 'qr code', 'spa', 'lazy', 'landing url',
      'allowlist', 'relative url', 'signed url',
    ],
  },
  {
    key: 'analytics',
    label: 'Data & Analytics',
    shortLabel: 'Analytics',
    color: '#0D9488',
    darkColor: '#2DD4BF',
    keywords: [
      'analytics', 'ingest', 'event', 'rollup', 'views', 'clicks', 'opens', 'conversion',
      'deduplication', 'idempotent', 'benchmark', 'p95', 'mysql', 'innodb', 'funnel',
      'retention', 'timezone', 'denominator', 'unique views', 'kpi', 'metric',
      'backpressure', 'quota', 'pseudonymous', 'pagination',
    ],
  },
  {
    key: 'testing',
    label: 'Testing & Verification',
    shortLabel: 'Testing & QA',
    color: '#D97706',
    darkColor: '#FBBF24',
    keywords: [
      'test', 'fixture', 'two-origin', 'playwright', 'browser', 'evidence', 'devtools',
      'simulator', 'demo lab', 'dummy', 'synthetic', 'mock crm', 'reconcil', 'blocked',
      'timeout', 'qa', 'regression', 'verified', 'manual observation', 'run trace',
      'journey', 'receipt',
    ],
  },
  {
    key: 'integrations',
    label: 'Integrations & Exports',
    shortLabel: 'Integrations',
    color: '#7C3AED',
    darkColor: '#A78BFA',
    keywords: [
      'webhook', 'postmessage', 'crm', 'csv', 'xlsx', 'pdf', 'json', 'export', 'report',
      'openai', 'ai assistant', 'provider', 'chat', 'streaming', 'ga4', 'gtm',
      'token', 'model', 'adapter', 'correlation', 'spreadsheet',
    ],
  },
  {
    key: 'operations',
    label: 'Architecture & Operations',
    shortLabel: 'Operations',
    color: '#475569',
    darkColor: '#94A3B8',
    keywords: [
      'laravel', 'apache', 'vps', 'installer', 'migration', 'ci', 'build_status',
      'update center', 'rollback', 'backup', 'restore', 'semver', 'changelog', 'package',
      'redis', 'rust', 'cron', 'queue', 'health', 'composer', 'npm', 'blade', 'vite',
      'deployment', 'release', 'openapi', 'checksum', 'manifest',
    ],
  },
];

const SECURITY_CONTROL_DEFS: Array<{
  id: string;
  name: string;
  category: SecurityControlCoverage['category'];
  description: string;
  patterns: RegExp[];
}> = [
  {
    id: 'demo-isolation',
    name: 'Demo / Production Isolation',
    category: 'Data & Isolation',
    description: 'Restricts Demo/Demo credentials to non-production sandboxes and blocks demo data from live KPIs or production startups.',
    patterns: [/demo\/demo/gi, /demo and production/gi, /sandbox/gi, /exclude demo/gi, /test\/live/gi],
  },
  {
    id: 'tenant-authz',
    name: 'Tenant & Workspace Isolation',
    category: 'Identity & Access',
    description: 'Enforces workspace/project authorization policies across admin routes, APIs, jobs, test history, and downloads.',
    patterns: [/tenant/gi, /cross-workspace/gi, /cross-tenant/gi, /cross-project/gi, /authorization policies/gi, /workspace-scoped/gi],
  },
  {
    id: 'mfa-sessions',
    name: 'MFA, Session & Rate-Limit Hardening',
    category: 'Identity & Access',
    description: 'Requires MFA for production owners/admins, session rotation/revocation, secure cookies, generic auth errors, and login throttling.',
    patterns: [/\bmfa\b/gi, /session rotation/gi, /session fixation/gi, /rate limit/gi, /secure cookies/gi, /installer lock/gi],
  },
  {
    id: 'ssrf-egress',
    name: 'SSRF, Egress & DNS Rebinding Controls',
    category: 'Network & Egress',
    description: 'Blocks loopback, private, link-local, metadata, and unapproved destinations across Playwright workers and custom AI endpoints.',
    patterns: [/\bssrf\b/gi, /dns rebinding/gi, /egress/gi, /loopback/gi, /link-local/gi, /unapproved destination/gi],
  },
  {
    id: 'redirect-origin',
    name: 'Open Redirect & Origin Validation',
    category: 'Network & Egress',
    description: 'Validates HTTP(S) schemes, approved destination origins, and DNS/file domain ownership before rewriting URLs or redirecting.',
    patterns: [/open redirect/gi, /allowed origins/gi, /approved destination/gi, /authorized domain/gi, /origin-validated/gi, /origin-checked/gi, /unsafe schemes/gi],
  },
  {
    id: 'webhook-signing',
    name: 'Signed Webhooks & Replay Protection',
    category: 'Network & Egress',
    description: 'Verifies HMAC signatures, timestamp windows, and idempotent event IDs on incoming CRM/form webhooks and ingestion endpoints.',
    patterns: [/signed webhook/gi, /replay/gi, /invalid signatures/gi, /idempotent/gi, /timestamp windows/gi],
  },
  {
    id: 'consent-privacy',
    name: 'Consent Enforcement & PII Minimization',
    category: 'Data & Isolation',
    description: 'Blocks telemetry before consent, clears persistence on revocation, pseudonymous sessions, and avoids storing raw lead PII.',
    patterns: [/\bconsent\b/gi, /revocation/gi, /pseudonymous/gi, /\bpii\b/gi, /privacy/gi, /minimal data/gi],
  },
  {
    id: 'injection-defense',
    name: 'XSS, CSRF, SQLi, Formula & Prompt Injection',
    category: 'Input & Output Safety',
    description: 'Prevents classic web injections, spreadsheet formula injection in CSV/XLSX exports, and AI prompt injection / unauthorized tool calls.',
    patterns: [/\bxss\b/gi, /\bcsrf\b/gi, /sql injection/gi, /formula injection/gi, /prompt injection/gi, /\bcsp\b/gi],
  },
  {
    id: 'secret-protection',
    name: 'Secret Encryption, Masking & Redaction',
    category: 'Data & Isolation',
    description: 'Encrypts provider keys at rest, masks secrets in UI, supports rotation, and strips secrets from logs, exports, and browser output.',
    patterns: [/encrypt/gi, /mask/gi, /redacted/gi, /secret/gi, /api keys/gi, /rotation/gi],
  },
  {
    id: 'signed-updates',
    name: 'Signed Release Manifests & Safe Rollback',
    category: 'Supply Chain & Ops',
    description: 'Disables unsigned remote updates, verifies signed release manifests, and enforces preflight backups and rollback rehearsals.',
    patterns: [/signed release/gi, /unverified remote/gi, /unsigned update/gi, /checksums/gi, /rollback/gi, /backup\/restore/gi],
  },
];

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function countSentences(text: string): number {
  const matches = text.match(/[^.!?]+[.!?]+/g);
  return matches ? matches.length : text.trim() ? 1 : 0;
}

function countKeywordMatches(text: string, keywords: string[]): number {
  const lower = text.toLowerCase();
  let total = 0;
  for (const kw of keywords) {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}`, 'gi');
    const found = lower.match(regex);
    if (found) total += found.length;
  }
  return total;
}

function extractClauseHighlights(text: string, maxItems = 5): string[] {
  const sentences = text
    .replace(/\n+/g, ' ')
    .split(/(?<=[.;])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 22);

  return sentences.slice(0, maxItems).map((s) => {
    const clean = s.replace(/^[•\-*]\s*/, '').replace(/[;.]$/, '');
    return clean.length > 165 ? `${clean.slice(0, 162)}...` : clean;
  });
}

function inferPhase(order: number, id: string): ParsedBatch['phase'] {
  if (id === '01' || id === '02' || order <= 2) return 'Foundation';
  if (id === '03' || id === '04' || order <= 4) return 'Core Engine';
  if (id === '05' || id === '06' || id === '07' || order <= 7) return 'Testing & Telemetry';
  if (id === '08' || id === '08A' || id === '09' || id === '10' || order <= 11) return 'Ecosystem & Lab';
  return 'Release & Hardening';
}

function inferRuleMeta(text: string, idx: number): { title: string; category: string } {
  const lower = text.toLowerCase();
  if (lower.includes('demo/demo') || lower.includes('isolated')) {
    return { title: 'Demo & Production Isolation', category: 'Security' };
  }
  if (lower.includes('inspect the existing repository') || lower.includes('conflicts')) {
    return { title: 'Repository Inspection & Minimal Diffs', category: 'Engineering Discipline' };
  }
  if (lower.includes('actual working code') || lower.includes('mock-up')) {
    return { title: 'Real Implementation Over Mockups', category: 'Quality' };
  }
  if (lower.includes('modular') || lower.includes('tenant isolation')) {
    return { title: 'Modularity, AuthZ & Secret Safety', category: 'Security' };
  }
  if (lower.includes('migrations') || lower.includes('idempotency')) {
    return { title: 'Reversible Migrations & Fixtures', category: 'Data Safety' };
  }
  if (lower.includes('author metadata') || lower.includes('dependency versions')) {
    return { title: 'Authentic Metadata & Versioning', category: 'Governance' };
  }
  if (lower.includes('tests, linters') || lower.includes('evidence')) {
    return { title: 'Evidence-Based Test Reporting', category: 'Verification' };
  }
  if (lower.includes('build_status.md') || lower.includes('batch boundary')) {
    return { title: 'Batch Boundary & Status Handoff', category: 'Delivery Process' };
  }
  return { title: `Governance Rule ${idx + 1}`, category: 'Governance' };
}

function findRelatedBatchesForChecklist(text: string, batches: ParsedBatch[]): string[] {
  const lower = text.toLowerCase();
  const matched = new Set<string>();

  if (lower.includes('demo lab') || lower.includes('dummy ad')) matched.add('08A');
  if (lower.includes('demo/demo') || lower.includes('mfa')) {
    matched.add('02');
    matched.add('11');
  }
  if (lower.includes('analytics') || lower.includes('views, clicks, opens')) matched.add('07');
  if (lower.includes('export') || lower.includes('csv, xlsx')) matched.add('09');
  if (lower.includes('php/mysql') || lower.includes('browser worker')) {
    matched.add('01');
    matched.add('06');
  }
  if (lower.includes('iframe') || lower.includes('crm lead')) {
    matched.add('03');
    matched.add('06');
    matched.add('08');
  }
  if (lower.includes('ai provider') || lower.includes('chat')) matched.add('10');
  if (lower.includes('consent') || lower.includes('ssrf') || lower.includes('backup/restore')) {
    matched.add('04');
    matched.add('11');
  }
  if (lower.includes('performance') || lower.includes('package') || lower.includes('release metadata')) {
    matched.add('11');
    matched.add('12');
  }

  const validIds = new Set(batches.map((b) => b.id));
  const result = Array.from(matched).filter((id) => validIds.has(id));
  return result.length > 0 ? result : batches.length > 0 ? [batches[batches.length - 1].id] : [];
}

function inferDomainForText(text: string): DomainKey {
  let bestKey: DomainKey = 'operations';
  let bestScore = -1;
  for (const cfg of DOMAIN_CONFIGS) {
    const score = countKeywordMatches(text, cfg.keywords);
    if (score > bestScore) {
      bestScore = score;
      bestKey = cfg.key;
    }
  }
  return bestKey;
}

export function parseSpecificationMarkdown(
  rawMarkdown: string,
  sourceFileName = 'TPS-UTM-Param-Expert-Batch-Prompts-v1.1.md'
): ParsedSpecAnalysis {
  const normalized = rawMarkdown.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  // 1. Metadata extraction
  const titleLine = lines.find((l) => l.startsWith('# '));
  const title = titleLine ? titleLine.replace(/^#\s+/, '').trim() : sourceFileName;

  const extractMetaField = (labelRegex: RegExp, fallback: string): string => {
    const line = lines.find((l) => labelRegex.test(l));
    if (!line) return fallback;
    return line.replace(labelRegex, '').replace(/\*\*/g, '').trim() || fallback;
  };

  const metadata: SpecMetadata = {
    title,
    author: extractMetaField(/^\*\*Author:\*\*/i, 'Unspecified'),
    authorUrl: extractMetaField(/^\*\*Author URL:\*\*/i, '—'),
    dateUpdated: extractMetaField(/^\*\*Date created \/ updated:\*\*/i, 'Unspecified'),
    targetVersion: extractMetaField(/^\*\*Target app version:\*\*/i, '1.0.0'),
    specRevision: extractMetaField(/^\*\*Specification revision:\*\*/i, '1.0'),
    status: extractMetaField(/^\*\*Status:\*\*/i, 'Active specification'),
    sourceFileName,
    rawByteSize: new Blob([rawMarkdown]).size,
    lineCount: lines.length,
  };

  // 2. Split by level-2 headings (## ...)
  const sections: Array<{ heading: string; body: string }> = [];
  let currentHeading = '';
  let currentLines: string[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      if (currentHeading) {
        sections.push({ heading: currentHeading, body: currentLines.join('\n').trim() });
      }
      currentHeading = line.replace(/^##\s+/, '').trim();
      currentLines = [];
    } else if (currentHeading) {
      currentLines.push(line);
    }
  }
  if (currentHeading) {
    sections.push({ heading: currentHeading, body: currentLines.join('\n').trim() });
  }

  // 3. How to use & Master Prompt
  const howToSection = sections.find((s) => /^how to use/i.test(s.heading));
  const howToUse = howToSection ? howToSection.body : '';

  const masterSection = sections.find((s) => /^master prompt/i.test(s.heading));
  let masterPromptIntro = '';
  const masterRules: MasterRule[] = [];

  if (masterSection) {
    const ruleSplit = masterSection.body.split(/\*\*Rules for every batch:\*\*/i);
    masterPromptIntro = (ruleSplit[0] || '').trim();
    const rulesRaw = (ruleSplit[1] || '').trim();
    const bulletItems = rulesRaw
      .split(/\n+/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '))
      .map((l) => l.replace(/^-\s+/, '').trim());

    bulletItems.forEach((text, index) => {
      const { title: ruleTitle, category } = inferRuleMeta(text, index);
      masterRules.push({
        id: `rule-${index + 1}`,
        index: index + 1,
        title: ruleTitle,
        text,
        category,
      });
    });
  }

  // 4. Parse Batches
  const batchSections = sections.filter((s) => /^batch\s+[0-9a-z]+/i.test(s.heading));
  const batches: ParsedBatch[] = batchSections.map((section, idx) => {
    const headerMatch = section.heading.match(/^Batch\s+([0-9A-Za-z]+)\s*[—–-]\s*(.+)$/i);
    const id = headerMatch ? headerMatch[1].toUpperCase() : String(idx + 1).padStart(2, '0');
    const batchTitle = headerMatch ? headerMatch[2].trim() : section.heading;
    const code = `Batch ${id}`;

    // Extract Prompt and Gate blocks
    const gateSplit = section.body.split(/\*\*Gate:\*\*/i);
    const promptPart = (gateSplit[0] || '').replace(/\*\*Prompt:\*\*/i, '').trim();
    const gatePart = (gateSplit[1] || '').trim();

    const promptWords = countWords(promptPart);
    const gateWords = countWords(gatePart);
    const totalWords = promptWords + gateWords;
    const gateRatioPct = totalWords > 0 ? Math.round((gateWords / totalWords) * 100) : 0;

    const fullText = `${batchTitle} ${promptPart} ${gatePart}`;
    const domainCounts: Record<DomainKey, number> = {
      security: 0,
      utmSdk: 0,
      analytics: 0,
      testing: 0,
      integrations: 0,
      operations: 0,
    };

    let primaryDomain: DomainKey = 'operations';
    let highestCount = -1;
    let totalDomainHits = 0;

    for (const cfg of DOMAIN_CONFIGS) {
      const count = countKeywordMatches(fullText, cfg.keywords);
      domainCounts[cfg.key] = count;
      totalDomainHits += count;
      if (count > highestCount) {
        highestCount = count;
        primaryDomain = cfg.key;
      }
    }

    // Security controls referenced in this batch
    const securityControls: string[] = [];
    for (const def of SECURITY_CONTROL_DEFS) {
      const matched = def.patterns.some((p) => {
        p.lastIndex = 0;
        return p.test(fullText);
      });
      if (matched) securityControls.push(def.name);
    }

    // Explicit references to other batches
    const refMatches = Array.from(fullText.matchAll(/\bBatch\s+([0-9]+[A-Za-z]?)\b/gi))
      .map((m) => m[1].toUpperCase())
      .filter((refId) => refId !== id);
    const explicitRefs = Array.from(new Set(refMatches));

    // Negative guardrails ("Do not", "Never", "No ")
    const guardrailMatches = fullText.match(/\b(do not|never|cannot|must not|avoid|refuse|without)\b/gi);
    const hasNegativeGuardrails = guardrailMatches ? guardrailMatches.length : 0;

    return {
      id,
      code,
      order: idx + 1,
      phase: inferPhase(idx + 1, id),
      title: batchTitle,
      prompt: promptPart,
      gate: gatePart,
      promptWords,
      gateWords,
      totalWords,
      sentenceCount: countSentences(promptPart) + countSentences(gatePart),
      gateRatioPct,
      domainCounts,
      primaryDomain,
      totalDomainHits,
      securityControls,
      explicitRefs,
      keyCapabilities: extractClauseHighlights(promptPart, 5),
      gateChecks: extractClauseHighlights(gatePart, 4),
      hasNegativeGuardrails,
    };
  });

  // 5. Cross-batch dependency edges
  const dependencies: BatchDependency[] = [];
  const batchIds = new Set(batches.map((b) => b.id));

  for (let i = 0; i < batches.length - 1; i++) {
    dependencies.push({
      from: batches[i].id,
      to: batches[i + 1].id,
      type: 'sequential',
      evidence: `Sequential build gate from ${batches[i].code} into ${batches[i + 1].code}`,
    });
  }

  for (const batch of batches) {
    const fullText = `${batch.prompt} ${batch.gate}`;
    for (const refId of batch.explicitRefs) {
      if (!batchIds.has(refId)) continue;
      // Extract the sentence mentioning this batch
      const sentences = fullText.split(/(?<=[.!?])\s+/);
      const evidenceSentence =
        sentences.find((s) => new RegExp(`\\bBatch\\s+${refId}\\b`, 'i').test(s)) ||
        `${batch.code} explicitly references Batch ${refId}`;

      dependencies.push({
        from: batch.id,
        to: refId,
        type: 'explicit',
        evidence: evidenceSentence.trim(),
      });
    }
  }

  // 6. Security Matrix across all batches
  const securityMatrix: SecurityControlCoverage[] = SECURITY_CONTROL_DEFS.map((def) => {
    const matchedBatches: string[] = [];
    let mentionCount = 0;

    for (const batch of batches) {
      const fullText = `${batch.title} ${batch.prompt} ${batch.gate}`;
      let batchHits = 0;
      for (const p of def.patterns) {
        p.lastIndex = 0;
        const m = fullText.match(p);
        if (m) batchHits += m.length;
      }
      if (batchHits > 0) {
        matchedBatches.push(batch.id);
        mentionCount += batchHits;
      }
    }

    // Also include master rules mentions in mentionCount
    for (const rule of masterRules) {
      for (const p of def.patterns) {
        p.lastIndex = 0;
        const m = rule.text.match(p);
        if (m) mentionCount += m.length;
      }
    }

    return {
      id: def.id,
      name: def.name,
      category: def.category,
      description: def.description,
      batches: matchedBatches,
      mentionCount,
      firstIntroduced: matchedBatches[0] ? `Batch ${matchedBatches[0]}` : 'Master Rules',
      hardenedIn:
        matchedBatches.length > 0
          ? `Batch ${matchedBatches[matchedBatches.length - 1]}`
          : '—',
    };
  }).sort((a, b) => b.batches.length - a.batches.length || b.mentionCount - a.mentionCount);

  // 7. Extracted quantitative targets & constraints directly verified from text
  const extractedTargets: ExtractedTarget[] = [];
  const addIfFound = (
    regex: RegExp,
    item: Omit<ExtractedTarget, 'sourceBatch'> & { fallbackBatch?: string }
  ) => {
    const foundBatch = batches.find((b) => regex.test(`${b.prompt} ${b.gate}`));
    if (foundBatch || regex.test(normalized)) {
      extractedTargets.push({
        id: item.id,
        metric: item.metric,
        value: item.value,
        context: item.context,
        category: item.category,
        sourceBatch: foundBatch ? foundBatch.code : item.fallbackBatch || 'Master',
      });
    }
  };

  addIfFound(/≤\s*15\s*KB/i, {
    id: 'sdk-size',
    metric: 'Core Website SDK Bundle Ceiling',
    value: '≤ 15 KB gzip',
    context: 'Measured gzipped payload target for lightweight tracking SDK across HTML/PHP pages',
    category: 'Performance',
  });
  addIfFound(/p95\s*≤\s*2\s*s/i, {
    id: 'dash-p95',
    metric: 'Dashboard Latency SLO (p95)',
    value: '≤ 2.0 s',
    context: 'Measured under baseline load of 20 concurrent dashboard users with indexed rollups',
    category: 'Performance',
  });
  addIfFound(/p95\s*≤\s*300\s*ms/i, {
    id: 'ingest-p95',
    metric: 'Event Ingestion Latency SLO (p95)',
    value: '≤ 300 ms',
    context: 'Measured at /api/v1/events/ingest under sustained 50 events/sec baseline throughput',
    category: 'Performance',
  });
  addIfFound(/20 concurrent dashboard users/i, {
    id: 'concurrency',
    metric: 'Benchmark Concurrency Baseline',
    value: '20 users · 50 ev/s',
    context: 'Representative fixture benchmark load required before release hardening sign-off',
    category: 'Performance',
  });
  addIfFound(/Asia\/Kolkata/i, {
    id: 'timezone',
    metric: 'Default Display Timezone',
    value: 'Asia/Kolkata (UTC stored)',
    context: 'All timestamps persisted in UTC and projected to project timezone in UI and reports',
    category: 'Architecture',
  });
  addIfFound(/CSV,\s*XLSX,\s*PDF\s*and\s*JSON/i, {
    id: 'exports',
    metric: 'Supported Export Formats',
    value: '4 formats (CSV, XLSX, PDF, JSON)',
    context: 'Streaming CSV, formula-safe typed XLSX, paginated PDF, and schema-versioned JSON',
    category: 'Scope',
  });
  addIfFound(/Pass,\s*Fail,\s*Partial,\s*Blocked,\s*Not tested/i, {
    id: 'evidence-states',
    metric: 'Test Evidence State Taxonomy',
    value: '5 explicit states',
    context: 'Pass, Fail, Partial, Blocked, Not tested — prevents false passes on blocked frames',
    category: 'Scope',
  });
  addIfFound(/owner\/admin,\s*analyst,\s*developer\/tester\s*and\s*read-only/i, {
    id: 'rbac-roles',
    metric: 'Workspace RBAC Roles',
    value: '4 scoped roles',
    context: 'Owner/Admin (MFA enforced in prod), Analyst, Developer/Tester, Read-only',
    category: 'Security',
  });
  addIfFound(/Google Search,\s*Facebook,\s*Instagram,\s*LinkedIn,\s*Bing,\s*display\s*and\s*email/i, {
    id: 'ad-presets',
    metric: 'Demo Lab Ad Platform Presets',
    value: '7 clickable channels',
    context: 'Google Search, Facebook, Instagram, LinkedIn, Bing, Display, Email with synthetic UTMs',
    category: 'Scope',
  });
  addIfFound(/\/api\/v1\/events\/ingest/i, {
    id: 'api-contract',
    metric: 'Versioned API & Ingestion Contract',
    value: '/api/v1 & /events/ingest',
    context: 'Public browser ingestion IDs separated from auth secrets; idempotent event batching',
    category: 'Architecture',
  });

  // 8. Tech Stack & Adoption Policy
  const countGlobal = (re: RegExp) => (normalized.match(re) || []).length;
  const techStack: TechStackItem[] = [
    {
      name: 'PHP / Laravel & Blade',
      role: 'Standalone self-hosted application server, auth policies, URL engine & admin shell',
      adoption: 'Core Required',
      policy: 'Standalone application (explicitly not a WordPress plugin); Apache & VPS profiles',
      mentions: countGlobal(/\b(php|laravel|blade|composer)\b/gi),
    },
    {
      name: 'MySQL / InnoDB',
      role: 'Transactional primary store, indexed event ingestion tables, daily/hourly rollups',
      adoption: 'Core Required',
      policy: 'Reversible migrations, least-privilege DB credentials, backup/restore rehearsal',
      mentions: countGlobal(/\b(mysql|innodb|migration)\b/gi),
    },
    {
      name: 'TypeScript / Modular JS + Vite',
      role: 'Dual-parity UTM transfer engine, ≤15 KB gzip website SDK & interactive admin UI',
      adoption: 'Core Required',
      policy: 'Must semantically match PHP UTM engine across shared test fixtures',
      mentions: countGlobal(/\b(typescript|javascript|\bjs\b|vite|sdk)\b/gi),
    },
    {
      name: 'Node.js / Playwright Worker',
      role: 'Isolated headless browser runner for live two-origin iframe & redirect verification',
      adoption: 'Optional Worker',
      policy: 'Independently deployable; strict SSRF/egress rules; UI degrades to manual DevTools if absent',
      mentions: countGlobal(/\b(playwright|node\.?js|browser worker|worker)\b/gi),
    },
    {
      name: 'OpenAI-Compatible AI Gateway',
      role: 'Server-side encrypted provider adapter for read-only UTM & test evidence diagnosis',
      adoption: 'Optional Worker',
      policy: 'Admin-supplied credentials, masked keys, prompt-injection boundaries; core app works offline',
      mentions: countGlobal(/\b(openai|ai assistant|ai provider|provider adapter)\b/gi),
    },
    {
      name: 'Redis & Rust',
      role: 'Queue/cache acceleration or compute offloading',
      adoption: 'Conditional Only',
      policy: 'Prohibited unless profiling and documented load benchmarks prove a measured bottleneck',
      mentions: countGlobal(/\b(redis|rust)\b/gi),
    },
  ];

  // 9. Release Checklist
  const checklistSection = sections.find((s) => /^release checklist/i.test(s.heading));
  const checklist: ChecklistItem[] = [];
  if (checklistSection) {
    const checkLines = checklistSection.body
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^-\s+\[[ xX]\]/.test(l));

    checkLines.forEach((line, index) => {
      const checked = /^-\s+\[[xX]\]/.test(line);
      const text = line.replace(/^-\s+\[[ xX]\]\s*/, '').trim();
      checklist.push({
        id: `check-${index + 1}`,
        index: index + 1,
        text,
        defaultChecked: checked,
        relatedBatches: findRelatedBatchesForChecklist(text, batches),
        domain: inferDomainForText(text),
      });
    });
  }

  // 10. Totals & Aggregates
  const totalPromptWords = batches.reduce((acc, b) => acc + b.promptWords, 0);
  const totalGateWords = batches.reduce((acc, b) => acc + b.gateWords, 0);
  const totalWords = countWords(normalized);
  const avgWordsPerBatch = batches.length
    ? Math.round(batches.reduce((acc, b) => acc + b.totalWords, 0) / batches.length)
    : 0;
  const avgGateRatioPct = batches.length
    ? Math.round(batches.reduce((acc, b) => acc + b.gateRatioPct, 0) / batches.length)
    : 0;

  const domainTotals: Record<DomainKey, number> = {
    security: 0,
    utmSdk: 0,
    analytics: 0,
    testing: 0,
    integrations: 0,
    operations: 0,
  };
  for (const b of batches) {
    for (const cfg of DOMAIN_CONFIGS) {
      domainTotals[cfg.key] += b.domainCounts[cfg.key];
    }
  }

  const explicitDeps = dependencies.filter((d) => d.type === 'explicit');

  // 11. Computed Analytical Insights (strictly derived from real parsed data)
  const insights: ComputedInsight[] = [];

  if (batches.length > 0) {
    const largestBatch = [...batches].sort((a, b) => b.totalWords - a.totalWords)[0];
    const ratioToAvg = avgWordsPerBatch > 0 ? (largestBatch.totalWords / avgWordsPerBatch).toFixed(1) : '1.0';
    insights.push({
      id: 'heaviest-batch',
      category: 'Scope Concentration',
      headline: `${largestBatch.code} carries the largest specification weight`,
      detail: `${largestBatch.title} spans ${largestBatch.totalWords} words (${ratioToAvg}x the ${avgWordsPerBatch}-word batch average), making it the primary complexity peak to budget extra QA time for.`,
      metricLabel: 'Word Count',
      metricValue: `${largestBatch.totalWords} words`,
      relatedBatch: largestBatch.id,
    });

    const highestSecBatch = [...batches].sort(
      (a, b) => b.domainCounts.security - a.domainCounts.security
    )[0];
    const secBatchesCount = batches.filter((b) => b.domainCounts.security > 0).length;
    insights.push({
      id: 'security-pervasiveness',
      category: 'Security Posture',
      headline: `Security requirements span ${secBatchesCount} of ${batches.length} batches`,
      detail: `Consistent with Master Rule #1, security is embedded from Batch 01 onward rather than deferred. ${highestSecBatch.code} (${highestSecBatch.title}) has the highest concentration with ${highestSecBatch.domainCounts.security} security control references.`,
      metricLabel: 'Coverage',
      metricValue: `${Math.round((secBatchesCount / batches.length) * 100)}% of batches`,
      relatedBatch: highestSecBatch.id,
    });

    const highestGateBatch = [...batches].sort((a, b) => b.gateRatioPct - a.gateRatioPct)[0];
    insights.push({
      id: 'gate-rigor',
      category: 'Verification Rigor',
      headline: `Acceptance gates average ${avgGateRatioPct}% of every batch spec`,
      detail: `${highestGateBatch.code} devotes ${highestGateBatch.gateRatioPct}% of its text (${highestGateBatch.gateWords} of ${highestGateBatch.totalWords} words) to verifiable pass/fail gate criteria rather than feature prose.`,
      metricLabel: 'Peak Gate Share',
      metricValue: `${highestGateBatch.gateRatioPct}% (${highestGateBatch.code})`,
      relatedBatch: highestGateBatch.id,
    });

    const mostReferencedTarget = (() => {
      const counts = new Map<string, number>();
      for (const dep of explicitDeps) {
        counts.set(dep.to, (counts.get(dep.to) || 0) + 1);
      }
      let topId = '';
      let topCount = 0;
      for (const [k, v] of counts.entries()) {
        if (v > topCount) {
          topCount = v;
          topId = k;
        }
      }
      return { topId, topCount };
    })();

    if (mostReferencedTarget.topId) {
      const targetObj = batches.find((b) => b.id === mostReferencedTarget.topId);
      insights.push({
        id: 'handoff-hotspot',
        category: 'Cross-Batch Coupling',
        headline: `Batch ${mostReferencedTarget.topId} is the top downstream reconciliation hub`,
        detail: `${explicitDeps.length} explicit cross-batch contracts appear in the prompt text. Batch ${mostReferencedTarget.topId} (${targetObj?.title || ''}) is explicitly referenced by ${mostReferencedTarget.topCount} upstream batches for deferred reporting and export reconciliation.`,
        metricLabel: 'Explicit Links',
        metricValue: `${explicitDeps.length} contracts`,
        relatedBatch: mostReferencedTarget.topId,
      });
    }
  }

  return {
    metadata,
    howToUse,
    masterPromptIntro,
    masterRules,
    batches,
    dependencies,
    securityMatrix,
    extractedTargets,
    checklist,
    insights,
    techStack,
    totals: {
      totalBatches: batches.length,
      totalWords,
      totalPromptWords,
      totalGateWords,
      avgWordsPerBatch,
      avgGateRatioPct,
      totalRules: masterRules.length,
      totalChecklistItems: checklist.length,
      explicitCrossRefs: explicitDeps.length,
      totalSecurityMentions: domainTotals.security,
      domainTotals,
    },
    rawMarkdown,
  };
}
