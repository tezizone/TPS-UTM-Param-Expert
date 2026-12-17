# Help & Knowledge Base — TPS-UTM-Param Expert (`v1.0.0`)

**Author:** Tejinder Pal Singh (`www.tezizone.in`)  
**Specification Revision:** `1.1`  
**Audience:** Workspace Owners, Analysts, Developers/Testers, and Read-Only Stakeholders

---

## Part 1: How to Use TPS-UTM-Param Expert (Step-by-Step Guide)

### 01. First-Run Setup, Timezones & Multi-Factor Verification
1. Open `/setup` (or run `npx tsx scripts/install.ts`) on a fresh installation to create the initial `owner_admin` user and default workspace. Once completed, the installer permanently locks (`403 INSTALLER_LOCKED`).
2. Open **Settings -> Workspace & Security Settings** to pick any IANA world timezone (default `Asia/Kolkata` — timestamps are always stored in UTC and formatted in your workspace/project timezone).
3. **Multi-Factor Verification** is disabled by default in the backend (`MFA_VERIFICATION_ENABLED=false`). Workspace owners can enable or disable it globally in **Settings -> Workspace & Security Settings**, choose allowed verification channels (Authenticator TOTP, Email, Phone/SMS, Recovery Codes), and configure SMTP under **Settings -> Configure SMTP**.

### 02. Create a Project, Verify Domain Ownership & Add Iframe Targets
1. Go to **Projects** and create a project with your primary landing URL (e.g. `https://landing.example.com/offer`) and consent requirement (`consent_required`).
2. Copy the generated public `public_ingest_key` (public client identifier, never an admin secret).
3. Register both your **landing domain** and **embedded iframe destination domain** under **Verified Domains** using either:
   - **DNS TXT**: `_tps-utm-verify.<hostname>` = `<verification_token>`
   - **HTTPS Well-Known File**: `https://<hostname>/.well-known/tps-utm-verify.txt` containing `<verification_token>`
4. Add one or more **Iframe Targets** (DOM element ID such as `leadFrame`, `original_src`, and `approved_origins`).

### 03. Build Campaign URLs, QR Codes & Managed Redirects
1. Open **Campaigns & UTM Builder** and choose a preset (`google`, `meta`, `linkedin`, `bing`, `email`, or `custom`).
2. Fill `utm_source`, `utm_medium`, `utm_campaign`, optional `utm_term`/`utm_content`, and generate the normalized destination URL or scannable ISO/IEC 18004 QR code.
3. Optionally create a **Managed Redirect** (`/r/<slug>`): redirects are validated against the project's approved domains on both creation and every hit to prevent open redirects.

### 04. Install the Lightweight Tracking SDK (`<= 15 KB` gzip)
1. Copy the HTML or PHP snippet from **Campaigns & UTM Builder -> Website Tracking SDK** (served from `/sdk/v1/tps-utm.min.js` with Subresource Integrity hash).
2. Prefer `data-src` instead of `src` on initial iframe markup so the SDK appends approved UTMs before the iframe's first network request fires.
3. Never block active typing inside an iframe (`data-tps-form-active="true"` or focused frame protection prevents mid-form reloads).

### 05. Test Safely in UTM Tester (Offline Simulator & Optional Worker)
1. Open **UTM Tester** and run an **Offline Simulation** (zero network requests, excluded from live analytics via `is_live_analytics = 0`).
2. Inspect the detected-parameter breakdown, preserved unrelated query parameters, fragment preservation, and expected iframe SRC.
3. Follow the inline **Manual DevTools Steps** to log real observations across all 5 evidence stages (`expected_url`, `observed_iframe_src`, `iframe_network_request`, `iframe_readiness`, `final_lead_evidence`), or trigger an isolated Playwright worker job if a worker host is connected.

### 06. Connect Iframe `postMessage` & Signed CRM Webhooks
1. Inside the embedded form page, send `tps.iframe.v1` `postMessage` events (`tps_iframe_ready`, `tps_form_submit_client`) back to the verified parent origin using the project correlation token.
2. Remember: client-side form submits are marked `unconfirmed_client_only`. Real verified conversions come from **HMAC-SHA256 signed CRM/form webhooks** (`POST /api/v1/integrations/webhooks/:publicId/receive`) or verified manual evidence uploads.

