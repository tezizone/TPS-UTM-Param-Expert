export interface HelpWorkflowStep {
  id: string;
  number: string;
  title: string;
  targetNav: string;
  targetLabel: string;
  roles: string;
  summary: string;
  steps: string[];
  sampleInput: string;
  sampleOutcome: string;
}

export interface UtmPlaygroundSample {
  id: string;
  title: string;
  description: string;
  landingUrl: string;
  iframeSrc: string;
  approvedOrigins: string;
  customAllowlistKeys: string;
  expectedNote: string;
}

export type KbCategory =
  | 'all'
  | 'utm_samples'
  | 'sdk_consent'
  | 'domains_csv'
  | 'webhooks_iframes'
  | 'troubleshooting';

export interface KbArticle {
  id: string;
  category: Exclude<KbCategory, 'all'>;
  categoryLabel: string;
  title: string;
  summary: string;
  whenToUse: string;
  languageLabel: string;
  codeSample: string;
  notes: string[];
}

export interface ErrorReferenceRow {
  code: string;
  httpStatus: string;
  cause: string;
  resolution: string;
}

export const HELP_WORKFLOW_STEPS: readonly HelpWorkflowStep[] = [
  {
    id: 'setup-security',
    number: '01',
    title: 'Configure Workspace Timezone, SMTP & Multi-Factor Verification',
    targetNav: 'settings',
    targetLabel: 'Open Settings',
    roles: 'Workspace Owner / Admin',
    summary:
      'Set your workspace reporting timezone (all events are stored in UTC and displayed in your chosen IANA timezone) and configure SMTP plus optional 2-step verification.',
    steps: [
      'Open Settings -> Workspace & Security Settings and select your timezone (default Asia/Kolkata).',
      'Multi-Factor Verification starts disabled by default in the backend; toggle it on when ready and choose allowed methods (Authenticator TOTP, Email, Phone/SMS, Recovery Codes).',
      'Open Settings -> Configure SMTP to add Gmail, Outlook, Amazon SES, SendGrid, Mailgun, Postmark, or Custom SMTP with AES-256-GCM encrypted credentials.',
    ],
    sampleInput: 'Timezone: America/New_York · SMTP Preset: sendgrid (port 587 TLS)',
    sampleOutcome: 'All Analytics, Reports, and 2-Step Verification emails render and dispatch cleanly.',
  },
  {
    id: 'projects-domains',
    number: '02',
    title: 'Create a Project, Verify Domains & Register Iframe Targets',
    targetNav: 'projects',
    targetLabel: 'Open Projects',
    roles: 'Owner / Admin · Developer / Tester',
    summary:
      'Define your primary landing URL, verify domain ownership via DNS TXT or HTTPS file proof, and lock approved iframe destination origins.',
    steps: [
      'Create a project in Projects, choosing whether tracking requires explicit visitor consent.',
      'Register both your landing domain and iframe form domain under Verified Domains and complete DNS TXT or .well-known file verification.',
      'Add an Iframe Target specifying DOM element ID (e.g. leadFrame), original SRC, and approved destination origins.',
    ],
    sampleInput: 'DOM ID: leadFrame · Origin: https://forms.example · Consent Required: true',
    sampleOutcome: 'Generates public_ingest_key and enables deterministic UTM rules for the project.',
  },
  {
    id: 'campaigns-redirects',
    number: '03',
    title: 'Build Campaign URLs, QR Codes & Managed Redirects',
    targetNav: 'campaigns',
    targetLabel: 'Open Campaigns',
    roles: 'Owner / Admin · Analyst · Developer',
    summary:
      'Generate normalized campaign links with Google, Meta, LinkedIn, Bing, Email, or Custom presets, bulk CSV import, QR codes, and open-redirect-safe short links.',
    steps: [
      'Select a platform preset and enter utm_source, utm_medium, and utm_campaign (plus optional utm_term and utm_content).',
      'Copy the generated URL or download the ISO/IEC 18004 SVG QR code for offline or print campaigns.',
      'Optionally attach a Managed Redirect (/r/<slug>); hits are counted separately from page views and validated against project allowlists.',
    ],
    sampleInput: 'Slug: /r/q4-search -> https://landing.example/offer?utm_source=google&utm_medium=cpc',
    sampleOutcome: '302 redirect merges allowlisted query parameters while blocking unapproved destinations.',
  },
  {
    id: 'sdk-install',
    number: '04',
    title: 'Install the Lightweight Tracking SDK (HTML or PHP)',
    targetNav: 'campaigns',
    targetLabel: 'Get SDK Snippet',
    roles: 'Developer / Tester · Owner / Admin',
    summary:
      'Embed the <15 KB gzipped tracking SDK on your landing pages using data-src on iframes so UTMs attach before the first frame request.',
    steps: [
      'Open Campaigns & UTM Builder -> Website Tracking SDK and select your project to copy the HTML or PHP snippet with Subresource Integrity hash.',
      'Use data-src instead of src on lazy iframes to avoid an unattributed initial iframe request.',
      'Hook your consent banner to window.TPSUtmSDK.setConsent(true) / setConsent(false) and call reinit() on SPA route transitions.',
    ],
    sampleInput: '<iframe id="leadFrame" data-src="https://forms.example/embed"></iframe>',
    sampleOutcome: 'SDK writes UTM parameters once, protects active forms from reloads, and batches telemetry.',
  },
  {
    id: 'utm-tester',
    number: '05',
    title: 'Simulate & Audit 5-Stage Evidence in UTM Tester',
    targetNav: 'utm_tester',
    targetLabel: 'Open UTM Tester',
    roles: 'All Workspace Members (Viewer read-only)',
    summary:
      'Test URL merges offline with zero production analytics impact and record 5-stage evidence from expected URL through final lead confirmation.',
    steps: [
      'Paste a landing URL and base iframe SRC into UTM Tester and run Offline Simulation.',
      'Review applied UTMs, skipped blank values, removed duplicate keys, preserved query params, and hash fragments.',
      'Follow the manual DevTools checklist to record observed iframe SRC, network request, readiness, and final lead evidence in Test History.',
    ],
    sampleInput: 'Landing: ?utm_source=google&utm_medium=cpc -> Base: https://forms.example/embed#step1',
    sampleOutcome: 'Produces isolated Test History JSON evidence (is_live_analytics = 0).',
  },
  {
    id: 'crm-webhooks',
    number: '06',
    title: 'Verify Real Conversions via postMessage & Signed CRM Webhooks',
    targetNav: 'integrations',
    targetLabel: 'Open Integrations',
    roles: 'Owner / Admin · Developer / Tester',
    summary:
      'Separate unconfirmed browser submit signals from confirmed destination CRM conversions using HMAC-SHA256 webhooks.',
    steps: [
      'Dispatch tps.iframe.v1 postMessage readiness/submit signals from the embedded form using your project correlation token.',
      'Create a CRM webhook in Integrations and store its one-time signing secret (tps_whsec_...) securely in your CRM/backend.',
      'Sign webhook JSON payloads with X-TPS-Timestamp, X-TPS-Delivery-Id, and X-TPS-Signature: sha256=<hmac>; raw lead PII is stripped by default.',
    ],
    sampleInput: 'HMAC-SHA256(`${timestamp}.${rawBody}`) -> POST /api/v1/integrations/webhooks/:id/receive',
    sampleOutcome: 'Reconciles verified_conversions directly in Analytics without storing raw customer emails.',
  },
  {
    id: 'analytics-reports',
    number: '07',
    title: 'Inspect 10-View Analytics & Export Formula-Safe Reports',
    targetNav: 'analytics',
    targetLabel: 'Open Analytics',
    roles: 'All Workspace Members',
    summary:
      'Track views, clicks, opens, iframe readiness, conversions, sources, campaigns, devices, and raw events with strict Live vs. Test traffic separation.',
    steps: [
      'Toggle between Live Traffic and Test Traffic in Analytics to confirm test traffic never touches live metrics.',
      'Check the Coverage & Unknowns panel to spot pages missing UTMs or iframe readiness gaps.',
      'Export reconciled CSV, XLSX, PDF, or JSON reports in Reports & Exports (spreadsheet formulas starting with =, +, -, @ are neutralized).',
    ],
    sampleInput: 'Range: Last 30 days · Mode: live · Format: XLSX / PDF',
    sampleOutcome: 'Expiring download links re-check workspace authorization on every download.',
  },
  {
    id: 'operations-ai',
    number: '08',
    title: 'Run Hardening Audits, Signed Backups & AI Attribution Diagnosis',
    targetNav: 'operations',
    targetLabel: 'Open Hardening & Updates',
    roles: 'Owner / Admin (AI accessible to all members)',
    summary:
      'Verify production configuration locks, rehearse isolated database restores, package releases, and diagnose tracking issues with AI Assistant.',
    steps: [
      'Run the live Security Hardening Audit under Hardening & Updates before maintenance or release.',
      'Create a signed .json.gz backup and run Rehearse Restore to verify schema integrity inside an isolated in-memory database.',
      'Use AI Assistant to inspect attribution health (works offline with built-in diagnostics even without an external API key).',
    ],
    sampleInput: 'Backup Scope: workspace -> Rehearse Restore -> Release Readiness Check',
    sampleOutcome: 'Zero foreign-key errors, redacted credentials, and verified SHA-256 package manifests.',
  },
];

