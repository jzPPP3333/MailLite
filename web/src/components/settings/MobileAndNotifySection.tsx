import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  Moon,
  Power,
  QrCode,
  Radio,
  Send,
  Webhook,
  Wifi,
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
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsBadge,
  SettingsDisclosureRow,
  SettingsGroup,
  SettingsRow,
  SettingsToggle,
} from './SettingsUI';

export interface MobileAndNotifySectionProps {
  part?: 'autostart' | 'notifications' | 'pairing' | 'desktop' | 'mobile' | 'all';
  settings: SystemSettings;
  inputClassName?: string;
  platform: string;
  isLoopback: boolean;
  dataDir: string;
  lanUrls: string[];
  barkMasked: string;
  tgMasked: string;
  ntfyMasked?: string;
  webhookMasked?: string;
  serviceStatus: ServiceStatus | null;
  highlightedAnchor?: string;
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
  highlightedAnchor,
  onPatchSettings,
  onReplaceSettings,
  onLanUrlsChange,
  onServiceStatusChange,
  onError,
}) => {
  const { tr } = useI18n();
  const fieldCls = inputClassName || SETTINGS_INPUT_CLS;
  const isHost = useIsHostApp();
  const hostPlatform = getHostPlatform();
  const desktopNotifyUi = resolveDesktopNotifyUiState({
    isHost,
    hostPlatform,
    serverPlatform: platform,
    isLoopback,
  });

  const showAutostart = part === 'autostart' || part === 'desktop' || part === 'all';
  const showDesktopNotify =
    part === 'notifications' || part === 'desktop' || part === 'all';
  const showPushAndDnd =
    part === 'notifications' || part === 'mobile' || part === 'all';
  const showPairing = part === 'pairing' || part === 'mobile' || part === 'all';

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

  const [ntfyOpen, setNtfyOpen] = useState(false);
  const [testingNtfy, setTestingNtfy] = useState(false);
  const [ntfyToast, triggerNtfyToast] = useTimedValue('');
  const [ntfyErr, setNtfyErr] = useState('');

  const [webhookOpen, setWebhookOpen] = useState(false);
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
        tr('已触发系统测试通知', 'Test notification triggered'),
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
              'Could not open System Notification Settings automatically.'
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
        tr('测试通知已推送至 NTFY', 'Test notification sent to NTFY'),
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
        tr('测试负载已发送至 Webhook', 'Test payload sent to Webhook'),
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

  const ntfyConfigured = Boolean((settings.ntfy_url || '').trim());
  const webhookConfigured = Boolean((settings.webhook_url || '').trim());

  return (
    <div className="space-y-4">
      {/* 非宿主模式的 macOS LaunchAgent 登录自启 */}
      {showAutostart && !isHost && isLoopback && serviceStatus?.supported && (
        <SettingsGroup
          id="settings-general-desktop"
          highlighted={highlightedAnchor === 'settings-general-desktop'}
          title={tr('后台服务', 'Background Service')}
        >
          <SettingsRow
            icon={<Power className="w-4 h-4" />}
            title={tr('macOS 登录自动启动 (LaunchAgent)', 'Launch at Login (macOS)')}
            description={
              <span className="font-mono break-all">
                {tr('数据目录：', 'Data dir: ')}
                {dataDir}
              </span>
            }
            control={
              <SettingsToggle
                checked={Boolean(serviceStatus.installed)}
                disabled={togglingService}
                ariaLabel={tr('登录自动启动', 'Launch at Login')}
                onChange={() => void handleToggleService()}
              />
            }
          />
        </SettingsGroup>
      )}

      {/* 本机桌面通知 */}
      {showDesktopNotify && (isHost || platform === 'darwin') && (
        <SettingsGroup
          id="settings-notify-desktop"
          highlighted={highlightedAnchor === 'settings-notify-desktop'}
          title={tr(desktopNotifyUi.cardTitleZh, desktopNotifyUi.cardTitleEn)}
          action={
            <div className="flex items-center gap-2">
              {desktopToast && (
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {desktopToast}
                </span>
              )}
              <button
                type="button"
                disabled={testingDesktop}
                onClick={handleTestDesktopNotify}
                className={SETTINGS_BTN_SECONDARY_CLS}
              >
                {testingDesktop ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Bell className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                )}
                <span>{tr('测试弹窗', 'Test Alert')}</span>
              </button>
            </div>
          }
        >
          {notifyPermDeniedMsg && (
            <div className="px-3.5 py-2.5">
              <div className="p-2.5 rounded-lg bg-amber-50/90 dark:bg-amber-950/35 border border-amber-200/80 dark:border-amber-800/60 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex items-start gap-2 text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <span>{notifyPermDeniedMsg}</span>
                </div>
                {desktopNotifyUi.canOpenSystemSettings && (
                  <button
                    type="button"
                    disabled={openingNotifySettings}
                    onClick={handleOpenSystemNotifySettings}
                    className="shrink-0 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white text-[11px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    {openingNotifySettings ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <ExternalLink className="w-3 h-3" />
                    )}
                    <span>{tr('系统通知设置', 'Notification Settings')}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          <SettingsRow
            title={tr(
              desktopNotifyUi.toggleLabelZh,
              desktopNotifyUi.toggleLabelEn
            )}
            control={
              <SettingsToggle
                checked={settings.desktop_notify}
                ariaLabel={tr(
                  desktopNotifyUi.toggleLabelZh,
                  desktopNotifyUi.toggleLabelEn
                )}
                onChange={(next) => onPatchSettings({ desktop_notify: next })}
              />
            }
          />

          <SettingsRow
            title={tr('弹窗附带提示音', 'Play notification sound')}
            control={
              <SettingsToggle
                checked={settings.notify_sound}
                disabled={!settings.desktop_notify}
                ariaLabel={tr('弹窗附带提示音', 'Play notification sound')}
                onChange={(next) => onPatchSettings({ notify_sound: next })}
              />
            }
          />

          <SettingsRow
            title={tr(
              '收到新验证码自动写入本机剪贴板',
              'Auto-copy new OTP codes to clipboard'
            )}
            control={
              <SettingsToggle
                checked={settings.auto_copy_otp}
                ariaLabel={tr(
                  '收到新验证码自动写入本机剪贴板',
                  'Auto-copy new OTP codes to clipboard'
                )}
                onChange={(next) => onPatchSettings({ auto_copy_otp: next })}
              />
            }
          />
        </SettingsGroup>
      )}

      {/* 免打扰时段 */}
      {showPushAndDnd && (
        <SettingsGroup
          id="settings-notify-dnd"
          highlighted={highlightedAnchor === 'settings-notify-dnd'}
          title={tr('免打扰时段', 'Do Not Disturb')}
        >
          <SettingsRow
            icon={<Moon className="w-4 h-4" />}
            title={tr('定时静默全部外部推送', 'Quiet Hours for Push Channels')}
            description={
              settings.dnd_enabled
                ? tr(
                    `当前静默区间：${settings.dnd_start || '22:00'} – ${settings.dnd_end || '08:00'}（支持跨午夜）`,
                    `Active window: ${settings.dnd_start || '22:00'} – ${settings.dnd_end || '08:00'} (overnight supported)`
                  )
                : tr(
                    '开启后可在夜间或指定时段内暂停 Bark / Telegram / NTFY / Webhook 推送',
                    'Silence external push channels during your chosen time window'
                  )
            }
            control={
              <SettingsToggle
                checked={Boolean(settings.dnd_enabled)}
                ariaLabel={tr('启用免打扰', 'Enable quiet hours')}
                onChange={(checked) => {
                  onPatchSettings({
                    dnd_enabled: checked,
                    dnd_start: settings.dnd_start || '22:00',
                    dnd_end: settings.dnd_end || '08:00',
                  });
                }}
              />
            }
          >
            {settings.dnd_enabled && (
              <div className="grid grid-cols-2 gap-3 pt-1">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-tg-muted">
                    {tr('开始时间', 'Start')}
                  </label>
                  <input
                    type="time"
                    value={settings.dnd_start || '22:00'}
                    onChange={(e) =>
                      onPatchSettings({ dnd_start: e.target.value })
                    }
                    className={`${fieldCls} font-mono`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-tg-muted">
                    {tr('结束时间', 'End')}
                  </label>
                  <input
                    type="time"
                    value={settings.dnd_end || '08:00'}
                    onChange={(e) =>
                      onPatchSettings({ dnd_end: e.target.value })
                    }
                    className={`${fieldCls} font-mono`}
                  />
                </div>
              </div>
            )}
          </SettingsRow>
        </SettingsGroup>
      )}

      {/* 外部推送通道统一折叠列表（Bark / Telegram / NTFY / Webhook） */}
      {showPushAndDnd && !IS_LITE_EDITION && (
        <SettingsGroup
          id="settings-notify-channels"
          highlighted={highlightedAnchor === 'settings-notify-channels'}
          title={tr('外部推送通道', 'External Push Channels')}
          footer={tr(
            '点击任意通道行可展开填写密钥与发送测试；更改后点击底部「保存更改」生效。',
            'Click any channel row to configure credentials and run a test; save changes below to apply.'
          )}
        >
          <PushChannelsSection
            settings={settings}
            inputClassName={fieldCls}
            barkMasked={barkMasked}
            tgMasked={tgMasked}
            onPatchSettings={onPatchSettings}
            onError={onError}
          />

          {/* NTFY 推送 */}
          <SettingsDisclosureRow
            icon={<Radio className="w-4 h-4" />}
            title={tr('NTFY 推送', 'NTFY Push')}
            description={tr(
              '支持自托管或 ntfy.sh 开源主题推送',
              'Push via self-hosted NTFY or ntfy.sh topics'
            )}
            badge={
              settings.ntfy_enabled ? (
                <SettingsBadge tone="success">{tr('已启用', 'On')}</SettingsBadge>
              ) : ntfyConfigured ? (
                <SettingsBadge>{tr('已配置', 'Configured')}</SettingsBadge>
              ) : undefined
            }
            open={ntfyOpen}
            onToggleOpen={() => setNtfyOpen((v) => !v)}
            rightSlot={
              <SettingsToggle
                checked={Boolean(settings.ntfy_enabled)}
                ariaLabel={tr('启用 NTFY 推送', 'Enable NTFY push')}
                onChange={(next) => {
                  onPatchSettings({ ntfy_enabled: next });
                  if (next && !ntfyOpen) setNtfyOpen(true);
                }}
              />
            }
          >
            <div className="space-y-3 pl-6">
              {ntfyErr && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400 break-words">
                  {ntfyErr}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted">
                    {tr('Topic URL', 'Topic URL')}
                  </label>
                  <input
                    type="text"
                    value={settings.ntfy_url || ''}
                    onChange={(e) => {
                      if (ntfyErr) setNtfyErr('');
                      onPatchSettings({ ntfy_url: e.target.value });
                    }}
                    placeholder="https://ntfy.example.com/mail-lite"
                    className={`${fieldCls} font-mono`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted">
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
                        ? tr(`已存: ${ntfyMasked}（留空保留）`, `Saved: ${ntfyMasked}`)
                        : tr('留空保留；输入 CLEAR 清空', 'Type CLEAR to remove')
                    }
                    className={`${fieldCls} font-mono`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
                <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                  {tr(
                    '仅推送含验证码 / 验证链接的邮件',
                    'Only push OTP / verification mails'
                  )}
                </span>
                <SettingsToggle
                  checked={Boolean(settings.ntfy_only_otp)}
                  ariaLabel={tr('仅推送验证码邮件', 'OTP emails only')}
                  onChange={(next) => onPatchSettings({ ntfy_only_otp: next })}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {ntfyToast}
                </span>
                <button
                  type="button"
                  disabled={testingNtfy}
                  onClick={handleTestNtfy}
                  className={SETTINGS_BTN_SECONDARY_CLS}
                >
                  {testingNtfy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{tr('发送测试', 'Test NTFY')}</span>
                </button>
              </div>
            </div>
          </SettingsDisclosureRow>

          {/* Webhook 推送 */}
          <SettingsDisclosureRow
            icon={<Webhook className="w-4 h-4" />}
            title={tr('Webhook (HMAC-SHA256)', 'Webhook (HMAC-SHA256)')}
            description={tr(
              '以 JSON 签名事件回调至自定义服务或自动化工作流',
              'Signed JSON event callback to custom endpoints'
            )}
            badge={
              settings.webhook_enabled ? (
                <SettingsBadge tone="success">{tr('已启用', 'On')}</SettingsBadge>
              ) : webhookConfigured ? (
                <SettingsBadge>{tr('已配置', 'Configured')}</SettingsBadge>
              ) : undefined
            }
            open={webhookOpen}
            onToggleOpen={() => setWebhookOpen((v) => !v)}
            rightSlot={
              <SettingsToggle
                checked={Boolean(settings.webhook_enabled)}
                ariaLabel={tr('启用 Webhook 推送', 'Enable Webhook push')}
                onChange={(next) => {
                  onPatchSettings({ webhook_enabled: next });
                  if (next && !webhookOpen) setWebhookOpen(true);
                }}
              />
            }
          >
            <div className="space-y-3 pl-6">
              {webhookErr && (
                <div className="text-[11px] text-rose-600 dark:text-rose-400 break-words">
                  {webhookErr}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted">
                    Endpoint URL
                  </label>
                  <input
                    type="text"
                    value={settings.webhook_url || ''}
                    onChange={(e) => {
                      if (webhookErr) setWebhookErr('');
                      onPatchSettings({ webhook_url: e.target.value });
                    }}
                    placeholder="https://hooks.example.com/mail-lite"
                    className={`${fieldCls} font-mono`}
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-tg-muted">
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
                        ? tr(`已存: ${webhookMasked}（留空保留）`, `Saved: ${webhookMasked}`)
                        : tr('留空保留；输入 CLEAR 清空', 'Type CLEAR to remove')
                    }
                    className={`${fieldCls} font-mono`}
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white/75 dark:bg-tg-panel/70 border border-slate-200/70 dark:border-tg-border">
                <span className="text-[11.5px] text-slate-700 dark:text-tg-text">
                  {tr(
                    '仅推送含验证码 / 验证链接的邮件',
                    'Only push OTP / verification mails'
                  )}
                </span>
                <SettingsToggle
                  checked={Boolean(settings.webhook_only_otp)}
                  ariaLabel={tr('仅推送验证码邮件', 'OTP emails only')}
                  onChange={(next) => onPatchSettings({ webhook_only_otp: next })}
                />
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  {webhookToast}
                </span>
                <button
                  type="button"
                  disabled={testingWebhook}
                  onClick={handleTestWebhook}
                  className={SETTINGS_BTN_SECONDARY_CLS}
                >
                  {testingWebhook ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{tr('发送测试', 'Test Webhook')}</span>
                </button>
              </div>
            </div>
          </SettingsDisclosureRow>
        </SettingsGroup>
      )}

      {/* 局域网与手机扫码配对 */}
      {showPairing && (
        <SettingsGroup
          id="settings-network-pairing"
          highlighted={highlightedAnchor === 'settings-network-pairing'}
          title={tr('局域网与手机配对', 'LAN Access & Mobile Pairing')}
        >
          {isLoopback && (
            <SettingsRow
              icon={<Wifi className="w-4 h-4" />}
              title={tr(
                '允许局域网或 Tailscale 设备访问',
                'Allow LAN & Tailscale Access'
              )}
              description={tr(
                '允许同一 Wi-Fi 或组网下的手机浏览器直接连接本机服务',
                'Allow phones on the same Wi-Fi or Tailscale network to connect'
              )}
              control={
                <SettingsToggle
                  checked={settings.allow_lan}
                  ariaLabel={tr(
                    '允许局域网或 Tailscale 设备访问',
                    'Allow LAN & Tailscale Access'
                  )}
                  onChange={(next) => onPatchSettings({ allow_lan: next })}
                />
              }
            />
          )}

          <SettingsRow
            icon={<QrCode className="w-4 h-4" />}
            title={tr('手机扫码登录（支持 PWA 主屏）', 'Mobile QR Pairing & PWA')}
            description={tr(
              '二维码仅含一次性随机票据（不含明文口令），单次扫描后自动建立 30 天加密会话',
              'One-time ticket QR code (no plaintext PIN) that establishes a 30-day session'
            )}
            control={
              <button
                type="button"
                disabled={pairingLoading}
                onClick={handleCreatePairing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11.5px] font-medium cursor-pointer disabled:opacity-50 shrink-0 mh-pressable"
              >
                {pairingLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <QrCode className="w-3.5 h-3.5" />
                )}
                <span>
                  {pairingData
                    ? tr('刷新二维码', 'Refresh QR')
                    : tr('生成二维码', 'Generate QR')}
                </span>
              </button>
            }
          >
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-tg-muted mb-1">
                    {tr('手机可达的服务地址', 'Reachable Server URL')}
                  </label>
                  {availableBaseUrls.length > 1 ? (
                    <select
                      value={pairingBaseUrl}
                      onChange={(e) => {
                        setHasCustomBaseUrl(true);
                        setPairingBaseUrl(e.target.value);
                      }}
                      className={`${fieldCls} font-mono`}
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
                      placeholder="http://192.168.x.x:18888"
                      className={`${fieldCls} font-mono`}
                    />
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 dark:text-tg-muted mb-1">
                    {tr('扫码后默认视图', 'Default View')}
                  </label>
                  <select
                    value={pairingTarget}
                    onChange={(e) =>
                      setPairingTarget(e.target.value as '/tg' | '/')
                    }
                    className={fieldCls}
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

              {pairingData && (
                <div className="p-3 rounded-xl bg-white dark:bg-tg-panel border border-slate-200/80 dark:border-tg-border flex flex-col sm:flex-row items-center gap-3.5">
                  <img
                    src={`data:image/svg+xml;utf8,${encodeURIComponent(
                      pairingData.qr_svg
                    )}`}
                    alt={tr('手机扫码配对二维码', 'Mobile Pairing QR Code')}
                    className="w-32 h-32 rounded-lg border border-slate-100 bg-white shrink-0"
                  />
                  <div className="space-y-1.5 text-[11px] min-w-0 flex-1">
                    <div className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
                      {tr(
                        `请在 ${pairingLeftSec} 秒内用手机相机扫码`,
                        `Scan with phone camera within ${pairingLeftSec}s`
                      )}
                    </div>
                    <p className="text-slate-500 dark:text-tg-muted leading-relaxed">
                      {tr(
                        '在 iOS Safari 中点击「分享 → 添加到主屏幕」即可像原生应用一样全屏使用。',
                        'In iOS Safari, tap Share → Add to Home Screen for a full-screen app icon.'
                      )}
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        await copyText(pairingData.claim_url);
                        triggerCopiedClaimUrl(true, 1800);
                      }}
                      className="inline-flex items-center gap-1 text-tg-accent dark:text-tg-accent-soft hover:underline cursor-pointer"
                    >
                      {copiedClaimUrl ? (
                        <>
                          <Check className="w-3 h-3" />
                          <span>
                            {tr('已复制一次性登录链接', 'One-time link copied')}
                          </span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>
                            {tr('复制一次性登录链接', 'Copy one-time login link')}
                          </span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {isLoopback && settings.allow_lan && lanUrls.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-500 dark:text-tg-muted">
                    {tr('可用局域网 / Tailscale 地址', 'Local LAN / Tailscale URLs')}
                  </div>
                  <div className="space-y-1">
                    {lanUrls.map((u) => (
                      <div
                        key={u}
                        className="flex items-center justify-between gap-2 bg-white dark:bg-tg-panel px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-tg-border"
                      >
                        <code className="font-mono text-[11px] text-slate-700 dark:text-tg-text truncate">
                          {u}
                        </code>
                        <button
                          type="button"
                          onClick={async () => {
                            await copyText(u);
                            triggerCopiedUrl(u, 1800);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-tg-accent dark:text-tg-muted dark:hover:text-tg-accent-soft cursor-pointer shrink-0"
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
                </div>
              )}
            </div>
          </SettingsRow>

          <SettingsRow
            title={tr('外部反代 / 公网地址（选填）', 'Public / Reverse Proxy URL')}
            description={tr(
              '用于通知点击直达与公网扫码配对',
              'Used for push notification deep links and public QR pairing'
            )}
            control={
              Boolean(nonLoopbackOrigin) &&
              settings.public_url.trim().replace(/\/$/, '') !==
                nonLoopbackOrigin ? (
                <button
                  type="button"
                  onClick={() =>
                    onPatchSettings({ public_url: nonLoopbackOrigin })
                  }
                  className="text-[11px] text-tg-accent dark:text-tg-accent-soft hover:underline cursor-pointer"
                >
                  {tr('填入当前域名', 'Use current origin')}
                </button>
              ) : undefined
            }
          >
            <input
              type="text"
              value={settings.public_url}
              onChange={(e) => onPatchSettings({ public_url: e.target.value })}
              placeholder="https://mail.example.com"
              className={`${fieldCls} font-mono`}
            />
          </SettingsRow>
        </SettingsGroup>
      )}
    </div>
  );
};
