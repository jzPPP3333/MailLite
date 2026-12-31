import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Bell,
  Check,
  Download,
  FileText,
  FolderOpen,
  Globe,
  Info,
  KeyRound,
  Languages,
  Loader2,
  Monitor,
  Moon,
  Palette,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  X,
} from 'lucide-react';
import {
  api,
  type Account,
  type ServiceStatus,
  type SystemSettings,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence } from '../hooks/useAnimeMotion';
import {
  setAutoCheckUpdates,
  useAutoCheckUpdates,
  useUpdateAvailability,
} from '../hooks/useUpdateAvailability';
import { useI18n } from '../i18n';
import { downloadOrSaveTextFile, useIsHostApp } from '../platform/bridge';
import { useTheme, type ThemeMode } from '../theme';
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
import { AppearancePrefsSection } from './settings/AppearancePrefsSection';
import { MobileAndNotifySection } from './settings/MobileAndNotifySection';
import { ProxyRoutingSection } from './settings/ProxyRoutingSection';
import { SecurityAndApiSection } from './settings/SecurityAndApiSection';
import {
  SETTINGS_BTN_SECONDARY_CLS,
  SETTINGS_INPUT_CLS,
  SettingsBadge,
  SettingsDisclosureRow,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsToggle,
} from './settings/SettingsUI';

const LazyDiagnosticLogModal = React.lazy(() =>
  import('./DiagnosticLogModal').then((m) => ({ default: m.DiagnosticLogModal }))
);
const LazyUpdateModal = React.lazy(() =>
  import('./UpdateModal').then((m) => ({ default: m.UpdateModal }))
);
import {
  SETTINGS_NAV_ITEMS,
  filterSettingsSearch,
  type SettingsSectionId,
} from './settings/settingsCatalog';
import { useTimedValue } from './settings/useTimedValue';

export interface SettingsModalProps {
  open: boolean;
  viewContext?: 'classic' | 'tg';
  accounts?: Account[];
  onAccountsChanged?: () => void;
  onSwitchView?: (target: 'tg' | 'classic') => void;
  onClose: () => void;
}

const LAST_SECTION_KEY = 'mh_settings_last_section';

function formatAppVersionTag(): string {
  const raw =
    typeof __MAILLITE_APP_VERSION__ === 'string'
      ? __MAILLITE_APP_VERSION__.trim()
      : '';
  if (!raw || raw === 'v0.0.0' || raw === '0.0.0') return '';
  return /^[vV]/.test(raw) ? `v${raw.slice(1)}` : `v${raw}`;
}

const APP_VERSION_TAG = formatAppVersionTag();

