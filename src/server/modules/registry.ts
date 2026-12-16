export type ModuleAvailability =
  | 'foundation_ready'
  | 'active'
  | 'unavailable_until_batch';

export interface ModuleBoundary {
  id: string;
  name: string;
  targetBatch: string;
  availability: ModuleAvailability;
  apiPrefix: string;
  responsibilities: string;
  tenantScoped: boolean;
}

export const MODULE_BOUNDARIES: readonly ModuleBoundary[] = [
  {
    id: 'authentication',
    name: 'Authentication & Sessions',
    targetBatch: 'Batch 02',
    availability: 'active',
    apiPrefix: '/api/v1/auth',
    responsibilities:
      'First-run installer lock, credential login/logout, MFA enforcement for production owners/admins, session rotation, rate limiting, and non-production Demo/Demo sandbox isolation.',
    tenantScoped: false,
  },
  {
    id: 'workspaces',
    name: 'Workspaces & RBAC',
    targetBatch: 'Batch 02',
    availability: 'active',
    apiPrefix: '/api/v1/workspaces',
    responsibilities:
      'Multi-tenant workspace boundaries, owner/admin, analyst, developer/tester, and read-only memberships, authorization policies, and security audit logging.',
    tenantScoped: true,
  },
  {
    id: 'projects',
    name: 'Projects & Verified Domains',
    targetBatch: 'Batch 03',
    availability: 'active',
    apiPrefix: '/api/v1/projects',
    responsibilities:
      'Project CRUD, authorized domain inventory, DNS/file ownership verification evidence, iframe target definitions, and project timezone settings (default Asia/Kolkata).',
    tenantScoped: true,
  },
  {
    id: 'utm-engine',
    name: 'UTM Transfer Engine',
    targetBatch: 'Batch 03',
    availability: 'active',
    apiPrefix: '/api/v1/utm',
    responsibilities:
      'Deterministic URL parameter transformation with PHP/TypeScript parity, allowlisted click IDs, query/fragment preservation, signed URL mutation safety, and origin validation.',
    tenantScoped: true,
  },
  {
    id: 'campaigns',
    name: 'Campaign Manager & Redirects',
    targetBatch: 'Batch 04',
    availability: 'active',
    apiPrefix: '/api/v1/campaigns',
    responsibilities:
      'Campaign CRUD, platform presets, naming validation, bulk CSV import preview, URL/QR generation, and allowlisted managed redirects preventing open redirects.',
    tenantScoped: true,
  },
  {
    id: 'sdk',
    name: 'Website Tracking SDK',
    targetBatch: 'Batch 04',
    availability: 'active',
    apiPrefix: '/api/v1/sdk',
    responsibilities:
      'Versioned ≤15 KB gzip client SDK supporting iframe IDs, data-src, dynamic/lazy frames, bounded MutationObserver, SPA reinit, and consent-aware touch persistence.',
    tenantScoped: true,
  },
  {
    id: 'test-runner',
    name: 'UTM Tester & Browser Runner',
    targetBatch: 'Batch 05 / 06',
    availability: 'active',
    apiPrefix: '/api/v1/tests',
    responsibilities:
      'Batch 05 offline UTM simulation, 5-state evidence model, manual DevTools observations, and Batch 06 isolated Node/Playwright live browser worker with verified target authorization, strict SSRF/DNS-rebinding egress guard, redirect-loss & CSP/XFO detection, cancel/retry, and manual fallback.',
    tenantScoped: true,
  },
  {
    id: 'event-ingestion',
    name: 'Event Ingestion Pipeline',
    targetBatch: 'Batch 07',
    availability: 'active',
    apiPrefix: '/api/v1/events/ingest',
    responsibilities:
      'Origin-validated public telemetry collector, schema/timestamp/quota validation, idempotent deduplication, consent enforcement, and server-side test/live separation.',
    tenantScoped: true,
  },
  {
    id: 'analytics',
    name: 'Analytics & Rollups',
    targetBatch: 'Batch 07',
    availability: 'active',
    apiPrefix: '/api/v1/analytics',
    responsibilities:
      'Indexed session records, hourly/daily rollups, Views/Clicks/Opens/Iframes/Conversions reporting with explicit denominators, comparison windows, and test-traffic isolation.',
    tenantScoped: true,
  },
  {
    id: 'integrations',
    name: 'Form/CRM Integrations & Conversion Verification',
    targetBatch: 'Batch 08',
    availability: 'active',
    apiPrefix: '/api/v1/integrations',
    responsibilities:
      'Origin-checked postMessage contracts (tps.iframe.v1), HMAC-signed replay-protected CRM webhooks, conversion correlation chains, manual evidence uploads, integration health, and opt-in alerts.',
    tenantScoped: true,
  },
  {
    id: 'reports',
    name: 'Reports & Exports',
    targetBatch: 'Batch 09',
    availability: 'active',
    apiPrefix: '/api/v1/reports',
    responsibilities:
      'Saved report filters, streaming CSV with formula-injection protection, typed XLSX, paginated PDF, schema-versioned JSON, and expiring permission-checked downloads.',
    tenantScoped: true,
  },
  {
    id: 'ai',
    name: 'AI Provider Gateway & Assistant',
    targetBatch: 'Batch 10',
    availability: 'active',
    apiPrefix: '/api/v1/ai',
    responsibilities:
      'Server-side encrypted OpenAI-compatible provider adapter, masked keys, SSRF validation, read-only evidence diagnosis tools, prompt-injection boundaries, and offline resilience.',
    tenantScoped: true,
  },
  {
    id: 'operations',
    name: 'Operations, Hardening, Backups & Update Center',
    targetBatch: 'Batch 01 / 11 / 12',
    availability: 'active',
    apiPrefix: '/api/v1/operations',
    responsibilities:
      'Hardening verification suite, signed gzipped snapshot backups, isolated restore rehearsals, signed Update Center manifests with unsigned-remote-install blocking, and rollback rehearsals.',
    tenantScoped: false,
  },
] as const;