export const UTM_PLAYGROUND_SAMPLES: readonly UtmPlaygroundSample[] = [
  {
    id: 'standard-preserve',
    title: 'Standard Google Ads + Preserved Query & Hash',
    description: 'Transfers UTMs + gclid while keeping unrelated form parameters and #step1 intact.',
    landingUrl:
      'https://landing.example.com/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch&gclid=Cj0KCQiA123',
    iframeSrc: 'https://forms.example.com/embed?form=demo&locale=en#step1',
    approvedOrigins: 'https://forms.example.com',
    customAllowlistKeys: '',
    expectedNote: 'Status: transformed · Keeps form=demo, locale=en, and #step1.',
  },
  {
    id: 'duplicate-blank',
    title: 'First Non-Empty Wins & Blank/Duplicate Cleanup',
    description: 'Skips blank utm_source=, takes the first non-empty value, and strips older iframe UTMs.',
    landingUrl:
      'https://landing.example.com/demo?utm_source=&utm_source=meta&utm_source=meta_second&utm_medium=paid_social',
    iframeSrc: 'https://forms.example.com/embed?utm_source=legacy_tag&product=suite',
    approvedOrigins: 'https://forms.example.com',
    customAllowlistKeys: '',
    expectedNote: 'Status: transformed · utm_source resolves to meta; legacy_tag is replaced.',
  },
  {
    id: 'signed-url',
    title: 'Signed Destination URL Protection',
    description: 'Leaves URLs with signature tokens (x-amz-signature, hmac, sig) completely untouched.',
    landingUrl: 'https://landing.example.com/offer?utm_source=linkedin&utm_medium=sponsored',
    iframeSrc: 'https://forms.example.com/download?x-amz-signature=9f8e7d6c5b&expires=1799999999',
    approvedOrigins: 'https://forms.example.com',
    customAllowlistKeys: '',
    expectedNote: 'Status: skipped_signed_url · Preserves cryptographic signature validity.',
  },
  {
    id: 'origin-block',
    title: 'Unapproved Iframe Origin Rejection',
    description: 'Blocks UTM injection when the iframe destination host is not on the approved origins list.',
    landingUrl: 'https://landing.example.com/offer?utm_source=google&utm_medium=cpc',
    iframeSrc: 'https://untrusted-third-party.invalid/widget',
    approvedOrigins: 'https://forms.example.com',
    customAllowlistKeys: '',
    expectedNote: 'Status: rejected_origin_not_approved · Prevents leaking attribution to unverified hosts.',
  },
  {
    id: 'custom-allowlist',
    title: 'Custom Allowlist + Click IDs',
    description: 'Forwards approved custom partner keys alongside standard UTMs and li_fat_id.',
    landingUrl:
      'https://landing.example.com/webinar?utm_source=linkedin&utm_campaign=exec_b2b&li_fat_id=li_8821&partner_id=eu_west&ignored_key=dropme',
    iframeSrc: 'https://forms.example.com/register',
    approvedOrigins: 'https://forms.example.com',
    customAllowlistKeys: 'partner_id',
    expectedNote: 'Status: transformed · Forwards partner_id & li_fat_id while ignoring ignored_key.',
  },
];

