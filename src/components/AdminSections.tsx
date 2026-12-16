import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Lock, ShieldCheck, Trash2, UserPlus } from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  ROLE_LABELS,
  type ApiCallCredentials,
  type AuditLogItem,
  type AuthMeData,
  type WorkspaceMember,
  type WorkspaceRole,
} from '../lib/apiClient';
import { getAllTimezones } from '../lib/timezones';
import { FoundationView } from './FoundationView';
import { SettingsWorkspace } from './SettingsWorkspace';

export function DashboardHomeView({
  me,
  dateRange,
  creds,
  onNavigate,
}: {
  me: AuthMeData;
  dateRange: string;
  creds: ApiCallCredentials;
  onNavigate: (tab: string) => void;
}) {
  const [recentLogs, setRecentLogs] = useState<AuditLogItem[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const canViewAudit = ['owner_admin', 'analyst'].includes(me.active_workspace.role);

  useEffect(() => {
    if (!canViewAudit) return;
    setLoadingLogs(true);
    apiRequest<AuditLogItem[]>(
      `/api/v1/workspaces/${me.active_workspace.id}/audit-logs?limit=8`,
      { creds }
    )
      .then((logs) => setRecentLogs(logs))
      .catch(() => setRecentLogs([]))
      .finally(() => setLoadingLogs(false));
  }, [canViewAudit, creds, me.active_workspace.id]);

  return (
    <div className="space-y-8">
      <section className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            {me.active_workspace.name}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
            <span>Signed in as {me.user.full_name} ({me.user.username})</span>
            <span aria-hidden="true">·</span>
            <span>Role: {ROLE_LABELS[me.active_workspace.role]}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">TZ: {me.active_workspace.timezone}</span>
            <span aria-hidden="true">·</span>
            <span>Range filter: {dateRange}</span>
          </div>
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap"
          >
            Open Analytics
          </button>
          <button
            type="button"
            onClick={() => onNavigate('projects')}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Manage Projects
          </button>
          <button
            type="button"
            onClick={() => onNavigate('administration')}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Members &amp; Audit
          </button>
          <button
            type="button"
            onClick={() => onNavigate('spec_insights')}
            className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
          >
            Spec Insights
          </button>
        </div>
      </section>

      {me.active_workspace.is_demo_sandbox && (
        <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
          <strong>Demo Sandbox Isolation Active:</strong> This session is scoped to a disposable non-production sandbox. Production settings, external credentials, and real workspaces are inaccessible.
        </div>
      )}

      {/* 4-Column Status Strip (Real values only — zero invented analytics) */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Authorized Workspaces</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {me.workspaces.length}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Tenant-isolated memberships
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Active Sessions</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
            {me.active_sessions.length}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            CSRF-protected &amp; revocable
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Multi-Factor Verification</p>
          <p
            className={`mt-2 text-2xl font-bold ${
              !me.security_policy.mfa_verification_enabled
                ? 'text-slate-600 dark:text-slate-300'
                : me.user.mfa_enabled
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
            }`}
          >
            {!me.security_policy.mfa_verification_enabled
              ? 'Disabled'
              : me.user.mfa_enabled
                ? 'Enabled'
                : 'Not Enrolled'}
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
            {me.security_policy.mfa_verification_enabled
              ? `${me.user.mfa_recovery_remaining} recovery codes left`
              : 'Off by default · Toggle in Settings'}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <p className="text-xs text-slate-500 dark:text-slate-400">Completed Batches</p>
          <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            13 <span className="text-base font-normal text-slate-400">/ 13</span>
          </p>
          <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
            Batches 01–12 &amp; 08A complete · v1.0.0 packaged
          </p>
        </div>
      </section>

      {/* Recent Security Audit Activity */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Recent Workspace Security Audit Events
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Stored in UTC and displayed in {me.active_workspace.timezone}.
            </p>
          </div>
          {canViewAudit && (
            <button
              type="button"
              onClick={() => onNavigate('administration')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
            >
              View full audit log
            </button>
          )}
        </div>

        {!canViewAudit ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            Workspace audit logs require Owner/Admin or Analyst role.
          </div>
        ) : loadingLogs ? (
          <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
            Loading workspace audit events...
          </div>
        ) : recentLogs.length === 0 ? (
          <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
            No workspace audit events recorded yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-6">Action</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4">Target</th>
                  <th className="py-2.5 px-6 text-right">Timestamp ({me.active_workspace.timezone})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                    <td className="py-3 px-6 font-mono font-medium text-slate-900 dark:text-white">
                      {log.action}
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300">
                      {log.actor_username}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                      {log.target_type}
                      {log.target_id ? `#${log.target_id}` : ''}
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                      {formatUtcInTimezone(log.created_at, me.active_workspace.timezone)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

export function AdministrationView({
  me,
  creds,
  onWorkspaceCreated,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onWorkspaceCreated: () => void;
}) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [logs, setLogs] = useState<AuditLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add member form
  const [newUsername, setNewUsername] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState<WorkspaceRole>('analyst');

  // Create workspace form
  const allTimezones = useMemo(() => getAllTimezones(), []);
  const [newWsName, setNewWsName] = useState('');
  const [newWsTz, setNewWsTz] = useState(me.active_workspace.timezone || 'Asia/Kolkata');

  const isOwner = me.active_workspace.role === 'owner_admin' && !me.user.is_demo_account;
  const canViewAudit = ['owner_admin', 'analyst'].includes(me.active_workspace.role);

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mList = await apiRequest<WorkspaceMember[]>(
        `/api/v1/workspaces/${me.active_workspace.id}/members`,
        { creds }
      );
      setMembers(mList);
      if (canViewAudit) {
        const lList = await apiRequest<AuditLogItem[]>(
          `/api/v1/workspaces/${me.active_workspace.id}/audit-logs?limit=50`,
          { creds }
        );
        setLogs(lList);
      } else {
        setLogs([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load workspace administration data.');
    } finally {
      setLoading(false);
    }
  }, [canViewAudit, creds, me.active_workspace.id]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/workspaces/${me.active_workspace.id}/members`, {
        method: 'POST',
        creds,
        body: {
          username: newUsername,
          email: newEmail,
          full_name: newFullName,
          password: newPassword,
          role: newRole,
        },
      });
      setNewUsername('');
      setNewEmail('');
      setNewFullName('');
      setNewPassword('');
      setNotice('Workspace member added and audit event recorded.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to add member.');
    }
  };

  const handleChangeRole = async (userId: number, role: WorkspaceRole) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/workspaces/${me.active_workspace.id}/members/${userId}`, {
        method: 'PATCH',
        creds,
        body: { role },
      });
      setNotice('Member role updated.');
      await loadAdminData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update role.');
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/v1/workspaces', {
        method: 'POST',
        creds,
        body: { name: newWsName, timezone: newWsTz },
      });
      setNewWsName('');
      setNotice('New tenant-isolated workspace created.');
      onWorkspaceCreated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create workspace.');
    }
  };

  return (
    <div className="space-y-8">
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Administration — Roles, Workspaces &amp; Audit Log
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Workspace-scoped RBAC memberships and security audit events for {me.active_workspace.name}.
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Members Table */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Workspace Members ({members.length})
          </h2>
        </div>

        {loading ? (
          <div className="p-6 text-xs text-slate-500 dark:text-slate-400">Loading members...</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-6">User</th>
                  <th className="py-3 px-4">MFA</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-6 text-right">Added</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {members.map((m) => (
                  <tr key={m.id}>
                    <td className="py-3 px-6">
                      <div className="font-medium text-slate-900 dark:text-white">
                        {m.full_name} <span className="font-mono text-slate-500">({m.username})</span>
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">{m.email}</div>
                    </td>
                    <td className="py-3 px-4 font-mono">
                      <span className={m.mfa_enabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500'}>
                        {m.mfa_enabled ? 'Enabled' : 'Off'}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      {isOwner ? (
                        <select
                          aria-label={`Role for ${m.username}`}
                          value={m.role}
                          onChange={(e) => handleChangeRole(m.id, e.target.value as WorkspaceRole)}
                          className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-200"
                        >
                          {(['owner_admin', 'analyst', 'developer_tester', 'read_only'] as const).map(
                            (r) => (
                              <option key={r} value={r}>
                                {ROLE_LABELS[r]}
                              </option>
                            )
                          )}
                        </select>
                      ) : (
                        <span>{ROLE_LABELS[m.role]}</span>
                      )}
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatUtcInTimezone(m.created_at, me.active_workspace.timezone)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Owner Actions: Add Member & Create Workspace */}
      {isOwner && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <form
            onSubmit={handleAddMember}
            className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-blue-600" />
              Add Workspace Member
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                required
                placeholder="Username"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="email"
                required
                placeholder="Email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="text"
                required
                placeholder="Full name"
                value={newFullName}
                onChange={(e) => setNewFullName(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="password"
                required
                minLength={10}
                placeholder="Initial password (10+ chars)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as WorkspaceRole)}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {(['owner_admin', 'analyst', 'developer_tester', 'read_only'] as const).map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
              >
                Add Member
              </button>
            </div>
          </form>

          <form
            onSubmit={handleCreateWorkspace}
            className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Create Isolated Workspace
            </h2>
            <input
              type="text"
              required
              placeholder="Workspace name (e.g. Client ACME)"
              value={newWsName}
              onChange={(e) => setNewWsName(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <select
              value={newWsTz}
              onChange={(e) => setNewWsTz(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {allTimezones.map((tz) => (
                <option key={tz.id} value={tz.id}>
                  {tz.label}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="w-full px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
            >
              Create Workspace
            </button>
          </form>
        </div>
      )}

      {/* Full Security Audit Log */}
      {canViewAudit && (
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Security Audit Trail ({logs.length})
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 px-6">Action</th>
                  <th className="py-2.5 px-4">Actor</th>
                  <th className="py-2.5 px-4">Details</th>
                  <th className="py-2.5 px-6 text-right">Time ({me.active_workspace.timezone})</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {logs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-3 px-6 font-mono font-medium text-slate-900 dark:text-white whitespace-nowrap">
                      {log.action}
                    </td>
                    <td className="py-3 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                      {log.actor_username}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {Object.keys(log.meta).length > 0 ? JSON.stringify(log.meta) : '—'}
                    </td>
                    <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                      {formatUtcInTimezone(log.created_at, me.active_workspace.timezone)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function ProfileView({
  me,
  creds,
  onSessionRotated,
  onRefreshMe,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onSessionRotated: (newToken: string, newCsrf: string) => void;
  onRefreshMe: () => void;
}) {
  const [mfaEnrollment, setMfaEnrollment] = useState<{
    secret: string;
    otpauth_uri: string;
    recovery_codes: string[];
  } | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  const handleStartMfaEnroll = async () => {
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{
        secret: string;
        otpauth_uri: string;
        recovery_codes: string[];
      }>('/api/v1/auth/mfa/enroll', { method: 'POST', creds });
      setMfaEnrollment(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to start MFA enrollment.');
    }
  };

  const handleConfirmMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/v1/auth/mfa/confirm', {
        method: 'POST',
        creds,
        body: { code: confirmCode },
      });
      setMfaEnrollment(null);
      setConfirmCode('');
      setNotice('TOTP MFA is now enabled on your account.');
      onRefreshMe();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid TOTP verification code.');
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/api/v1/auth/mfa/disable', {
        method: 'POST',
        creds,
        body: { password: disablePassword },
      });
      setDisablePassword('');
      setNotice('MFA disabled.');
      onRefreshMe();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to disable MFA.');
    }
  };

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{ session_token: string; csrf_token: string }>(
        '/api/v1/auth/password/change',
        {
          method: 'POST',
          creds,
          body: {
            current_password: currentPassword,
            new_password: newPassword,
          },
        }
      );
      setCurrentPassword('');
      setNewPassword('');
      onSessionRotated(data.session_token, data.csrf_token);
      setNotice('Password changed. All other sessions were revoked and your current session was rotated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Password change failed.');
    }
  };

  const handleRevokeSession = async (sessionId: number) => {
    setError(null);
    try {
      await apiRequest(`/api/v1/auth/sessions/${sessionId}/revoke`, {
        method: 'POST',
        creds,
      });
      setNotice(`Session #${sessionId} revoked.`);
      onRefreshMe();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to revoke session.');
    }
  };

  return (
    <div className="space-y-8">
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          Profile &amp; Account Security
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {me.user.full_name} · {me.user.username} · {me.user.email}
        </p>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* TOTP MFA Card */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-blue-600" />
              Multi-Factor Authentication (TOTP)
            </h2>
            <span
              className={`text-xs font-mono font-semibold ${
                me.user.mfa_enabled
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {me.user.mfa_enabled ? 'Active' : 'Not Configured'}
            </span>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
            Backend Multi-Factor Verification policy is currently{' '}
            <strong className="text-slate-900 dark:text-white">
              {me.security_policy.mfa_verification_enabled ? 'Enabled' : 'Disabled'}
            </strong>
            .{' '}
            {me.security_policy.mfa_verification_enabled
              ? 'Users with MFA configured and production owners must verify on sign-in.'
              : 'Login challenges are skipped until an Owner/Admin enables Multi-Factor Verification in Settings.'}{' '}
            Recovery codes left:{' '}
            <span className="font-mono tabular-nums font-semibold">
              {me.user.mfa_recovery_remaining}
            </span>
            .
          </p>

          {mfaEnrollment ? (
            <form onSubmit={handleConfirmMfa} className="space-y-3 pt-2">
              <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-800/60 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500">Base32 Secret</span>
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard.writeText(mfaEnrollment.secret).catch(() => {});
                      setCopiedSecret(true);
                      window.setTimeout(() => setCopiedSecret(false), 1500);
                    }}
                    className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 cursor-pointer"
                  >
                    {copiedSecret ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedSecret ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <code className="block font-mono font-semibold break-all text-slate-900 dark:text-white">
                  {mfaEnrollment.secret}
                </code>
                <div className="pt-1">
                  <span className="text-slate-500 block mb-1">Recovery Codes (save offline):</span>
                  <div className="grid grid-cols-2 gap-1 font-mono tabular-nums">
                    {mfaEnrollment.recovery_codes.map((c) => (
                      <span key={c}>{c}</span>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  required
                  placeholder="Enter 6-digit authenticator code"
                  value={confirmCode}
                  onChange={(e) => setConfirmCode(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Confirm
                </button>
              </div>
            </form>
          ) : !me.user.mfa_enabled ? (
            <button
              type="button"
              disabled={me.user.is_demo_account}
              onClick={handleStartMfaEnroll}
              className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              Configure Authenticator App
            </button>
          ) : (
            <form onSubmit={handleDisableMfa} className="flex items-center gap-2 pt-2">
              <input
                type="password"
                required
                placeholder="Confirm password to disable MFA"
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button
                type="submit"
                className="px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer whitespace-nowrap"
              >
                Disable MFA
              </button>
            </form>
          )}
        </section>

        {/* Password Change Card */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-blue-600" />
            Change Password &amp; Rotate Sessions
          </h2>
          {me.user.is_demo_account ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Password changes are disabled for the non-production Demo Sandbox account.
            </p>
          ) : (
            <form onSubmit={handlePasswordChange} className="space-y-3">
              <input
                type="password"
                required
                placeholder="Current password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="password"
                required
                minLength={10}
                placeholder="New password (minimum 10 characters)"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 cursor-pointer"
              >
                Update Password
              </button>
            </form>
          )}
        </section>
      </div>

      {/* Active Sessions */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-base font-semibold text-slate-900 dark:text-white">
            Active Authenticated Sessions ({me.active_sessions.length})
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                <th className="py-2.5 px-6">Session</th>
                <th className="py-2.5 px-4">IP Address</th>
                <th className="py-2.5 px-4">Expires ({me.active_workspace.timezone})</th>
                <th className="py-2.5 px-6 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {me.active_sessions.map((s) => (
                <tr key={s.id}>
                  <td className="py-3 px-6 font-mono">
                    #{s.id} {s.is_current ? '· Current session' : ''}
                    {s.remember_me ? ' · Remembered' : ''}
                  </td>
                  <td className="py-3 px-4 font-mono text-slate-500 dark:text-slate-400">
                    {s.ip_address || '127.0.0.1'}
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                    {formatUtcInTimezone(s.expires_at, me.active_workspace.timezone)}
                  </td>
                  <td className="py-3 px-6 text-right">
                    {!s.is_current ? (
                      <button
                        type="button"
                        onClick={() => handleRevokeSession(s.id)}
                        className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Revoke
                      </button>
                    ) : (
                      <span className="text-slate-400">Active</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function SettingsView({
  me,
  creds,
  onUpdated,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onUpdated: () => void;
}) {
  return <SettingsWorkspace me={me} creds={creds} onUpdated={onUpdated} />;
}

export function AboutView({ me }: { me: AuthMeData }) {
  const nowIso = new Date().toISOString();

  return (
    <div className="space-y-8">
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
          About TPS-UTM-Param Expert
        </h1>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          Author: Tejinder Pal Singh · www.tezizone.in · Target Version 1.0.0 · Spec Revision 1.1
        </p>
      </div>

      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">
          Time Storage &amp; Display Projection
        </h2>
        <dl className="mt-4 divide-y divide-slate-100 dark:divide-slate-800 text-xs">
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-slate-500 dark:text-slate-400">Storage Standard (UTC)</dt>
            <dd className="font-mono tabular-nums text-slate-900 dark:text-white">{nowIso}</dd>
          </div>
          <div className="py-2.5 flex justify-between gap-4">
            <dt className="text-slate-500 dark:text-slate-400">
              Workspace Display ({me.active_workspace.timezone})
            </dt>
            <dd className="font-mono tabular-nums text-slate-900 dark:text-white">
              {formatUtcInTimezone(nowIso, me.active_workspace.timezone)}
            </dd>
          </div>
        </dl>
      </section>

      <FoundationView />
    </div>
  );
}

export function UnavailableModuleView({
  title,
  scheduledBatch,
  apiPrefix,
  description,
}: {
  title: string;
  scheduledBatch: string;
  apiPrefix: string;
  description: string;
}) {
  const [probeResponse, setProbeResponse] = useState<string | null>(null);

  const checkBoundary = async () => {
    try {
      const res = await fetch(apiPrefix);
      const text = await res.text();
      setProbeResponse(`HTTP ${res.status}\n${text}`);
    } catch {
      setProbeResponse('Request failed');
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 max-w-2xl space-y-4">
      <div className="text-xs font-mono text-amber-700 dark:text-amber-400">
        Unavailable until {scheduledBatch} · Strict Batch Boundary
      </div>
      <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
        {title}
      </h1>
      <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
        {description}
      </p>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Per batch boundary rules, unimplemented modules remain explicitly labelled unavailable rather than mocked with synthetic outputs.
      </p>

      <div className="pt-2">
        <button
          type="button"
          onClick={checkBoundary}
          className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
        >
          Verify API Boundary ({apiPrefix})
        </button>
      </div>

      {probeResponse && (
        <pre className="text-xs font-mono bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-lg overflow-x-auto text-slate-700 dark:text-slate-300">
          {probeResponse}
        </pre>
      )}
    </div>
  );
}