const INITIAL_SETTINGS: SystemSettings = {
  global_proxy: '',
  desktop_notify: true,
  notify_sound: true,
  auto_copy_otp: false,
  ...(IS_LITE_EDITION ? { clipboard_clear_sec: 60 } : {}),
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

function readRememberedSection(): SettingsSectionId {
  try {
    const saved = sessionStorage.getItem(LAST_SECTION_KEY);
    if (
      saved === 'general' ||
      saved === 'appearance' ||
      saved === 'notifications' ||
      saved === 'network' ||
      saved === 'security' ||
      saved === 'about'
    ) {
      return saved;
    }
  } catch {
    // ignore
  }
  return 'general';
}

function renderSectionIcon(id: SettingsSectionId): React.ReactNode {
  const cls = 'w-4 h-4 shrink-0';
  switch (id) {
    case 'general':
      return <SlidersHorizontal className={cls} />;
    case 'appearance':
      return <Palette className={cls} />;
    case 'notifications':
      return <Bell className={cls} />;
    case 'network':
      return <Globe className={cls} />;
    case 'security':
      return <ShieldCheck className={cls} />;
    case 'about':
      return <Info className={cls} />;
  }
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  viewContext,
  accounts,
  onAccountsChanged,
  onSwitchView,
  onClose,
}) => {
  const { lang, setLang, tr } = useI18n();
  const { themeMode, setThemeMode } = useTheme();
  const isHost = useIsHostApp();
  const { mounted, backdropRef, panelRef } = useModalPresence(open);
  const autoCheckUpdates = useAutoCheckUpdates();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);

  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    readRememberedSection
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedAnchor, setHighlightedAnchor] = useState('');
  const [pendingScrollAnchor, setPendingScrollAnchor] = useState('');

  const [settings, setSettings] = useState<SystemSettings>(INITIAL_SETTINGS);
  const [savedSnapshot, setSavedSnapshot] =
    useState<SystemSettings>(INITIAL_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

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
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [diagExporting, setDiagExporting] = useState(false);
  const [outlookAppOpen, setOutlookAppOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedToast, triggerSavedToast] = useTimedValue(false);
  const [errMsg, setErrMsg] = useState('');

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const mobileNavRef = useRef<HTMLDivElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const contentBodyRef = useRef<HTMLDivElement | null>(null);
  const tabRevealRef = useRef<CancellableMotionHandle | null>(null);
  const prevSectionRef = useRef<SettingsSectionId>(activeSection);
  const wasOpenRef = useRef<boolean>(open);
  const highlightTimerRef = useRef<number | null>(null);

  const isDirty = useMemo(() => {
    if (!settingsLoaded) return false;
    return JSON.stringify(settings) !== JSON.stringify(savedSnapshot);
  }, [settings, savedSnapshot, settingsLoaded]);

  const searchResults = useMemo(
    () =>
      filterSettingsSearch(searchQuery, {
        isHost,
        hasDesktopAutostart: Boolean(
          serverMeta.isLoopback && serviceStatus?.supported
        ),
        hasDesktopNotify: serverMeta.platform === 'darwin',
      }),
    [
      searchQuery,
      isHost,
      serverMeta.isLoopback,
      serverMeta.platform,
      serviceStatus?.supported,
    ]
  );

  const selectSection = useCallback((next: SettingsSectionId) => {
    setActiveSection(next);
    setSearchQuery('');
    try {
      sessionStorage.setItem(LAST_SECTION_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const jumpToSearchHit = useCallback(
    (section: SettingsSectionId, anchorId: string) => {
      setActiveSection(section);
      setSearchQuery('');
      setPendingScrollAnchor(anchorId);
      setHighlightedAnchor(anchorId);
      try {
        sessionStorage.setItem(LAST_SECTION_KEY, section);
      } catch {
        // ignore
      }
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        setHighlightedAnchor('');
        highlightTimerRef.current = null;
      }, 1800);
    },
    []
  );

  useEffect(() => {
    return () => {
      tabRevealRef.current?.cancel();
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  useLayoutEffect(() => {
    if (!open || !mounted) {
      wasOpenRef.current = false;
      prevSectionRef.current = activeSection;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      prevSectionRef.current = activeSection;
      return;
    }
    if (prevSectionRef.current !== activeSection) {
      prevSectionRef.current = activeSection;
      if (!pendingScrollAnchor && contentScrollRef.current) {
        contentScrollRef.current.scrollTop = 0;
      }
      tabRevealRef.current?.cancel();
      tabRevealRef.current = runPaperRevealAnimation(
        contentBodyRef.current,
        'settings-tab'
      );
    }
  }, [open, mounted, activeSection, pendingScrollAnchor]);

  useEffect(() => {
    if (!open || !mounted) return;
    const container = mobileNavRef.current;
    if (!container) return;
    const activeBtn = container.querySelector<HTMLElement>(
      `[data-mobile-nav="${activeSection}"]`
    );
    activeBtn?.scrollIntoView({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [activeSection, open, mounted]);

  useEffect(() => {
    if (!pendingScrollAnchor || !open || !mounted) return;
    const raf = window.requestAnimationFrame(() => {
      const target = document.getElementById(pendingScrollAnchor);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      setPendingScrollAnchor('');
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pendingScrollAnchor, activeSection, open, mounted]);

  const performSave = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setErrMsg('');
    try {
      const res = await api.saveSettings(settings);
      const normalized = normalizeLoadedSettings(res.settings);
      setSettings(normalized);
      setSavedSnapshot(normalized);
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
      triggerSavedToast(true, 2200);
    } catch (e: unknown) {
      setErrMsg(
        e instanceof Error
          ? e.message
          : tr('保存设置失败', 'Failed to save settings')
      );
    } finally {
      setSaving(false);
    }
  }, [saving, settings, tr, triggerSavedToast]);

  useEffect(() => {
    if (!open || updateModalOpen || diagModalOpen) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'f') {
        ev.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 's') {
        if (isDirty) {
          ev.preventDefault();
          void performSave();
        }
        return;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        if (searchQuery.trim()) {
          setSearchQuery('');
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    open,
    updateModalOpen,
    diagModalOpen,
    isDirty,
    searchQuery,
    performSave,
    onClose,
  ]);

  useEffect(() => {
    if (!open) {
      setDiagModalOpen(false);
      setSearchQuery('');
      setHighlightedAnchor('');
      triggerSavedToast(false);
      return;
    }
    let cancelled = false;
    triggerSavedToast(false);
    setErrMsg('');
    setSettingsLoaded(false);

    api
      .getSettings()
      .then((res) => {
        if (cancelled) return;
        const normalized = normalizeLoadedSettings(res.settings);
        setSettings(normalized);
        setSavedSnapshot(normalized);
        setSettingsLoaded(true);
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

    return () => {
      cancelled = true;
    };
  }, [open, triggerSavedToast]);

  const handlePatchSettings = useCallback((patch: Partial<SystemSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleSyncPersistedPatch = useCallback(
    (patch: Partial<SystemSettings>) => {
      setSettings((prev) => ({ ...prev, ...patch }));
      setSavedSnapshot((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const handleReplaceSettings = useCallback((next: SystemSettings) => {
    const normalized = normalizeLoadedSettings(next);
    setSettings(normalized);
    setSavedSnapshot(normalized);
  }, []);

  if (!mounted) return null;

  const handleExportDiagnostics = async () => {
    if (diagExporting) return;
    setDiagExporting(true);
    setErrMsg('');
    try {
      const bundle = await api.getSystemDiagnosticsLog({ mode: 'recent' });
      const res = await downloadOrSaveTextFile(
        bundle.filename || 'maillite-diagnostics.txt',
        bundle.content || '',
        'text/plain;charset=utf-8'
      );
      if (!res.ok && !res.cancelled) {
        setErrMsg(
          res.error ||
            tr('导出诊断日志失败', 'Failed to export diagnostic logs')
        );
      }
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

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performSave();
  };

  const activeNavMeta =
    SETTINGS_NAV_ITEMS.find((item) => item.id === activeSection) ||
    SETTINGS_NAV_ITEMS[0];

  const isSearching = searchQuery.trim().length > 0;
  const prefItems = SETTINGS_NAV_ITEMS.filter((i) => i.cluster === 'prefs');
  const systemItems = SETTINGS_NAV_ITEMS.filter((i) => i.cluster === 'system');

  const outlookSummary = isPublicCompatOutlookClientId(settings.outlook_client_id)
    ? tr('Thunderbird 兼容', 'Thunderbird Compat')
    : settings.outlook_client_id?.trim()
    ? `${settings.outlook_client_id.trim().slice(0, 8)}…`
    : tr('未设置', 'Not set');

  const renderNavButton = (item: (typeof SETTINGS_NAV_ITEMS)[number]) => {
    const active = !isSearching && activeSection === item.id;
    return (
      <button
        key={item.id}
        type="button"
        data-settings-nav={item.id}
        aria-current={active ? 'page' : undefined}
        onClick={() => selectSection(item.id)}
        className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[12.5px] font-medium transition-colors cursor-pointer select-none ${
          active
            ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs ring-1 ring-black/[0.06] dark:ring-white/[0.08]'
            : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/55 dark:text-tg-muted dark:hover:text-white dark:hover:bg-white/[0.05]'
        }`}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <span
            className={
              active
                ? 'text-tg-accent dark:text-tg-accent-soft'
                : 'text-slate-400 dark:text-tg-faint'
            }
          >
            {renderSectionIcon(item.id)}
          </span>
          <span className="truncate">{tr(item.labelZh, item.labelEn)}</span>
        </span>
        {item.id === 'about' && updateState.hasUpdate && (
          <span
            aria-hidden="true"
            data-update-dot="1"
            className="w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
          />
        )}
      </button>
    );
  };

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      aria-label={tr('系统设置', 'Settings')}
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDirty) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-black/45 dark:bg-black/65 backdrop-blur-xs flex items-center justify-center p-2.5 sm:p-4 desktop-no-drag"
    >
      <div
        ref={panelRef}
        className="bg-white dark:bg-tg-panel rounded-2xl shadow-2xl border border-slate-200/90 dark:border-tg-elevated w-full max-w-[820px] h-[min(660px,88dvh)] overflow-hidden flex flex-col sm:flex-row"
      >
        {/* 桌面端左侧导航轨 */}
        <aside className="hidden sm:flex sm:w-[214px] shrink-0 flex-col bg-slate-50/95 dark:bg-tg-canvas-deep border-r border-slate-200/80 dark:border-tg-border">
          <div className="px-4 pt-4 pb-3 space-y-3 shrink-0">
            <h3 className="text-[14px] font-semibold text-slate-900 dark:text-tg-text tracking-tight px-1">
              {tr('系统设置', 'Settings')}
            </h3>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 dark:text-tg-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr('搜索设置…', 'Search…')}
                aria-label={tr('搜索设置', 'Search settings')}
                className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-white/90 dark:bg-tg-input border border-slate-200/80 dark:border-tg-border-strong text-[12px] text-slate-800 dark:text-tg-text placeholder:text-slate-400 dark:placeholder:text-tg-faint focus:border-tg-accent dark:focus:border-tg-accent-soft outline-none transition-colors"
              />
              {searchQuery ? (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label={tr('清空搜索', 'Clear search')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              ) : (
                <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono text-slate-400 dark:text-tg-faint">
                  ⌘F
                </span>
              )}
            </div>
          </div>

          <nav
            aria-label={tr('设置分类', 'Settings sections')}
            className="flex-1 overflow-y-auto px-3 pb-3 space-y-4"
          >
            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[10.5px] font-semibold text-slate-400 dark:text-tg-faint tracking-wide">
                {tr('偏好', 'Preferences')}
              </div>
              {prefItems.map(renderNavButton)}
            </div>

            <div className="space-y-0.5">
              <div className="px-2.5 pb-1 text-[10.5px] font-semibold text-slate-400 dark:text-tg-faint tracking-wide">
                {tr('连接与安全', 'System')}
              </div>
              {systemItems.map(renderNavButton)}
            </div>
          </nav>

          <div className="px-4 py-2.5 border-t border-slate-200/70 dark:border-tg-border flex items-center justify-between text-[11px] text-slate-400 dark:text-tg-faint shrink-0">
            <span className="font-mono tabular-nums truncate">
              {APP_VERSION_TAG ? `MailLite ${APP_VERSION_TAG}` : 'MailLite'}
            </span>
            {updateState.hasUpdate && (
              <button
                type="button"
                onClick={() => selectSection('about')}
                className="text-[10.5px] font-medium text-tg-accent dark:text-tg-accent-soft hover:underline cursor-pointer"
              >
                {tr('有新版本', 'Update')}
              </button>
            )}
          </div>
        </aside>

        {/* 移动端 / 窄屏顶部导航 */}
        <div className="sm:hidden px-4 pt-3.5 pb-2.5 border-b border-slate-200/80 dark:border-tg-border bg-slate-50/90 dark:bg-tg-canvas-deep space-y-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-semibold text-slate-900 dark:text-tg-text">
              {tr('系统设置', 'Settings')}
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label={tr('关闭', 'Close')}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-tg-faint absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={tr('搜索设置…', 'Search settings…')}
              className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-white dark:bg-tg-input border border-slate-200 dark:border-tg-border-strong text-xs text-slate-800 dark:text-tg-text outline-none focus:border-tg-accent"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div
            ref={mobileNavRef}
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar"
          >
            {SETTINGS_NAV_ITEMS.map((item) => {
              const active = !isSearching && activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-mobile-nav={item.id}
                  onClick={() => selectSection(item.id)}
                  className={`shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-tg-elevated text-slate-900 dark:text-white shadow-2xs ring-1 ring-black/[0.06] dark:ring-white/[0.1]'
                      : 'text-slate-600 dark:text-tg-muted'
                  }`}
                >
                  <span>{tr(item.labelZh, item.labelEn)}</span>
                  {item.id === 'about' && updateState.hasUpdate && (
                    <span className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft" />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* 右侧主内容区 + 智能保存底栏 */}
        <form
          onSubmit={handleFormSubmit}
          className="flex-1 min-w-0 min-h-0 flex flex-col bg-white dark:bg-tg-panel text-xs"
        >
          {/* 桌面端内容区顶栏 */}
          <div className="hidden sm:flex items-center justify-between gap-4 px-6 py-3.5 border-b border-slate-100 dark:border-tg-border shrink-0">
            <div className="min-w-0">
              <h4 className="text-[15px] font-semibold text-slate-900 dark:text-tg-text leading-snug">
                {isSearching
                  ? tr('搜索结果', 'Search Results')
                  : tr(activeNavMeta.labelZh, activeNavMeta.labelEn)}
              </h4>
              <p className="text-[11.5px] text-slate-500 dark:text-tg-muted truncate mt-0.5">
                {isSearching
                  ? tr(
                      `找到 ${searchResults.length} 项匹配设置`,
                      `${searchResults.length} matching setting(s)`
                    )
                  : tr(activeNavMeta.descZh, activeNavMeta.descEn)}
              </p>
            </div>
            <button
              type="button"
              onClick={onClose}
              title={tr('关闭 (Esc)', 'Close (Esc)')}
              aria-label={tr('关闭', 'Close')}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:text-tg-muted dark:hover:text-white dark:hover:bg-tg-hover cursor-pointer shrink-0 mh-pressable"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* 滚动内容容器 */}
          <div
            ref={contentScrollRef}
            className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4"
          >
            <div ref={contentBodyRef} className="space-y-4">
              {errMsg && (
                <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/45 border border-rose-200/80 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-[11.5px]">
                  {errMsg}
                </div>
              )}

              {isSearching ? (
                searchResults.length === 0 ? (
                  <div className="py-14 text-center space-y-1.5">
                    <div className="text-sm font-medium text-slate-600 dark:text-tg-text">
                      {tr('未找到匹配的设置项', 'No matching settings found')}
                    </div>
                    <p className="text-[11.5px] text-slate-400 dark:text-tg-muted">
                      {tr(
                        '试试输入「代理」「壁纸」「Bark」「2FA」「备份」「日志」等关键词',
                        'Try keywords like proxy, wallpaper, bark, 2fa, backup, or logs'
                      )}
                    </p>
                  </div>
                ) : (
                  <SettingsGroup title={tr('点击直达设置位置', 'Jump to Setting')}>
                    {searchResults.map((hit) => {
                      const navMeta = SETTINGS_NAV_ITEMS.find(
                        (n) => n.id === hit.section
                      );
                      return (
                        <button
                          key={hit.id}
                          type="button"
                          onClick={() =>
                            jumpToSearchHit(hit.section, hit.anchorId)
                          }
                          className="w-full px-3.5 py-3 flex items-center justify-between gap-3 text-left hover:bg-white/90 dark:hover:bg-tg-elevated/60 transition-colors cursor-pointer"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-[12.5px] font-medium text-slate-800 dark:text-tg-text">
                              {tr(hit.titleZh, hit.titleEn)}
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-tg-muted mt-0.5 truncate">
                              {tr(hit.descZh, hit.descEn)}
                            </div>
                          </div>
                          {navMeta && (
                            <SettingsBadge>
                              {tr(navMeta.labelZh, navMeta.labelEn)}
                            </SettingsBadge>
                          )}
                        </button>
                      );
                    })}
                  </SettingsGroup>
                )
              ) : (
                <>
                  {/* 1. 常规 */}
                  {activeSection === 'general' && (
                    <div className="space-y-4">
                      <SettingsGroup
                        id="settings-general-basics"
                        highlighted={
                          highlightedAnchor === 'settings-general-basics'
                        }
                        title={tr('基础偏好', 'Basics')}
                      >
                        <SettingsRow
                          icon={<Languages className="w-4 h-4" />}
                          title={tr('界面语言', 'Interface Language')}
                          description={tr(
                            '立即切换菜单、设置与提示文案语言',
                            'Switch interface language immediately'
                          )}
                          control={
                            <SettingsSegmented
                              size="xs"
                              value={lang}
                              onChange={setLang}
                              options={[
                                { value: 'zh', label: '简体中文' },
                                { value: 'en', label: 'English' },
                              ]}
                            />
                          }
                        />

                        <SettingsRow
                          icon={
                            themeMode === 'dark' ? (
                              <Moon className="w-4 h-4" />
                            ) : themeMode === 'light' ? (
                              <Sun className="w-4 h-4" />
                            ) : (
                              <Monitor className="w-4 h-4" />
                            )
                          }
                          title={tr('颜色主题', 'Color Theme')}
                          description={tr(
                            '跟随系统明暗变化，或固定为浅色 / 深色界面',
                            'Match system appearance or pick Light / Dark'
                          )}
                          control={
                            <SettingsSegmented<ThemeMode>
                              size="xs"
                              value={themeMode}
                              onChange={setThemeMode}
                              options={[
                                { value: 'system', label: tr('系统', 'Auto') },
                                { value: 'light', label: tr('浅色', 'Light') },
                                { value: 'dark', label: tr('深色', 'Dark') },
                              ]}
                            />
                          }
                        />
                      </SettingsGroup>

                      <DesktopSettingsCard
                        section="general"
                        highlightedAnchor={highlightedAnchor}
                      />

                      <MobileAndNotifySection
                        part="autostart"
                        settings={settings}
                        inputClassName={SETTINGS_INPUT_CLS}
                        platform={serverMeta.platform}
                        isLoopback={serverMeta.isLoopback}
                        dataDir={serverMeta.dataDir}
                        lanUrls={serverMeta.lanUrls}
                        barkMasked={maskedSecrets.bark}
                        tgMasked={maskedSecrets.tg}
                        ntfyMasked={maskedSecrets.ntfy}
                        webhookMasked={maskedSecrets.webhook}
                        serviceStatus={serviceStatus}
                        highlightedAnchor={highlightedAnchor}
                        onPatchSettings={handlePatchSettings}
                        onReplaceSettings={handleReplaceSettings}
                        onLanUrlsChange={(urls) =>
                          setServerMeta((prev) => ({ ...prev, lanUrls: urls }))
                        }
                        onServiceStatusChange={setServiceStatus}
                        onError={setErrMsg}
                      />

                      <AppearancePrefsSection
                        section="general-mail"
                        viewContext={viewContext}
                        settings={settings}
                        highlightedAnchor={highlightedAnchor}
                        onPatchSettings={handlePatchSettings}
                        onSwitchView={IS_LITE_EDITION ? onSwitchView : undefined}
                      />
                    </div>
                  )}

                  {/* 2. 外观 */}
                  {activeSection === 'appearance' && (
                    <AppearancePrefsSection
                      section="appearance"
                      viewContext={viewContext}
                      settings={settings}
                      highlightedAnchor={highlightedAnchor}
                      onPatchSettings={handlePatchSettings}
                      onSwitchView={IS_LITE_EDITION ? onSwitchView : undefined}
                    />
                  )}

                  {/* 3. 通知与推送 */}
                  {activeSection === 'notifications' && (
                    <MobileAndNotifySection
                      part="notifications"
                      settings={settings}
                      inputClassName={SETTINGS_INPUT_CLS}
                      platform={serverMeta.platform}
                      isLoopback={serverMeta.isLoopback}
                      dataDir={serverMeta.dataDir}
                      lanUrls={serverMeta.lanUrls}
                      barkMasked={maskedSecrets.bark}
                      tgMasked={maskedSecrets.tg}
                      ntfyMasked={maskedSecrets.ntfy}
                      webhookMasked={maskedSecrets.webhook}
                      serviceStatus={serviceStatus}
                      highlightedAnchor={highlightedAnchor}
                      onPatchSettings={handlePatchSettings}
                      onReplaceSettings={handleReplaceSettings}
                      onLanUrlsChange={(urls) =>
                        setServerMeta((prev) => ({ ...prev, lanUrls: urls }))
                      }
                      onServiceStatusChange={setServiceStatus}
                      onError={setErrMsg}
                    />
                  )}

                  {/* 4. 网络与配对 */}
                  {activeSection === 'network' && (
                    <div className="space-y-5">
                      <ProxyRoutingSection
                        globalProxy={settings.global_proxy}
                        inputClassName={SETTINGS_INPUT_CLS}
                        highlighted={
                          highlightedAnchor === 'settings-network-proxy'
                        }
                        onChangeGlobalProxy={(nextProxy) =>
                          handlePatchSettings({ global_proxy: nextProxy })
                        }
                        onError={setErrMsg}
                      />

                      <MobileAndNotifySection
                        part="pairing"
                        settings={settings}
                        inputClassName={SETTINGS_INPUT_CLS}
                        platform={serverMeta.platform}
                        isLoopback={serverMeta.isLoopback}
                        dataDir={serverMeta.dataDir}
                        lanUrls={serverMeta.lanUrls}
                        barkMasked={maskedSecrets.bark}
                        tgMasked={maskedSecrets.tg}
                        ntfyMasked={maskedSecrets.ntfy}
                        webhookMasked={maskedSecrets.webhook}
                        serviceStatus={serviceStatus}
                        highlightedAnchor={highlightedAnchor}
                        onPatchSettings={handlePatchSettings}
                        onReplaceSettings={handleReplaceSettings}
                        onLanUrlsChange={(urls) =>
                          setServerMeta((prev) => ({ ...prev, lanUrls: urls }))
                        }
                        onServiceStatusChange={setServiceStatus}
                        onError={setErrMsg}
                      />

                      <DesktopSettingsCard
                        section="connection"
                        highlightedAnchor={highlightedAnchor}
                      />

                      <SettingsGroup
                        id="settings-network-outlook"
                        highlighted={
                          highlightedAnchor === 'settings-network-outlook'
                        }
                        title={tr('高级集成', 'Advanced')}
                      >
                        <SettingsDisclosureRow
                          icon={<KeyRound className="w-4 h-4" />}
                          title={tr(
                            'Outlook OAuth2 默认应用',
                            'Outlook OAuth2 Default App'
                          )}
                          description={tr(
                            '添加 Outlook / Hotmail 邮箱时使用的默认 Microsoft Entra 应用 ID',
                            'Default Microsoft Entra app used when adding Outlook / Hotmail accounts'
                          )}
                          summary={outlookSummary}
                          open={outlookAppOpen}
                          onToggleOpen={() => setOutlookAppOpen((v) => !v)}
                        >
                          <div className="space-y-3 pl-6">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <p className="text-[11px] text-slate-500 dark:text-tg-muted leading-relaxed flex-1 min-w-[200px]">
                                {isPublicCompatOutlookClientId(
                                  settings.outlook_client_id
                                )
                                  ? tr(
                                      '当前使用 Mozilla Thunderbird 开源公共兼容 Client ID（授权页显示「Mozilla Thunderbird」，数据本地直连微软），也可随时改填自建 Entra 应用。',
                                      'Using Mozilla Thunderbird public Client ID (direct local connection to Microsoft). You can switch to your own Entra app anytime.'
                                    )
                                  : tr(
                                      '无 Azure 目录的个人 Outlook / Hotmail 用户可一键填入 Thunderbird 公共兼容 ID 免注册登录，或填写自建 Entra 应用。',
                                      'Personal Outlook / Hotmail users can fill Mozilla Thunderbird public Client ID or use their own Entra app.'
                                    )}
                              </p>
                              {!isPublicCompatOutlookClientId(
                                settings.outlook_client_id
                              ) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    handlePatchSettings({
                                      outlook_client_id:
                                        OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
                                      outlook_tenant: 'common',
                                    })
                                  }
                                  className={SETTINGS_BTN_SECONDARY_CLS}
                                >
                                  {tr(
                                    '使用 Thunderbird 兼容 ID',
                                    'Use Thunderbird ID'
                                  )}
                                </button>
                              )}
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                              <div className="sm:col-span-2">
                                <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1 text-[11px]">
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
                                  className={`${SETTINGS_INPUT_CLS} font-mono text-[11px]`}
                                />
                              </div>
                              <div>
                                <label className="block font-medium text-slate-600 dark:text-tg-muted mb-1 text-[11px]">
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
                                  className={`${SETTINGS_INPUT_CLS} font-mono text-[11px]`}
                                />
                              </div>
                            </div>
                          </div>
                        </SettingsDisclosureRow>
                      </SettingsGroup>
                    </div>
                  )}

                  {/* 5. 安全与隐私 */}
                  {activeSection === 'security' && (
                    <SecurityAndApiSection
                      settings={settings}
                      inputClassName={SETTINGS_INPUT_CLS}
                      isLoopback={serverMeta.isLoopback}
                      requireAuth={serverMeta.requireAuth}
                      lockedAuthIps={serverMeta.lockedAuthIps}
                      apiTokenMasked={maskedSecrets.apiToken}
                      accounts={accounts}
                      highlightedAnchor={highlightedAnchor}
                      onAccountsChanged={onAccountsChanged}
                      onPatchSettings={handlePatchSettings}
                      onSyncPersistedSettings={handleSyncPersistedPatch}
                      onLockedAuthIpsChange={(count) =>
                        setServerMeta((prev) => ({
                          ...prev,
                          lockedAuthIps: count,
                        }))
                      }
                      onApiTokenMaskedChange={(masked) =>
                        setMaskedSecrets((prev) => ({
                          ...prev,
                          apiToken: masked,
                        }))
                      }
                      onError={setErrMsg}
                    />
                  )}

                  {/* 6. 关于与诊断 */}
                  {activeSection === 'about' && (
                    <div className="space-y-5">
                      <SettingsGroup
                        id="settings-about-version"
                        highlighted={
                          highlightedAnchor === 'settings-about-version'
                        }
                        title={tr('版本与更新', 'Version & Updates')}
                      >
                        <SettingsRow
                          icon={<Sparkles className="w-4 h-4" />}
                          title={
                            <span className="inline-flex items-center gap-2">
                              <span>MailLite</span>
                              {APP_VERSION_TAG && (
                                <span className="font-mono text-[11.5px] text-slate-500 dark:text-tg-muted">
                                  {APP_VERSION_TAG}
                                </span>
                              )}
                            </span>
                          }
                          badge={
                            updateState.hasUpdate ? (
                              <span
                                data-update-badge="1"
                                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-accent/24 dark:text-tg-accent-soft text-[10.5px] font-semibold tabular-nums"
                              >
                                <span
                                  aria-hidden="true"
                                  className="w-1.5 h-1.5 rounded-full bg-tg-accent dark:bg-tg-accent-soft shrink-0"
                                />
                                <span>{updateShortLabel}</span>
                              </span>
                            ) : (
                              <SettingsBadge>
                                {IS_LITE_EDITION
                                  ? tr('Lite 纯收件版', 'Lite Inbox Edition')
                                  : tr('Full 完整版', 'Full Edition')}
                              </SettingsBadge>
                            )
                          }
                          description={tr(
                            '支持按需检查更新、SHA-256 验签升级与后台自动更新（默认关闭）',
                            'On-demand update checks, SHA-256 verified upgrades & opt-in auto-update'
                          )}
                          control={
                            <button
                              type="button"
                              onClick={() => setUpdateModalOpen(true)}
                              title={
                                updateHint ||
                                tr('检查更新', 'Check for Updates')
                              }
                              className={
                                updateState.hasUpdate
                                  ? 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11.5px] font-medium cursor-pointer mh-pressable'
                                  : SETTINGS_BTN_SECONDARY_CLS
                              }
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>
                                {updateState.hasUpdate
                                  ? tr('查看更新', 'View Update')
                                  : tr('检查更新', 'Check Updates')}
                              </span>
                            </button>
                          }
                        />

                        {IS_LITE_EDITION && (
                          <SettingsRow
                            title={tr('自动检查更新', 'Check Updates Automatically')}
                            description={tr(
                              '启动后在后台静默检查新版本并显示角标提示（仅检查不自动下载）',
                              'Silently check for updates in background on startup (check only, no auto download)'
                            )}
                            control={
                              <SettingsToggle
                                checked={autoCheckUpdates}
                                ariaLabel={tr(
                                  '自动检查更新',
                                  'Check Updates Automatically'
                                )}
                                onChange={(next) =>
                                  setAutoCheckUpdates(Boolean(next))
                                }
                              />
                            }
                          />
                        )}
                      </SettingsGroup>

                      <SettingsGroup
                        id="settings-about-diagnostics"
                        highlighted={
                          highlightedAnchor === 'settings-about-diagnostics'
                        }
                        title={tr('本地诊断与存储', 'Diagnostics & Storage')}
                      >
                        <SettingsRow
                          icon={<FileText className="w-4 h-4" />}
                          title={tr('本地诊断日志', 'Local Diagnostic Logs')}
                          description={tr(
                            '纯本地记录，仅在你主动查看或反馈时脱敏展示，绝不自动上传',
                            'Stored locally only, sanitized on demand, never uploaded automatically'
                          )}
                          control={
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setDiagModalOpen(true)}
                                className={SETTINGS_BTN_SECONDARY_CLS}
                              >
                                <span>{tr('查看日志', 'View')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={diagExporting}
                                onClick={() => void handleExportDiagnostics()}
                                className={SETTINGS_BTN_SECONDARY_CLS}
                              >
                                {diagExporting ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Download className="w-3.5 h-3.5" />
                                )}
                                <span>{tr('导出', 'Export')}</span>
                              </button>
                            </div>
                          }
                        />

                        {serverMeta.dataDir && (
                          <SettingsRow
                            icon={<FolderOpen className="w-4 h-4" />}
                            title={tr('当前运行数据目录', 'Active Data Directory')}
                            description={
                              <span className="font-mono break-all select-text">
                                {serverMeta.dataDir}
                              </span>
                            }
                          />
                        )}
                      </SettingsGroup>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* 底部智能状态与保存栏 */}
          <div className="px-4 sm:px-6 py-3 border-t border-slate-100 dark:border-tg-border flex items-center justify-between gap-3 shrink-0 bg-slate-50/85 dark:bg-tg-canvas-deep/90">
            <div className="min-w-0 text-[11.5px]">
              {savedToast ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 font-medium">
                  <Check className="w-3.5 h-3.5 shrink-0" />
                  <span>{tr('配置已保存并生效', 'Settings saved & applied')}</span>
                </span>
              ) : isDirty ? (
                <span className="inline-flex items-center gap-1.5 text-amber-600 dark:text-amber-400 font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                  <span>
                    {tr(
                      '有未保存的更改（⌘S 保存）',
                      'Unsaved changes (⌘S to save)'
                    )}
                  </span>
                </span>
              ) : (
                <span className="text-slate-400 dark:text-tg-faint">
                  {tr(
                    '外观与界面偏好即时生效',
                    'Appearance preferences apply instantly'
                  )}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isDirty ? (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setSettings(savedSnapshot);
                      setErrMsg('');
                    }}
                    className={SETTINGS_BTN_SECONDARY_CLS}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{tr('还原', 'Reset')}</span>
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-3.5 py-1.5 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[12px] font-medium cursor-pointer disabled:opacity-60 mh-pressable"
                  >
                    {saving
                      ? tr('保存中...', 'Saving...')
                      : tr('保存更改', 'Save Changes')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className={SETTINGS_BTN_SECONDARY_CLS}
                >
                  {tr('完成', 'Done')}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>

      <Suspense fallback={null}>
        {updateModalOpen && (
          <LazyUpdateModal
            open={updateModalOpen}
            onClose={() => setUpdateModalOpen(false)}
          />
        )}
        {diagModalOpen && (
          <LazyDiagnosticLogModal
            open={diagModalOpen}
            mode="viewer"
            onClose={() => setDiagModalOpen(false)}
          />
        )}
      </Suspense>
    </div>
  );
};
