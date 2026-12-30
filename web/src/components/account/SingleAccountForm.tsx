import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  PlugZap,
  Eye,
  EyeOff,
  ExternalLink,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  KeyRound,
  ShieldAlert,
} from 'lucide-react';
import {
  api,
  type Account,
  type AccountIdentity,
  type AccountInput,
  type ProviderPreset,
  type TestConnectionResult,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { openExternalUrl } from '../../platform/bridge';
import {
  localizeParsedErrorSummary,
  parseAccountConnectionError,
} from '../../utils/accountError';
import {
  extractDomainFromEmail,
  inferLocalProviderByEmail,
  isPersonalMicrosoftEmail,
} from '../../utils/mailProviderInfer';
import { parsePastedAccountTuple } from '../../utils/accountPasteParser';
import {
  resolveOutlookPostAuthAction,
  resolveTenantForSubmit,
  shouldAutoSwitchToOutlookOAuth,
} from '../../utils/outlookOAuthState';
import { ProviderBadge } from '../ProviderBadge';
import { AccountDetailSummaryCard } from './AccountDetailSummaryCard';
import { FullSyncSection } from './FullSyncSection';
import {
  OutlookOAuthPanel,
  type OutlookOAuthAuthorizedPayload,
} from './OutlookOAuthPanel';
import { GoogleOAuthPanel } from './GoogleOAuthPanel';

const ACCENT_COLOR_PRESETS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#64748b',
];

export interface SingleAccountFormProps {
  editingAccount: Account | null;
  selectedPreset: ProviderPreset | null;
  presets: ProviderPreset[];
  localizedPresets: ProviderPreset[];
  onBackToPicker: () => void;
  onSaved: () => void;
  onSyncAccount?: (id: number) => void;
  onCompletedCurrentAccount?: (completedEmail: string) => boolean;
  onClose: () => void;
}

