import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  Lock,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
} from '../lib/apiClient';

type OperationsTab = 'audit' | 'backups' | 'updates' | 'release';

interface HardeningCheck {
  id: string;
  category: string;
  title: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  remediation?: string;
}

interface HardeningReport {
  checked_at_utc: string;
  app_version: string;
  profile: string;
  summary: {
    total: number;
    pass: number;
    warn: number;
    fail: number;
  };
  checks: HardeningCheck[];
}

interface BackupItem {
  id: number;
  workspace_id: number | null;
  scope: 'workspace' | 'full_instance';
  schema_version: string;
  app_version: string;
  migrations_count: number;
  row_counts: Record<string, number>;
  sha256: string;
  signature_hmac: string;
  byte_size: number;
  verification_status: 'verified' | 'tampered' | 'failed';
  last_rehearsal_status: string;
  last_rehearsal_summary: string;
  last_rehearsed_at: string | null;
  notes: string;
  created_at: string;
}

interface UpdateReleaseItem {
  id: number;
  workspace_id: number;
  version: string;
  channel: 'stable' | 'security_patch';
  source_url: string;
  trusted_source: boolean;
  artifact_sha256: string;
  signature_alg: 'ed25519' | 'hmac-sha256' | 'none';
  signature_valid: boolean;
  release_notes: string;
  status: string;
  block_reason: string;
  preflight_backup_id: number | null;
  rollback_rehearsed_at: string | null;
  created_at: string;
  applied_at: string | null;
}

interface UpdateCenterState {
  current_version: string;
  policy: {
    allow_unsigned_updates: boolean;
    has_trusted_public_key: boolean;
    trusted_hosts: string[];
  };
  releases: UpdateReleaseItem[];
}

interface ReleaseReadinessData {
  checked_at_utc: string;
  app_name: string;
  version: string;
  spec_revision: string;
  author: string;
  author_url: string;
  modules_active: number;
  modules_total: number;
  migrations_applied: number;
  migrations_total: number;
  sdk_gzip_bytes: number;
  sdk_within_budget: boolean;
  dist_built: boolean;
  release_classification: 'ready_for_tested_node_runtime' | 'blocked';
  environment_scope: {
    verified_runtime: string;
    target_lamp_note: string;
    blocked_external_runtimes: string[];
  };
  dependencies: Array<{ name: string; version: string; scope: 'runtime' | 'dev' }>;
  gates: Array<{ id: string; title: string; status: 'pass' | 'warn' | 'fail'; detail: string }>;
}

