import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { SafeRuntimeConfig } from '../config/env.ts';
import {
  decryptSecret,
  encryptSecret,
  generateSecureToken,
  getAppEncryptionKey,
  sha256Hex,
} from '../auth/crypto.ts';
import {
  ingestEventBatch,
  resolveProjectByPublicIdentifier,
  type TrafficMode,
} from '../analytics/ingestionService.ts';
import { redactSensitiveText, redactUrlForLogs } from '../worker/egressGuard.ts';

export const WEBHOOK_REPLAY_WINDOW_SECONDS = 300; // ±5 minutes strict replay protection
export const MAX_EVIDENCE_UPLOAD_BYTES = 512 * 1024; // 512 KB bounded non-executable uploads
export const POSTMESSAGE_SCHEMA_VERSION = 'tps.iframe.v1';

export type WebhookProviderType =
  | 'hubspot'
  | 'salesforce'
  | 'zoho'
  | 'form_provider'
  | 'webhook_generic';

export type ChainStatus =
  | 'confirmed_chain'
  | 'confirmed_crm_only'
  | 'client_submit_only_unconfirmed'
  | 'missing_evidence';

const VALID_PROVIDERS = new Set<WebhookProviderType>([
  'hubspot',
  'salesforce',
  'zoho',
  'form_provider',
  'webhook_generic',
]);

const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'ttclid', 'li_fat_id'];

const PII_FIELD_PATTERN =
  /^(email|e_mail|phone|mobile|tel|first_name|last_name|full_name|name|address|street|ssn|dob|password|credit_card|card_number|ip|ip_address)$/i;

const ALLOWED_EVIDENCE_MIMES: Record<string, string[]> = {
  'application/json': ['.json'],
  'text/csv': ['.csv'],
  'text/plain': ['.txt', '.log'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
};

function sanitizeShort(val: unknown, maxLen = 100): string {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/[\r\n\t]+/g, ' ').slice(0, maxLen);
}

export function getEncryptionKey(): Buffer {
  return getAppEncryptionKey(process.env.APP_KEY);
}

/**
 * Computes HMAC-SHA256 webhook signature over `${timestamp}.${rawBody}`.
 */
