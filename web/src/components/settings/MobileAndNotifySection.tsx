import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Power,
  QrCode,
  Send,
} from 'lucide-react';
import {
  ApiRequestError,
  api,
  copyText,
  type ServiceStatus,
  type SystemSettings,
} from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import {
  getHostPlatform,
  openHostNotificationSettings,
  testHostDesktopNotify,
  useIsHostApp,
} from '../../platform/bridge';
import { resolveDesktopNotifyUiState } from '../../utils/desktopNotifyState';
import { PushChannelsSection } from './PushChannelsSection';
import { useTimedValue } from './useTimedValue';

export interface MobileAndNotifySectionProps {
  part?: 'desktop' | 'mobile' | 'all';
  settings: SystemSettings;
  inputClassName: string;
  platform: string;
  isLoopback: boolean;
  dataDir: string;
  lanUrls: string[];
  barkMasked: string;
  tgMasked: string;
  ntfyMasked?: string;
  webhookMasked?: string;
  serviceStatus: ServiceStatus | null;
  onPatchSettings: (patch: Partial<SystemSettings>) => void;
  onReplaceSettings: (next: SystemSettings) => void;
  onLanUrlsChange: (urls: string[]) => void;
  onServiceStatusChange: (next: ServiceStatus) => void;
  onError: (msg: string) => void;
}

function isBrowserLoopbackHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    !h ||
    h === 'localhost' ||
    h === '::1' ||
    h === '0.0.0.0' ||
    h.endsWith('.localhost') ||
    /^127(?:\.\d{1,3}){3}$/.test(h)
  );
}

