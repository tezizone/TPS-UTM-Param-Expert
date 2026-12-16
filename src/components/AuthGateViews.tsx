import { useMemo, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Lock, Mail, Moon, Phone, Send, ShieldCheck, Smartphone, Sun } from 'lucide-react';
import {
  ApiError,
  apiRequest,
  type AvailableMfaMethod,
  type InstallerStatus,
} from '../lib/apiClient';
import { getAllTimezones } from '../lib/timezones';

interface AuthGateProps {
  installerStatus: InstallerStatus;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onAuthenticated: (token: string, csrf: string, mfaRequired: boolean) => void;
  onInstallerCompleted: () => void;
}

interface MfaInstallBundle {
  secret: string;
  otpauth_uri: string;
  recovery_codes: string[];
  session_token: string;
  csrf_token: string;
}

export function AuthGateViews({
  installerStatus,
  darkMode,
  onToggleDarkMode,
  onAuthenticated,
  onInstallerCompleted,
}: AuthGateProps) {
  // Choose view: First-Run Installer if not yet installed, otherwise branded /admin/login
  const [viewMode, setViewMode] = useState<'installer' | 'login' | 'reset' | 'mfa'>(
    installerStatus.installed ? 'login' : 'installer'
  );

  // Installer form state
  const [ownerUsername, setOwnerUsername] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerFullName, setOwnerFullName] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [workspaceName, setWorkspaceName] = useState('Primary Workspace');
  const [timezone, setTimezone] = useState(installerStatus.default_timezone || 'Asia/Kolkata');
  const [enableMfa, setEnableMfa] = useState(false);
  const [showInstallPassword, setShowInstallPassword] = useState(false);
  const [installBundle, setInstallBundle] = useState<MfaInstallBundle | null>(null);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  // Login form state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const allTimezones = useMemo(() => getAllTimezones(), []);

  // Pending MFA challenge state (kept strictly in React state)
  const [pendingToken, setPendingToken] = useState<string | null>(null);
  const [pendingCsrf, setPendingCsrf] = useState<string | null>(null);
  const [mfaMethods, setMfaMethods] = useState<AvailableMfaMethod[]>([]);
  const [selectedMfaMethod, setSelectedMfaMethod] = useState<'totp' | 'email' | 'phone' | 'recovery'>('totp');
  const [mfaChallengeMessage, setMfaChallengeMessage] = useState<string | null>(null);
  const [mfaPreviewCode, setMfaPreviewCode] = useState<string | null>(null);
  const [sendingChallenge, setSendingChallenge] = useState(false);
  const [mfaCode, setMfaCode] = useState('');

  // Reset form state
  const [resetEmail, setResetEmail] = useState('');
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleInstallSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiRequest<{
        session_token: string;
        csrf_token: string;
        mfa_setup: { secret: string; otpauth_uri: string; recovery_codes: string[] };
      }>('/api/v1/installer/setup', {
        method: 'POST',
        body: {
          username: ownerUsername,
          email: ownerEmail,
          full_name: ownerFullName,
          password: ownerPassword,
          workspace_name: workspaceName,
          timezone,
          enable_mfa: enableMfa,
        },
      });
      onInstallerCompleted();
      if (enableMfa) {
        setInstallBundle({
          secret: data.mfa_setup.secret,
          otpauth_uri: data.mfa_setup.otpauth_uri,
          recovery_codes: data.mfa_setup.recovery_codes,
          session_token: data.session_token,
          csrf_token: data.csrf_token,
        });
      } else {
        onAuthenticated(data.session_token, data.csrf_token, false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Installation failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiRequest<{
        session_token: string;
        csrf_token: string;
        mfa_required: boolean;
        available_mfa_methods?: AvailableMfaMethod[];
      }>('/api/v1/auth/login', {
        method: 'POST',
        body: {
          identifier,
          password,
          remember_me: rememberMe,
        },
      });

      if (data.mfa_required) {
        const methods = data.available_mfa_methods || [];
        const preferred = methods.find((m) => m.is_preferred) || methods[0];
        setPendingToken(data.session_token);
        setPendingCsrf(data.csrf_token);
        setMfaMethods(methods);
        setSelectedMfaMethod(preferred?.method || 'totp');
        setMfaChallengeMessage(null);
        setMfaPreviewCode(null);
        setMfaCode('');
        setViewMode('mfa');
      } else {
        onAuthenticated(data.session_token, data.csrf_token, false);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendMfaChallenge = async (method: 'email' | 'phone') => {
    if (!pendingToken || !pendingCsrf) return;
    setError(null);
    setMfaChallengeMessage(null);
    setMfaPreviewCode(null);
    setSendingChallenge(true);
    try {
      const res = await apiRequest<{
        message: string;
        dev_preview_code?: string;
      }>('/api/v1/auth/mfa/challenge/send', {
        method: 'POST',
        body: { method },
        creds: { sessionToken: pendingToken, csrfToken: pendingCsrf },
      });
      setMfaChallengeMessage(res.message);
      setMfaPreviewCode(res.dev_preview_code || null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to dispatch verification code.');
    } finally {
      setSendingChallenge(false);
    }
  };

  const handleMfaVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingToken || !pendingCsrf) return;
    setError(null);
    setSubmitting(true);
    try {
      const data = await apiRequest<{
        session_token: string;
        csrf_token: string;
      }>('/api/v1/auth/mfa/verify', {
        method: 'POST',
        body: { code: mfaCode, method: selectedMfaMethod },
        creds: { sessionToken: pendingToken, csrfToken: pendingCsrf },
      });
      onAuthenticated(data.session_token, data.csrf_token, false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'MFA verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResetRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResetNotice(null);
    setSubmitting(true);
    try {
      const data = await apiRequest<{ message: string }>('/api/v1/auth/password/reset-request', {
        method: 'POST',
        body: { email: resetEmail },
      });
      setResetNotice(data.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process reset request.');
    } finally {
      setSubmitting(false);
    }
  };

  const copyRecoveryCodes = async () => {
    if (!installBundle) return;
    try {
      await navigator.clipboard.writeText(
        `TPS-UTM-Param Expert MFA Setup\nSecret: ${installBundle.secret}\nURI: ${installBundle.otpauth_uri}\n\nRecovery Codes:\n${installBundle.recovery_codes.join('\n')}`
      );
      setCopiedRecovery(true);
      window.setTimeout(() => setCopiedRecovery(false), 1800);
    } catch {
      setCopiedRecovery(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Clean Top Bar */}
      <header className="h-15 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-6 flex items-center justify-between gap-4">
        <span className="font-display font-bold text-base tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
          TPS-UTM-Param Expert
        </span>

        <div className="flex items-center gap-3">
          {!installerStatus.installed && viewMode !== 'installer' && !installBundle && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setViewMode('installer');
              }}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              First-Run Setup
            </button>
          )}
          {installerStatus.demo_profile_enabled && viewMode === 'installer' && !installBundle && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                setViewMode('login');
              }}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer whitespace-nowrap"
            >
              Sign In (/admin/login)
            </button>
          )}
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Switch to light theme' : 'Switch to dark theme'}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Main Split Layout (1440px presence, never a tiny desert-island card) */}
      <main className="flex-1 max-w-6xl w-full mx-auto px-6 py-10 lg:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
        {/* Left Context Column */}
        <section className="lg:col-span-5 space-y-6 lg:pt-4">
          <div>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
              v1.0.0 · Spec Rev 1.1 · Profile: {installerStatus.profile}
            </p>
            <h1 className="mt-2 text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              {viewMode === 'installer'
                ? 'First-Run Installation & Owner Setup'
                : viewMode === 'mfa'
                  ? 'Multi-Factor Verification'
                  : viewMode === 'reset'
                    ? 'Password Recovery'
                    : 'Administrator Sign In'}
            </h1>
            <p className="mt-3 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Standalone UTM transfer governance, workspace access control, and audit-logged testing console.
            </p>
          </div>

          {/* Preflight Check Readout (Real server checks, zero fake metrics) */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
            <h2 className="font-semibold text-slate-900 dark:text-white">
              Environment Preflight Status
            </h2>
            <dl className="divide-y divide-slate-100 dark:divide-slate-800">
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Database Check</dt>
                <dd className="font-mono font-medium text-emerald-600 dark:text-emerald-400">
                  {installerStatus.db_ok ? 'Connected & Writable' : 'Unavailable'}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Schema Migrations</dt>
                <dd className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                  {installerStatus.migrations_applied} applied
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Installation Lock</dt>
                <dd className="font-mono text-slate-800 dark:text-slate-200">
                  {installerStatus.locked ? 'Locked' : 'Pending Initial Owner'}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Default Timezone</dt>
                <dd className="font-mono text-slate-800 dark:text-slate-200">
                  {installerStatus.default_timezone} (UTC stored)
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Demo Sandbox Profile</dt>
                <dd className="font-mono text-slate-800 dark:text-slate-200">
                  {installerStatus.demo_profile_enabled ? 'Enabled (Non-Production)' : 'Disabled'}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-4">
                <dt className="text-slate-500 dark:text-slate-400">Multi-Factor Verification</dt>
                <dd className="font-mono text-slate-800 dark:text-slate-200">
                  {installerStatus.mfa_verification_enabled ? 'Enabled' : 'Disabled (Default)'}
                </dd>
              </div>
            </dl>
          </div>

          <p className="text-xs text-slate-500 dark:text-slate-400">
            Author: Tejinder Pal Singh · www.tezizone.in
          </p>
        </section>

        {/* Right Interactive Form Column */}
        <section className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8">
          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {/* Post-Install MFA Secret & Recovery Codes Confirmation */}
          {installBundle ? (
            <div className="space-y-5">
              <div className="flex items-center gap-2.5 text-emerald-700 dark:text-emerald-400">
                <ShieldCheck className="w-5 h-5 shrink-0" />
                <h2 className="text-base font-semibold">
                  Installation Locked — Save Owner MFA Recovery Codes
                </h2>
              </div>
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                The installer is now permanently locked. Save this TOTP authenticator secret and one-time recovery codes offline before entering the dashboard.
              </p>

              <div className="space-y-3 bg-slate-50 dark:bg-slate-800/60 p-4 rounded-lg text-xs">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Authenticator Base32 Secret
                  </span>
                  <code className="font-mono font-semibold text-slate-900 dark:text-white break-all">
                    {installBundle.secret}
                  </code>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block mb-1.5">
                    Single-Use Recovery Codes (8)
                  </span>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {installBundle.recovery_codes.map((code) => (
                      <span
                        key={code}
                        className="px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-center"
                      >
                        {code}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                <button
                  type="button"
                  onClick={copyRecoveryCodes}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {copiedRecovery ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedRecovery ? 'Copied Codes' : 'Copy Secret & Codes'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onAuthenticated(installBundle.session_token, installBundle.csrf_token, false)
                  }
                  className="px-5 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
                >
                  Continue to Dashboard
                </button>
              </div>
            </div>
          ) : viewMode === 'installer' ? (
            <form onSubmit={handleInstallSubmit} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="install-username" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Owner Username
                  </label>
                  <input
                    id="install-username"
                    type="text"
                    required
                    value={ownerUsername}
                    onChange={(e) => setOwnerUsername(e.target.value)}
                    placeholder="e.g. tps_admin"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label htmlFor="install-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Owner Email
                  </label>
                  <input
                    id="install-email"
                    type="email"
                    required
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    placeholder="owner@example.com"
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="install-fullname" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Full Name
                </label>
                <input
                  id="install-fullname"
                  type="text"
                  required
                  value={ownerFullName}
                  onChange={(e) => setOwnerFullName(e.target.value)}
                  placeholder="Tejinder Pal Singh"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label htmlFor="install-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Owner Password (minimum 10 characters)
                </label>
                <div className="relative">
                  <input
                    id="install-password"
                    type={showInstallPassword ? 'text' : 'password'}
                    required
                    minLength={10}
                    value={ownerPassword}
                    onChange={(e) => setOwnerPassword(e.target.value)}
                    className="w-full pl-3 pr-10 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowInstallPassword((v) => !v)}
                    aria-label={showInstallPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showInstallPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="install-ws" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Initial Workspace Name
                  </label>
                  <input
                    id="install-ws"
                    type="text"
                    required
                    value={workspaceName}
                    onChange={(e) => setWorkspaceName(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label htmlFor="install-tz" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Project Display Timezone
                  </label>
                  <select
                    id="install-tz"
                    value={timezone}
                    onChange={(e) => setTimezone(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  >
                    {allTimezones.map((tz) => (
                      <option key={tz.id} value={tz.id}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-1 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enableMfa}
                  onChange={(e) => setEnableMfa(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300"
                />
                <span>
                  Pre-enroll TOTP authenticator for this owner account (Multi-Factor Verification is disabled by default and can be enabled anytime in Settings).
                </span>
              </label>

              <div className="pt-3 flex items-center justify-between gap-4">
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  CLI option: <code className="font-mono">npx tsx scripts/install.ts</code>
                </span>
                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                >
                  <Lock className="w-3.5 h-3.5" />
                  {submitting ? 'Installing...' : 'Create Owner & Lock Installer'}
                </button>
              </div>
            </form>
          ) : viewMode === 'mfa' ? (
            <form onSubmit={handleMfaVerify} className="space-y-4">
              {mfaMethods.length > 1 && (
                <div className="space-y-1.5">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Choose a 2-Step Verification method
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {mfaMethods.map((m) => (
                      <button
                        key={m.method}
                        type="button"
                        onClick={() => {
                          setSelectedMfaMethod(m.method);
                          setMfaChallengeMessage(null);
                          setMfaPreviewCode(null);
                          setError(null);
                        }}
                        className={`px-3 py-2 text-left rounded-lg border text-xs transition-colors cursor-pointer ${
                          selectedMfaMethod === m.method
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        <div className="font-medium flex items-center gap-1.5">
                          {m.method === 'totp' && <Smartphone className="w-3.5 h-3.5" />}
                          {m.method === 'email' && <Mail className="w-3.5 h-3.5" />}
                          {m.method === 'phone' && <Phone className="w-3.5 h-3.5" />}
                          {m.method === 'recovery' && <Lock className="w-3.5 h-3.5" />}
                          <span>{m.label}</span>
                        </div>
                        {m.masked_destination && (
                          <div className="mt-0.5 font-mono text-[11px] opacity-80">
                            {m.masked_destination}
                          </div>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {(selectedMfaMethod === 'email' || selectedMfaMethod === 'phone') ? (
                <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-600 dark:text-slate-300">
                      Send a 6-digit verification code to{' '}
                      <strong className="font-mono text-slate-900 dark:text-white">
                        {mfaMethods.find((m) => m.method === selectedMfaMethod)?.masked_destination ||
                          selectedMfaMethod}
                      </strong>
                    </span>
                    <button
                      type="button"
                      disabled={sendingChallenge}
                      onClick={() => handleSendMfaChallenge(selectedMfaMethod)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Send className="w-3 h-3" />
                      {sendingChallenge ? 'Sending...' : 'Send Code'}
                    </button>
                  </div>
                  {mfaChallengeMessage && (
                    <p className="text-slate-600 dark:text-slate-300">{mfaChallengeMessage}</p>
                  )}
                  {mfaPreviewCode && (
                    <p className="font-mono text-slate-900 dark:text-white">
                      Local preview code: <strong className="tracking-widest">{mfaPreviewCode}</strong>
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  {selectedMfaMethod === 'recovery'
                    ? 'Enter one of your saved single-use backup recovery codes (format XXXXX-XXXXX).'
                    : 'Enter the 6-digit TOTP code from your authenticator app or a single-use recovery code.'}
                </p>
              )}

              <div>
                <label htmlFor="mfa-code" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  {selectedMfaMethod === 'email'
                    ? '6-Digit Email Verification Code'
                    : selectedMfaMethod === 'phone'
                      ? '6-Digit SMS Verification Code'
                      : selectedMfaMethod === 'recovery'
                        ? 'Backup Recovery Code'
                        : 'Authenticator Code'}
                </label>
                <input
                  id="mfa-code"
                  type="text"
                  required
                  autoFocus
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder={selectedMfaMethod === 'recovery' ? 'A1B2C-D3E4F' : '123456'}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setPendingToken(null);
                    setPendingCsrf(null);
                    setMfaMethods([]);
                    setMfaChallengeMessage(null);
                    setMfaPreviewCode(null);
                    setError(null);
                    setViewMode('login');
                  }}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Back to sign in
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Verifying...' : 'Verify & Continue'}
                </button>
              </div>
            </form>
          ) : viewMode === 'reset' ? (
            <form onSubmit={handleResetRequest} className="space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Enter your account email to request a password reset. If SMTP mail transport is not configured, use the server CLI fallback.
              </p>
              {resetNotice && (
                <div className="p-3.5 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/30 text-xs text-blue-800 dark:text-blue-200">
                  {resetNotice}
                </div>
              )}
              <div>
                <label htmlFor="reset-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Account Email
                </label>
                <input
                  id="reset-email"
                  type="email"
                  required
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>
              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setResetNotice(null);
                    setViewMode('login');
                  }}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Back to sign in
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Submitting...' : 'Request Reset'}
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleLoginSubmit} className="space-y-4">
              <div>
                <label htmlFor="login-id" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Username or Email
                </label>
                <input
                  id="login-id"
                  type="text"
                  required
                  autoComplete="username"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  placeholder="Enter username or email"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                />
              </div>

              <div>
                <label htmlFor="login-pw" className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="login-pw"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-3 pr-10 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-between text-xs pt-1">
                <label className="inline-flex items-center gap-2 text-slate-600 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberMe}
                    onChange={(e) => setRememberMe(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Remember session (14 days)</span>
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setViewMode('reset');
                  }}
                  className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                >
                  Forgot password?
                </button>
              </div>

              {installerStatus.demo_profile_enabled && installerStatus.profile !== 'production' && (
                <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 text-xs text-amber-800 dark:text-amber-300">
                  Non-production Demo Sandbox is enabled. Case-sensitive credentials:{' '}
                  <code className="font-mono font-semibold">Demo</code> /{' '}
                  <code className="font-mono font-semibold">Demo</code> (isolated sandbox only).
                </div>
              )}

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full py-2.5 px-4 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                >
                  {submitting ? 'Signing in...' : 'Sign In'}
                </button>
              </div>
            </form>
          )}
        </section>
      </main>
    </div>
  );
}