export const SingleAccountForm: React.FC<SingleAccountFormProps> = ({
  editingAccount,
  selectedPreset,
  presets,
  localizedPresets,
  onBackToPicker,
  onSaved,
  onSyncAccount,
  onCompletedCurrentAccount,
  onClose,
}) => {
  const { isEn, tr } = useI18n();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [provider, setProvider] = useState('gmail');
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState(993);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPortInput, setSmtpPortInput] = useState('');
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [showSmtpPassword, setShowSmtpPassword] = useState(false);
  const [identities, setIdentities] = useState<AccountIdentity[]>([]);
  const [identitiesLoading, setIdentitiesLoading] = useState(false);
  const [identityBusy, setIdentityBusy] = useState(false);
  const [identityError, setIdentityError] = useState('');
  const [newIdentityEmail, setNewIdentityEmail] = useState('');
  const [newIdentityName, setNewIdentityName] = useState('');
  const [newIdentityReplyTo, setNewIdentityReplyTo] = useState('');
  const [newIdentitySignature, setNewIdentitySignature] = useState('');
  const [newIdentityDefault, setNewIdentityDefault] = useState(false);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authType, setAuthType] = useState<'password' | 'oauth2'>('password');
  const [oauthProvider, setOauthProvider] = useState<'outlook' | 'google'>('outlook');
  const [oauthInputSource, setOauthInputSource] = useState<'browser' | 'token'>('browser');
  const [oauthTicket, setOauthTicket] = useState('');
  const [oauthAuthorizedMeta, setOauthAuthorizedMeta] = useState<
    Omit<OutlookOAuthAuthorizedPayload, 'ticket'> | null
  >(null);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthTenant, setOauthTenant] = useState('');
  const [oauthRefreshToken, setOauthRefreshToken] = useState('');
  const [globalOutlookClientId, setGlobalOutlookClientId] = useState('');
  const [globalOutlookTenant, setGlobalOutlookTenant] = useState('common');
  const [globalGoogleClientId, setGlobalGoogleClientId] = useState('');
  const [globalGoogleHasSecret, setGlobalGoogleHasSecret] = useState(false);
  const [proxyMode, setProxyMode] = useState('auto_proxy');
  const [customProxy, setCustomProxy] = useState('');
  const [initialFetchLimit, setInitialFetchLimit] = useState(50);
  const [enabled, setEnabled] = useState(true);
  const [preferredTransport, setPreferredTransport] = useState<'auto' | 'imap' | 'graph'>('auto');
  const [syncDaysLimit, setSyncDaysLimit] = useState(0);
  const [excludeFromUnified, setExcludeFromUnified] = useState(false);
  const [pauseBackgroundPoll, setPauseBackgroundPoll] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [accentColor, setAccentColor] = useState('');
  const [catchallDomain, setCatchallDomain] = useState('');
  const [defaultSignature, setDefaultSignature] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [autoSavingOAuth, setAutoSavingOAuth] = useState(false);
  const [allowForceSave, setAllowForceSave] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [detectedHint, setDetectedHint] = useState<{
    tone: 'info' | 'warn';
    text: string;
    authUrl?: string;
  } | null>(null);

  const initializedTargetKeyRef = useRef<string | null>(null);
  const userEditedHostRef = useRef<boolean>(false);
  const lastVerifiedSigRef = useRef<string>('');
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const parsedEditingError = useMemo(
    () =>
      editingAccount &&
      editingAccount.status === 'error' &&
      editingAccount.last_error
        ? parseAccountConnectionError(editingAccount.last_error)
        : null,
    [editingAccount]
  );
  const isReauthError = parsedEditingError?.kind === 'auth';
  const parsedTestError = useMemo(
    () =>
      testResult && !testResult.success && testResult.error
        ? parseAccountConnectionError(testResult.error)
        : null,
    [testResult]
  );

  useEffect(() => {
    let cancelled = false;
    api
      .getSettings()
      .then((res) => {
        if (cancelled) return;
        setGlobalOutlookClientId(res.settings.outlook_client_id || '');
        setGlobalOutlookTenant(res.settings.outlook_tenant || 'common');
        setGlobalGoogleClientId(res.settings.google_client_id || '');
        setGlobalGoogleHasSecret(Boolean(res.settings.has_google_client_secret));
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const targetKey = editingAccount
      ? `edit:${editingAccount.id}`
      : `preset:${selectedPreset?.provider ?? ''}`;
    if (initializedTargetKeyRef.current === targetKey) {
      return;
    }
    initializedTargetKeyRef.current = targetKey;

    setTestResult(null);
    setAllowForceSave(false);
    setErrorMsg('');
    setDetectedHint(null);
    userEditedHostRef.current = false;
    lastVerifiedSigRef.current = '';
    setShowPassword(false);
    setShowSmtpPassword(false);
    setSmtpPassword('');
    setConfirmingDelete(false);
    setOauthTicket('');
    setOauthAuthorizedMeta(null);
    setOauthClientSecret('');
    setOauthRefreshToken('');
    setOauthInputSource('browser');

    if (editingAccount) {
      setEmail(editingAccount.email);
      setDisplayName(editingAccount.display_name);
      setProvider(editingAccount.provider);
      setImapHost(editingAccount.imap_host);
      setImapPort(editingAccount.imap_port);
      setSmtpHost(editingAccount.smtp_host || '');
      setSmtpUsername(editingAccount.smtp_username || '');
      setSmtpPortInput(
        editingAccount.smtp_port && editingAccount.smtp_port > 0
          ? String(editingAccount.smtp_port)
          : ''
      );
      setNewIdentityEmail('');
      setNewIdentityName('');
      setNewIdentityReplyTo('');
      setNewIdentitySignature('');
      setNewIdentityDefault(false);
      setIdentityError('');
      setPassword('');
      setProxyMode(editingAccount.proxy_mode);
      setCustomProxy(editingAccount.custom_proxy);
      setInitialFetchLimit(
        editingAccount.initial_fetch_limit === -1
          ? -1
          : editingAccount.initial_fetch_limit || 50
      );
      setEnabled(editingAccount.enabled);
      setPreferredTransport(
        editingAccount.preferred_transport === 'imap' ||
          editingAccount.preferred_transport === 'graph'
          ? editingAccount.preferred_transport
          : 'auto'
      );
      setSyncDaysLimit(Number(editingAccount.sync_days_limit) || 0);
      setExcludeFromUnified(Boolean(editingAccount.exclude_from_unified));
      setPauseBackgroundPoll(Boolean(editingAccount.pause_background_poll));
      setGroupName(editingAccount.group_name || '');
      setAccentColor(editingAccount.accent_color || '');
      setCatchallDomain(editingAccount.catchall_domain || '');
      setDefaultSignature(editingAccount.default_signature || '');

      const errInfo =
        editingAccount.status === 'error' && editingAccount.last_error
          ? parseAccountConnectionError(editingAccount.last_error)
          : null;
      const isEditingGoogleOAuth =
        editingAccount.auth_type === 'oauth2' &&
        (editingAccount.oauth_provider === 'google' ||
          editingAccount.provider === 'gmail' ||
          editingAccount.provider === 'google' ||
          /\.apps\.googleusercontent\.com$/i.test(editingAccount.oauth_client_id || ''));
      const nextAuthType: 'password' | 'oauth2' =
        editingAccount.auth_type === 'oauth2' || isEditingGoogleOAuth ||
        shouldAutoSwitchToOutlookOAuth({
          authType: editingAccount.auth_type,
          provider: editingAccount.provider,
          imapHost: editingAccount.imap_host,
          email: editingAccount.email,
          basicAuthDisabled: errInfo?.basicAuthDisabled,
          oauthReauthNeeded: errInfo?.oauthReauthNeeded,
          hasAuthError: errInfo?.kind === 'auth',
        })
          ? 'oauth2'
          : 'password';
      setAuthType(nextAuthType);
      setOauthProvider(
        editingAccount.oauth_provider === 'google' || isEditingGoogleOAuth
          ? 'google'
          : 'outlook'
      );
      setOauthClientId(editingAccount.oauth_client_id || '');
      setOauthTenant(editingAccount.oauth_tenant || '');

      const hasCustomNetwork =
        editingAccount.provider === 'custom' ||
        editingAccount.proxy_mode === 'custom' ||
        Boolean(editingAccount.custom_proxy?.trim()) ||
        errInfo?.kind === 'proxy' ||
        errInfo?.kind === 'network';
      const hasCustomSmtp =
        !IS_LITE_EDITION &&
        (Boolean(editingAccount.smtp_host?.trim()) ||
          Boolean(editingAccount.smtp_port && editingAccount.smtp_port > 0) ||
          Boolean(editingAccount.smtp_username?.trim()) ||
          Boolean(editingAccount.has_smtp_password));
      const hasGovernance =
        (editingAccount.preferred_transport &&
          editingAccount.preferred_transport !== 'auto') ||
        Number(editingAccount.sync_days_limit) > 0 ||
        Boolean(editingAccount.exclude_from_unified) ||
        Boolean(editingAccount.pause_background_poll) ||
        Boolean(editingAccount.group_name?.trim()) ||
        Boolean(editingAccount.accent_color?.trim()) ||
        Boolean(editingAccount.catchall_domain?.trim()) ||
        Boolean(editingAccount.default_signature?.trim());
      setAdvancedOpen(hasCustomNetwork || hasCustomSmtp || hasGovernance);

      if (errInfo?.kind === 'auth' && nextAuthType === 'password') {
        window.requestAnimationFrame(() => {
          passwordInputRef.current?.focus();
        });
      }
    } else if (selectedPreset) {
      setEmail('');
      setDisplayName('');
      setProvider(selectedPreset.provider);
      setImapHost(selectedPreset.imap_host);
      setImapPort(selectedPreset.imap_port || 993);
      setSmtpHost('');
      setSmtpUsername('');
      setSmtpPortInput('');
      setPassword('');
      const nextAuthType: 'password' | 'oauth2' =
        selectedPreset.provider === 'outlook' ? 'oauth2' : 'password';
      setAuthType(nextAuthType);
      setOauthProvider(
        selectedPreset.provider === 'gmail' || selectedPreset.provider === 'google'
          ? 'google'
          : 'outlook'
      );
      setOauthClientId('');
      setOauthTenant('');
      setProxyMode(selectedPreset.default_proxy_mode || 'direct');
      setCustomProxy('');
      setInitialFetchLimit(50);
      setEnabled(true);
      setPreferredTransport('auto');
      setSyncDaysLimit(0);
      setExcludeFromUnified(false);
      setPauseBackgroundPoll(false);
      setGroupName('');
      setAccentColor('');
      setCatchallDomain('');
      setDefaultSignature('');
      setAdvancedOpen(selectedPreset.provider === 'custom');
    }
  }, [editingAccount, selectedPreset]);

  const currentPreset = localizedPresets.find((x) => x.provider === provider);
  const isPersonalMsAccount = useMemo(() => isPersonalMicrosoftEmail(email), [email]);
  const isGoogleAuthMode =
    oauthProvider === 'google' || provider === 'gmail' || provider === 'google';

  const applyPresetByEmail = (nextEmail: string) => {
    setEmail(nextEmail);
    if (allowForceSave) setAllowForceSave(false);
    if (editingAccount) return;

    const inferred = inferLocalProviderByEmail(nextEmail, presets);
    if (!inferred) {
      setDetectedHint(null);
      return;
    }

    setProvider(inferred.provider);
    setOauthProvider(
      inferred.provider === 'gmail' || inferred.provider === 'google'
        ? 'google'
        : 'outlook'
    );
    if (!userEditedHostRef.current || !imapHost.trim()) {
      setImapHost(
        inferred.provider === 'custom' &&
          authType === 'oauth2' &&
          oauthProvider !== 'google'
          ? 'outlook.office365.com'
          : inferred.imapHost
      );
      setImapPort(inferred.imapPort || 993);
    }
    setProxyMode(inferred.proxyMode);
    if (inferred.personalMicrosoft || inferred.provider === 'outlook') {
      setAuthType('oauth2');
    } else if (inferred.matchedKnownDomain) {
      setAuthType(inferred.authType);
    }

    if (inferred.customHintZh || inferred.customHintEn) {
      setDetectedHint({
        tone: 'info',
        text: tr(
          inferred.customHintZh || inferred.customHintEn || '',
          inferred.customHintEn || inferred.customHintZh || ''
        ),
        authUrl: inferred.customAuthUrl,
      });
    } else {
      setDetectedHint(null);
    }
  };

  // 对未知自定义企业/个人域名异步执行 DNS MX 探测，自动匹配腾讯/阿里/飞书/Google/M365/iCloud+/Zoho/Fastmail 托管主机
  useEffect(() => {
    if (editingAccount) return;
    const domain = extractDomainFromEmail(email);
    if (!domain || !domain.includes('.')) return;
    const localInferred = inferLocalProviderByEmail(email, presets);
    if (!localInferred || localInferred.matchedKnownDomain) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .resolvePreset(email.trim())
        .then((resolved) => {
          if (cancelled || !resolved.detected_via_mx) return;
          if (resolved.forwarding_only_hint) {
            setDetectedHint({
              tone: 'warn',
              text: isEn
                ? `Detected pure email forwarding service (${resolved.mx_host || 'MX routing'}) which has no IMAP inbox. Please add the destination mailbox that receives forwarded emails instead.`
                : resolved.forwarding_only_hint,
            });
            return;
          }
          if (!userEditedHostRef.current && resolved.imap_host) {
            const nextProvider = resolved.provider || 'custom';
            setProvider(nextProvider);
            setOauthProvider(
              nextProvider === 'gmail' || nextProvider === 'google'
                ? 'google'
                : 'outlook'
            );
            setImapHost(resolved.imap_host);
            setImapPort(resolved.imap_port || 993);
            if (resolved.default_proxy_mode) {
              setProxyMode(resolved.default_proxy_mode);
            }
            if (resolved.recommended_auth_type === 'oauth2') {
              setAuthType('oauth2');
            }
            setDetectedHint({
              tone: 'info',
              text: tr(
                `已通过域名 MX 自动识别托管服务商：${resolved.label} (${resolved.imap_host})`,
                `Auto-detected mail host via MX: ${resolved.label} (${resolved.imap_host})`
              ),
              authUrl: resolved.auth_url || undefined,
            });
          }
        })
        .catch(() => null);
    }, 350);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [email, editingAccount, presets, isEn, tr]);

  const advancedSummary = useMemo(() => {
    const hostLabel = imapHost.trim() || tr('未填主机', 'Host required');
    const portPart = `${hostLabel}:${imapPort || 993}`;
    const proxyPart =
      proxyMode === 'direct'
        ? tr('直连', 'Direct')
        : proxyMode === 'custom'
        ? tr('自定义代理', 'Custom Proxy')
        : tr('自动代理', 'Auto Proxy');
    const smtpPart =
      !IS_LITE_EDITION && smtpHost.trim()
        ? ` · SMTP ${Number(smtpPortInput) > 0 ? Number(smtpPortInput) : 465}`
        : '';
    return `${portPart} · ${proxyPart}${smtpPart}`;
  }, [imapHost, imapPort, proxyMode, smtpHost, smtpPortInput, tr]);

  const handleSwitchAuthType = (next: 'password' | 'oauth2') => {
    setAuthType(next);
    setErrorMsg('');
    setTestResult(null);
    setAllowForceSave(false);
    if (next === 'oauth2') {
      const hostLower = imapHost.trim().toLowerCase();
      const googleContext =
        provider === 'gmail' ||
        provider === 'google' ||
        oauthProvider === 'google' ||
        hostLower.includes('gmail.com');
      if (googleContext) {
        setOauthProvider('google');
        if (!hostLower || hostLower.startsWith('outlook.') || provider === 'gmail' || provider === 'google') {
          setImapHost('imap.gmail.com');
          if (!imapPort) setImapPort(993);
        }
      } else {
        setOauthProvider('outlook');
        if (!hostLower || (provider === 'custom' && hostLower.startsWith('imap.'))) {
          setImapHost('outlook.office365.com');
          if (!imapPort) setImapPort(993);
        }
      }
    }
  };

  const buildAccountPayload = (overrides?: {
    email?: string;
    oauthTicket?: string;
    oauthClientId?: string;
    oauthTenant?: string;
  }): AccountInput => {
    const limitNum = Number(initialFetchLimit);
    const effectiveEmail = (overrides?.email ?? email).trim();
    const effectiveClientId = (overrides?.oauthClientId ?? oauthClientId).trim();
    const effectiveTenantInput = overrides?.oauthTenant ?? oauthTenant;
    const effectiveTicket = overrides?.oauthTicket ?? oauthTicket;
    const base: AccountInput = {
      email: effectiveEmail,
      display_name: displayName.trim(),
      provider,
      imap_host: imapHost.trim(),
      imap_port: Number(imapPort) || 993,
      auth_type: authType,
      password: authType === 'password' ? password : '',
      proxy_mode: proxyMode,
      custom_proxy: customProxy.trim(),
      initial_fetch_limit: limitNum < 0 ? -1 : limitNum || 50,
      enabled,
      preferred_transport: preferredTransport,
      sync_days_limit: syncDaysLimit,
      exclude_from_unified: excludeFromUnified,
      pause_background_poll: pauseBackgroundPoll,
      group_name: groupName.trim(),
      accent_color: accentColor,
      catchall_domain: catchallDomain.trim(),
      default_signature: defaultSignature,
    };
    if (authType === 'oauth2') {
      const googleMode = isGoogleAuthMode;
      base.oauth_provider = googleMode ? 'google' : 'outlook';
      if (effectiveClientId) base.oauth_client_id = effectiveClientId;
      if (oauthClientSecret.trim()) {
        base.oauth_client_secret = oauthClientSecret.trim();
      }
      if (!googleMode) {
        const submitTenant = resolveTenantForSubmit(
          effectiveTenantInput,
          globalOutlookTenant,
          editingAccount?.oauth_tenant
        );
        if (submitTenant) base.oauth_tenant = submitTenant;
      }
      if (overrides?.oauthTicket) {
        base.oauth_ticket = overrides.oauthTicket;
      } else if (oauthInputSource === 'browser' && effectiveTicket) {
        base.oauth_ticket = effectiveTicket;
      } else if (oauthInputSource === 'token' && oauthRefreshToken.trim()) {
        base.oauth_refresh_token = oauthRefreshToken.trim();
      }
    }
    if (!IS_LITE_EDITION) {
      const parsedSmtpPort = Number(smtpPortInput);
      base.smtp_host = smtpHost.trim();
      base.smtp_port = parsedSmtpPort > 0 ? parsedSmtpPort : 0;
      base.smtp_username = smtpUsername.trim();
      if (smtpPassword.trim()) {
        base.smtp_password =
          smtpPassword.trim() === 'CLEAR' ? 'CLEAR' : smtpPassword;
      }
    }
    return base;
  };

  useEffect(() => {
    if (!editingAccount || editingAccount.id <= 0) {
      setIdentities([]);
      setIdentitiesLoading(false);
      setIdentityError('');
      return;
    }
    let cancelled = false;
    setIdentities(Array.isArray(editingAccount.identities) ? editingAccount.identities : []);
    setIdentitiesLoading(true);
    setIdentityError('');
    api
      .listAccountIdentities(editingAccount.id)
      .then((list) => {
        if (!cancelled) {
          setIdentities(Array.isArray(list) ? list : []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setIdentityError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) setIdentitiesLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [editingAccount?.id]);

  const refreshIdentities = async (accountId: number) => {
    const list = await api.listAccountIdentities(accountId);
    setIdentities(Array.isArray(list) ? list : []);
  };

  const handleAddIdentity = async () => {
    if (!editingAccount || identityBusy) return;
    const emailValue = newIdentityEmail.trim();
    if (!emailValue || !emailValue.includes('@')) {
      setIdentityError(tr('请输入有效的发件邮箱地址', 'Please enter a valid sender email'));
      return;
    }
    setIdentityBusy(true);
    setIdentityError('');
    try {
      await api.createAccountIdentity(editingAccount.id, {
        email: emailValue,
        display_name: newIdentityName.trim(),
        reply_to: newIdentityReplyTo.trim(),
        signature: newIdentitySignature,
        is_default: newIdentityDefault,
      });
      await refreshIdentities(editingAccount.id);
      setNewIdentityEmail('');
      setNewIdentityName('');
      setNewIdentityReplyTo('');
      setNewIdentitySignature('');
      setNewIdentityDefault(false);
    } catch (err) {
      setIdentityError(err instanceof Error ? err.message : String(err));
    } finally {
      setIdentityBusy(false);
    }
  };

  const handleDeleteIdentity = async (identityId: number) => {
    if (!editingAccount || identityBusy) return;
    setIdentityBusy(true);
    setIdentityError('');
    try {
      await api.deleteAccountIdentity(editingAccount.id, identityId);
      await refreshIdentities(editingAccount.id);
    } catch (err) {
      setIdentityError(err instanceof Error ? err.message : String(err));
    } finally {
      setIdentityBusy(false);
    }
  };

  const handleSetDefaultIdentity = async (identity: AccountIdentity) => {
    if (!editingAccount || identityBusy) return;
    setIdentityBusy(true);
    setIdentityError('');
    try {
      await api.updateAccountIdentity(editingAccount.id, identity.id, {
        email: identity.email,
        display_name: identity.display_name,
        reply_to: identity.reply_to,
        signature: identity.signature,
        is_default: true,
        sort_order: identity.sort_order,
      });
      await refreshIdentities(editingAccount.id);
    } catch (err) {
      setIdentityError(err instanceof Error ? err.message : String(err));
    } finally {
      setIdentityBusy(false);
    }
  };

  const submittingRef = useRef(false);

  const persistAccount = async (payload: AccountInput) => {
    if (editingAccount) {
      await api.updateAccount(editingAccount.id, payload);
    } else {
      await api.createAccount(payload);
    }
    onSaved();
    if (editingAccount && onCompletedCurrentAccount?.(editingAccount.email)) {
      return;
    }
    onClose();
  };

  const autoSaveOAuthRef = useRef<
    (res: OutlookOAuthAuthorizedPayload) => Promise<void>
  >(async () => {});
  autoSaveOAuthRef.current = async (res: OutlookOAuthAuthorizedPayload) => {
    const hasBlockingFormError =
      !imapHost.trim() || (proxyMode === 'custom' && !customProxy.trim());
    const decision = resolveOutlookPostAuthAction({
      isEditing: Boolean(editingAccount),
      currentEmail: email,
      editingAccountEmail: editingAccount?.email,
      resolvedEmail: res.resolvedEmail,
      hasBlockingFormError,
    });

    if (!editingAccount && !email.trim() && res.resolvedEmail) {
      setEmail(res.resolvedEmail);
    }

    if (decision.action === 'need_email') {
      setErrorMsg(
        isGoogleAuthMode
          ? tr(
              'Google 授权已成功，但未自动返回邮箱地址。请在上方填写您的 Gmail / Google Workspace 邮箱地址后点击右下角「保存」。',
              'Google sign-in succeeded, but no email address was returned. Please enter your Gmail / Workspace email above and click Save.'
            )
          : tr(
              'Microsoft 授权已成功，但未自动返回邮箱地址。请在上方填写您的 Outlook 邮箱地址后点击右下角「保存」。',
              'Microsoft sign-in succeeded, but no email address was returned. Please enter your Outlook email above and click Save.'
            )
      );
      window.requestAnimationFrame(() => {
        emailInputRef.current?.focus();
      });
      return;
    }

    if (decision.action !== 'auto_save') {
      return;
    }
    if (submittingRef.current) {
      return;
    }

    submittingRef.current = true;
    setAutoSavingOAuth(true);
    setSaving(true);
    setErrorMsg('');
    try {
      const payload = buildAccountPayload({
        email: decision.effectiveEmail,
        oauthTicket: res.ticket,
        oauthClientId: oauthClientId.trim() || res.clientId || '',
        oauthTenant: oauthTenant.trim() || res.tenant || '',
      });
      await persistAccount(payload);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('自动保存邮箱失败，请点击右下角「保存」重试', 'Failed to auto-save mailbox. Click Save below to retry.')
      );
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setAutoSavingOAuth(false);
        setSaving(false);
      }
    }
  };

  const handleOAuthAuthorized = useCallback(
    (res: OutlookOAuthAuthorizedPayload) => {
      setOauthInputSource('browser');
      setOauthTicket(res.ticket);
      setOauthAuthorizedMeta({
        resolvedEmail: res.resolvedEmail,
        expiresAt: res.expiresAt,
        clientId: res.clientId,
        tenant: res.tenant,
        scope: res.scope,
      });
      if (res.clientId && !oauthClientId.trim()) {
        setOauthClientId(res.clientId);
      }
      if (res.tenant && !oauthTenant.trim()) {
        setOauthTenant(res.tenant);
      }
      setTestResult(null);
      setErrorMsg('');
      setAllowForceSave(false);
      void autoSaveOAuthRef.current(res);
    },
    [oauthClientId, oauthTenant]
  );

  const handleClearOAuthAuthorized = useCallback(() => {
    setOauthTicket('');
    setOauthAuthorizedMeta(null);
    setAutoSavingOAuth(false);
  }, []);

  const applyResolvedEmailRef = useRef<(resolved: string) => void>(() => {});
  applyResolvedEmailRef.current = (resolved: string) => {
    setEmail(resolved);
    setTestResult(null);
    setErrorMsg('');
    setAllowForceSave(false);
    if (!editingAccount) {
      if (!imapHost.trim()) {
        setAdvancedOpen(true);
        setErrorMsg(tr('请填写 IMAP 服务器地址', 'Please enter IMAP host'));
        return;
      }
      if (proxyMode === 'custom' && !customProxy.trim()) {
        setAdvancedOpen(true);
        setErrorMsg(
          tr(
            '当前已选择自定义独立代理，请先填写有效的代理地址',
            'Custom proxy mode requires a valid proxy URL'
          )
        );
        return;
      }
      if (submittingRef.current) {
        return;
      }
      submittingRef.current = true;
      setAutoSavingOAuth(true);
      setSaving(true);
      const payload = buildAccountPayload({
        email: resolved,
        oauthTicket,
        oauthClientId: oauthClientId.trim() || oauthAuthorizedMeta?.clientId || '',
        oauthTenant: oauthTenant.trim() || oauthAuthorizedMeta?.tenant || '',
      });
      void persistAccount(payload)
        .catch((err: unknown) => {
          if (!mountedRef.current) return;
          setErrorMsg(
            err instanceof Error ? err.message : tr('保存失败', 'Failed to save')
          );
        })
        .finally(() => {
          submittingRef.current = false;
          if (mountedRef.current) {
            setAutoSavingOAuth(false);
            setSaving(false);
          }
        });
    }
  };

  const oauthEmailMismatch = useMemo(() => {
    if (!oauthTicket) return null;
    const typed = email.trim();
    const resolved = (oauthAuthorizedMeta?.resolvedEmail || '').trim();
    if (!typed || !resolved || typed.toLowerCase() === resolved.toLowerCase()) {
      return null;
    }
    return {
      typedEmail: typed,
      resolvedEmail: resolved,
      onUseResolvedEmail: () => applyResolvedEmailRef.current(resolved),
    };
  }, [oauthTicket, email, oauthAuthorizedMeta?.resolvedEmail]);

  const computePayloadSignature = (p: AccountInput): string =>
    JSON.stringify({
      e: p.email,
      pr: p.provider,
      h: p.imap_host,
      pt: p.imap_port,
      a: p.auth_type,
      pw: p.password,
      tk: p.oauth_ticket,
      rt: p.oauth_refresh_token,
      cid: p.oauth_client_id,
      cs: p.oauth_client_secret,
      tn: p.oauth_tenant,
      pm: p.proxy_mode,
      cp: p.custom_proxy,
      it: p.initial_fetch_limit,
      en: p.enabled,
      trn: p.preferred_transport,
      sdl: p.sync_days_limit,
      exu: p.exclude_from_unified,
      pbp: p.pause_background_poll,
      gn: p.group_name,
      ac: p.accent_color,
      cd: p.catchall_domain,
      sg: p.default_signature,
      op: p.oauth_provider,
      sh: p.smtp_host,
      spt: p.smtp_port,
      su: p.smtp_username,
      spw: p.smtp_password,
    });

  const handleEmailPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const raw =
      e.clipboardData?.getData('text/plain') ||
      e.clipboardData?.getData('text') ||
      '';
    if (!raw) return;
    const parsed = parsePastedAccountTuple(raw);
    if (!parsed || parsed.columns.length < 2) return;
    e.preventDefault();
    applyPresetByEmail(parsed.email);
    setTestResult(null);
    setErrorMsg('');
    setAllowForceSave(false);
    if (parsed.authType === 'oauth2') {
      setAuthType('oauth2');
      setOauthInputSource('token');
      setOauthProvider(parsed.oauthProvider === 'google' ? 'google' : 'outlook');
      setOauthClientId(parsed.oauthClientId || '');
      setOauthRefreshToken(parsed.oauthRefreshToken || '');
      setOauthClientSecret(parsed.oauthClientSecret || '');
      setOauthTicket('');
      setOauthAuthorizedMeta(null);
      if (parsed.password) setPassword(parsed.password);
    } else {
      setAuthType('password');
      setPassword(parsed.password || '');
    }
    if (parsed.proxyMode) {
      setProxyMode(parsed.proxyMode);
      if (parsed.proxyMode === 'custom') {
        setCustomProxy(parsed.customProxy || '');
      } else {
        setCustomProxy('');
      }
    }
  };

  const handleTest = async () => {
    if (proxyMode === 'custom' && !customProxy.trim()) {
      setAdvancedOpen(true);
      setTestResult(null);
      setErrorMsg(
        tr(
          '请填写自定义代理地址（单独指定代理模式下不可留空）',
          'Please enter a custom proxy URL (cannot be empty in custom proxy mode)'
        )
      );
      return;
    }
    setTesting(true);
    setTestResult(null);
    setErrorMsg('');
    try {
      const payload = buildAccountPayload();
      const res = await api.testAccount({
        ...payload,
        account_id: editingAccount?.id,
      });
      setTestResult(res);
      if (res.success) {
        lastVerifiedSigRef.current = computePayloadSignature(payload);
      } else if (
        res.error &&
        (res.error.includes('授权票据已过期') || res.error.includes('票据已过期或不存在'))
      ) {
        handleClearOAuthAuthorized();
      }
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : tr('测试请求失败', 'Connection test failed');
      if (msg.includes('授权票据已过期') || msg.includes('票据已过期或不存在')) {
        handleClearOAuthAuthorized();
      }
      setErrorMsg(msg);
    } finally {
      setTesting(false);
    }
  };

  const validateBeforeSubmit = (): boolean => {
    if (!imapHost.trim()) {
      setAdvancedOpen(true);
      setErrorMsg(tr('请填写 IMAP 服务器主机名', 'Please enter IMAP server hostname'));
      return false;
    }
    if (proxyMode === 'custom' && !customProxy.trim()) {
      setAdvancedOpen(true);
      setErrorMsg(
        tr(
          '请填写自定义代理地址（单独指定代理模式下不可留空）',
          'Please enter a custom proxy URL (cannot be empty in custom proxy mode)'
        )
      );
      return false;
    }
    if (authType === 'password' && isPersonalMsAccount) {
      setErrorMsg(
        tr(
          '微软已对全球个人 Outlook / Hotmail / Live / MSN 邮箱永久停用密码与旧版应用密码登录，请切换至上方「Microsoft OAuth2（推荐）」登录或导入 Refresh Token。',
          'Microsoft has permanently disabled password and legacy app-password IMAP login for personal Outlook / Hotmail / Live / MSN accounts. Please switch to "Microsoft OAuth2" above.'
        )
      );
      return false;
    }
    if (authType === 'oauth2') {
      const hasSavedOAuth =
        editingAccount?.auth_type === 'oauth2' && Boolean(editingAccount.has_oauth_token);
      const hasBrowserTicket = oauthInputSource === 'browser' && Boolean(oauthTicket);
      const hasRawToken = oauthInputSource === 'token' && Boolean(oauthRefreshToken.trim());
      if (!hasSavedOAuth && !hasBrowserTicket && !hasRawToken) {
        setErrorMsg(
          isGoogleAuthMode
            ? oauthInputSource === 'browser'
              ? tr(
                  '请先点击「使用 Google 浏览器登录」完成授权后再保存。',
                  'Please complete Google browser authorization before saving.'
                )
              : tr(
                  '请粘贴 Google OAuth2 Refresh Token 或 4/5 元组后再保存。',
                  'Please paste a Google OAuth2 Refresh Token or 4/5-tuple before saving.'
                )
            : oauthInputSource === 'browser'
            ? tr(
                '请先点击「使用 Microsoft 浏览器登录」或「设备码登录」完成授权后再保存。',
                'Please complete Microsoft browser or device code authorization before saving.'
              )
            : tr(
                '请粘贴 Microsoft OAuth2 Refresh Token 后再保存。',
                'Please paste a Microsoft OAuth2 Refresh Token before saving.'
              )
        );
        return false;
      }
    }
    return true;
  };

  const shouldPreVerifyBeforeSave = (payload: AccountInput): boolean => {
    if (!enabled) return false;
    if (lastVerifiedSigRef.current === computePayloadSignature(payload)) {
      return false;
    }
    if (!editingAccount) {
      return true;
    }
    if (editingAccount.status === 'error') {
      return true;
    }
    const connMutated =
      Boolean(payload.password) ||
      Boolean(payload.oauth_ticket) ||
      Boolean(payload.oauth_refresh_token) ||
      payload.auth_type !== (editingAccount.auth_type || 'password') ||
      payload.imap_host !== editingAccount.imap_host ||
      payload.imap_port !== editingAccount.imap_port ||
      payload.proxy_mode !== editingAccount.proxy_mode ||
      (payload.custom_proxy || '') !== (editingAccount.custom_proxy || '');
    return connMutated;
  };

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || !validateBeforeSubmit()) {
      return;
    }
    submittingRef.current = true;
    setSaving(true);
    setErrorMsg('');
    try {
      const payload = buildAccountPayload();
      // 启用态新建账号、修复异常账号或修改了认证/网络参数时，保存前先实测连接，避免填错配置后盲目关窗在后台标红
      if (shouldPreVerifyBeforeSave(payload)) {
        const res = await api.testAccount({
          ...payload,
          account_id: editingAccount?.id,
        });
        setTestResult(res);
        if (!res.success) {
          if (
            res.error &&
            (res.error.includes('授权票据已过期') || res.error.includes('票据已过期或不存在'))
          ) {
            handleClearOAuthAuthorized();
          }
          const errParsed = res.error ? parseAccountConnectionError(res.error) : null;
          if (errParsed?.kind === 'proxy' || errParsed?.kind === 'network') {
            setAdvancedOpen(true);
          }
          setAllowForceSave(true);
          return;
        }
        lastVerifiedSigRef.current = computePayloadSignature(payload);
      }
      await persistAccount(payload);
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : tr('保存失败', 'Failed to save');
      if (msg.includes('授权票据已过期') || msg.includes('票据已过期或不存在')) {
        handleClearOAuthAuthorized();
      }
      setErrorMsg(msg);
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleForceSaveWithoutVerify = async () => {
    if (submittingRef.current || !validateBeforeSubmit()) {
      return;
    }
    submittingRef.current = true;
    setSaving(true);
    setErrorMsg('');
    try {
      await persistAccount(buildAccountPayload());
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : tr('保存失败', 'Failed to save')
      );
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    setSaving(true);
    try {
      const removedEmail = editingAccount.email;
      await api.deleteAccount(editingAccount.id);
      setConfirmingDelete(false);
      onSaved();
      if (onCompletedCurrentAccount?.(removedEmail)) {
        return;
      }
      onClose();
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : tr('删除失败', 'Failed to delete')
      );
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-faint focus:border-tg-accent outline-none transition-colors';

  return (
    <form
      onSubmit={handleSaveSingle}
      className="p-6 overflow-y-auto space-y-4 text-xs"
    >
      {!editingAccount && (
        <div className="flex items-center justify-between pb-0.5">
          <button
            type="button"
            onClick={onBackToPicker}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{tr('切换服务商', 'Change Provider')}</span>
          </button>

          <div className="flex items-center gap-2">
            <ProviderBadge provider={provider} size="sm" />
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {currentPreset?.label || tr('自定义 IMAP', 'Custom IMAP')}
            </span>
          </div>
        </div>
      )}

      {editingAccount && (
        <AccountDetailSummaryCard
          account={editingAccount}
          preset={currentPreset}
          onSyncAccount={onSyncAccount}
        />
      )}

      {/* 异常账号专属：完整失败原因诊断与分步重新认证引导卡（零省略号截断） */}
      {parsedEditingError && (
        <div className="p-3.5 rounded-xl border border-rose-200/90 bg-rose-50/85 text-rose-950 dark:border-rose-500/35 dark:bg-rose-950/35 dark:text-rose-100 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-[12.5px] text-rose-700 dark:text-rose-300">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                {parsedEditingError.kind === 'auth'
                  ? tr('上次连接认证失败原因', 'Why Authentication Failed')
                  : parsedEditingError.kind === 'proxy'
                  ? tr('代理或网络连接超时原因', 'Proxy / Network Timeout Details')
                  : tr('当前邮箱连接异常原因', 'Mailbox Connection Error Details')}
              </span>
            </div>
            {parsedEditingError.authFused && (
              <span className="px-2 py-0.5 rounded-md bg-rose-600/12 dark:bg-rose-400/15 text-rose-700 dark:text-rose-200 text-[10.5px] font-medium">
                {tr(
                  '已暂停后台自动重试防锁号',
                  'Auto-retry paused to prevent lockout'
                )}
              </span>
            )}
          </div>

          <div className="text-xs leading-relaxed whitespace-pre-wrap break-words text-rose-900 dark:text-rose-100/95">
            {localizeParsedErrorSummary(parsedEditingError, isEn)}
          </div>

          {parsedEditingError.rawDetail && (
            <div className="px-2.5 py-1.5 rounded-lg bg-white/80 dark:bg-black/30 border border-rose-200/70 dark:border-rose-500/20 font-mono text-[11px] text-rose-800 dark:text-rose-200/90 break-all select-text">
              <span className="font-sans font-semibold mr-1.5 opacity-80">
                {tr('服务器原始响应:', 'Server response:')}
              </span>
              {parsedEditingError.rawDetail}
            </div>
          )}

          {parsedEditingError.kind === 'auth' ? (
            <div className="pt-1 border-t border-rose-200/70 dark:border-rose-500/20 space-y-2">
              <div className="text-[11.5px] text-rose-800 dark:text-rose-200/90 leading-relaxed">
                {parsedEditingError.basicAuthDisabled
                  ? provider === 'outlook'
                    ? tr(
                        '微软已对个人 Outlook / Hotmail 停用基本认证（应用密码已失效）。已为您自动切换至下方 Microsoft OAuth2 登录，请点击「使用 Microsoft 浏览器登录」或粘贴 Refresh Token 后保存恢复收信。',
                        'Microsoft has disabled Basic Authentication for personal Outlook / Hotmail. Switched to Microsoft OAuth2 below—sign in with Microsoft or paste a Refresh Token and save to restore mail sync.'
                      )
                    : tr(
                        '该邮局服务器已停用基本认证（Basic Auth / 应用密码不可用）。请检查邮局安全设置或联系管理员确认是否强制要求 OAuth2；若为托管在 Microsoft 365 的自定义域名邮箱，可切换至下方「Microsoft OAuth2」登录恢复收信。',
                        'This mail provider has disabled Basic Authentication (app passwords are not accepted). Check your provider security settings or contact your mail administrator; if this custom domain is hosted on Microsoft 365, switch to Microsoft OAuth2 below to restore mail sync.'
                      )
                  : parsedEditingError.imapDisabledOnProvider
                  ? tr(
                      '您的 Microsoft OAuth2 登录本身已经成功，但微软服务器拒绝打开邮箱会话。请点击下方按钮登录网页版 Outlook，进入「设置 → 邮件 → 转发和 IMAP」，打开「允许设备和应用使用 IMAP」并保存（新注册账号需先进入网页版邮箱初始化），随后回到此处点「验证并重新连接」。',
                      'Your Microsoft OAuth2 sign-in succeeded, but Microsoft rejected the IMAP mailbox session. Click below to open Outlook on the web → Settings → Mail → Forwarding and IMAP, enable "Let devices and apps use IMAP", save, and then click "Verify & Reconnect".'
                    )
                  : parsedEditingError.oauthClientConfigMismatch
                  ? tr(
                      '当前账号配置的 Microsoft Entra 应用 Client ID 或 Tenant 与签发 Refresh Token 的应用不匹配。已在下方自动展开应用凭据配置，请核对 Client ID，或直接点击「重新通过 Microsoft 浏览器登录」一键重绑。',
                      'The configured Microsoft Entra Client ID or Tenant does not match the app that issued this Refresh Token. Verify Client ID below or click "Re-authenticate in Browser" to re-bind directly.'
                    )
                  : parsedEditingError.oauthReauthNeeded
                  ? tr(
                      '该账号的 Microsoft OAuth2 授权或 Refresh Token 已失效（如修改过密码、被管理员撤销或长期未刷新）。请点击下方「重新通过 Microsoft 浏览器登录」或更换有效 Refresh Token 后点击保存。',
                      'This Microsoft OAuth2 grant or Refresh Token is no longer valid (password changed, revoked, or expired). Re-authenticate in browser or update the Refresh Token below, then click Save.'
                    )
                  : authType === 'oauth2'
                  ? tr(
                      'Microsoft OAuth2 登录校验未通过：① 请确认上方邮箱地址与该微软账户的主登录别名一致；② 点击下方「重新通过 Microsoft 浏览器登录」获取最新令牌，并确认网页版 Outlook 已开启 IMAP 开关。',
                      'Microsoft OAuth2 verification failed: ① Ensure the email address above matches your Microsoft primary login alias; ② Click "Re-authenticate in Browser" below and confirm IMAP access is enabled in Outlook web settings.'
                    )
                  : tr(
                      '如何重新认证恢复收信：① 点击下方官方入口生成新的「应用专用密码 / 客户端授权码」（非邮箱网页登录密码）；② 粘贴到下方密码框，点击右下角「验证并重新连接」即可立即恢复。',
                      'How to re-authenticate: ① Generate a new App Password / Auth Code via your provider link below (not your regular login password); ② Paste it into the password field below and click "Verify & Reconnect".'
                    )}
              </div>
              {parsedEditingError.imapDisabledOnProvider && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void openExternalUrl(
                        currentPreset?.auth_url ||
                          'https://outlook.live.com/mail/0/options/mail/forwarding'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white text-[11.5px] font-semibold shadow-2xs transition-colors cursor-pointer"
                  >
                    <span>
                      {tr(
                        '前往 Outlook 开启 IMAP 开关',
                        'Open Outlook IMAP Settings'
                      )}
                    </span>
                    <ExternalLink className="w-3 h-3 opacity-90" />
                  </button>
                </div>
              )}
              {authType === 'password' &&
                currentPreset &&
                (currentPreset.auth_url || currentPreset.secondary_url) && (
                  <div className="flex flex-wrap items-center gap-2">
                    {currentPreset.auth_url && (
                      <a
                        href={currentPreset.auth_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11.5px] font-semibold shadow-2xs transition-colors"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>
                          {currentPreset.auth_button_label ||
                            tr('前往生成新授权码', 'Generate New App Password')}
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-90" />
                      </a>
                    )}
                    {currentPreset.secondary_url && (
                      <a
                        href={currentPreset.secondary_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-rose-50 dark:bg-white/10 dark:hover:bg-white/15 border border-rose-200 dark:border-rose-400/30 text-rose-800 dark:text-rose-100 text-[11.5px] font-medium transition-colors"
                      >
                        <span>
                          {currentPreset.secondary_label ||
                            tr('检查两步验证设置', 'Check 2-Step Verification')}
                        </span>
                        <ExternalLink className="w-3 h-3 opacity-80" />
                      </a>
                    )}
                  </div>
                )}
            </div>
          ) : (
            <div className="pt-1 border-t border-rose-200/70 dark:border-rose-500/20 text-[11.5px] text-rose-800 dark:text-rose-200/90 leading-relaxed">
              {tr(
                '已为您自动展开下方「高级选项」，请核对「连接代理策略」（海外邮箱建议开启本地代理）或 IMAP 服务器地址后，点击「验证并重新连接」。',
                'Advanced Options have been expanded below. Please verify your Proxy Routing or IMAP server settings, then click "Verify & Reconnect".'
              )}
            </div>
          )}
        </div>
      )}

      {/* Outlook / Hotmail 仅在密码模式下提示个人号需切回 OAuth2 */}
      {provider === 'outlook' &&
        authType === 'password' &&
        !parsedEditingError?.basicAuthDisabled && (
          <div className="p-2.5 rounded-xl border border-amber-200/90 bg-amber-50/85 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="text-[11.5px] leading-relaxed">
                {isPersonalMsAccount
                  ? tr(
                      '微软已永久停用个人 Outlook / Hotmail / Live / MSN 邮箱的密码与旧版应用密码登录，请切换至「Microsoft OAuth2」完成接入。',
                      'Microsoft has permanently disabled password and app-password login for personal Outlook / Hotmail / Live / MSN accounts. Switch to Microsoft OAuth2.'
                    )
                  : tr(
                      '密码模式仅适用于仍开放 Basic Auth 的企业自建 Exchange（或世纪互联企业邮）；常规 Microsoft 365 与个人 Outlook 请使用 Microsoft OAuth2。',
                      'Password mode only works for enterprise Exchange with Basic Auth enabled. Standard Microsoft 365 and personal Outlook accounts require Microsoft OAuth2.'
                    )}
              </div>
            </div>
            {isPersonalMsAccount && (
              <button
                type="button"
                onClick={() => handleSwitchAuthType('oauth2')}
                className="shrink-0 px-2.5 py-1 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white text-[11px] font-semibold cursor-pointer"
              >
                {tr('切换至 OAuth2', 'Switch to OAuth2')}
              </button>
            )}
          </div>
        )}

      {/* 核心第 1 项：邮箱地址（输入自动识别预设） */}
      <div>
        <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1.5">
          {tr('邮箱地址', 'Email Address')}
        </label>
        <input
          ref={emailInputRef}
          type="email"
          required
          autoFocus={!editingAccount}
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={email}
          onChange={(e) => applyPresetByEmail(e.target.value)}
          onPaste={handleEmailPaste}
          placeholder={
            provider === 'gmail'
              ? 'example@gmail.com'
              : provider === 'qq'
              ? '123456@qq.com'
              : provider === '163'
              ? 'example@163.com'
              : provider === 'outlook'
              ? 'name@outlook.com'
              : provider === 'linuxdo'
              ? 'name@linux.do'
              : 'name@domain.com'
          }
          className={inputCls}
        />
        {detectedHint && (
          <div
            className={`mt-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] leading-relaxed flex flex-wrap items-center justify-between gap-2 ${
              detectedHint.tone === 'warn'
                ? 'border-amber-200/90 bg-amber-50/85 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
                : 'border-blue-200/75 bg-blue-50/70 text-blue-900 dark:border-blue-500/30 dark:bg-blue-950/25 dark:text-blue-200'
            }`}
          >
            <span>{detectedHint.text}</span>
            {detectedHint.authUrl && (
              <a
                href={detectedHint.authUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 font-medium text-blue-700 dark:text-blue-300 hover:underline shrink-0"
              >
                <span>{tr('官方设置', 'Settings')}</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </a>
            )}
          </div>
        )}
      </div>

      {/* 认证方式切换（Microsoft 域名或自定义域名企业 M365 可按需切换 OAuth2） */}
      {(provider === 'outlook' ||
        provider === 'custom' ||
        provider === 'gmail' ||
        provider === 'google' ||
        authType === 'oauth2') && (
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-slate-700 dark:text-slate-300">
            {tr('认证方式', 'Auth Method')}
          </span>
          <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-tg-canvas border border-slate-200/80 dark:border-white/[0.08]">
            <button
              type="button"
              onClick={() => handleSwitchAuthType('oauth2')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                authType === 'oauth2'
                  ? 'bg-white dark:bg-tg-elevated text-blue-700 dark:text-blue-300 shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {isGoogleAuthMode
                ? tr('Google OAuth2（推荐）', 'Google OAuth2')
                : tr('Microsoft OAuth2（推荐）', 'Microsoft OAuth2')}
            </button>
            <button
              type="button"
              onClick={() => handleSwitchAuthType('password')}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                authType === 'password'
                  ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {provider === 'outlook'
                ? tr('企业密码 / Basic', 'Exchange Password')
                : isGoogleAuthMode
                ? tr('16 位应用专用密码', '16-char App Password')
                : tr('密码 / 授权码', 'Password / App Code')}
            </button>
          </div>
        </div>
      )}

      {/* 核心第 2 项：OAuth2 授权面板 或 应用专用密码输入框 */}
      {authType === 'oauth2' ? (
        isGoogleAuthMode ? (
          <GoogleOAuthPanel
            editingAccount={editingAccount}
            email={email}
            proxyMode={proxyMode}
            customProxy={customProxy}
            globalClientId={globalGoogleClientId}
            globalHasClientSecret={globalGoogleHasSecret}
            inputSource={oauthInputSource}
            onInputSourceChange={(mode) => {
              setOauthInputSource(mode);
              setErrorMsg('');
              setAllowForceSave(false);
            }}
            clientId={oauthClientId}
            onClientIdChange={(v) => {
              setOauthClientId(v);
              setAllowForceSave(false);
            }}
            clientSecret={oauthClientSecret}
            onClientSecretChange={(v) => {
              setOauthClientSecret(v);
              setAllowForceSave(false);
            }}
            refreshToken={oauthRefreshToken}
            onRefreshTokenChange={(v) => {
              setOauthRefreshToken(v);
              setTestResult(null);
              setErrorMsg('');
              setAllowForceSave(false);
            }}
            onEmailDetected={(detected) => {
              if (!editingAccount) applyPresetByEmail(detected);
            }}
            oauthTicket={oauthTicket}
            authorizedMeta={oauthAuthorizedMeta}
            onAuthorized={handleOAuthAuthorized}
            onClearAuthorized={handleClearOAuthAuthorized}
            autoSaving={autoSavingOAuth}
            emailMismatch={oauthEmailMismatch}
            inputCls={inputCls}
            onSwitchToPassword={() => handleSwitchAuthType('password')}
          />
        ) : (
        <OutlookOAuthPanel
          editingAccount={editingAccount}
          email={email}
          proxyMode={proxyMode}
          customProxy={customProxy}
          preferredTransport={preferredTransport}
          globalClientId={globalOutlookClientId}
          globalTenant={globalOutlookTenant}
          inputSource={oauthInputSource}
          onInputSourceChange={(mode) => {
            setOauthInputSource(mode);
            setErrorMsg('');
            setAllowForceSave(false);
          }}
          clientId={oauthClientId}
          onClientIdChange={(v) => {
            setOauthClientId(v);
            setAllowForceSave(false);
          }}
          tenant={oauthTenant}
          onTenantChange={(v) => {
            setOauthTenant(v);
            setAllowForceSave(false);
          }}
          clientSecret={oauthClientSecret}
          onClientSecretChange={setOauthClientSecret}
          refreshToken={oauthRefreshToken}
          onRefreshTokenChange={(v) => {
            setOauthRefreshToken(v);
            setTestResult(null);
            setErrorMsg('');
            setAllowForceSave(false);
          }}
          oauthTicket={oauthTicket}
          authorizedMeta={oauthAuthorizedMeta}
          onAuthorized={handleOAuthAuthorized}
          onClearAuthorized={handleClearOAuthAuthorized}
          autoSaving={autoSavingOAuth}
          emailMismatch={oauthEmailMismatch}
          isReauthNeeded={Boolean(
            parsedEditingError?.kind === 'auth' &&
              !parsedEditingError?.imapDisabledOnProvider
          )}
          forceOpenAppConfig={Boolean(
            parsedEditingError?.oauthClientConfigMismatch
          )}
          inputCls={inputCls}
        />
        )
      ) : (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label className="font-medium text-slate-700 dark:text-slate-300">
              {provider === 'gmail'
                ? tr('16 位应用专用密码', '16-char App Password')
                : provider === 'outlook'
                ? tr('企业 Exchange 密码 / 应用密码', 'Enterprise Exchange / App Password')
                : provider === 'linuxdo'
                ? tr('认证令牌 / 邮箱密码', 'Auth Token / Mailbox Password')
                : tr('客户端授权码 / 应用密码', 'App Password / Auth Code')}
              {editingAccount &&
                (isReauthError ? (
                  <span className="text-rose-600 dark:text-rose-400 font-semibold ml-1.5">
                    {parsedEditingError?.basicAuthDisabled
                      ? provider === 'outlook'
                        ? tr(
                            '（个人号已停用应用密码，需 OAuth2）',
                            '(Personal accounts require OAuth2)'
                          )
                        : tr(
                            '（邮局已停用基本认证，应用密码不可用）',
                            '(Basic Auth disabled by provider)'
                          )
                      : tr(
                          '（请粘贴新生成的专用密码以重新认证）',
                          '(Paste new app password to re-authenticate)'
                        )}
                  </span>
                ) : (
                  <span className="text-slate-400 dark:text-slate-500 font-normal ml-1">
                    {tr('（留空保持原密码）', '(Leave blank to keep existing)')}
                  </span>
                ))}
            </label>

            {!isReauthError && currentPreset && (currentPreset.auth_url || currentPreset.secondary_url) && (
              <div className="flex items-center gap-2.5">
                {currentPreset.secondary_url && (
                  <a
                    href={currentPreset.secondary_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-0.5 text-[11px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
                  >
                    <span>
                      {currentPreset.secondary_label ||
                        tr('安全设置', 'Security Settings')}
                    </span>
                    <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                )}
                {currentPreset.auth_url && (
                  <a
                    href={currentPreset.auth_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    <span>
                      {currentPreset.auth_button_label ||
                        tr('获取授权码', 'Get App Password')}
                    </span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            )}
          </div>

          <div className="relative">
            <input
              ref={passwordInputRef}
              type={showPassword ? 'text' : 'password'}
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              required={!editingAccount && authType === 'password'}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (allowForceSave) setAllowForceSave(false);
              }}
              placeholder={
                editingAccount
                  ? isReauthError
                    ? provider === 'gmail'
                      ? tr(
                          '在此粘贴新的 16 位应用专用密码（自带空格自动去除）',
                          'Paste new 16-char Google App Password here (spaces stripped)'
                        )
                      : tr(
                          '在此粘贴新生成的客户端授权码 / 应用专用密码',
                          'Paste new app password or auth code here'
                        )
                    : tr(
                        '••••••••••••（如需更换请重新输入）',
                        '•••••••••••• (Enter new password to replace)'
                      )
                  : provider === 'gmail'
                  ? tr(
                      'abcd efgh ijkl mnop（支持带空格直接粘贴）',
                      'abcd efgh ijkl mnop (spaces stripped automatically)'
                    )
                  : provider === 'linuxdo'
                  ? tr(
                      '粘贴认证令牌或邮箱密码（非论坛主站密码）',
                      'Paste auth token or mailbox password (not forum password)'
                    )
                  : tr('粘贴应用专用密码或授权码', 'Paste your app password or auth code')
              }
              className={`${inputCls} pr-9 font-mono ${
                isReauthError && !password
                  ? 'border-rose-300 dark:border-rose-500/55 ring-2 ring-rose-500/10'
                  : ''
              }`}
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              title={
                showPassword
                  ? tr('隐藏密码', 'Hide password')
                  : tr('显示密码', 'Show password')
              }
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              {showPassword ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
          </div>

          {currentPreset?.auth_hint &&
            provider !== 'outlook' && (
              <p className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500 leading-relaxed">
                {currentPreset.auth_hint}
              </p>
            )}
        </div>
      )}

      {/* 渐进式披露：高级选项可折叠面板 */}
      <div className="rounded-xl border border-slate-200/90 dark:border-white/[0.08] bg-slate-50/60 dark:bg-tg-canvas/60 overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-slate-100/80 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-tg-text">
            {advancedOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-400" />
            <span>{tr('高级选项', 'Advanced Options')}</span>
          </span>
          <span className="text-[11px] text-slate-400 dark:text-tg-subtle font-mono truncate">
            {advancedSummary}
          </span>
        </button>

        {advancedOpen && (
          <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200/80 dark:border-white/[0.08] space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('显示备注名（选填）', 'Display Alias (Optional)')}
                </label>
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder={tr('如：美区主号 / 工作 02', 'e.g. Primary US / Work 02')}
                  className={inputCls}
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('首次同步拉取数量', 'Initial Sync Limit')}
                </label>
                <select
                  value={initialFetchLimit}
                  onChange={(e) => setInitialFetchLimit(Number(e.target.value))}
                  className={inputCls}
                >
                  <option value={20}>{tr('最新 20 封', 'Latest 20 emails')}</option>
                  <option value={50}>
                    {tr('最新 50 封（默认）', 'Latest 50 emails (Default)')}
                  </option>
                  <option value={100}>{tr('最新 100 封', 'Latest 100 emails')}</option>
                  <option value={200}>{tr('最新 200 封', 'Latest 200 emails')}</option>
                  <option value={500}>{tr('最新 500 封', 'Latest 500 emails')}</option>
                  <option value={-1}>
                    {tr('全部邮件（按批倒序回填）', 'All emails (batched backfill)')}
                  </option>
                </select>
              </div>
            </div>

            {/* IMAP 主机与端口 */}
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('IMAP 服务器', 'IMAP Server')}
                </label>
                <input
                  type="text"
                  required
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={imapHost}
                  onChange={(e) => {
                    userEditedHostRef.current = true;
                    setImapHost(e.target.value);
                    if (allowForceSave) setAllowForceSave(false);
                  }}
                  placeholder="imap.example.com"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('IMAP 端口', 'IMAP Port')}
                </label>
                <input
                  type="number"
                  required
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={imapPort}
                  onChange={(e) => {
                    setImapPort(Number(e.target.value));
                    if (allowForceSave) setAllowForceSave(false);
                  }}
                  placeholder="993 / 143"
                  className={inputCls}
                />
              </div>
            </div>

            {/* Full 版专属：自定义发信服务器与端口（留空自动推导） */}
            {!IS_LITE_EDITION && (
              <>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {tr('自定义 SMTP 主机（选填）', 'Custom SMTP Host (Optional)')}
                    </label>
                    <input
                      type="text"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={smtpHost}
                      onChange={(e) => setSmtpHost(e.target.value)}
                      placeholder={tr(
                        '留空按邮箱服务商自动推导',
                        'Leave blank to infer automatically'
                      )}
                      className={inputCls}
                    />
                  </div>
                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      {tr('SMTP 端口', 'SMTP Port')}
                    </label>
                    <input
                      type="number"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={smtpPortInput}
                      onChange={(e) => setSmtpPortInput(e.target.value)}
                      placeholder="465 / 587"
                      className={inputCls}
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('SMTP 登录用户名（选填）', 'SMTP Username (Optional)')}
                  </label>
                  <input
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={smtpUsername}
                    onChange={(e) => setSmtpUsername(e.target.value)}
                    placeholder={tr(
                      '留空则使用邮箱地址登录；部分企业邮箱需填写完整登录名',
                      'Leave blank to use the email address; some providers require a full login name'
                    )}
                    className={inputCls}
                  />
                </div>
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                    <label className="font-medium text-slate-700 dark:text-slate-300">
                      {tr('SMTP 密码 / API Key（选填）', 'SMTP Password / API Key (Optional)')}
                    </label>
                    {editingAccount?.has_smtp_password && (
                      <span className="text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                        {tr(
                          '已加密存储（留空保留，输入 CLEAR 清空）',
                          'Encrypted & saved (leave blank to keep, type CLEAR to clear)'
                        )}
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    <input
                      type={showSmtpPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={smtpPassword}
                      onChange={(e) => {
                        setSmtpPassword(e.target.value);
                        if (allowForceSave) setAllowForceSave(false);
                      }}
                      placeholder={
                        editingAccount?.has_smtp_password
                          ? tr(
                              '已加密存储（留空保留，输入 CLEAR 清空）',
                              'Encrypted & saved (leave blank to keep, type CLEAR to clear)'
                            )
                          : tr(
                              '留空默认复用收信密码或 OAuth2 令牌',
                              'Leave blank to reuse incoming password or OAuth2 token'
                            )
                      }
                      className={`${inputCls} pr-9 font-mono`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowSmtpPassword((v) => !v)}
                      title={
                        showSmtpPassword
                          ? tr('隐藏 SMTP 密码', 'Hide SMTP password')
                          : tr('显示 SMTP 密码', 'Show SMTP password')
                      }
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                    >
                      {showSmtpPassword ? (
                        <EyeOff className="w-4 h-4" />
                      ) : (
                        <Eye className="w-4 h-4" />
                      )}
                    </button>
                  </div>
                  <p className="mt-1 text-[10.5px] text-slate-400 dark:text-tg-subtle">
                    {tr(
                      '留空默认复用收信密码或 OAuth2 令牌；对接第三方发信网关时可单独填写，输入 CLEAR 清空已存独立密码',
                      'Leave blank to reuse incoming password or OAuth2 token; set a separate key for external SMTP relays, or type CLEAR to remove saved password'
                    )}
                  </p>
                </div>
              </>
            )}

            {/* 代理路由策略 */}
            <div>
              <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                {tr('连接代理策略', 'Proxy Routing')}
              </label>
              <select
                value={proxyMode}
                onChange={(e) => {
                  setProxyMode(e.target.value);
                  if (allowForceSave) setAllowForceSave(false);
                }}
                className={inputCls}
              >
                <option value="auto_proxy">
                  {tr(
                    '自动走全局代理（海外邮箱推荐）',
                    'Auto Proxy (Recommended for Gmail/Global)'
                  )}
                </option>
                <option value="direct">
                  {tr(
                    '强制直连（QQ / 163 防风控推荐）',
                    'Direct Connection (Best for Domestic Mail)'
                  )}
                </option>
                <option value="custom">
                  {tr('为此账号单独指定代理', 'Custom Proxy for This Account')}
                </option>
              </select>
            </div>

            {proxyMode === 'custom' && (
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('自定义代理地址', 'Custom Proxy URL')}
                </label>
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={customProxy}
                  onChange={(e) => {
                    setCustomProxy(e.target.value);
                    if (allowForceSave) setAllowForceSave(false);
                  }}
                  placeholder={tr(
                    'socks5://user:pass@ip:port 或 http://127.0.0.1:7890（兼容 ip:port:user:pass）',
                    'socks5://user:pass@ip:port or http://127.0.0.1:7890 (also ip:port:user:pass)'
                  )}
                  className={`${inputCls} font-mono`}
                />
              </div>
            )}

            {/* M1 百号治理与收信偏好（仅高级选项内展示，首屏保持极简） */}
            <div className="rounded-lg border border-slate-200/80 dark:border-white/[0.07] bg-white/60 dark:bg-white/[0.02] p-3 space-y-3">
              <div className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted">
                {tr('百号治理与收信偏好', 'Multi-account Governance & Sync')}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('协议通道偏好', 'Preferred Transport')}
                  </label>
                  <select
                    value={preferredTransport}
                    onChange={(e) => {
                      const value = e.target.value;
                      setPreferredTransport(
                        value === 'imap' || value === 'graph' ? value : 'auto'
                      );
                    }}
                    className={inputCls}
                  >
                    <option value="auto">{tr('自动（按服务商选择）', 'Auto')}</option>
                    <option value="imap">IMAP</option>
                    <option value="graph">{tr('Microsoft Graph', 'Microsoft Graph')}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('同步时间窗口', 'Sync Window')}
                  </label>
                  <select
                    value={syncDaysLimit}
                    onChange={(e) => setSyncDaysLimit(Number(e.target.value) || 0)}
                    className={inputCls}
                  >
                    <option value={0}>{tr('不限（全部历史）', 'Unlimited (all history)')}</option>
                    <option value={7}>{tr('最近 7 天', 'Last 7 days')}</option>
                    <option value={30}>{tr('最近 30 天', 'Last 30 days')}</option>
                    <option value={90}>{tr('最近 90 天', 'Last 90 days')}</option>
                    <option value={365}>{tr('最近 365 天', 'Last 365 days')}</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={excludeFromUnified}
                    onChange={(e) => setExcludeFromUnified(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-blue-600"
                  />
                  <span>
                    <span className="block text-slate-700 dark:text-slate-300 font-medium">
                      {tr('从全局统一收件箱排除', 'Exclude from Unified Inbox')}
                    </span>
                    <span className="block text-[10.5px] text-slate-400 dark:text-tg-subtle leading-snug">
                      {tr(
                        '不计入全局统一列表与全局未读角标（独立视图）',
                        'Hide from unified list and global unread badge'
                      )}
                    </span>
                  </span>
                </label>
                <label className="flex items-start gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={pauseBackgroundPoll}
                    onChange={(e) => setPauseBackgroundPoll(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 dark:border-slate-600 text-blue-600"
                  />
                  <span>
                    <span className="block text-slate-700 dark:text-slate-300 font-medium">
                      {tr('暂停后台自动监听与轮询', 'Pause Background Polling')}
                    </span>
                    <span className="block text-[10.5px] text-slate-400 dark:text-tg-subtle leading-snug">
                      {tr('仅在手动刷新时收信', 'Fetch only on manual refresh')}
                    </span>
                  </span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('分组名称（选填）', 'Group Name (Optional)')}
                  </label>
                  <input
                    type="text"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    placeholder={tr('如：美区 / 工作 / 备用', 'e.g. US / Work / Backup')}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('泛域名 Catch-all（选填）', 'Catch-all Domain (Optional)')}
                  </label>
                  <input
                    type="text"
                    value={catchallDomain}
                    onChange={(e) => setCatchallDomain(e.target.value)}
                    placeholder="example.com"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('账号强调色', 'Accent Color')}
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setAccentColor('')}
                    aria-pressed={!accentColor}
                    title={tr('使用默认颜色', 'Use default color')}
                    className={`px-2 py-1 rounded-md text-[10.5px] border transition-colors cursor-pointer ${
                      !accentColor
                        ? 'border-slate-400 dark:border-white/50 text-slate-800 dark:text-white font-semibold'
                        : 'border-slate-200 dark:border-white/[0.12] text-slate-500 dark:text-tg-muted hover:text-slate-800 dark:hover:text-white'
                    }`}
                  >
                    {tr('默认', 'Default')}
                  </button>
                  {ACCENT_COLOR_PRESETS.map((color) => {
                    const selected = accentColor.toLowerCase() === color;
                    return (
                      <button
                        key={color}
                        type="button"
                        onClick={() => setAccentColor(color)}
                        aria-pressed={selected}
                        aria-label={color}
                        title={color}
                        className={`w-5 h-5 rounded-full transition-transform cursor-pointer ${
                          selected
                            ? 'ring-2 ring-offset-1 ring-slate-700 dark:ring-white scale-110'
                            : 'hover:scale-105'
                        }`}
                        style={{ backgroundColor: color }}
                      />
                    );
                  })}
                </div>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('默认发信签名', 'Default Signature')}
                </label>
                <textarea
                  rows={3}
                  value={defaultSignature}
                  onChange={(e) => setDefaultSignature(e.target.value)}
                  placeholder={tr('发送邮件时自动附加的签名文本（选填）', 'Signature appended to outgoing emails (optional)')}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className={`${inputCls} resize-y`}
                />
              </div>
            </div>

            {editingAccount && (
              <div className="rounded-lg border border-slate-200/80 dark:border-white/[0.07] bg-white/60 dark:bg-white/[0.02] p-3 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted">
                    {tr('发件身份（多身份 / 别名）', 'Sender Identities (Aliases)')}
                  </div>
                  {identitiesLoading && (
                    <span className="text-[10.5px] text-slate-400 dark:text-tg-subtle">
                      {tr('加载中…', 'Loading…')}
                    </span>
                  )}
                </div>
                <p className="text-[10.5px] text-slate-400 dark:text-tg-subtle leading-snug">
                  {tr(
                    '添加该账号可使用的别名发件地址；配置 Catch-All 域名后，回复任一子地址时会自动以该子地址发信。',
                    'Add alias sender addresses for this account. With a Catch-All domain configured, replying to any sub-address sends from that address automatically.'
                  )}
                </p>
                {identityError && (
                  <div className="text-[11px] text-red-600 dark:text-red-400 break-words">
                    {identityError}
                  </div>
                )}
                {identities.length > 0 ? (
                  <div className="space-y-2">
                    {identities.map((identity) => (
                      <div
                        key={identity.id}
                        className="rounded-md border border-slate-200/80 dark:border-white/[0.08] px-3 py-2 flex items-start justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[12px] font-medium text-slate-800 dark:text-slate-100 truncate">
                            {identity.email}
                            {identity.is_default && (
                              <span className="ml-2 px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 dark:bg-blue-500/20 dark:text-blue-300 text-[10px]">
                                {tr('默认', 'Default')}
                              </span>
                            )}
                          </div>
                          {(identity.display_name || identity.reply_to) && (
                            <div className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate">
                              {identity.display_name}
                              {identity.display_name && identity.reply_to ? ' · ' : ''}
                              {identity.reply_to
                                ? `${tr('回复至', 'Reply-To')}: ${identity.reply_to}`
                                : ''}
                            </div>
                          )}
                          {identity.signature?.trim() && (
                            <div className="text-[10.5px] text-slate-400 dark:text-tg-subtle whitespace-pre-wrap line-clamp-2">
                              {identity.signature}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          {!identity.is_default && (
                            <button
                              type="button"
                              disabled={identityBusy}
                              onClick={() => void handleSetDefaultIdentity(identity)}
                              className="px-2 py-1 rounded-md text-[10.5px] border border-slate-200 dark:border-white/[0.12] text-slate-600 dark:text-tg-muted hover:text-slate-900 dark:hover:text-white disabled:opacity-50 cursor-pointer"
                            >
                              {tr('设为默认', 'Set default')}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={identityBusy}
                            onClick={() => void handleDeleteIdentity(identity.id)}
                            className="p-1 rounded-md text-slate-400 hover:text-red-600 dark:hover:text-red-400 disabled:opacity-50 cursor-pointer"
                            title={tr('删除身份', 'Delete identity')}
                            aria-label={tr('删除身份', 'Delete identity')}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  !identitiesLoading && (
                    <div className="text-[11px] text-slate-400 dark:text-tg-subtle">
                      {tr('暂无额外发件身份', 'No additional sender identities')}
                    </div>
                  )
                )}
                <div className="rounded-md border border-slate-200/80 dark:border-white/[0.08] p-3 space-y-2">
                  <div className="text-[11px] font-medium text-slate-600 dark:text-tg-muted">
                    {tr('添加发件身份', 'Add Sender Identity')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="email"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={newIdentityEmail}
                      onChange={(e) => setNewIdentityEmail(e.target.value)}
                      placeholder={tr('发件邮箱，如 alias@example.com', 'Sender email, e.g. alias@example.com')}
                      className={inputCls}
                    />
                    <input
                      type="text"
                      value={newIdentityName}
                      onChange={(e) => setNewIdentityName(e.target.value)}
                      placeholder={tr('显示名称（选填）', 'Display name (optional)')}
                      className={inputCls}
                    />
                    <input
                      type="email"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      value={newIdentityReplyTo}
                      onChange={(e) => setNewIdentityReplyTo(e.target.value)}
                      placeholder={tr('回复地址 Reply-To（选填）', 'Reply-To address (optional)')}
                      className={inputCls}
                    />
                    <label className="flex items-center gap-2 text-[11.5px] text-slate-600 dark:text-tg-muted cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={newIdentityDefault}
                        onChange={(e) => setNewIdentityDefault(e.target.checked)}
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                      />
                      {tr('设为默认发件身份', 'Set as default identity')}
                    </label>
                  </div>
                  <textarea
                    rows={2}
                    value={newIdentitySignature}
                    onChange={(e) => setNewIdentitySignature(e.target.value)}
                    placeholder={tr('该身份的专属签名（选填）', 'Signature for this identity (optional)')}
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    className={`${inputCls} resize-y`}
                  />
                  <div>
                    <button
                      type="button"
                      disabled={identityBusy}
                      onClick={() => void handleAddIdentity()}
                      className="px-3 py-1.5 rounded-md text-[11.5px] font-medium bg-slate-800 text-white dark:bg-white dark:text-slate-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
                    >
                      {identityBusy ? tr('处理中…', 'Working…') : tr('添加身份', 'Add Identity')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {editingAccount && (
              <FullSyncSection
                editingAccount={editingAccount}
                enabled={enabled}
                onTriggered={() => {
                  setInitialFetchLimit(-1);
                  onSaved();
                }}
                onError={setErrorMsg}
              />
            )}

            <label className="flex items-center gap-2 pt-0.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
              />
              <span className="text-slate-700 dark:text-slate-300 font-medium">
                {tr(
                  '启用后台 IMAP IDLE 实时收件监听',
                  'Enable background IMAP IDLE live listening'
                )}
              </span>
            </label>
          </div>
        )}
      </div>

      {testResult && (
        <div
          className={`p-3 rounded-xl border flex items-start gap-2 ${
            testResult.success
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/45 dark:border-emerald-800/60 dark:text-emerald-200'
              : 'bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/45 dark:border-rose-800/60 dark:text-rose-200'
          }`}
        >
          {testResult.success ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
          )}
          <div className="leading-relaxed">
            {testResult.success ? (
              <>
                <div className="font-semibold">
                  {tr(
                    `连接与登录验证通过（耗时 ${testResult.latency_ms} ms）`,
                    `Connection & login verified (${testResult.latency_ms} ms)`
                  )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    `收件箱共 ${testResult.message_count} 封邮件 · 路由: ${testResult.effective_route} · ${
                      testResult.supports_idle ? '支持 IDLE 实时推送' : '轮询模式'
                    }`,
                    `Inbox: ${testResult.message_count} messages · Route: ${testResult.effective_route} · ${
                      testResult.supports_idle
                        ? 'IDLE Push Supported'
                        : 'Polling Mode'
                    }`
                  )}
                </div>
              </>
            ) : (
              <div className="space-y-1.5 min-w-0">
                <div className="whitespace-pre-wrap break-words">
                  {parsedTestError
                    ? localizeParsedErrorSummary(parsedTestError, isEn)
                    : testResult.error}
                </div>
                {parsedTestError?.rawDetail && (
                  <div className="px-2 py-1 rounded-md bg-white/75 dark:bg-black/25 border border-rose-200/70 dark:border-rose-500/20 font-mono text-[10.5px] text-rose-800 dark:text-rose-200/90 break-all select-text">
                    <span className="font-sans font-semibold mr-1 opacity-80">
                      {tr('服务器原始响应:', 'Server response:')}
                    </span>
                    {parsedTestError.rawDetail}
                  </div>
                )}
                {parsedTestError?.imapDisabledOnProvider && (
                  <div className="pt-0.5">
                    <button
                      type="button"
                      onClick={() =>
                        void openExternalUrl(
                          currentPreset?.auth_url ||
                            'https://outlook.live.com/mail/0/options/mail/forwarding'
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white text-[11px] font-semibold shadow-2xs transition-colors cursor-pointer"
                    >
                      <span>
                        {tr(
                          '前往 Outlook 开启 IMAP 开关',
                          'Open Outlook IMAP Settings'
                        )}
                      </span>
                      <ExternalLink className="w-3 h-3 opacity-90" />
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
          {errorMsg}
        </div>
      )}

      <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
        <div>
          {editingAccount &&
            (confirmingDelete ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleDelete}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{tr('确认移除', 'Confirm Remove')}</span>
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setConfirmingDelete(false)}
                  className="px-2 py-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  {tr('取消', 'Cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 font-medium cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{tr('移除账号', 'Remove Account')}</span>
              </button>
            ))}
        </div>

        <div className="flex items-center gap-2">
          {allowForceSave && (
            <button
              type="button"
              disabled={saving || testing}
              onClick={handleForceSaveWithoutVerify}
              className="px-3 py-2 rounded-lg border border-amber-300 dark:border-amber-600/60 bg-amber-50 hover:bg-amber-100 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 text-amber-900 dark:text-amber-200 font-medium disabled:opacity-50 cursor-pointer"
            >
              {tr('仍直接保存', 'Save Anyway')}
            </button>
          )}

          <button
            type="button"
            disabled={testing || saving || autoSavingOAuth || (!email.trim() && !oauthTicket)}
            onClick={handleTest}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium disabled:opacity-50 cursor-pointer"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <PlugZap className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
            )}
            <span>{tr('测试连接', 'Test Connection')}</span>
          </button>

          <button
            type="submit"
            disabled={saving || testing || autoSavingOAuth}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>
              {saving
                ? parsedEditingError && enabled
                  ? tr('正在验证并重连...', 'Verifying & Reconnecting...')
                  : enabled
                  ? tr('正在验证并保存...', 'Verifying & Saving...')
                  : tr('保存中...', 'Saving...')
                : parsedEditingError && enabled
                ? tr('验证并重新连接', 'Verify & Reconnect')
                : tr('保存', 'Save')}
            </span>
          </button>
        </div>
      </div>
    </form>
  );
};