export const KB_ARTICLES: readonly KbArticle[] = [
  {
    id: 'kb-html-sdk',
    category: 'sdk_consent',
    categoryLabel: 'SDK & Consent',
    title: 'HTML Landing Page + Consent-Aware Lazy Iframe Snippet',
    summary:
      'Prevents an unattributed initial iframe request by pairing data-src with window.TPSUtmSDK.init and CMP consent hooks.',
    whenToUse: 'Use on marketing landing pages, WordPress custom HTML blocks, or static sites.',
    languageLabel: 'HTML / JavaScript',
    codeSample: `<iframe
  id="leadFrame"
  data-src="https://forms.example.com/embed?form=demo#top"
  width="100%"
  height="540"
  loading="lazy"
  title="Lead Capture Form"
></iframe>

<script
  src="https://your-tracker-host/sdk/v1/tps-utm.min.js"
  integrity="sha256-<COPY_FROM_CAMPAIGNS_SDK_TAB>"
  crossorigin="anonymous"
  defer
></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (!window.TPSUtmSDK) return;
    var sdk = window.TPSUtmSDK.init({
      projectKey: 'pk_live_replace_with_project_key',
      consentRequired: true,
      consentGranted: false,
      iframes: [
        {
          id: 'leadFrame',
          originalSrc: 'https://forms.example.com/embed?form=demo#top',
          approvedOrigins: ['https://forms.example.com']
        }
      ],
      persistence: { enabled: true, firstTouchTtlDays: 30, lastTouchTtlDays: 30 },
      observer: { enabled: true, maxMutations: 50, timeoutMs: 15000 },
      telemetry: {
        enabled: true,
        collectorUrl: 'https://your-tracker-host/api/v1/events/ingest',
        batchSize: 10
      }
    });

    // When CMP grants consent: sdk.setConsent(true);
    // When visitor revokes consent (clears persisted touches): sdk.setConsent(false);
    // On SPA client-side route change: sdk.reinit();
  });
</script>`,
    notes: [
      'Zero telemetry or localStorage/sessionStorage touch writes happen while consentRequired is true and consentGranted is false.',
      'Active forms (document.activeElement === iframe or data-tps-form-active="true") are never reloaded mid-typing.',
    ],
  },
  {
    id: 'kb-php-sdk',
    category: 'sdk_consent',
    categoryLabel: 'SDK & Consent',
    title: 'PHP / Laravel Blade Safe Config Serialization',
    summary:
      'Safely escapes iframe attributes and encodes SDK JSON with JSON_HEX_TAG | JSON_HEX_AMP to prevent XSS.',
    whenToUse: 'Use on PHP 8.3+ landing pages, Laravel Blade templates, or Apache/LAMP sites.',
    languageLabel: 'PHP',
    codeSample: `<?php
$tpsSdkConfig = [
  'projectKey' => 'pk_live_replace_with_project_key',
  'consentRequired' => true,
  'consentGranted' => false,
  'iframes' => [
    [
      'id' => 'leadFrame',
      'originalSrc' => 'https://forms.example.com/embed',
      'approvedOrigins' => ['https://forms.example.com'],
    ],
  ],
  'persistence' => ['enabled' => true, 'firstTouchTtlDays' => 30, 'lastTouchTtlDays' => 30],
  'telemetry' => [
    'enabled' => true,
    'collectorUrl' => 'https://your-tracker-host/api/v1/events/ingest',
    'batchSize' => 10,
  ],
];
?>
<iframe
  id="leadFrame"
  data-src="<?= htmlspecialchars('https://forms.example.com/embed', ENT_QUOTES, 'UTF-8') ?>"
  loading="lazy"
></iframe>
<script src="https://your-tracker-host/sdk/v1/tps-utm.min.js" crossorigin="anonymous" defer></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (window.TPSUtmSDK) {
      window.TPSUtmSDK.init(<?= json_encode($tpsSdkConfig, JSON_HEX_TAG | JSON_HEX_AMP) ?>);
    }
  });
</script>`,
    notes: [
      'Always serve over HTTPS and verify your landing page origin is added to Project -> Verified Domains so CORS accepts ingest requests.',
    ],
  },
  {
    id: 'kb-domain-verify',
    category: 'domains_csv',
    categoryLabel: 'Domains & CSV',
    title: 'Domain Ownership Verification (DNS TXT & .well-known File)',
    summary:
      'Evidence-based verification unlocks telemetry origin allowlists, live worker tests, and managed redirects.',
    whenToUse: 'Required whenever onboarding a new landing host or embedded form origin.',
    languageLabel: 'DNS / HTTP',
    codeSample: `# Option A — DNS TXT Record
Host / Name: _tps-utm-verify.landing.example.com
Type:        TXT
Value:       <verification_token_copied_from_project_domains>

# Option B — HTTPS Well-Known Verification File
URL:         https://landing.example.com/.well-known/tps-utm-verify.txt
Content-Type: text/plain
Body:
<verification_token_copied_from_project_domains>`,
    notes: [
      'Domain verification blocks private/loopback IP resolution (SSRF protection) and redirects.',
      'Verification status remains pending until DNS or HTTPS proof is actually observed.',
    ],
  },
  {
    id: 'kb-bulk-csv',
    category: 'domains_csv',
    categoryLabel: 'Domains & CSV',
    title: 'Bulk Campaign CSV Import Template (Formula-Safe)',
    summary:
      'Import multiple Google, Meta, LinkedIn, Bing, or Email campaigns in one previewed batch.',
    whenToUse: 'Use in Campaigns & UTM Builder -> Bulk CSV Import when launching multi-channel campaigns.',
    languageLabel: 'CSV',
    codeSample: `name,platform_preset,destination_url,utm_source,utm_medium,utm_campaign,utm_term,utm_content
Q4 Brand Search,google,https://landing.example.com/offer,google,cpc,q4_brand_search,utm tracking,hero_cta
Retargeting Carousel,meta,https://landing.example.com/offer,facebook,paid_social,q4_retargeting,,carousel_v2
Executive Webinar,linkedin,https://landing.example.com/webinar,linkedin,sponsored,exec_webinar_dec,b2b_ops,inmail_a
December Newsletter,email,https://landing.example.com/offer,newsletter,email,dec_digest,,footer_link`,
    notes: [
      'Destination URLs must match a verified/approved project domain or preview validation will flag the row.',
      'Cells beginning with =, +, -, or @ are automatically escaped in all CSV/XLSX exports.',
    ],
  },
  {
    id: 'kb-postmessage',
    category: 'webhooks_iframes',
    categoryLabel: 'Webhooks & Iframes',
    title: 'Iframe postMessage Readiness & Form-Submit Contract (tps.iframe.v1)',
    summary:
      'Confirms true iframe form readiness (`iframe_ready`) without confusing raw HTTP 200 load with working scripts.',
    whenToUse: 'Embed inside your cross-origin form page when you control the form HTML/JS.',
    languageLabel: 'JavaScript',
    codeSample: `// Inside https://forms.example.com/embed
window.parent.postMessage(
  {
    contract: 'tps.iframe.v1',
    type: 'tps_iframe_ready', // or 'tps_form_submit_client'
    correlation_token: '<CORRELATION_TOKEN_FROM_POSTMESSAGE_API>',
    iframe_dom_id: 'leadFrame',
    utm_source: new URLSearchParams(window.location.search).get('utm_source') || '',
    utm_medium: new URLSearchParams(window.location.search).get('utm_medium') || '',
    utm_campaign: new URLSearchParams(window.location.search).get('utm_campaign') || ''
  },
  'https://landing.example.com'
);`,
    notes: [
      'Client-side tps_form_submit_client events are recorded as unconfirmed_client_only until corroborated by a signed CRM webhook or confirmed manual evidence.',
    ],
  },
  {
    id: 'kb-crm-webhook',
    category: 'webhooks_iframes',
    categoryLabel: 'Webhooks & Iframes',
    title: 'Signed CRM Conversion Webhook (HMAC-SHA256 + Replay Protection)',
    summary:
      'Records verified conversions reconciled in Analytics while rejecting expired timestamps, forged signatures, and duplicate deliveries.',
    whenToUse: 'Call from HubSpot middleware, Salesforce Apex/Flow, Zapier/Make, or custom PHP/Node backends.',
    languageLabel: 'Node.js',
    codeSample: `import crypto from 'node:crypto';

const signingSecret = process.env.TPS_WEBHOOK_SECRET; // prefix: tps_whsec_...
const receiveUrl =
  'https://your-tracker-host/api/v1/integrations/webhooks/<webhookPublicId>/receive';

const timestamp = String(Math.floor(Date.now() / 1000));
const deliveryId = 'deliv_' + crypto.randomUUID();
const rawBody = JSON.stringify({
  lead_id: 'CRM-90421',
  session_id: 'sess_captured_by_sdk',
  traffic_mode: 'live',
  utm_source: 'google',
  utm_medium: 'cpc',
  utm_campaign: 'q4_brand_search',
  gclid: 'Cj0KCQiA123',
  occurred_at: new Date().toISOString()
});

const signatureHex = crypto
  .createHmac('sha256', signingSecret)
  .update(timestamp + '.' + rawBody)
  .digest('hex');

const res = await fetch(receiveUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-TPS-Timestamp': timestamp,
    'X-TPS-Delivery-Id': deliveryId,
    'X-TPS-Signature': 'sha256=' + signatureHex
  },
  body: rawBody
});`,
    notes: [
      'Timestamps outside ±300 seconds are rejected to stop replay attacks.',
      'By default, email/phone/name fields in incoming CRM payloads are automatically stripped to [PII_STRIPPED].',
    ],
  },
  {
    id: 'kb-csp-worker',
    category: 'troubleshooting',
    categoryLabel: 'Troubleshooting',
    title: 'Diagnosing Blocked Iframes (CSP frame-ancestors & X-Frame-Options)',
    summary:
      'Explains why an embedded form refuses to render inside a landing page or fails readiness checks.',
    whenToUse: 'Use when an iframe stays blank in browser DevTools or reports Blocked status.',
    languageLabel: 'HTTP Headers',
    codeSample: `# Problematic form response header (blocks cross-origin framing):
X-Frame-Options: SAMEORIGIN
Content-Security-Policy: frame-ancestors 'self'

# Fix on the form origin (allowlist ONLY your verified landing origin):
Content-Security-Policy: frame-ancestors 'self' https://landing.example.com`,
    notes: [
      'Never set frame-ancestors *; always restrict framing strictly to verified landing page origins.',
      'Do not rely on HTTP 200 status alone—always verify iframe readiness via tps.iframe.v1 or manual DevTools check.',
    ],
  },
];

