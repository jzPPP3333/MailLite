import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  PlugZap,
  Layers,
  UserPlus,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  Search,
  ArrowLeft,
  Server,
} from 'lucide-react';
import {
  api,
  type Account,
  type ProviderPreset,
  type TestConnectionResult,
} from '../api/client';

interface AccountModalProps {
  open: boolean;
  editingAccount: Account | null;
  presets: ProviderPreset[];
  onClose: () => void;
  onSaved: () => void;
}

export const AccountModal: React.FC<AccountModalProps> = ({
  open,
  editingAccount,
  presets,
  onClose,
  onSaved,
}) => {
  const [tab, setTab] = useState<'single' | 'batch'>('single');
  const [step, setStep] = useState<'pick' | 'form'>('pick');
  const [categoryFilter, setCategoryFilter] = useState<
    'all' | 'personal' | 'enterprise'
  >('all');
  const [providerSearch, setProviderSearch] = useState('');

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [provider, setProvider] = useState('gmail');
  const [imapHost, setImapHost] = useState('imap.gmail.com');
  const [imapPort, setImapPort] = useState(993);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [proxyMode, setProxyMode] = useState('auto_proxy');
  const [customProxy, setCustomProxy] = useState('');
  const [initialFetchLimit, setInitialFetchLimit] = useState(50);
  const [enabled, setEnabled] = useState(true);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestConnectionResult | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // 批量导入状态
  const [batchLines, setBatchLines] = useState('');
  const [batchLimit, setBatchLimit] = useState(50);
  const [batchReport, setBatchReport] = useState<{
    created_count: number;
    failed_count: number;
    failed: Array<{ line: string; error: string }>;
  } | null>(null);

  useEffect(() => {
    if (!open) return;
    setTestResult(null);
    setErrorMsg('');
    setBatchReport(null);
    setShowPassword(false);
    setProviderSearch('');
    setCategoryFilter('all');

    if (editingAccount) {
      setTab('single');
      setStep('form');
      setEmail(editingAccount.email);
      setDisplayName(editingAccount.display_name);
      setProvider(editingAccount.provider);
      setImapHost(editingAccount.imap_host);
      setImapPort(editingAccount.imap_port);
      setPassword('');
      setProxyMode(editingAccount.proxy_mode);
      setCustomProxy(editingAccount.custom_proxy);
      setInitialFetchLimit(editingAccount.initial_fetch_limit || 50);
      setEnabled(editingAccount.enabled);
    } else {
      setTab('single');
      setStep('pick');
      setEmail('');
      setDisplayName('');
      setProvider('gmail');
      setImapHost('imap.gmail.com');
      setImapPort(993);
      setPassword('');
      setProxyMode('auto_proxy');
      setCustomProxy('');
      setInitialFetchLimit(50);
      setEnabled(true);
    }
  }, [open, editingAccount]);

  const filteredPresets = useMemo(() => {
    const q = providerSearch.trim().toLowerCase();
    return presets.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return (
        p.label.toLowerCase().includes(q) ||
        p.provider.toLowerCase().includes(q) ||
        (p.domain_desc || '').toLowerCase().includes(q) ||
        p.imap_host.toLowerCase().includes(q)
      );
    });
  }, [presets, categoryFilter, providerSearch]);

  const currentPreset = useMemo(
    () => presets.find((x) => x.provider === provider),
    [presets, provider]
  );

  if (!open) return null;

  const selectProviderCard = (p: ProviderPreset) => {
    setProvider(p.provider);
    setImapHost(p.imap_host);
    setImapPort(p.imap_port || 993);
    setProxyMode(p.default_proxy_mode || 'direct');
    setTestResult(null);
    setErrorMsg('');
    setStep('form');
  };

  const applyPresetByEmail = (nextEmail: string) => {
    setEmail(nextEmail);
    if (editingAccount) return;

    const lower = nextEmail.toLowerCase().trim();
    const at = lower.lastIndexOf('@');
    if (at < 0) return;
    const domain = lower.slice(at + 1);

    let matched = '';
    if (domain === 'gmail.com' || domain === 'googlemail.com') matched = 'gmail';
    else if (domain === 'qq.com' || domain === 'foxmail.com') matched = 'qq';
    else if (domain === '163.com' || domain === 'yeah.net') matched = '163';
    else if (domain === '126.com') matched = '126';
    else if (domain === 'icloud.com' || domain === 'me.com' || domain === 'mac.com')
      matched = 'icloud';
    else if (
      domain === 'outlook.com' ||
      domain === 'hotmail.com' ||
      domain === 'live.com'
    )
      matched = 'outlook';
    else if (domain === 'yahoo.com' || domain === 'ymail.com') matched = 'yahoo';
    else if (domain === 'yandex.com' || domain === 'yandex.ru') matched = 'yandex';

    if (matched) {
      const p = presets.find((x) => x.provider === matched);
      if (p) {
        setProvider(p.provider);
        setImapHost(domain === 'yeah.net' ? 'imap.yeah.net' : p.imap_host);
        setImapPort(p.imap_port);
        setProxyMode(p.default_proxy_mode);
      }
    } else if (provider === 'custom' && domain.includes('.')) {
      setImapHost(`imap.${domain}`);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    setErrorMsg('');
    try {
      const res = await api.testAccount({
        account_id: editingAccount?.id,
        email,
        provider,
        imap_host: imapHost,
        imap_port: imapPort,
        password,
        proxy_mode: proxyMode,
        custom_proxy: customProxy,
      });
      setTestResult(res);
    } catch (err: any) {
      setErrorMsg(err.message || '测试请求失败');
    } finally {
      setTesting(false);
    }
  };

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    try {
      const payload = {
        email,
        display_name: displayName,
        provider,
        imap_host: imapHost,
        imap_port: Number(imapPort) || 993,
        password,
        proxy_mode: proxyMode,
        custom_proxy: customProxy,
        initial_fetch_limit: Number(initialFetchLimit) || 50,
        enabled,
      };
      if (editingAccount) {
        await api.updateAccount(editingAccount.id, payload);
      } else {
        await api.createAccount(payload);
      }
      onSaved();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleBatchImport = async () => {
    if (!batchLines.trim()) return;
    setSaving(true);
    setErrorMsg('');
    setBatchReport(null);
    try {
      const res = await api.batchImportAccounts(batchLines, batchLimit);
      setBatchReport(res);
      if (res.created_count > 0) {
        onSaved();
      }
      if (res.failed_count === 0 && res.created_count > 0) {
        setTimeout(() => onClose(), 800);
      }
    } catch (err: any) {
      setErrorMsg(err.message || '批量导入失败');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    if (
      !window.confirm(`确认移除邮箱 ${editingAccount.email} 及其本地缓存邮件吗？`)
    ) {
      return;
    }
    setSaving(true);
    try {
      await api.deleteAccount(editingAccount.id);
      onSaved();
      onClose();
    } catch (err: any) {
      setErrorMsg(err.message || '删除失败');
    } finally {
      setSaving(false);
    }
  };

  const quickAuthPresets = presets.filter((p) =>
    ['gmail', 'qq', '163', 'icloud'].includes(p.provider)
  );

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none';

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 dark:bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-slate-200 dark:border-slate-800 w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* 弹窗头部 */}
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              {editingAccount
                ? `编辑邮箱 · ${editingAccount.email}`
                : '添加邮箱账户'}
            </h3>
            {!editingAccount && (
              <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-50 text-blue-700 border border-blue-100 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30">
                {presets.length} 家内置预设 · 附带授权码一键直达
              </span>
            )}
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 dark:hover:text-slate-200 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 顶部模式切换栏 */}
        {!editingAccount && (
          <div className="px-6 pt-2.5 flex items-center justify-between border-b border-slate-100 dark:border-slate-800 shrink-0">
            <div className="flex gap-4">
              <button
                onClick={() => setTab('single')}
                className={`pb-2.5 px-1 text-xs font-semibold border-b-2 flex items-center gap-1.5 cursor-pointer ${
                  tab === 'single'
                    ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>选择服务商接入</span>
              </button>
              <button
                onClick={() => setTab('batch')}
                className={`pb-2.5 px-1 text-xs font-semibold border-b-2 flex items-center gap-1.5 cursor-pointer ${
                  tab === 'batch'
                    ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                    : 'border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Layers className="w-3.5 h-3.5" />
                <span>多行批量极速导入</span>
              </button>
            </div>

            {tab === 'single' && step === 'pick' && (
              <button
                type="button"
                onClick={() => {
                  const custom = presets.find((p) => p.provider === 'custom');
                  if (custom) selectProviderCard(custom);
                }}
                className="mb-1.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                <Server className="w-3 h-3" />
                <span>手动 IMAP</span>
              </button>
            )}
          </div>
        )}

        {/* 主体区域 */}
        {tab === 'single' && step === 'pick' && !editingAccount ? (
          <div className="p-6 overflow-y-auto space-y-4">
            {/* 分类筛选 + 搜索栏 */}
            <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center justify-between">
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl shrink-0">
                {[
                  { key: 'all', label: `全部服务商 (${presets.length})` },
                  {
                    key: 'personal',
                    label: `个人与常规 (${
                      presets.filter((p) => p.category === 'personal').length
                    })`,
                  },
                  {
                    key: 'enterprise',
                    label: `企业与自定义 (${
                      presets.filter((p) => p.category === 'enterprise').length
                    })`,
                  },
                ].map((cat) => (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setCategoryFilter(cat.key as any)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                      categoryFilter === cat.key
                        ? 'bg-white text-slate-900 dark:bg-slate-700 dark:text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>

              <div className="relative flex-1 max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={providerSearch}
                  onChange={(e) => setProviderSearch(e.target.value)}
                  placeholder="搜索服务商、域名或主机名..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl bg-slate-100/80 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-transparent focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 outline-none"
                />
              </div>
            </div>

            {/* 服务商双列卡片网格 */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {filteredPresets.map((p) => (
                <div
                  key={p.provider}
                  onClick={() => selectProviderCard(p)}
                  className="group p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800/40 hover:border-blue-400 dark:hover:border-blue-500/60 hover:bg-blue-50/30 dark:hover:bg-slate-800 transition-all cursor-pointer flex flex-col justify-between gap-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 min-w-0">
                      <ProviderIcon provider={p.provider} />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-400 truncate">
                          {p.label}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                          {p.domain_desc || p.imap_host || '手动输入服务器'}
                        </div>
                      </div>
                    </div>

                    <span className="shrink-0 px-2 py-0.5 rounded-md text-[10px] font-semibold bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300 group-hover:bg-blue-100 group-hover:text-blue-700 dark:group-hover:bg-blue-500/20 dark:group-hover:text-blue-300">
                      {p.badge || '授权码'}
                    </span>
                  </div>

                  {p.auth_url && (
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px]">
                      <span className="text-slate-400 dark:text-slate-500">
                        官方后台快捷入口
                      </span>
                      <a
                        href={p.auth_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 hover:underline"
                      >
                        <KeyRound className="w-3 h-3" />
                        <span>获取授权码</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        ) : tab === 'single' ? (
          <form
            onSubmit={handleSaveSingle}
            className="p-6 overflow-y-auto space-y-4 text-xs"
          >
            {/* 返回选择服务商导航栏 */}
            {!editingAccount && (
              <div className="flex items-center justify-between pb-1">
                <button
                  type="button"
                  onClick={() => setStep('pick')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>重新选择服务商</span>
                </button>

                <div className="flex items-center gap-2">
                  <ProviderIcon provider={provider} small />
                  <span className="font-semibold text-slate-800 dark:text-slate-200">
                    {currentPreset?.label || '自定义 IMAP'}
                  </span>
                </div>
              </div>
            )}

            {/* 官方授权码直达横幅卡片 */}
            {currentPreset && (currentPreset.auth_hint || currentPreset.auth_url) && (
              <div className="p-3.5 rounded-xl bg-blue-50/70 dark:bg-blue-950/40 border border-blue-200/80 dark:border-blue-800/60 space-y-2.5">
                <p className="text-slate-700 dark:text-slate-300 leading-relaxed text-[11px]">
                  {currentPreset.auth_hint}
                </p>

                {currentPreset.auth_url && (
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={currentPreset.auth_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shadow-2xs transition-colors"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      <span>
                        {currentPreset.auth_button_label || '直达获取授权码'}
                      </span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>

                    {currentPreset.secondary_url && (
                      <a
                        href={currentPreset.secondary_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-slate-200 dark:border-slate-700 text-xs font-medium transition-colors"
                      >
                        <span>{currentPreset.secondary_label || '安全设置'}</span>
                        <ExternalLink className="w-3 h-3 text-slate-400" />
                      </a>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div className="col-span-2 sm:col-span-1">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  邮箱地址 *
                </label>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => applyPresetByEmail(e.target.value)}
                  placeholder={
                    provider === 'gmail'
                      ? 'example@gmail.com'
                      : provider === 'qq'
                      ? '123456@qq.com'
                      : provider === '163'
                      ? 'example@163.com'
                      : 'name@domain.com'
                  }
                  className={inputCls}
                />
              </div>

              <div className="col-span-2 sm:col-span-1">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  左侧栏备注别名（选填）
                </label>
                <input
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="如：美区主号 / 小号 02"
                  className={inputCls}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-medium text-slate-700 dark:text-slate-300">
                  {provider === 'gmail'
                    ? '16 位应用专用密码 *'
                    : 'IMAP 客户端授权码 / 专用密码 *'}
                  {editingAccount && (
                    <span className="text-slate-400 dark:text-slate-500 font-normal ml-1">
                      （留空则保持原已加密密码不变）
                    </span>
                  )}
                </label>

                {currentPreset?.auth_url && (
                  <a
                    href={currentPreset.auth_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                  >
                    <span>去生成授权码</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>

              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required={!editingAccount}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={
                    editingAccount
                      ? '••••••••••••（如需更换请重新输入）'
                      : provider === 'gmail'
                      ? 'abcd efgh ijkl mnop（支持带空格直接粘贴）'
                      : '粘贴刚刚生成的授权码或专用密码'
                  }
                  className={`${inputCls} pr-9 font-mono`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  title={showPassword ? '隐藏密码' : '显示明文检查是否贴错'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showPassword ? (
                    <EyeOff className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  IMAP 服务器
                </label>
                <input
                  type="text"
                  required
                  value={imapHost}
                  onChange={(e) => setImapHost(e.target.value)}
                  placeholder="imap.example.com"
                  className={inputCls}
                />
              </div>
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  SSL 端口
                </label>
                <input
                  type="number"
                  required
                  value={imapPort}
                  onChange={(e) => setImapPort(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  网络路由策略
                </label>
                <select
                  value={proxyMode}
                  onChange={(e) => setProxyMode(e.target.value)}
                  className={inputCls}
                >
                  <option value="auto_proxy">
                    自动走全局代理（海外邮箱推荐）
                  </option>
                  <option value="direct">
                    强制直连（QQ / 163 防风控推荐）
                  </option>
                  <option value="custom">为此账号单独指定代理</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  首次同步拉取数量
                </label>
                <select
                  value={initialFetchLimit}
                  onChange={(e) => setInitialFetchLimit(Number(e.target.value))}
                  className={inputCls}
                >
                  <option value={20}>最新 20 封</option>
                  <option value={50}>最新 50 封（默认）</option>
                  <option value={100}>最新 100 封</option>
                  <option value={200}>最新 200 封</option>
                </select>
              </div>
            </div>

            {proxyMode === 'custom' && (
              <div>
                <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                  自定义代理地址
                </label>
                <input
                  type="text"
                  value={customProxy}
                  onChange={(e) => setCustomProxy(e.target.value)}
                  placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:10808"
                  className={`${inputCls} font-mono`}
                />
              </div>
            )}

            {editingAccount && (
              <label className="flex items-center gap-2 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-slate-300 dark:border-slate-600 text-blue-600"
                />
                <span className="text-slate-700 dark:text-slate-300 font-medium">
                  启用后台 IMAP IDLE 实时收件监听
                </span>
              </label>
            )}

            {/* 测试连接反馈 */}
            {testResult && (
              <div
                className={`p-3 rounded-xl border flex items-start gap-2 ${
                  testResult.success
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900 dark:bg-emerald-950/45 dark:border-emerald-800/60 dark:text-emerald-200'
                    : 'bg-rose-50 border-rose-200 text-rose-900 dark:bg-rose-950/45 dark:border-rose-800/60 dark:text-rose-200'
                }`}
              >
                {testResult.success ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                )}
                <div className="leading-relaxed">
                  {testResult.success ? (
                    <>
                      <div className="font-semibold">
                        连接与登录验证通过（耗时 {testResult.latency_ms} ms）
                      </div>
                      <div className="text-[11px] opacity-85">
                        收件箱共 {testResult.message_count} 封邮件 · 路由:{' '}
                        {testResult.effective_route} ·{' '}
                        {testResult.supports_idle ? '支持 IDLE 秒级推送' : '轮询模式'}
                      </div>
                    </>
                  ) : (
                    <div>{testResult.error}</div>
                  )}
                </div>
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
                {errorMsg}
              </div>
            )}

            {/* 底部按钮 */}
            <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
              <div>
                {editingAccount && (
                  <button
                    type="button"
                    onClick={handleDelete}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 font-medium cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>移除账号</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={testing || !email}
                  onClick={handleTest}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium disabled:opacity-50 cursor-pointer"
                >
                  {testing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <PlugZap className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  )}
                  <span>测试连接</span>
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
                >
                  {saving
                    ? '保存中...'
                    : editingAccount
                    ? '保存修改'
                    : '保存并启动监听'}
                </button>
              </div>
            </div>
          </form>
        ) : (
          <div className="p-6 overflow-y-auto space-y-4 text-xs">
            {/* 批量导入页顶部的常用授权码直达胶囊栏 */}
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                官方授权码 / 应用密码生成页快捷直达：
              </div>
              <div className="flex flex-wrap gap-2">
                {quickAuthPresets.map((p) => (
                  <a
                    key={p.provider}
                    href={p.auth_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/70 dark:bg-blue-500/15 dark:hover:bg-blue-500/25 dark:text-blue-300 dark:border-blue-500/30 font-medium transition-colors"
                  >
                    <KeyRound className="w-3 h-3" />
                    <span>{p.label} 授权码直达</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                ))}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 leading-relaxed">
              每行填写一个账号，自动根据邮箱域名匹配 IMAP 服务器与代理分流规则。支持分隔符{' '}
              <code className="px-1 py-0.5 bg-slate-200/70 dark:bg-slate-700 rounded">
                ----
              </code>
              、逗号、竖线、冒号或空格：
              <pre className="mt-1.5 text-[11px] font-mono text-slate-700 dark:text-slate-300">
{`sub01@gmail.com----abcd efgh ijkl mnop
sub02@gmail.com----wxyz abcd efgh ijkl
123456@qq.com----qq16charauthcode
demo@163.com----neteaseauthcode`}
              </pre>
            </div>

            <textarea
              rows={7}
              value={batchLines}
              onChange={(e) => setBatchLines(e.target.value)}
              placeholder="在此粘贴多行账号与应用专用密码/授权码..."
              className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none font-mono text-xs"
            />

            <div className="flex items-center justify-between">
              <label className="text-slate-600 dark:text-slate-300 font-medium">
                每个新账号首次拉取邮件数：
              </label>
              <select
                value={batchLimit}
                onChange={(e) => setBatchLimit(Number(e.target.value))}
                className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100"
              >
                <option value={20}>最新 20 封</option>
                <option value={50}>最新 50 封</option>
                <option value={100}>最新 100 封</option>
              </select>
            </div>

            {batchReport && (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 space-y-1">
                <div className="font-semibold text-slate-800 dark:text-slate-200">
                  成功导入 {batchReport.created_count} 个账号
                  {batchReport.failed_count > 0 &&
                    `，失败 ${batchReport.failed_count} 个`}
                </div>
                {batchReport.failed?.map((f, idx) => (
                  <div
                    key={idx}
                    className="text-rose-600 dark:text-rose-400 text-[11px]"
                  >
                    · {f.line}: {f.error}
                  </div>
                ))}
              </div>
            )}

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800/60 text-rose-800 dark:text-rose-300">
                {errorMsg}
              </div>
            )}

            <div className="pt-2 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
              >
                关闭
              </button>
              <button
                type="button"
                disabled={saving || !batchLines.trim()}
                onClick={handleBatchImport}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
              >
                {saving ? '正在批量导入...' : '一键导入并启动全部监听'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

const ProviderIcon: React.FC<{ provider: string; small?: boolean }> = ({
  provider,
  small,
}) => {
  const size = small ? 'w-5 h-5 text-[10px]' : 'w-9 h-9 text-xs';
  switch (provider) {
    case 'gmail':
      return (
        <div
          className={`${size} rounded-xl bg-rose-50 text-rose-600 border border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-400 dark:border-rose-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          M
        </div>
      );
    case 'qq':
    case 'exmail_qq':
      return (
        <div
          className={`${size} rounded-xl bg-amber-50 text-amber-600 border border-amber-200/80 dark:bg-amber-500/15 dark:text-amber-400 dark:border-amber-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          QQ
        </div>
      );
    case '163':
    case '126':
      return (
        <div
          className={`${size} rounded-xl bg-red-50 text-red-600 border border-red-200/80 dark:bg-red-500/15 dark:text-red-400 dark:border-red-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          網
        </div>
      );
    case 'icloud':
      return (
        <div
          className={`${size} rounded-xl bg-sky-50 text-sky-600 border border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-400 dark:border-sky-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          iC
        </div>
      );
    case 'outlook':
      return (
        <div
          className={`${size} rounded-xl bg-blue-50 text-blue-600 border border-blue-200/80 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          O
        </div>
      );
    case 'yahoo':
      return (
        <div
          className={`${size} rounded-xl bg-purple-50 text-purple-600 border border-purple-200/80 dark:bg-purple-500/15 dark:text-purple-400 dark:border-purple-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          Y!
        </div>
      );
    case 'yandex':
      return (
        <div
          className={`${size} rounded-xl bg-orange-50 text-orange-600 border border-orange-200/80 dark:bg-orange-500/15 dark:text-orange-400 dark:border-orange-500/30 font-bold flex items-center justify-center shrink-0`}
        >
          Ya
        </div>
      );
    default:
      return (
        <div
          className={`${size} rounded-xl bg-slate-100 text-slate-600 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700 font-bold flex items-center justify-center shrink-0`}
        >
          @
        </div>
      );
  }
};
