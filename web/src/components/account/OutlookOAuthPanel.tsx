import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  XCircle,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type OutlookAuthFlowSnapshot,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { isHostApp, openExternalUrl } from '../../platform/bridge';
import {
  OUTLOOK_ENTRA_REGISTER_URL,
  OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
  hasNonCommonGlobalTenant,
  isOutlookTenantPreset,
  isPublicCompatOutlookClientId,
  isRemoteNonLoopbackWebOrigin,
  isTerminalOAuthPollError,
  resolveEffectiveOutlookClientId,
  resolveEffectiveTenantLabel,
  resolveTenantForSubmit,
  resolveTenantSelectValue,
  shouldAcceptOAuthFlowPollResult,
  shouldAutoCollapseAppConfig,
  shouldCommitStartedOAuthFlow,
  shouldSubmitManualCallbackOnKeyDown,
} from '../../utils/outlookOAuthState';

export interface OutlookOAuthAuthorizedPayload {
  ticket: string;
  resolvedEmail?: string;
  clientId?: string;
  tenant?: string;
  expiresAt?: string;
  scope?: string;
}

export interface OutlookOAuthPanelProps {
  editingAccount: Account | null;
  email: string;
  proxyMode: string;
  customProxy: string;
  preferredTransport: 'auto' | 'imap' | 'graph';
  globalClientId: string;
  globalTenant: string;
  inputSource: 'browser' | 'token';
  onInputSourceChange: (mode: 'browser' | 'token') => void;
  clientId: string;
  onClientIdChange: (v: string) => void;
  tenant: string;
  onTenantChange: (v: string) => void;
  clientSecret: string;
  onClientSecretChange: (v: string) => void;
  refreshToken: string;
  onRefreshTokenChange: (v: string) => void;
  oauthTicket: string;
  authorizedMeta: {
    resolvedEmail?: string;
    expiresAt?: string;
    clientId?: string;
    tenant?: string;
    scope?: string;
  } | null;
  onAuthorized: (res: OutlookOAuthAuthorizedPayload) => void;
  onClearAuthorized: () => void;
  autoSaving?: boolean;
  emailMismatch?: {
    typedEmail: string;
    resolvedEmail: string;
    onUseResolvedEmail: () => void;
  } | null;
  isReauthNeeded?: boolean;
  forceOpenAppConfig?: boolean;
  inputCls: string;
}