export const ERROR_REFERENCE_ROWS: readonly ErrorReferenceRow[] = [
  {
    code: 'INSTALLER_LOCKED',
    httpStatus: '403',
    cause: 'First-run setup was already completed once.',
    resolution: 'Sign in at /admin/login or run npx tsx scripts/reset-password.ts <user> on the host.',
  },
  {
    code: 'DEMO_SANDBOX_RESTRICTED',
    httpStatus: '403',
    cause: 'Signed in as the isolated Demo sandbox profile.',
    resolution: 'Sign in with a real workspace owner account to manage SMTP, AI keys, or release packages.',
  },
  {
    code: 'TARGET_NOT_AUTHORIZED',
    httpStatus: '403',
    cause: 'Destination domain is missing from Project -> Verified Domains or private-IP SSRF guard triggered.',
    resolution: 'Verify domain ownership via DNS TXT / .well-known before launching live tests or redirects.',
  },
  {
    code: 'WORKER_UNAVAILABLE',
    httpStatus: '503',
    cause: 'Optional isolated Playwright/Chromium browser worker is disabled or offline.',
    resolution: 'Use Offline Simulation + Manual DevTools Evidence Recording in UTM Tester, or deploy worker/browser-worker.ts.',
  },
  {
    code: 'EXPORT_EXPIRED',
    httpStatus: '410',
    cause: 'Generated report download link passed its TTL.',
    resolution: 'Generate a fresh export in Reports & Exports.',
  },
  {
    code: 'SECURITY_CONFIG_ERROR',
    httpStatus: 'Startup Exit 1',
    cause: 'Unsafe non-production env flags enabled while APP_ENV=production.',
    resolution: 'Set DEMO_PROFILE_ENABLED=false, ALLOW_UNSIGNED_UPDATES=false, and clear WORKER_ALLOWED_TEST_ORIGINS.',
  },
];

