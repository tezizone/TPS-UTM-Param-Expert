import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Globe,
  KeyRound,
  Mail,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  ShieldCheck,
  Smartphone,
  Star,
  Trash2,
} from 'lucide-react';
import {
  ApiError,
  apiRequest,
  formatUtcInTimezone,
  type ApiCallCredentials,
  type AuthMeData,
  type MfaAllowedMethods,
  type SmtpProviderConfig,
  type SmtpProviderPreset,
  type UserVerificationChannels,
} from '../lib/apiClient';
import {
  COUNTRY_DIAL_CODES,
  formatLiveClockInTimezone,
  getAllTimezones,
  getTimezoneRegions,
} from '../lib/timezones';
import { generateQrSvg } from '../shared/qrSvg';

type SettingsSubTab = 'workspace_security' | 'smtp';

interface MfaEnrollmentState {
  secret: string;
  otpauth_uri: string;
  recovery_codes: string[];
}

interface ChannelDispatchFeedback {
  sent: boolean;
  delivery_status: 'smtp_sent' | 'local_preview' | 'provider_required';
  delivery_provider: string | null;
  expires_at: string;
  message: string;
  dev_preview_code?: string;
}

const DEFAULT_ALLOWED_METHODS: MfaAllowedMethods = {
  totp: true,
  email: true,
  phone: true,
  recovery_codes: true,
};

