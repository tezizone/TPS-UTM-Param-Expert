# GA4, GTM & External Form/CRM Verification Guide (Batch 08)

This guide defines the supported destination-side verification patterns in **TPS-UTM-Param Expert** without bypassing browser same-origin security or inflating unconfirmed client events into verified conversions.

---

## 1. Evidence Honesty Model (4-Stage Verification Chain)

| Stage | Signal Source | Recorded As | Counts Toward Verified Conversions? |
| :--- | :--- | :--- | :--- |
| 1. Parent URL Landing | SDK / Analytics Collector | `page_view` / `landing_open` + `conversion_correlations.parent_url` | No |
| 2. Iframe Request & Readiness | SDK `iframe_src_updated` + origin-checked `postMessage` (`iframe_ready`) | `analytics_events` + `conversion_correlations.iframe_ready_at` | No |
| 3. Client Form Submit | Origin-checked `postMessage` (`client_form_submit`) | `conversion_evidence` (`confirmation_status = 'unconfirmed_client_only'`) | **No** (strictly separated) |
| 4. Destination / CRM Record | HMAC-signed webhook **or** validated manual evidence (`confirmed`) | `conversion_evidence` (`confirmed`) + reconciled `analytics_events` (`conversion_verified`) | **Yes** |

When Stage 4 is absent, the correlation chain explicitly displays `client_submit_only_unconfirmed` or `missing_evidence` with the exact missing steps rather than a false pass.

---

## 2. Origin-Validated `postMessage` Contract (`tps.iframe.v1`)

1. Generate a project-scoped signed correlation token via `POST /api/v1/integrations/postmessage/correlation`.
2. Attach the SDK bridge on the parent landing page (`window.TPSUtmSDK.instance.attachPostMessageBridge(...)`), which verifies:
   - `event.origin` strictly equals the configured approved iframe origin.
   - `event.source === iframeElement.contentWindow`.
   - `event.data.schema === 'tps.iframe.v1'`.
3. The backend (`POST /api/v1/integrations/postmessage/events`) independently validates:
   - Parent `Origin` header against the project's verified domains / allowed origins (no wildcard `*` CORS).
   - Configured `iframe_dom_id` and `iframe_origin` against active `iframe_configs`.
   - HMAC signature of `correlation_token` bound to `(project_id, correlation_id)`.

---

## 3. Authenticated Signed CRM / Form Webhooks

### Required HTTP Headers
- `Content-Type: application/json`
- `X-TPS-Timestamp`: Unix epoch seconds (must be within `±300s` of server clock to block replay attacks)
- `X-TPS-Signature`: `sha256=<hex_hmac_sha256>` computed over `${X-TPS-Timestamp}.${rawRequestBody}` using the endpoint's one-time signing secret
- `X-TPS-Delivery-Id`: Unique idempotent delivery identifier per conversion event (duplicate IDs return HTTP `409 DUPLICATE_DELIVERY_ID`)

### Payload Privacy & Attribution Mapping
- Send attribution metadata (`correlation_id`, `lead_id`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, click IDs such as `gclid`/`fbclid`/`msclkid`/`wbraid`/`gbraid`, and `traffic_mode: "test" | "live"`).
- **Do not transmit raw lead PII** (`email`, `phone`, `name`, `address`). By default, TPS-UTM-Param Expert strips PII fields (`[PII_STRIPPED]`) and redacts tokens/secrets before persisting delivery diagnostics.
- Signing secrets are encrypted at rest with AES-256-GCM, masked in all reads, and rotatable via `POST /api/v1/integrations/webhooks/:id/rotate-secret`.

---

## 4. GA4 & Google Tag Manager (GTM) Verification Checklist

1. **Cross-Domain Measurement (GA4 Admin -> Data Streams -> Configure tag settings -> Configure your domains)**:
   - Include both the parent landing domain and any third-party form/booking domain where GA4 is installed so client IDs (`_gl`) and campaign parameters persist across navigation.
2. **Unwanted Referrals**:
   - Add the parent landing domain and payment/form gateway domains to GA4 **List unwanted referrals** so iframe conversions are not reset to `referral`.
3. **GTM Preview & GA4 DebugView**:
   - Load a test campaign URL with `utm_source`, `utm_medium`, `utm_campaign`, and a test click ID.
   - Confirm the parent `page_view` event carries the UTMs in GA4 DebugView.
   - Confirm the iframe URL receives the UTMs (via TPS-UTM-Param Expert SDK/Tester) and passes `correlation_id` into a hidden form field.
   - Verify the destination CRM record stores the UTMs and dispatches the signed webhook with `traffic_mode: "test"` so test conversions reconcile only under Analytics `Test` traffic mode.

---

## 5. External Providers Without Webhook APIs (Manual Evidence)

When a third-party booking/form tool cannot sign outbound webhooks:
1. Export or capture a redacted lead attribution record (JSON, CSV, plain text, PNG, or JPEG, `<= 512 KB`).
2. Upload under **Integrations -> Manual Evidence** (`POST /api/v1/integrations/evidence/manual`).
3. Executable files (HTML, SVG, JS, PHP) and spoofed image headers are automatically rejected; valid attachments receive a SHA-256 checksum.
4. Only records marked `confirmed` reconcile with Analytics verified conversions; records marked `missing_evidence` document gaps without inflating totals.
