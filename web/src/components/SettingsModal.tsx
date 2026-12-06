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
} from 'lucide-react';
import {
  api,
  copyText,
  type ProxyCandidate,
  type ServiceStatus,
  type SystemSettings,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import type { ThemeMode } from '../theme';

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
  const [pairingTarget, setPairingTarget] = useState<'/tg' | '/'>(
    IS_LITE_EDITION ? '/' : '/tg'
  );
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
      setErrMsg(e.message || '代理扫描失败');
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
      setErrMsg(e.message || '保存设置失败');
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
      setErrMsg(e.message || '切换开机自启失败');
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
      setErrMsg(e.message || '生成扫码配对票据失败');
    } finally {
      setPairingLoading(false);
    }
  };

  const handleTestBark = async () => {
    setTestingBark(true);
    setErrMsg('');
    setBarkToast('');
    try {
      await api.testBark({
        bark_url: settings.bark_url,
        bark_auto_copy: settings.bark_auto_copy,
        public_url: settings.public_url,
      });
      setBarkToast('✓ 测试通知已推送至 iPhone 锁屏');
      setTimeout(() => setBarkToast(''), 3000);
    } catch (e: any) {
      setErrMsg(e.message || 'Bark 推送测试失败');
    } finally {
      setTestingBark(false);
    }
  };

  const handleTestTG = async () => {
    setTestingTg(true);
    setErrMsg('');
    setTgToast('');
    try {
      await api.testTGBot({
        tg_bot_token: settings.tg_bot_token,
        tg_chat_id: settings.tg_chat_id,
        public_url: settings.public_url,
      });
      setTgToast('✓ 测试消息已发送至你的 Telegram 会话');
      setTimeout(() => setTgToast(''), 3000);
    } catch (e: any) {
      setErrMsg(e.message || 'Telegram Bot 推送测试失败');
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
      setErrMsg(e.message || '更新 API Token 失败');
    } finally {
      setRotatingToken(false);
    }
  };

  const handleStartTOTPSetup = async () => {
    setTotpLoading(true);
    setErrMsg('');
    try {
      const res = await api.setupTOTP();
      setTotpSetup(res);
      setTotpVerifyCode('');
    } catch (e: any) {
      setErrMsg(e.message || '生成两步验证密钥失败');
    } finally {
      setTotpLoading(false);
    }
  };

  const handleConfirmEnableTOTP = async () => {
    if (!totpSetup || !totpVerifyCode.trim()) return;
    setTotpLoading(true);
    setErrMsg('');
    try {
      await api.enableTOTP(totpSetup.secret, totpVerifyCode.trim());
      setSettings((prev) => ({ ...prev, totp_enabled: true }));
      setTotpSetup(null);
      setTotpVerifyCode('');
    } catch (e: any) {
      setErrMsg(e.message || '动态验证码校验失败');
    } finally {
      setTotpLoading(false);
    }
  };

  const handleDisableTOTP = async () => {
    setTotpLoading(true);
    setErrMsg('');
    try {
      await api.disableTOTP();
      setSettings((prev) => ({ ...prev, totp_enabled: false }));
      setTotpSetup(null);
    } catch (e: any) {
      setErrMsg(e.message || '关闭两步验证失败');
    } finally {
      setTotpLoading(false);
    }
  };

  const handleUnlockAuth = async () => {
    setErrMsg('');
    try {
      await api.unlockAuth();
      setLockedAuthIps(0);
      setUnlockToast('✓ 已解除所有登录冷却锁定');
      setTimeout(() => setUnlockToast(''), 2500);
    } catch (e: any) {
      setErrMsg(e.message || '解除冷却失败');
    }
  };

  const handleRevokeSessions = async () => {
    setRevokingSessions(true);
    setErrMsg('');
    setRevokeToast('');
    try {
      await api.revokeSessions();
      setRevokeToast('✓ 已吊销全部外部设备登录态');
      setTimeout(() => setRevokeToast(''), 2800);
    } catch (e: any) {
      setErrMsg(e.message || '吊销设备会话失败');
    } finally {
      setRevokingSessions(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none';

  const tabs: Array<{ key: SettingsTab; label: string; icon: React.ReactNode }> = [
    {
      key: 'general',
      label: '网络与常规',
      icon: <SlidersHorizontal className="w-3.5 h-3.5" />,
    },
    {
      key: 'mobile',
      label: IS_LITE_EDITION ? '手机扫码直连' : '手机与推送',
      icon: <Smartphone className="w-3.5 h-3.5" />,
    },
    {
      key: 'security',
      label: '安全与 API',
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
                {IS_LITE_EDITION ? 'MailLite 纯收件极简设置' : '系统设置与隐私中心'}
              </h3>
              {IS_LITE_EDITION && (
                <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white text-[10px] font-semibold">
                  LITE
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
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
                {/* 1. 外观主题 */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      界面外观主题
                    </label>
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                      {(
                        [
                          {
                            key: 'system',
                            label: '跟随系统',
                            icon: <Monitor className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'light',
                            label: '浅色',
                            icon: <Sun className="w-3.5 h-3.5" />,
                          },
                          {
                            key: 'dark',
                            label: '深色',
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
                </div>

                {/* 2. 海外邮箱本地代理分流 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      海外邮箱代理地址（Gmail 专用）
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
                      <span>探测本机代理</span>
                    </button>
                  </div>

                  <input
                    type="text"
                    value={settings.global_proxy}
                    onChange={(e) =>
                      setSettings({ ...settings, global_proxy: e.target.value })
                    }
                    placeholder="例如 socks5://127.0.0.1:10808 或 http://127.0.0.1:7890（TUN 模式可留空）"
                    className={`${inputCls} font-mono`}
                  />
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                    智能分流：<strong>Gmail</strong> 走代理防超时；<strong>QQ / 163 / 国内企邮</strong>强制直连防异地风控。
                  </p>

                  {candidates && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1.5">
                      {candidates.length === 0 ? (
                        <div className="text-slate-500 dark:text-slate-400">
                          未探测到常见本地代理端口，请确认代理客户端已启动。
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
                                  {c.label}
                                </span>
                                {c.reachable_gmail ? (
                                  <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono">
                                    {c.latency_ms} ms
                                  </span>
                                ) : (
                                  <span className="ml-1.5 text-rose-500 dark:text-rose-400">
                                    无法连通 Gmail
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
                                选用
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* 3. 零 AI 隐私保护与翻译控制 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <span className="font-semibold text-slate-900 dark:text-slate-100 text-sm">
                      {IS_LITE_EDITION
                        ? '零外发纯收件物理隔离保障'
                        : '零 AI 隐私保护与外文翻译'}
                    </span>
                  </div>

                  {IS_LITE_EDITION ? (
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 leading-relaxed bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/50 rounded-xl px-3 py-2">
                      当前运行版本为 <strong>Lite 极简纯收件版</strong>：编译期已物理移除 SMTP 发信、在线翻译与外部推送模块，全程仅以 <code className="font-mono">BODY.PEEK[]</code> 只读连接你配置的邮箱，并默认拦截 HTML 外部追踪图片。
                    </p>
                  ) : (
                    <>
                      <label className="flex items-center justify-between gap-3 cursor-pointer">
                        <span className="text-slate-700 dark:text-slate-300">
                          彻底禁用在线翻译（100% 纯本地运行，不向 Google Translate 发请求）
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
                            后台静默预翻译普通外文邮件（验证码/重置密码邮件始终强制跳过）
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
                        内置防护：本系统无任何大模型/AI SDK；手动翻译前自动在本地遮罩验证码与带参私密链接，并默认屏蔽 HTML 追踪像素。
                      </p>
                    </>
                  )}
                </div>

                {/* 4. 保活心跳与桌面原生通知 */}
                <div className="pt-3.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        IMAP IDLE 心跳与垃圾箱防漏巡检
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        自动每 2 分钟无损巡检 Spam/Junk 文件夹，挽回误判验证码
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
                      <option value={55}>每 55 秒（推荐）</option>
                      <option value={120}>每 2 分钟</option>
                      <option value={180}>每 3 分钟</option>
                    </select>
                  </div>

                  {platform === 'darwin' && (
                    <div className="pt-2 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          macOS 系统通知与剪贴板
                        </span>
                        <button
                          type="button"
                          onClick={() => api.testNotify()}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium cursor-pointer"
                        >
                          <Bell className="w-3.5 h-3.5 text-amber-500" />
                          <span>测试弹窗</span>
                        </button>
                      </div>

                      <label className="flex items-center justify-between cursor-pointer">
                        <span className="text-slate-700 dark:text-slate-300">
                          收到新邮件弹出 macOS 系统横幅通知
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
                          弹窗附带清脆提示音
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
                          收到新验证码自动写入本机剪贴板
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
                        macOS 登录自动常驻 (LaunchAgent)
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        本地加密目录: <code className="font-mono">{dataDir}</code>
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
                        {serviceStatus.installed ? '已开启自启' : '开启开机自启'}
                      </span>
                    </button>
                  </div>
                )}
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
                        手机扫码一键免密配对（支持添加到主屏幕）
                      </span>
                    </div>
                  </div>

                  {isLoopback && (
                    <label className="flex items-center justify-between cursor-pointer">
                      <span className="text-slate-700 dark:text-slate-300">
                        允许同一 Wi-Fi 或 Tailscale 组网下的手机访问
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
                      <div className={IS_LITE_EDITION ? 'sm:col-span-3' : 'sm:col-span-2'}>
                        <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                          手机可达的服务地址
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
                            placeholder="例如 http://192.168.1.10:18888 或 https://mail.example.com"
                            className={`${inputCls} py-1.5 font-mono`}
                          />
                        )}
                      </div>

                      {!IS_LITE_EDITION && (
                        <div>
                          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
                            扫码后打开界面
                          </label>
                          <select
                            value={pairingTarget}
                            onChange={(e) =>
                              setPairingTarget(e.target.value as '/tg' | '/')
                            }
                            className={`${inputCls} py-1.5`}
                          >
                            <option value="/tg">TeleMail 对话流</option>
                            <option value="/">经典三栏收件台</option>
                          </select>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        二维码仅含一次性随机票据（不含明文密码），扫一次即焚。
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
                        <span>{pairingData ? '刷新二维码' : '生成扫码登录'}</span>
                      </button>
                    </div>

                    {pairingData && (
                      <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center gap-3.5">
                        <img
                          src={`data:image/svg+xml;utf8,${encodeURIComponent(
                            pairingData.qr_svg
                          )}`}
                          alt="手机扫码配对二维码"
                          className="w-36 h-36 rounded-lg border border-slate-100 bg-white shrink-0"
                        />
                        <div className="space-y-2 text-[11px] min-w-0 flex-1">
                          <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                            请在 {pairingLeftSec} 秒内用手机相机扫码直连
                          </div>
                          <p className="text-slate-500 dark:text-slate-400 leading-relaxed">
                            扫码后自动写入 30 天加密登录态。在 iOS Safari 点底部「分享 → 添加到主屏幕」即可获得全屏独立图标。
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
                                <span>已复制一次性登录链接</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>复制一次性免密链接发到手机</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    )}

                    {isLoopback && settings.allow_lan && lanUrls.length > 0 && (
                      <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-700/70">
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          本机局域网 / Tailscale 地址：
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
                                  <span>已复制</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>复制</span>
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
                        外部反代域名或公网访问地址（选填）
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
                            填入当前域名
                          </button>
                        )}
                    </div>
                    <input
                      type="text"
                      value={settings.public_url}
                      onChange={(e) =>
                        setSettings({ ...settings, public_url: e.target.value })
                      }
                      placeholder="例如 https://mail.example.com（用于通知跳转与公网扫码）"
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
                        iOS Bark 锁屏秒推通知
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
                      <span>测试 Bark</span>
                    </button>
                  </div>

                  {barkToast && (
                    <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                      {barkToast}
                    </div>
                  )}

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      开启新邮件实时推送至 iPhone Bark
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
                        Bark 地址或 Key
                        {barkMasked && (
                          <span className="ml-1.5 text-emerald-600 dark:text-emerald-400 font-mono font-normal">
                            （已加密存储: {barkMasked}）
                          </span>
                        )}
                      </label>
                      <a
                        href="https://apps.apple.com/cn/app/bark-customed-notifications/id1403753865"
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-rose-600 dark:text-rose-400 hover:underline"
                      >
                        <span>下载 Bark</span>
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
                            ? '留空保持已存 Key 不变；填入新值替换'
                            : '粘贴 https://api.day.app/你的Key'
                        }
                        className={`${inputCls} pr-9 font-mono`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowBarkKey((v) => !v)}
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
                        下拉自动复制验证码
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
                        仅推送验证码邮件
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
                        Telegram Bot 推送与 /otp 查码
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
                      <span>测试 TG</span>
                    </button>
                  </div>

                  {tgToast && (
                    <div className="text-emerald-600 dark:text-emerald-400 font-medium">
                      {tgToast}
                    </div>
                  )}

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300 font-medium">
                      启用 Telegram Bot 实时推送与双向查码指令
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
                            （已存: {tgMasked}）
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
                              ? '留空保持不变；填新 Token 替换'
                              : '来自 @BotFather 的 123456:ABC...'
                          }
                          className={`${inputCls} pr-9 font-mono`}
                        />
                        <button
                          type="button"
                          onClick={() => setShowTgToken((v) => !v)}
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
                        接收 Chat ID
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
                        placeholder="例如 612345678"
                        className={`${inputCls} font-mono`}
                      />
                    </div>
                  </div>

                  <label className="flex items-center justify-between cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300">
                      仅推送包含验证码或确认链接的邮件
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
                      访问保护口令与设备登录态管理
                    </span>
                  </div>

                  <div>
                    <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                      外部访问安全口令（本机 127.0.0.1 默认免输）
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
                            ? '留空保持当前口令不变；填入新口令保存即刻更换'
                            : '设置口令保护手机/局域网访问（加密存储于本地 Vault）'
                        }
                        className={`${inputCls} pr-9 font-mono`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPin((v) => !v)}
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
                            有 {lockedAuthIps} 台设备输错口令处于 10 分钟冷却中
                          </span>
                        ) : (
                          '口令采用动态 HMAC-SHA256 会话签名，修改口令自动使旧 Cookie 失效'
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
                          {lockedAuthIps > 0 ? '解除冷却' : '重置冷却'}
                        </button>

                        <button
                          type="button"
                          disabled={revokingSessions}
                          onClick={handleRevokeSessions}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 dark:hover:bg-rose-950/40 dark:hover:text-rose-300 font-medium cursor-pointer"
                        >
                          <LogOut className="w-3 h-3" />
                          <span>踢出已登录外部设备</span>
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
                        TOTP 动态两步验证 (2FA)
                      </span>
                    </div>

                    {settings.totp_enabled ? (
                      <button
                        type="button"
                        disabled={totpLoading}
                        onClick={handleDisableTOTP}
                        className="px-2.5 py-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-500/15 dark:text-rose-300 text-[11px] font-medium cursor-pointer"
                      >
                        已启用（点击关闭）
                      </button>
                    ) : !totpSetup ? (
                      <button
                        type="button"
                        disabled={totpLoading}
                        onClick={handleStartTOTPSetup}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-medium cursor-pointer"
                      >
                        立即绑定 2FA
                      </button>
                    ) : null}
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    适合公网或反代暴露场景：外部登录需同时校验访问口令与验证器 6 位动态码（单设备验证一次管 30 天）。
                  </p>

                  {totpSetup && !settings.totp_enabled && (
                    <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-emerald-200 dark:border-emerald-800/60 space-y-3">
                      <div className="flex flex-col sm:flex-row items-center gap-3">
                        {totpSetup.qr_svg && (
                          <img
                            src={`data:image/svg+xml;utf8,${encodeURIComponent(
                              totpSetup.qr_svg
                            )}`}
                            alt="TOTP 2FA 绑定二维码"
                            className="w-32 h-32 rounded-lg border border-slate-200 bg-white shrink-0"
                          />
                        )}
                        <div className="space-y-2 flex-1 min-w-0 w-full">
                          <div className="text-[11px] text-slate-600 dark:text-slate-300 font-medium">
                            第 1 步：使用 Google Authenticator 或苹果「密码」扫码绑定
                          </div>
                          <a
                            href={totpSetup.otpauth_uri}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-medium"
                          >
                            <span>一键唤起密码管理 App</span>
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
                                  <span>已复制</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="w-3 h-3" />
                                  <span>复制密钥</span>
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
                          placeholder="第 2 步：输入 6 位动态数字确认开启"
                          className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs outline-none focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          disabled={totpLoading || totpVerifyCode.trim().length < 6}
                          onClick={handleConfirmEnableTOTP}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium disabled:opacity-50 cursor-pointer shrink-0"
                        >
                          验证开启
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
                        自动化脚本只读接码 API Token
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
                          吊销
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
                          {apiTokenMasked ? '重置生成令牌' : '生成只读令牌'}
                        </span>
                      </button>
                    </div>
                  </div>

                  {freshApiToken ? (
                    <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800/60 space-y-2">
                      <div className="text-[11px] text-emerald-800 dark:text-emerald-300 font-medium">
                        新只读令牌已生成（关闭窗口后仅显示脱敏尾号，请立即复制）：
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
                              <span>已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>复制</span>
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
                          ? '✓ 已复制带 wait=25s 零延迟阻塞取码命令'
                          : '📋 一键复制 curl 零延迟等待取码命令 (?wait=25s)'}
                      </button>
                    </div>
                  ) : apiTokenMasked ? (
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      当前生效只读令牌:{' '}
                      <code className="font-mono text-emerald-600 dark:text-emerald-400">
                        {apiTokenMasked}
                      </code>
                      <br />
                      支持零延迟挂起接码:{' '}
                      <code className="font-mono">
                        GET /api/v1/otp/latest?to=邮箱&amp;wait=25s&amp;after_id=0
                      </code>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                      外部自动化脚本可通过 <code className="font-mono">GET /api/v1/otp/latest?wait=25s</code> 挂起等待新验证码到达并 0ms 唤醒返回，无需轮询也无需暴露管理口令。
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

          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2 shrink-0 bg-white dark:bg-slate-900">
            {savedToast && (
              <span className="text-emerald-600 dark:text-emerald-400 font-medium mr-2">
                ✓ 配置已保存并热生效
              </span>
            )}
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
            >
              关闭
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
              {saving ? '保存中...' : '保存配置'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
