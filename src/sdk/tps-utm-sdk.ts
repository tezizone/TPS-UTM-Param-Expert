import {
  DEFAULT_UTM_RULES,
  transformIframeUrl,
  type UtmParameterRules,
  type UtmTransformResult,
} from '../shared/utmEngine.ts';

export const SDK_VERSION = '1.0.0';

export interface SdkIframeTarget {
  id: string;
  originalSrc?: string;
  approvedOrigins: string[];
}

export interface SdkConfig {
  projectKey: string;
  iframes: SdkIframeTarget[];
  parameterRules?: Partial<UtmParameterRules>;
  consentRequired?: boolean;
  consentGranted?: boolean;
  persistence?: {
    enabled?: boolean;
    firstTouchTtlDays?: number;
    lastTouchTtlDays?: number;
    storagePrefix?: string;
  };
  observer?: {
    enabled?: boolean;
    maxMutations?: number;
    timeoutMs?: number;
  };
  telemetry?: {
    enabled?: boolean;
    collectorUrl?: string;
    batchSize?: number;
    flushIntervalMs?: number;
    isTest?: boolean;
  };
}

export interface TouchRecord {
  params: Record<string, string>;
  capturedAt: string;
  expiresAt: string;
  landingOrigin: string;
}

export interface TelemetryEvent {
  id: string;
  sdkVersion: string;
  projectKey: string;
  sessionId: string;
  pageUrl: string;
  type:
    | 'sdk_initialized'
    | 'consent_changed'
    | 'iframe_transformed'
    | 'iframe_skipped'
    | 'touch_persisted'
    | 'spa_reinitialized'
    | 'page_view'
    | 'landing_open'
    | 'cta_click'
    | 'iframe_src_updated'
    | 'iframe_loaded'
    | 'iframe_ready';
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface IframeElementLike {
  id: string;
  tagName?: string;
  contentWindow?: unknown;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute?(name: string): void;
  addEventListener?(event: string, listener: () => void, options?: { once?: boolean }): void;
  src?: string;
}

export interface ObserverLike {
  observe(target: unknown, options: { childList: boolean; subtree: boolean }): void;
  disconnect(): void;
}

export interface SdkEnvironment {
  getLocationHref(): string;
  getElementById(id: string): IframeElementLike | null;
  getActiveElement(): unknown;
  getDocumentRoot(): unknown;
  localStorage: StorageLike | null;
  sessionStorage: StorageLike | null;
  createMutationObserver?: (callback: () => void) => ObserverLike;
  sendBatch?: (url: string, body: string) => Promise<void> | void;
  now?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

export interface TpsUtmSdkInstance {
  readonly version: string;
  init(): UtmTransformResult[];
  reinit(overrides?: Partial<SdkConfig>): UtmTransformResult[];
  setConsent(granted: boolean): void;
  getConsentState(): { required: boolean; granted: boolean; allowed: boolean };
  getSessionId(): string;
  trackPageView(pageUrl?: string): void;
  trackCtaClick(label: string, href?: string): void;
  trackIframeLoaded(iframeId: string, iframeOrigin?: string): void;
  attachPostMessageBridge(options: {
    iframeId: string;
    expectedOrigin: string;
    correlationToken: string;
    endpointUrl: string;
  }): () => void;
  getStoredTouches(): {
    firstTouch: TouchRecord | null;
    lastTouch: TouchRecord | null;
    sessionTouch: TouchRecord | null;
  };
  onEvent(listener: (event: TelemetryEvent) => void): () => void;
  getQueuedEvents(): TelemetryEvent[];
  flush(): Promise<number>;
  destroy(): void;
}

function createBrowserEnv(): SdkEnvironment {
  const safeStorage = (kind: 'localStorage' | 'sessionStorage'): StorageLike | null => {
    try {
      const s = globalThis[kind];
      return s ?? null;
    } catch {
      return null;
    }
  };

  return {
    getLocationHref: () => (typeof window !== 'undefined' ? window.location.href : ''),
    getElementById: (id: string) =>
      typeof document !== 'undefined'
        ? (document.getElementById(id) as unknown as IframeElementLike | null)
        : null,
    getActiveElement: () => (typeof document !== 'undefined' ? document.activeElement : null),
    getDocumentRoot: () =>
      typeof document !== 'undefined' ? document.body || document.documentElement : null,
    localStorage: safeStorage('localStorage'),
    sessionStorage: safeStorage('sessionStorage'),
    createMutationObserver:
      typeof MutationObserver !== 'undefined'
        ? (cb) => new MutationObserver(() => cb())
        : undefined,
    sendBatch: async (url, body) => {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([body], { type: 'application/json' });
        if (navigator.sendBeacon(url, blob)) return;
      }
      if (typeof fetch === 'function') {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          keepalive: true,
        });
      }
    },
    now: () => Date.now(),
    setTimeoutFn: (fn, ms) => setTimeout(fn, ms),
    clearTimeoutFn: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  };
}

