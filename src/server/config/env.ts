export type EnvironmentProfile = 'local' | 'demo' | 'staging' | 'production';

export interface SafeRuntimeConfig {
  appName: string;
  targetVersion: string;
  specRevision: string;
  author: string;
  authorUrl: string;
  profile: EnvironmentProfile;
  timezone: string;
  port: number;
  dbPath: string;
  demoProfileEnabled: boolean;
  mfaVerificationEnabled: boolean;
  playwrightWorkerEnabled: boolean;
  playwrightWorkerUrl: string;
  playwrightWorkerToken: string;
  workerMaxConcurrency: number;
  workerDefaultTimeoutMs: number;
  workerAllowedTestOrigins: string[];
  allowUnsignedUpdates: boolean;
  trustedUpdatePublicKey: string;
}

const VALID_PROFILES: readonly EnvironmentProfile[] = [
  'local',
  'demo',
  'staging',
  'production',
];

export function resolveEnvironmentProfile(raw?: string): EnvironmentProfile {
  const normalized = (raw || 'local').trim().toLowerCase();
  if ((VALID_PROFILES as readonly string[]).includes(normalized)) {
    return normalized as EnvironmentProfile;
  }
  return 'local';
}

export function validateEnvironmentConfig(
  env: Record<string, string | undefined>
): SafeRuntimeConfig {
  const profile = resolveEnvironmentProfile(env.APP_ENV || env.NODE_ENV);
  const demoProfileEnabled = (env.DEMO_PROFILE_ENABLED || 'false').toLowerCase() === 'true';

  // Enforce Master Rule #1 from Batch 01 onward: production MUST reject demo fixtures
  if (profile === 'production' && demoProfileEnabled) {
    throw new Error(
      'SECURITY_CONFIG_ERROR: DEMO_PROFILE_ENABLED cannot be enabled when APP_ENV=production.'
    );
  }

  const allowUnsignedUpdates = (env.ALLOW_UNSIGNED_UPDATES || 'false').toLowerCase() === 'true';
  if (profile === 'production' && allowUnsignedUpdates) {
    throw new Error(
      'SECURITY_CONFIG_ERROR: ALLOW_UNSIGNED_UPDATES cannot be enabled when APP_ENV=production.'
    );
  }

  const rawTestOrigins = (env.WORKER_ALLOWED_TEST_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  // Never permit isolated local test-origin overrides in production
  if (profile === 'production' && rawTestOrigins.length > 0) {
    throw new Error(
      'SECURITY_CONFIG_ERROR: WORKER_ALLOWED_TEST_ORIGINS cannot be set when APP_ENV=production.'
    );
  }

  const workerAllowedTestOrigins: string[] = [];
  for (const rawOrigin of rawTestOrigins) {
    try {
      const parsed = new URL(rawOrigin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        workerAllowedTestOrigins.push(parsed.origin.toLowerCase());
      }
    } catch {
      // Ignore malformed origin entries
    }
  }

  const parsedPort = Number(env.PORT || 3000);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;

  const parsedConcurrency = Number(env.WORKER_MAX_CONCURRENCY || 2);
  const workerMaxConcurrency =
    Number.isInteger(parsedConcurrency) && parsedConcurrency >= 1 && parsedConcurrency <= 8
      ? parsedConcurrency
      : 2;

  const parsedTimeout = Number(env.WORKER_DEFAULT_TIMEOUT_MS || 15000);
  const workerDefaultTimeoutMs =
    Number.isInteger(parsedTimeout) && parsedTimeout >= 3000 && parsedTimeout <= 30000
      ? parsedTimeout
      : 15000;

  return {
    appName: 'TPS-UTM-Param Expert',
    targetVersion: '1.0.0',
    specRevision: '1.1',
    author: 'Tejinder Pal Singh',
    authorUrl: 'www.tezizone.in',
    profile,
    timezone: env.APP_TIMEZONE || 'Asia/Kolkata',
    port,
    dbPath: env.SQLITE_DB_PATH || 'data/tps_utm_expert.sqlite',
    demoProfileEnabled,
    mfaVerificationEnabled:
      (env.MFA_VERIFICATION_ENABLED || 'false').toLowerCase() === 'true',
    playwrightWorkerEnabled:
      (env.PLAYWRIGHT_WORKER_ENABLED || 'false').toLowerCase() === 'true',
    playwrightWorkerUrl: (env.PLAYWRIGHT_WORKER_URL || '').trim(),
    playwrightWorkerToken: (env.PLAYWRIGHT_WORKER_TOKEN || '').trim(),
    workerMaxConcurrency,
    workerDefaultTimeoutMs,
    workerAllowedTestOrigins,
    allowUnsignedUpdates,
    trustedUpdatePublicKey: (env.UPDATE_SIGNING_PUBLIC_KEY || '').trim(),
  };
}