### 07. Monitor Analytics & Export Formula-Safe Reports
1. Open **Analytics** to review **Overview, Views, Clicks, Opens, Iframes, Conversions, Sources, Campaigns, Devices, and Events**.
2. Switch between **Live Traffic** and **Test Traffic** at any time; test events never contaminate live KPIs.
3. Generate **CSV, XLSX, PDF, or JSON** reports in **Reports & Exports** (spreadsheet formula injection starting with `=`, `+`, `-`, `@` is automatically neutralized).

### 08. Security Hardening, Signed Backups & AI Diagnosis
1. Run the live audit in **Hardening & Updates**, export signed `.json.gz` backups with redacted secrets, and run **Rehearse Restore** before upgrades.
2. Use **AI Assistant** for read-only attribution diagnosis; if no external OpenAI-compatible key is configured, the built-in offline diagnostic analyzer answers using sanitized workspace evidence.

---

## Part 2: Knowledge Base & Working Samples

### Sample 1 — Deterministic UTM Transfer Examples
| Scenario | Landing URL | Base Iframe SRC | Result Status & Output |
|---|---|---|---|
| **Standard + Preserved Query & Hash** | `https://site.example/offer?utm_source=google&utm_medium=cpc&utm_campaign=q4_launch&gclid=Cj0K` | `https://forms.example/embed?form=demo#step1` | `transformed` -> `https://forms.example/embed?form=demo&utm_source=google&utm_medium=cpc&utm_campaign=q4_launch&gclid=Cj0K#step1` |
| **First Non-Empty Wins & Blank Skipped** | `https://site.example/offer?utm_source=&utm_source=meta&utm_source=meta_dup&utm_medium=paid` | `https://forms.example/embed?utm_source=old` | `transformed` -> `https://forms.example/embed?utm_source=meta&utm_medium=paid` (`removedDuplicateKeys`: `['utm_source']`, `skippedBlankKeys`: `['utm_source']`) |
| **Signed URL Protection** | `https://site.example/offer?utm_source=linkedin` | `https://forms.example/doc?x-amz-signature=abc123` | `skipped_signed_url` -> Base iframe SRC left completely unchanged |
| **Unapproved Origin Blocked** | `https://site.example/offer?utm_source=google` (approved: `https://forms.example`) | `https://untrusted.invalid/embed` | `rejected_origin_not_approved` -> Blocked safely |

### Sample 2 — HTML Landing Page + Consent-Aware SDK Snippet
```html
<!-- Lazy data-src prevents an early request before UTMs are attached -->
<iframe
  id="leadFrame"
  data-src="https://forms.example/embed?form=consultation#top"
  width="100%"
  height="540"
  loading="lazy"
  title="Consultation Form"
></iframe>

<script
  src="https://your-tracker-host/sdk/v1/tps-utm.min.js"
  integrity="sha256-<COPIED_FROM_PROJECT_SNIPPET>"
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
          originalSrc: 'https://forms.example/embed?form=consultation#top',
          approvedOrigins: ['https://forms.example']
        }
      ],
      persistence: { enabled: true, firstTouchTtlDays: 30, lastTouchTtlDays: 30 },
      observer: { enabled: true, maxMutations: 50, timeoutMs: 15000 },
      telemetry: { enabled: true, collectorUrl: 'https://your-tracker-host/api/v1/events/ingest', batchSize: 10 }
    });

    // Call when your CMP banner accepts:
    // sdk.setConsent(true);
    // Call when user revokes consent (clears persisted touches):
    // sdk.setConsent(false);
    // Call after client-side SPA route navigation:
    // sdk.reinit();
  });
</script>
```

### Sample 3 — PHP / Blade Partial Snippet
```php
<?php
$tpsSdkConfig = [
  'projectKey' => 'pk_live_replace_with_project_key',
  'consentRequired' => true,
  'consentGranted' => false,
  'iframes' => [[
    'id' => 'leadFrame',
    'originalSrc' => 'https://forms.example/embed',
    'approvedOrigins' => ['https://forms.example'],
  ]],
  'persistence' => ['enabled' => true, 'firstTouchTtlDays' => 30, 'lastTouchTtlDays' => 30],
  'telemetry' => ['enabled' => true, 'collectorUrl' => 'https://your-tracker-host/api/v1/events/ingest', 'batchSize' => 10],
];
?>
<iframe id="leadFrame" data-src="https://forms.example/embed" loading="lazy"></iframe>
<script src="https://your-tracker-host/sdk/v1/tps-utm.min.js" crossorigin="anonymous" defer></script>
<script>
  window.addEventListener('DOMContentLoaded', function () {
    if (window.TPSUtmSDK) window.TPSUtmSDK.init(<?= json_encode($tpsSdkConfig, JSON_HEX_TAG | JSON_HEX_AMP) ?>);
  });
</script>
```

