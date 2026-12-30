import React, { useEffect, useState } from 'react';
import {
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileKey2,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ExternalLink,
  LogOut,
  CalendarDays,
  Cloud,
  Loader2,
  Plus,
} from 'lucide-react';
import { api, copyText, type Account, type SystemSettings } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { AccountBackupPanel } from '../account/AccountBackupPanel';
import { useTimedValue } from './useTimedValue';

export interface SecurityAndApiSectionProps {
  settings: SystemSettings;
  inputClassName: string;
  isLoopback: boolean;
  requireAuth: boolean;
  lockedAuthIps: number;
  apiTokenMasked: string;
  accounts?: Account[];
  onAccountsChanged?: () => void;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
  onLockedAuthIpsChange: (count: number) => void;
  onApiTokenMaskedChange: (masked: string) => void;
  onError: (msg: string) => void;
}

export const SecurityAndApiSection: React.FC<SecurityAndApiSectionProps> = ({
  settings,
  inputClassName,
  isLoopback,
  requireAuth,
  lockedAuthIps,
  apiTokenMasked,
  accounts,
  onAccountsChanged,
  onPatchSettings,
  onLockedAuthIpsChange,
  onApiTokenMaskedChange,
  onError,
}) => {
  const { tr } = useI18n();

  // 访问口令与会话管理局部状态
  const [showPin, setShowPin] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [revokeToast, triggerRevokeToast] = useTimedValue('');
  const [unlockToast, triggerUnlockToast] = useTimedValue('');

  // TOTP 两步验证局部状态
  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauth_uri: string;
    qr_svg?: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [copiedTotpSecret, triggerCopiedTotpSecret] = useTimedValue(false);

  // 只读 API Token 局部状态
  const [freshApiToken, setFreshApiToken] = useState('');
  const [rotatingToken, setRotatingToken] = useState(false);
  const [copiedTokenType, triggerCopiedTokenType] = useTimedValue<
    '' | 'token' | 'curl'
  >('');

  // 私有只读日历订阅（.ics）局部状态
  const [feedBusy, setFeedBusy] = useState(false);
  const [feedUrl, setFeedUrl] = useState('');
  const [copiedFeed, triggerCopiedFeed] = useTimedValue(false);

  // Cloudflare Email Routing 实时入站局部状态
  const [cfEmail, setCfEmail] = useState('');
  const [cfDisplayName, setCfDisplayName] = useState('');
  const [cfBusy, setCfBusy] = useState<'' | 'bind' | 'rotate'>('');
  const [cfSecret, setCfSecret] = useState('');
  const [cfNotice, setCfNotice] = useState('');
  const [copiedCfSecret, triggerCopiedCfSecret] = useTimedValue(false);
  const [copiedCfUrl, triggerCopiedCfUrl] = useTimedValue(false);

  // 邮箱加密备份折叠面板状态
  const [backupOpen, setBackupOpen] = useState(false);
  const [fallbackAccounts, setFallbackAccounts] = useState<Account[]>([]);

  useEffect(() => {
    if (!backupOpen || accounts !== undefined) return;
    let cancelled = false;
    api
      .getOverview()
      .then((res) => {
        if (!cancelled) setFallbackAccounts(res.accounts || []);
      })
      .catch(() => null);
    return () => {
      cancelled = true;
    };
  }, [backupOpen, accounts]);

  const effectiveAccounts = accounts ?? fallbackAccounts;

  const handleUnlockAuth = async () => {
    onError('');
    try {
      await api.unlockAuth();
      onLockedAuthIpsChange(0);
      triggerUnlockToast(
        tr('✓ 已解除所有登录冷却锁定', '✓ Cleared all login cooldown locks'),
        2500
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('解除冷却失败', 'Failed to clear cooldown')
      );
    }
  };

  const handleRevokeSessions = async () => {
    setRevokingSessions(true);
    onError('');
    triggerRevokeToast('');
    try {
      await api.revokeSessions();
      triggerRevokeToast(
        tr('✓ 已吊销全部外部设备登录态', '✓ Revoked all external device sessions'),
        2800
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('吊销设备会话失败', 'Failed to revoke sessions')
      );
    } finally {
      setRevokingSessions(false);
    }
  };

  const handleStartTOTPSetup = async () => {
    if (IS_LITE_EDITION) return;
    setTotpLoading(true);
    onError('');
    try {
      const res = await api.setupTOTP();
      setTotpSetup(res);
      setTotpVerifyCode('');
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('生成两步验证密钥失败', 'Failed to generate 2FA secret')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleConfirmEnableTOTP = async () => {
    if (IS_LITE_EDITION) return;
    if (!totpSetup || !totpVerifyCode.trim()) return;
    setTotpLoading(true);
    onError('');
    try {
      await api.enableTOTP(totpSetup.secret, totpVerifyCode.trim());
      onPatchSettings({ totp_enabled: true });
      setTotpSetup(null);
      setTotpVerifyCode('');
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('动态验证码校验失败', 'Invalid 2FA verification code')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleDisableTOTP = async () => {
    if (IS_LITE_EDITION) return;
    setTotpLoading(true);
    onError('');
    try {
      await api.disableTOTP();
      onPatchSettings({ totp_enabled: false });
      setTotpSetup(null);
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('关闭两步验证失败', 'Failed to disable 2FA')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleRotateAPIToken = async (clear = false) => {
    setRotatingToken(true);
    onError('');
    try {
      const res = await api.manageAPIToken(clear);
      onApiTokenMaskedChange(res.api_token_masked || '');
      setFreshApiToken(res.token || '');
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('更新 API Token 失败', 'Failed to update API Token')
      );
    } finally {
      setRotatingToken(false);
    }
  };

  const handleRotateCalendarFeed = async () => {
    if (feedBusy) return;
    setFeedBusy(true);
    onError('');
    try {
      const res = await api.rotateCalendarFeedToken();
      const origin = typeof window !== 'undefined' ? window.location.origin : '';
      setFeedUrl(`${origin}${res.feed_path || ''}`);
      onPatchSettings({ has_calendar_feed_token: true });
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('生成日历订阅链接失败', 'Failed to generate calendar feed link')
      );
    } finally {
      setFeedBusy(false);
    }
  };

  const handleBindCFInboundAccount = async () => {
    const email = cfEmail.trim();
    if (!email || cfBusy) return;
    setCfBusy('bind');
    onError('');
    setCfNotice('');
    try {
      const res = await api.bindCFInboundAccount(
        email,
        cfDisplayName.trim() || undefined
      );
      onPatchSettings({ cf_inbound_account_id: res.cf_inbound_account_id });
      onAccountsChanged?.();
      setCfNotice(
        tr(
          `已绑定 Cloudflare 入站账号：${res.account?.email || email}`,
          `Bound Cloudflare inbound mailbox: ${res.account?.email || email}`
        )
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('绑定入站账号失败', 'Failed to bind inbound mailbox')
      );
    } finally {
      setCfBusy('');
    }
  };

  const handleRotateCFInboundSecret = async () => {
    if (cfBusy) return;
    setCfBusy('rotate');
    onError('');
    try {
      const res = await api.rotateCFInboundSecret();
      setCfSecret(res.secret || '');
      onPatchSettings({ has_cf_inbound_secret: true });
      setCfNotice(
        tr(
          'HMAC 密钥已轮换，旧密钥立即失效，请同步更新 Cloudflare Worker 配置',
          'HMAC secret rotated — old secret is now invalid; update the Cloudflare Worker'
        )
      );
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('生成入站 HMAC 密钥失败', 'Failed to rotate inbound HMAC secret')
      );
    } finally {
      setCfBusy('');
    }
  };

  const inboundOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const cfInboundUrl = `${inboundOrigin}/api/v1/inbound/cf-email`;
  const cfBoundAccountId = Number(settings.cf_inbound_account_id || 0);
  const cfBoundAccount =
    cfBoundAccountId > 0
      ? effectiveAccounts.find((a) => a.id === cfBoundAccountId)
      : undefined;

  return (
    <>
      {/* 1. 局域网访问开关 + 外部访问口令 PIN + 会话全局吊销 */}
      <div
        className={`space-y-3 ${
          IS_LITE_EDITION
            ? 'pt-3.5 border-t border-slate-100 dark:border-slate-800'
            : ''
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {tr(
              '网络访问控制与设备会话管理',
              'Access Control & Device Sessions'
            )}
          </span>
        </div>

        {!IS_LITE_EDITION && isLoopback && (
          <label className="flex items-center justify-between cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">
              {tr(
                '允许局域网或 Tailscale 外部设备访问',
                'Allow LAN or Tailscale external device access'
              )}
            </span>
            <input
              type="checkbox"
              checked={settings.allow_lan}
              onChange={(e) => onPatchSettings({ allow_lan: e.target.checked })}
              className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
            />
          </label>
        )}

        <div>
          <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
            {tr(
              '外部访问安全口令（本机 127.0.0.1 默认免输）',
              'External Access PIN (127.0.0.1 loopback is exempt by default)'
            )}
          </label>
          <div className="relative">
            <input
              type={showPin ? 'text' : 'password'}
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              value={settings.access_pin}
              onChange={(e) => onPatchSettings({ access_pin: e.target.value })}
              placeholder={
                requireAuth
                  ? tr(
                      '留空保持当前口令不变；填入新口令保存后生效',
                      'Leave blank to keep current PIN; enter new PIN and save to replace'
                    )
                  : tr(
                      '设置口令保护手机/局域网访问（加密存储于本地 Vault）',
                      'Set a PIN to protect LAN/remote access (encrypted in local Vault)'
                    )
              }
              className={`${inputClassName} pr-9 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowPin((v) => !v)}
              title={showPin ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              {showPin ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">
              {revokeToast ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  {revokeToast}
                </span>
              ) : unlockToast ? (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium">
                  {unlockToast}
                </span>
              ) : lockedAuthIps > 0 ? (
                <span className="text-rose-600 dark:text-rose-400 font-medium">
                  {tr(
                    `有 ${lockedAuthIps} 台设备输错口令处于 10 分钟冷却中`,
                    `${lockedAuthIps} IP(s) currently in 10-min failed-login cooldown`
                  )}
                </span>
              ) : (
                tr(
                  '采用 HMAC-SHA256 会话签名，修改口令后旧 Cookie 自动失效',
                  'HMAC-SHA256 session signing; changing PIN invalidates old cookies automatically'
                )
              )}
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleUnlockAuth}
                className={`px-2 py-1 rounded-md font-medium cursor-pointer ${
                  lockedAuthIps > 0
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'text-blue-600 dark:text-blue-400 hover:underline'
                }`}
              >
                {lockedAuthIps > 0
                  ? tr('解除冷却', 'Unlock Cooldown')
                  : tr('重置冷却', 'Reset Cooldown')}
              </button>

              <button
                type="button"
                disabled={revokingSessions}
                onClick={handleRevokeSessions}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 dark:hover:bg-rose-950/40 dark:hover:text-rose-300 font-medium cursor-pointer"
              >
                <LogOut className="w-3 h-3" />
                <span>
                  {tr('踢出已登录外部设备', 'Revoke External Sessions')}
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* 2. TOTP 动态两步验证（Full 完整版） */}
      {!IS_LITE_EDITION && (
        <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                {tr('TOTP 两步验证 (2FA)', 'TOTP Two-Factor Auth (2FA)')}
              </span>
            </div>

            {settings.totp_enabled ? (
              <button
                type="button"
                disabled={totpLoading}
                onClick={handleDisableTOTP}
                className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300 text-[11px] font-medium cursor-pointer"
              >
                {tr('已启用（点击关闭）', 'Enabled (Click to Disable)')}
              </button>
            ) : !totpSetup ? (
              <button
                type="button"
                disabled={totpLoading}
                onClick={handleStartTOTPSetup}
                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer"
              >
                {tr('绑定 2FA', 'Set Up 2FA')}
              </button>
            ) : null}
          </div>

          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr(
              '适合公网或反代场景：外部登录需同时校验访问口令与验证器 6 位动态码（单设备免检 30 天）。',
              'Recommended for public access: external login requires both Access PIN and a 6-digit authenticator code (30-day device trust).'
            )}
          </p>

          {totpSetup && !settings.totp_enabled && (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-surface/70 border border-emerald-200 dark:border-emerald-800/60 space-y-3">
              <div className="flex flex-col sm:flex-row items-center gap-3">
                {totpSetup.qr_svg && (
                  <img
                    src={`data:image/svg+xml;utf8,${encodeURIComponent(
                      totpSetup.qr_svg
                    )}`}
                    alt={tr('TOTP 2FA 绑定二维码', 'TOTP 2FA Setup QR Code')}
                    className="w-32 h-32 rounded-lg border border-slate-200 bg-white shrink-0"
                  />
                )}
                <div className="space-y-2 flex-1 min-w-0 w-full">
                  <div className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                    {tr(
                      '第 1 步：使用 Google Authenticator 或苹果「密码」扫码绑定',
                      'Step 1: Scan with Google Authenticator, 1Password, or Apple Passwords'
                    )}
                  </div>
                  <a
                    href={totpSetup.otpauth_uri}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium"
                  >
                    <span>
                      {tr('打开密码管理 App', 'Open in Authenticator App')}
                    </span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <div className="flex items-center justify-between gap-2 bg-white dark:bg-tg-input px-2.5 py-1.5 rounded border border-slate-200 dark:border-tg-border-strong">
                    <code className="font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all">
                      {totpSetup.secret}
                    </code>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyText(totpSetup.secret);
                        triggerCopiedTotpSecret(true, 1800);
                      }}
                      className="shrink-0 inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 cursor-pointer"
                    >
                      {copiedTotpSecret ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>{tr('已复制', 'Copied')}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>{tr('复制密钥', 'Copy Secret')}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={totpVerifyCode}
                  onChange={(e) => setTotpVerifyCode(e.target.value)}
                  placeholder={tr(
                    '第 2 步：输入 6 位动态数字确认开启',
                    'Step 2: Enter 6-digit code to confirm'
                  )}
                  className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input font-mono text-xs outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  disabled={totpLoading || totpVerifyCode.trim().length < 6}
                  onClick={handleConfirmEnableTOTP}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50 cursor-pointer shrink-0"
                >
                  {tr('验证开启', 'Verify & Enable')}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 3. 自动化只读 API Token 管理 */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
              {tr(
                '自动化只读接码 API Token',
                'Read-Only OTP Automation API Token'
              )}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {apiTokenMasked && (
              <button
                type="button"
                disabled={rotatingToken}
                onClick={() => handleRotateAPIToken(true)}
                className="px-2 py-1 rounded-lg border border-rose-200 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 font-medium cursor-pointer"
              >
                {tr('吊销', 'Revoke')}
              </button>
            )}
            <button
              type="button"
              disabled={rotatingToken}
              onClick={() => handleRotateAPIToken(false)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-300 font-medium cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${rotatingToken ? 'animate-spin' : ''}`}
              />
              <span>
                {apiTokenMasked
                  ? tr('重置令牌', 'Rotate Token')
                  : tr('生成只读令牌', 'Generate Read-Only Token')}
              </span>
            </button>
          </div>
        </div>

        {freshApiToken ? (
          <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60 space-y-2">
            <div className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
              {tr(
                '新只读令牌已生成（关闭窗口后仅显示脱敏尾号，请立即复制）：',
                'New read-only token generated (copy now — only masked suffix will be shown later):'
              )}
            </div>
            <div className="flex items-center justify-between gap-2 bg-white dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800">
              <code className="font-mono text-xs text-emerald-900 dark:text-emerald-200 break-all">
                {freshApiToken}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await copyText(freshApiToken);
                  triggerCopiedTokenType('token', 1800);
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-medium cursor-pointer"
              >
                {copiedTokenType === 'token' ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{tr('已复制', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{tr('复制', 'Copy')}</span>
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={async () => {
                const base = (
                  settings.public_url || window.location.origin
                ).replace(/\/$/, '');
                const cmd = `curl -s -H "Authorization: Bearer ${freshApiToken}" "${base}/api/v1/otp/latest?within=10m&redact=1&wait=25s"`;
                await copyText(cmd);
                triggerCopiedTokenType('curl', 1800);
              }}
              className="text-[11px] text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
            >
              {copiedTokenType === 'curl'
                ? tr(
                    '✓ 已复制长轮询等待取码命令 (?wait=25s)',
                    '✓ Copied long-polling curl command (?wait=25s)'
                  )
                : tr(
                    '复制 curl 长轮询等待取码命令 (?wait=25s)',
                    'Copy curl long-polling OTP command (?wait=25s)'
                  )}
            </button>
          </div>
        ) : apiTokenMasked ? (
          <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
            {tr('当前生效只读令牌:', 'Active read-only token:')}{' '}
            <code className="font-mono text-emerald-600 dark:text-emerald-400">
              {apiTokenMasked}
            </code>
            <br />
            {tr('长轮询接码接口:', 'Long-poll endpoint:')}{' '}
            <code className="font-mono">
              {tr(
                'GET /api/v1/otp/latest?to=邮箱&redact=1&wait=25s&after_id=0',
                'GET /api/v1/otp/latest?to=EMAIL&redact=1&wait=25s&after_id=0'
              )}
            </code>
            <br />
            <span className="text-slate-500 dark:text-slate-400">
              {tr(
                '提示：如需创建受独立邮箱白名单隔离的零正文子 Bot 令牌（mhb_*），可在 TeleMail (/tg)「验证码速递 Bot」中发送 /newbot 创建。',
                'Tip: For whitelist-isolated zero-content sub-bot tokens (mhb_*), open TeleMail (/tg) → OTP Express Bot and send /newbot.'
              )}
            </span>
          </div>
        ) : (
          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            {tr('外部自动化脚本可通过 ', 'Automation scripts can call ')}
            <code className="font-mono">GET /api/v1/otp/latest?wait=25s</code>
            {tr(
              ' 长轮询等待新验证码到达后即时返回，无需高频轮询或暴露管理口令。',
              ' to long-poll until a new OTP arrives — no polling loops or admin PIN exposure needed.'
            )}
          </p>
        )}
      </div>

      {/* 3.5 私有只读日历订阅（.ics） */}
      <div
        data-settings-calendar-feed="1"
        className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CalendarDays className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm truncate">
              {tr('私有只读日历订阅 (.ics)', 'Private Read-Only Calendar Feed (.ics)')}
            </span>
          </div>
          <span
            className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium ${
              settings.has_calendar_feed_token
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-500 dark:bg-white/[0.08] dark:text-slate-400'
            }`}
          >
            {settings.has_calendar_feed_token
              ? tr('已启用', 'Enabled')
              : tr('未启用', 'Disabled')}
          </span>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {tr(
            '生成一个带随机令牌的只读订阅地址，可在系统日历 / 手机日历中订阅全部日程与会议；令牌轮换后旧链接立即失效。',
            'Create a tokenized read-only feed for Apple/Google/Outlook calendars. Rotating the token invalidates the previous link immediately.'
          )}
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={feedBusy}
            onClick={() => void handleRotateCalendarFeed()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 text-[11px] font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${feedBusy ? 'animate-spin' : ''}`} />
            <span>
              {settings.has_calendar_feed_token
                ? tr('轮换订阅链接', 'Rotate Feed Link')
                : tr('生成订阅链接', 'Generate Feed Link')}
            </span>
          </button>
        </div>
        {feedUrl && (
          <div className="p-3 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60 space-y-1.5">
            <div className="text-[11px] text-sky-800 dark:text-sky-300 font-medium">
              {tr(
                '完整订阅链接仅本次显示，请立即复制保存：',
                'Full feed URL is shown only once — copy it now:'
              )}
            </div>
            <div className="flex items-center justify-between gap-2 bg-white dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-sky-200 dark:border-sky-800">
              <code className="font-mono text-[11px] text-sky-900 dark:text-sky-200 break-all">
                {feedUrl}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await copyText(feedUrl);
                  triggerCopiedFeed(true, 1800);
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-medium cursor-pointer"
              >
                {copiedFeed ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{tr('已复制', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{tr('复制链接', 'Copy URL')}</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 3.6 Cloudflare Email Routing 实时入站 */}
      <div
        data-settings-cf-inbound="1"
        className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Cloud className="w-4 h-4 text-orange-500 dark:text-orange-400 shrink-0" />
            <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm truncate">
              {tr(
                'Cloudflare Email Routing 实时入站',
                'Cloudflare Email Routing Inbound'
              )}
            </span>
          </div>
          <span
            className={`shrink-0 px-2 py-0.5 rounded-full text-[11px] font-medium ${
              settings.cf_inbound_enabled
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                : 'bg-slate-100 text-slate-500 dark:bg-white/[0.08] dark:text-slate-400'
            }`}
          >
            {settings.cf_inbound_enabled
              ? tr('已开启', 'On')
              : tr('未开启', 'Off')}
          </span>
        </div>
        <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
          {tr(
            '通过 Cloudflare Email Routing Worker 将邮件以 HMAC-SHA256 签名实时推送到本机，无需开放 IMAP 端口或轮询。',
            'Cloudflare Email Routing Worker pushes mail to this server in real time with HMAC-SHA256 signatures — no IMAP polling required.'
          )}
        </p>

        <label className="flex items-center justify-between gap-2 cursor-pointer">
          <span className="text-slate-700 dark:text-slate-300 text-[12px]">
            {tr('启用 Cloudflare 实时入站', 'Enable Cloudflare real-time inbound')}
          </span>
          <input
            type="checkbox"
            checked={Boolean(settings.cf_inbound_enabled)}
            onChange={(e) => {
              onPatchSettings({ cf_inbound_enabled: e.target.checked });
              setCfNotice(
                tr(
                  '已修改开关状态，请点击设置窗口底部「保存」使其生效',
                  'Toggle changed — click Save at the bottom of Settings to apply'
                )
              );
            }}
            className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
          />
        </label>

        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
            {tr('入站专用收件邮箱', 'Dedicated inbound mailbox')}
          </div>
          <div className="flex flex-col sm:flex-row gap-1.5">
            <input
              type="email"
              value={cfEmail}
              onChange={(e) => setCfEmail(e.target.value)}
              placeholder={tr('例如 catchall@example.com', 'e.g. catchall@example.com')}
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              className={`${inputClassName} font-mono`}
            />
            <input
              type="text"
              value={cfDisplayName}
              onChange={(e) => setCfDisplayName(e.target.value)}
              placeholder={tr('显示名（可选）', 'Display name (optional)')}
              className={inputClassName}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!cfEmail.trim() || cfBusy === 'bind'}
              onClick={() => void handleBindCFInboundAccount()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-orange-50 hover:bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:hover:bg-orange-500/25 dark:text-orange-300 text-[11px] font-medium cursor-pointer disabled:opacity-45"
            >
              {cfBusy === 'bind' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Plus className="w-3.5 h-3.5" />
              )}
              <span>{tr('创建 / 绑定入站账号', 'Create / Bind Inbound Mailbox')}</span>
            </button>
            <button
              type="button"
              disabled={cfBusy === 'rotate'}
              onClick={() => void handleRotateCFInboundSecret()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-300 text-[11px] font-medium cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cfBusy === 'rotate' ? 'animate-spin' : ''}`} />
              <span>
                {settings.has_cf_inbound_secret
                  ? tr('轮换 HMAC 密钥', 'Rotate HMAC Secret')
                  : tr('生成 HMAC 密钥', 'Generate HMAC Secret')}
              </span>
            </button>
          </div>
        </div>

        <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed space-y-1">
          <div>
            {tr('当前入站目标账号：', 'Bound inbound mailbox:')}{' '}
            <span className="font-medium text-slate-800 dark:text-slate-200">
              {cfBoundAccount
                ? cfBoundAccount.display_name
                  ? `${cfBoundAccount.display_name} <${cfBoundAccount.email}>`
                  : cfBoundAccount.email
                : cfBoundAccountId > 0
                ? `#${cfBoundAccountId}`
                : tr('尚未绑定', 'Not bound yet')}
            </span>
          </div>
          <div>
            {tr('HMAC 密钥状态：', 'HMAC secret:')}{' '}
            <span className="font-medium text-slate-800 dark:text-slate-200">
              {settings.has_cf_inbound_secret
                ? tr('已生成', 'Configured')
                : tr('尚未生成', 'Not generated')}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong">
            <span className="min-w-0">
              <span className="block text-[10.5px] text-slate-500 dark:text-slate-400">
                {tr('入站 URL 提示', 'Inbound URL')}
              </span>
              <code className="font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all">
                POST {cfInboundUrl}
              </code>
            </span>
            <button
              type="button"
              onClick={async () => {
                await copyText(cfInboundUrl);
                triggerCopiedCfUrl(true, 1800);
              }}
              className="shrink-0 inline-flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 cursor-pointer"
            >
              {copiedCfUrl ? (
                <>
                  <Check className="w-3 h-3" />
                  <span>{tr('已复制', 'Copied')}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3 h-3" />
                  <span>{tr('复制', 'Copy')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        {cfSecret && (
          <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
            <div className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
              {tr(
                '新 HMAC 密钥已生成（仅本次明文显示，请立即复制到 Cloudflare Worker 的共享密钥变量）：',
                'New HMAC secret generated (shown once in plaintext — copy it into your Cloudflare Worker secret now):'
              )}
            </div>
            <div className="flex items-center justify-between gap-2 bg-white dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800">
              <code className="font-mono text-xs text-emerald-900 dark:text-emerald-200 break-all">
                {cfSecret}
              </code>
              <button
                type="button"
                onClick={async () => {
                  await copyText(cfSecret);
                  triggerCopiedCfSecret(true, 1800);
                }}
                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-medium cursor-pointer"
              >
                {copiedCfSecret ? (
                  <>
                    <Check className="w-3 h-3" />
                    <span>{tr('已复制', 'Copied')}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3 h-3" />
                    <span>{tr('复制密钥', 'Copy Secret')}</span>
                  </>
                )}
              </button>
            </div>
            <div className="text-[10.5px] text-emerald-700/90 dark:text-emerald-300/90">
              {tr(
                '请在 Cloudflare Worker 中设置同一 KEY，签名头：X-MailLite-Timestamp / X-MailLite-Signature。',
                'Set the same KEY in your Cloudflare Worker. Signed headers: X-MailLite-Timestamp / X-MailLite-Signature.'
              )}
            </div>
          </div>
        )}

        {cfNotice && (
          <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-white/[0.05] border border-slate-200 dark:border-white/[0.08] rounded-lg px-2.5 py-1.5">
            {cfNotice}
          </div>
        )}
      </div>

      {/* 4. 邮箱加密备份包导出与导入（渐进式折叠） */}
      <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
        <button
          type="button"
          onClick={() => setBackupOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-2 text-left cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 text-sm">
            {backupOpen ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
            )}
            <FileKey2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <span>
              {tr('邮箱口令加密备份与迁移', 'Encrypted Mailbox Backup & Restore')}
            </span>
          </span>
          <span className="text-[11px] text-slate-500 dark:text-slate-400">
            {tr('导出 / 导入 .mlbak', 'Export / Import .mlbak')}
          </span>
        </button>

        {backupOpen && (
          <div className="p-3 rounded-xl bg-slate-50/70 dark:bg-tg-canvas/50 border border-slate-200 dark:border-tg-border">
            <AccountBackupPanel
              accounts={effectiveAccounts}
              embedded
              onSaved={() => {
                onAccountsChanged?.();
                if (accounts === undefined) {
                  api
                    .getOverview()
                    .then((res) => setFallbackAccounts(res.accounts || []))
                    .catch(() => null);
                }
              }}
            />
          </div>
        )}
      </div>
    </>
  );
};