export function signWebhookPayload(
  secret: string,
  timestampSeconds: string | number,
  rawBody: string
): string {
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${String(timestampSeconds)}.${rawBody}`)
    .digest('hex');
  return `sha256=${mac}`;
}

export function verifyWebhookSignature(params: {
  secret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  nowMs?: number;
}): { ok: boolean; code?: 'MISSING_SIGNATURE' | 'REPLAY_EXPIRED' | 'INVALID_SIGNATURE'; message?: string } {
  const nowMs = params.nowMs ?? Date.now();
  const tsRaw = (params.timestampHeader || '').trim();
  const sigRaw = (params.signatureHeader || '').trim();

  if (!tsRaw || !sigRaw) {
    return {
      ok: false,
      code: 'MISSING_SIGNATURE',
      message: 'Both X-TPS-Timestamp and X-TPS-Signature headers are required.',
    };
  }

  let tsMs: number;
  if (/^\d{10,13}$/.test(tsRaw)) {
    const num = Number(tsRaw);
    tsMs = tsRaw.length <= 10 ? num * 1000 : num;
  } else {
    tsMs = Date.parse(tsRaw);
  }

  if (!Number.isFinite(tsMs)) {
    return {
      ok: false,
      code: 'REPLAY_EXPIRED',
      message: 'Invalid X-TPS-Timestamp header format.',
    };
  }

  const skewSec = Math.abs(nowMs - tsMs) / 1000;
  if (skewSec > WEBHOOK_REPLAY_WINDOW_SECONDS) {
    return {
      ok: false,
      code: 'REPLAY_EXPIRED',
      message: `Webhook timestamp outside ±${WEBHOOK_REPLAY_WINDOW_SECONDS}s replay protection window.`,
    };
  }

  const expected = signWebhookPayload(params.secret, tsRaw, params.rawBody);
  const a = Buffer.from(sigRaw, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return {
      ok: false,
      code: 'INVALID_SIGNATURE',
      message: 'Webhook HMAC signature verification failed.',
    };
  }

  return { ok: true };
}

/**
 * Signs a project-scoped correlation token so cross-project correlation tampering is blocked.
 */
export function signCorrelationToken(projectId: number, correlationId: string): string {
  const mac = crypto
    .createHmac('sha256', getEncryptionKey())
    .update(`corr:${projectId}:${correlationId}`)
    .digest('hex')
    .slice(0, 24);
  return `${correlationId}.${mac}`;
}

export function verifyCorrelationToken(
  projectId: number,
  token: string
): { valid: boolean; correlationId: string | null } {
  const trimmed = (token || '').trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 3) return { valid: false, correlationId: null };
  const correlationId = trimmed.slice(0, dot);
  const expected = signCorrelationToken(projectId, correlationId);
  const a = Buffer.from(trimmed, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, correlationId: null };
  }
  return { valid: true, correlationId };
}

/**
 * Strips raw lead PII from arbitrary webhook JSON payloads unless explicitly configured.
 * Always redacts sensitive tokens, passwords, and secrets.
 */
export function sanitizeIntegrationPayload(
  raw: Record<string, unknown>,
  storePiiExplicit: boolean
): { sanitized: Record<string, unknown>; piiRedacted: boolean } {
  const out: Record<string, unknown> = {};
  let strippedAnyPii = false;

  for (const [k, v] of Object.entries(raw)) {
    if (typeof k !== 'string' || k.length > 64) continue;
    const lower = k.toLowerCase();

    if (/secret|token|password|authorization|api_key|cookie/i.test(lower)) {
      out[k] = '[REDACTED]';
      strippedAnyPii = true;
      continue;
    }

    if (PII_FIELD_PATTERN.test(lower)) {
      if (!storePiiExplicit) {
        out[k] = '[PII_STRIPPED]';
        strippedAnyPii = true;
        continue;
      }
      // Even when explicitly enabled, store a masked/hashed summary rather than cleartext email/phone
      const strVal = String(v ?? '').trim();
      out[k] = strVal ? `masked_${sha256Hex(strVal).slice(0, 12)}` : '';
      strippedAnyPii = true;
      continue;
    }

    if (typeof v === 'string') {
      out[k] = redactSensitiveText(v).slice(0, 200);
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v;
    } else if (typeof v === 'object' && !Array.isArray(v)) {
      // Shallow 1-level nested attribution object (e.g. utms: { utm_source: ... })
      const nested: Record<string, string | number | boolean> = {};
      for (const [nk, nv] of Object.entries(v as Record<string, unknown>)) {
        if (PII_FIELD_PATTERN.test(nk) || /secret|token|password/i.test(nk)) {
          strippedAnyPii = true;
          continue;
        }
        if (typeof nv === 'string') nested[nk] = redactSensitiveText(nv).slice(0, 120);
        else if (typeof nv === 'number' || typeof nv === 'boolean') nested[nk] = nv;
      }
      out[k] = nested;
    }
  }

  return { sanitized: out, piiRedacted: strippedAnyPii || !storePiiExplicit };
}

export function extractAttributionFromPayload(raw: Record<string, unknown>): {
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmTerm: string;
  utmContent: string;
  clickIdType: string;
  clickIdValue: string;
} {
  const nested =
    raw.utms && typeof raw.utms === 'object' && !Array.isArray(raw.utms)
      ? (raw.utms as Record<string, unknown>)
      : raw.attribution && typeof raw.attribution === 'object' && !Array.isArray(raw.attribution)
        ? (raw.attribution as Record<string, unknown>)
        : {};

  const pick = (key: string): string =>
    sanitizeShort(raw[key] ?? nested[key] ?? '', 100);

  let clickIdType = sanitizeShort(raw.click_id_type ?? nested.click_id_type ?? '', 24).toLowerCase();
  let clickIdValue = sanitizeShort(raw.click_id_value ?? nested.click_id_value ?? '', 120);

  if (!clickIdType) {
    for (const cid of CLICK_ID_KEYS) {
      const val = sanitizeShort(raw[cid] ?? nested[cid] ?? '', 120);
      if (val) {
        clickIdType = cid;
        clickIdValue = val;
        break;
      }
    }
  }

  return {
    utmSource: pick('utm_source').toLowerCase(),
    utmMedium: pick('utm_medium').toLowerCase(),
    utmCampaign: pick('utm_campaign'),
    utmTerm: pick('utm_term'),
    utmContent: pick('utm_content'),
    clickIdType,
    clickIdValue,
  };
}

function computeChainStatus(row: {
  parent_url: string;
  iframe_dom_id: string;
  iframe_ready_at: string | null;
  iframe_request_at: string | null;
  client_submit_at: string | null;
  crm_confirmed_at: string | null;
}): ChainStatus {
  if (row.crm_confirmed_at) {
    const hasUpstream = Boolean(
      row.parent_url && (row.iframe_dom_id || row.iframe_request_at || row.iframe_ready_at)
    );
    return hasUpstream ? 'confirmed_chain' : 'confirmed_crm_only';
  }
  if (row.client_submit_at) {
    return 'client_submit_only_unconfirmed';
  }
  return 'missing_evidence';
}

export function createWebhookEndpoint(
  db: DatabaseSync,
  params: {
    workspaceId: number;
    projectId: number;
    name: string;
    providerType: string;
    defaultTrafficMode: TrafficMode;
    storePiiExplicit: boolean;
    createdBy: number;
    isDemoSandbox: boolean;
  }
) {
  const provider: WebhookProviderType = VALID_PROVIDERS.has(
    params.providerType as WebhookProviderType
  )
    ? (params.providerType as WebhookProviderType)
    : 'webhook_generic';

  const endpointKey = `whk_${generateSecureToken(12)}`;
  const rawSecret = `tps_whsec_${generateSecureToken(24)}`;
  const secretEnc = encryptSecret(rawSecret, getEncryptionKey());
  const secretPrefix = `${rawSecret.slice(0, 14)}••••`;
  const effectiveMode: TrafficMode = params.isDemoSandbox ? 'test' : params.defaultTrafficMode;
  const now = new Date().toISOString();

  const insert = db
    .prepare(
      `INSERT INTO integration_webhooks (
         workspace_id, project_id, endpoint_key, name, provider_type,
         secret_enc, secret_prefix, default_traffic_mode, store_pii_explicit,
         enabled, created_by, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .run(
      params.workspaceId,
      params.projectId,
      endpointKey,
      params.name.trim().slice(0, 80),
      provider,
      secretEnc,
      secretPrefix,
      effectiveMode,
      params.storePiiExplicit ? 1 : 0,
      params.createdBy,
      now,
      now
    );

  return {
    id: Number(insert.lastInsertRowid),
    workspace_id: params.workspaceId,
    project_id: params.projectId,
    endpoint_key: endpointKey,
    receive_path: `/api/v1/integrations/webhooks/${endpointKey}/receive`,
    name: params.name.trim().slice(0, 80),
    provider_type: provider,
    secret_prefix: secretPrefix,
    signing_secret_once: rawSecret, // Displayed ONCE on creation; encrypted at rest
    default_traffic_mode: effectiveMode,
    store_pii_explicit: params.storePiiExplicit,
    enabled: true,
    created_at: now,
  };
}

export function rotateWebhookSecret(
  db: DatabaseSync,
  webhookId: number,
  workspaceId: number
): { secret_prefix: string; signing_secret_once: string; updated_at: string } | null {
  const existing = db
    .prepare('SELECT id FROM integration_webhooks WHERE id = ? AND workspace_id = ?')
    .get(webhookId, workspaceId) as unknown as { id: number } | undefined;
  if (!existing) return null;

  const rawSecret = `tps_whsec_${generateSecureToken(24)}`;
  const secretEnc = encryptSecret(rawSecret, getEncryptionKey());
  const secretPrefix = `${rawSecret.slice(0, 14)}••••`;
  const now = new Date().toISOString();

  db.prepare(
    'UPDATE integration_webhooks SET secret_enc = ?, secret_prefix = ?, updated_at = ? WHERE id = ? AND workspace_id = ?'
  ).run(secretEnc, secretPrefix, now, webhookId, workspaceId);

  return {
    secret_prefix: secretPrefix,
    signing_secret_once: rawSecret,
    updated_at: now,
  };
}

/**
 * Registers or updates a conversion correlation chain entry (Parent URL -> Iframe Request -> Readiness -> Submit -> CRM).
 */
export function createOrUpdateCorrelation(
  db: DatabaseSync,
  params: {
    workspaceId: number;
    projectId: number;
    correlationId?: string;
    sessionId?: string;
    trafficMode: TrafficMode;
    parentUrl?: string;
    iframeDomId?: string;
    iframeOrigin?: string;
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmTerm?: string;
    utmContent?: string;
    clickIdType?: string;
    clickIdValue?: string;
    iframeRequestAt?: string | null;
    iframeReadyAt?: string | null;
    clientSubmitAt?: string | null;
    crmConfirmedAt?: string | null;
  }
) {
  const now = new Date().toISOString();
  const correlationId =
    params.correlationId && /^[a-zA-Z0-9_-]{6,64}$/.test(params.correlationId)
      ? params.correlationId
      : `corr_${generateSecureToken(9)}`;

  let parsedParentUtms: Record<string, string> = {};
  let parsedClickType = '';
  let parsedClickVal = '';
  let cleanParentUrl = '';

  if (params.parentUrl) {
    try {
      const u = new URL(params.parentUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        cleanParentUrl = redactUrlForLogs(u.href).slice(0, 500);
        for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) {
          const v = u.searchParams.get(k);
          if (v) parsedParentUtms[k] = v.trim().slice(0, 100);
        }
        for (const cid of CLICK_ID_KEYS) {
          const v = u.searchParams.get(cid);
          if (v) {
            parsedClickType = cid;
            parsedClickVal = v.trim().slice(0, 120);
            break;
          }
        }
      }
    } catch {
      cleanParentUrl = '';
    }
  }

  const existing = db
    .prepare('SELECT * FROM conversion_correlations WHERE correlation_id = ?')
    .get(correlationId) as unknown as
    | {
        id: number;
        workspace_id: number;
        project_id: number;
        correlation_id: string;
        session_id: string;
        traffic_mode: TrafficMode;
        parent_url: string;
        iframe_dom_id: string;
        iframe_origin: string;
        utm_source: string;
        utm_medium: string;
        utm_campaign: string;
        utm_term: string;
        utm_content: string;
        click_id_type: string;
        click_id_value: string;
        iframe_request_at: string | null;
        iframe_ready_at: string | null;
        client_submit_at: string | null;
        crm_confirmed_at: string | null;
        chain_status: ChainStatus;
      }
    | undefined;

  if (existing) {
    if (existing.project_id !== params.projectId || existing.workspace_id !== params.workspaceId) {
      return { error: 'CROSS_PROJECT_CORRELATION' as const };
    }

    const merged = {
      session_id: params.sessionId || existing.session_id,
      parent_url: cleanParentUrl || existing.parent_url,
      iframe_dom_id: sanitizeShort(params.iframeDomId, 80) || existing.iframe_dom_id,
      iframe_origin: sanitizeShort(params.iframeOrigin, 160).toLowerCase() || existing.iframe_origin,
      utm_source: sanitizeShort(params.utmSource || parsedParentUtms.utm_source, 80).toLowerCase() || existing.utm_source,
      utm_medium: sanitizeShort(params.utmMedium || parsedParentUtms.utm_medium, 80).toLowerCase() || existing.utm_medium,
      utm_campaign: sanitizeShort(params.utmCampaign || parsedParentUtms.utm_campaign, 100) || existing.utm_campaign,
      utm_term: sanitizeShort(params.utmTerm || parsedParentUtms.utm_term, 80) || existing.utm_term,
      utm_content: sanitizeShort(params.utmContent || parsedParentUtms.utm_content, 80) || existing.utm_content,
      click_id_type: sanitizeShort(params.clickIdType || parsedClickType, 24).toLowerCase() || existing.click_id_type,
      click_id_value: sanitizeShort(params.clickIdValue || parsedClickVal, 120) || existing.click_id_value,
      iframe_request_at: existing.iframe_request_at || params.iframeRequestAt || null,
      iframe_ready_at: existing.iframe_ready_at || params.iframeReadyAt || null,
      client_submit_at: existing.client_submit_at || params.clientSubmitAt || null,
      crm_confirmed_at: existing.crm_confirmed_at || params.crmConfirmedAt || null,
    };

    const nextStatus = computeChainStatus(merged);
    db.prepare(
      `UPDATE conversion_correlations
       SET session_id = ?, parent_url = ?, iframe_dom_id = ?, iframe_origin = ?,
           utm_source = ?, utm_medium = ?, utm_campaign = ?, utm_term = ?, utm_content = ?,
           click_id_type = ?, click_id_value = ?,
           iframe_request_at = ?, iframe_ready_at = ?, client_submit_at = ?, crm_confirmed_at = ?,
           chain_status = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      merged.session_id,
      merged.parent_url,
      merged.iframe_dom_id,
      merged.iframe_origin,
      merged.utm_source,
      merged.utm_medium,
      merged.utm_campaign,
      merged.utm_term,
      merged.utm_content,
      merged.click_id_type,
      merged.click_id_value,
      merged.iframe_request_at,
      merged.iframe_ready_at,
      merged.client_submit_at,
      merged.crm_confirmed_at,
      nextStatus,
      now,
      existing.id
    );

    return {
      error: null,
      correlation_id: correlationId,
      correlation_token: signCorrelationToken(params.projectId, correlationId),
      chain_status: nextStatus,
      record: { ...existing, ...merged, chain_status: nextStatus, updated_at: now },
    };
  }

  const initial = {
    session_id: sanitizeShort(params.sessionId, 64),
    parent_url: cleanParentUrl,
    iframe_dom_id: sanitizeShort(params.iframeDomId, 80),
    iframe_origin: sanitizeShort(params.iframeOrigin, 160).toLowerCase(),
    utm_source: sanitizeShort(params.utmSource || parsedParentUtms.utm_source, 80).toLowerCase(),
    utm_medium: sanitizeShort(params.utmMedium || parsedParentUtms.utm_medium, 80).toLowerCase(),
    utm_campaign: sanitizeShort(params.utmCampaign || parsedParentUtms.utm_campaign, 100),
    utm_term: sanitizeShort(params.utmTerm || parsedParentUtms.utm_term, 80),
    utm_content: sanitizeShort(params.utmContent || parsedParentUtms.utm_content, 80),
    click_id_type: sanitizeShort(params.clickIdType || parsedClickType, 24).toLowerCase(),
    click_id_value: sanitizeShort(params.clickIdValue || parsedClickVal, 120),
    iframe_request_at: params.iframeRequestAt || null,
    iframe_ready_at: params.iframeReadyAt || null,
    client_submit_at: params.clientSubmitAt || null,
    crm_confirmed_at: params.crmConfirmedAt || null,
  };

  const status = computeChainStatus(initial);
  const insert = db
    .prepare(
      `INSERT INTO conversion_correlations (
         workspace_id, project_id, correlation_id, session_id, traffic_mode,
         parent_url, iframe_dom_id, iframe_origin,
         utm_source, utm_medium, utm_campaign, utm_term, utm_content,
         click_id_type, click_id_value,
         iframe_request_at, iframe_ready_at, client_submit_at, crm_confirmed_at,
         chain_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.workspaceId,
      params.projectId,
      correlationId,
      initial.session_id,
      params.trafficMode,
      initial.parent_url,
      initial.iframe_dom_id,
      initial.iframe_origin,
      initial.utm_source,
      initial.utm_medium,
      initial.utm_campaign,
      initial.utm_term,
      initial.utm_content,
      initial.click_id_type,
      initial.click_id_value,
      initial.iframe_request_at,
      initial.iframe_ready_at,
      initial.client_submit_at,
      initial.crm_confirmed_at,
      status,
      now,
      now
    );

  return {
    error: null,
    correlation_id: correlationId,
    correlation_token: signCorrelationToken(params.projectId, correlationId),
    chain_status: status,
    record: {
      id: Number(insert.lastInsertRowid),
      workspace_id: params.workspaceId,
      project_id: params.projectId,
      correlation_id: correlationId,
      traffic_mode: params.trafficMode,
      ...initial,
      chain_status: status,
      created_at: now,
      updated_at: now,
    },
  };
}

/**
 * Processes an origin-validated postMessage contract event (`tps.iframe.v1`) from an embedded iframe.
 * Strictly distinguishes:
 * - `iframe_ready` -> verified iframe readiness in analytics_events
 * - `client_form_submit` -> recorded as `unconfirmed_client_only` (NEVER counted as verified CRM conversion!)
 */
export function processPostMessageContractEvent(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    projectKey: string;
    requestOrigin: string | undefined;
    requestReferer: string | undefined;
    requestAppOrigin: string;
    userAgent?: string;
    body: Record<string, unknown>;
  }
): {
  status: number;
  errorCode?: string;
  errorMessage?: string;
  data?: Record<string, unknown>;
} {
  const project = resolveProjectByPublicIdentifier(
    db,
    config,
    { projectKey: params.projectKey },
    params.requestAppOrigin
  );
  if (!project) {
    return { status: 404, errorCode: 'PROJECT_NOT_FOUND', errorMessage: 'Active project not found.' };
  }

  // Validate parent page Origin header
  const originRaw = (params.requestOrigin || '').trim();
  let parsedParentOrigin: URL | null = null;
  try {
    if (originRaw) parsedParentOrigin = new URL(originRaw);
  } catch {
    parsedParentOrigin = null;
  }

  const parentOriginLower = parsedParentOrigin?.origin.toLowerCase() || '';
  const parentHostLower = parsedParentOrigin?.hostname.toLowerCase() || '';
  const parentOriginAllowed =
    Boolean(parsedParentOrigin) &&
    (project.allowedOrigins.has(parentOriginLower) ||
      project.verifiedHosts.has(parentHostLower) ||
      project.nonProdTestOrigins.has(parentOriginLower));

  if (!parentOriginAllowed) {
    return {
      status: 403,
      errorCode: 'ORIGIN_NOT_ALLOWED',
      errorMessage: 'Parent page Origin is not authorized for this project.',
    };
  }

  // Validate postMessage schema version & event type
  const schema = sanitizeShort(params.body.schema, 40);
  if (schema !== POSTMESSAGE_SCHEMA_VERSION) {
    return {
      status: 422,
      errorCode: 'INVALID_CONTRACT_SCHEMA',
      errorMessage: `postMessage contract requires schema "${POSTMESSAGE_SCHEMA_VERSION}".`,
    };
  }

  const messageType = sanitizeShort(params.body.event_type, 40).toLowerCase();
  if (messageType !== 'iframe_ready' && messageType !== 'client_form_submit') {
    return {
      status: 422,
      errorCode: 'UNSUPPORTED_POSTMESSAGE_EVENT',
      errorMessage:
        'postMessage contract only accepts "iframe_ready" or "client_form_submit" (confirmed conversions require signed webhooks or manual evidence).',
    };
  }

  const eventId = sanitizeShort(params.body.event_id, 96);
  if (!eventId || !/^[a-zA-Z0-9_.:-]{4,96}$/.test(eventId)) {
    return { status: 422, errorCode: 'VALIDATION_ERROR', errorMessage: 'Valid event_id is required.' };
  }

  const iframeDomId = sanitizeShort(params.body.iframe_dom_id, 80);
  const iframeOriginRaw = sanitizeShort(params.body.iframe_origin, 160);
  if (!iframeDomId || !iframeOriginRaw) {
    return {
      status: 422,
      errorCode: 'VALIDATION_ERROR',
      errorMessage: 'iframe_dom_id and iframe_origin are required.',
    };
  }

  let parsedIframeOrigin: string;
  try {
    const u = new URL(iframeOriginRaw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad scheme');
    parsedIframeOrigin = u.origin.toLowerCase();
  } catch {
    return {
      status: 422,
      errorCode: 'INVALID_IFRAME_ORIGIN',
      errorMessage: 'iframe_origin must be a valid http:// or https:// origin.',
    };
  }

  // Verify iframe_dom_id and iframe_origin match an enabled project iframe configuration
  const iframeCfg = db
    .prepare(
      'SELECT dom_element_id, approved_origins_json FROM iframe_configs WHERE project_id = ? AND workspace_id = ? AND dom_element_id = ? AND enabled = 1'
    )
    .get(project.id, project.workspaceId, iframeDomId) as unknown as
    | { dom_element_id: string; approved_origins_json: string }
    | undefined;

  if (!iframeCfg) {
    return {
      status: 403,
      errorCode: 'IFRAME_NOT_CONFIGURED',
      errorMessage: `Iframe "${iframeDomId}" is not configured or enabled on this project.`,
    };
  }

  const approvedIframeOrigins = (
    JSON.parse(iframeCfg.approved_origins_json || '[]') as string[]
  ).map((o) => {
    try {
      return new URL(o).origin.toLowerCase();
    } catch {
      return o.toLowerCase();
    }
  });

  if (!approvedIframeOrigins.includes(parsedIframeOrigin)) {
    return {
      status: 403,
      errorCode: 'IFRAME_ORIGIN_NOT_APPROVED',
      errorMessage: `postMessage origin ${parsedIframeOrigin} is not in the approved origins for iframe "${iframeDomId}".`,
    };
  }

  // Verify correlation token (prevents cross-project forging)
  const correlationToken = sanitizeShort(params.body.correlation_token, 128);
  const tokenCheck = verifyCorrelationToken(project.id, correlationToken);
  if (!tokenCheck.valid || !tokenCheck.correlationId) {
    return {
      status: 403,
      errorCode: 'CORRELATION_TOKEN_INVALID',
      errorMessage:
        'Invalid or cross-project correlation_token. Obtain a signed project correlation token first.',
    };
  }

  const forceTest =
    project.isDemoSandbox ||
    project.nonProdTestOrigins.has(parentOriginLower) ||
    params.body.is_test === true;
  const trafficMode: TrafficMode = forceTest ? 'test' : 'live';
  const now = new Date().toISOString();

  const parentUrl = sanitizeShort(params.body.page_url, 500) || `${parsedParentOrigin!.origin}/`;
  const sessionId = sanitizeShort(params.body.session_id, 64) || `ps_${sha256Hex(tokenCheck.correlationId).slice(0, 16)}`;

  // Link/update correlation record
  const corrResult = createOrUpdateCorrelation(db, {
    workspaceId: project.workspaceId,
    projectId: project.id,
    correlationId: tokenCheck.correlationId,
    sessionId,
    trafficMode,
    parentUrl,
    iframeDomId,
    iframeOrigin: parsedIframeOrigin,
    iframeRequestAt: messageType === 'iframe_ready' ? now : undefined,
    iframeReadyAt: messageType === 'iframe_ready' ? now : undefined,
    clientSubmitAt: messageType === 'client_form_submit' ? now : undefined,
  });

  if (corrResult.error === 'CROSS_PROJECT_CORRELATION') {
    return {
      status: 403,
      errorCode: 'CROSS_PROJECT_CORRELATION',
      errorMessage: 'Correlation ID belongs to a different project.',
    };
  }

  if (messageType === 'iframe_ready') {
    const ingest = ingestEventBatch(db, project, {
      defaultSource: 'integration',
      forceTestMode: trafficMode === 'test',
      userAgent: params.userAgent,
      resolvedOrigin: parsedParentOrigin!.origin,
      events: [
        {
          event_id: `pm_ready_${eventId}`,
          event_type: 'iframe_ready',
          event_source: 'integration',
          session_id: sessionId,
          page_url: parentUrl,
          iframe_dom_id: iframeDomId,
          iframe_origin: parsedIframeOrigin,
          consent_state: project.consentRequired ? 'granted' : 'not_required',
          is_test: trafficMode === 'test',
          occurred_at: now,
          payload: {
            readiness_source: 'origin_validated_postmessage',
            conversion_ref: tokenCheck.correlationId,
          },
        },
      ],
    });

    return {
      status: 202,
      data: {
        accepted: ingest.accepted > 0,
        deduplicated: ingest.deduplicated > 0,
        event_type: 'iframe_ready',
        correlation_id: tokenCheck.correlationId,
        chain_status: corrResult.chain_status,
        traffic_mode: trafficMode,
        counts_as_verified_conversion: false,
      },
    };
  }

  // client_form_submit -> record strictly as unconfirmed_client_only (NEVER a verified CRM conversion)
  const submitEventId = `pm_submit_${eventId}`;
  const insertRes = db
    .prepare(
      `INSERT OR IGNORE INTO conversion_evidence (
         workspace_id, project_id, correlation_id, event_id, traffic_mode,
         evidence_kind, confirmation_status, external_lead_ref,
         utm_source, utm_medium, utm_campaign, utm_term, utm_content,
         click_id_type, click_id_value, pii_redacted, notes, occurred_at, created_at
       ) VALUES (?, ?, ?, ?, ?, 'client_submit_signal', 'unconfirmed_client_only', '', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    )
    .run(
      project.workspaceId,
      project.id,
      tokenCheck.correlationId,
      submitEventId,
      trafficMode,
      corrResult.record?.utm_source || '',
      corrResult.record?.utm_medium || '',
      corrResult.record?.utm_campaign || '',
      corrResult.record?.utm_term || '',
      corrResult.record?.utm_content || '',
      corrResult.record?.click_id_type || '',
      corrResult.record?.click_id_value || '',
      'Client-side postMessage form_submit signal received. Awaiting signed destination/CRM confirmation.',
      now,
      now
    );

  return {
    status: 202,
    data: {
      accepted: Number(insertRes.changes) > 0,
      deduplicated: Number(insertRes.changes) === 0,
      event_type: 'client_form_submit',
      correlation_id: tokenCheck.correlationId,
      chain_status: corrResult.chain_status,
      confirmation_status: 'unconfirmed_client_only',
      traffic_mode: trafficMode,
      counts_as_verified_conversion: false,
      note: 'Client form-submit signal recorded separately from verified CRM conversions until confirmed by a signed webhook or manual evidence.',
    },
  };
}

/**
 * Processes an authenticated, HMAC-signed, replay-protected CRM/form webhook delivery.
 * Reconciles verified conversions directly with Batch 07 Analytics (`conversion_verified`).
 */
export function processSignedWebhookDelivery(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    endpointKey: string;
    timestampHeader: string | undefined;
    signatureHeader: string | undefined;
    deliveryIdHeader: string | undefined;
    rawBody: string;
    parsedBody: Record<string, unknown>;
    nowMs?: number;
  }
): {
  status: number;
  errorCode?: string;
  errorMessage?: string;
  data?: Record<string, unknown>;
} {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const webhook = db
    .prepare(
      `SELECT w.*, ws.is_demo_sandbox
       FROM integration_webhooks w
       JOIN workspaces ws ON ws.id = w.workspace_id
       WHERE w.endpoint_key = ?`
    )
    .get(params.endpointKey) as unknown as
    | {
        id: number;
        workspace_id: number;
        project_id: number;
        endpoint_key: string;
        name: string;
        provider_type: string;
        secret_enc: string;
        default_traffic_mode: TrafficMode;
        store_pii_explicit: number;
        enabled: number;
        is_demo_sandbox: number;
      }
    | undefined;

  if (!webhook || webhook.enabled !== 1) {
    return {
      status: 404,
      errorCode: 'WEBHOOK_NOT_FOUND',
      errorMessage: 'Webhook endpoint not found or disabled.',
    };
  }

  const secret = decryptSecret(webhook.secret_enc, getEncryptionKey());
  if (!secret) {
    return {
      status: 500,
      errorCode: 'WEBHOOK_SECRET_UNAVAILABLE',
      errorMessage: 'Unable to decrypt webhook signing secret.',
    };
  }

  const body = params.parsedBody || {};
  const deliveryId =
    sanitizeShort(params.deliveryIdHeader || body.delivery_id || body.event_id, 96) ||
    `anon_${sha256Hex(`${nowIso}:${params.rawBody}`).slice(0, 16)}`;

  const { sanitized, piiRedacted } = sanitizeIntegrationPayload(
    body,
    webhook.store_pii_explicit === 1
  );

  const requestedMode =
    typeof body.traffic_mode === 'string' && body.traffic_mode.toLowerCase() === 'test'
      ? 'test'
      : body.is_test === true
        ? 'test'
        : webhook.default_traffic_mode;
  const trafficMode: TrafficMode = webhook.is_demo_sandbox === 1 ? 'test' : requestedMode;

  const logDelivery = (
    status:
      | 'accepted'
      | 'duplicate_rejected'
      | 'signature_failed'
      | 'replay_rejected'
      | 'cross_project_rejected'
      | 'payload_invalid'
      | 'failed',
    httpStatus: number,
    errorCode: string,
    errorMessage: string,
    correlationId = ''
  ) => {
    db.prepare(
      `INSERT INTO webhook_deliveries (
         workspace_id, project_id, webhook_id, delivery_id, status, http_status,
         error_code, error_message, traffic_mode, correlation_id, attempt_count,
         sanitized_payload_json, received_at, processed_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    ).run(
      webhook.workspace_id,
      webhook.project_id,
      webhook.id,
      deliveryId,
      status,
      httpStatus,
      errorCode,
      errorMessage.slice(0, 300),
      trafficMode,
      correlationId,
      JSON.stringify(sanitized).slice(0, 2000),
      nowIso,
      nowIso
    );
  };

  // 1. Verify HMAC signature + ±300s timestamp replay window
  const sigCheck = verifyWebhookSignature({
    secret,
    timestampHeader: params.timestampHeader,
    signatureHeader: params.signatureHeader,
    rawBody: params.rawBody,
    nowMs,
  });

  if (!sigCheck.ok) {
    if (sigCheck.code === 'REPLAY_EXPIRED') {
      logDelivery('replay_rejected', 401, 'WEBHOOK_REPLAY_EXPIRED', sigCheck.message || 'Expired timestamp');
      return {
        status: 401,
        errorCode: 'WEBHOOK_REPLAY_EXPIRED',
        errorMessage: sigCheck.message || 'Webhook timestamp outside replay protection window.',
      };
    }
    logDelivery('signature_failed', 401, 'INVALID_WEBHOOK_SIGNATURE', sigCheck.message || 'Invalid signature');
    return {
      status: 401,
      errorCode: 'INVALID_WEBHOOK_SIGNATURE',
      errorMessage: sigCheck.message || 'Invalid webhook signature.',
    };
  }

  // 2. Require explicit idempotent delivery_id and reject duplicates
  const explicitDeliveryId = sanitizeShort(
    params.deliveryIdHeader || body.delivery_id || body.event_id,
    96
  );
  if (!explicitDeliveryId || !/^[a-zA-Z0-9_.:-]{4,96}$/.test(explicitDeliveryId)) {
    logDelivery('payload_invalid', 422, 'DELIVERY_ID_REQUIRED', 'Missing valid X-TPS-Delivery-Id or event_id.');
    return {
      status: 422,
      errorCode: 'DELIVERY_ID_REQUIRED',
      errorMessage: 'Idempotent X-TPS-Delivery-Id header (or delivery_id/event_id body field) is required.',
    };
  }

  const existingDelivery = db
    .prepare(
      "SELECT id FROM webhook_deliveries WHERE webhook_id = ? AND delivery_id = ? AND status = 'accepted' LIMIT 1"
    )
    .get(webhook.id, explicitDeliveryId) as unknown as { id: number } | undefined;

  if (existingDelivery) {
    logDelivery('duplicate_rejected', 409, 'DUPLICATE_DELIVERY_ID', 'Delivery ID already processed.');
    return {
      status: 409,
      errorCode: 'DUPLICATE_DELIVERY_ID',
      errorMessage: `Webhook delivery "${explicitDeliveryId}" was already processed.`,
    };
  }

  // 3. Cross-project check if payload references project_id or correlation_id
  if (body.project_id !== undefined && Number(body.project_id) !== webhook.project_id) {
    logDelivery(
      'cross_project_rejected',
      403,
      'CROSS_PROJECT_EVENT',
      'Payload project_id does not match webhook project.'
    );
    return {
      status: 403,
      errorCode: 'CROSS_PROJECT_EVENT',
      errorMessage: 'Webhook payload project_id does not match this endpoint project.',
    };
  }

  let correlationId = sanitizeShort(body.correlation_id, 64);
  if (!correlationId && typeof body.correlation_token === 'string') {
    const tokenCheck = verifyCorrelationToken(webhook.project_id, body.correlation_token);
    if (!tokenCheck.valid || !tokenCheck.correlationId) {
      logDelivery(
        'cross_project_rejected',
        403,
        'CROSS_PROJECT_CORRELATION',
        'Invalid or cross-project correlation_token.'
      );
      return {
        status: 403,
        errorCode: 'CROSS_PROJECT_CORRELATION',
        errorMessage: 'correlation_token is invalid or belongs to another project.',
      };
    }
    correlationId = tokenCheck.correlationId;
  }

  if (correlationId) {
    const existingCorr = db
      .prepare('SELECT project_id, workspace_id FROM conversion_correlations WHERE correlation_id = ?')
      .get(correlationId) as unknown as { project_id: number; workspace_id: number } | undefined;
    if (
      existingCorr &&
      (existingCorr.project_id !== webhook.project_id ||
        existingCorr.workspace_id !== webhook.workspace_id)
    ) {
      logDelivery(
        'cross_project_rejected',
        403,
        'CROSS_PROJECT_CORRELATION',
        'Correlation ID belongs to another project.',
        correlationId
      );
      return {
        status: 403,
        errorCode: 'CROSS_PROJECT_CORRELATION',
        errorMessage: 'Correlation ID belongs to a different project or workspace.',
      };
    }
  }

  const attrs = extractAttributionFromPayload(body);
  const externalLeadRef = sanitizeShort(
    body.lead_id || body.external_lead_ref || body.crm_record_id || explicitDeliveryId,
    96
  );

  // Upsert correlation chain with CRM confirmation timestamp
  const corrRes = createOrUpdateCorrelation(db, {
    workspaceId: webhook.workspace_id,
    projectId: webhook.project_id,
    correlationId: correlationId || undefined,
    sessionId: sanitizeShort(body.session_id, 64) || undefined,
    trafficMode,
    parentUrl: sanitizeShort(body.parent_url || body.landing_url, 500) || undefined,
    iframeDomId: sanitizeShort(body.iframe_dom_id, 80) || undefined,
    iframeOrigin: sanitizeShort(body.iframe_origin, 160) || undefined,
    utmSource: attrs.utmSource || undefined,
    utmMedium: attrs.utmMedium || undefined,
    utmCampaign: attrs.utmCampaign || undefined,
    utmTerm: attrs.utmTerm || undefined,
    utmContent: attrs.utmContent || undefined,
    clickIdType: attrs.clickIdType || undefined,
    clickIdValue: attrs.clickIdValue || undefined,
    crmConfirmedAt: nowIso,
  });

  if (corrRes.error === 'CROSS_PROJECT_CORRELATION') {
    logDelivery(
      'cross_project_rejected',
      403,
      'CROSS_PROJECT_CORRELATION',
      'Correlation ID belongs to another project.',
      correlationId
    );
    return {
      status: 403,
      errorCode: 'CROSS_PROJECT_CORRELATION',
      errorMessage: 'Correlation ID belongs to a different project.',
    };
  }

  const finalCorrId = corrRes.correlation_id!;
  const rec = corrRes.record!;
  const evidenceEventId = `whconv_${webhook.id}_${explicitDeliveryId}`;

  db.prepare(
    `INSERT INTO conversion_evidence (
       workspace_id, project_id, correlation_id, event_id, traffic_mode,
       evidence_kind, confirmation_status, webhook_id, delivery_id, external_lead_ref,
       utm_source, utm_medium, utm_campaign, utm_term, utm_content,
       click_id_type, click_id_value, pii_redacted, notes, occurred_at, created_at
     ) VALUES (?, ?, ?, ?, ?, 'webhook_confirmed', 'confirmed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    webhook.workspace_id,
    webhook.project_id,
    finalCorrId,
    evidenceEventId,
    trafficMode,
    webhook.id,
    explicitDeliveryId,
    externalLeadRef,
    rec.utm_source || attrs.utmSource,
    rec.utm_medium || attrs.utmMedium,
    rec.utm_campaign || attrs.utmCampaign,
    rec.utm_term || attrs.utmTerm,
    rec.utm_content || attrs.utmContent,
    rec.click_id_type || attrs.clickIdType,
    rec.click_id_value || attrs.clickIdValue,
    piiRedacted ? 1 : 0,
    `Confirmed via signed ${webhook.provider_type} webhook "${webhook.name}".`,
    nowIso,
    nowIso
  );

  db.prepare('UPDATE integration_webhooks SET last_delivery_at = ?, updated_at = ? WHERE id = ?').run(
    nowIso,
    nowIso,
    webhook.id
  );
  logDelivery('accepted', 202, '', '', finalCorrId);

  // Reconcile directly with Batch 07 Analytics (`conversion_verified`)
  const resolvedProject = resolveProjectByPublicIdentifier(db, config, {
    projectId: webhook.project_id,
  });
  if (resolvedProject) {
    ingestEventBatch(db, resolvedProject, {
      defaultSource: 'integration',
      forceTestMode: trafficMode === 'test',
      nowMs,
      events: [
        {
          event_id: evidenceEventId,
          event_type: 'conversion_verified',
          event_source: 'integration',
          session_id: rec.session_id || `crm_${sha256Hex(finalCorrId).slice(0, 16)}`,
          page_url: rec.parent_url || resolvedProject.primaryLandingUrl || '',
          iframe_dom_id: rec.iframe_dom_id,
          iframe_origin: rec.iframe_origin,
          utm_source: rec.utm_source || attrs.utmSource,
          utm_medium: rec.utm_medium || attrs.utmMedium,
          utm_campaign: rec.utm_campaign || attrs.utmCampaign,
          utm_term: rec.utm_term || attrs.utmTerm,
          utm_content: rec.utm_content || attrs.utmContent,
          click_id_type: rec.click_id_type || attrs.clickIdType,
          consent_state: 'not_required',
          is_test: trafficMode === 'test',
          occurred_at: nowIso,
          payload: {
            conversion_ref: finalCorrId,
            readiness_source: `webhook:${webhook.provider_type}`,
          },
        },
      ],
    });
  }

  return {
    status: 202,
    data: {
      accepted: true,
      delivery_id: explicitDeliveryId,
      correlation_id: finalCorrId,
      chain_status: corrRes.chain_status,
      confirmation_status: 'confirmed',
      traffic_mode: trafficMode,
      external_lead_ref: externalLeadRef,
      pii_redacted: piiRedacted,
      reconciled_analytics_event_id: evidenceEventId,
    },
  };
}

/**
 * Validates and stores a safe non-executable manual evidence upload (JSON, CSV, TXT, PNG, JPEG <= 512 KB).
 */
export function validateAndRecordManualEvidence(
  db: DatabaseSync,
  config: SafeRuntimeConfig,
  params: {
    workspaceId: number;
    projectId: number;
    userId: number;
    isDemoSandbox: boolean;
    trafficMode: TrafficMode;
    correlationId?: string;
    externalLeadRef: string;
    confirmationStatus: 'confirmed' | 'missing_evidence';
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
    utmTerm?: string;
    utmContent?: string;
    clickIdType?: string;
    clickIdValue?: string;
    notes?: string;
    attachment?: {
      filename: string;
      mime_type: string;
      content_base64?: string;
      content_text?: string;
    };
  }
): { status: number; errorCode?: string; errorMessage?: string; data?: Record<string, unknown> } {
  const effectiveMode: TrafficMode = params.isDemoSandbox ? 'test' : params.trafficMode;
  const now = new Date().toISOString();

  let attachmentName = '';
  let attachmentMime = '';
  let attachmentSize = 0;
  let attachmentSha256 = '';
  let attachmentContentText = '';

  if (params.attachment && params.attachment.filename) {
    const cleanName = params.attachment.filename
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(0, 120);
    const mime = (params.attachment.mime_type || '').trim().toLowerCase();
    const allowedExts = ALLOWED_EVIDENCE_MIMES[mime];

    if (!allowedExts) {
      return {
        status: 422,
        errorCode: 'UNSUPPORTED_EVIDENCE_MIME',
        errorMessage:
          'Only JSON, CSV, plain text, PNG, and JPEG manual evidence attachments are allowed (HTML/SVG/scripts are blocked).',
      };
    }

    const lowerName = cleanName.toLowerCase();
    if (!allowedExts.some((ext) => lowerName.endsWith(ext))) {
      return {
        status: 422,
        errorCode: 'EVIDENCE_EXTENSION_MISMATCH',
        errorMessage: `Attachment extension does not match MIME type ${mime}.`,
      };
    }

    let buf: Buffer;
    if (typeof params.attachment.content_base64 === 'string' && params.attachment.content_base64.trim()) {
      buf = Buffer.from(params.attachment.content_base64.trim(), 'base64');
    } else if (typeof params.attachment.content_text === 'string') {
      buf = Buffer.from(params.attachment.content_text, 'utf8');
    } else {
      return {
        status: 422,
        errorCode: 'EMPTY_ATTACHMENT',
        errorMessage: 'Attachment content is empty.',
      };
    }

    if (buf.byteLength === 0 || buf.byteLength > MAX_EVIDENCE_UPLOAD_BYTES) {
      return {
        status: 422,
        errorCode: 'ATTACHMENT_TOO_LARGE',
        errorMessage: `Evidence attachment must be between 1 byte and ${MAX_EVIDENCE_UPLOAD_BYTES} bytes.`,
      };
    }

    // Magic-byte validation for images + active script rejection for text formats
    if (mime === 'image/png') {
      const pngMagic = buf.subarray(0, 8).toString('hex');
      if (pngMagic !== '89504e470d0a1a0a') {
        return {
          status: 422,
          errorCode: 'INVALID_FILE_SIGNATURE',
          errorMessage: 'PNG file header signature check failed.',
        };
      }
      attachmentContentText = `[PNG binary verified: ${buf.byteLength} bytes]`;
    } else if (mime === 'image/jpeg') {
      if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) {
        return {
          status: 422,
          errorCode: 'INVALID_FILE_SIGNATURE',
          errorMessage: 'JPEG file header signature check failed.',
        };
      }
      attachmentContentText = `[JPEG binary verified: ${buf.byteLength} bytes]`;
    } else {
      const asText = buf.toString('utf8');
      if (/<script\b|<!doctype\s+html|<html\b|<\?php/i.test(asText)) {
        return {
          status: 422,
          errorCode: 'UNSAFE_FILE_CONTENT',
          errorMessage: 'Executable HTML/script/PHP content is forbidden in evidence uploads.',
        };
      }
      attachmentContentText = redactSensitiveText(asText).slice(0, 8000);
    }

    attachmentName = cleanName;
    attachmentMime = mime;
    attachmentSize = buf.byteLength;
    attachmentSha256 = crypto.createHash('sha256').update(buf).digest('hex');
  }

  const corrRes = createOrUpdateCorrelation(db, {
    workspaceId: params.workspaceId,
    projectId: params.projectId,
    correlationId: params.correlationId || undefined,
    trafficMode: effectiveMode,
    utmSource: params.utmSource,
    utmMedium: params.utmMedium,
    utmCampaign: params.utmCampaign,
    utmTerm: params.utmTerm,
    utmContent: params.utmContent,
    clickIdType: params.clickIdType,
    clickIdValue: params.clickIdValue,
    crmConfirmedAt: params.confirmationStatus === 'confirmed' ? now : undefined,
  });

  if (corrRes.error === 'CROSS_PROJECT_CORRELATION') {
    return {
      status: 403,
      errorCode: 'CROSS_PROJECT_CORRELATION',
      errorMessage: 'Correlation ID belongs to a different project.',
    };
  }

  const finalCorrId = corrRes.correlation_id!;
  const rec = corrRes.record!;
  const eventId = `manev_${generateSecureToken(10)}`;
  const externalLeadRef = sanitizeShort(params.externalLeadRef, 96);

  const insert = db
    .prepare(
      `INSERT INTO conversion_evidence (
         workspace_id, project_id, correlation_id, event_id, traffic_mode,
         evidence_kind, confirmation_status, external_lead_ref,
         utm_source, utm_medium, utm_campaign, utm_term, utm_content,
         click_id_type, click_id_value, pii_redacted,
         attachment_name, attachment_mime, attachment_size, attachment_sha256, attachment_content_text,
         notes, recorded_by, occurred_at, created_at
       ) VALUES (?, ?, ?, ?, ?, 'manual_evidence', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      params.workspaceId,
      params.projectId,
      finalCorrId,
      eventId,
      effectiveMode,
      params.confirmationStatus,
      externalLeadRef,
      rec.utm_source || sanitizeShort(params.utmSource, 80).toLowerCase(),
      rec.utm_medium || sanitizeShort(params.utmMedium, 80).toLowerCase(),
      rec.utm_campaign || sanitizeShort(params.utmCampaign, 100),
      rec.utm_term || sanitizeShort(params.utmTerm, 80),
      rec.utm_content || sanitizeShort(params.utmContent, 80),
      rec.click_id_type || sanitizeShort(params.clickIdType, 24).toLowerCase(),
      rec.click_id_value || sanitizeShort(params.clickIdValue, 120),
      attachmentName,
      attachmentMime,
      attachmentSize,
      attachmentSha256,
      attachmentContentText,
      redactSensitiveText(sanitizeShort(params.notes, 500)),
      params.userId,
      now,
      now
    );

  // Reconcile with Batch 07 Analytics ONLY when confirmed
  if (params.confirmationStatus === 'confirmed') {
    const resolvedProject = resolveProjectByPublicIdentifier(db, config, {
      projectId: params.projectId,
    });
    if (resolvedProject) {
      ingestEventBatch(db, resolvedProject, {
        defaultSource: 'integration',
        forceTestMode: effectiveMode === 'test',
        events: [
          {
            event_id: eventId,
            event_type: 'conversion_verified',
            event_source: 'integration',
            session_id: rec.session_id || `man_${sha256Hex(finalCorrId).slice(0, 16)}`,
            page_url: rec.parent_url || resolvedProject.primaryLandingUrl || '',
            iframe_dom_id: rec.iframe_dom_id,
            iframe_origin: rec.iframe_origin,
            utm_source: rec.utm_source,
            utm_medium: rec.utm_medium,
            utm_campaign: rec.utm_campaign,
            utm_term: rec.utm_term,
            utm_content: rec.utm_content,
            click_id_type: rec.click_id_type,
            consent_state: 'not_required',
            is_test: effectiveMode === 'test',
            occurred_at: now,
            payload: {
              conversion_ref: finalCorrId,
              readiness_source: 'manual_evidence_upload',
            },
          },
        ],
      });
    }
  }

  return {
    status: 201,
    data: {
      id: Number(insert.lastInsertRowid),
      event_id: eventId,
      correlation_id: finalCorrId,
      chain_status: corrRes.chain_status,
      confirmation_status: params.confirmationStatus,
      traffic_mode: effectiveMode,
      external_lead_ref: externalLeadRef,
      attachment_name: attachmentName,
      attachment_mime: attachmentMime,
      attachment_size: attachmentSize,
      attachment_sha256: attachmentSha256,
      created_at: now,
    },
  };
}

/**
 * Evaluates opt-in workspace/project alert rules (`transfer_failure_spike` & `missing_utm_coverage`)
 * strictly against real recorded test runs, webhook deliveries, and analytics views.
 */
export function evaluateIntegrationAlertRules(
  db: DatabaseSync,
  workspaceId: number,
  projectId: number,
  trafficMode: TrafficMode = 'live'
) {
  const rules = db
    .prepare(
      'SELECT * FROM integration_alert_rules WHERE workspace_id = ? AND project_id = ? AND enabled = 1'
    )
    .all(workspaceId, projectId) as unknown as Array<{
    id: number;
    rule_type: 'transfer_failure_spike' | 'missing_utm_coverage';
    threshold_pct: number;
    window_hours: number;
  }>;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const triggered: Array<Record<string, unknown>> = [];

  for (const rule of rules) {
    const sinceIso = new Date(nowMs - rule.window_hours * 3_600_000).toISOString();
    db.prepare('UPDATE integration_alert_rules SET last_evaluated_at = ? WHERE id = ?').run(
      nowIso,
      rule.id
    );

    if (rule.rule_type === 'missing_utm_coverage') {
      const row = db
        .prepare(
          `SELECT
             COUNT(*) AS total_views,
             SUM(CASE WHEN utm_source = '' THEN 1 ELSE 0 END) AS missing_utm
           FROM analytics_events
           WHERE workspace_id = ? AND project_id = ? AND traffic_mode = ?
             AND event_type = 'page_view' AND occurred_at >= ?`
        )
        .get(workspaceId, projectId, trafficMode, sinceIso) as unknown as
        | { total_views?: number; missing_utm?: number }
        | undefined;

      const total = Number(row?.total_views ?? 0);
      const missing = Number(row?.missing_utm ?? 0);
      if (total > 0) {
        const missingPct = Math.round((missing / total) * 1000) / 10;
        if (missingPct >= rule.threshold_pct) {
          const severity = missingPct >= Math.min(100, rule.threshold_pct * 1.5) ? 'critical' : 'warning';
          const summary = `Missing UTM coverage reached ${missingPct}% (${missing}/${total} ${trafficMode} views in last ${rule.window_hours}h), exceeding threshold ${rule.threshold_pct}%.`;
          const ins = db
            .prepare(
              `INSERT INTO integration_alerts (
                 workspace_id, project_id, rule_id, rule_type, severity, summary,
                 metric_value, threshold_value, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              workspaceId,
              projectId,
              rule.id,
              rule.rule_type,
              severity,
              summary,
              missingPct,
              rule.threshold_pct,
              nowIso
            );
          triggered.push({
            id: Number(ins.lastInsertRowid),
            rule_type: rule.rule_type,
            severity,
            summary,
            metric_value: missingPct,
            threshold_value: rule.threshold_pct,
          });
        }
      }
    } else if (rule.rule_type === 'transfer_failure_spike') {
      const testRow = db
        .prepare(
          `SELECT
             COUNT(*) AS total_runs,
             SUM(CASE WHEN overall_status IN ('Fail', 'Blocked') THEN 1 ELSE 0 END) AS failed_runs
           FROM test_runs
           WHERE workspace_id = ? AND project_id = ? AND created_at >= ?`
        )
        .get(workspaceId, projectId, sinceIso) as unknown as
        | { total_runs?: number; failed_runs?: number }
        | undefined;

      const hookRow = db
        .prepare(
          `SELECT
             COUNT(*) AS total_deliv,
             SUM(CASE WHEN status != 'accepted' THEN 1 ELSE 0 END) AS failed_deliv
           FROM webhook_deliveries
           WHERE workspace_id = ? AND project_id = ? AND received_at >= ?`
        )
        .get(workspaceId, projectId, sinceIso) as unknown as
        | { total_deliv?: number; failed_deliv?: number }
        | undefined;

      const totalChecks = Number(testRow?.total_runs ?? 0) + Number(hookRow?.total_deliv ?? 0);
      const failedChecks = Number(testRow?.failed_runs ?? 0) + Number(hookRow?.failed_deliv ?? 0);
      if (totalChecks > 0) {
        const failurePct = Math.round((failedChecks / totalChecks) * 1000) / 10;
        if (failurePct >= rule.threshold_pct) {
          const severity = failurePct >= 50 ? 'critical' : 'warning';
          const summary = `Transfer / integration failure rate reached ${failurePct}% (${failedChecks}/${totalChecks} checks in last ${rule.window_hours}h), exceeding threshold ${rule.threshold_pct}%.`;
          const ins = db
            .prepare(
              `INSERT INTO integration_alerts (
                 workspace_id, project_id, rule_id, rule_type, severity, summary,
                 metric_value, threshold_value, created_at
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
            )
            .run(
              workspaceId,
              projectId,
              rule.id,
              rule.rule_type,
              severity,
              summary,
              failurePct,
              rule.threshold_pct,
              nowIso
            );
          triggered.push({
            id: Number(ins.lastInsertRowid),
            rule_type: rule.rule_type,
            severity,
            summary,
            metric_value: failurePct,
            threshold_value: rule.threshold_pct,
          });
        }
      }
    }
  }

  return { evaluated_rules: rules.length, triggered_count: triggered.length, triggered };
}
