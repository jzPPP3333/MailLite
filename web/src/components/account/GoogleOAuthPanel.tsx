import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCopy,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type GoogleAuthFlowSnapshot,
} from '../../api/client';
import { useI18n } from '../../i18n';
import { isHostApp, openExternalUrl } from '../../platform/bridge';
import { parsePastedAccountTuple } from '../../utils/accountPasteParser';
import { isRemoteNonLoopbackWebOrigin } from '../../utils/outlookOAuthState';
import type { OutlookOAuthAuthorizedPayload } from './OutlookOAuthPanel';

export interface GoogleOAuthPanelProps {
  editingAccount: Account | null;
  email: string;
  proxyMode: string;
  customProxy: string;
  globalClientId: string;
  globalHasClientSecret?: boolean;
  inputSource: 'browser' | 'token';
  onInputSourceChange: (mode: 'browser' | 'token') => void;
  clientId: string;
  onClientIdChange: (v: string) => void;
  clientSecret: string;
  onClientSecretChange: (v: string) => void;
  refreshToken: string;
  onRefreshTokenChange: (v: string) => void;
  onEmailDetected?: (email: string) => void;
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
  inputCls: string;
  onSwitchToPassword: () => void;
}

const GCP_CREDENTIALS_URL = 'https://console.cloud.google.com/apis/credentials';
const GCP_CONSENT_URL = 'https://console.cloud.google.com/apis/credentials/consent';

function maskId(raw: string): string {
  const clean = raw.trim();
  if (clean.length <= 18) return clean;
  return `${clean.slice(0, 10)}…${clean.slice(-6)}`;
}

