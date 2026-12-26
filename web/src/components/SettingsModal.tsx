import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  X,
  Smartphone,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  ChevronRight,
  Download,
  Loader2,
} from 'lucide-react';
import {
  api,
  type Account,
  type ServiceStatus,
  type SystemSettings,
  type SystemVersionInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useAnimeSlidingPill, useModalPresence } from '../hooks/useAnimeMotion';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { LangSwitchButton, useI18n } from '../i18n';
import {
  runPaperRevealAnimation,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import {
  OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
  isPublicCompatOutlookClientId,
} from '../utils/outlookOAuthState';
import {
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
} from '../utils/updateAvailability';
import { DesktopSettingsCard } from './DesktopSettingsCard';
import { DiagnosticLogModal } from './DiagnosticLogModal';
import { UpdateModal } from './UpdateModal';
import { AppearancePrefsSection } from './settings/AppearancePrefsSection';
import { MobileAndNotifySection } from './settings/MobileAndNotifySection';
import { ProxyRoutingSection } from './settings/ProxyRoutingSection';
import { SecurityAndApiSection } from './settings/SecurityAndApiSection';
import { useTimedValue } from './settings/useTimedValue';

export interface SettingsModalProps {
  open: boolean;
  viewContext?: 'classic' | 'tg';
  accounts?: Account[];
  onAccountsChanged?: () => void;
  onClose: () => void;
}

type SettingsTab = 'general' | 'mobile' | 'security';

const INITIAL_SETTINGS: SystemSettings = {
  global_proxy: '',
  desktop_notify: true,
  notify_sound: true,
  auto_copy_otp: false,
  idle_keepalive_sec: 55,
  allow_lan: false,
  access_pin: '',
  bark_enabled: false,
  bark_url: '',
  bark_only_otp: false,
  bark_auto_copy: true,
  public_url: '',
  auto_pretranslate: false,
  disable_online_translate: false,
  tg_bot_enabled: false,
  tg_bot_token: '',
  tg_chat_id: '',
  tg_only_otp: false,
  api_token: '',
  outlook_client_id: '',
  outlook_tenant: 'common',
  ntfy_enabled: false,
  ntfy_url: '',
  ntfy_only_otp: false,
  ntfy_token: '',
  webhook_enabled: false,
  webhook_url: '',
  webhook_only_otp: false,
  webhook_secret: '',
  dnd_enabled: false,
  dnd_start: '22:00',
  dnd_end: '08:00',
};

function normalizeLoadedSettings(raw: SystemSettings): SystemSettings {
  return {
    ...raw,
    dnd_start: raw.dnd_start || '22:00',
    dnd_end: raw.dnd_end || '08:00',
  };
}

const SettingsTabsBar: React.FC<{
  tabs: Array<{ key: SettingsTab; label: string; icon: React.ReactNode }>;
  activeTab: SettingsTab;
  hasUpdate: boolean;
  isEn: boolean;
  onSelectTab: (tab: SettingsTab) => void;
}> = ({ tabs, activeTab, hasUpdate, isEn, onSelectTab }) => {
  const { containerRef, pillRef } = useAnimeSlidingPill(
    activeTab,
    `${isEn}-${hasUpdate}`
  );

  return (
    <div
      ref={containerRef}
      className="relative grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-tg-input text-xs"
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className="anime-sliding-pill rounded-lg bg-white dark:bg-tg-panel shadow-xs"
      />
      {tabs.map((t) => {
        const active = activeTab === t.key;
        return (
          <button
            key={t.key}
            type="button"
            data-pill-key={t.key}
            onClick={() => onSelectTab(t.key)}
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg font-medium transition-colors cursor-pointer ${
              active
                ? 'text-slate-900 dark:text-white'
                : 'text-slate-500 hover:text-slate-800 dark:text-tg-muted dark:hover:text-white'
            }`}
          >
            {t.icon}
            <span>{t.label}</span>
            {t.key === 'general' && hasUpdate && (
              <span
                aria-hidden="true"
                data-update-dot="1"
                className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
              />
            )}
          </button>
        );
      })}
    </div>
  );
};

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  viewContext,
  accounts,
  onAccountsChanged,
  onClose,
}) => {
  const { isEn, tr } = useI18n();
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [settings, setSettings] = useState<SystemSettings>(INITIAL_SETTINGS);
  const [maskedSecrets, setMaskedSecrets] = useState({
    bark: '',
    tg: '',
    apiToken: '',
    ntfy: '',
    webhook: '',
  });
  const [serverMeta, setServerMeta] = useState({
    dataDir: '',
    lanUrls: [] as string[],
    isLoopback: true,
    requireAuth: false,
    lockedAuthIps: 0,
    platform: 'darwin',
  });
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(null);
  const [systemVersion, setSystemVersion] = useState<SystemVersionInfo | null>(
    null
  );
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [diagExporting, setDiagExporting] = useState(false);
  const [outlookAppOpen, setOutlookAppOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedToast, triggerSavedToast] = useTimedValue(false);
  const [errMsg, setErrMsg] = useState('');

  const tabBodyRef = useRef<HTMLDivElement | null>(null);
  const tabRevealRef = useRef<CancellableMotionHandle | null>(null);
  const prevTabRef = useRef<SettingsTab>(activeTab);
  const wasOpenForTabRef = useRef<boolean>(open);

  useLayoutEffect(() => {
    if (!open || !mounted) {
      wasOpenForTabRef.current = false;
      prevTabRef.current = activeTab;
      return;
    }
    if (!wasOpenForTabRef.current) {
      wasOpenForTabRef.current = true;
      prevTabRef.current = activeTab;
      return;
    }
    if (prevTabRef.current !== activeTab) {
      prevTabRef.current = activeTab;
      tabRevealRef.current?.cancel();
      tabRevealRef.current = runPaperRevealAnimation(
        tabBodyRef.current,
        'settings-tab'
      );
    }
  }, [open, mounted, activeTab]);

  useEffect(() => {
    return () => {
      tabRevealRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!open || updateModalOpen || diagModalOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, updateModalOpen, diagModalOpen, onClose]);

  useEffect(() => {
    if (!open) {
      setDiagModalOpen(false);
      triggerSavedToast(false);
      return;
    }
    let cancelled = false;
    triggerSavedToast(false);
    setErrMsg('');

    api
      .getSettings()
      .then((res) => {
        if (cancelled) return;
        setSettings(normalizeLoadedSettings(res.settings));
        setMaskedSecrets({
          bark: res.bark_url_masked || '',
          tg: res.tg_bot_token_masked || '',
          apiToken: res.api_token_masked || '',
          ntfy: res.ntfy_token_masked || '',
          webhook: res.webhook_secret_masked || '',
        });
        setServerMeta({
          dataDir: res.data_dir,
          lanUrls: res.lan_urls || [],
          isLoopback: res.is_loopback,
          requireAuth: Boolean(res.require_auth),
          lockedAuthIps: res.locked_auth_ips || 0,
          platform: res.platform || 'darwin',
        });
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setErrMsg(e instanceof Error ? e.message : String(e));
        }
      });

    api
      .getServiceStatus()
      .then((status) => {
        if (!cancelled) setServiceStatus(status);
      })
      .catch(() => null);

    api
      .getSystemVersion()
      .then((ver) => {
        if (!cancelled) setSystemVersion(ver);
      })
      .catch(() => null);

    return () => {
      cancelled = true;
    };
  }, [open, triggerSavedToast]);

  const handlePatchSettings = useCallback((patch: Partial<SystemSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleReplaceSettings = useCallback((next: SystemSettings) => {
    setSettings(normalizeLoadedSettings(next));
  }, []);

  if (!mounted) return null;

  const handleExportDiagnostics = async () => {
    if (diagExporting) return;
    setDiagExporting(true);
    setErrMsg('');
    try {
      const bundle = await api.getSystemDiagnosticsLog({ mode: 'recent' });
      if (typeof document === 'undefined') return;
      const blob = new Blob([bundle.content || ''], {
        type: 'text/plain;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = bundle.filename || 'maillite-diagnostics.txt';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e: unknown) {
      setErrMsg(
        e instanceof Error
          ? e.message
          : tr('导出诊断日志失败', 'Failed to export diagnostic logs')
      );
    } finally {
      setDiagExporting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrMsg('');
    try {
      const res = await api.saveSettings(settings);
      setSettings(normalizeLoadedSettings(res.settings));
      setMaskedSecrets((prev) => ({
        bark: res.bark_url_masked !== undefined ? res.bark_url_masked : prev.bark,
        tg:
          res.tg_bot_token_masked !== undefined
            ? res.tg_bot_token_masked
            : prev.tg,
        apiToken:
          res.api_token_masked !== undefined
            ? res.api_token_masked
            : prev.apiToken,
        ntfy:
          res.ntfy_token_masked !== undefined
            ? res.ntfy_token_masked
            : prev.ntfy,
        webhook:
          res.webhook_secret_masked !== undefined
            ? res.webhook_secret_masked
            : prev.webhook,
      }));
      setServerMeta((prev) => ({
        ...prev,
        requireAuth:
          res.require_auth !== undefined ? res.require_auth : prev.requireAuth,
        lockedAuthIps:
          res.locked_auth_ips !== undefined
            ? res.locked_auth_ips
            : prev.lockedAuthIps,
        lanUrls: res.lan_urls ?? prev.lanUrls,
      }));
      triggerSavedToast(true, 1800);
    } catch (e: unknown) {
      setErrMsg(
        e instanceof Error
          ? e.message
          : tr('保存设置失败', 'Failed to save settings')
      );
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white dark:bg-tg-input text-slate-900 dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-faint focus:border-tg-accent outline-none';

  const tabs: Array<{ key: SettingsTab; label: string; icon: React.ReactNode }> =
    [
      {
        key: 'general',
        label: tr('网络与常规', 'General & Network'),
        icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
      },
      {
        key: 'mobile',
        label: IS_LITE_EDITION
          ? tr('手机扫码直连', 'Mobile Pairing')
          : tr('手机与推送', 'Mobile & Push'),
        icon: <Smartphone className="w-3.5 h-3.5" />,
      },
      {
        key: 'security',
        label: tr('安全与 API', 'Security & API'),
        icon: <ShieldCheck className="w-3.5 h-3.5" />,
      },
    ];

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      className="fixed inset-0 z-50 bg-black/45 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 desktop-no-drag"
    >
      <div
        ref={panelRef}
        className="bg-white dark:bg-tg-panel rounded-2xl shadow-xl border border-slate-200 dark:border-tg-elevated w-full max-w-lg overflow-hidden flex flex-col max-h-[90dvh]"
      >
        {/* 顶栏标题 + Full 完整版三栏导航（Lite 纯收件版采用单页直达布局） */}
        <div
          data-anime-stagger
          className="px-5 pt-4 pb-3 border-b border-slate-100 dark:border-tg-border space-y-3 shrink-0"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-tg-text">
              {tr('系统设置', 'Settings')}
            </h3>
            <div className="flex items-center gap-1.5">
              <LangSwitchButton />
              <button
                type="button"
                onClick={onClose}
                title={tr('关闭', 'Close')}
                aria-label={tr('关闭', 'Close')}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer mh-pressable"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {!IS_LITE_EDITION && (
            <SettingsTabsBar
              tabs={tabs}
              activeTab={activeTab}
              hasUpdate={updateState.hasUpdate}
              isEn={isEn}
              onSelectTab={setActiveTab}
            />
          )}
        </div>

        <form
          onSubmit={handleSave}
          className="flex-1 flex flex-col min-h-0 text-xs"
        >
          <div
            ref={tabBodyRef}
            className="flex-1 p-5 overflow-y-auto space-y-5"
          >
            <div
              data-anime-stagger={
                IS_LITE_EDITION || activeTab === 'general' ? '' : undefined
              }
              className={
                IS_LITE_EDITION || activeTab === 'general'
                  ? 'space-y-5'
                  : 'hidden'
              }
            >
              <DesktopSettingsCard />

              <AppearancePrefsSection
                viewContext={viewContext}
                settings={settings}
                onPatchSettings={handlePatchSettings}
              />

              <ProxyRoutingSection
                globalProxy={settings.global_proxy}
                inputClassName={inputCls}
                onChangeGlobalProxy={(nextProxy) =>
                  handlePatchSettings({ global_proxy: nextProxy })
                }
                onError={setErrMsg}
              />

              {/* Outlook / Microsoft OAuth2 全局默认应用（渐进式折叠） */}
              <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  aria-expanded={outlookAppOpen}
                  onClick={() => setOutlookAppOpen((v) => !v)}
                  className="w-full flex items-center justify-between gap-2 text-left cursor-pointer group"
                >
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900 dark:text-slate-100 text-sm">
                    <ChevronRight
                      className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-300 ${
                        outlookAppOpen ? 'rotate-90' : ''
                      }`}
                    />
                    <span>
                      {tr(
                        'Outlook OAuth2 默认应用（选填）',
                        'Outlook OAuth2 Default App (Optional)'
                      )}
                    </span>
                  </span>
                  <span className="text-[11px] font-mono text-slate-500 dark:text-tg-subtle truncate">
                    {isPublicCompatOutlookClientId(settings.outlook_client_id)
                      ? `${tr('Thunderbird 公共兼容', 'Thunderbird Compat')} · ${
                          settings.outlook_tenant || 'common'
                        }`
                      : settings.outlook_client_id?.trim()
                      ? `${settings.outlook_client_id.trim().slice(0, 8)}… · ${
                          settings.outlook_tenant || 'common'
                        }`
                      : tr('未设置（添加 Outlook 时配置或留空）', 'Not set')}
                  </span>
                </button>

                <div
                  data-open={outlookAppOpen ? 'true' : 'false'}
                  className="classic-fold-grid"
                >
                  <div
                    inert={!outlookAppOpen ? true : undefined}
                    className="classic-fold-clip"
                  >
                    <div className="pt-3">
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-tg-canvas/60 border border-slate-200 dark:border-tg-border space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed flex-1 min-w-[200px]">
                            {isPublicCompatOutlookClientId(settings.outlook_client_id)
                              ? tr(
                                  '当前使用 Mozilla Thunderbird 开源公共兼容 Client ID（授权确认页将显示「Mozilla Thunderbird」，数据本地直连微软）；您随时可改填自建 Microsoft Entra ID 应用。',
                                  'Currently using Mozilla Thunderbird’s public Client ID (consent screen displays "Mozilla Thunderbird"; direct local connection to Microsoft). You can switch to your own Entra app anytime.'
                                )
                              : tr(
                                  '全局默认 Microsoft Entra ID Client ID 与租户。无 Azure 目录的个人 Outlook / Hotmail 用户可一键填入 Thunderbird 公共兼容 ID 免注册登录，或填写自建 Entra 应用。',
                                  'Global default Microsoft Entra ID Client ID & Tenant. Personal Outlook / Hotmail users without an Azure directory can fill the Mozilla Thunderbird public Client ID, or enter their own Entra app.'
                                )}
                          </p>
                          {!isPublicCompatOutlookClientId(settings.outlook_client_id) && (
                            <button
                              type="button"
                              onClick={() =>
                                handlePatchSettings({
                                  outlook_client_id: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
                                  outlook_tenant: 'common',
                                })
                              }
                              className="shrink-0 px-2.5 py-1 rounded-lg bg-white hover:bg-blue-50 dark:bg-tg-elevated dark:hover:bg-white/10 border border-slate-200 dark:border-tg-border-strong text-[11px] font-medium text-blue-600 dark:text-blue-400 cursor-pointer mh-pressable"
                            >
                              {tr('填入 Thunderbird 公共兼容 ID', 'Use Thunderbird Public ID')}
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div className="sm:col-span-2">
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-[11px]">
                              Client ID (Application ID)
                            </label>
                            <input
                              type="text"
                              value={settings.outlook_client_id || ''}
                              onChange={(e) =>
                                handlePatchSettings({
                                  outlook_client_id: e.target.value,
                                })
                              }
                              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                              className={`${inputCls} font-mono text-[11px]`}
                            />
                          </div>
                          <div>
                            <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1 text-[11px]">
                              {tr('默认租户 (Tenant)', 'Default Tenant')}
                            </label>
                            <input
                              type="text"
                              value={settings.outlook_tenant ?? 'common'}
                              onChange={(e) =>
                                handlePatchSettings({
                                  outlook_tenant: e.target.value,
                                })
                              }
                              placeholder="common"
                              className={`${inputCls} font-mono text-[11px]`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <MobileAndNotifySection
                part="desktop"
                settings={settings}
                inputClassName={inputCls}
                platform={serverMeta.platform}
                isLoopback={serverMeta.isLoopback}
                dataDir={serverMeta.dataDir}
                lanUrls={serverMeta.lanUrls}
                barkMasked={maskedSecrets.bark}
                tgMasked={maskedSecrets.tg}
                ntfyMasked={maskedSecrets.ntfy}
                webhookMasked={maskedSecrets.webhook}
                serviceStatus={serviceStatus}
                onPatchSettings={handlePatchSettings}
                onReplaceSettings={handleReplaceSettings}
                onLanUrlsChange={(urls) =>
                  setServerMeta((prev) => ({ ...prev, lanUrls: urls }))
                }
                onServiceStatusChange={setServiceStatus}
                onError={setErrMsg}
              />

              {/* 版本信息与手动检查更新 */}
              <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-slate-900 dark:text-tg-text text-sm">
                      {tr('软件版本与检查更新', 'Version & Updates')}
                    </span>
                    {systemVersion && (
                      <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-tg-input text-slate-600 dark:text-tg-muted font-mono text-[11px]">
                        {systemVersion.current_version} ·{' '}
                        {systemVersion.edition === 'lite'
                          ? tr('Lite 纯收件版', 'Lite')
                          : tr('Full 完整版', 'Full')}
                      </span>
                    )}
                    {updateState.hasUpdate && (
                      <span
                        data-update-badge="1"
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/24 dark:text-tg-accent-soft text-[11px] font-semibold tabular-nums"
                      >
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
                        />
                        <span>{updateShortLabel}</span>
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-tg-muted mt-0.5">
                    {IS_LITE_EDITION
                      ? tr(
                          '支持直连 GitHub 官方源检查新版本与手动下载；后端保持零非 IMAP 外联',
                          'Check latest releases directly from GitHub Official & download manually; zero non-IMAP outbound backend calls'
                        )
                      : tr(
                          '支持后台自动更新（默认关闭）与桌面端/服务端 SHA-256 验签升级',
                          'Opt-in background auto-update & SHA-256 verified upgrades'
                        )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setUpdateModalOpen(true)}
                  title={updateHint || tr('检查更新', 'Check for Updates')}
                  className="relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text font-medium cursor-pointer shrink-0 mh-pressable"
                >
                  <Sparkles className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft" />
                  <span>
                    {updateState.hasUpdate
                      ? tr('查看更新', 'View Update')
                      : tr('检查更新', 'Check for Updates')}
                  </span>
                  {updateState.hasUpdate && (
                    <span
                      aria-hidden="true"
                      data-update-dot="1"
                      className="pointer-events-none absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-[1.5px] ring-white dark:ring-tg-panel"
                    />
                  )}
                </button>
              </div>

              {/* 本地诊断日志（低频入口，按需脱敏查看或导出） */}
              <div className="pt-3.5 border-t border-slate-100 dark:border-tg-border flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-tg-text text-sm">
                    {tr('本地诊断日志', 'Local Diagnostic Logs')}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-tg-muted mt-0.5">
                    {tr(
                      '纯本地记录，仅在你主动查看或反馈时脱敏展示，绝不自动上传',
                      'Stored locally only, sanitized on demand, never uploaded automatically'
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setDiagModalOpen(true)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text font-medium text-[11px] cursor-pointer mh-pressable"
                  >
                    <span>{tr('查看日志', 'View Logs')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={diagExporting}
                    onClick={() => void handleExportDiagnostics()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-tg-border-strong bg-white hover:bg-slate-50 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-700 dark:text-tg-text font-medium text-[11px] cursor-pointer disabled:opacity-50 disabled:cursor-default mh-pressable"
                  >
                    {diagExporting ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Download className="w-3 h-3" />
                    )}
                    <span>{tr('导出', 'Export')}</span>
                  </button>
                </div>
              </div>
            </div>

            <div
              data-anime-stagger={
                IS_LITE_EDITION || activeTab === 'mobile' ? '' : undefined
              }
              className={
                IS_LITE_EDITION || activeTab === 'mobile'
                  ? 'space-y-5'
                  : 'hidden'
              }
            >
              <MobileAndNotifySection
                part="mobile"
                settings={settings}
                inputClassName={inputCls}
                platform={serverMeta.platform}
                isLoopback={serverMeta.isLoopback}
                dataDir={serverMeta.dataDir}
                lanUrls={serverMeta.lanUrls}
                barkMasked={maskedSecrets.bark}
                tgMasked={maskedSecrets.tg}
                ntfyMasked={maskedSecrets.ntfy}
                webhookMasked={maskedSecrets.webhook}
                serviceStatus={serviceStatus}
                onPatchSettings={handlePatchSettings}
                onReplaceSettings={handleReplaceSettings}
                onLanUrlsChange={(urls) =>
                  setServerMeta((prev) => ({ ...prev, lanUrls: urls }))
                }
                onServiceStatusChange={setServiceStatus}
                onError={setErrMsg}
              />
            </div>

            <div
              data-anime-stagger={
                IS_LITE_EDITION || activeTab === 'security' ? '' : undefined
              }
              className={
                IS_LITE_EDITION || activeTab === 'security'
                  ? 'space-y-5'
                  : 'hidden'
              }
            >
              <SecurityAndApiSection
                settings={settings}
                inputClassName={inputCls}
                isLoopback={serverMeta.isLoopback}
                requireAuth={serverMeta.requireAuth}
                lockedAuthIps={serverMeta.lockedAuthIps}
                apiTokenMasked={maskedSecrets.apiToken}
                accounts={accounts}
                onAccountsChanged={onAccountsChanged}
                onPatchSettings={handlePatchSettings}
                onLockedAuthIpsChange={(count) =>
                  setServerMeta((prev) => ({ ...prev, lockedAuthIps: count }))
                }
                onApiTokenMaskedChange={(masked) =>
                  setMaskedSecrets((prev) => ({ ...prev, apiToken: masked }))
                }
                onError={setErrMsg}
              />
            </div>

            {errMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
                {errMsg}
              </div>
            )}
          </div>

          <div
            data-anime-stagger
            className="px-5 py-3.5 border-t border-slate-100 dark:border-tg-border flex items-center justify-between gap-2 shrink-0 bg-slate-50/90 dark:bg-tg-canvas-deep"
          >
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              title={updateHint || tr('检查更新', 'Check Updates')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium cursor-pointer mh-pressable ${
                updateState.hasUpdate
                  ? 'text-tg-accent-ink bg-tg-accent/10 hover:bg-tg-accent/16 dark:text-tg-accent-soft dark:bg-tg-accent/18 dark:hover:bg-tg-accent/26'
                  : 'text-slate-500 hover:text-slate-800 hover:bg-slate-200/70 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover'
              }`}
            >
              {updateState.hasUpdate ? (
                <span
                  aria-hidden="true"
                  data-update-dot="1"
                  className="w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
                />
              ) : (
                <RefreshCw className="w-3 h-3" />
              )}
              <span>
                {updateState.hasUpdate
                  ? updateHint
                  : systemVersion?.current_version
                  ? `${systemVersion.current_version} · ${tr('检查更新', 'Check Updates')}`
                  : tr('检查更新', 'Check Updates')}
              </span>
            </button>

            <div className="flex items-center gap-2">
              {savedToast && (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium mr-2">
                  {tr('✓ 配置已保存并生效', '✓ Settings saved & applied')}
                </span>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-tg-border-strong text-slate-600 dark:text-tg-text hover:bg-slate-100 dark:hover:bg-tg-hover cursor-pointer mh-pressable"
              >
                {tr('关闭', 'Close')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className={`px-4 py-2 rounded-lg text-white font-medium cursor-pointer mh-pressable ${
                  IS_LITE_EDITION
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-tg-accent hover:bg-tg-accent-hover'
                }`}
              >
                {saving
                  ? tr('保存中...', 'Saving...')
                  : tr('保存配置', 'Save Settings')}
              </button>
            </div>
          </div>
        </form>
      </div>

      <UpdateModal
        open={updateModalOpen}
        initialVersionInfo={systemVersion}
        onClose={() => setUpdateModalOpen(false)}
      />
      <DiagnosticLogModal
        open={diagModalOpen}
        mode="viewer"
        onClose={() => setDiagModalOpen(false)}
      />
    </div>
  );
};
