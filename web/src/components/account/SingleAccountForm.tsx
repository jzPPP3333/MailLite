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
  type AccountInput,
  type ProviderPreset,
  type TestConnectionResult,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { openExternalUrl } from '../../platform/bridge';
import { parseAccountConnectionError } from '../../utils/accountError';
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
  const { tr } = useI18n();
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [provider, setProvider] = useState('gmail');
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState(993);
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPortInput, setSmtpPortInput] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authType, setAuthType] = useState<'password' | 'oauth2'>('password');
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
  const [proxyMode, setProxyMode] = useState('auto_proxy');
  const [customProxy, setCustomProxy] = useState('');
  const [initialFetchLimit, setInitialFetchLimit] = useState(50);
  const [enabled, setEnabled] = useState(true);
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

  const initializedTargetKeyRef = useRef<string | null>(null);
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
    setShowPassword(false);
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
      setSmtpPortInput(
        editingAccount.smtp_port && editingAccount.smtp_port > 0
          ? String(editingAccount.smtp_port)
          : ''
      );
      setPassword('');
      setProxyMode(editingAccount.proxy_mode);
      setCustomProxy(editingAccount.custom_proxy);
      setInitialFetchLimit(
        editingAccount.initial_fetch_limit === -1
          ? -1
          : editingAccount.initial_fetch_limit || 50
      );
      setEnabled(editingAccount.enabled);

      const errInfo =
        editingAccount.status === 'error' && editingAccount.last_error
          ? parseAccountConnectionError(editingAccount.last_error)
          : null;
      const nextAuthType: 'password' | 'oauth2' = shouldAutoSwitchToOutlookOAuth({
        authType: editingAccount.auth_type,
        provider: editingAccount.provider,
        imapHost: editingAccount.imap_host,
        basicAuthDisabled: errInfo?.basicAuthDisabled,
        oauthReauthNeeded: errInfo?.oauthReauthNeeded,
      })
        ? 'oauth2'
        : 'password';
      setAuthType(nextAuthType);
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
          Boolean(editingAccount.smtp_port && editingAccount.smtp_port > 0));
      setAdvancedOpen(hasCustomNetwork || hasCustomSmtp);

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
      setSmtpPortInput('');
      setPassword('');
      const nextAuthType: 'password' | 'oauth2' =
        selectedPreset.provider === 'outlook' ? 'oauth2' : 'password';
      setAuthType(nextAuthType);
      setOauthClientId('');
      setOauthTenant('');
      setProxyMode(selectedPreset.default_proxy_mode || 'direct');
      setCustomProxy('');
      setInitialFetchLimit(50);
      setEnabled(true);
      setAdvancedOpen(selectedPreset.provider === 'custom');
    }
  }, [editingAccount, selectedPreset]);

  const currentPreset = localizedPresets.find((x) => x.provider === provider);

  const applyPresetByEmail = (nextEmail: string) => {
    setEmail(nextEmail);
    if (editingAccount) return;

    const lower = nextEmail.toLowerCase().trim();
    const at = lower.lastIndexOf('@');
    if (at < 0) return;
    const domain = lower.slice(at + 1);

    let matched = '';
    if (domain === 'gmail.com' || domain === 'googlemail.com') matched = 'gmail';
    else if (domain === 'qq.com' || domain === 'foxmail.com') matched = 'qq';
    else if (domain === '163.com' || domain === 'yeah.net') matched = '163';
    else if (domain === '126.com') matched = '126';
    else if (
      domain === 'icloud.com' ||
      domain === 'me.com' ||
      domain === 'mac.com'
    )
      matched = 'icloud';
    else if (
      domain === 'outlook.com' ||
      domain === 'hotmail.com' ||
      domain === 'live.com' ||
      domain === 'msn.com'
    )
      matched = 'outlook';
    else if (domain === 'yahoo.com' || domain === 'ymail.com')
      matched = 'yahoo';
    else if (domain === 'yandex.com' || domain === 'yandex.ru')
      matched = 'yandex';
    else if (domain === 'exmail.qq.com') matched = 'exmail_qq';
    else if (domain === 'aliyun.com' || domain === 'qiye.aliyun.com')
      matched = 'aliyun_qiye';
    else if (domain === 'feishu.cn' || domain === 'larksuite.com')
      matched = 'feishu';
    else if (domain === 'fastmail.com' || domain === 'fastmail.fm')
      matched = 'fastmail';
    else if (
      domain === 'zoho.com' ||
      domain === 'zohomail.com' ||
      domain === 'zohomail.cn'
    )
      matched = 'zoho';

    if (matched) {
      const p = presets.find((x) => x.provider === matched);
      if (p) {
        setProvider(p.provider);
        if (domain === 'yeah.net') {
          setImapHost('imap.yeah.net');
        } else if (domain === 'zohomail.cn') {
          setImapHost('imap.zoho.com.cn');
        } else {
          setImapHost(p.imap_host);
        }
        setImapPort(p.imap_port || 993);
        setProxyMode(p.default_proxy_mode);
        setAuthType(p.provider === 'outlook' ? 'oauth2' : 'password');
      }
    } else if (provider === 'custom' && domain.includes('.')) {
      setImapHost(
        authType === 'oauth2' ? 'outlook.office365.com' : `imap.${domain}`
      );
    }
  };

  const advancedSummary = useMemo(() => {
    const portPart = `IMAP ${imapPort || 993}`;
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
  }, [imapPort, proxyMode, smtpHost, smtpPortInput, tr]);

  const handleSwitchAuthType = (next: 'password' | 'oauth2') => {
    setAuthType(next);
    setErrorMsg('');
    setTestResult(null);
    setAllowForceSave(false);
    if (next === 'oauth2') {
      const hostLower = imapHost.trim().toLowerCase();
      if (!hostLower || (provider === 'custom' && hostLower.startsWith('imap.'))) {
        setImapHost('outlook.office365.com');
        if (!imapPort) setImapPort(993);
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
    };
    if (authType === 'oauth2') {
      base.oauth_provider = 'outlook';
      if (effectiveClientId) base.oauth_client_id = effectiveClientId;
      if (oauthClientSecret.trim()) {
        base.oauth_client_secret = oauthClientSecret.trim();
      }
      const submitTenant = resolveTenantForSubmit(
        effectiveTenantInput,
        globalOutlookTenant,
        editingAccount?.oauth_tenant
      );
      if (submitTenant) base.oauth_tenant = submitTenant;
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
    }
    return base;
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
        tr(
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
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('测试请求失败', 'Connection test failed')
      );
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
    if (authType === 'oauth2') {
      const hasSavedOAuth =
        editingAccount?.auth_type === 'oauth2' && Boolean(editingAccount.has_oauth_token);
      const hasBrowserTicket = oauthInputSource === 'browser' && Boolean(oauthTicket);
      const hasRawToken = oauthInputSource === 'token' && Boolean(oauthRefreshToken.trim());
      if (!hasSavedOAuth && !hasBrowserTicket && !hasRawToken) {
        setErrorMsg(
          oauthInputSource === 'browser'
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
      // 当修复异常账号且账号处于启用态时，先实测新凭据/新网络配置是否已可连上，避免填错密码后盲目关窗又变红
      if (editingAccount && editingAccount.status === 'error' && enabled) {
        const res = await api.testAccount({
          ...payload,
          account_id: editingAccount.id,
        });
        setTestResult(res);
        if (!res.success) {
          setAllowForceSave(true);
          return;
        }
      }
      await persistAccount(payload);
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
            {parsedEditingError.summary}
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
                  : parsedEditingError.oauthReauthNeeded
                  ? tr(
                      '该账号的 Microsoft OAuth2 授权或 Refresh Token 已失效（如修改过密码、被管理员撤销或长期未刷新）。请点击下方「重新通过 Microsoft 浏览器登录」或更换有效 Refresh Token 后点击保存。',
                      'This Microsoft OAuth2 grant or Refresh Token is no longer valid (password changed, revoked, or expired). Re-authenticate in browser or update the Refresh Token below, then click Save.'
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
          <div className="p-2.5 rounded-xl border border-amber-200/90 bg-amber-50/85 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-[11.5px] leading-relaxed">
              {tr(
                '密码模式仅适用于仍开放 Basic Auth 的企业 Exchange 邮箱；个人 Outlook / Hotmail / Live / MSN 请切换到下方的「Microsoft OAuth2（推荐）」登录。',
                'Password mode only works for enterprise Exchange mailboxes with Basic Auth enabled. Personal Outlook / Hotmail / Live / MSN accounts should use Microsoft OAuth2 below.'
              )}
            </div>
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
          value={email}
          onChange={(e) => applyPresetByEmail(e.target.value)}
          placeholder={
            provider === 'gmail'
              ? 'example@gmail.com'
              : provider === 'qq'
              ? '123456@qq.com'
              : provider === '163'
              ? 'example@163.com'
              : provider === 'outlook'
              ? 'name@outlook.com'
              : 'name@domain.com'
          }
          className={inputCls}
        />
      </div>

      {/* 认证方式切换（Microsoft 域名或自定义域名企业 M365 可按需切换 OAuth2） */}
      {(provider === 'outlook' || provider === 'custom' || authType === 'oauth2') && (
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
              {tr('Microsoft OAuth2（推荐）', 'Microsoft OAuth2')}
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
                : tr('密码 / 授权码', 'Password / App Code')}
            </button>
          </div>
        </div>
      )}

      {/* 核心第 2 项：OAuth2 授权面板 或 应用专用密码输入框 */}
      {authType === 'oauth2' ? (
        <OutlookOAuthPanel
          editingAccount={editingAccount}
          email={email}
          proxyMode={proxyMode}
          customProxy={customProxy}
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
            parsedEditingError?.basicAuthDisabled || parsedEditingError?.oauthReauthNeeded
          )}
          inputCls={inputCls}
        />
      ) : (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
            <label className="font-medium text-slate-700 dark:text-slate-300">
              {provider === 'gmail'
                ? tr('16 位应用专用密码', '16-char App Password')
                : provider === 'outlook'
                ? tr('企业 Exchange 密码 / 应用密码', 'Enterprise Exchange / App Password')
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
                  value={imapHost}
                  onChange={(e) => setImapHost(e.target.value)}
                  placeholder="imap.example.com"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  {tr('IMAP SSL 端口', 'IMAP Port')}
                </label>
                <input
                  type="number"
                  required
                  value={imapPort}
                  onChange={(e) => setImapPort(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
            </div>

            {/* Full 版专属：自定义发信服务器与端口（留空自动推导） */}
            {!IS_LITE_EDITION && (
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    {tr('自定义 SMTP 主机（选填）', 'Custom SMTP Host (Optional)')}
                  </label>
                  <input
                    type="text"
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
                    value={smtpPortInput}
                    onChange={(e) => setSmtpPortInput(e.target.value)}
                    placeholder="465 / 587"
                    className={inputCls}
                  />
                </div>
              </div>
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
                  {parsedTestError?.summary || testResult.error}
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
          {allowForceSave && editingAccount && (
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