export function buildDownloadableGuideMarkdown(): string {
  const lines: string[] = [
    '# TPS-UTM-Param Expert — Help & Knowledge Base (v1.0.0)',
    '',
    'Author: Tejinder Pal Singh (www.tezizone.in) · Spec Revision 1.1',
    '',
    '## Part 1: Step-by-Step How to Use',
    '',
  ];

  for (const step of HELP_WORKFLOW_STEPS) {
    lines.push(`### ${step.number}. ${step.title}`);
    lines.push(`- **Allowed Roles:** ${step.roles}`);
    lines.push(`- **Summary:** ${step.summary}`);
    for (const sub of step.steps) {
      lines.push(`  1. ${sub}`);
    }
    lines.push(`- **Sample Input:** \`${step.sampleInput}\``);
    lines.push(`- **Expected Outcome:** ${step.sampleOutcome}`);
    lines.push('');
  }

  lines.push('## Part 2: Code & Configuration Samples', '');
  for (const article of KB_ARTICLES) {
    lines.push(`### ${article.title} (${article.categoryLabel})`);
    lines.push(article.summary);
    lines.push('');
    lines.push('```' + article.languageLabel.toLowerCase());
    lines.push(article.codeSample);
    lines.push('```');
    for (const n of article.notes) {
      lines.push(`- ${n}`);
    }
    lines.push('');
  }

  lines.push('## Part 3: Error Reference', '');
  lines.push('| Code | Status | Cause | Resolution |');
  lines.push('|---|---|---|---|');
  for (const row of ERROR_REFERENCE_ROWS) {
    lines.push(`| ${row.code} | ${row.httpStatus} | ${row.cause} | ${row.resolution} |`);
  }
  lines.push('');

  return lines.join('\n');
}