export const MobileAndNotifySection: React.FC<MobileAndNotifySectionProps> = ({
  part = 'all',
  settings,
  inputClassName,
  platform,
  isLoopback,
  dataDir,
  lanUrls,
  barkMasked,
  tgMasked,
  ntfyMasked = '',
  webhookMasked = '',
  serviceStatus,
  onPatchSettings,
  onReplaceSettings,
  onLanUrlsChange,
  onServiceStatusChange,
  onError,
}) => {
  const { tr } = useI18n();
  const isHost = useIsHostApp();
  const hostPlatform = getHostPlatform();
  const desktopNotifyUi = resolveDesktopNotifyUiState({
    isHost,
    hostPlatform,
    serverPlatform: platform,
    isLoopback,
  });
  const showDesktop = part === 'desktop' || part === 'all';
  const showMobile = part === 'mobile' || part === 'all';

  const [testingDesktop, setTestingDesktop] = useState(false);
  const [desktopToast, triggerDesktopToast] = useTimedValue('');
  const [notifyPermDeniedMsg, setNotifyPermDeniedMsg] = useState('');
  const [openingNotifySettings, setOpeningNotifySettings] = useState(false);
  const [togglingService, setTogglingService] = useState(false);

  const [pairingBaseUrl, setPairingBaseUrl] = useState('');
  const [hasCustomBaseUrl, setHasCustomBaseUrl] = useState(false);
  const [pairingTarget, setPairingTarget] = useState<'/tg' | '/'>('/tg');
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingData, setPairingData] = useState<{
    claim_url: string;
    qr_svg: string;
    expires_at: number;
  } | null>(null);
  const [pairingLeftSec, setPairingLeftSec] = useState(0);
  const [copiedClaimUrl, triggerCopiedClaimUrl] = useTimedValue(false);
  const [copiedUrl, triggerCopiedUrl] = useTimedValue('');

  const [testingNtfy, setTestingNtfy] = useState(false);
  const [ntfyToast, triggerNtfyToast] = useTimedValue('');
  const [ntfyErr, setNtfyErr] = useState('');

  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookToast, triggerWebhookToast] = useTimedValue('');
  const [webhookErr, setWebhookErr] = useState('');

  const nonLoopbackOrigin =
    !isLoopback &&
    typeof window !== 'undefined' &&
    !isBrowserLoopbackHost(window.location.hostname)
      ? window.location.origin
      : '';

  const availableBaseUrls = useMemo(() => {
    const list: string[] = [];
    const add = (u?: string) => {
      const clean = (u || '').trim().replace(/\/$/, '');
      if (clean && !list.includes(clean)) list.push(clean);
    };
    add(settings.public_url);
    add(nonLoopbackOrigin);
    lanUrls.forEach(add);
    return list;
  }, [settings.public_url, nonLoopbackOrigin, lanUrls]);

  useEffect(() => {
    if (availableBaseUrls.length === 0) return;
    const shouldSyncDefault =
      !pairingBaseUrl ||
      !hasCustomBaseUrl ||
      (availableBaseUrls.length > 1 &&
        !availableBaseUrls.includes(pairingBaseUrl));
    if (shouldSyncDefault && pairingBaseUrl !== availableBaseUrls[0]) {
      setPairingBaseUrl(availableBaseUrls[0]);
    }
  }, [availableBaseUrls, pairingBaseUrl, hasCustomBaseUrl]);

  useEffect(() => {
    if (!pairingData) {
      setPairingLeftSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(
        0,
        Math.ceil((pairingData.expires_at - Date.now()) / 1000)
      );
      setPairingLeftSec(rem);
      if (rem <= 0) {
        setPairingData(null);
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [pairingData]);

  const handleTestDesktopNotify = async () => {
    setTestingDesktop(true);
    onError('');
    try {
      if (isHost) {
        const res = await testHostDesktopNotify(settings.notify_sound);
        if (!res.ok) {
          if (res.permissionDenied) {
            setNotifyPermDeniedMsg(
              res.error ||
                tr(
                  '系统通知权限未开启，请在系统通知设置中允许 MailLite 发送通知',
                  'System notification permission is disabled. Please allow notifications for MailLite in System Notification Settings.'
                )
            );
            return;
          }
          onError(
            res.error ||
              tr('发送系统测试通知失败', 'Failed to send test notification')
          );
          return;
        }
      } else {
        await api.testNotify();
      }
      setNotifyPermDeniedMsg('');
      triggerDesktopToast(
        tr('✓ 已触发系统测试通知', '✓ Test notification triggered'),
        2200
      );
    } catch (e: unknown) {
      if (e instanceof ApiRequestError && e.permissionDenied) {
        setNotifyPermDeniedMsg(
          tr(
            'macOS 系统通知权限未开启，请在「系统设置 → 通知 → MailLite」中开启允许通知',
            'macOS notification permission is disabled. Please allow notifications for MailLite in System Settings → Notifications.'
          )
        );
        return;
      }
      onError(
        e instanceof Error
          ? e.message
          : tr('发送系统测试通知失败', 'Failed to send test notification')
      );
    } finally {
      setTestingDesktop(false);
    }
  };

  const handleOpenSystemNotifySettings = async () => {
    setOpeningNotifySettings(true);
    onError('');
    try {
      if (isHost) {
        const ok = await openHostNotificationSettings();
        if (!ok) {
          onError(
            tr(
              '无法自动打开系统通知设置，请在系统设置中手动允许 MailLite 发送通知',
              'Could not open System Notification Settings automatically. Please allow notifications for MailLite in System Settings manually.'
            )
          );
        }
        return;
      }
      if (isLoopback && platform === 'darwin') {
        await api.openNotifySettings();
      }
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('打开系统通知设置失败', 'Failed to open notification settings')
      );
    } finally {
      setOpeningNotifySettings(false);
    }
  };

  const handleToggleService = async () => {
    if (!serviceStatus) return;
    setTogglingService(true);
    onError('');
    try {
      const next = await api.toggleService(!serviceStatus.installed);
      onServiceStatusChange(next);
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('切换开机自启失败', 'Failed to toggle launch at login')
      );
    } finally {
      setTogglingService(false);
    }
  };

  const handleCreatePairing = async () => {
    let candidateBase = (
      pairingBaseUrl ||
      availableBaseUrls[0] ||
      nonLoopbackOrigin
    ).trim();
    setPairingLoading(true);
    onError('');
    try {
      if (isLoopback && !settings.allow_lan) {
        const nextSettings = { ...settings, allow_lan: true };
        const saved = await api.saveSettings(nextSettings);
        onReplaceSettings(saved.settings);
        if (saved.lan_urls) {
          onLanUrlsChange(saved.lan_urls);
          if (!candidateBase && saved.lan_urls.length > 0) {
            candidateBase = saved.lan_urls[0];
          }
        }
      }
      const res = await api.createPairing(candidateBase, pairingTarget);
      setPairingData({
        claim_url: res.pair_url || res.claim_url,
        qr_svg: res.qr_svg,
        expires_at: Date.now() + (res.expires_in || 120) * 1000,
      });
    } catch (e: unknown) {
      onError(
        e instanceof Error
          ? e.message
          : tr('生成扫码配对票据失败', 'Failed to create pairing QR ticket')
      );
    } finally {
      setPairingLoading(false);
    }
  };

  const handleTestNtfy = async () => {
    setTestingNtfy(true);
    setNtfyErr('');
    onError('');
    triggerNtfyToast('');
    try {
      await api.testNtfy({
        ntfy_url: settings.ntfy_url,
        ntfy_token: settings.ntfy_token,
        public_url: settings.public_url,
      });
      triggerNtfyToast(
        tr('✓ 测试通知已推送至 NTFY', '✓ Test notification sent to NTFY'),
        3000
      );
    } catch (e: unknown) {
      const msg =
        e instanceof Error
          ? e.message
          : tr('NTFY 推送测试失败', 'NTFY push test failed');
      setNtfyErr(msg);
      onError(msg);
    } finally {
      setTestingNtfy(false);
    }
  };

  const handleTestWebhook = async () => {
    setTestingWebhook(true);
    setWebhookErr('');
    onError('');
    triggerWebhookToast('');
    try {
      await api.testWebhook({
        webhook_url: settings.webhook_url,
        webhook_secret: settings.webhook_secret,
        public_url: settings.public_url,
      });
      triggerWebhookToast(
        tr('✓ 测试负载已发送至 Webhook', '✓ Test payload sent to Webhook'),
        3000
      );
    } catch (e: unknown) {
      const msg =
        e instanceof Error
          ? e.message
          : tr('Webhook 推送测试失败', 'Webhook push test failed');
      setWebhookErr(msg);
      onError(msg);
    } finally {
      setTestingWebhook(false);
    }
  };

  return (
    <>
      {showDesktop && (
        <>
          {(isHost || platform === 'darwin') && (
            <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-slate-800 dark:text-slate-200">
                  {tr(
                    desktopNotifyUi.cardTitleZh,
                    desktopNotifyUi.cardTitleEn
                  )}
                </span>
                <button
                  type="button"
                  disabled={testingDesktop}
                  onClick={handleTestDesktopNotify}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium cursor-pointer disabled:opacity-50"
                >
                  {testingDesktop ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-500" />
                  ) : (
                    <Bell className="w-3.5 h-3.5 text-amber-500" />
                  )}
                  <span>{tr('测试弹窗', 'Test Alert')}</span>
                </button>
              </div>

              {desktopToast && (
                <div className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {desktopToast}
                </div>
              )}

              {notifyPermDeniedMsg && (
                <div className="p-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="flex items-start gap-2 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <span>{notifyPermDeniedMsg}</span>
                  </div>
                  {desktopNotifyUi.canOpenSystemSettings && (
                    <button
                      type="button"
                      disabled={openingNotifySettings}
                      onClick={handleOpenSystemNotifySettings}
                      className="shrink-0 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50 transition-colors"
                    >
                      {openingNotifySettings ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <ExternalLink className="w-3 h-3" />
                      )}
                      <span>
                        {tr(
                          '打开系统通知设置',
                          'Open Notification Settings'
                        )}
                      </span>
                    </button>
                  )}
                </div>
              )}

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr(
                    desktopNotifyUi.toggleLabelZh,
                    desktopNotifyUi.toggleLabelEn
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={settings.desktop_notify}
                  onChange={(e) =>
                    onPatchSettings({ desktop_notify: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('弹窗附带提示音', 'Play notification sound')}
                </span>
                <input
                  type="checkbox"
                  checked={settings.notify_sound}
                  onChange={(e) =>
                    onPatchSettings({ notify_sound: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>

              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr(
                    '收到新验证码自动写入本机剪贴板',
                    'Auto-copy new OTP codes to local clipboard'
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={settings.auto_copy_otp}
                  onChange={(e) =>
                    onPatchSettings({ auto_copy_otp: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
            </div>
          )}

          {!isHost && isLoopback && serviceStatus?.supported && (
            <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                  {tr(
                    'macOS 登录自动启动 (LaunchAgent)',
                    'Launch at Login on macOS (LaunchAgent)'
                  )}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {tr('本地加密目录:', 'Encrypted data dir:')}{' '}
                  <code className="font-mono">{dataDir}</code>
                </div>
              </div>

              <button
                type="button"
                disabled={togglingService}
                onClick={handleToggleService}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium border transition-colors cursor-pointer shrink-0 ${
                  serviceStatus.installed
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-500/15 dark:border-emerald-500/30 dark:text-emerald-300'
                    : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200 dark:bg-tg-surface dark:border-tg-border-strong dark:text-tg-text'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                <span>
                  {serviceStatus.installed
                    ? tr('已开启自启', 'Auto-Start Enabled')
                    : tr('开启开机自启', 'Enable Auto-Start')}
                </span>
              </button>
            </div>
          )}
        </>
      )}

      {showMobile && (
        <>
          <div
            className={`space-y-3 ${
              IS_LITE_EDITION || showDesktop
                ? 'pt-3.5 border-t border-slate-100 dark:border-slate-800'
                : ''
            }`}
          >
            <div className="flex items-center gap-2">
              <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                {tr(
                  '手机扫码配对（支持添加到主屏幕）',
                  'Mobile QR Pairing & PWA Home Screen'
                )}
              </span>
            </div>

            {isLoopback && (
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr(
                    '允许同一 Wi-Fi 或 Tailscale 组网下的手机访问',
                    'Allow mobile access over local Wi-Fi or Tailscale'
                  )}
                </span>
                <input
                  type="checkbox"
                  checked={settings.allow_lan}
                  onChange={(e) =>
                    onPatchSettings({ allow_lan: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
            )}

            <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-tg-surface/70 border border-slate-200 dark:border-tg-border-strong space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    {tr('手机可达的服务地址', 'Reachable Server URL')}
                  </label>
                  {availableBaseUrls.length > 1 ? (
                    <select
                      value={pairingBaseUrl}
                      onChange={(e) => {
                        setHasCustomBaseUrl(true);
                        setPairingBaseUrl(e.target.value);
                      }}
                      className={`${inputClassName} py-1.5 font-mono`}
                    >
                      {availableBaseUrls.map((u) => (
                        <option key={u} value={u}>
                          {u}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={pairingBaseUrl}
                      onChange={(e) => {
                        setHasCustomBaseUrl(true);
                        setPairingBaseUrl(e.target.value);
                      }}
                      placeholder={tr(
                        '例如 http://127.0.0.1:18888 或 https://mail.example.com',
                        'e.g. http://127.0.0.1:18888 or https://mail.example.com'
                      )}
                      className={`${inputClassName} py-1.5 font-mono`}
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                    {tr('扫码后打开界面', 'Open View After Scan')}
                  </label>
                  <select
                    value={pairingTarget}
                    onChange={(e) =>
                      setPairingTarget(e.target.value as '/tg' | '/')
                    }
                    className={`${inputClassName} py-1.5`}
                  >
                    <option value="/tg">
                      {tr('TeleMail 对话流', 'TeleMail Chat')}
                    </option>
                    <option value="/">
                      {tr('经典三栏收件台', 'Classic 3-Pane')}
                    </option>
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  {tr(
                    '二维码仅含一次性随机票据（不含明文口令），单次有效。',
                    'QR code contains a one-time random ticket (no plaintext PIN) and expires after first scan.'
                  )}
                </span>
                <button
                  type="button"
                  disabled={pairingLoading}
                  onClick={handleCreatePairing}
                  className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer"
                >
                  {pairingLoading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <QrCode className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {pairingData
                      ? tr('刷新二维码', 'Refresh QR')
                      : tr('生成扫码登录', 'Generate QR Login')}
                  </span>
                </button>
              </div>

              {pairingData && (
                <div className="p-3 rounded-xl bg-white dark:bg-tg-canvas border border-slate-200 dark:border-tg-border flex flex-col sm:flex-row items-center gap-3.5">
                  <img
                    src={`data:image/svg+xml;utf8,${encodeURIComponent(
                      pairingData.qr_svg
                    )}`}
                    alt={tr('手机扫码配对二维码', 'Mobile Pairing QR Code')}
                    className="w-36 h-36 rounded-lg border border-slate-100 bg-white shrink-0"
                  />
                  <div className="space-y-2 text-[11px] min-w-0 flex-1">
                    <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                      {tr(
                        `请在 ${pairingLeftSec} 秒内用手机相机扫码登录`,
                        `Scan with your phone camera within ${pairingLeftSec}s`
                      )}
                    </div>
                    <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tr(
                        '扫码后自动建立 30 天加密会话。在 iOS Safari 点击「分享 → 添加到主屏幕」可作为独立应用打开。',
                        'Signs in for 30 days automatically. In iOS Safari, tap Share → Add to Home Screen for a full-screen app icon.'
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyText(pairingData.claim_url);
                        triggerCopiedClaimUrl(true, 1800);
                      }}
                      className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {copiedClaimUrl ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>
                            {tr('已复制一次性登录链接', 'One-time login link copied')}
                          </span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>
                            {tr(
                              '复制一次性登录链接发到手机',
                              'Copy one-time login link for phone'
                            )}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {isLoopback && settings.allow_lan && lanUrls.length > 0 && (
                <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('本机局域网 / Tailscale 地址：', 'Local LAN / Tailscale URLs:')}
                  </div>
                  {lanUrls.map((u) => (
                    <div
                      key={u}
                      className="flex items-center justify-between bg-white dark:bg-tg-canvas px-2.5 py-1 rounded-lg border border-slate-200 dark:border-tg-border"
                    >
                      <code className="font-mono text-blue-700 dark:text-blue-400 truncate">
                        {u}
                      </code>
                      <button
                        type="button"
                        onClick={async () => {
                          await copyText(u);
                          triggerCopiedUrl(u, 1800);
                        }}
                        className="inline-flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 hover:text-blue-600 cursor-pointer shrink-0"
                      >
                        {copiedUrl === u ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-500" />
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
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-slate-700 dark:text-slate-300">
                  {tr(
                    '外部反代域名或公网访问地址（选填）',
                    'Public / Reverse Proxy URL (Optional)'
                  )}
                </label>
                {Boolean(nonLoopbackOrigin) &&
                  settings.public_url.trim().replace(/\/$/, '') !==
                    nonLoopbackOrigin && (
                    <button
                      type="button"
                      onClick={() =>
                        onPatchSettings({ public_url: nonLoopbackOrigin })
                      }
                      className="text-[11px] text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {tr('填入当前域名', 'Use current origin')}
                    </button>
                  )}
              </div>
              <input
                type="text"
                value={settings.public_url}
                onChange={(e) => onPatchSettings({ public_url: e.target.value })}
                placeholder={tr(
                  '例如 https://mail.example.com（用于通知跳转与公网扫码）',
                  'e.g. https://mail.example.com (for push deep links & QR pairing)'
                )}
                className={`${inputClassName} py-1.5 font-mono`}
              />
            </div>
          </div>

          <PushChannelsSection
            settings={settings}
            inputClassName={inputClassName}
            barkMasked={barkMasked}
            tgMasked={tgMasked}
            onPatchSettings={onPatchSettings}
            onError={onError}
          />

          {/* 单版本 Full：NTFY / HMAC Webhook 推送通道（不引入 IS_LITE_EDITION 门控） */}
          <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-emerald-500" />
                  <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                    {tr('NTFY 推送', 'NTFY Push')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={testingNtfy}
                  onClick={handleTestNtfy}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:hover:bg-emerald-500/25 dark:text-emerald-300 font-medium cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {testingNtfy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{tr('测试 NTFY', 'Test NTFY')}</span>
                </button>
              </div>
              {ntfyToast && (
                <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                  {ntfyToast}
                </div>
              )}
              {ntfyErr && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400 break-words">
                  {ntfyErr}
                </div>
              )}
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('启用 NTFY 推送', 'Enable NTFY push')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.ntfy_enabled)}
                  onChange={(e) =>
                    onPatchSettings({ ntfy_enabled: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('Topic URL（自托管或 ntfy.sh）', 'Topic URL (self-hosted or ntfy.sh)')}
                </label>
                <input
                  type="text"
                  value={settings.ntfy_url || ''}
                  onChange={(e) => {
                    if (ntfyErr) setNtfyErr('');
                    onPatchSettings({ ntfy_url: e.target.value });
                  }}
                  placeholder="https://ntfy.example.com/mail-lite"
                  className={`${inputClassName} py-1.5 font-mono`}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('Access Token（选填）', 'Access Token (optional)')}
                </label>
                <input
                  type="password"
                  value={settings.ntfy_token || ''}
                  onChange={(e) => {
                    if (ntfyErr) setNtfyErr('');
                    onPatchSettings({ ntfy_token: e.target.value });
                  }}
                  placeholder={
                    ntfyMasked
                      ? tr(`已配置：${ntfyMasked}（留空保留）`, `Configured: ${ntfyMasked} (leave blank to keep)`)
                      : tr('留空保留当前 Token；输入 CLEAR 清空', 'Leave blank to keep; type CLEAR to remove')
                  }
                  className={`${inputClassName} py-1.5 font-mono`}
                />
              </div>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('仅推送含验证码 / 验证链接的邮件', 'Only push OTP / verification mails')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.ntfy_only_otp)}
                  onChange={(e) =>
                    onPatchSettings({ ntfy_only_otp: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Send className="w-4 h-4 text-indigo-500" />
                  <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                    {tr('Webhook 推送（HMAC-SHA256）', 'Webhook Push (HMAC-SHA256)')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={testingWebhook}
                  onClick={handleTestWebhook}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:hover:bg-indigo-500/25 dark:text-indigo-300 font-medium cursor-pointer shrink-0 disabled:opacity-50"
                >
                  {testingWebhook ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{tr('测试 Webhook', 'Test Webhook')}</span>
                </button>
              </div>
              {webhookToast && (
                <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                  {webhookToast}
                </div>
              )}
              {webhookErr && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400 break-words">
                  {webhookErr}
                </div>
              )}
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('启用 Webhook 推送', 'Enable Webhook push')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.webhook_enabled)}
                  onChange={(e) =>
                    onPatchSettings({ webhook_enabled: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('Endpoint URL', 'Endpoint URL')}
                </label>
                <input
                  type="text"
                  value={settings.webhook_url || ''}
                  onChange={(e) => {
                    if (webhookErr) setWebhookErr('');
                    onPatchSettings({ webhook_url: e.target.value });
                  }}
                  placeholder="https://hooks.example.com/mail-lite"
                  className={`${inputClassName} py-1.5 font-mono`}
                />
              </div>
              <div className="space-y-1">
                <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                  {tr('签名密钥 Secret（选填）', 'Signing Secret (optional)')}
                </label>
                <input
                  type="password"
                  value={settings.webhook_secret || ''}
                  onChange={(e) => {
                    if (webhookErr) setWebhookErr('');
                    onPatchSettings({ webhook_secret: e.target.value });
                  }}
                  placeholder={
                    webhookMasked
                      ? tr(`已配置：${webhookMasked}（留空保留）`, `Configured: ${webhookMasked} (leave blank to keep)`)
                      : tr('留空保留当前 Secret；输入 CLEAR 清空', 'Leave blank to keep; type CLEAR to remove')
                  }
                  className={`${inputClassName} py-1.5 font-mono`}
                />
              </div>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('仅推送含验证码 / 验证链接的邮件', 'Only push OTP / verification mails')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.webhook_only_otp)}
                  onChange={(e) =>
                    onPatchSettings({ webhook_only_otp: e.target.checked })
                  }
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
            </div>

            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-3">
              <div className="font-medium text-slate-800 dark:text-slate-200">
                {tr('免打扰时段', 'Do Not Disturb')}
              </div>
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300">
                  {tr('启用免打扰（时段内静默跳过全部推送）', 'Enable quiet hours (silence all pushes)')}
                </span>
                <input
                  type="checkbox"
                  checked={Boolean(settings.dnd_enabled)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    onPatchSettings({
                      dnd_enabled: checked,
                      dnd_start: settings.dnd_start || '22:00',
                      dnd_end: settings.dnd_end || '08:00',
                    });
                  }}
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('开始时间', 'Start')}
                  </label>
                  <input
                    type="time"
                    value={settings.dnd_start || '22:00'}
                    onChange={(e) => onPatchSettings({ dnd_start: e.target.value })}
                    className={`${inputClassName} py-1.5 font-mono`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-slate-500 dark:text-slate-400">
                    {tr('结束时间', 'End')}
                  </label>
                  <input
                    type="time"
                    value={settings.dnd_end || '08:00'}
                    onChange={(e) => onPatchSettings({ dnd_end: e.target.value })}
                    className={`${inputClassName} py-1.5 font-mono`}
                  />
                </div>
              </div>
              <div className="text-[11px] text-slate-400 dark:text-slate-500">
                {tr('支持跨午夜区间，例如 22:00 → 08:00', 'Supports overnight ranges, e.g. 22:00 → 08:00')}
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
};
