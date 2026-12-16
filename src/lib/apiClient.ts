export type WorkspaceRole = 'owner_admin' | 'analyst' | 'developer_tester' | 'read_only';

export interface InstallerStatus {
  installed: boolean;
  locked: boolean;
  installed_at: string | null;
  db_ok: boolean;
  db_engine: string;
  migrations_applied: number;
  default_timezone: string;
  profile: string;
  demo_profile_enabled: boolean;
  mfa_verification_enabled: boolean;
}

export interface WorkspaceSummary {
  id: number;
  name: string;
  slug: string;
  timezone: string;
  is_demo_sandbox: boolean;
  role: WorkspaceRole;
}

export interface SessionInfo {
  id: number;
  is_current: boolean;
  remember_me: boolean;
  mfa_verified: boolean;
  user_agent: string;
  ip_address: string;
  expires_at: string;
  created_at: string;
}

export interface MfaAllowedMethods {
  totp: boolean;
  email: boolean;
  phone: boolean;
  recovery_codes: boolean;
}

export interface VerificationChannelInfo {
  id: number;
  destination: string;
  masked: string;
  label: string;
  is_verified: boolean;
  is_primary: boolean;
  verified_at: string | null;
  updated_at: string;
}

export interface UserVerificationChannels {
  email: VerificationChannelInfo | null;
  phone: VerificationChannelInfo | null;
  preferred_method: 'totp' | 'email' | 'phone';
}

export interface AvailableMfaMethod {
  method: 'totp' | 'email' | 'phone' | 'recovery';
  label: string;
  masked_destination?: string;
  is_preferred: boolean;
}

export interface SmtpProviderPreset {
  id: string;
  label: string;
  host: string;
  port: number;
  encryption: 'tls' | 'starttls' | 'none';
  authRequired: boolean;
  usernameHint: string;
  notes: string;
}

export interface SmtpProviderConfig {
  id: number;
  workspace_id: number;
  name: string;
  provider_preset: string;
  host: string;
  port: number;
  encryption: 'tls' | 'starttls' | 'none';
  auth_required: boolean;
  username: string;
  has_password: boolean;
  password_hint: string;
  from_email: string;
  from_name: string;
  reply_to: string;
  is_default: boolean;
  enabled: boolean;
  last_test_status: string | null;
  last_test_message: string | null;
  last_tested_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuthMeData {
  user: {
    id: number;
    username: string;
    email: string;
    full_name: string;
    mfa_enabled: boolean;
    mfa_recovery_remaining: number;
    is_demo_account: boolean;
    verification_channels?: UserVerificationChannels;
  };
  session: {
    id: number;
    mfa_required: boolean;
    mfa_verified: boolean;
    expires_at: string;
    csrf_token: string;
    available_mfa_methods?: AvailableMfaMethod[];
  };
  security_policy: {
    mfa_verification_enabled: boolean;
    allowed_methods?: MfaAllowedMethods;
    source: 'database' | 'env_default';
    updated_at: string | null;
  };
  active_workspace: WorkspaceSummary;
  workspaces: WorkspaceSummary[];
  active_sessions: SessionInfo[];
}

export interface WorkspaceMember {
  id: number;
  username: string;
  email: string;
  full_name: string;
  mfa_enabled: boolean;
  is_demo_account: boolean;
  role: WorkspaceRole;
  created_at: string;
}

export interface AuditLogItem {
  id: number;
  action: string;
  target_type: string;
  target_id: string | null;
  actor_username: string;
  ip_address: string;
  meta: Record<string, unknown>;
  created_at: string;
}

export interface ApiCallCredentials {
  sessionToken: string | null;
  csrfToken: string | null;
}

export class ApiError extends Error {
  status: number;
  code: string;
  requestId?: string;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: Record<string, unknown>;
    creds?: ApiCallCredentials;
  } = {}
): Promise<T> {
  const method = options.method || 'GET';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Requested-With': 'TPS-UTM-Admin',
  };

  if (options.body) {
    headers['Content-Type'] = 'application/json';
  }
  if (options.creds?.sessionToken) {
    headers['Authorization'] = `Bearer ${options.creds.sessionToken}`;
  }
  if (
    options.creds?.csrfToken &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  ) {
    headers['X-CSRF-Token'] = options.creds.csrfToken;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  const payload = (await res.json().catch(() => ({}))) as {
    data?: T;
    error?: { code?: string; message?: string; request_id?: string };
  };

  if (!res.ok) {
    throw new ApiError(
      res.status,
      payload.error?.code || 'REQUEST_FAILED',
      payload.error?.message || `Request failed with HTTP ${res.status}`,
      payload.error?.request_id
    );
  }

  return payload.data as T;
}

export const ROLE_LABELS: Record<WorkspaceRole, string> = {
  owner_admin: 'Owner / Admin',
  analyst: 'Analyst',
  developer_tester: 'Developer / Tester',
  read_only: 'Read-only',
};

export const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export function formatUtcInTimezone(isoUtc: string, timezone = 'Asia/Kolkata'): string {
  try {
    const date = new Date(isoUtc);
    if (Number.isNaN(date.getTime())) return isoUtc;
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timezone,
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return isoUtc;
  }
}