function maskClientId(id: string): string {
  const clean = id.trim();
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

function formatExpiryLabel(iso?: string, tr?: (zh: string, en: string) => string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const diffMin = Math.round((ts - Date.now()) / 60000);
  if (diffMin <= 0) {
    return tr
      ? tr('访问令牌已到自动续期窗口（后台自动刷新）', 'Access token due for auto-refresh')
      : 'Expired / auto-refresh';
  }
  const timeStr = new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
  return tr
    ? tr(`Access Token 有效至 ${timeStr}（约 ${diffMin} 分钟，过期前自动无感刷新）`, `Token valid until ${timeStr} (~${diffMin}m, auto-refreshed)`)
    : `${timeStr} (~${diffMin}m)`;
}

export const OutlookOAuthPanel: React.FC<OutlookOAuthPanelProps> = ({
  editingAccount,
  email,
  proxyMode,
  customProxy,
  preferredTransport,
  globalClientId,
  globalTenant,
  inputSource,
  onInputSourceChange,
  clientId,
  onClientIdChange,
  tenant,
  onTenantChange,
  clientSecret,
  onClientSecretChange,
  refreshToken,
  onRefreshTokenChange,
  oauthTicket,
  authorizedMeta,
  onAuthorized,
  onClearAuthorized,
  autoSaving,
  emailMismatch,
  isReauthNeeded,
  forceOpenAppConfig,
  inputCls,
}) => {
  const { tr } = useI18n();
  const [preferCustomApp, setPreferCustomApp] = useState<boolean>(false);
  const { clientId: effectiveClientId, isImplicitPublicCompat } = useMemo(
    () =>
      resolveEffectiveOutlookClientId({
        inputClientId: clientId,
        editingAccountClientId: editingAccount?.oauth_client_id,
        globalClientId,
        inputSource,
        preferCustomApp,
      }),
    [
      clientId,
      editingAccount?.oauth_client_id,
      globalClientId,
      inputSource,
      preferCustomApp,
    ]
  );
  const displayGlobalTenant =
    isImplicitPublicCompat && !tenant.trim() ? 'common' : globalTenant;
  const effectiveTenant = useMemo(
    () => resolveEffectiveTenantLabel(tenant, displayGlobalTenant),
    [tenant, displayGlobalTenant]
  );
  const usingPublicCompat = useMemo(
    () => isPublicCompatOutlookClientId(effectiveClientId),
    [effectiveClientId]
  );

  const [appConfigOpen, setAppConfigOpen] = useState<boolean>(
    () => Boolean(forceOpenAppConfig) || !effectiveClientId
  );
  const [customRedirectUri, setCustomRedirectUri] = useState<string>('');
  const [selfHostGuideOpen, setSelfHostGuideOpen] = useState<boolean>(false);
  const [missingClientPromptMode, setMissingClientPromptMode] = useState<
    'pkce' | 'device_code' | null
  >(null);
  const [customTenantMode, setCustomTenantMode] = useState<boolean>(() => {
    const t = (tenant || editingAccount?.oauth_tenant || '').trim();
    return Boolean(t && !isOutlookTenantPreset(t));
  });
  const [flow, setFlow] = useState<OutlookAuthFlowSnapshot | null>(null);
  const [startingMode, setStartingMode] = useState<'pkce' | 'device_code' | null>(null);
  const [flowError, setFlowError] = useState('');
  const [manualCallbackOpen, setManualCallbackOpen] = useState(false);
  const [manualCallbackInput, setManualCallbackInput] = useState('');
  const [submittingManual, setSubmittingManual] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [copiedTag, setCopiedTag] = useState('');

  const mountedRef = useRef(true);
  const activeFlowIdRef = useRef<string | null>(null);
  const flowRef = useRef<OutlookAuthFlowSnapshot | null>(null);
  const accountIdRef = useRef<number | undefined>(editingAccount?.id);
  const prevAccountIdRef = useRef<number | undefined>(editingAccount?.id);
  const startSeqRef = useRef(0);
  const onAuthorizedRef = useRef(onAuthorized);
  const trRef = useRef(tr);
  const autoOpenedGlobalRef = useRef(false);

  onAuthorizedRef.current = onAuthorized;
  trRef.current = tr;
  accountIdRef.current = editingAccount?.id;

  // 首次异步拉取到全局 Client ID 且用户未手动输入时自动收起；避免用户手动输入首字符时面板意外折叠
  useEffect(() => {
    if (forceOpenAppConfig) {
      setAppConfigOpen(true);
      return;
    }
    if (
      shouldAutoCollapseAppConfig({
        alreadyAutoCollapsed: autoOpenedGlobalRef.current,
        inputClientId: clientId,
        editingAccountClientId: editingAccount?.oauth_client_id,
        globalClientId,
        inputSource,
      })
    ) {
      autoOpenedGlobalRef.current = true;
      setAppConfigOpen(false);
    }
  }, [clientId, editingAccount?.oauth_client_id, globalClientId, inputSource, forceOpenAppConfig]);

  useEffect(() => {
    if (effectiveClientId && missingClientPromptMode) {
      setMissingClientPromptMode(null);
    }
  }, [effectiveClientId, missingClientPromptMode]);

  // 切换到导入 Refresh Token 且无可用 Client ID 时自动展开配置区提醒匹配签发应用
  useEffect(() => {
    if (inputSource === 'token' && !effectiveClientId) {
      setAppConfigOpen(true);
    }
  }, [inputSource, effectiveClientId]);

  // 切换编辑账号时取消旧账号未完成的后端监听并重置临时 Flow 状态
  useEffect(() => {
    const switched = prevAccountIdRef.current !== editingAccount?.id;
    prevAccountIdRef.current = editingAccount?.id;
    if (!switched) return;

    startSeqRef.current += 1;
    const pending = flowRef.current;
    const oldFlowId =
      pending && pending.status === 'pending' && pending.flow_id
        ? pending.flow_id
        : activeFlowIdRef.current;
    activeFlowIdRef.current = null;
    flowRef.current = null;
    if (oldFlowId) {
      api.cancelOutlookOAuthFlow(oldFlowId).catch(() => null);
    }

    setFlow(null);
    setStartingMode(null);
    setFlowError('');
    setMissingClientPromptMode(null);
    setPreferCustomApp(false);
    setManualCallbackOpen(false);
    setManualCallbackInput('');
    setSubmittingManual(false);
    const nextTenant = (editingAccount?.oauth_tenant || '').trim();
    setCustomTenantMode(Boolean(nextTenant && !isOutlookTenantPreset(nextTenant)));
  }, [editingAccount?.id]);

  // 组件卸载时兜底清理未完成的后端本地回调监听，释放临时端口（兼容 React 19 StrictMode 重挂载）
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startSeqRef.current += 1;
      const pending = flowRef.current;
      const oldFlowId =
        pending && pending.status === 'pending' && pending.flow_id
          ? pending.flow_id
          : activeFlowIdRef.current;
      activeFlowIdRef.current = null;
      flowRef.current = null;
      if (oldFlowId) {
        api.cancelOutlookOAuthFlow(oldFlowId).catch(() => null);
      }
    };
  }, []);

  // 轮询 + SSE 实时事件 + 切回窗口聚焦立即同步待授权 Flow 状态（规避桌面端后台定时器节流与静默失联）
  const activeFlowId = flow?.flow_id;
  const activeFlowStatus = flow?.status;
  useEffect(() => {
    if (!activeFlowId || activeFlowStatus !== 'pending') return;
    let disposed = false;
    let inFlight = false;
    let consecutiveErrors = 0;

    const pollOnce = async () => {
      if (
        disposed ||
        inFlight ||
        !shouldAcceptOAuthFlowPollResult({
          disposed,
          mounted: mountedRef.current,
          activeFlowId: activeFlowIdRef.current,
          flowId: activeFlowId,
        })
      ) {
        return;
      }
      inFlight = true;
      try {
        const snap = await api.getOutlookOAuthFlow(activeFlowId);
        consecutiveErrors = 0;
        if (
          !shouldAcceptOAuthFlowPollResult({
            disposed,
            mounted: mountedRef.current,
            activeFlowId: activeFlowIdRef.current,
            flowId: activeFlowId,
          })
        ) {
          return;
        }
        flowRef.current = snap;
        if (snap.status !== 'pending') {
          activeFlowIdRef.current = null;
        }
        setFlow(snap);
        if (snap.status === 'authorized' && snap.oauth_ticket) {
          onAuthorizedRef.current({
            ticket: snap.oauth_ticket,
            resolvedEmail: snap.resolved_email,
            clientId: snap.resolved_client_id,
            tenant: snap.resolved_tenant,
            expiresAt: snap.expires_at,
            scope: snap.scope,
          });
        } else if (snap.status === 'failed') {
          setFlowError(
            snap.error ||
              trRef.current(
                'Microsoft 授权未完成，请重试。',
                'Microsoft authorization did not complete.'
              )
          );
        }
      } catch (err: unknown) {
        consecutiveErrors += 1;
        if (
          (isTerminalOAuthPollError(err) || consecutiveErrors >= 6) &&
          shouldAcceptOAuthFlowPollResult({
            disposed,
            mounted: mountedRef.current,
            activeFlowId: activeFlowIdRef.current,
            flowId: activeFlowId,
          })
        ) {
          activeFlowIdRef.current = null;
          flowRef.current = null;
          setFlow(null);
          setFlowError(
            isTerminalOAuthPollError(err)
              ? trRef.current(
                  '授权会话已过期或服务已重启，请重新点击「使用 Microsoft 浏览器登录」。',
                  'Authorization session expired or service restarted. Please click "Sign in with Microsoft" again.'
                )
              : trRef.current(
                  '查询授权状态多次失败，请检查本地服务连接后重新授权。',
                  'Failed to check authorization status repeatedly. Please retry sign-in.'
                )
          );
        }
      } finally {
        inFlight = false;
      }
    };

    const onWindowFocus = () => {
      void pollOnce();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void pollOnce();
      }
    };
    const onFlowPush = (ev: Event) => {
      const detail = (ev as CustomEvent<{ flow_id?: string }>).detail;
      if (!detail?.flow_id || detail.flow_id === activeFlowId) {
        void pollOnce();
      }
    };

    const timer = window.setInterval(() => {
      void pollOnce();
    }, 1200);
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('maillite:oauth-flow-updated', onFlowPush);

    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('maillite:oauth-flow-updated', onFlowPush);
    };
  }, [activeFlowId, activeFlowStatus]);

  const markCopied = async (tag: string, text: string) => {
    const ok = await copyText(text);
    if (ok) {
      setCopiedTag(tag);
      window.setTimeout(() => {
        setCopiedTag((prev) => (prev === tag ? '' : prev));
      }, 1800);
    }
  };

  const switchToCustomEntraApp = () => {
    setPreferCustomApp(true);
    if (isPublicCompatOutlookClientId(clientId)) {
      onClientIdChange('');
    }
    setAppConfigOpen(true);
    setSelfHostGuideOpen(true);
    setFlowError('');
  };

  const applyPublicCompatConfig = () => {
    setPreferCustomApp(false);
    onClientIdChange(OUTLOOK_PUBLIC_COMPAT_CLIENT_ID);
    const cleanTenant = tenant.trim();
    if (
      customTenantMode ||
      (cleanTenant !== '' && !isOutlookTenantPreset(cleanTenant)) ||
      (cleanTenant === '' && hasNonCommonGlobalTenant(globalTenant))
    ) {
      setCustomTenantMode(false);
      onTenantChange('common');
    } else if (!cleanTenant) {
      onTenantChange('common');
    }
    if (clientSecret) {
      onClientSecretChange('');
    }
    if (customRedirectUri) {
      setCustomRedirectUri('');
    }
    setFlowError('');
    setMissingClientPromptMode(null);
  };

  const handleStartFlow = async (
    mode: 'pkce' | 'device_code',
    overrides?: {
      clientId?: string;
      tenant?: string;
      clientSecret?: string;
    }
  ) => {
    if (proxyMode === 'custom' && !customProxy.trim()) {
      setFlowError(
        trRef.current(
          '当前选择了自定义代理，请先在下方高级选项中填写代理地址。',
          'Custom proxy is selected; please enter the proxy URL under Advanced Options first.'
        )
      );
      return;
    }
    const overrideClientId = overrides?.clientId?.trim() || '';
    const resolvedClientId = overrideClientId || effectiveClientId;
    if (!resolvedClientId) {
      setAppConfigOpen(true);
      setMissingClientPromptMode(mode);
      setFlowError(
        trRef.current(
          '尚未设置 Microsoft Client ID。个人 Outlook / Hotmail 用户可直接点击下方按钮使用 Mozilla Thunderbird 公共兼容配置免注册登录，或展开下方填写自建 Entra 应用 ID。',
          'No Microsoft Client ID configured yet. Personal Outlook / Hotmail users can click below to sign in with the no-setup Mozilla Thunderbird public compatibility profile, or enter your own Entra Client ID.'
        )
      );
      return;
    }

    const startSeq = ++startSeqRef.current;
    const startAccountId = accountIdRef.current;
    const prevFlow = flowRef.current;
    const prevFlowId =
      prevFlow?.status === 'pending' && prevFlow.flow_id
        ? prevFlow.flow_id
        : activeFlowIdRef.current;
    activeFlowIdRef.current = null;
    flowRef.current = null;

    setStartingMode(mode);
    setFlow(null);
    setFlowError('');
    setMissingClientPromptMode(null);
    setManualCallbackInput('');
    onClearAuthorized();

    if (prevFlowId) {
      await api.cancelOutlookOAuthFlow(prevFlowId).catch(() => null);
      if (
        !shouldCommitStartedOAuthFlow({
          mounted: mountedRef.current,
          currentAccountId: accountIdRef.current,
          startAccountId,
          currentSeq: startSeqRef.current,
          startSeq,
        })
      ) {
        return;
      }
    }

    const submitClientId =
      overrideClientId ||
      clientId.trim() ||
      (isImplicitPublicCompat ? OUTLOOK_PUBLIC_COMPAT_CLIENT_ID : undefined);
    const submitClientSecret =
      overrides?.clientSecret !== undefined
        ? overrides.clientSecret.trim() || undefined
        : isPublicCompatOutlookClientId(resolvedClientId)
        ? undefined
        : clientSecret.trim() || undefined;
    const submitTenant =
      overrides?.tenant !== undefined
        ? overrides.tenant.trim()
        : isImplicitPublicCompat && hasNonCommonGlobalTenant(globalTenant) && !tenant.trim()
        ? 'common'
        : resolveTenantForSubmit(
            tenant,
            globalTenant,
            editingAccount?.oauth_tenant
          );

    try {
      const trimmedRedirectUri = isPublicCompatOutlookClientId(resolvedClientId)
        ? ''
        : customRedirectUri.trim();
      const snap = await api.startOutlookOAuth({
        mode,
        account_id: editingAccount?.id,
        email: email.trim() || undefined,
        client_id: submitClientId,
        client_secret: submitClientSecret,
        tenant: submitTenant || undefined,
        redirect_uri: trimmedRedirectUri || undefined,
        proxy_mode: proxyMode,
        custom_proxy: customProxy.trim() || undefined,
        include_smtp: !IS_LITE_EDITION,
        preferred_transport: preferredTransport,
      });
      if (
        !shouldCommitStartedOAuthFlow({
          mounted: mountedRef.current,
          currentAccountId: accountIdRef.current,
          startAccountId,
          currentSeq: startSeqRef.current,
          startSeq,
        })
      ) {
        if (snap.flow_id) {
          api.cancelOutlookOAuthFlow(snap.flow_id).catch(() => null);
        }
        return;
      }
      flowRef.current = snap;
      activeFlowIdRef.current = snap.status === 'pending' ? snap.flow_id : null;
      setFlow(snap);
      if (mode === 'pkce') {
        const needsManualPaste =
          Boolean(trimmedRedirectUri) ||
          (typeof window !== 'undefined' &&
            isRemoteNonLoopbackWebOrigin(window.location.hostname, isHostApp()));
        if (needsManualPaste) {
          setManualCallbackOpen(true);
        }
        if (snap.auth_url) {
          await openExternalUrl(snap.auth_url);
        }
      } else if (mode === 'device_code' && snap.verification_uri) {
        await openExternalUrl(snap.verification_uri);
      }
    } catch (err: unknown) {
      if (
        !shouldCommitStartedOAuthFlow({
          mounted: mountedRef.current,
          currentAccountId: accountIdRef.current,
          startAccountId,
          currentSeq: startSeqRef.current,
          startSeq,
        })
      ) {
        return;
      }
      flowRef.current = null;
      activeFlowIdRef.current = null;
      setFlow(null);
      setFlowError(
        err instanceof Error
          ? err.message
          : trRef.current(
              '无法启动 Microsoft OAuth2 授权流程',
              'Failed to start Microsoft OAuth2 flow'
            )
      );
    } finally {
      if (
        mountedRef.current &&
        startSeqRef.current === startSeq &&
        accountIdRef.current === startAccountId
      ) {
        setStartingMode(null);
      }
    }
  };

  const handleCancelFlow = async () => {
    startSeqRef.current += 1;
    const active = flowRef.current || flow;
    const oldFlowId = active?.flow_id || activeFlowIdRef.current;
    activeFlowIdRef.current = null;
    flowRef.current = null;
    setFlow(null);
    setStartingMode(null);
    setFlowError('');
    setMissingClientPromptMode(null);
    if (oldFlowId) {
      await api.cancelOutlookOAuthFlow(oldFlowId).catch(() => null);
    }
  };

  const handleCompleteManualCallback = async () => {
    const activeFlow = flowRef.current || flow;
    const targetFlowId = activeFlow?.flow_id;
    const rawCallback = manualCallbackInput.trim();
    if (submittingManual || !targetFlowId || !rawCallback) return;
    const startAccountId = accountIdRef.current;
    setSubmittingManual(true);
    setFlowError('');
    try {
      const snap = await api.completeOutlookOAuthCallback(
        targetFlowId,
        rawCallback
      );
      if (
        !mountedRef.current ||
        accountIdRef.current !== startAccountId ||
        activeFlowIdRef.current !== targetFlowId
      ) {
        return;
      }
      flowRef.current = snap;
      if (snap.status !== 'pending') {
        activeFlowIdRef.current = null;
      }
      setFlow(snap);
      if (snap.status === 'authorized' && snap.oauth_ticket) {
        onAuthorizedRef.current({
          ticket: snap.oauth_ticket,
          resolvedEmail: snap.resolved_email,
          clientId: snap.resolved_client_id,
          tenant: snap.resolved_tenant,
          expiresAt: snap.expires_at,
          scope: snap.scope,
        });
      }
    } catch (err: unknown) {
      if (
        !mountedRef.current ||
        accountIdRef.current !== startAccountId ||
        activeFlowIdRef.current !== targetFlowId
      ) {
        return;
      }
      setFlowError(
        err instanceof Error
          ? err.message
          : trRef.current(
              '回调链接或授权码校验失败',
              'Failed to validate callback URL or authorization code'
            )
      );
    } finally {
      if (mountedRef.current && accountIdRef.current === startAccountId) {
        setSubmittingManual(false);
      }
    }
  };

  const hasSavedOAuth =
    editingAccount?.auth_type === 'oauth2' && Boolean(editingAccount.has_oauth_token);
  const trimmedGlobalTenant = displayGlobalTenant.trim();
  const showGlobalDefaultOption = hasNonCommonGlobalTenant(displayGlobalTenant);
  const tenantSelectValue = resolveTenantSelectValue(
    tenant,
    displayGlobalTenant,
    customTenantMode
  );

  return (
    <div className="space-y-3">
      {/* 已有 OAuth2 凭据状态提示（编辑模式） */}
      {hasSavedOAuth && !oauthTicket && (
        <div
          className={`p-3 rounded-xl border flex items-start justify-between gap-2 ${
            isReauthNeeded
              ? 'border-amber-200 bg-amber-50/80 text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-100'
              : 'border-emerald-200/80 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-100'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <ShieldCheck
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                isReauthNeeded
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            />
            <div className="space-y-0.5 min-w-0 text-[11.5px]">
              <div className="font-semibold">
                {isReauthNeeded
                  ? tr(
                      '当前 OAuth2 授权已失效，请重新授权或更换 Refresh Token',
                      'Current OAuth2 grant needs re-authorization'
                    )
                  : tr(
                      '已绑定 Microsoft OAuth2 凭证（支持后台自动刷新）',
                      'Microsoft OAuth2 Connected (Auto-Refresh Active)'
                    )}
              </div>
              <div className="text-[11px] opacity-85 break-words">
                {[
                  editingAccount.oauth_client_id
                    ? `Client: ${maskClientId(editingAccount.oauth_client_id)}`
                    : '',
                  editingAccount.oauth_tenant
                    ? `Tenant: ${editingAccount.oauth_tenant}`
                    : '',
                  editingAccount.oauth_expires_at
                    ? formatExpiryLabel(editingAccount.oauth_expires_at, tr)
                    : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
              {!IS_LITE_EDITION &&
                editingAccount.oauth_scope &&
                !editingAccount.oauth_scope.toLowerCase().includes('smtp.send') && (
                  <div className="text-[11px] text-amber-700 dark:text-amber-300">
                    {tr(
                      '提示：当前令牌仅含收信权限 (IMAP)，如需 Full 版发信可点击下方重新浏览器授权补充 SMTP.Send。',
                      'Note: Current token only covers IMAP read. Re-authorize in browser to grant SMTP.Send for outgoing mail.'
                    )}
                  </div>
                )}
            </div>
          </div>
        </div>
      )}

      {/* 本轮刚完成浏览器/设备码授权的绿卡 */}
      {oauthTicket && (
        <div className="space-y-2">
          <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50/90 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/35 dark:text-emerald-100 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              {autoSaving ? (
                <Loader2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-0.5 text-[11.5px] min-w-0">
                <div className="font-semibold text-emerald-900 dark:text-emerald-200">
                  {autoSaving
                    ? tr(
                        'Microsoft OAuth2 授权成功，正在自动添加邮箱…',
                        'Microsoft OAuth2 Authorized — adding mailbox…'
                      )
                    : tr(
                        'Microsoft OAuth2 授权成功，尚未保存（请点击右下角保存）',
                        'Microsoft OAuth2 Authorized (Click Save below to finish)'
                      )}
                </div>
                <div className="text-[11px] opacity-90 break-words">
                  {authorizedMeta?.resolvedEmail
                    ? tr(
                        `授权账号：${authorizedMeta.resolvedEmail}`,
                        `Signed in as: ${authorizedMeta.resolvedEmail}`
                      )
                    : tr(
                        '请确认上方邮箱地址后点击右下角「保存」完成接入',
                        'Confirm email address above and click Save below'
                      )}
                  {authorizedMeta?.expiresAt
                    ? ` · ${formatExpiryLabel(authorizedMeta.expiresAt, tr)}`
                    : ''}
                </div>
              </div>
            </div>
            {!autoSaving && (
              <button
                type="button"
                onClick={() => {
                  startSeqRef.current += 1;
                  activeFlowIdRef.current = null;
                  flowRef.current = null;
                  setFlow(null);
                  onClearAuthorized();
                }}
                className="text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:underline shrink-0 cursor-pointer"
              >
                {tr('重新授权', 'Re-auth')}
              </button>
            )}
          </div>

          {emailMismatch && (
            <div className="p-2.5 rounded-xl border border-amber-200/90 bg-amber-50/90 text-amber-950 dark:border-amber-500/35 dark:bg-amber-500/12 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
              <span className="leading-relaxed">
                {editingAccount
                  ? tr(
                      `浏览器实际登录的 Microsoft 账号（${emailMismatch.resolvedEmail}）与当前待修复邮箱（${emailMismatch.typedEmail}）不一致，无法混用令牌。请点击右上角「重新授权」并使用 ${emailMismatch.typedEmail} 登录。`,
                      `Signed-in Microsoft account (${emailMismatch.resolvedEmail}) does not match this mailbox (${emailMismatch.typedEmail}). Click "Re-auth" above and sign in as ${emailMismatch.typedEmail}.`
                    )
                  : tr(
                      `上方填写的邮箱（${emailMismatch.typedEmail}）与浏览器实际登录的 Microsoft 账号（${emailMismatch.resolvedEmail}）不一致，直接连接会被微软拒绝。`,
                      `Entered email (${emailMismatch.typedEmail}) differs from the Microsoft account you signed in with (${emailMismatch.resolvedEmail}); IMAP auth will fail unless they match.`
                    )}
              </span>
              {!editingAccount && (
                <button
                  type="button"
                  disabled={autoSaving}
                  onClick={emailMismatch.onUseResolvedEmail}
                  className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  <span>
                    {tr(
                      `改用 ${emailMismatch.resolvedEmail} 并添加`,
                      `Use ${emailMismatch.resolvedEmail} & Add`
                    )}
                  </span>
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 授权来源切换：浏览器 / 设备码登录 vs 导入 Refresh Token */}
      <div className="grid grid-cols-2 p-0.5 rounded-lg bg-slate-100 dark:bg-tg-canvas border border-slate-200/80 dark:border-white/[0.08]">
        <button
          type="button"
          onClick={() => onInputSourceChange('browser')}
          className={`py-1.5 px-2 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            inputSource === 'browser'
              ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          {tr('浏览器 / 设备码登录', 'Browser / Device Login')}
        </button>
        <button
          type="button"
          onClick={() => {
            onInputSourceChange('token');
            if (flowRef.current?.status === 'pending' || startingMode !== null) {
              void handleCancelFlow();
            }
          }}
          className={`py-1.5 px-2 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
            inputSource === 'token'
              ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
        >
          {tr('导入 Refresh Token', 'Import Refresh Token')}
        </button>
      </div>

      {inputSource === 'browser' ? (
        <div className="space-y-2.5">
          {!flow || flow.status !== 'pending' ? (
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={startingMode !== null}
                  onClick={() => void handleStartFlow('pkce')}
                  className="flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#0078d4] hover:bg-[#106ebe] text-white font-semibold shadow-2xs transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {startingMode === 'pkce' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <KeyRound className="w-4 h-4" />
                  )}
                  <span>
                    {oauthTicket || hasSavedOAuth
                      ? tr('重新通过 Microsoft 浏览器登录', 'Re-authenticate in Browser')
                      : tr('使用 Microsoft 浏览器登录', 'Sign in with Microsoft')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={startingMode !== null}
                  onClick={() => void handleStartFlow('device_code')}
                  title={tr(
                    '适用于无桌面环境（NAS / Docker / 远程 SSH），在任意设备上打开网页输入 8 位代码完成授权',
                    'Ideal for NAS / Docker / SSH servers: open URL on any device and enter code'
                  )}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl border border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-slate-200 font-medium transition-colors disabled:opacity-60 cursor-pointer"
                >
                  {startingMode === 'device_code' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Terminal className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  )}
                  <span>{tr('设备码登录', 'Device Code')}</span>
                </button>
              </div>
              {usingPublicCompat && (
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed px-0.5">
                  <span>
                    {tr(
                      '免注册模式（Mozilla Thunderbird 开源公共兼容配置）：授权确认页将显示「Mozilla Thunderbird」，数据仅本地直连微软。',
                      'No-setup mode (Mozilla Thunderbird public profile): Microsoft consent will show "Mozilla Thunderbird"; tokens stay local.'
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={switchToCustomEntraApp}
                    className="text-blue-600 dark:text-blue-400 hover:underline font-medium shrink-0 cursor-pointer"
                  >
                    {tr('改用自建 Entra 应用', 'Use custom Entra app')}
                  </button>
                </div>
              )}
            </div>
          ) : flow.mode === 'device_code' ? (
            /* Device Code Flow 等待卡片 */
            <div className="p-3.5 rounded-xl border border-blue-200/90 bg-blue-50/70 dark:border-blue-500/35 dark:bg-blue-950/25 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-blue-900 dark:text-blue-200">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
                  <span>
                    {tr('正在等待设备码授权完成…', 'Waiting for Device Code authorization…')}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCancelFlow()}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{tr('取消', 'Cancel')}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="px-3 py-1.5 rounded-lg bg-white dark:bg-tg-input border border-blue-200 dark:border-blue-500/30 font-mono text-sm font-bold tracking-wider text-slate-900 dark:text-white select-all">
                  {flow.user_code || '--------'}
                </div>
                {flow.user_code && (
                  <button
                    type="button"
                    onClick={() => void markCopied('device_code', flow.user_code || '')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-blue-100/70 dark:bg-white/10 dark:hover:bg-white/15 border border-blue-200 dark:border-blue-400/30 text-blue-800 dark:text-blue-200 font-medium cursor-pointer"
                  >
                    <ClipboardCopy className="w-3.5 h-3.5" />
                    <span>
                      {copiedTag === 'device_code'
                        ? tr('已复制代码', 'Copied')
                        : tr('复制代码', 'Copy Code')}
                    </span>
                  </button>
                )}
                {flow.verification_uri && (
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(flow.verification_uri || '')}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white font-medium cursor-pointer"
                  >
                    <span>{tr('打开 Microsoft 验证页', 'Open Verification Page')}</span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>

              <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {tr(
                  '请在任意浏览器打开验证页面并粘贴上方代码登录 Microsoft 账号；完成同意授权后本窗口将自动识别。',
                  'Open the verification page in any browser, enter the code above, and approve access. This window updates automatically.'
                )}
              </p>
            </div>
          ) : (
            /* PKCE 浏览器回调等待卡片 */
            <div className="p-3.5 rounded-xl border border-blue-200/90 bg-blue-50/70 dark:border-blue-500/35 dark:bg-blue-950/25 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold text-blue-900 dark:text-blue-200">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
                  <span>
                    {tr('请在已打开的浏览器窗口中登录 Microsoft…', 'Complete sign-in in your browser…')}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => void handleCancelFlow()}
                  className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 cursor-pointer"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{tr('取消等待', 'Cancel')}</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {flow.auth_url && (
                  <>
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(flow.auth_url || '')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-blue-100/70 dark:bg-white/10 dark:hover:bg-white/15 border border-blue-200 dark:border-blue-400/30 text-blue-800 dark:text-blue-200 text-[11px] font-medium cursor-pointer"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>{tr('重新打开登录页', 'Open Sign-in Page')}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void markCopied('auth_url', flow.auth_url || '')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-blue-100/70 dark:bg-white/10 dark:hover:bg-white/15 border border-blue-200 dark:border-blue-400/30 text-blue-800 dark:text-blue-200 text-[11px] font-medium cursor-pointer"
                    >
                      <ClipboardCopy className="w-3 h-3" />
                      <span>
                        {copiedTag === 'auth_url'
                          ? tr('已复制链接', 'Copied URL')
                          : tr('复制登录链接', 'Copy Sign-in URL')}
                      </span>
                    </button>
                  </>
                )}
              </div>

              <div className="pt-1 border-t border-blue-200/60 dark:border-blue-500/20">
                <button
                  type="button"
                  onClick={() => setManualCallbackOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-800 dark:text-blue-300 hover:underline cursor-pointer"
                >
                  {manualCallbackOpen ? (
                    <ChevronDown className="w-3 h-3" />
                  ) : (
                    <ChevronRight className="w-3 h-3" />
                  )}
                  <span>
                    {tr(
                      '远程部署 / 无法自动回跳 localhost？点此手动粘贴回调 URL',
                      'Remote server / localhost blocked? Paste callback URL or code manually'
                    )}
                  </span>
                </button>

                {manualCallbackOpen && (
                  <div className="mt-2 space-y-2">
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
                      {tr(
                        `在登录完成浏览器跳转到 ${flow.redirect_uri || 'http://localhost'} 后（即使页面提示无法连接），复制浏览器地址栏完整 URL 或其中的 code= 参数粘贴到下方：`,
                        `After Microsoft redirects to ${flow.redirect_uri || 'http://localhost'} (even if connection fails), copy the full address-bar URL or code parameter below:`
                      )}
                    </p>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        autoCorrect="off"
                        autoCapitalize="off"
                        spellCheck={false}
                        value={manualCallbackInput}
                        onChange={(e) => setManualCallbackInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (
                            shouldSubmitManualCallbackOnKeyDown({
                              key: e.key,
                              isComposing: e.nativeEvent.isComposing,
                              keyCode: e.keyCode,
                            })
                          ) {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleCompleteManualCallback();
                          }
                        }}
                        placeholder="http://localhost:xxxx/?code=M.C5xx...&state=..."
                        className={`${inputCls} font-mono text-[11px]`}
                      />
                      <button
                        type="button"
                        disabled={submittingManual || !manualCallbackInput.trim()}
                        onClick={() => void handleCompleteManualCallback()}
                        className="shrink-0 inline-flex items-center gap-1 px-3 py-2 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white font-medium disabled:opacity-50 cursor-pointer"
                      >
                        {submittingManual ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="w-3.5 h-3.5" />
                        )}
                        <span>{tr('提交完成', 'Submit')}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* 直接导入 Refresh Token 标签页 */
        <div className="space-y-2">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="font-medium text-slate-700 dark:text-slate-300">
                Refresh Token
                {hasSavedOAuth && !refreshToken && (
                  <span className="text-slate-400 dark:text-slate-500 font-normal ml-1">
                    {tr('（留空保持已存令牌）', '(Leave blank to keep existing)')}
                  </span>
                )}
              </label>
              <button
                type="button"
                onClick={() => setShowToken((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
              >
                {showToken ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                <span>{showToken ? tr('隐藏', 'Hide') : tr('显示', 'Show')}</span>
              </button>
            </div>
            {showToken ? (
              <textarea
                rows={3}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={refreshToken}
                onChange={(e) => onRefreshTokenChange(e.target.value)}
                placeholder="M.C5xx_xxx..."
                className={`${inputCls} font-mono text-[11px]`}
              />
            ) : (
              <input
                type="password"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={refreshToken}
                onChange={(e) => onRefreshTokenChange(e.target.value)}
                placeholder={
                  hasSavedOAuth
                    ? tr('••••••••（如需替换请粘贴新的 Refresh Token）', '•••••••• (Paste new Refresh Token to replace)')
                    : tr('粘贴已有 Microsoft OAuth2 Refresh Token（如 M.C5xx...）', 'Paste Microsoft OAuth2 Refresh Token (e.g. M.C5xx...)')
                }
                className={`${inputCls} font-mono`}
              />
            )}
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {tr(
              '注意：Refresh Token 必须与签发它的 Client ID 一致（可在下方填写或沿用全局默认）；不支持手动篡改/伪造刷新令牌，若服务端返回 Refresh Token 轮换新值将自动加密落库。',
              'Note: Refresh Token must match the Client ID that issued it (configure below or use global default). Rotated refresh tokens are persisted automatically.'
            )}
          </p>
        </div>
      )}

      {flowError && (
        <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-200 text-[11.5px] leading-relaxed space-y-2">
          <div className="whitespace-pre-wrap break-words">{flowError}</div>
          {missingClientPromptMode && inputSource === 'browser' && !effectiveClientId && (
            <button
              type="button"
              disabled={startingMode !== null}
              onClick={() => {
                const targetMode = missingClientPromptMode;
                applyPublicCompatConfig();
                void handleStartFlow(targetMode, {
                  clientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
                  tenant: 'common',
                  clientSecret: '',
                });
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#0078d4] hover:bg-[#106ebe] text-white text-[11px] font-medium shadow-2xs transition-colors disabled:opacity-60 cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              <span>
                {missingClientPromptMode === 'device_code'
                  ? tr(
                      '使用公共兼容配置 (Thunderbird) 获取设备码',
                      'Use Public Compat Profile (Thunderbird) & Get Device Code'
                    )
                  : tr(
                      '使用公共兼容配置 (Thunderbird) 立即登录',
                      'Use Public Compat Profile (Thunderbird) & Sign In'
                    )}
              </span>
            </button>
          )}
        </div>
      )}

      {/* Microsoft Entra ID 应用配置（已设置默认 Client ID 时默认收起） */}
      <div className="rounded-xl border border-slate-200/90 dark:border-white/[0.08] bg-slate-50/70 dark:bg-tg-canvas/60 overflow-hidden">
        <button
          type="button"
          onClick={() => setAppConfigOpen((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-100/80 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700 dark:text-tg-text text-[11.5px]">
            {appConfigOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
            <span>{tr('Microsoft 应用凭据（Client ID / Tenant）', 'Microsoft App Config (Client ID / Tenant)')}</span>
          </span>
          <span className="text-[11px] font-mono text-slate-500 dark:text-tg-subtle truncate">
            {usingPublicCompat
              ? `${tr('Thunderbird 公共兼容', 'Thunderbird Compat')} · ${effectiveTenant}`
              : effectiveClientId
              ? `${maskClientId(effectiveClientId)} · ${effectiveTenant}`
              : tr('未配置（免注册一键启用）', 'Not set (1-click setup)')}
          </span>
        </button>

        {appConfigOpen && (
          <div className="px-3 pb-3 pt-2 border-t border-slate-200/75 dark:border-white/[0.07] space-y-2.5">
            {/* 方式 1：免注册开源公共兼容配置（个人 Outlook / Hotmail 推荐） */}
            <div
              className={`p-2.5 rounded-lg border space-y-1.5 text-[11px] leading-relaxed ${
                usingPublicCompat
                  ? 'bg-blue-50/80 dark:bg-blue-950/25 border-blue-200/85 dark:border-blue-500/35 text-blue-950 dark:text-blue-100'
                  : 'bg-white/90 dark:bg-tg-input/75 border-blue-200/75 dark:border-blue-500/30 text-slate-600 dark:text-slate-300'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-slate-100">
                  {usingPublicCompat
                    ? tr(
                        '已启用免注册公共兼容配置（Mozilla Thunderbird）',
                        'Public Compatibility Profile Active (Mozilla Thunderbird)'
                      )
                    : tr(
                        '个人账号免注册接入（推荐 · 公共兼容配置）',
                        'No-Setup Personal Account Access (Recommended)'
                      )}
                </span>
                {usingPublicCompat ? (
                  isPublicCompatOutlookClientId(clientId) || isImplicitPublicCompat ? (
                    <button
                      type="button"
                      onClick={switchToCustomEntraApp}
                      className="text-[11px] font-medium text-blue-700 dark:text-blue-300 hover:underline cursor-pointer"
                    >
                      {tr('改用自建 Entra 应用', 'Switch to custom Entra')}
                    </button>
                  ) : null
                ) : (
                  <button
                    type="button"
                    onClick={applyPublicCompatConfig}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#0078d4] hover:bg-[#106ebe] text-white text-[11px] font-medium shadow-2xs transition-colors cursor-pointer"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>{tr('一键填入', 'Use Public Profile')}</span>
                  </button>
                )}
              </div>
              <p className="text-[11px] opacity-90">
                {usingPublicCompat
                  ? tr(
                      '微软授权确认页将显示「Mozilla Thunderbird」，数据仅在本地直连微软，不经任何第三方服务器。保存后自动记住供后续账号复用；随时可改填您自建的 Entra Client ID。',
                      'Microsoft sign-in will display "Mozilla Thunderbird". All tokens remain local and connect directly to Microsoft. Saved automatically for future accounts; you can switch to your own Entra Client ID anytime.'
                    )
                  : tr(
                      '微软已停用无目录个人账户直接创建 Entra 应用。普通 @outlook.com / @hotmail.com 个人用户可直接借用开源客户端 Mozilla Thunderbird 的公开 Client ID 免注册登录（授权确认页将显示「Mozilla Thunderbird」，数据仅本地直连微软）。',
                      'Microsoft deprecated creating Entra apps outside a directory for standalone personal accounts. Personal @outlook.com / @hotmail.com users can use Mozilla Thunderbird’s public Client ID without registering in Azure (consent screen shows "Mozilla Thunderbird"; connects directly to Microsoft).'
                    )}
              </p>
            </div>

            {/* 方式 2：企业 / 开发者自建 Microsoft Entra 应用（折叠次级指引） */}
            <div className="rounded-lg bg-white/85 dark:bg-tg-input/70 border border-slate-200/70 dark:border-white/[0.07] overflow-hidden text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed">
              <button
                type="button"
                onClick={() => setSelfHostGuideOpen((v) => !v)}
                className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-slate-50/90 dark:hover:bg-white/[0.04] transition-colors cursor-pointer"
              >
                <span className="inline-flex items-center gap-1 font-medium text-slate-700 dark:text-slate-200">
                  {selfHostGuideOpen ? (
                    <ChevronDown className="w-3 h-3 text-slate-400" />
                  ) : (
                    <ChevronRight className="w-3 h-3 text-slate-400" />
                  )}
                  <span>
                    {tr(
                      '企业 / 开发者：自建 Microsoft Entra 应用指引（需已有 Azure / 组织目录）',
                      'Org / Developer: Register Your Own Entra App (Directory Required)'
                    )}
                  </span>
                </span>
                <span className="text-[10.5px] text-slate-400 dark:text-slate-500 shrink-0">
                  {selfHostGuideOpen ? tr('收起', 'Hide') : tr('展开步骤', 'Steps')}
                </span>
              </button>

              {selfHostGuideOpen && (
                <div className="px-2.5 pb-2.5 pt-1.5 border-t border-slate-200/70 dark:border-white/[0.07] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-amber-800 dark:text-amber-300">
                      {tr(
                        '提示：若页面提示「在目录外部创建应用程序的功能已被弃用」，说明账号尚未关联目录（需通过 Azure、Azure 学生认证或 M365 组织/开发者目录获取），个人号直接用上方公共兼容配置即可。',
                        'Note: If Entra says creating apps outside a directory is deprecated, your Microsoft account has no tenant yet (requires Azure, Azure for Students, or an M365 tenant). Personal users can use the public profile above.'
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => void openExternalUrl(OUTLOOK_ENTRA_REGISTER_URL)}
                      className="inline-flex items-center gap-1 font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer shrink-0"
                    >
                      <span>{tr('前往 Entra 管理中心', 'Open Entra Admin Center')}</span>
                      <ExternalLink className="w-3 h-3" />
                    </button>
                  </div>
                  <ol className="list-decimal list-inside space-y-0.5 text-[11px]">
                    <li>
                      {tr('在已有目录的「应用注册 -> 新注册」中，受支持的账户类型选「任何组织目录中的账户和个人 Microsoft 账户」', 'Under App registrations → New registration in your directory, choose "Any organizational directory and personal Microsoft accounts"')}
                    </li>
                    <li className="flex flex-wrap items-center gap-1">
                      <span>{tr('平台选「移动和桌面应用程序」并填写重定向 URI：', 'Redirect URI platform "Mobile and desktop applications":')}</span>
                      <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[10.5px]">
                        http://localhost
                      </code>
                      <button
                        type="button"
                        onClick={() => void markCopied('redirect', 'http://localhost')}
                        className="inline-flex items-center gap-0.5 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                      >
                        <ClipboardCopy className="w-2.5 h-2.5" />
                        <span>{copiedTag === 'redirect' ? tr('已复制', 'Copied') : tr('复制', 'Copy')}</span>
                      </button>
                    </li>
                    <li>
                      {tr('保存后在「身份验证 -> 高级设置」开启「允许公共客户端流 = 是」，复制应用程序 (客户端) ID 填入下方（保存后自动设为全局默认）。', 'Enable "Allow public client flows = Yes" under Authentication, then paste Application (client) ID below (auto-saved as default).')}
                    </li>
                  </ol>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-[11px]">
                  Client ID (Application ID)
                </label>
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={clientId}
                  onChange={(e) => onClientIdChange(e.target.value)}
                  placeholder={
                    globalClientId
                      ? isPublicCompatOutlookClientId(globalClientId)
                        ? tr(
                            '留空沿用全局默认 (Thunderbird 公共兼容)',
                            'Leave blank to use default (Thunderbird Compat)'
                          )
                        : tr(
                            `留空沿用全局默认 (${maskClientId(globalClientId)})`,
                            `Leave blank to use default (${maskClientId(globalClientId)})`
                          )
                      : isImplicitPublicCompat
                      ? tr(
                          '留空默认使用免注册公共兼容 (Thunderbird)',
                          'Leave blank to use no-setup public profile (Thunderbird)'
                        )
                      : 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'
                  }
                  className={`${inputCls} font-mono text-[11px]`}
                />
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-[11px]">
                  {tr('租户 (Tenant)', 'Tenant')}
                </label>
                <select
                  value={tenantSelectValue}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '__custom__') {
                      setCustomTenantMode(true);
                      if (isOutlookTenantPreset(tenant.trim())) {
                        onTenantChange('');
                      }
                    } else {
                      setCustomTenantMode(false);
                      onTenantChange(v);
                    }
                  }}
                  className={`${inputCls} text-[11px]`}
                >
                  {showGlobalDefaultOption && (
                    <option value="">
                      {tr(`默认 (${trimmedGlobalTenant})`, `Default (${trimmedGlobalTenant})`)}
                    </option>
                  )}
                  <option value="common">{tr('common（个人+组织）', 'common (All)')}</option>
                  <option value="consumers">{tr('consumers（仅个人）', 'consumers (Personal)')}</option>
                  <option value="organizations">{tr('organizations（仅企业）', 'organizations (Work)')}</option>
                  <option value="__custom__">{tr('自定义租户 ID/域名', 'Custom Tenant')}</option>
                </select>
              </div>
            </div>

            {(customTenantMode || (tenant.trim() !== '' && !isOutlookTenantPreset(tenant.trim()))) && (
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-[11px]">
                  {tr('自定义 Tenant ID / 域名', 'Custom Tenant ID / Domain')}
                </label>
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={tenant}
                  onChange={(e) => onTenantChange(e.target.value)}
                  placeholder="contoso.onmicrosoft.com"
                  className={`${inputCls} font-mono text-[11px]`}
                />
              </div>
            )}

            {tenant.trim() === '' &&
              showGlobalDefaultOption &&
              !isOutlookTenantPreset(trimmedGlobalTenant) && (
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(`将沿用全局 Tenant: ${trimmedGlobalTenant}`, `Uses global tenant: ${trimmedGlobalTenant}`)}
                </div>
              )}

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="font-medium text-slate-700 dark:text-slate-300 text-[11px]">
                  {tr('Client Secret（选填，公共客户端留空即可）', 'Client Secret (Optional, leave blank for public clients)')}
                </label>
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="text-[11px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showSecret ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                </button>
              </div>
              <input
                type={showSecret ? 'text' : 'password'}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={clientSecret}
                onChange={(e) => onClientSecretChange(e.target.value)}
                placeholder={tr('仅 Web / 机密应用需要，常规桌面注册留空', 'Only needed for confidential Web apps')}
                className={`${inputCls} font-mono text-[11px]`}
              />
            </div>

            {!usingPublicCompat && inputSource === 'browser' && (
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300 text-[11px]">
                    {tr(
                      '自定义 Redirect URI（选填，留空自动使用 http://localhost）',
                      'Custom Redirect URI (Optional, defaults to http://localhost)'
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setCustomRedirectUri(
                        'https://login.microsoftonline.com/common/oauth2/nativeclient'
                      )
                    }
                    className="text-[10.5px] text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                  >
                    {tr('填入 nativeclient 回调', 'Use nativeclient URI')}
                  </button>
                </div>
                <input
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={customRedirectUri}
                  onChange={(e) => setCustomRedirectUri(e.target.value)}
                  placeholder="http://localhost 或 https://login.microsoftonline.com/common/oauth2/nativeclient"
                  className={`${inputCls} font-mono text-[11px]`}
                />
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