export const GoogleOAuthPanel: React.FC<GoogleOAuthPanelProps> = ({
  editingAccount,
  email,
  proxyMode,
  customProxy,
  globalClientId,
  globalHasClientSecret = false,
  inputSource,
  onInputSourceChange,
  clientId,
  onClientIdChange,
  clientSecret,
  onClientSecretChange,
  refreshToken,
  onRefreshTokenChange,
  onEmailDetected,
  oauthTicket,
  authorizedMeta,
  onAuthorized,
  onClearAuthorized,
  autoSaving = false,
  emailMismatch,
  inputCls,
  onSwitchToPassword,
}) => {
  const { tr } = useI18n();
  const [flow, setFlow] = useState<GoogleAuthFlowSnapshot | null>(null);
  const [starting, setStarting] = useState(false);
  const [flowError, setFlowError] = useState('');
  const [manualCallbackInput, setManualCallbackInput] = useState('');
  const [submittingManual, setSubmittingManual] = useState(false);
  const [showSecret, setShowSecret] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [saveDefaultConfig, setSaveDefaultConfig] = useState(true);
  const [savingDefault, setSavingDefault] = useState(false);
  const [defaultSavedMsg, setDefaultSavedMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const [publishGuideOpen, setPublishGuideOpen] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const activeFlowIdRef = useRef<string | null>(null);
  // 请求代际：每次发起授权/取消/切换账号/切换输入方式/unmount 都递增，用于丢弃在途响应并注销已启动的后端 flow
  const startGenerationRef = useRef(0);
  const onAuthorizedRef = useRef(onAuthorized);
  const mountedRef = useRef(true);
  onAuthorizedRef.current = onAuthorized;

  const effectiveClientId =
    clientId.trim() || editingAccount?.oauth_client_id?.trim() || globalClientId.trim();
  const hasStoredGoogleSecret = Boolean(
    globalHasClientSecret ||
      (editingAccount &&
        editingAccount.oauth_provider === 'google' &&
        editingAccount.has_oauth_token)
  );
  const hasAuthorized = Boolean(oauthTicket) && !autoSaving;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const handleFlowSnapshot = useCallback(
    (snap: GoogleAuthFlowSnapshot) => {
      setFlow(snap);
      if (snap.status === 'authorized' && snap.oauth_ticket) {
        stopPolling();
        activeFlowIdRef.current = null;
        setFlowError('');
        setManualCallbackInput('');
        onAuthorizedRef.current({
          ticket: snap.oauth_ticket,
          resolvedEmail: snap.resolved_email,
          clientId: snap.resolved_client_id || undefined,
          scope: snap.scope,
          expiresAt: snap.expires_at,
        });
      } else if (snap.status === 'failed' || snap.status === 'cancelled') {
        stopPolling();
        activeFlowIdRef.current = null;
        setFlowError(
          snap.error ||
            (snap.status === 'cancelled'
              ? tr('已取消 Google 授权', 'Google authorization cancelled')
              : tr('Google 授权未完成，请重试', 'Google authorization failed, please retry'))
        );
      }
    },
    [stopPolling, tr]
  );

  const startPolling = useCallback(
    (flowId: string) => {
      stopPolling();
      activeFlowIdRef.current = flowId;
      pollTimerRef.current = window.setInterval(() => {
        api
          .getGoogleOAuthFlow(flowId)
          .then((snap) => {
            if (!mountedRef.current || activeFlowIdRef.current !== flowId) return;
            handleFlowSnapshot(snap);
          })
          .catch((err: unknown) => {
            if (!mountedRef.current || activeFlowIdRef.current !== flowId) return;
            const msg = err instanceof Error ? err.message : '';
            if (msg.includes('不存在') || msg.includes('过期') || msg.includes('not found')) {
              stopPolling();
              activeFlowIdRef.current = null;
              setFlowError(
                msg || tr('Google 授权会话已失效，请重新发起', 'Google authorization session expired')
              );
            }
          });
      }, 1500);
    },
    [handleFlowSnapshot, stopPolling, tr]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      startGenerationRef.current += 1;
      stopPolling();
      const flowId = activeFlowIdRef.current;
      activeFlowIdRef.current = null;
      if (flowId) {
        void api.cancelGoogleOAuthFlow(flowId).catch(() => null);
      }
    };
  }, [stopPolling]);

  // 切换编辑账号时重置本地授权流状态，并注销旧账号已启动的授权 flow（释放本地回调端口）
  useEffect(() => {
    startGenerationRef.current += 1;
    stopPolling();
    const flowId = activeFlowIdRef.current;
    activeFlowIdRef.current = null;
    if (flowId) {
      void api.cancelGoogleOAuthFlow(flowId).catch(() => null);
    }
    setStarting(false);
    setFlow(null);
    setFlowError('');
    setManualCallbackInput('');
    setDefaultSavedMsg('');
  }, [editingAccount?.id, stopPolling]);

  const saveDefaults = useCallback(async (): Promise<boolean> => {
    const cid = effectiveClientId.trim();
    const csec = clientSecret.trim();
    if (!cid) {
      setFlowError(
        tr(
          '请先填写 Google OAuth Client ID（形如 xxxx.apps.googleusercontent.com）',
          'Please enter your Google OAuth Client ID (*.apps.googleusercontent.com)'
        )
      );
      return false;
    }
    if (!csec && !hasStoredGoogleSecret) {
      setFlowError(
        tr(
          '请填写 Google OAuth Client Secret（通常以 GOCSPX- 开头）',
          'Please enter your Google OAuth Client Secret (starts with GOCSPX-)'
        )
      );
      return false;
    }
    setSavingDefault(true);
    try {
      const current = await api.getSettings();
      const next = {
        ...current.settings,
        google_client_id: cid,
        ...(csec ? { google_client_secret: csec } : {}),
      };
      await api.saveSettings(next);
      setDefaultSavedMsg(
        tr('已保存为系统默认 Google OAuth 配置', 'Saved as system default Google OAuth config')
      );
      return true;
    } catch (err: unknown) {
      setFlowError(
        err instanceof Error
          ? err.message
          : tr('保存 Google 默认配置失败', 'Failed to save Google default config')
      );
      return false;
    } finally {
      setSavingDefault(false);
    }
  }, [clientSecret, effectiveClientId, hasStoredGoogleSecret, tr]);

  const handleStartBrowser = async () => {
    const cid = effectiveClientId.trim();
    const csec = clientSecret.trim();
    if (!cid) {
      setFlowError(
        tr(
          '请先填写 Google OAuth Client ID（形如 xxxx.apps.googleusercontent.com，可在 GCP Console 的 OAuth 2.0 客户端 ID 中获取）',
          'Please enter your Google OAuth Client ID (*.apps.googleusercontent.com, from GCP Console OAuth 2.0 Client IDs)'
        )
      );
      return;
    }
    if (!csec && !hasStoredGoogleSecret) {
      setFlowError(
        tr(
          '缺少 Google OAuth Client Secret：Google Desktop OAuth2 换票与刷新必须提供自建 GCP 应用的 Client Secret（通常以 GOCSPX- 开头），或改用 16 位应用专用密码',
          'Missing Google OAuth Client Secret: Desktop OAuth2 token exchange/refresh requires your GCP app Client Secret (starts with GOCSPX-), or switch to a 16-char App Password'
        )
      );
      return;
    }
    const generation = ++startGenerationRef.current;
    setStarting(true);
    setFlowError('');
    setFlow(null);
    setDefaultSavedMsg('');
    try {
      if (saveDefaultConfig && cid) {
        const saved = await saveDefaults();
        if (!saved) return;
        if (!mountedRef.current || startGenerationRef.current !== generation) return;
      }
      const snap = await api.startGoogleOAuth({
        account_id: editingAccount?.id,
        email: email.trim() || undefined,
        client_id: cid,
        client_secret: csec || undefined,
        proxy_mode: proxyMode,
        custom_proxy: proxyMode === 'custom' ? customProxy.trim() : undefined,
      });
      if (!mountedRef.current || startGenerationRef.current !== generation) {
        // 弹窗关闭、切换账号或切到手动 Token 页时请求才返回：立即注销后端 flow，避免本地回调端口泄漏
        if (snap && snap.flow_id) {
          void api.cancelGoogleOAuthFlow(snap.flow_id).catch(() => null);
        }
        return;
      }
      setFlow(snap);
      activeFlowIdRef.current = snap.flow_id;
      startPolling(snap.flow_id);
      if (
        snap.auth_url &&
        !isRemoteNonLoopbackWebOrigin(window.location.hostname, isHostApp()) &&
        typeof window !== 'undefined'
      ) {
        void openExternalUrl(snap.auth_url);
      }
    } catch (err: unknown) {
      if (!mountedRef.current || startGenerationRef.current !== generation) return;
      setFlowError(
        err instanceof Error
          ? err.message
          : tr('发起 Google 授权失败', 'Failed to start Google authorization')
      );
    } finally {
      if (mountedRef.current && startGenerationRef.current === generation) setStarting(false);
    }
  };

  const handleCancelFlow = async () => {
    startGenerationRef.current += 1;
    const flowId = flow?.flow_id || activeFlowIdRef.current;
    stopPolling();
    activeFlowIdRef.current = null;
    if (mountedRef.current) setStarting(false);
    if (flowId) {
      try {
        await api.cancelGoogleOAuthFlow(flowId);
      } catch {
        // ignore cancel network errors
      }
    }
    setFlow(null);
    setFlowError(tr('已取消 Google 授权', 'Google authorization cancelled'));
  };

  const handleSubmitManualCallback = async () => {
    const flowId = flow?.flow_id || activeFlowIdRef.current;
    const trimmed = manualCallbackInput.trim();
    if (!flowId) {
      setFlowError(tr('请先发起 Google 授权', 'Please start Google authorization first'));
      return;
    }
    if (!trimmed) {
      setFlowError(tr('请粘贴浏览器回调地址或授权码', 'Please paste the callback URL or authorization code'));
      return;
    }
    setSubmittingManual(true);
    setFlowError('');
    try {
      const snap = await api.completeGoogleOAuthCallback(flowId, trimmed);
      if (!mountedRef.current) return;
      handleFlowSnapshot(snap);
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      setFlowError(
        err instanceof Error
          ? err.message
          : tr('提交 Google 回调失败', 'Failed to submit Google callback')
      );
    } finally {
      if (mountedRef.current) setSubmittingManual(false);
    }
  };

  const handleTokenInputChange = (raw: string) => {
    const trimmed = raw.trim();
    const parsed = parsePastedAccountTuple(raw);
    const looksGoogleTuple =
      parsed &&
      parsed.authType === 'oauth2' &&
      (parsed.oauthProvider === 'google' ||
        parsed.oauthClientId?.toLowerCase().endsWith('.apps.googleusercontent.com') ||
        parsed.oauthRefreshToken?.startsWith('1//') ||
        parsed.oauthClientSecret?.startsWith('GOCSPX-'));
    if (looksGoogleTuple && parsed) {
      if (parsed.oauthClientId) onClientIdChange(parsed.oauthClientId);
      if (parsed.oauthClientSecret) onClientSecretChange(parsed.oauthClientSecret);
      if (parsed.oauthRefreshToken) onRefreshTokenChange(parsed.oauthRefreshToken);
      if (parsed.email && onEmailDetected) onEmailDetected(parsed.email);
      setDefaultSavedMsg('');
      return;
    }
    onRefreshTokenChange(trimmed);
    setDefaultSavedMsg('');
  };

  const handleCopyAuthURL = () => {
    if (!flow?.auth_url) return;
    void copyText(flow.auth_url).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const sourceTabs = useMemo(
    () => [
      {
        key: 'browser' as const,
        label: tr('浏览器一键授权', 'Browser Sign-in'),
      },
      {
        key: 'token' as const,
        label: tr('直接粘贴 RefreshToken / 4-5 元组', 'Paste RefreshToken / Tuple'),
      },
    ],
    [tr]
  );

  return (
    <div className="space-y-3">
      {/* 推荐优先使用 16 位应用专用密码 */}
      <div className="p-3 rounded-xl border border-emerald-200/90 bg-emerald-50/80 dark:border-emerald-500/30 dark:bg-emerald-500/10 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-start gap-2 min-w-0 flex-1">
          <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
          <div className="text-[11.5px] leading-relaxed text-emerald-900 dark:text-emerald-100">
            <div className="font-semibold">
              {tr('推荐优先使用 16 位 Google 应用专用密码（零 GCP 配置）', 'Recommended: 16-char Google App Password (zero GCP setup)')}
            </div>
            <div className="opacity-85">
              {tr(
                '无需在 Google Cloud 创建 OAuth 客户端，开启两步验证后 2 分钟即可生成；如组织已停用应用专用密码，再使用下方自建 GCP OAuth2。',
                'No Google Cloud OAuth client needed; enable 2-Step Verification and generate one in 2 minutes. Use bring-your-own GCP OAuth2 below only if app passwords are disabled.'
              )}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onSwitchToPassword}
          className="shrink-0 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold cursor-pointer"
        >
          {tr('改用应用专用密码', 'Use App Password')}
        </button>
      </div>

      {/* 发布应用提示：Testing 状态 7 天过期 */}
      <div className="rounded-xl border border-amber-200/90 bg-amber-50/80 dark:border-amber-500/30 dark:bg-amber-500/10 overflow-hidden">
        <button
          type="button"
          onClick={() => setPublishGuideOpen((v) => !v)}
          className="w-full px-3 py-2 flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <span className="flex items-center gap-1.5 text-[11.5px] font-semibold text-amber-900 dark:text-amber-100">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            {tr(
              '重要：请在 GCP 将 OAuth 同意屏幕「发布应用」为正式版，避免 RefreshToken 7 天过期',
              'Important: Publish your GCP OAuth consent screen to Production to avoid 7-day refresh token expiry'
            )}
          </span>
          <span className="text-[11px] text-amber-700 dark:text-amber-300 shrink-0">
            {publishGuideOpen ? tr('收起', 'Collapse') : tr('查看步骤', 'Details')}
          </span>
        </button>
        {publishGuideOpen && (
          <div className="px-3 pb-2.5 text-[11px] leading-relaxed text-amber-900/90 dark:text-amber-100/90 space-y-1.5 border-t border-amber-200/70 dark:border-amber-500/20 pt-2">
            <div>
              {tr(
                '当同意屏幕处于「测试（Testing）」状态时，Google 仅签发 7 天有效的 RefreshToken；发布为「正式版（In production）」后长期有效。',
                'While the OAuth consent screen is in Testing mode, Google limits refresh tokens to 7 days. Publishing to Production keeps them long-lived.'
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void openExternalUrl(GCP_CONSENT_URL)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 dark:bg-white/10 border border-amber-300/70 dark:border-amber-400/30 text-amber-900 dark:text-amber-100 font-medium cursor-pointer"
              >
                <span>{tr('打开 OAuth 同意屏幕设置', 'Open OAuth consent screen')}</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
              <button
                type="button"
                onClick={() => void openExternalUrl(GCP_CREDENTIALS_URL)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/80 dark:bg-white/10 border border-amber-300/70 dark:border-amber-400/30 text-amber-900 dark:text-amber-100 font-medium cursor-pointer"
              >
                <span>{tr('打开 GCP 凭据页', 'Open GCP Credentials')}</span>
                <ExternalLink className="w-2.5 h-2.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 已授权成功提示 */}
      {hasAuthorized && (
        <div className="p-3 rounded-xl border border-emerald-200/90 bg-emerald-50/80 dark:border-emerald-500/30 dark:bg-emerald-500/10 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {tr('Google OAuth2 授权已完成', 'Google OAuth2 authorization completed')}
                {authorizedMeta?.resolvedEmail ? ` · ${authorizedMeta.resolvedEmail}` : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                onClearAuthorized();
                setFlow(null);
                setFlowError('');
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-emerald-300/80 dark:border-emerald-400/30 text-[11px] text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100/70 dark:hover:bg-emerald-500/15 cursor-pointer"
            >
              <XCircle className="w-3 h-3" />
              <span>{tr('清除授权', 'Clear')}</span>
            </button>
          </div>
          {authorizedMeta?.clientId && (
            <div className="text-[11px] text-emerald-800/85 dark:text-emerald-100/80">
              {tr('Client ID：', 'Client ID: ')}
              <span className="font-mono">{maskId(authorizedMeta.clientId)}</span>
            </div>
          )}
          {uniqueEmailMismatch(emailMismatch)}
        </div>
      )}

      {/* 自建 GCP Desktop OAuth2 配置 */}
      <div className="p-3 rounded-xl border border-slate-200/90 dark:border-white/[0.08] bg-slate-50/70 dark:bg-tg-canvas/50 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-slate-800 dark:text-slate-200">
            {tr('自建 GCP OAuth2 客户端（Desktop 应用类型）', 'Bring-your-own GCP OAuth2 Client (Desktop app)')}
          </span>
          <button
            type="button"
            onClick={() => void openExternalUrl(GCP_CREDENTIALS_URL)}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
          >
            <span>{tr('GCP 凭据页', 'GCP Credentials')}</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </button>
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
            {tr('Google OAuth Client ID', 'Google OAuth Client ID')}
          </label>
          <input
            type="text"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            autoComplete="off"
            value={clientId}
            onChange={(e) => {
              onClientIdChange(e.target.value);
              setDefaultSavedMsg('');
            }}
            placeholder={globalClientId || 'xxxxx.apps.googleusercontent.com'}
            className={inputCls}
          />
        </div>
        <div>
          <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
            {tr('Google OAuth Client Secret', 'Google OAuth Client Secret')}
          </label>
          <div className="relative">
            <input
              type={showSecret ? 'text' : 'password'}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              autoComplete="off"
              value={clientSecret}
              onChange={(e) => {
                onClientSecretChange(e.target.value);
                setDefaultSavedMsg('');
              }}
              placeholder={
                hasStoredGoogleSecret
                  ? tr('留空沿用系统已保存的 Client Secret', 'Leave blank to reuse saved system Client Secret')
                  : 'GOCSPX-...'
              }
              className={`${inputCls} pr-9`}
            />
            <button
              type="button"
              onClick={() => setShowSecret((v) => !v)}
              className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              aria-label={showSecret ? 'Hide secret' : 'Show secret'}
            >
              {showSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="mt-1 text-[10.5px] text-slate-500 dark:text-slate-400">
            {tr(
              'Google Desktop OAuth2 换票与刷新必须提供 Client Secret（GOCSPX- 开头）；二者也会加密保存到服务端。',
              'Desktop OAuth2 token exchange and refresh require the Client Secret (starts with GOCSPX-); both values are stored encrypted server-side.'
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
            <input
              type="checkbox"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              checked={saveDefaultConfig}
              onChange={(e) => setSaveDefaultConfig(e.target.checked)}
              className="rounded border-slate-300 dark:border-white/20"
            />
            <span>{tr('保存为系统默认 Google OAuth 配置', 'Save as system default Google OAuth config')}</span>
          </label>
          <button
            type="button"
            disabled={savingDefault}
            onClick={() => void saveDefaults()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300/80 dark:border-white/10 bg-white dark:bg-tg-elevated text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-blue-400 disabled:opacity-60 cursor-pointer"
          >
            {savingDefault && <Loader2 className="w-3 h-3 animate-spin" />}
            <span>{tr('保存默认配置', 'Save Defaults')}</span>
          </button>
        </div>
        {defaultSavedMsg && (
          <div className="text-[11px] text-emerald-700 dark:text-emerald-300">{defaultSavedMsg}</div>
        )}
      </div>

      {/* 输入方式切换 */}
      <div className="inline-flex p-0.5 rounded-lg bg-slate-100 dark:bg-tg-canvas border border-slate-200/80 dark:border-white/[0.08]">
        {sourceTabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => {
              onInputSourceChange(tab.key);
              setFlowError('');
              if (tab.key !== 'browser') {
                startGenerationRef.current += 1;
                stopPolling();
                const pendingFlowId = flow?.flow_id || activeFlowIdRef.current;
                activeFlowIdRef.current = null;
                setStarting(false);
                if (pendingFlowId) {
                  void api.cancelGoogleOAuthFlow(pendingFlowId).catch(() => null);
                }
              }
            }}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              inputSource === tab.key
                ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {inputSource === 'browser' ? (
        <div className="space-y-2.5">
          <div className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
            {tr(
              '点击下方按钮后将打开 Google 官方授权页；回调监听固定使用本地随机端口 http://127.0.0.1:<port>/oauth/callback（Desktop 客户端原生支持，无需在 GCP 配置回调地址）。授权完成后本页面会自动填入 ticket 并保存账号。',
              'Click below to open Google sign-in. The callback listener uses a random local port http://127.0.0.1:<port>/oauth/callback (native to Desktop clients, no redirect URI setup needed). The ticket is filled and saved automatically after consent.'
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={starting || autoSaving}
              onClick={() => void handleStartBrowser()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1a73e8] hover:bg-[#1765cc] disabled:opacity-60 text-white text-[11.5px] font-semibold cursor-pointer"
            >
              {(starting || autoSaving) && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {starting
                  ? tr('正在启动 Google 授权…', 'Starting Google sign-in…')
                  : tr('使用 Google 浏览器登录', 'Sign in with Google')}
              </span>
            </button>
            {flow && flow.status === 'pending' && (
              <button
                type="button"
                onClick={() => void handleCancelFlow()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300/80 dark:border-white/10 text-[11px] text-slate-600 dark:text-slate-300 hover:border-rose-400 cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                <span>{tr('取消等待', 'Cancel')}</span>
              </button>
            )}
          </div>

          {flow && flow.status === 'pending' && (
            <div className="p-2.5 rounded-lg border border-blue-200/80 bg-blue-50/60 dark:border-blue-500/25 dark:bg-blue-950/20 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-blue-900 dark:text-blue-100">
                <span className="inline-flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {tr('等待 Google 授权回调…', 'Waiting for Google callback…')}
                </span>
                {flow.expires_at && (
                  <span className="opacity-75">
                    {tr('有效期至 ', 'Expires ')}
                    {new Date(flow.expires_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                )}
              </div>
              {flow.auth_url && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void openExternalUrl(flow.auth_url!)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/85 dark:bg-white/10 border border-blue-300/70 dark:border-blue-400/30 text-[11px] font-medium text-blue-800 dark:text-blue-100 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{tr('重新打开 Google 授权页', 'Reopen Google sign-in')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyAuthURL}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white/85 dark:bg-white/10 border border-blue-300/70 dark:border-blue-400/30 text-[11px] text-blue-800 dark:text-blue-100 cursor-pointer"
                  >
                    <ClipboardCopy className="w-3 h-3" />
                    <span>{copied ? tr('已复制', 'Copied') : tr('复制授权链接', 'Copy link')}</span>
                  </button>
                </div>
              )}
              {flow.redirect_uri && (
                <div className="text-[10.5px] text-blue-900/80 dark:text-blue-100/75 break-all">
                  {tr('本地回调：', 'Local callback: ')}
                  <span className="font-mono">{flow.redirect_uri}</span>
                </div>
              )}
              <div className="pt-1 border-t border-blue-200/70 dark:border-blue-500/20 space-y-1.5">
                <div className="text-[10.5px] text-blue-900/85 dark:text-blue-100/80">
                  {tr(
                    '若未自动跳回（例如远程浏览器无法访问本机回环端口），可把地址栏完整回调 URL 或其中的 code 粘贴到这里：',
                    'If automatic redirect fails (e.g. remote browser cannot reach the local loopback port), paste the full callback URL or code here:'
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={manualCallbackInput}
                    onChange={(e) => setManualCallbackInput(e.target.value)}
                    placeholder="http://127.0.0.1:.../oauth/callback?code=...&state=..."
                    className={`${inputCls} flex-1 min-w-[220px]`}
                  />
                  <button
                    type="button"
                    disabled={submittingManual}
                    onClick={() => void handleSubmitManualCallback()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1a73e8] hover:bg-[#1765cc] disabled:opacity-60 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    {submittingManual && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{tr('提交回调', 'Submit Callback')}</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
            {tr(
              '可直接粘贴 1// 开头的 RefreshToken，或粘贴 4/5 元组（邮箱----Client ID----Client Secret----RefreshToken，支持冒号/竖线分隔）；缺少 Client ID/Secret 时会自动回退读取系统设置中的 Google 默认配置。',
              'Paste a RefreshToken starting with 1//, or a 4/5-tuple (email----Client ID----Client Secret----RefreshToken, colon/pipe separated). Missing Client ID/Secret falls back to system Google defaults.'
            )}
          </div>
          <div className="relative">
            {showToken ? (
              <textarea
                rows={3}
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                value={refreshToken}
                onChange={(e) => handleTokenInputChange(e.target.value)}
                placeholder="1//0g... 或 email----xxxx.apps.googleusercontent.com----GOCSPX-...----1//0g..."
                className={`${inputCls} font-mono text-[11px] resize-y pr-9`}
              />
            ) : (
              <input
                type="password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                autoComplete="off"
                value={refreshToken}
                onChange={(e) => handleTokenInputChange(e.target.value)}
                placeholder="1//0g... 或 4/5 元组"
                className={`${inputCls} font-mono pr-9`}
              />
            )}
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              className="absolute right-2 top-2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
              aria-label={showToken ? 'Hide token' : 'Show token'}
            >
              {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            </button>
          </div>
          <div className="flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
            <RefreshCw className="w-3 h-3" />
            <span>
              {tr(
                '保存或测试连接时服务端会立即用该 RefreshToken 换取 AccessToken 并自动轮换。',
                'On save/test the server exchanges this RefreshToken immediately and rotates it automatically.'
              )}
            </span>
          </div>
        </div>
      )}

      {flowError && (
        <div className="p-2.5 rounded-lg border border-rose-200/90 bg-rose-50/85 dark:border-rose-500/30 dark:bg-rose-950/30 text-[11.5px] leading-relaxed text-rose-800 dark:text-rose-200 flex items-start gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span className="break-words">{flowError}</span>
        </div>
      )}
    </div>
  );
};

function uniqueEmailMismatch(
  mismatch: GoogleOAuthPanelProps['emailMismatch']
): React.ReactNode {
  if (!mismatch) return null;
  return (
    <div className="p-2 rounded-lg border border-amber-300/80 dark:border-amber-400/30 bg-amber-50/80 dark:bg-amber-500/10 text-[11px] text-amber-900 dark:text-amber-100 flex flex-wrap items-center justify-between gap-2">
      <span>
        授权邮箱为 {mismatch.resolvedEmail}，当前填写的是 {mismatch.typedEmail}。
      </span>
      <button
        type="button"
        onClick={mismatch.onUseResolvedEmail}
        className="px-2 py-0.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer"
      >
        使用授权邮箱
      </button>
    </div>
  );
}