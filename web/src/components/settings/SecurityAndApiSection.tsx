import React, { useEffect, useState } from 'react';
import {
  CalendarDays,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FileKey2,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type SystemSettings,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import { AccountBackupPanel } from '../account/AccountBackupPanel';
import { PrivacyMaskPrefsCard } from './PrivacyMaskPrefsCard';
import { useTimedValue } from './useTimedValue';
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsBadge,
  SettingsDisclosureRow,
  SettingsGroup,
  SettingsRow,
  SettingsToggle,
} from './SettingsUI';

export interface SecurityAndApiSectionProps {
  settings: SystemSettings;
  inputClassName?: string;
  isLoopback: boolean;
  requireAuth: boolean;
  lockedAuthIps: number;
  apiTokenMasked: string;
  accounts?: Account[];
  highlightedAnchor?: string;
  onAccountsChanged?: () => void;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
  onSyncPersistedSettings?: (patch: Partial<SystemSettings>) => void;
  onLockedAuthIpsChange: (count: number) => void;
  onApiTokenMaskedChange: (masked: string) => void;
  onError: (msg: string) => void;
}

export const SecurityAndApiSection: React.FC<SecurityAndApiSectionProps> = ({
  settings,
  inputClassName,
  requireAuth,
  lockedAuthIps,
  apiTokenMasked,
  accounts,
  highlightedAnchor,
  onAccountsChanged,
  onPatchSettings,
  onSyncPersistedSettings,
  onLockedAuthIpsChange,
  onApiTokenMaskedChange,
  onError,
}) => {
  const { tr } = useI18n();
  const fieldCls = inputClassName || SETTINGS_INPUT_CLS;

  const [showPin, setShowPin] = useState(false);
  const [revokingSessions, setRevokingSessions] = useState(false);
  const [revokeToast, triggerRevokeToast] = useTimedValue('');
  const [unlockToast, triggerUnlockToast] = useTimedValue('');

  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauth_uri: string;
    qr_svg?: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [copiedTotpSecret, triggerCopiedTotpSecret] = useTimedValue(false);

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
    if ((!backupOpen && !settings.cf_inbound_account_id) || accounts !== undefined) return;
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
  }, [backupOpen, settings.cf_inbound_account_id, accounts]);

  const effectiveAccounts = accounts ?? fallbackAccounts;

  const handleUnlockAuth = async () => {
    onError('');
    try {
      await api.unlockAuth();
      onLockedAuthIpsChange(0);
      triggerUnlockToast(
        tr('已解除全部登录冷却锁定', 'Cleared all login cooldown locks'),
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
        tr('已吊销全部外部设备登录态', 'Revoked all external device sessions'),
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
      (onSyncPersistedSettings ?? onPatchSettings)({ totp_enabled: true });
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
      (onSyncPersistedSettings ?? onPatchSettings)({ totp_enabled: false });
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
      (onSyncPersistedSettings ?? onPatchSettings)({
        has_calendar_feed_token: true,
      });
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
      (onSyncPersistedSettings ?? onPatchSettings)({
        cf_inbound_account_id: res.cf_inbound_account_id,
      });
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
      (onSyncPersistedSettings ?? onPatchSettings)({
        has_cf_inbound_secret: true,
      });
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
    <div className="space-y-4">
      {/* 1. 截屏与录屏隐私屏蔽 */}
      <PrivacyMaskPrefsCard
        highlighted={highlightedAnchor === 'settings-security-privacy'}
      />

      {/* 2. 访问口令与外部设备会话 */}
      <SettingsGroup
        id="settings-security-access"
        highlighted={highlightedAnchor === 'settings-security-access'}
        title={tr('访问控制与设备会话', 'Access Control & Sessions')}
      >
        <SettingsRow
          icon={<Lock className="w-4 h-4" />}
          title={tr('外部访问安全口令 (PIN)', 'External Access PIN')}
          badge={
            requireAuth ? (
              <SettingsBadge tone="success">{tr('已启用', 'Active')}</SettingsBadge>
            ) : undefined
          }
          description={tr(
            '保护手机或局域网访问（本机 127.0.0.1 默认免输），修改后旧会话自动失效',
            'Protects LAN/remote access (127.0.0.1 exempt). Changing PIN revokes older sessions.'
          )}
        >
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
                      '留空保持当前口令不变；填入新口令并保存替换',
                      'Leave blank to keep current PIN; enter new PIN to replace'
                    )
                  : tr(
                      '输入新口令（加密存储于本地 Vault）',
                      'Enter new PIN (encrypted in local Vault)'
                    )
              }
              className={`${fieldCls} pr-9 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShowPin((v) => !v)}
              title={showPin ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            >
              {showPin ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </SettingsRow>

        <SettingsRow
          title={tr('登录冷却与外部设备会话', 'Login Cooldown & External Devices')}
          description={
            revokeToast ? (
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
                  `有 ${lockedAuthIps} 台设备因输错口令处于 10 分钟冷却中`,
                  `${lockedAuthIps} IP(s) currently in 10-min failed-login cooldown`
                )}
              </span>
            ) : (
              tr(
                '可随时解除误输锁定，或立即踢出所有已登录的手机与外部浏览器会话',
                'Clear failed-login cooldowns or immediately sign out all external devices'
              )
            )
          }
          control={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleUnlockAuth}
                className={
                  lockedAuthIps > 0
                    ? 'px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-[11.5px] font-medium cursor-pointer mh-pressable'
                    : SETTINGS_BTN_SECONDARY_CLS
                }
              >
                {lockedAuthIps > 0
                  ? tr('解除冷却', 'Unlock')
                  : tr('重置冷却', 'Reset Cooldown')}
              </button>
              <button
                type="button"
                disabled={revokingSessions}
                onClick={handleRevokeSessions}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200/90 dark:border-tg-border-strong bg-white hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 dark:bg-tg-elevated dark:hover:bg-rose-950/40 dark:hover:text-rose-300 text-slate-700 dark:text-tg-text text-[11.5px] font-medium cursor-pointer disabled:opacity-50 mh-pressable"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{tr('踢出外部设备', 'Revoke All')}</span>
              </button>
            </div>
          }
        />
      </SettingsGroup>

      {/* 3. 两步验证与自动化只读接口 */}
      <SettingsGroup
        id="settings-security-2fa"
        highlighted={
          highlightedAnchor === 'settings-security-2fa' ||
          highlightedAnchor === 'settings-security-api'
        }
        title={tr('验证与自动化接口', '2FA & Automation API')}
      >
        {!IS_LITE_EDITION && (
          <SettingsRow
            icon={<ShieldCheck className="w-4 h-4" />}
            title={tr('TOTP 两步验证 (2FA)', 'TOTP Two-Factor Auth (2FA)')}
            badge={
              settings.totp_enabled ? (
                <SettingsBadge tone="success">{tr('已绑定', 'Enabled')}</SettingsBadge>
              ) : undefined
            }
            description={tr(
              '公网或反代访问时需同时校验口令与 6 位动态码（单设备免检 30 天）',
              'Requires both Access PIN and a 6-digit authenticator code (30-day trust)'
            )}
            control={
              settings.totp_enabled ? (
                <button
                  type="button"
                  disabled={totpLoading}
                  onClick={handleDisableTOTP}
                  className="px-2.5 py-1.5 rounded-lg border border-rose-200/90 dark:border-rose-800/70 bg-rose-50/70 hover:bg-rose-100/80 dark:bg-rose-950/35 dark:hover:bg-rose-950/60 text-rose-600 dark:text-rose-300 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {tr('关闭 2FA', 'Disable 2FA')}
                </button>
              ) : !totpSetup ? (
                <button
                  type="button"
                  disabled={totpLoading}
                  onClick={handleStartTOTPSetup}
                  className={SETTINGS_BTN_SECONDARY_CLS}
                >
                  {tr('绑定验证器', 'Set Up 2FA')}
                </button>
              ) : null
            }
          >
            {totpSetup && !settings.totp_enabled && (
              <div className="p-3 rounded-xl bg-white dark:bg-tg-panel border border-slate-200/80 dark:border-tg-border space-y-3">
                <div className="flex flex-col sm:flex-row items-center gap-3">
                  {totpSetup.qr_svg && (
                    <img
                      src={`data:image/svg+xml;utf8,${encodeURIComponent(
                        totpSetup.qr_svg
                      )}`}
                      alt={tr('TOTP 2FA 绑定二维码', 'TOTP 2FA Setup QR Code')}
                      className="w-28 h-28 rounded-lg border border-slate-200 bg-white shrink-0"
                    />
                  )}
                  <div className="space-y-2 flex-1 min-w-0 w-full">
                    <div className="text-[11px] text-slate-600 dark:text-tg-text font-medium">
                      {tr(
                        '第 1 步：使用 Google Authenticator、1Password 或苹果「密码」扫码',
                        'Step 1: Scan with Google Authenticator, 1Password, or Apple Passwords'
                      )}
                    </div>
                    <a
                      href={totpSetup.otpauth_uri}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-tg-accent hover:bg-tg-accent-hover text-white text-[11px] font-medium"
                    >
                      <span>{tr('打开密码管理 App', 'Open Authenticator')}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <div className="flex items-center justify-between gap-2 bg-slate-50 dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-tg-border-strong">
                      <code className="font-mono text-[11px] text-slate-800 dark:text-tg-text break-all">
                        {totpSetup.secret}
                      </code>
                      <button
                        type="button"
                        onClick={async () => {
                          await copyText(totpSetup.secret);
                          triggerCopiedTotpSecret(true, 1800);
                        }}
                        className="shrink-0 inline-flex items-center gap-1 text-[11px] text-tg-accent dark:text-tg-accent-soft cursor-pointer"
                      >
                        {copiedTotpSecret ? (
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
                      '第 2 步：输入 6 位动态码确认开启',
                      'Step 2: Enter 6-digit code to verify'
                    )}
                    className={`${fieldCls} flex-1 font-mono`}
                  />
                  <button
                    type="button"
                    disabled={totpLoading || totpVerifyCode.trim().length < 6}
                    onClick={handleConfirmEnableTOTP}
                    className="px-3 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11.5px] font-medium disabled:opacity-50 cursor-pointer shrink-0 mh-pressable"
                  >
                    {tr('验证开启', 'Verify')}
                  </button>
                </div>
              </div>
            )}
          </SettingsRow>
        )}

        <SettingsRow
          id="settings-security-api"
          icon={<KeyRound className="w-4 h-4" />}
          title={tr('只读接码 API Token', 'Read-Only OTP API Token')}
          badge={
            apiTokenMasked ? (
              <SettingsBadge tone="accent">{apiTokenMasked}</SettingsBadge>
            ) : undefined
          }
          description={tr(
            '供自动化脚本调用 GET /api/v1/otp/latest?wait=25s 长轮询取码，不暴露管理口令',
            'Allows scripts to long-poll GET /api/v1/otp/latest?wait=25s without admin PIN'
          )}
          control={
            <div className="flex items-center gap-1.5">
              {apiTokenMasked && (
                <button
                  type="button"
                  disabled={rotatingToken}
                  onClick={() => handleRotateAPIToken(true)}
                  className="px-2.5 py-1.5 rounded-lg border border-rose-200/90 dark:border-rose-800/70 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-[11.5px] font-medium cursor-pointer disabled:opacity-50"
                >
                  {tr('吊销', 'Revoke')}
                </button>
              )}
              <button
                type="button"
                disabled={rotatingToken}
                onClick={() => handleRotateAPIToken(false)}
                className={SETTINGS_BTN_SECONDARY_CLS}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${rotatingToken ? 'animate-spin' : ''}`}
                />
                <span>
                  {apiTokenMasked
                    ? tr('轮换令牌', 'Rotate')
                    : tr('生成令牌', 'Generate')}
                </span>
              </button>
            </div>
          }
        >
          {freshApiToken ? (
            <div className="p-3 rounded-xl bg-emerald-50/75 dark:bg-emerald-950/30 border border-emerald-200/80 dark:border-emerald-800/60 space-y-2">
              <div className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                {tr(
                  '新只读令牌已生成（关闭窗口后仅显示尾号，请立即保存）：',
                  'New token generated (copy now — only masked suffix is shown later):'
                )}
              </div>
              <div className="flex items-center justify-between gap-2 bg-white dark:bg-tg-input px-2.5 py-1.5 rounded-lg border border-emerald-200/80 dark:border-emerald-800">
                <code className="font-mono text-xs text-emerald-900 dark:text-emerald-200 break-all">
                  {freshApiToken}
                </code>
                <button
                  type="button"
                  onClick={async () => {
                    await copyText(freshApiToken);
                    triggerCopiedTokenType('token', 1800);
                  }}
                  className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-600 text-white text-[11px] font-medium cursor-pointer"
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
                      '已复制 curl 长轮询取码命令 (?wait=25s)',
                      'Copied curl long-polling command (?wait=25s)'
                    )
                  : tr(
                      '复制 curl 长轮询取码命令 (?wait=25s)',
                      'Copy curl long-polling command (?wait=25s)'
                    )}
              </button>
            </div>
          ) : apiTokenMasked ? (
            <div className="text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
              {tr('示例：', 'Example: ')}
              <code className="font-mono text-slate-700 dark:text-tg-text">
                GET /api/v1/otp/latest?to=EMAIL&amp;redact=1&amp;wait=25s
              </code>
              {tr(
                ' · 如需按邮箱白名单隔离的子 Bot 令牌，可在 TeleMail「验证码速递 Bot」发送 /newbot 创建。',
                ' · For whitelist-isolated sub-bot tokens, send /newbot in TeleMail OTP Express Bot.'
              )}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      {/* 3.5 私有日历订阅与 Cloudflare Email Routing 实时入站 */}
      <SettingsGroup
        id="settings-security-integrations"
        highlighted={highlightedAnchor === 'settings-security-integrations'}
        title={
          IS_LITE_EDITION
            ? tr('实时入站桥接', 'Real-time Inbound Bridge')
            : tr('日历订阅与入站桥接', 'Calendar Feed & Inbound Bridge')
        }
      >
        {!IS_LITE_EDITION && (
          <div
            data-settings-calendar-feed="1"
            className="px-4 py-3.5 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <CalendarDays className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
                <span className="font-semibold text-slate-900 dark:text-slate-100 text-[13px] truncate">
                  {tr('私有只读日历订阅 (.ics)', 'Private Read-Only Calendar Feed (.ics)')}
                </span>
              </div>
              <SettingsBadge tone={settings.has_calendar_feed_token ? 'success' : 'neutral'}>
                {settings.has_calendar_feed_token
                  ? tr('已启用', 'Enabled')
                  : tr('未启用', 'Disabled')}
              </SettingsBadge>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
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
                className={SETTINGS_BTN_SECONDARY_CLS}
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
        )}

        <div
          data-settings-cf-inbound="1"
          className={`px-4 py-3.5 ${
            IS_LITE_EDITION
              ? ''
              : 'border-t border-slate-100 dark:border-white/[0.06] '
          }space-y-2.5`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Cloud className="w-4 h-4 text-orange-500 dark:text-orange-400 shrink-0" />
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-[13px] truncate">
                {tr(
                  'Cloudflare Email Routing 实时入站',
                  'Cloudflare Email Routing Inbound'
                )}
              </span>
            </div>
            <SettingsBadge tone={settings.cf_inbound_enabled ? 'success' : 'neutral'}>
              {settings.cf_inbound_enabled
                ? tr('已开启', 'On')
                : tr('未开启', 'Off')}
            </SettingsBadge>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed">
            {tr(
              '通过 Cloudflare Email Routing Worker 将邮件以 HMAC-SHA256 签名实时推送到本机，无需开放 IMAP 端口或轮询。',
              'Cloudflare Email Routing Worker pushes mail to this server in real time with HMAC-SHA256 signatures — no IMAP polling required.'
            )}
          </p>

          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-700 dark:text-slate-300 text-[12px]">
              {tr('启用 Cloudflare 实时入站', 'Enable Cloudflare real-time inbound')}
            </span>
            <SettingsToggle
              checked={Boolean(settings.cf_inbound_enabled)}
              ariaLabel={tr('启用 Cloudflare 实时入站', 'Enable Cloudflare real-time inbound')}
              onChange={(next) => {
                onPatchSettings({ cf_inbound_enabled: next });
                setCfNotice(
                  tr(
                    '已修改开关状态，请点击设置窗口底部「保存更改」使其生效',
                    'Toggle changed — click "Save Changes" at the bottom of Settings to apply'
                  )
                );
              }}
            />
          </div>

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
                className={`${fieldCls} font-mono`}
              />
              <input
                type="text"
                value={cfDisplayName}
                onChange={(e) => setCfDisplayName(e.target.value)}
                placeholder={tr('显示名（可选）', 'Display name (optional)')}
                className={fieldCls}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!cfEmail.trim() || cfBusy === 'bind'}
                onClick={() => void handleBindCFInboundAccount()}
                className={SETTINGS_BTN_SECONDARY_CLS}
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
                className={SETTINGS_BTN_SECONDARY_CLS}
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

          <div className="text-[11px] text-slate-600 dark:text-tg-muted leading-relaxed space-y-1">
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
      </SettingsGroup>

      {/* 4. 邮箱口令加密备份与迁移 */}
      <SettingsGroup
        id="settings-security-backup"
        highlighted={highlightedAnchor === 'settings-security-backup'}
        title={tr('备份与迁移', 'Backup & Migration')}
      >
        <SettingsDisclosureRow
          icon={<FileKey2 className="w-4 h-4" />}
          title={tr('邮箱口令加密备份包', 'Encrypted Mailbox Backup')}
          description={tr(
            '导出或导入加密的 .mlbak 账号配置包，便于跨设备安全迁移',
            'Export or import encrypted .mlbak mailbox archives across devices'
          )}
          summary=".mlbak"
          open={backupOpen}
          onToggleOpen={() => setBackupOpen((v) => !v)}
        >
          <div className="p-3 rounded-xl bg-white dark:bg-tg-panel border border-slate-200/80 dark:border-tg-border">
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
        </SettingsDisclosureRow>
      </SettingsGroup>
    </div>
  );
};