export function SettingsWorkspace({
  me,
  creds,
  onUpdated,
}: {
  me: AuthMeData;
  creds: ApiCallCredentials;
  onUpdated: () => void;
}) {
  const [subTab, setSubTab] = useState<SettingsSubTab>('workspace_security');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const canEditWorkspace = me.active_workspace.role === 'owner_admin' && !me.user.is_demo_account;
  const canEditPersonalMfa = !me.user.is_demo_account;

  // ==========================================
  // SUB-TAB 1: WORKSPACE & TIMEZONE STATE
  // ==========================================
  const allTimezones = useMemo(() => getAllTimezones(), []);
  const timezoneRegions = useMemo(() => getTimezoneRegions(allTimezones), [allTimezones]);

  const [wsName, setWsName] = useState(me.active_workspace.name);
  const [timezone, setTimezone] = useState(me.active_workspace.timezone || 'Asia/Kolkata');
  const [tzSearch, setTzSearch] = useState('');
  const [tzRegion, setTzRegion] = useState('All');
  const [nowClock, setNowClock] = useState(() => new Date());
  const [savingWs, setSavingWs] = useState(false);

  // Live clock preview ticks every second
  useEffect(() => {
    const timer = window.setInterval(() => setNowClock(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredTimezones = useMemo(() => {
    const q = tzSearch.trim().toLowerCase();
    const list = allTimezones.filter((tz) => {
      if (tzRegion !== 'All' && tz.region !== tzRegion) return false;
      if (q && !tz.searchText.includes(q)) return false;
      return true;
    });
    // Always keep the currently selected timezone visible in the select dropdown
    if (!list.some((item) => item.id === timezone)) {
      const current = allTimezones.find((item) => item.id === timezone);
      if (current) return [current, ...list];
    }
    return list;
  }, [allTimezones, tzRegion, tzSearch, timezone]);

  // ==========================================
  // SUB-TAB 1: ENHANCED MFA & CHANNELS STATE
  // ==========================================
  const [mfaPolicyEnabled, setMfaPolicyEnabled] = useState(
    me.security_policy.mfa_verification_enabled
  );
  const [allowedMethods, setAllowedMethods] = useState<MfaAllowedMethods>(
    me.security_policy.allowed_methods || DEFAULT_ALLOWED_METHODS
  );
  const [savingMfaPolicy, setSavingMfaPolicy] = useState(false);

  const [channels, setChannels] = useState<UserVerificationChannels>(
    me.user.verification_channels || {
      email: null,
      phone: null,
      preferred_method: 'totp',
    }
  );
  const [totpEnabled, setTotpEnabled] = useState(me.user.mfa_enabled);
  const [recoveryRemaining, setRecoveryRemaining] = useState(me.user.mfa_recovery_remaining);

  // Authenticator App setup
  const [mfaEnrollment, setMfaEnrollment] = useState<MfaEnrollmentState | null>(null);
  const [totpConfirmCode, setTotpConfirmCode] = useState('');
  const [totpDisablePassword, setTotpDisablePassword] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [totpBusy, setTotpBusy] = useState(false);

  // Email verification channel form
  const [emailInput, setEmailInput] = useState(
    me.user.verification_channels?.email?.destination || me.user.email || ''
  );
  const [emailCodeInput, setEmailCodeInput] = useState('');
  const [emailFeedback, setEmailFeedback] = useState<ChannelDispatchFeedback | null>(null);
  const [emailBusy, setEmailBusy] = useState(false);

  // Phone verification channel form
  const [dialCode, setDialCode] = useState<string>('+91');
  const [phoneLocalInput, setPhoneLocalInput] = useState('');
  const [phoneLabelInput, setPhoneLabelInput] = useState('Primary Mobile');
  const [phoneCodeInput, setPhoneCodeInput] = useState('');
  const [phoneFeedback, setPhoneFeedback] = useState<ChannelDispatchFeedback | null>(null);
  const [phoneBusy, setPhoneBusy] = useState(false);

  const [preferredBusy, setPreferredBusy] = useState(false);

  const loadChannels = useCallback(async () => {
    try {
      const data = await apiRequest<{
        totp_enabled: boolean;
        recovery_codes_remaining: number;
        email: UserVerificationChannels['email'];
        phone: UserVerificationChannels['phone'];
        preferred_method: UserVerificationChannels['preferred_method'];
        allowed_methods: MfaAllowedMethods;
        mfa_verification_enabled: boolean;
      }>('/api/v1/auth/mfa/channels', { creds });
      setTotpEnabled(data.totp_enabled);
      setRecoveryRemaining(data.recovery_codes_remaining);
      setChannels({
        email: data.email,
        phone: data.phone,
        preferred_method: data.preferred_method,
      });
      setAllowedMethods(data.allowed_methods);
      setMfaPolicyEnabled(data.mfa_verification_enabled);
      if (data.email?.destination) {
        setEmailInput(data.email.destination);
      }
      if (data.phone?.label) {
        setPhoneLabelInput(data.phone.label);
      }
    } catch {
      // Fallback to me payload
    }
  }, [creds]);

  useEffect(() => {
    setWsName(me.active_workspace.name);
    setTimezone(me.active_workspace.timezone || 'Asia/Kolkata');
    setMfaPolicyEnabled(me.security_policy.mfa_verification_enabled);
    setAllowedMethods(me.security_policy.allowed_methods || DEFAULT_ALLOWED_METHODS);
    setTotpEnabled(me.user.mfa_enabled);
    setRecoveryRemaining(me.user.mfa_recovery_remaining);
    if (me.user.verification_channels) {
      setChannels(me.user.verification_channels);
    }
    void loadChannels();
  }, [
    loadChannels,
    me.active_workspace.id,
    me.active_workspace.name,
    me.active_workspace.timezone,
    me.security_policy.mfa_verification_enabled,
    me.security_policy.allowed_methods,
    me.user.mfa_enabled,
    me.user.mfa_recovery_remaining,
    me.user.verification_channels,
  ]);

  // ==========================================
  // SUB-TAB 2: MULTI-PROVIDER SMTP STATE
  // ==========================================
  const [smtpPresets, setSmtpPresets] = useState<SmtpProviderPreset[]>([]);
  const [smtpProviders, setSmtpProviders] = useState<SmtpProviderConfig[]>([]);
  const [loadingSmtp, setLoadingSmtp] = useState(false);

  const [editingSmtpId, setEditingSmtpId] = useState<number | null>(null);
  const [smtpName, setSmtpName] = useState('');
  const [smtpPreset, setSmtpPreset] = useState('gmail');
  const [smtpHost, setSmtpHost] = useState('smtp.gmail.com');
  const [smtpPort, setSmtpPort] = useState('587');
  const [smtpEncryption, setSmtpEncryption] = useState<'tls' | 'starttls' | 'none'>('starttls');
  const [smtpAuthRequired, setSmtpAuthRequired] = useState(true);
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpFromEmail, setSmtpFromEmail] = useState('');
  const [smtpFromName, setSmtpFromName] = useState('TPS-UTM-Param Expert');
  const [smtpReplyTo, setSmtpReplyTo] = useState('');
  const [smtpIsDefault, setSmtpIsDefault] = useState(true);
  const [smtpEnabled, setSmtpEnabled] = useState(true);
  const [savingSmtp, setSavingSmtp] = useState(false);

  // Inline test diagnostics per provider
  const [testingProviderId, setTestingProviderId] = useState<number | null>(null);
  const [testRecipient, setTestRecipient] = useState(me.user.email || '');
  const [runningTestId, setRunningTestId] = useState<number | null>(null);
  const [testResultBanner, setTestResultBanner] = useState<{
    ok: boolean;
    status: string;
    message: string;
  } | null>(null);

  const loadSmtpData = useCallback(async () => {
    setLoadingSmtp(true);
    try {
      const [presetsRes, providersRes] = await Promise.all([
        apiRequest<{ presets: SmtpProviderPreset[] }>('/api/v1/settings/smtp/presets', { creds }),
        apiRequest<{ providers: SmtpProviderConfig[] }>('/api/v1/settings/smtp', { creds }),
      ]);
      setSmtpPresets(presetsRes.presets || []);
      setSmtpProviders(providersRes.providers || []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load SMTP configurations.');
    } finally {
      setLoadingSmtp(false);
    }
  }, [creds]);

  useEffect(() => {
    if (subTab === 'smtp') {
      void loadSmtpData();
    }
  }, [loadSmtpData, subTab]);

  const activePresetInfo = useMemo(
    () => smtpPresets.find((p) => p.id === smtpPreset) || null,
    [smtpPresets, smtpPreset]
  );

  const applyPresetToForm = (preset: SmtpProviderPreset) => {
    setSmtpPreset(preset.id);
    if (!editingSmtpId || !smtpName.trim()) {
      setSmtpName(preset.label);
    }
    if (preset.host) setSmtpHost(preset.host);
    setSmtpPort(String(preset.port));
    setSmtpEncryption(preset.encryption);
    setSmtpAuthRequired(preset.authRequired);
  };

  const resetSmtpForm = () => {
    setEditingSmtpId(null);
    setSmtpName('');
    setSmtpPreset('gmail');
    setSmtpHost('smtp.gmail.com');
    setSmtpPort('587');
    setSmtpEncryption('starttls');
    setSmtpAuthRequired(true);
    setSmtpUsername('');
    setSmtpPassword('');
    setSmtpFromEmail('');
    setSmtpFromName('TPS-UTM-Param Expert');
    setSmtpReplyTo('');
    setSmtpIsDefault(smtpProviders.length === 0);
    setSmtpEnabled(true);
  };

  const startEditSmtp = (provider: SmtpProviderConfig) => {
    setEditingSmtpId(provider.id);
    setSmtpName(provider.name);
    setSmtpPreset(provider.provider_preset);
    setSmtpHost(provider.host);
    setSmtpPort(String(provider.port));
    setSmtpEncryption(provider.encryption);
    setSmtpAuthRequired(provider.auth_required);
    setSmtpUsername(provider.username);
    setSmtpPassword('');
    setSmtpFromEmail(provider.from_email);
    setSmtpFromName(provider.from_name);
    setSmtpReplyTo(provider.reply_to);
    setSmtpIsDefault(provider.is_default);
    setSmtpEnabled(provider.enabled);
    setError(null);
    setNotice(null);
  };

  // ==========================================
  // HANDLERS — WORKSPACE & MFA POLICY
  // ==========================================
  const handleSaveWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingWs(true);
    try {
      await apiRequest(`/api/v1/workspaces/${me.active_workspace.id}/settings`, {
        method: 'PATCH',
        creds,
        body: { name: wsName, timezone },
      });
      setNotice(`Workspace identity and timezone (${timezone}) updated.`);
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save workspace settings.');
    } finally {
      setSavingWs(false);
    }
  };

  const handleToggleMfaPolicy = async () => {
    if (!canEditWorkspace || savingMfaPolicy) return;
    setError(null);
    setNotice(null);
    setSavingMfaPolicy(true);
    const nextValue = !mfaPolicyEnabled;
    try {
      const res = await apiRequest<{
        mfa_verification_enabled: boolean;
        allowed_methods: MfaAllowedMethods;
      }>('/api/v1/auth/mfa/policy', {
        method: 'PATCH',
        creds,
        body: { enabled: nextValue, allowed_methods: allowedMethods },
      });
      setMfaPolicyEnabled(res.mfa_verification_enabled);
      setAllowedMethods(res.allowed_methods);
      setNotice(
        res.mfa_verification_enabled
          ? 'Multi-Factor Verification enabled globally. Users with enrolled methods will be prompted at sign-in.'
          : 'Multi-Factor Verification disabled globally (default state).'
      );
      onUpdated();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to update Multi-Factor Verification policy.'
      );
    } finally {
      setSavingMfaPolicy(false);
    }
  };

  const handleUpdateAllowedMethod = async (key: keyof MfaAllowedMethods, nextVal: boolean) => {
    if (!canEditWorkspace || savingMfaPolicy) return;
    const candidate: MfaAllowedMethods = { ...allowedMethods, [key]: nextVal };
    if (!candidate.totp && !candidate.email && !candidate.phone) {
      setError('Keep at least one primary verification method enabled (Authenticator App, Email, or Phone).');
      return;
    }
    setError(null);
    setNotice(null);
    setSavingMfaPolicy(true);
    try {
      const res = await apiRequest<{
        mfa_verification_enabled: boolean;
        allowed_methods: MfaAllowedMethods;
      }>('/api/v1/auth/mfa/policy', {
        method: 'PATCH',
        creds,
        body: { allowed_methods: candidate },
      });
      setAllowedMethods(res.allowed_methods);
      setNotice('Allowed 2-Step Verification methods updated.');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update allowed verification methods.');
    } finally {
      setSavingMfaPolicy(false);
    }
  };

  // ==========================================
  // HANDLERS — AUTHENTICATOR APP (TOTP)
  // ==========================================
  const handleStartTotpEnroll = async () => {
    setError(null);
    setNotice(null);
    setTotpBusy(true);
    try {
      const data = await apiRequest<MfaEnrollmentState>('/api/v1/auth/mfa/enroll', {
        method: 'POST',
        creds,
      });
      setMfaEnrollment(data);
      setTotpConfirmCode('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to initialize Authenticator App setup.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleConfirmTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setTotpBusy(true);
    try {
      await apiRequest('/api/v1/auth/mfa/confirm', {
        method: 'POST',
        creds,
        body: { code: totpConfirmCode },
      });
      setMfaEnrollment(null);
      setTotpConfirmCode('');
      setTotpEnabled(true);
      setNotice('Authenticator App verified and linked to your account.');
      await loadChannels();
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Invalid 6-digit authenticator code.');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleDisableTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setTotpBusy(true);
    try {
      await apiRequest('/api/v1/auth/mfa/disable', {
        method: 'POST',
        creds,
        body: { password: totpDisablePassword },
      });
      setTotpDisablePassword('');
      setTotpEnabled(false);
      setNotice('Authenticator App removed from your account.');
      await loadChannels();
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to disable Authenticator App.');
    } finally {
      setTotpBusy(false);
    }
  };

  // ==========================================
  // HANDLERS — EMAIL & PHONE VERIFICATION CHANNELS
  // ==========================================
  const handleAddEmailChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setEmailBusy(true);
    try {
      const res = await apiRequest<{
        verification: ChannelDispatchFeedback;
        channels: UserVerificationChannels;
      }>('/api/v1/auth/mfa/channels', {
        method: 'POST',
        creds,
        body: { channel_type: 'email', destination: emailInput.trim() },
      });
      setChannels(res.channels);
      setEmailFeedback(res.verification);
      setEmailCodeInput('');
      setNotice(res.verification.message);
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send email verification code.');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleVerifyEmailChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setEmailBusy(true);
    try {
      const res = await apiRequest<{
        verified: boolean;
        channels: UserVerificationChannels;
      }>('/api/v1/auth/mfa/channels/verify', {
        method: 'POST',
        creds,
        body: { channel_type: 'email', code: emailCodeInput.trim() },
      });
      setChannels(res.channels);
      setEmailFeedback(null);
      setEmailCodeInput('');
      setNotice('Verification email confirmed and ready for 2-Step Verification.');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Email verification code is invalid.');
    } finally {
      setEmailBusy(false);
    }
  };

  const handleAddPhoneChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setPhoneBusy(true);
    const cleanedLocal = phoneLocalInput.trim().replace(/[\s()-]+/g, '');
    const fullNumber =
      dialCode === 'custom'
        ? cleanedLocal.startsWith('+')
          ? cleanedLocal
          : `+${cleanedLocal}`
        : `${dialCode}${cleanedLocal.replace(/^\+/, '')}`;
    try {
      const res = await apiRequest<{
        verification: ChannelDispatchFeedback;
        channels: UserVerificationChannels;
      }>('/api/v1/auth/mfa/channels', {
        method: 'POST',
        creds,
        body: {
          channel_type: 'phone',
          destination: fullNumber,
          label: phoneLabelInput.trim(),
        },
      });
      setChannels(res.channels);
      setPhoneFeedback(res.verification);
      setPhoneCodeInput('');
      setNotice(res.verification.message);
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to send phone verification code.');
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleVerifyPhoneChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setPhoneBusy(true);
    try {
      const res = await apiRequest<{
        verified: boolean;
        channels: UserVerificationChannels;
      }>('/api/v1/auth/mfa/channels/verify', {
        method: 'POST',
        creds,
        body: { channel_type: 'phone', code: phoneCodeInput.trim() },
      });
      setChannels(res.channels);
      setPhoneFeedback(null);
      setPhoneCodeInput('');
      setPhoneLocalInput('');
      setNotice('Phone number verified and ready for 2-Step Verification.');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Phone verification code is invalid.');
    } finally {
      setPhoneBusy(false);
    }
  };

  const handleResendChannelCode = async (channelType: 'email' | 'phone') => {
    setError(null);
    setNotice(null);
    if (channelType === 'email') setEmailBusy(true);
    else setPhoneBusy(true);
    try {
      const res = await apiRequest<{ verification: ChannelDispatchFeedback }>(
        '/api/v1/auth/mfa/channels/resend',
        {
          method: 'POST',
          creds,
          body: { channel_type: channelType },
        }
      );
      if (channelType === 'email') setEmailFeedback(res.verification);
      else setPhoneFeedback(res.verification);
      setNotice(res.verification.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to resend verification code.');
    } finally {
      if (channelType === 'email') setEmailBusy(false);
      else setPhoneBusy(false);
    }
  };

  const handleRemoveChannel = async (channelType: 'email' | 'phone') => {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ channels: UserVerificationChannels }>(
        `/api/v1/auth/mfa/channels/${channelType}`,
        { method: 'DELETE', creds }
      );
      setChannels(res.channels);
      if (channelType === 'email') setEmailFeedback(null);
      else setPhoneFeedback(null);
      setNotice(
        channelType === 'email'
          ? 'Verification email removed from 2-Step Verification.'
          : 'Phone verification number removed from 2-Step Verification.'
      );
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove verification channel.');
    }
  };

  const handleSetPreferredMethod = async (method: 'totp' | 'email' | 'phone') => {
    setError(null);
    setNotice(null);
    setPreferredBusy(true);
    try {
      const res = await apiRequest<{ channels: UserVerificationChannels }>(
        '/api/v1/auth/mfa/channels/preferred',
        {
          method: 'PATCH',
          creds,
          body: { preferred_method: method },
        }
      );
      setChannels(res.channels);
      setNotice('Default 2-Step Verification method updated.');
      onUpdated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update default method.');
    } finally {
      setPreferredBusy(false);
    }
  };

  // ==========================================
  // HANDLERS — MULTI-PROVIDER SMTP
  // ==========================================
  const handleSaveSmtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSavingSmtp(true);
    try {
      const payload: Record<string, unknown> = {
        name: smtpName.trim(),
        provider_preset: smtpPreset,
        host: smtpHost.trim(),
        port: Number(smtpPort),
        encryption: smtpEncryption,
        auth_required: smtpAuthRequired,
        username: smtpUsername.trim(),
        from_email: smtpFromEmail.trim(),
        from_name: smtpFromName.trim(),
        reply_to: smtpReplyTo.trim(),
        is_default: smtpIsDefault,
        enabled: smtpEnabled,
      };
      if (smtpPassword.length > 0) {
        payload.password = smtpPassword;
      }

      if (editingSmtpId) {
        await apiRequest(`/api/v1/settings/smtp/${editingSmtpId}`, {
          method: 'PATCH',
          creds,
          body: payload,
        });
        setNotice(`SMTP provider "${smtpName.trim()}" updated.`);
      } else {
        await apiRequest('/api/v1/settings/smtp', {
          method: 'POST',
          creds,
          body: payload,
        });
        setNotice(`SMTP provider "${smtpName.trim()}" added.`);
      }
      resetSmtpForm();
      await loadSmtpData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save SMTP provider.');
    } finally {
      setSavingSmtp(false);
    }
  };

  const handleSetDefaultSmtp = async (id: number) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/settings/smtp/${id}/default`, {
        method: 'POST',
        creds,
      });
      setNotice('Default active SMTP provider updated.');
      await loadSmtpData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to set default SMTP provider.');
    }
  };

  const handleToggleEnableSmtp = async (provider: SmtpProviderConfig) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/settings/smtp/${provider.id}`, {
        method: 'PATCH',
        creds,
        body: { enabled: !provider.enabled },
      });
      setNotice(
        !provider.enabled
          ? `Enabled SMTP provider "${provider.name}".`
          : `Disabled SMTP provider "${provider.name}".`
      );
      await loadSmtpData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to toggle SMTP provider.');
    }
  };

  const handleDeleteSmtp = async (provider: SmtpProviderConfig) => {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/v1/settings/smtp/${provider.id}`, {
        method: 'DELETE',
        creds,
      });
      if (editingSmtpId === provider.id) resetSmtpForm();
      if (testingProviderId === provider.id) setTestingProviderId(null);
      setNotice(`Removed SMTP provider "${provider.name}".`);
      await loadSmtpData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to delete SMTP provider.');
    }
  };

  const handleRunSmtpTest = async (providerId: number, sendEmail: boolean) => {
    setError(null);
    setTestResultBanner(null);
    setRunningTestId(providerId);
    try {
      const res = await apiRequest<{
        ok: boolean;
        status: string;
        message: string;
      }>(`/api/v1/settings/smtp/${providerId}/test`, {
        method: 'POST',
        creds,
        body: sendEmail && testRecipient.trim() ? { test_recipient: testRecipient.trim() } : {},
      });
      setTestResultBanner(res);
      await loadSmtpData();
    } catch (err) {
      setTestResultBanner({
        ok: false,
        status: 'failed',
        message: err instanceof ApiError ? err.message : 'SMTP diagnostic test failed.',
      });
    } finally {
      setRunningTestId(null);
    }
  };

  const qrImageSrc = useMemo(() => {
    if (!mfaEnrollment?.otpauth_uri) return null;
    const svg = generateQrSvg(mfaEnrollment.otpauth_uri, 168);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }, [mfaEnrollment?.otpauth_uri]);

  const activeFactorCount =
    (totpEnabled ? 1 : 0) +
    (channels.email?.is_verified ? 1 : 0) +
    (channels.phone?.is_verified ? 1 : 0);

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Page Header */}
      <div className="pb-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
            Settings
          </h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Manage workspace time zones, 2-Step Verification channels, and multi-provider SMTP mail relays.
          </p>
        </div>

        {/* Sub-Tabs Navigation */}
        <nav
          aria-label="Settings sub-tabs"
          className="inline-flex rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1"
        >
          <button
            type="button"
            onClick={() => {
              setSubTab('workspace_security');
              setError(null);
              setNotice(null);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'workspace_security'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Workspace &amp; Security Settings
          </button>
          <button
            type="button"
            onClick={() => {
              setSubTab('smtp');
              setError(null);
              setNotice(null);
            }}
            className={`inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              subTab === 'smtp'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Server className="w-3.5 h-3.5" />
            Configure SMTP
          </button>
        </nav>
      </div>

      {/* Global Alerts */}
      {!canEditWorkspace && (
        <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
          {me.user.is_demo_account
            ? 'Demo sandbox accounts have read-only access to workspace, SMTP, and security settings.'
            : 'Workspace settings, global 2-Step Verification policy, and SMTP relays require Owner/Admin role. You can still configure your own personal verification channels below.'}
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

      {/* ===================================================================== */}
      {/* SUB-TAB 1: WORKSPACE & SECURITY SETTINGS                              */}
      {/* ===================================================================== */}
      {subTab === 'workspace_security' && (
        <div className="space-y-8">
          {/* 1. Workspace Identity & All World Timezones */}
          <form
            onSubmit={handleSaveWorkspace}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                  <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  Workspace Identity &amp; Time Zone
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  All events and audit entries are stored in UTC and projected into your selected IANA time zone ({allTimezones.length} world zones available).
                </p>
              </div>
              <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300 flex items-center gap-1.5 whitespace-nowrap">
                <Clock className="w-3.5 h-3.5 text-slate-400" />
                {formatLiveClockInTimezone(timezone, nowClock)}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="ws-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Workspace Name
                </label>
                <input
                  id="ws-name"
                  type="text"
                  required
                  disabled={!canEditWorkspace}
                  value={wsName}
                  onChange={(e) => setWsName(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="ws-tz-region"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Filter Time Zones by Region
                </label>
                <select
                  id="ws-tz-region"
                  value={tzRegion}
                  onChange={(e) => setTzRegion(e.target.value)}
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                >
                  {timezoneRegions.map((region) => (
                    <option key={region} value={region}>
                      {region === 'All'
                        ? `All World Regions (${allTimezones.length} zones)`
                        : region}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="ws-tz-search"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Search City, Country, or UTC Offset
                </label>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    id="ws-tz-search"
                    type="text"
                    value={tzSearch}
                    onChange={(e) => setTzSearch(e.target.value)}
                    placeholder="e.g., Kolkata, New York, London, +05:30, Tokyo..."
                    className="w-full pl-8 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="ws-tz"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Display Time Zone ({filteredTimezones.length} matched · Default: Asia/Kolkata)
                </label>
                <select
                  id="ws-tz"
                  disabled={!canEditWorkspace}
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                >
                  {filteredTimezones.map((tz) => (
                    <option key={tz.id} value={tz.id}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="pt-2 flex items-center justify-between gap-4">
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Selected: <code className="font-mono text-slate-800 dark:text-slate-200">{timezone}</code>
              </span>
              <button
                type="submit"
                disabled={!canEditWorkspace || savingWs}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {savingWs ? 'Saving...' : 'Save Workspace Settings'}
              </button>
            </div>
          </form>

          {/* 2. Enhanced Multi-Factor Verification (2-Step Verification) */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            {/* Global Backend Enforcement Header */}
            <div className="p-6 border-b border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-1">
                  <h2 className="text-base font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                    Multi-Factor Verification (2-Step Verification)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed max-w-2xl">
                    Disabled by default in the backend. When enabled, accounts with an Authenticator App, verified Email, or verified Phone Number must complete a second verification step on sign-in.
                  </p>
                </div>

                <button
                  type="button"
                  role="switch"
                  aria-checked={mfaPolicyEnabled}
                  aria-label="Toggle Multi-Factor Verification"
                  disabled={!canEditWorkspace || savingMfaPolicy}
                  onClick={handleToggleMfaPolicy}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                    mfaPolicyEnabled
                      ? 'bg-blue-600 border-blue-600'
                      : 'bg-slate-200 dark:bg-slate-700 border-slate-300 dark:border-slate-600'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      mfaPolicyEnabled ? 'translate-x-5.5' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                <span className="text-slate-500 dark:text-slate-400">
                  Backend enforcement:{' '}
                  <strong
                    className={
                      mfaPolicyEnabled
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-slate-700 dark:text-slate-300'
                    }
                  >
                    {mfaPolicyEnabled ? 'Enabled' : 'Disabled (Default)'}
                  </strong>
                  <span className="mx-2 text-slate-300 dark:text-slate-700">|</span>
                  Your active methods:{' '}
                  <strong className="font-mono tabular-nums text-slate-800 dark:text-slate-200">
                    {activeFactorCount}
                  </strong>
                </span>
                <span className="font-mono text-[11px] text-slate-400 dark:text-slate-500">
                  Policy source: {me.security_policy.source === 'database' ? 'Saved backend policy' : 'Env default'}
                </span>
              </div>

              {/* Allowed Methods Policy Toggles (Owner/Admin) */}
              <div className="pt-4 border-t border-slate-100 dark:border-slate-800">
                <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2.5">
                  Allowed Sign-In Verification Methods
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  {(
                    [
                      { key: 'totp', label: 'Authenticator App (TOTP)' },
                      { key: 'email', label: 'Email Verification Code' },
                      { key: 'phone', label: 'Phone / SMS Code' },
                      { key: 'recovery_codes', label: 'Backup Recovery Codes' },
                    ] as const
                  ).map((item) => (
                    <label
                      key={item.key}
                      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 ${
                        canEditWorkspace ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40' : 'opacity-60'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!canEditWorkspace || savingMfaPolicy}
                        checked={allowedMethods[item.key]}
                        onChange={(e) => handleUpdateAllowedMethod(item.key, e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      <span className="text-slate-800 dark:text-slate-200 font-medium">
                        {item.label}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </div>

            {/* Personal 2-Step Verification Channels (Flat divided rows — Google/Yahoo Security style) */}
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {/* Row 1: Authenticator App (TOTP + Scannable QR Code) */}
              <div className="p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <Smartphone className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Authenticator App
                        </h3>
                        <span
                          className={`text-xs font-mono ${
                            totpEnabled
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          · {totpEnabled ? 'Verified & Active' : 'Not configured'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Use Google Authenticator, Microsoft Authenticator, Authy, or 1Password to scan a QR code and generate 6-digit codes offline.
                      </p>
                    </div>
                  </div>

                  {!totpEnabled && !mfaEnrollment && (
                    <button
                      type="button"
                      disabled={!canEditPersonalMfa || totpBusy}
                      onClick={handleStartTotpEnroll}
                      className="px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap self-start sm:self-center"
                    >
                      Set up Authenticator
                    </button>
                  )}
                </div>

                {mfaEnrollment && (
                  <form
                    onSubmit={handleConfirmTotp}
                    className="pt-2 grid grid-cols-1 md:grid-cols-12 gap-5 items-start"
                  >
                    <div className="md:col-span-4 flex flex-col items-center p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                      {qrImageSrc && (
                        <img
                          src={qrImageSrc}
                          alt="Authenticator App QR Code"
                          width={168}
                          height={168}
                          className="rounded border border-slate-200 bg-white p-1"
                        />
                      )}
                      <span className="mt-2 text-[11px] text-slate-500 dark:text-slate-400 text-center">
                        Scan with Google Authenticator or any TOTP app
                      </span>
                    </div>

                    <div className="md:col-span-8 space-y-3 text-xs">
                      <div className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-500 dark:text-slate-400">
                            Manual Setup Key (Base32)
                          </span>
                          <button
                            type="button"
                            onClick={async () => {
                              await navigator.clipboard
                                .writeText(mfaEnrollment.secret)
                                .catch(() => {});
                              setCopiedSecret(true);
                              window.setTimeout(() => setCopiedSecret(false), 1500);
                            }}
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            {copiedSecret ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            {copiedSecret ? 'Copied' : 'Copy key'}
                          </button>
                        </div>
                        <code className="block font-mono font-semibold text-slate-900 dark:text-white break-all">
                          {mfaEnrollment.secret}
                        </code>

                        <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
                          <span className="text-slate-500 dark:text-slate-400 block mb-1.5">
                            Single-Use Backup Recovery Codes (store offline):
                          </span>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                            {mfaEnrollment.recovery_codes.map((c) => (
                              <span key={c}>{c}</span>
                            ))}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          required
                          inputMode="numeric"
                          maxLength={6}
                          value={totpConfirmCode}
                          onChange={(e) => setTotpConfirmCode(e.target.value)}
                          placeholder="Enter 6-digit code from app"
                          className="flex-1 min-w-[200px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                        />
                        <button
                          type="submit"
                          disabled={totpBusy}
                          className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                        >
                          Verify &amp; Activate
                        </button>
                        <button
                          type="button"
                          onClick={() => setMfaEnrollment(null)}
                          className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  </form>
                )}

                {totpEnabled && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
                    <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      Backup recovery codes remaining: {recoveryRemaining}
                    </span>
                    <form onSubmit={handleDisableTotp} className="flex items-center gap-2">
                      <input
                        type="password"
                        required
                        placeholder="Password to remove Authenticator"
                        value={totpDisablePassword}
                        onChange={(e) => setTotpDisablePassword(e.target.value)}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        disabled={totpBusy}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer whitespace-nowrap"
                      >
                        Remove App
                      </button>
                    </form>
                  </div>
                )}
              </div>

              {/* Row 2: Email Verification Channel */}
              <div className="p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <Mail className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Email Verification
                        </h3>
                        <span
                          className={`text-xs font-mono ${
                            channels.email?.is_verified
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : channels.email
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          ·{' '}
                          {channels.email?.is_verified
                            ? `Verified (${channels.email.destination})`
                            : channels.email
                              ? `Pending verification (${channels.email.destination})`
                              : 'No verification email added'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Receive a 6-digit verification code by email during sign-in (uses your active default SMTP provider when configured).
                      </p>
                    </div>
                  </div>

                  {channels.email && canEditPersonalMfa && (
                    <button
                      type="button"
                      onClick={() => handleRemoveChannel('email')}
                      className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 hover:underline cursor-pointer self-start sm:self-center whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove Email
                    </button>
                  )}
                </div>

                {canEditPersonalMfa && (
                  <form onSubmit={handleAddEmailChannel} className="flex flex-wrap items-center gap-2.5">
                    <input
                      type="email"
                      required
                      aria-label="Verification email address"
                      value={emailInput}
                      onChange={(e) => setEmailInput(e.target.value)}
                      placeholder="security-alerts@yourdomain.com"
                      className="flex-1 min-w-[240px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                    <button
                      type="submit"
                      disabled={emailBusy}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {channels.email ? 'Update & Send Code' : 'Add Email & Send Code'}
                    </button>
                  </form>
                )}

                {channels.email && !channels.email.is_verified && (
                  <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
                    {emailFeedback && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
                        <p>{emailFeedback.message}</p>
                        {emailFeedback.dev_preview_code && (
                          <p className="font-mono text-slate-900 dark:text-white">
                            Local preview code:{' '}
                            <strong className="tracking-widest">
                              {emailFeedback.dev_preview_code}
                            </strong>
                          </p>
                        )}
                      </div>
                    )}
                    <form onSubmit={handleVerifyEmailChannel} className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        required
                        inputMode="numeric"
                        maxLength={6}
                        value={emailCodeInput}
                        onChange={(e) => setEmailCodeInput(e.target.value)}
                        placeholder="Enter 6-digit email code"
                        className="w-48 px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        disabled={emailBusy}
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                      >
                        Verify Email
                      </button>
                      <button
                        type="button"
                        disabled={emailBusy}
                        onClick={() => handleResendChannelCode('email')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Resend
                      </button>
                    </form>
                  </div>
                )}
              </div>

              {/* Row 3: Phone Number Verification Channel */}
              <div className="p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <Phone className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                          Phone Number Verification (SMS)
                        </h3>
                        <span
                          className={`text-xs font-mono ${
                            channels.phone?.is_verified
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : channels.phone
                                ? 'text-amber-600 dark:text-amber-400'
                                : 'text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          ·{' '}
                          {channels.phone?.is_verified
                            ? `Verified (${channels.phone.destination}${channels.phone.label ? ` · ${channels.phone.label}` : ''})`
                            : channels.phone
                              ? `Pending verification (${channels.phone.destination})`
                              : 'No phone number added'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Add an international mobile number (E.164 format) to receive 6-digit verification codes and account recovery prompts.
                      </p>
                    </div>
                  </div>

                  {channels.phone && canEditPersonalMfa && (
                    <button
                      type="button"
                      onClick={() => handleRemoveChannel('phone')}
                      className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 hover:underline cursor-pointer self-start sm:self-center whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Remove Phone
                    </button>
                  )}
                </div>

                {canEditPersonalMfa && (
                  <form onSubmit={handleAddPhoneChannel} className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <select
                      aria-label="Country dial code"
                      value={dialCode}
                      onChange={(e) => setDialCode(e.target.value)}
                      className="sm:col-span-3 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    >
                      {COUNTRY_DIAL_CODES.map((c) => (
                        <option key={c.code} value={c.code}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="tel"
                      required
                      aria-label="Phone number"
                      value={phoneLocalInput}
                      onChange={(e) => setPhoneLocalInput(e.target.value)}
                      placeholder={dialCode === 'custom' ? '+447700900123' : '9876543210'}
                      className="sm:col-span-4 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                    <input
                      type="text"
                      aria-label="Phone label"
                      value={phoneLabelInput}
                      onChange={(e) => setPhoneLabelInput(e.target.value)}
                      placeholder="Label (e.g., Work Mobile)"
                      className="sm:col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                    />
                    <button
                      type="submit"
                      disabled={phoneBusy}
                      className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Send className="w-3.5 h-3.5" />
                      {channels.phone ? 'Update & Send Code' : 'Add Phone & Send Code'}
                    </button>
                  </form>
                )}

                {channels.phone && !channels.phone.is_verified && (
                  <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-3">
                    {phoneFeedback && (
                      <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1.5">
                        <p>{phoneFeedback.message}</p>
                        {phoneFeedback.dev_preview_code && (
                          <p className="font-mono text-slate-900 dark:text-white">
                            Local preview code:{' '}
                            <strong className="tracking-widest">
                              {phoneFeedback.dev_preview_code}
                            </strong>
                          </p>
                        )}
                      </div>
                    )}
                    <form onSubmit={handleVerifyPhoneChannel} className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        required
                        inputMode="numeric"
                        maxLength={6}
                        value={phoneCodeInput}
                        onChange={(e) => setPhoneCodeInput(e.target.value)}
                        placeholder="Enter 6-digit SMS code"
                        className="w-48 px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                      />
                      <button
                        type="submit"
                        disabled={phoneBusy}
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
                      >
                        Verify Phone
                      </button>
                      <button
                        type="button"
                        disabled={phoneBusy}
                        onClick={() => handleResendChannelCode('phone')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Resend
                      </button>
                    </form>
                  </div>
                )}
              </div>

              {/* Row 4: Default Verification Method Picker */}
              {activeFactorCount > 0 && canEditPersonalMfa && (
                <div className="p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-slate-50/50 dark:bg-slate-950/40">
                  <div className="flex items-start gap-3">
                    <KeyRound className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                    <div>
                      <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                        Default Sign-In Verification Method
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Choose which verified factor is prompted first when 2-Step Verification is active.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {totpEnabled && (
                      <button
                        type="button"
                        disabled={preferredBusy}
                        onClick={() => handleSetPreferredMethod('totp')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                          channels.preferred_method === 'totp'
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        Authenticator App
                      </button>
                    )}
                    {channels.email?.is_verified && (
                      <button
                        type="button"
                        disabled={preferredBusy}
                        onClick={() => handleSetPreferredMethod('email')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                          channels.preferred_method === 'email'
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        Email Code
                      </button>
                    )}
                    {channels.phone?.is_verified && (
                      <button
                        type="button"
                        disabled={preferredBusy}
                        onClick={() => handleSetPreferredMethod('phone')}
                        className={`px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer ${
                          channels.preferred_method === 'phone'
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        Phone / SMS
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {/* ===================================================================== */}
      {/* SUB-TAB 2: CONFIGURE SMTP (MULTIPLE PROVIDERS)                        */}
      {/* ===================================================================== */}
      {subTab === 'smtp' && (
        <div className="space-y-6">
          {/* Configured SMTP Providers Table */}
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="p-5 sm:px-6 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Configured SMTP Providers ({smtpProviders.length})
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure multiple mail providers (Gmail, Yahoo, Microsoft 365, SES, SendGrid, Mailgun, Postmark, Brevo, Zoho, or Custom SMTP) and switch your active default anytime.
                </p>
              </div>
              {editingSmtpId && (
                <button
                  type="button"
                  onClick={resetSmtpForm}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add New Provider
                </button>
              )}
            </div>

            {loadingSmtp ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                Loading configured SMTP providers...
              </div>
            ) : smtpProviders.length === 0 ? (
              <div className="p-6 text-xs text-slate-500 dark:text-slate-400">
                No SMTP providers configured for {me.active_workspace.name} yet. Select a provider preset below to add your first SMTP relay.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/40 text-slate-500 dark:text-slate-400">
                      <th className="py-3 px-6">Provider</th>
                      <th className="py-3 px-4">Server &amp; Security</th>
                      <th className="py-3 px-4">Sender</th>
                      <th className="py-3 px-4">Status</th>
                      <th className="py-3 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {smtpProviders.map((provider) => (
                      <tr key={provider.id} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-3.5 px-6">
                          <div className="font-medium text-slate-900 dark:text-white flex items-center gap-1.5">
                            {provider.is_default && (
                              <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500 shrink-0" />
                            )}
                            <span>{provider.name}</span>
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                            {provider.provider_preset}
                            {provider.has_password ? ` · Secret ${provider.password_hint}` : ' · No secret'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700 dark:text-slate-300">
                          <div>
                            {provider.host}:{provider.port}
                          </div>
                          <div className="text-[11px] text-slate-500 uppercase">
                            {provider.encryption} {provider.auth_required ? '· AUTH' : '· No AUTH'}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                          <div>{provider.from_email}</div>
                          {provider.from_name && (
                            <div className="text-[11px] text-slate-500">{provider.from_name}</div>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <div
                            className={`font-medium ${
                              provider.enabled
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-slate-400 dark:text-slate-500'
                            }`}
                          >
                            {provider.is_default ? 'Default · ' : ''}
                            {provider.enabled ? 'Active' : 'Disabled'}
                          </div>
                          {provider.last_test_status && (
                            <div
                              className={`text-[11px] font-mono mt-0.5 ${
                                provider.last_test_status === 'failed'
                                  ? 'text-red-600 dark:text-red-400'
                                  : 'text-slate-500 dark:text-slate-400'
                              }`}
                            >
                              Last test: {provider.last_test_status}
                              {provider.last_tested_at
                                ? ` · ${formatUtcInTimezone(provider.last_tested_at, me.active_workspace.timezone)}`
                                : ''}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-6 text-right whitespace-nowrap space-x-3">
                          {canEditWorkspace && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setTestingProviderId(
                                    testingProviderId === provider.id ? null : provider.id
                                  );
                                  setTestResultBanner(null);
                                }}
                                className="text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                              >
                                Test
                              </button>
                              {!provider.is_default && (
                                <button
                                  type="button"
                                  onClick={() => handleSetDefaultSmtp(provider.id)}
                                  className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                                >
                                  Set Default
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handleToggleEnableSmtp(provider)}
                                className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                {provider.enabled ? 'Disable' : 'Enable'}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEditSmtp(provider)}
                                className="text-slate-700 dark:text-slate-300 hover:underline cursor-pointer"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSmtp(provider)}
                                className="text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                              >
                                Delete
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Inline SMTP Diagnostic & Test Email Panel */}
            {testingProviderId !== null && (
              <div className="p-5 sm:px-6 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-slate-900 dark:text-white">
                    Test SMTP Connection / Send Test Email —{' '}
                    {smtpProviders.find((p) => p.id === testingProviderId)?.name}
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      setTestingProviderId(null);
                      setTestResultBanner(null);
                    }}
                    className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                  >
                    Close
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <input
                    type="email"
                    value={testRecipient}
                    onChange={(e) => setTestRecipient(e.target.value)}
                    placeholder="Recipient email for test message (optional)"
                    className="flex-1 min-w-[240px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
                  />
                  <button
                    type="button"
                    disabled={runningTestId === testingProviderId}
                    onClick={() => handleRunSmtpTest(testingProviderId, false)}
                    className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    {runningTestId === testingProviderId ? 'Testing...' : 'Verify Connection Only'}
                  </button>
                  <button
                    type="button"
                    disabled={runningTestId === testingProviderId || !testRecipient.trim()}
                    onClick={() => handleRunSmtpTest(testingProviderId, true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Send className="w-3.5 h-3.5" />
                    Send Test Email
                  </button>
                </div>

                {testResultBanner && (
                  <div
                    className={`p-3 rounded-lg border text-xs ${
                      testResultBanner.ok
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                        : 'border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-300'
                    }`}
                  >
                    <strong className="uppercase font-mono">{testResultBanner.status}:</strong>{' '}
                    {testResultBanner.message}
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Add / Edit SMTP Provider Form */}
          <form
            onSubmit={handleSaveSmtp}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
          >
            <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  {editingSmtpId ? 'Edit SMTP Provider' : 'Add SMTP Provider'}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Passwords and API keys are encrypted at rest with AES-256-GCM and never returned in API responses.
                </p>
              </div>
              {editingSmtpId && (
                <button
                  type="button"
                  onClick={resetSmtpForm}
                  className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white cursor-pointer"
                >
                  Cancel Edit
                </button>
              )}
            </div>

            {/* Provider Preset Quick Selector */}
            <div>
              <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                Select Mail Provider Preset
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                {smtpPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={!canEditWorkspace}
                    onClick={() => applyPresetToForm(preset)}
                    className={`px-3 py-2 text-left text-xs rounded-lg border transition-colors cursor-pointer disabled:opacity-50 ${
                      smtpPreset === preset.id
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                        : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-slate-300 dark:hover:border-slate-700'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {activePresetInfo && (
                <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                  {activePresetInfo.notes}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label
                  htmlFor="smtp-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Configuration Label
                </label>
                <input
                  id="smtp-name"
                  type="text"
                  required
                  disabled={!canEditWorkspace}
                  value={smtpName}
                  onChange={(e) => setSmtpName(e.target.value)}
                  placeholder="e.g., Primary SendGrid or Gmail Alerts"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-host"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  SMTP Hostname
                </label>
                <input
                  id="smtp-host"
                  type="text"
                  required
                  disabled={!canEditWorkspace}
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.gmail.com"
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-port"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Port
                </label>
                <input
                  id="smtp-port"
                  type="number"
                  required
                  min={1}
                  max={65535}
                  disabled={!canEditWorkspace}
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-enc"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Transport Encryption
                </label>
                <select
                  id="smtp-enc"
                  disabled={!canEditWorkspace}
                  value={smtpEncryption}
                  onChange={(e) =>
                    setSmtpEncryption(e.target.value as 'tls' | 'starttls' | 'none')
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                >
                  <option value="starttls">STARTTLS (Port 587 recommended)</option>
                  <option value="tls">Implicit SSL / TLS (Port 465)</option>
                  <option value="none">None (Plain SMTP — not recommended)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="smtp-user"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  SMTP Username / API User
                </label>
                <input
                  id="smtp-user"
                  type="text"
                  disabled={!canEditWorkspace || !smtpAuthRequired}
                  value={smtpUsername}
                  onChange={(e) => setSmtpUsername(e.target.value)}
                  placeholder={activePresetInfo?.usernameHint || 'user@yourdomain.com'}
                  className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-pass"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  SMTP Password / App Password / API Key
                </label>
                <input
                  id="smtp-pass"
                  type="password"
                  disabled={!canEditWorkspace || !smtpAuthRequired}
                  value={smtpPassword}
                  onChange={(e) => setSmtpPassword(e.target.value)}
                  placeholder={
                    editingSmtpId
                      ? 'Leave blank to keep stored encrypted secret'
                      : 'App Password or Provider API Key'
                  }
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-from-email"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  From Email Address
                </label>
                <input
                  id="smtp-from-email"
                  type="email"
                  required
                  disabled={!canEditWorkspace}
                  value={smtpFromEmail}
                  onChange={(e) => setSmtpFromEmail(e.target.value)}
                  placeholder="noreply@yourdomain.com"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div>
                <label
                  htmlFor="smtp-from-name"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  From Display Name
                </label>
                <input
                  id="smtp-from-name"
                  type="text"
                  disabled={!canEditWorkspace}
                  value={smtpFromName}
                  onChange={(e) => setSmtpFromName(e.target.value)}
                  placeholder="TPS-UTM-Param Expert"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>

              <div className="md:col-span-2">
                <label
                  htmlFor="smtp-reply-to"
                  className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                >
                  Reply-To Email (Optional)
                </label>
                <input
                  id="smtp-reply-to"
                  type="email"
                  disabled={!canEditWorkspace}
                  value={smtpReplyTo}
                  onChange={(e) => setSmtpReplyTo(e.target.value)}
                  placeholder="support@yourdomain.com"
                  className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white disabled:opacity-60"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1 text-xs text-slate-700 dark:text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditWorkspace}
                  checked={smtpAuthRequired}
                  onChange={(e) => setSmtpAuthRequired(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>SMTP Authentication Required</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditWorkspace}
                  checked={smtpIsDefault}
                  onChange={(e) => setSmtpIsDefault(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Set as Active Default Provider</span>
              </label>

              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  disabled={!canEditWorkspace}
                  checked={smtpEnabled}
                  onChange={(e) => setSmtpEnabled(e.target.checked)}
                  className="rounded border-slate-300"
                />
                <span>Enabled</span>
              </label>
            </div>

            <div className="pt-2 flex items-center justify-end gap-3">
              <button
                type="submit"
                disabled={!canEditWorkspace || savingSmtp}
                className="px-4 py-2 text-xs font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
              >
                {savingSmtp
                  ? 'Saving...'
                  : editingSmtpId
                    ? 'Update SMTP Provider'
                    : 'Save SMTP Provider'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
