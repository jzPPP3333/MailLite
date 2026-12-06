import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Radar,
  Bell,
  Loader2,
  CheckCircle2,
  XCircle,
  Power,
  Smartphone,
  Copy,
  Check,
  Eye,
  EyeOff,
  Sun,
  Moon,
  Monitor,
  Send,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ExternalLink,
  QrCode,
  SlidersHorizontal,
  LogOut,
  Languages,
  Sparkles,
  Code2,
  FileText,
  MailOpen,
  Image as ImageIcon,
} from 'lucide-react';
import {
  api,
  copyText,
  type ProxyCandidate,
  type ServiceStatus,
  type SystemSettings,
  type SystemVersionInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { LangSwitchButton, localizeProxyLabel, useI18n } from '../i18n';
import { useMailDisplayPrefs } from '../mailPrefs';
import type { ThemeMode } from '../theme';
import { UpdateModal } from './UpdateModal';

interface SettingsModalProps {
  open: boolean;
  themeMode: ThemeMode;
  onChangeThemeMode: (mode: ThemeMode) => void;
  onClose: () => void;
}

type SettingsTab = 'general' | 'mobile' | 'security';

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  themeMode,
  onChangeThemeMode,
  onClose,
}) => {
  const { lang, isEn, setLang, tr } = useI18n();
  const {
    defaultBodyMode,
    allowRemoteImages,
    setDefaultBodyMode,
    setAllowRemoteImages,
  } = useMailDisplayPrefs();
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');

  const [settings, setSettings] = useState<SystemSettings>({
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
  });

  const [barkMasked, setBarkMasked] = useState('');
  const [showBarkKey, setShowBarkKey] = useState(false);
  const [testingBark, setTestingBark] = useState(false);
  const [barkToast, setBarkToast] = useState('');

  const [tgMasked, setTgMasked] = useState('');
  const [showTgToken, setShowTgToken] = useState(false);
  const [testingTg, setTestingTg] = useState(false);
  const [tgToast, setTgToast] = useState('');

  const [apiTokenMasked, setApiTokenMasked] = useState('');
  const [freshApiToken, setFreshApiToken] = useState('');
  const [rotatingToken, setRotatingToken] = useState(false);
  const [copiedTokenType, setCopiedTokenType] = useState<'' | 'token' | 'curl'>('');

  const [totpSetup, setTotpSetup] = useState<{
    secret: string;
    otpauth_uri: string;
    qr_svg?: string;
  } | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState('');
  const [totpLoading, setTotpLoading] = useState(false);
  const [copiedTotpSecret, setCopiedTotpSecret] = useState(false);

  const [pairingBaseUrl, setPairingBaseUrl] = useState('');
  const [pairingTarget, setPairingTarget] = useState<'/tg' | '/'>('/tg');
  const [pairingLoading, setPairingLoading] = useState(false);
  const [pairingData, setPairingData] = useState<{
    claim_url: string;
    qr_svg: string;
    expires_at: number;
  } | null>(null);
  const [pairingLeftSec, setPairingLeftSec] = useState(0);
  const [copiedClaimUrl, setCopiedClaimUrl] = useState(false);

  const [revokingSessions, setRevokingSessions] = useState(false);
  const [revokeToast, setRevokeToast] = useState('');

  const [dataDir, setDataDir] = useState('');
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [isLoopback, setIsLoopback] = useState(true);
  const [requireAuth, setRequireAuth] = useState(false);
  const [lockedAuthIps, setLockedAuthIps] = useState(0);
  const [unlockToast, setUnlockToast] = useState('');
  const [platform, setPlatform] = useState('darwin');
  const [showPin, setShowPin] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState('');
  const [serviceStatus, setServiceStatus] = useState<ServiceStatus | null>(null);
  const [systemVersion, setSystemVersion] = useState<SystemVersionInfo | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);

  const [detecting, setDetecting] = useState(false);
  const [candidates, setCandidates] = useState<ProxyCandidate[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [togglingService, setTogglingService] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setCandidates(null);
    setSavedToast(false);
    setErrMsg('');
    setShowPin(false);
    setShowBarkKey(false);
    setBarkToast('');
    setShowTgToken(false);
    setTgToast('');
    setFreshApiToken('');
    setTotpSetup(null);
    setTotpVerifyCode('');
    setPairingData(null);
    setRevokeToast('');
    setUnlockToast('');

    api
      .getSettings()
      .then((res) => {
        setSettings(res.settings);
        setBarkMasked(res.bark_url_masked || '');
        setTgMasked(res.tg_bot_token_masked || '');
        setApiTokenMasked(res.api_token_masked || '');
        setDataDir(res.data_dir);
        const urls = res.lan_urls || [];
        setLanUrls(urls);
        setIsLoopback(res.is_loopback);
        setRequireAuth(Boolean(res.require_auth));
        setLockedAuthIps(res.locked_auth_ips || 0);
        setPlatform(res.platform || 'darwin');

        const preferredUrl =
          res.settings.public_url?.trim() ||
          urls[0] ||
          (!res.is_loopback ? window.location.origin : '');
        setPairingBaseUrl(preferredUrl);
      })
      .catch((e) => setErrMsg(e.message));

    api
      .getServiceStatus()
      .then(setServiceStatus)
      .catch(() => null);

    api
      .getSystemVersion()
      .then(setSystemVersion)
      .catch(() => null);
  }, [open]);

  useEffect(() => {
    if (!pairingData) {
      setPairingLeftSec(0);
      return;
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((pairingData.expires_at - Date.now()) / 1000));
      setPairingLeftSec(rem);
      if (rem <= 0) {
        setPairingData(null);
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [pairingData]);

  const availableBaseUrls = useMemo(() => {
    const list: string[] = [];
    const add = (u?: string) => {
      const clean = (u || '').trim().replace(/\/$/, '');
      if (clean && !list.includes(clean)) list.push(clean);
    };
    add(settings.public_url);
    lanUrls.forEach(add);
    if (!isLoopback && typeof window !== 'undefined') {
      add(window.location.origin);
    }
    return list;
  }, [settings.public_url, lanUrls, isLoopback]);

  useEffect(() => {
    if (!pairingBaseUrl && availableBaseUrls.length > 0) {
      setPairingBaseUrl(availableBaseUrls[0]);
    }
  }, [availableBaseUrls, pairingBaseUrl]);

  if (!open) return null;

  const handleDetectProxies = async () => {
    setDetecting(true);
    setErrMsg('');
    try {
      const res = await api.detectProxies();
      setCandidates(res.candidates || []);
    } catch (e: any) {
      setErrMsg(e.message || tr('代理扫描失败', 'Proxy scan failed'));
    } finally {
      setDetecting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrMsg('');
    try {
      const res = await api.saveSettings(settings);
      setSettings(res.settings);
      if (res.bark_url_masked !== undefined) {
        setBarkMasked(res.bark_url_masked);
      }
      if (res.tg_bot_token_masked !== undefined) {
        setTgMasked(res.tg_bot_token_masked);
      }
      if (res.api_token_masked !== undefined) {
        setApiTokenMasked(res.api_token_masked);
      }
      if (res.locked_auth_ips !== undefined) {
        setLockedAuthIps(res.locked_auth_ips);
      }
      if (res.lan_urls) setLanUrls(res.lan_urls);
      setSavedToast(true);
      setTimeout(() => setSavedToast(false), 1800);
    } catch (e: any) {
      setErrMsg(e.message || tr('保存设置失败', 'Failed to save settings'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleService = async () => {
    if (!serviceStatus) return;
    setTogglingService(true);
    setErrMsg('');
    try {
      const next = await api.toggleService(!serviceStatus.installed);
      setServiceStatus(next);
    } catch (e: any) {
      setErrMsg(
        e.message || tr('切换开机自启失败', 'Failed to toggle launch at login')
      );
    } finally {
      setTogglingService(false);
    }
  };

  const handleCopyLanUrl = async (u: string) => {
    await copyText(u);
    setCopiedUrl(u);
    setTimeout(() => setCopiedUrl(''), 1800);
  };

  const handleCreatePairing = async () => {
    const base = (pairingBaseUrl || availableBaseUrls[0] || window.location.origin).trim();
    setPairingLoading(true);
    setErrMsg('');
    try {
      if (isLoopback && !settings.allow_lan) {
        const nextSettings = { ...settings, allow_lan: true };
        const saved = await api.saveSettings(nextSettings);
        setSettings(saved.settings);
        if (saved.lan_urls) setLanUrls(saved.lan_urls);
      }
      const res = await api.createPairing(base, pairingTarget);
      setPairingData({
        claim_url: res.pair_url || res.claim_url,
        qr_svg: res.qr_svg,
        expires_at: Date.now() + (res.expires_in || 120) * 1000,
      });
    } catch (e: any) {
      setErrMsg(
        e.message || tr('生成扫码配对票据失败', 'Failed to create pairing QR ticket')
      );
    } finally {
      setPairingLoading(false);
    }
  };

  const handleTestBark = async () => {
    if (IS_LITE_EDITION) return;
    setTestingBark(true);
    setErrMsg('');
    setBarkToast('');
    try {
      await api.testBark({
        bark_url: settings.bark_url,
        bark_auto_copy: settings.bark_auto_copy,
        public_url: settings.public_url,
      });
      setBarkToast(
        tr('✓ 测试通知已推送至 iPhone 锁屏', '✓ Test notification sent to iPhone')
      );
      setTimeout(() => setBarkToast(''), 3000);
    } catch (e: any) {
      setErrMsg(e.message || tr('Bark 推送测试失败', 'Bark push test failed'));
    } finally {
      setTestingBark(false);
    }
  };

  const handleTestTG = async () => {
    if (IS_LITE_EDITION) return;
    setTestingTg(true);
    setErrMsg('');
    setTgToast('');
    try {
      await api.testTGBot({
        tg_bot_token: settings.tg_bot_token,
        tg_chat_id: settings.tg_chat_id,
        public_url: settings.public_url,
      });
      setTgToast(
        tr(
          '✓ 测试消息已发送至你的 Telegram 会话',
          '✓ Test message sent to your Telegram chat'
        )
      );
      setTimeout(() => setTgToast(''), 3000);
    } catch (e: any) {
      setErrMsg(
        e.message || tr('Telegram Bot 推送测试失败', 'Telegram Bot push test failed')
      );
    } finally {
      setTestingTg(false);
    }
  };

  const handleRotateAPIToken = async (clear = false) => {
    setRotatingToken(true);
    setErrMsg('');
    try {
      const res = await api.manageAPIToken(clear);
      setApiTokenMasked(res.api_token_masked || '');
      setFreshApiToken(res.token || '');
    } catch (e: any) {
      setErrMsg(e.message || tr('更新 API Token 失败', 'Failed to update API Token'));
    } finally {
      setRotatingToken(false);
    }
  };

  const handleStartTOTPSetup = async () => {
    if (IS_LITE_EDITION) return;
    setTotpLoading(true);
    setErrMsg('');
    try {
      const res = await api.setupTOTP();
      setTotpSetup(res);
      setTotpVerifyCode('');
    } catch (e: any) {
      setErrMsg(
        e.message || tr('生成两步验证密钥失败', 'Failed to generate 2FA secret')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleConfirmEnableTOTP = async () => {
    if (IS_LITE_EDITION) return;
    if (!totpSetup || !totpVerifyCode.trim()) return;
    setTotpLoading(true);
    setErrMsg('');
    try {
      await api.enableTOTP(totpSetup.secret, totpVerifyCode.trim());
      setSettings((prev) => ({ ...prev, totp_enabled: true }));
      setTotpSetup(null);
      setTotpVerifyCode('');
    } catch (e: any) {
      setErrMsg(
        e.message || tr('动态验证码校验失败', 'Invalid 2FA verification code')
      );
    } finally {
      setTotpLoading(false);
    }
  };

  const handleDisableTOTP = async () => {
    if (IS_LITE_EDITION) return;
    setTotpLoading(true);
    setErrMsg('');
    try {
      await api.disableTOTP();
      setSettings((prev) => ({ ...prev, totp_enabled: false }));
      setTotpSetup(null);
    } catch (e: any) {
      setErrMsg(e.message || tr('关闭两步验证失败', 'Failed to disable 2FA'));
    } finally {
      setTotpLoading(false);
    }
  };

  const handleUnlockAuth = async () => {
    setErrMsg('');
    try {
      await api.unlockAuth();
      setLockedAuthIps(0);
      setUnlockToast(
        tr('✓ 已解除所有登录冷却锁定', '✓ Cleared all login cooldown locks')
      );
      setTimeout(() => setUnlockToast(''), 2500);
    } catch (e: any) {
      setErrMsg(e.message || tr('解除冷却失败', 'Failed to clear cooldown'));
    }
  };

  const handleRevokeSessions = async () => {
    setRevokingSessions(true);
    setErrMsg('');
    setRevokeToast('');
    try {
      await api.revokeSessions();
      setRevokeToast(
        tr('✓ 已吊销全部外部设备登录态', '✓ Revoked all external device sessions')
      );
      setTimeout(() => setRevokeToast(''), 2800);
    } catch (e: any) {
      setErrMsg(e.message || tr('吊销设备会话失败', 'Failed to revoke sessions'));
    } finally {
      setRevokingSessions(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none';

  const tabs: Array<{ key: SettingsTab; label: string; icon: React.ReactNode }> = [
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
    <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 w-full max-w-lg overflow-hidden flex flex-col max-h-[90dvh]">
        {/* 顶栏标题 + 完整版三栏分段导航（极简版采用免切栏单页直达布局） */}
        <div className="px-5 pt-4 pb-3 border-b border-slate-100 dark:border-slate-800 space-y-3 shrink-0">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {tr('系统设置', 'Settings')}
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              <LangSwitchButton />
              <button
                type="button"
                onClick={onClose}
                title={tr('关闭', 'Close')}
                aria-label={tr('关闭', 'Close')}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {!IS_LITE_EDITION && (
            <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800/90 text-xs">
              {tabs.map((t) => {
                const active = activeTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setActiveTab(t.key)}
                    className={`inline-flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-lg font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                        : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    {t.icon}
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <form
          onSubmit={handleSave}
          className="flex-1 flex flex-col min-h-0 text-xs"
        >
          <div className="flex-1 p-5 overflow-y-auto space-y-5">
            {(IS_LITE_EDITION || activeTab === 'general') && (
              <>
                {/* 1. 外观主题与语言 */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr('界面外观主题', 'Appearance')}
                    </label>
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                      {(
                        [
                          {
                            key: 'system',
                            label: tr('跟随系统', 'System'),
                            icon: <Monitor className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'light',
                            label: tr('浅色', 'Light'),
                            icon: <Sun className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'dark',
                            label: tr('深色', 'Dark'),
                            icon: <Moon className="w-3.5 h-3.5" />,
                          },
                        ] as const
                      ).map((opt) => {
                        const active = themeMode === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => onChangeThemeMode(opt.key)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                          >
                            {opt.icon}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-1.5">
                      <Languages className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                      <span>{tr('界面显示语言', 'Language')}</span>
                    </label>
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                      {(
                        [
                          { key: 'zh', label: tr('简体中文', '中文') },
                          { key: 'en', label: 'English' },
                        ] as const
                      ).map((opt) => {
                        const active = lang === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setLang(opt.key)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                          >
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 1.5 默认邮件排版与外链图片策略分段开关 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr('默认打开排版', 'Default Mail View')}
                    </label>
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                      {(
                        [
                          {
                            key: 'original',
                            label: tr('原信排版', 'Original'),
                            icon: <MailOpen className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'rich',
                            label: tr('富文本', 'Rich'),
                            icon: <Code2 className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'plain',
                            label: tr('纯文本', 'Plain'),
                            icon: <FileText className="w-3.5 h-3.5" />,
                          },
                        ] as const
                      ).map((opt) => {
                        const active = defaultBodyMode === opt.key;
                        return (
                          <button
                            key={opt.key}
                            type="button"
                            onClick={() => setDefaultBodyMode(opt.key)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                          >
                            {opt.icon}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr('邮件外链图片', 'Remote Images')}
                    </label>
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                      {(
                        [
                          {
                            val: true,
                            label: tr('默认展示图片', 'Show Images'),
                            icon: <ImageIcon className="w-3.5 h-3.5" />,
                          },
                          {
                            val: false,
                            label: tr('默认屏蔽图片', 'Block Images'),
                            icon: <ShieldCheck className="w-3.5 h-3.5" />,
                          },
                        ] as const
                      ).map((opt) => {
                        const active = allowRemoteImages === opt.val;
                        return (
                          <button
                            key={String(opt.val)}
                            type="button"
                            onClick={() => setAllowRemoteImages(opt.val)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                                : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                            }`}
                          >
                            {opt.icon}
                            <span>{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr(
                      '即时生效：切换后全站对话流与详情页立即同步，单封邮件仍可在阅读时单独切换。',
                      'Takes effect immediately across chat bubbles, cards, and detail view; individual emails can still be toggled inline.'
                    )}
                  </p>
                </div>

                {/* 2. 海外邮箱本地代理分流 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {tr(
                        '海外邮箱代理地址（Gmail 专用）',
                        'Outbound Proxy (For Gmail & Global Mail)'
                      )}
                    </label>
                    <button
                      type="button"
                      disabled={detecting}
                      onClick={handleDetectProxies}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:hover:bg-blue-500/25 dark:text-blue-300 font-medium cursor-pointer shrink-0"
                    >
                      {detecting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Radar className="w-3.5 h-3.5" />
                      )}
                      <span>{tr('探测本机代理', 'Detect Local Proxy')}</span>
                    </button>
                  </div>

                  <input
                    type="text"
                    value={settings.global_proxy}
                    onChange={(e) =>
                      setSettings({ ...settings, global_proxy: e.target.value })
                    }
                    placeholder={tr(
                      '例如 socks5://127.0.0.1:10808 或 http://127.0.0.1:7890（TUN 模式可留空）',
                      'e.g. socks5://127.0.0.1:10808 or http://127.0.0.1:7890 (leave blank for TUN)'
                    )}
                    className={`${inputCls} font-mono`}
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    {tr('智能分流：', 'Smart routing: ')}
                    <strong>{tr('Gmail', 'Gmail / Global')}</strong>
                    {tr(' 走代理防超时；', ' uses proxy; ')}
                    <strong>{tr('QQ / 163 / 国内企邮', 'QQ / 163 / Domestic')}</strong>
                    {tr('强制直连防异地风控。', ' connects directly.')}
                  </p>

                  {candidates && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5">
                      {candidates.length === 0 ? (
                        <div className="text-slate-500 dark:text-slate-400">
                          {tr(
                            '未探测到常见本地代理端口，请确认代理客户端已启动。',
                            'No local proxy ports detected. Make sure your proxy client is running.'
                          )}
                        </div>
                      ) : (
                        candidates.map((c, idx) => (
                          <div
                            key={idx}
                            className="flex items-center justify-between gap-2 py-1 px-2 rounded-lg bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {c.reachable_gmail ? (
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                              )}
                              <div className="truncate">
                                <span className="font-medium text-slate-800 dark:text-slate-200">
                                  {localizeProxyLabel(c.label, isEn)}
                                </span>
                                {c.reachable_gmail ? (
                                  <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono">
                                    {c.latency_ms} ms
                                  </span>
                                ) : (
                                  <span className="ml-1.5 text-rose-500 dark:text-rose-400">
                                    {tr('无法连通 Gmail', 'Cannot reach Gmail')}
                                  </span>
                                )}
                              </div>
                            </div>

                            {c.reachable_gmail && (
                              <button
                                type="button"
                                onClick={() =>
                                  setSettings({
                                    ...settings,
                                    global_proxy: c.url,
                                  })
                                }
                                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium shrink-0 cursor-pointer"
                              >
                                {tr('选用', 'Use')}
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* 3. 零 AI 隐私保护与翻译控制（仅完整版提供翻译开关） */}
                {!IS_LITE_EDITION && (
                  <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr('零 AI 隐私保护与外文翻译', 'Zero-AI Privacy & Translation')}
                      </span>
                    </div>

                    <label className="flex items-center justify-between gap-3 cursor-pointer">
                      <span className="text-slate-700 dark:text-slate-300">
                        {tr(
                          '彻底禁用在线翻译（100% 纯本地运行，不向 Google Translate 发请求）',
                          'Disable online translation (100% local offline mode, zero Google Translate requests)'
                        )}
                      </span>
                      <input
                        type="checkbox"
                        checked={Boolean(settings.disable_online_translate)}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            disable_online_translate: e.target.checked,
                          })
                        }
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
                      />
                    </label>

                    {!settings.disable_online_translate && (
                      <label className="flex items-center justify-between gap-3 cursor-pointer">
                        <span className="text-slate-700 dark:text-slate-300">
                          {tr(
                            '后台静默预翻译普通外文邮件（验证码/重置密码邮件始终强制跳过）',
                            'Pre-translate regular foreign emails in background (OTP & password reset emails are always skipped)'
                          )}
                        </span>
                        <input
                          type="checkbox"
                          checked={Boolean(settings.auto_pretranslate)}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              auto_pretranslate: e.target.checked,
                            })
                          }
                          className="rounded border-slate-300 dark:border-slate-600 text-blue-600 shrink-0"
                        />
                      </label>
                    )}

                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tr(
                        '内置防护：本系统无任何大模型/AI SDK；手动翻译前自动在本地遮罩验证码与带参私密链接。',
                        'Built-in privacy: No LLM/AI SDKs included. OTP codes and private query links are masked locally before translation.'
                      )}
                    </p>
                  </div>
                )}

                {/* 4. 保活心跳与桌面原生通知 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        {tr(
                          'IMAP IDLE 心跳与垃圾箱防漏巡检',
                          'IMAP IDLE Keepalive & Spam Rescue'
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {tr(
                          '自动每 2 分钟无损巡检 Spam/Junk 文件夹，挽回误判验证码',
                          'Checks Spam/Junk folders every 2 min without altering unread status to rescue OTP emails'
                        )}
                      </div>
                    </div>
                    <select
                      value={settings.idle_keepalive_sec}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          idle_keepalive_sec: Number(e.target.value),
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shrink-0"
                    >
                      <option value={55}>{tr('每 55 秒（推荐）', 'Every 55s (Recommended)')}</option>
                      <option value={120}>{tr('每 2 分钟', 'Every 2 min')}</option>
                      <option value={180}>{tr('每 3 分钟', 'Every 3 min')}</option>
                    </select>
                  </div>

                  {platform === 'darwin' && (
                    <div className="pt-2 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {tr('macOS 系统通知与剪贴板', 'macOS Notifications & Clipboard')}
                        </span>
                        <button
                          type="button"
                          onClick={() => api.testNotify()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
                        >
                          <Bell className="w-3.5 h-3.5 text-amber-500" />
                          <span>{tr('测试弹窗', 'Test Alert')}</span>
                        </button>
                      </div>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-slate-700 dark:text-slate-300">
                          {tr(
                            '收到新邮件弹出 macOS 系统横幅通知',
                            'Show macOS banner notification on new mail'
                          )}
                        </span>
                        <input
                          type="checkbox"
                          checked={settings.desktop_notify}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              desktop_notify: e.target.checked,
                            })
                          }
                          className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                        />
                      </label>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-slate-700 dark:text-slate-300">
                          {tr('弹窗附带清脆提示音', 'Play notification sound')}
                        </span>
                        <input
                          type="checkbox"
                          checked={settings.notify_sound}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              notify_sound: e.target.checked,
                            })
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
                            setSettings({
                              ...settings,
                              auto_copy_otp: e.target.checked,
                            })
                          }
                          className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                        />
                      </label>
                    </div>
                  )}
                </div>

                {/* 5. 开机自启常驻 */}
                {isLoopback && serviceStatus?.supported && (
                  <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr(
                          'macOS 登录自动常驻 (LaunchAgent)',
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
                          : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-200'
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

                {/* 6. 版本信息与手动检查更新 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr('软件版本与检查更新', 'Version & Updates')}
                      </span>
                      {systemVersion && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-mono text-[11px]">
                          {systemVersion.current_version} ·{' '}
                          {systemVersion.edition.toUpperCase()}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                      {IS_LITE_EDITION
                        ? tr(
                            '仅在点击时由浏览器查询 GitHub Releases，二进制保持零非 IMAP 外联',
                            'Browser-side manual check only — Lite binary keeps zero non-IMAP outbound code'
                          )
                        : tr(
                            '仅在点击时查询新版本；独立单文件模式支持 SHA-256 验签一键更新并热重启',
                            'Manual check only; standalone binary supports SHA-256 verified self-update & restart'
                          )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setUpdateModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white hover:bg-slate-50 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium cursor-pointer shrink-0 transition-colors"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-blue-500" />
                    <span>{tr('检查更新', 'Check for Updates')}</span>
                  </button>
                </div>
              </>
            )}

            {(IS_LITE_EDITION || activeTab === 'mobile') && (
              <>
                {/* 1. 手机端扫码一键登录与 PWA 安装 */}
                <div
                  className={`space-y-3 ${
                    IS_LITE_EDITION
                      ? 'pt-3.5 border-t border-slate-100 dark:border-slate-800'
                      : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr(
                          '手机扫码一键免密配对（支持添加到主屏幕）',
                          'Mobile QR Pairing & PWA Home Screen'
                        )}
                      </span>
                    </div>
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
                          setSettings({ ...settings, allow_lan: e.target.checked })
                        }
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                      />
                    </label>
                  )}

                  <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div className="sm:col-span-2">
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                          {tr('手机可达的服务地址', 'Reachable Server URL')}
                        </label>
                        {availableBaseUrls.length > 1 ? (
                          <select
                            value={pairingBaseUrl}
                            onChange={(e) => setPairingBaseUrl(e.target.value)}
                            className={`${inputCls} py-1.5 font-mono`}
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
                            onChange={(e) => setPairingBaseUrl(e.target.value)}
                            placeholder={tr(
                              '例如 http://192.168.1.10:18888 或 https://mail.example.com',
                              'e.g. http://192.168.1.10:18888 or https://mail.example.com'
                            )}
                            className={`${inputCls} py-1.5 font-mono`}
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
                          className={`${inputCls} py-1.5`}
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
                          '二维码仅含一次性随机票据（不含明文密码），扫一次即焚。',
                          'QR code contains a one-time random ticket (no plaintext password) and expires after first scan.'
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
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center gap-3.5">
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
                              `请在 ${pairingLeftSec} 秒内用手机相机扫码直连`,
                              `Scan with your phone camera within ${pairingLeftSec}s`
                            )}
                          </div>
                          <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                            {tr(
                              '扫码后自动写入 30 天加密登录态。在 iOS Safari 点底部「分享 → 添加到主屏幕」即可获得全屏独立图标。',
                              'Signs in for 30 days automatically. In iOS Safari, tap Share → Add to Home Screen for a full-screen app icon.'
                            )}
                          </p>
                          <button
                            type="button"
                            onClick={async () => {
                              await copyText(pairingData.claim_url);
                              setCopiedClaimUrl(true);
                              setTimeout(() => setCopiedClaimUrl(false), 1800);
                            }}
                            className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 hover:underline cursor-pointer"
                          >
                            {copiedClaimUrl ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>
                                  {tr(
                                    '已复制一次性登录链接',
                                    'One-time login link copied'
                                  )}
                                </span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>
                                  {tr(
                                    '复制一次性免密链接发到手机',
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
                            className="flex items-center justify-between bg-white dark:bg-slate-900 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-800"
                          >
                            <code className="font-mono text-blue-700 dark:text-blue-400 truncate">
                              {u}
                            </code>
                            <button
                              type="button"
                              onClick={() => handleCopyLanUrl(u)}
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

                  {/* 外部域名配置（供推送点击跳转与反代扫码共用） */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-medium text-slate-700 dark:text-slate-300">
                        {tr(
                          '外部反代域名或公网访问地址（选填）',
                          'Public / Reverse Proxy URL (Optional)'
                        )}
                      </label>
                      {!isLoopback &&
                        typeof window !== 'undefined' &&
                        settings.public_url !== window.location.origin && (
                          <button
                            type="button"
                            onClick={() =>
                              setSettings({
                                ...settings,
                                public_url: window.location.origin,
                              })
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
                      onChange={(e) =>
                        setSettings({ ...settings, public_url: e.target.value })
                      }
                      placeholder={tr(
                        '例如 https://mail.example.com（用于通知跳转与公网扫码）',
                        'e.g. https://mail.example.com (for push deep links & QR pairing)'
                      )}
                      className={`${inputCls} py-1.5 font-mono`}
                    />
                  </div>
                </div>

                {!IS_LITE_EDITION && (
                  <>
                {/* 2. iOS Bark 锁屏秒推 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bell className="w-4 h-4 text-rose-500" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr('iOS Bark 锁屏秒推通知', 'iOS Bark Instant Push')}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={testingBark}
                      onClick={handleTestBark}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:hover:bg-rose-500/25 dark:text-rose-300 font-medium cursor-pointer shrink-0"
                    >
                      {testingBark ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Smartphone className="w-3.5 h-3.5" />
                      )}
                      <span>{tr('测试 Bark', 'Test Bark')}</span>
                    </button>
                  </div>

                  {barkToast && (
                    <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                      {barkToast}
                    </div>
                  )}

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      {tr(
                        '开启新邮件实时推送至 iPhone Bark',
                        'Push new emails instantly to iPhone via Bark'
                      )}
                    </span>
                    <input
                      type="checkbox"
                      checked={settings.bark_enabled}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          bark_enabled: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                    />
                  </label>

                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-medium text-slate-700 dark:text-slate-300">
                        {tr('Bark 地址或 Key', 'Bark Server URL or Key')}
                        {barkMasked && (
                          <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                            {tr(
                              `（已加密存储: ${barkMasked}）`,
                              `(Encrypted: ${barkMasked})`
                            )}
                          </span>
                        )}
                      </label>
                      <a
                        href={
                          isEn
                            ? 'https://apps.apple.com/us/app/bark-customed-notifications/id1403753865'
                            : 'https://apps.apple.com/cn/app/bark-customed-notifications/id1403753865'
                        }
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                      >
                        <span>{tr('下载 Bark', 'Get Bark App')}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                    <div className="relative">
                      <input
                        type={showBarkKey ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={settings.bark_url}
                        onChange={(e) =>
                          setSettings({ ...settings, bark_url: e.target.value })
                        }
                        placeholder={
                          barkMasked
                            ? tr(
                                '留空保持已存 Key 不变；填入新值替换',
                                'Leave blank to keep saved Key; enter new value to replace'
                              )
                            : tr(
                                '粘贴 https://api.day.app/你的Key',
                                'Paste https://api.day.app/YOUR_KEY'
                              )
                        }
                        className={`${inputCls} pr-9 font-mono`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowBarkKey((v) => !v)}
                        title={showBarkKey ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                      >
                        {showBarkKey ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <label className="flex items-center justify-between cursor-pointer">
                      <span className="text-slate-700 dark:text-slate-300">
                        {tr('下拉自动复制验证码', 'Auto-copy OTP on pull-down')}
                      </span>
                      <input
                        type="checkbox"
                        checked={settings.bark_auto_copy}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            bark_auto_copy: e.target.checked,
                          })
                        }
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                      />
                    </label>

                    <label className="flex items-center justify-between cursor-pointer">
                      <span className="text-slate-700 dark:text-slate-300">
                        {tr('仅推送验证码邮件', 'Push OTP emails only')}
                      </span>
                      <input
                        type="checkbox"
                        checked={settings.bark_only_otp}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            bark_only_otp: e.target.checked,
                          })
                        }
                        className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                      />
                    </label>
                  </div>
                </div>

                {/* 3. Telegram Bot 推送与指令查码 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Send className="w-4 h-4 text-[#3390ec]" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr(
                          'Telegram Bot 推送与 /otp 查码',
                          'Telegram Bot Push & /otp Command'
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={testingTg}
                      onClick={handleTestTG}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-700 dark:bg-sky-500/15 dark:hover:bg-sky-500/25 dark:text-sky-300 font-medium cursor-pointer shrink-0"
                    >
                      {testingTg ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>{tr('测试 TG', 'Test TG')}</span>
                    </button>
                  </div>

                  {tgToast && (
                    <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                      {tgToast}
                    </div>
                  )}

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      {tr(
                        '启用 Telegram Bot 实时推送与双向查码指令',
                        'Enable Telegram Bot live push & /otp commands'
                      )}
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.tg_bot_enabled)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          tg_bot_enabled: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                    />
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="sm:col-span-2">
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Bot Token
                        {tgMasked && (
                          <span className="ml-1 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                            {tr(`（已存: ${tgMasked}）`, `(Saved: ${tgMasked})`)}
                          </span>
                        )}
                      </label>
                      <div className="relative">
                        <input
                          type={showTgToken ? 'text' : 'password'}
                          autoComplete="new-password"
                          value={settings.tg_bot_token || ''}
                          onChange={(e) =>
                            setSettings({
                              ...settings,
                              tg_bot_token: e.target.value,
                            })
                          }
                          placeholder={
                            tgMasked
                              ? tr(
                                  '留空保持不变；填新 Token 替换',
                                  'Leave blank to keep saved Token; enter new value to replace'
                                )
                              : tr(
                                  '来自 @BotFather 的 123456:ABC...',
                                  '123456:ABC... from @BotFather'
                                )
                          }
                          className={`${inputCls} pr-9 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowTgToken((v) => !v)}
                          title={showTgToken ? tr('隐藏', 'Hide') : tr('显示', 'Show')}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showTgToken ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div>
                      <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                        {tr('接收 Chat ID', 'Target Chat ID')}
                      </label>
                      <input
                        type="text"
                        value={settings.tg_chat_id || ''}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            tg_chat_id: e.target.value,
                          })
                        }
                        placeholder={tr('例如 612345678', 'e.g. 612345678')}
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300">
                      {tr(
                        '仅推送包含验证码或确认链接的邮件',
                        'Only push emails with OTP codes or verification links'
                      )}
                    </span>
                    <input
                      type="checkbox"
                      checked={Boolean(settings.tg_only_otp)}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          tg_only_otp: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                    />
                  </label>
                </div>
                  </>
                )}
              </>
            )}

            {(IS_LITE_EDITION || activeTab === 'security') && (
              <>
                {/* 1. 访问保护口令与外部设备会话吊销 */}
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
                        '访问保护口令与设备登录态管理',
                        'Access PIN & Device Sessions'
                      )}
                    </span>
                  </div>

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
                        value={settings.access_pin}
                        onChange={(e) =>
                          setSettings({
                            ...settings,
                            access_pin: e.target.value,
                          })
                        }
                        placeholder={
                          requireAuth
                            ? tr(
                                '留空保持当前口令不变；填入新口令保存即刻更换',
                                'Leave blank to keep current PIN; enter new PIN and save to replace'
                              )
                            : tr(
                                '设置口令保护手机/局域网访问（加密存储于本地 Vault）',
                                'Set a PIN to protect LAN/remote access (encrypted in local Vault)'
                              )
                        }
                        className={`${inputCls} pr-9 font-mono`}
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
                            '口令采用动态 HMAC-SHA256 会话签名，修改口令自动使旧 Cookie 失效',
                            'Dynamic HMAC-SHA256 session signing; changing PIN invalidates old cookies automatically'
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

                {/* 2. TOTP 动态两步验证（完整版展示） */}
                {!IS_LITE_EDITION && (
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr('TOTP 动态两步验证 (2FA)', 'TOTP Two-Factor Auth (2FA)')}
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
                        {tr('立即绑定 2FA', 'Set Up 2FA')}
                      </button>
                    ) : null}
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {tr(
                      '适合公网或反代暴露场景：外部登录需同时校验访问口令与验证器 6 位动态码（单设备验证一次管 30 天）。',
                      'Recommended for public exposure: external login requires both Access PIN and a 6-digit authenticator code (remembered for 30 days per device).'
                    )}
                  </p>

                  {totpSetup && !settings.totp_enabled && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-emerald-200 dark:border-emerald-800/60 space-y-3">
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
                              {tr('一键唤起密码管理 App', 'Open in Authenticator App')}
                            </span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                          <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700">
                            <code className="font-mono text-[11px] text-slate-800 dark:text-slate-200 break-all">
                              {totpSetup.secret}
                            </code>
                            <button
                              type="button"
                              onClick={async () => {
                                await copyText(totpSetup.secret);
                                setCopiedTotpSecret(true);
                                setTimeout(() => setCopiedTotpSecret(false), 1800);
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
                          value={totpVerifyCode}
                          onChange={(e) => setTotpVerifyCode(e.target.value)}
                          placeholder={tr(
                            '第 2 步：输入 6 位动态数字确认开启',
                            'Step 2: Enter 6-digit code to confirm'
                          )}
                          className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs outline-none focus:border-emerald-500"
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

                {/* 3. 自动化接码专用只读 API Token */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                      <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                        {tr(
                          '自动化脚本只读接码 API Token',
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
                          className={`w-3.5 h-3.5 ${
                            rotatingToken ? 'animate-spin' : ''
                          }`}
                        />
                        <span>
                          {apiTokenMasked
                            ? tr('重置生成令牌', 'Rotate Token')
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
                      <div className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-emerald-200 dark:border-emerald-800">
                        <code className="font-mono text-xs text-emerald-900 dark:text-emerald-200 break-all">
                          {freshApiToken}
                        </code>
                        <button
                          type="button"
                          onClick={async () => {
                            await copyText(freshApiToken);
                            setCopiedTokenType('token');
                            setTimeout(() => setCopiedTokenType(''), 1800);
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
                          const cmd = `curl -s -H "Authorization: Bearer ${freshApiToken}" "${base}/api/v1/otp/latest?within=10m&wait=25s"`;
                          await copyText(cmd);
                          setCopiedTokenType('curl');
                          setTimeout(() => setCopiedTokenType(''), 1800);
                        }}
                        className="text-[11px] text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                      >
                        {copiedTokenType === 'curl'
                          ? tr(
                              '✓ 已复制带 wait=25s 零延迟阻塞取码命令',
                              '✓ Copied zero-latency long-polling curl command (?wait=25s)'
                            )
                          : tr(
                              '📋 一键复制 curl 零延迟等待取码命令 (?wait=25s)',
                              '📋 Copy curl zero-latency OTP wait command (?wait=25s)'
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
                      {tr('支持零延迟挂起接码:', 'Zero-latency long-poll endpoint:')}{' '}
                      <code className="font-mono">
                        {tr(
                          'GET /api/v1/otp/latest?to=邮箱&wait=25s&after_id=0',
                          'GET /api/v1/otp/latest?to=EMAIL&wait=25s&after_id=0'
                        )}
                      </code>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      {tr('外部自动化脚本可通过 ', 'Automation scripts can call ')}
                      <code className="font-mono">GET /api/v1/otp/latest?wait=25s</code>
                      {tr(
                        ' 挂起等待新验证码到达并 0ms 唤醒返回，无需轮询也无需暴露管理口令。',
                        ' to long-poll for new OTPs with 0ms wake-up latency — no polling loops or admin PIN exposure needed.'
                      )}
                    </p>
                  )}
                </div>
              </>
            )}

            {errMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
                {errMsg}
              </div>
            )}
          </div>

          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 shrink-0 bg-white dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setUpdateModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-slate-500 hover:text-slate-800 hover:bg-slate-100 dark:text-slate-400 dark:hover:text-slate-200 dark:hover:bg-slate-800 cursor-pointer transition-colors"
            >
              <RefreshCw className="w-3 h-3" />
              <span>
                {systemVersion?.current_version || 'v1.1.0'} ·{' '}
                {tr('检查更新', 'Check Updates')}
              </span>
            </button>

            <div className="flex items-center gap-2">
              {savedToast && (
                <span className="text-emerald-600 dark:text-emerald-400 font-medium mr-2">
                  {tr('✓ 配置已保存并热生效', '✓ Settings saved & applied live')}
                </span>
              )}
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                {tr('关闭', 'Close')}
              </button>
              <button
                type="submit"
                disabled={saving}
                className={`px-4 py-2 rounded-lg text-white font-medium cursor-pointer ${
                  IS_LITE_EDITION
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-blue-600 hover:bg-blue-500'
                }`}
              >
                {saving ? tr('保存中...', 'Saving...') : tr('保存配置', 'Save Settings')}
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
    </div>
  );
};