### Sample 4 — Domain Ownership Verification Samples
- **DNS TXT Record:**
  - Name: `_tps-utm-verify.landing.example.com`
  - Type: `TXT`
  - Value: `<verification_token_from_project_detail>`
- **HTTPS Well-Known File (`https://landing.example.com/.well-known/tps-utm-verify.txt`):**
  ```text
  <verification_token_from_project_detail>
  ```

### Sample 5 — Bulk Campaign CSV Import Sample
```csv
name,platform_preset,destination_url,utm_source,utm_medium,utm_campaign,utm_term,utm_content
Q4 Brand Search,google,https://landing.example.com/offer,google,cpc,q4_brand_search,utm tracking,hero_cta
Retargeting Carousel,meta,https://landing.example.com/offer,facebook,paid_social,q4_retargeting,,carousel_v2
Executive Webinar Invite,linkedin,https://landing.example.com/webinar,linkedin,sponsored,exec_webinar_dec,b2b_ops,inmail_a
```

### Sample 6 — Iframe `postMessage` (`tps.iframe.v1`) Contract Sample
```javascript
// Executed inside the embedded form origin (https://forms.example)
window.parent.postMessage(
  {
    contract: 'tps.iframe.v1',
    type: 'tps_iframe_ready',
    correlation_token: '<CORRELATION_TOKEN_FROM_POSTMESSAGE_API>',
    iframe_dom_id: 'leadFrame',
    utm_source: 'google',
    utm_medium: 'cpc',
    utm_campaign: 'q4_brand_search'
  },
  'https://landing.example.com'
);
```

### Sample 7 — Signed CRM Webhook Request (Node.js HMAC-SHA256)
```javascript
import crypto from 'node:crypto';

const signingSecret = process.env.TPS_WEBHOOK_SECRET; // e.g. tps_whsec_...
const receiveUrl = 'https://your-tracker-host/api/v1/integrations/webhooks/<webhookPublicId>/receive';
const timestamp = String(Math.floor(Date.now() / 1000));
const deliveryId = `deliv_${crypto.randomUUID()}`;

const rawBody = JSON.stringify({
  lead_id: 'CRM-90421',
  session_id: 'sess_from_sdk_or_hidden_field',
  traffic_mode: 'live',
  utm_source: 'google',
  utm_medium: 'cpc',
  utm_campaign: 'q4_brand_search',
  gclid: 'Cj0KCQiA...',
  occurred_at: new Date().toISOString(),
});

const sigHex = crypto
  .createHmac('sha256', signingSecret)
  .update(`${timestamp}.${rawBody}`)
  .digest('hex');

await fetch(receiveUrl, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-TPS-Timestamp': timestamp,
    'X-TPS-Delivery-Id': deliveryId,
    'X-TPS-Signature': `sha256=${sigHex}`,
  },
  body: rawBody,
});
```

### Sample 8 — Common Error Codes & Resolution
| Code / Symptom | Meaning | Fix |
|---|---|---|
| `403 INSTALLER_LOCKED` | First-run setup already completed | Sign in via `/admin/login`; use `scripts/reset-password.ts` if locked out. |
| `403 DEMO_SANDBOX_RESTRICTED` | Signed in as `Demo` sandbox user | `Demo` cannot edit real SMTP, AI keys, webhooks, or release packages. Sign in with a real workspace owner. |
| `503 WORKER_UNAVAILABLE` | No Playwright Chromium worker host connected | Run **Offline Simulation** + **Manual DevTools Evidence Recording** in **UTM Tester**, or deploy `worker/browser-worker.ts` per `docs/WORKER_DEPLOYMENT.md`. |
| `410 EXPORT_EXPIRED` | Report download link past TTL | Regenerate the export in **Reports & Exports**. |
| `SECURITY_CONFIG_ERROR` | Unsafe env flag active with `APP_ENV=production` | Set `DEMO_PROFILE_ENABLED=false`, `ALLOW_UNSIGNED_UPDATES=false`, and clear `WORKER_ALLOWED_TEST_ORIGINS`. |