function makeEventId(nowMs: number, seq: number): string {
  return `evt_${nowMs.toString(36)}_${seq.toString(36)}`;
}

export function createTpsUtmSdk(
  initialConfig: SdkConfig,
  customEnv?: Partial<SdkEnvironment>
): TpsUtmSdkInstance {
  const baseEnv = createBrowserEnv();
  const env: SdkEnvironment = { ...baseEnv, ...customEnv };
  const now = () => (env.now ? env.now() : Date.now());

  let config: SdkConfig = { ...initialConfig };
  let consentRequired = initialConfig.consentRequired !== false;
  let consentGranted = initialConfig.consentGranted === true;
  let observer: ObserverLike | null = null;
  let observerTimer: unknown = null;
  let mutationCount = 0;
  let eventSeq = 0;
  let destroyed = false;

  const listeners = new Set<(e: TelemetryEvent) => void>();
  const queue: TelemetryEvent[] = [];

  const storagePrefix = () => config.persistence?.storagePrefix || 'tps_utm';
  const keys = () => {
    const p = storagePrefix();
    return {
      first: `${p}_first_touch`,
      last: `${p}_last_touch`,
      session: `${p}_session_touch`,
      sessionId: `${p}_sid`,
    };
  };

  const isConsentAllowed = () => !consentRequired || consentGranted;

  let ephemeralSessionId = `ps_${now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const getSessionId = (): string => {
    if (!isConsentAllowed() || !env.sessionStorage) return ephemeralSessionId;
    try {
      const k = keys().sessionId;
      const existing = env.sessionStorage.getItem(k);
      if (existing && /^[a-zA-Z0-9_-]{6,64}$/.test(existing)) {
        ephemeralSessionId = existing;
        return existing;
      }
      env.sessionStorage.setItem(k, ephemeralSessionId);
    } catch {
      // Ignore storage errors
    }
    return ephemeralSessionId;
  };

  const COLLECTOR_EVENT_MAP: Record<string, string> = {
    page_view: 'page_view',
    landing_open: 'landing_open',
    cta_click: 'cta_click',
    iframe_src_updated: 'iframe_src_updated',
    iframe_transformed: 'iframe_src_updated',
    iframe_loaded: 'iframe_loaded',
    iframe_ready: 'iframe_ready',
  };

  const emit = (type: TelemetryEvent['type'], payload: Record<string, unknown>, pageUrlOverride?: string) => {
    const evt: TelemetryEvent = {
      id: makeEventId(now(), ++eventSeq),
      sdkVersion: SDK_VERSION,
      projectKey: config.projectKey,
      sessionId: getSessionId(),
      pageUrl: pageUrlOverride || env.getLocationHref(),
      type,
      timestamp: new Date(now()).toISOString(),
      payload,
    };

    for (const fn of listeners) {
      try {
        fn(evt);
      } catch {
        // Isolate subscriber errors
      }
    }

    // Never enqueue network telemetry before required consent is granted
    if (isConsentAllowed() && COLLECTOR_EVENT_MAP[type]) {
      queue.push(evt);
      const maxBatch = Math.min(Math.max(config.telemetry?.batchSize ?? 20, 1), 50);
      if (queue.length > maxBatch * 3) {
        queue.splice(0, queue.length - maxBatch * 3);
      }
      if (config.telemetry?.enabled && config.telemetry.collectorUrl && queue.length >= maxBatch) {
        void flush();
      }
    }
  };

  const readRecord = (storage: StorageLike | null, key: string): TouchRecord | null => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as TouchRecord;
      if (!parsed || typeof parsed.expiresAt !== 'string' || !parsed.params) return null;
      if (Date.parse(parsed.expiresAt) <= now()) {
        storage.removeItem(key);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  };

  const writeRecord = (
    storage: StorageLike | null,
    key: string,
    params: Record<string, string>,
    ttlDays: number,
    origin: string
  ) => {
    if (!storage) return;
    const ts = now();
    const record: TouchRecord = {
      params,
      capturedAt: new Date(ts).toISOString(),
      expiresAt: new Date(ts + ttlDays * 86_400_000).toISOString(),
      landingOrigin: origin,
    };
    try {
      storage.setItem(key, JSON.stringify(record));
    } catch {
      // Ignore quota / privacy mode storage errors
    }
  };

  const clearPersistedTouches = () => {
    const k = keys();
    try {
      env.localStorage?.removeItem(k.first);
      env.localStorage?.removeItem(k.last);
      env.sessionStorage?.removeItem(k.session);
      env.sessionStorage?.removeItem(k.sessionId);
    } catch {
      // Ignore storage errors
    }
  };

  const persistIncomingParams = (landingHref: string) => {
    if (config.persistence?.enabled === false) return;
    if (!isConsentAllowed()) return; // Strictly no storage writes without consent

    const probe = transformIframeUrl({
      landingUrl: landingHref,
      iframeSrc: 'https://probe.invalid/',
      rules: { ...DEFAULT_UTM_RULES, ...config.parameterRules },
    });

    if (Object.keys(probe.appliedParams).length === 0) return;

    let landingOrigin = '';
    try {
      landingOrigin = new URL(landingHref).origin;
    } catch {
      return;
    }

    const k = keys();
    const firstTtl = config.persistence?.firstTouchTtlDays ?? 30;
    const lastTtl = config.persistence?.lastTouchTtlDays ?? 30;

    if (!readRecord(env.localStorage, k.first)) {
      writeRecord(env.localStorage, k.first, probe.appliedParams, firstTtl, landingOrigin);
    }
    writeRecord(env.localStorage, k.last, probe.appliedParams, lastTtl, landingOrigin);
    writeRecord(env.sessionStorage, k.session, probe.appliedParams, 1, landingOrigin);

    emit('touch_persisted', {
      keys: Object.keys(probe.appliedParams),
    });
  };

  const buildEffectiveLandingUrl = (rawLandingHref: string): string => {
    // If current URL has approved params, use it directly; else if consent allows, fall back to session/last touch
    const probe = transformIframeUrl({
      landingUrl: rawLandingHref,
      iframeSrc: 'https://probe.invalid/',
      rules: { ...DEFAULT_UTM_RULES, ...config.parameterRules },
    });
    if (Object.keys(probe.appliedParams).length > 0) return rawLandingHref;
    if (!isConsentAllowed() || config.persistence?.enabled === false) return rawLandingHref;

    const k = keys();
    const fallback =
      readRecord(env.sessionStorage, k.session) || readRecord(env.localStorage, k.last);
    if (!fallback || Object.keys(fallback.params).length === 0) return rawLandingHref;

    try {
      const u = new URL(rawLandingHref);
      for (const [paramKey, paramVal] of Object.entries(fallback.params)) {
        if (!u.searchParams.has(paramKey)) {
          u.searchParams.set(paramKey, paramVal);
        }
      }
      return u.toString();
    } catch {
      return rawLandingHref;
    }
  };

  const processIframeTarget = (
    target: SdkIframeTarget,
    effectiveLandingUrl: string
  ): UtmTransformResult | null => {
    const el = env.getElementById(target.id);
    if (!el) return null;

    // Do not interrupt active forms
    if (
      env.getActiveElement() === el ||
      el.getAttribute('data-tps-form-active') === 'true'
    ) {
      emit('iframe_skipped', {
        iframeId: target.id,
        reason: 'active_form_protected',
      });
      return null;
    }

    const dataSrc = el.getAttribute('data-src')?.trim() || '';
    const attrSrc = el.getAttribute('src')?.trim() || '';
    const baseSrc = dataSrc || attrSrc || target.originalSrc || '';

    const result = transformIframeUrl({
      landingUrl: effectiveLandingUrl,
      iframeSrc: baseSrc,
      approvedOrigins: target.approvedOrigins,
      rules: { ...DEFAULT_UTM_RULES, ...config.parameterRules },
    });

    if (
      result.status === 'rejected_invalid_url' ||
      result.status === 'rejected_unsafe_scheme' ||
      result.status === 'rejected_origin_not_approved' ||
      result.status === 'skipped_signed_url'
    ) {
      emit('iframe_skipped', {
        iframeId: target.id,
        status: result.status,
        reason: result.validationError,
      });
      return result;
    }

    const desiredSrc = result.outputUrl;
    const alreadyApplied = el.getAttribute('data-tps-utm-applied');

    // Avoid redundant reloads if iframe already points to the exact desired URL
    if (!dataSrc && (attrSrc === desiredSrc || alreadyApplied === desiredSrc)) {
      emit('iframe_skipped', {
        iframeId: target.id,
        reason: 'already_up_to_date',
      });
      return result;
    }

    // Apply before initial navigation for data-src, or update src when parameters change
    if (dataSrc || result.mutated || !attrSrc) {
      let iframeOrigin = '';
      try {
        iframeOrigin = new URL(desiredSrc).origin;
      } catch {
        iframeOrigin = '';
      }
      if (el.addEventListener && el.getAttribute('data-tps-load-bound') !== '1') {
        el.setAttribute('data-tps-load-bound', '1');
        el.addEventListener(
          'load',
          () => {
            emit('iframe_loaded', {
              iframeId: target.id,
              iframeOrigin,
            });
          },
          { once: true }
        );
      }
      el.setAttribute('src', desiredSrc);
      if (dataSrc && el.removeAttribute) {
        el.removeAttribute('data-src');
      }
      el.setAttribute('data-tps-utm-applied', desiredSrc);
      emit('iframe_transformed', {
        iframeId: target.id,
        iframeOrigin,
        status: result.status,
        mutated: result.mutated,
        promotedFromDataSrc: Boolean(dataSrc),
        appliedKeys: Object.keys(result.appliedParams),
      });
    }

    return result;
  };

  const applyAllTargets = (): UtmTransformResult[] => {
    const landingHref = env.getLocationHref();
    if (!landingHref) return [];

    persistIncomingParams(landingHref);
    const effectiveUrl = buildEffectiveLandingUrl(landingHref);

    const results: UtmTransformResult[] = [];
    const seenIds = new Set<string>();
    for (const target of config.iframes || []) {
      if (!target.id || seenIds.has(target.id)) continue;
      seenIds.add(target.id);
      const r = processIframeTarget(target, effectiveUrl);
      if (r) results.push(r);
    }
    return results;
  };

  const stopObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (observerTimer && env.clearTimeoutFn) {
      env.clearTimeoutFn(observerTimer);
      observerTimer = null;
    }
  };

  const startBoundedObserver = () => {
    stopObserver();
    if (config.observer?.enabled === false) return;
    if (!env.createMutationObserver) return;
    const root = env.getDocumentRoot();
    if (!root) return;

    const maxMutations = Math.min(Math.max(config.observer?.maxMutations ?? 50, 1), 250);
    const timeoutMs = Math.min(Math.max(config.observer?.timeoutMs ?? 15_000, 500), 60_000);
    mutationCount = 0;

    observer = env.createMutationObserver(() => {
      if (destroyed) {
        stopObserver();
        return;
      }
      mutationCount++;
      applyAllTargets();
      if (mutationCount >= maxMutations) {
        stopObserver();
      }
    });

    observer.observe(root, { childList: true, subtree: true });

    if (env.setTimeoutFn) {
      observerTimer = env.setTimeoutFn(() => {
        stopObserver();
      }, timeoutMs);
    }
  };

  const flush = async (): Promise<number> => {
    if (!isConsentAllowed()) return 0;
    if (!config.telemetry?.enabled || !config.telemetry.collectorUrl || !env.sendBatch) {
      return 0;
    }
    if (queue.length === 0) return 0;
    const batch = queue.splice(0, Math.min(queue.length, 50));
    const consentState = consentRequired ? (consentGranted ? 'granted' : 'denied') : 'not_required';
    const mappedEvents = batch.map((evt) => ({
      event_id: evt.id,
      event_type: COLLECTOR_EVENT_MAP[evt.type] || evt.type,
      event_source: 'sdk',
      session_id: evt.sessionId,
      page_url: evt.pageUrl,
      iframe_dom_id: typeof evt.payload.iframeId === 'string' ? evt.payload.iframeId : '',
      iframe_origin: typeof evt.payload.iframeOrigin === 'string' ? evt.payload.iframeOrigin : '',
      consent_state: consentState,
      is_test: config.telemetry?.isTest === true,
      occurred_at: evt.timestamp,
      payload: {
        ...evt.payload,
        sdk_version: SDK_VERSION,
      },
    }));

    await env.sendBatch(
      config.telemetry.collectorUrl,
      JSON.stringify({
        sdk_version: SDK_VERSION,
        project_key: config.projectKey,
        is_test: config.telemetry?.isTest === true,
        events: mappedEvents,
      })
    );
    return batch.length;
  };

  const instance: TpsUtmSdkInstance = {
    version: SDK_VERSION,

    init() {
      destroyed = false;
      emit('sdk_initialized', {
        targetCount: (config.iframes || []).length,
        consentRequired,
        consentGranted,
      });
      emit('landing_open', { targetCount: (config.iframes || []).length });
      emit('page_view', {});
      const results = applyAllTargets();
      startBoundedObserver();
      return results;
    },

    reinit(overrides) {
      if (overrides) {
        config = { ...config, ...overrides };
        if (typeof overrides.consentRequired === 'boolean') {
          consentRequired = overrides.consentRequired;
        }
        if (typeof overrides.consentGranted === 'boolean') {
          consentGranted = overrides.consentGranted;
        }
      }
      emit('spa_reinitialized', { href: env.getLocationHref() });
      emit('page_view', {});
      const results = applyAllTargets();
      startBoundedObserver();
      return results;
    },

    setConsent(granted: boolean) {
      consentGranted = Boolean(granted);
      if (!isConsentAllowed()) {
        clearPersistedTouches();
        queue.length = 0; // Drop unsent telemetry immediately on revocation
      }
      emit('consent_changed', {
        consentRequired,
        consentGranted,
        allowed: isConsentAllowed(),
      });
      if (isConsentAllowed()) {
        emit('landing_open', { afterConsent: true });
        emit('page_view', { afterConsent: true });
        applyAllTargets();
      }
    },

    getConsentState() {
      return {
        required: consentRequired,
        granted: consentGranted,
        allowed: isConsentAllowed(),
      };
    },

    getSessionId,

    trackPageView(pageUrl?: string) {
      emit('page_view', {}, pageUrl);
    },

    trackCtaClick(label: string, href?: string) {
      let ctaHrefHost = '';
      if (href) {
        try {
          ctaHrefHost = new URL(href).hostname;
        } catch {
          ctaHrefHost = '';
        }
      }
      emit('cta_click', {
        cta_label: (label || '').slice(0, 80),
        cta_href_host: ctaHrefHost,
      });
    },

    trackIframeLoaded(iframeId: string, iframeOrigin?: string) {
      emit('iframe_loaded', {
        iframeId: (iframeId || '').slice(0, 80),
        iframeOrigin: (iframeOrigin || '').slice(0, 160),
      });
    },

    attachPostMessageBridge(opts) {
      if (typeof window === 'undefined') return () => {};
      const expected = opts.expectedOrigin.toLowerCase();
      const onMessage = (e: MessageEvent) => {
        if (destroyed || !isConsentAllowed()) return;
        if (!e.origin || e.origin.toLowerCase() !== expected) return;
        const iframeEl = env.getElementById(opts.iframeId);
        if (!iframeEl || (iframeEl.contentWindow && e.source !== iframeEl.contentWindow)) return;
        const d = e.data as Record<string, unknown> | null;
        if (!d || d.schema !== 'tps.iframe.v1') return;
        const kind = d.event_type;
        if (kind !== 'iframe_ready' && kind !== 'client_form_submit') return;
        const payload = JSON.stringify({
          schema: 'tps.iframe.v1',
          project_key: config.projectKey,
          event_type: kind,
          event_id: typeof d.event_id === 'string' ? d.event_id : makeEventId(now(), ++eventSeq),
          iframe_dom_id: opts.iframeId,
          iframe_origin: e.origin,
          correlation_token: opts.correlationToken,
          session_id: getSessionId(),
          page_url: env.getLocationHref(),
          is_test: config.telemetry?.isTest === true,
        });
        if (kind === 'iframe_ready') {
          emit('iframe_ready', { iframeId: opts.iframeId, iframeOrigin: e.origin });
        }
        if (env.sendBatch) void env.sendBatch(opts.endpointUrl, payload);
      };
      window.addEventListener('message', onMessage);
      return () => window.removeEventListener('message', onMessage);
    },

    getStoredTouches() {
      const k = keys();
      return {
        firstTouch: readRecord(env.localStorage, k.first),
        lastTouch: readRecord(env.localStorage, k.last),
        sessionTouch: readRecord(env.sessionStorage, k.session),
      };
    },

    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    getQueuedEvents() {
      return [...queue];
    },

    flush,

    destroy() {
      destroyed = true;
      stopObserver();
      listeners.clear();
    },
  };

  return instance;
}

// Auto-attach global factory in browser builds
declare global {
  interface Window {
    TPSUtmSDK?: {
      version: string;
      create: typeof createTpsUtmSdk;
      instance: TpsUtmSdkInstance | null;
      init: (config: SdkConfig) => TpsUtmSdkInstance;
      reinit: (overrides?: Partial<SdkConfig>) => UtmTransformResult[];
      setConsent: (granted: boolean) => void;
    };
  }
}

if (typeof window !== 'undefined') {
  let activeInstance: TpsUtmSdkInstance | null = null;
  window.TPSUtmSDK = {
    version: SDK_VERSION,
    create: createTpsUtmSdk,
    get instance() {
      return activeInstance;
    },
    set instance(val: TpsUtmSdkInstance | null) {
      activeInstance = val;
    },
    init(cfg: SdkConfig) {
      if (activeInstance) activeInstance.destroy();
      activeInstance = createTpsUtmSdk(cfg);
      activeInstance.init();
      return activeInstance;
    },
    reinit(overrides?: Partial<SdkConfig>) {
      return activeInstance ? activeInstance.reinit(overrides) : [];
    },
    setConsent(granted: boolean) {
      if (activeInstance) activeInstance.setConsent(granted);
    },
  };
}