export function OperationsView({
  me,
  creds,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
}) {
  const [activeTab, setActiveTab] = useState<OperationsTab>('audit');
  const [auditReport, setAuditReport] = useState<HardeningReport | null>(null);
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const [updateState, setUpdateState] = useState<UpdateCenterState | null>(null);
  const [releaseState, setReleaseState] = useState<ReleaseReadinessData | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Backup form
  const [backupScope, setBackupScope] = useState<'workspace' | 'full_instance'>('workspace');
  const [backupNotes, setBackupNotes] = useState('');

  // Update manifest verifier form
  const [manifestVersion, setManifestVersion] = useState('1.0.1');
  const [manifestChannel, setManifestChannel] = useState<'stable' | 'security_patch'>('security_patch');
  const [manifestSourceUrl, setManifestSourceUrl] = useState(
    'https://releases.tezizone.in/tps-utm-expert/v1.0.1.tar.gz'
  );
  const [manifestSha256, setManifestSha256] = useState(
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  );
  const [manifestSigAlg, setManifestSigAlg] = useState<'ed25519' | 'hmac-sha256' | 'none'>('ed25519');
  const [manifestSigValue, setManifestSigValue] = useState('');
  const [manifestNotes, setManifestNotes] = useState('Security maintenance update');

  const workspaceId = me.active_workspace.id;
  const tz = me.active_workspace.timezone || 'Asia/Kolkata';
  const canOperate = me.active_workspace.role === 'owner_admin' && !me.user.is_demo_account;

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [auditRes, backupsRes, updatesRes, releaseRes] = await Promise.all([
        apiRequest<HardeningReport>(`/api/v1/operations/audit?workspace_id=${workspaceId}`, { creds }),
        apiRequest<{ backups: BackupItem[] }>(
          `/api/v1/operations/backups?workspace_id=${workspaceId}`,
          { creds }
        ),
        apiRequest<UpdateCenterState>(`/api/v1/operations/updates?workspace_id=${workspaceId}`, {
          creds,
        }),
        apiRequest<ReleaseReadinessData>(
          `/api/v1/operations/release-readiness?workspace_id=${workspaceId}`,
          { creds }
        ),
      ]);
      setAuditReport(auditRes);
      setBackups(backupsRes.backups || []);
      setUpdateState(updatesRes);
      setReleaseState(releaseRes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load operations & hardening data.');
    } finally {
      setLoading(false);
    }
  }, [creds, workspaceId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('create_backup');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ backup: BackupItem }>('/api/v1/operations/backups', {
        method: 'POST',
        creds,
        body: {
          workspace_id: workspaceId,
          scope: backupScope,
          notes: backupNotes,
        },
      });
      setBackupNotes('');
      setNotice(
        `Signed ${res.backup.scope} snapshot #${res.backup.id} created (${res.backup.byte_size} bytes).`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to create signed backup.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRehearseBackup = async (id: number) => {
    setBusyAction(`rehearse_${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        valid: boolean;
        rehearsal_passed: boolean;
        summary: string;
      }>(`/api/v1/operations/backups/${id}/rehearse`, {
        method: 'POST',
        creds,
        body: { workspace_id: workspaceId },
      });
      if (res.rehearsal_passed) setNotice(res.summary);
      else setError(res.summary);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore rehearsal failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadBackup = async (id: number) => {
    setBusyAction(`download_${id}`);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/operations/backups/${id}/download?workspace_id=${workspaceId}`,
        {
          headers: {
            Authorization: `Bearer ${creds.sessionToken}`,
          },
        }
      );
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `Download failed with HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tps-utm-backup-${id}.json.gz`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Verified backup snapshot #${id} downloaded.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download backup.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteBackup = async (id: number) => {
    setBusyAction(`delete_backup_${id}`);
    setError(null);
    try {
      await apiRequest(`/api/v1/operations/backups/${id}?workspace_id=${workspaceId}`, {
        method: 'DELETE',
        creds,
      });
      setNotice(`Backup snapshot #${id} removed.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete backup.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleVerifyUpdateManifest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyAction('verify_update');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ release: UpdateReleaseItem }>(
        '/api/v1/operations/updates/verify',
        {
          method: 'POST',
          creds,
          body: {
            workspace_id: workspaceId,
            version: manifestVersion,
            channel: manifestChannel,
            source_url: manifestSourceUrl,
            artifact_sha256: manifestSha256,
            signature_alg: manifestSigAlg,
            signature_value: manifestSigValue,
            release_notes: manifestNotes,
          },
        }
      );
      setNotice(`Release v${res.release.version} verified and staged for preflight apply.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Update manifest blocked by policy.');
      await loadAll();
    } finally {
      setBusyAction(null);
    }
  };

  const handleApplyUpdate = async (id: number) => {
    setBusyAction(`apply_${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ release: UpdateReleaseItem; preflightBackup: BackupItem }>(
        `/api/v1/operations/updates/${id}/apply`,
        {
          method: 'POST',
          creds,
          body: { workspace_id: workspaceId },
        }
      );
      setNotice(
        `Applied verified update v${res.release.version} after preflight backup #${res.preflightBackup.id}.`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to apply update.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollbackRehearsal = async (id: number) => {
    setBusyAction(`rollback_${id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        rehearsal_passed: boolean;
        migration_rollback_tested: string | null;
        backup_rehearsal_summary: string;
      }>(`/api/v1/operations/updates/${id}/rollback-rehearsal`, {
        method: 'POST',
        creds,
        body: { workspace_id: workspaceId },
      });
      setNotice(
        `Rollback rehearsal passed (reversible migration ${res.migration_rollback_tested || 'verified'}; ${res.backup_rehearsal_summary})`
      );
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Rollback rehearsal failed.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleGenerateReleaseManifest = async () => {
    setBusyAction('release_package');
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        manifest: {
          version: string;
          file_count: number;
          archive_sha256: string;
          signature_alg: string;
        };
      }>('/api/v1/operations/release-package', {
        method: 'POST',
        creds,
        body: { workspace_id: workspaceId, write_archive: false },
      });

      const blob = new Blob([JSON.stringify(res.manifest, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tps-utm-release-manifest-v${res.manifest.version}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setNotice(
        `Verified secret-free release manifest v${res.manifest.version} (${res.manifest.file_count} files, SHA-256 ${res.manifest.archive_sha256.slice(0, 16)}...) downloaded.`
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to generate release manifest.');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="pb-5 border-b border-slate-200 dark:border-slate-800 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
            <ShieldCheck className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            Security Hardening, Backups &amp; Update Center
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Verify runtime protections, generate signed snapshot backups with isolated restore rehearsals, and validate signed release manifests.
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-1 shrink-0">
          <button
            type="button"
            onClick={() => setActiveTab('audit')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'audit'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Hardening Audit
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('backups')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'backups'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Backups &amp; Restore ({backups.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('updates')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'updates'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Update Center ({updateState?.releases.length ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('release')}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              activeTab === 'release'
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Release Packaging
          </button>
        </div>
      </div>

      {me.user.is_demo_account && (
        <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
          <Lock className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <strong>Demo Sandbox Restrictions Active:</strong> Demo accounts can inspect read-only hardening checks but cannot generate backups, run restore rehearsals, or stage software updates.
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-xs text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 text-xs text-slate-500">
          Running live operations inspection...
        </div>
      ) : activeTab === 'audit' && auditReport ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Verified Safeguards</p>
              <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                {auditReport.summary.pass}{' '}
                <span className="text-base font-normal text-slate-400">
                  / {auditReport.summary.total}
                </span>
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Advisory Warnings</p>
              <p className="mt-2 text-3xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                {auditReport.summary.warn}
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex items-center justify-between gap-4">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Blocking Failures</p>
                <p
                  className={`mt-2 text-3xl font-bold font-mono tabular-nums ${
                    auditReport.summary.fail === 0
                      ? 'text-slate-900 dark:text-white'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {auditReport.summary.fail}
                </p>
              </div>
              <button
                type="button"
                onClick={loadAll}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Re-run Check
              </button>
            </div>
          </div>

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Runtime &amp; Storage Hardening Checks
              </h2>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                Checked {formatUtcInTimezone(auditReport.checked_at_utc, tz)} · Profile: {auditReport.profile}
              </span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {auditReport.checks.map((chk) => (
                <div key={chk.id} className="p-5 sm:px-6 flex flex-col sm:flex-row sm:items-start justify-between gap-3 text-xs">
                  <div className="space-y-1 max-w-3xl">
                    <div className="flex items-center gap-2">
                      {chk.status === 'pass' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      ) : chk.status === 'warn' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      ) : (
                        <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                      )}
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {chk.title}
                      </span>
                      <span className="text-slate-400 font-mono">· {chk.category}</span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 pl-6">{chk.detail}</p>
                    {chk.remediation && (
                      <p className="text-amber-700 dark:text-amber-300 pl-6">
                        Action: {chk.remediation}
                      </p>
                    )}
                  </div>
                  <span
                    className={`font-mono font-semibold uppercase shrink-0 ${
                      chk.status === 'pass'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : chk.status === 'warn'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {chk.status}
                  </span>
                </div>
              ))}
            </div>
          </section>
        </div>
      ) : activeTab === 'backups' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Signed Snapshot Backups ({backups.length})
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Compressed gzipped snapshots signed with HMAC-SHA256. Restore rehearsals execute in an isolated temporary in-memory database without altering live data.
              </p>
            </div>
            {backups.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No signed backups recorded yet. Create a workspace or instance snapshot on the right to verify portability and restore integrity.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {backups.map((b) => (
                  <div key={b.id} className="p-5 sm:px-6 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          Snapshot #{b.id} · {b.scope === 'full_instance' ? 'Full Instance' : 'Workspace Scope'}{' '}
                          <span className="font-mono font-normal text-slate-500">
                            ({b.byte_size.toLocaleString()} bytes)
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          SHA-256: {b.sha256.slice(0, 20)}... · Schema: {b.schema_version} · Created:{' '}
                          {formatUtcInTimezone(b.created_at, tz)}
                        </div>
                        {b.notes && (
                          <div className="text-slate-600 dark:text-slate-300">{b.notes}</div>
                        )}
                      </div>

                      {canOperate && (
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            disabled={busyAction === `rehearse_${b.id}`}
                            onClick={() => handleRehearseBackup(b.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <RotateCcw className="w-3 h-3" />
                            {busyAction === `rehearse_${b.id}` ? 'Rehearsing...' : 'Rehearse Restore'}
                          </button>
                          <button
                            type="button"
                            disabled={busyAction === `download_${b.id}`}
                            onClick={() => handleDownloadBackup(b.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <Download className="w-3 h-3" />
                            Download
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteBackup(b.id)}
                            aria-label={`Delete backup ${b.id}`}
                            className="p-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <span
                        className={`font-mono font-semibold ${
                          b.verification_status === 'verified'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        Signature: {b.verification_status}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="text-slate-600 dark:text-slate-300">
                        Restore rehearsal: <strong>{b.last_rehearsal_status}</strong>
                        {b.last_rehearsal_summary ? ` — ${b.last_rehearsal_summary}` : ''}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <Archive className="w-4 h-4 text-blue-600" />
              Create Signed Backup
            </h2>
            {!canOperate ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Only non-demo Workspace Owners/Admins can create or download snapshot backups.
              </p>
            ) : (
              <form onSubmit={handleCreateBackup} className="space-y-3.5 text-xs">
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Snapshot Scope
                  </label>
                  <select
                    value={backupScope}
                    onChange={(e) => setBackupScope(e.target.value as 'workspace' | 'full_instance')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  >
                    <option value="workspace">Active Workspace Data (Redacted Secrets)</option>
                    <option value="full_instance">Full Instance Metadata (Redacted Secrets)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Snapshot Notes
                  </label>
                  <input
                    type="text"
                    placeholder="Pre-maintenance checkpoint"
                    value={backupNotes}
                    onChange={(e) => setBackupNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busyAction === 'create_backup'}
                  className="w-full px-4 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === 'create_backup' ? 'Generating Snapshot...' : 'Create Signed Backup'}
                </button>
              </form>
            )}
          </section>
        </div>
      ) : activeTab === 'updates' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Update Verification Ledger ({updateState?.releases.length ?? 0})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Installed Version: <span className="font-mono">v{updateState?.current_version}</span> · Unsigned remote installs:{' '}
                  <strong>{updateState?.policy.allow_unsigned_updates ? 'Allowed' : 'Disabled by Default'}</strong>
                </p>
              </div>
            </div>

            {!updateState || updateState.releases.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No release manifests verified yet. Use the form on the right to verify a signed manifest from a trusted release origin.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {updateState.releases.map((rel) => (
                  <div key={rel.id} className="p-5 sm:px-6 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          v{rel.version} · {rel.channel === 'security_patch' ? 'Security Patch' : 'Stable'}{' '}
                          <span className="font-mono font-normal text-slate-500">
                            [{rel.status}]
                          </span>
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 break-all">
                          {rel.source_url} · sig={rel.signature_alg} ({rel.signature_valid ? 'valid' : 'invalid'})
                        </div>
                        {rel.block_reason && (
                          <div className="text-red-600 dark:text-red-400">
                            Blocked: {rel.block_reason}
                          </div>
                        )}
                        {rel.preflight_backup_id && (
                          <div className="text-emerald-700 dark:text-emerald-300 font-mono text-[11px]">
                            Preflight Backup: #{rel.preflight_backup_id}
                            {rel.rollback_rehearsed_at ? ` · Rollback rehearsed` : ''}
                          </div>
                        )}
                      </div>

                      {canOperate && (
                        <div className="flex items-center gap-2 shrink-0">
                          {rel.status === 'verified' && (
                            <button
                              type="button"
                              disabled={busyAction === `apply_${rel.id}`}
                              onClick={() => handleApplyUpdate(rel.id)}
                              className="px-3 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer whitespace-nowrap disabled:opacity-50"
                            >
                              {busyAction === `apply_${rel.id}` ? 'Applying...' : 'Apply (Preflight Backup)'}
                            </button>
                          )}
                          {(rel.status === 'applied' || rel.status === 'rolled_back') &&
                            rel.preflight_backup_id && (
                              <button
                                type="button"
                                disabled={busyAction === `rollback_${rel.id}`}
                                onClick={() => handleRollbackRehearsal(rel.id)}
                                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap disabled:opacity-50"
                              >
                                {busyAction === `rollback_${rel.id}`
                                  ? 'Rehearsing...'
                                  : 'Rehearse Rollback'}
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
              <UploadCloud className="w-4 h-4 text-blue-600" />
              Verify Release Manifest
            </h2>
            {!canOperate ? (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Only non-demo Workspace Owners/Admins can verify or apply software update manifests.
              </p>
            ) : (
              <form onSubmit={handleVerifyUpdateManifest} className="space-y-3 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">Version</label>
                    <input
                      type="text"
                      required
                      value={manifestVersion}
                      onChange={(e) => setManifestVersion(e.target.value)}
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">Channel</label>
                    <select
                      value={manifestChannel}
                      onChange={(e) =>
                        setManifestChannel(e.target.value as 'stable' | 'security_patch')
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="security_patch">Security Patch</option>
                      <option value="stable">Stable Release</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Trusted HTTPS Source URL
                  </label>
                  <input
                    type="url"
                    required
                    value={manifestSourceUrl}
                    onChange={(e) => setManifestSourceUrl(e.target.value)}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Artifact SHA-256 Digest
                  </label>
                  <input
                    type="text"
                    required
                    minLength={64}
                    maxLength={64}
                    value={manifestSha256}
                    onChange={(e) => setManifestSha256(e.target.value)}
                    className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Signature Algorithm
                    </label>
                    <select
                      value={manifestSigAlg}
                      onChange={(e) =>
                        setManifestSigAlg(
                          e.target.value as 'ed25519' | 'hmac-sha256' | 'none'
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="ed25519">Ed25519 Signature</option>
                      <option value="hmac-sha256">HMAC-SHA256</option>
                      <option value="none">Unsigned (Blocked)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-slate-600 dark:text-slate-300 mb-1">
                      Signature Value
                    </label>
                    <input
                      type="text"
                      value={manifestSigValue}
                      onChange={(e) => setManifestSigValue(e.target.value)}
                      placeholder="Base64 / Hex signature"
                      className="w-full px-3 py-2 font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-300 mb-1">
                    Release Notes
                  </label>
                  <input
                    type="text"
                    value={manifestNotes}
                    onChange={(e) => setManifestNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busyAction === 'verify_update'}
                  className="w-full px-4 py-2.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                >
                  {busyAction === 'verify_update' ? 'Verifying Signature...' : 'Verify Manifest'}
                </button>
              </form>
            )}
          </section>
        </div>
      ) : releaseState ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Release Classification</p>
              <p className="mt-2 text-sm font-semibold text-emerald-600 dark:text-emerald-400">
                {releaseState.release_classification === 'ready_for_tested_node_runtime'
                  ? `v${releaseState.version} Ready (Tested Runtime)`
                  : 'Blocked'}
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">Active Modules</p>
              <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {releaseState.modules_active} / {releaseState.modules_total}
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <p className="text-xs text-slate-500 dark:text-slate-400">SDK Gzip Size</p>
              <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                {(releaseState.sdk_gzip_bytes / 1024).toFixed(2)} KB
              </p>
            </div>
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Reversible Migrations</p>
                <p className="mt-2 text-2xl font-bold font-mono tabular-nums text-slate-900 dark:text-white">
                  {releaseState.migrations_applied} / {releaseState.migrations_total}
                </p>
              </div>
              {canOperate && (
                <button
                  type="button"
                  disabled={busyAction === 'release_package'}
                  onClick={handleGenerateReleaseManifest}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <PackageCheck className="w-3.5 h-3.5" />
                  {busyAction === 'release_package' ? 'Packaging...' : 'Export Manifest'}
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Release Readiness Gates
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Verified scope: {releaseState.environment_scope.verified_runtime}
                </p>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {releaseState.gates.map((gate) => (
                  <div key={gate.id} className="p-5 sm:px-6 flex items-start justify-between gap-3 text-xs">
                    <div className="space-y-1">
                      <div className="font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                        {gate.status === 'pass' ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : gate.status === 'warn' ? (
                          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                        ) : (
                          <ShieldAlert className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0" />
                        )}
                        {gate.title}
                      </div>
                      <p className="text-slate-600 dark:text-slate-300 pl-6">{gate.detail}</p>
                    </div>
                    <span className="font-mono font-semibold uppercase text-slate-600 dark:text-slate-300 shrink-0">
                      {gate.status}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5 text-xs">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Documented Runtime Blockers &amp; Dependencies
                </h2>
                <p className="mt-1 text-slate-500 dark:text-slate-400">
                  {releaseState.environment_scope.target_lamp_note}
                </p>
                <ul className="mt-3 space-y-2 text-slate-600 dark:text-slate-300">
                  {releaseState.environment_scope.blocked_external_runtimes.map((item, idx) => (
                    <li key={idx} className="flex gap-2">
                      <span className="font-mono text-amber-600 dark:text-amber-400">0{idx + 1}.</span>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
                <h3 className="font-semibold text-slate-900 dark:text-white mb-2">
                  Package Inventory ({releaseState.dependencies.length} packages)
                </h3>
                <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 font-mono text-[11px]">
                  {releaseState.dependencies.map((dep) => (
                    <div key={`${dep.scope}-${dep.name}`} className="py-1.5 flex justify-between gap-3">
                      <span className="text-slate-700 dark:text-slate-300 truncate">{dep.name}</span>
                      <span className="text-slate-500 dark:text-slate-400 shrink-0">
                        {dep.version} · {dep.scope}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>
        </div>
      ) : null}
    </div>
  );
}
