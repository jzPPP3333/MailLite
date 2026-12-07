import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  PlugZap,
  Eye,
  EyeOff,
  ExternalLink,
  KeyRound,
  ArrowLeft,
} from 'lucide-react';
import {
  api,
  type Account,
  type ProviderPreset,
  type TestConnectionResult,
} from '../../api/client';
import { useI18n } from '../../i18n';
import { ProviderBadge } from '../ProviderBadge';
import { FullSyncSection } from './FullSyncSection';

export interface SingleAccountFormProps {
  editingAccount: Account | null;
  selectedPreset: ProviderPreset | null;
  presets: ProviderPreset[];
  localizedPresets: ProviderPreset[];
  onBackToPicker: () => void;
  onSaved: () => void;
  onClose: () => void;
}

export const SingleAccountForm: React.FC<SingleAccountFormProps> = ({
  editingAccount,
  selectedPreset,
  presets,
  localizedPresets,
  onBackToPicker,
  onSaved,
  onClose,
}) => {
  const { tr } = useI18n();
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

  const initializedTargetKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const targetKey = editingAccount
      ? `edit:${editingAccount.id}`
      : `preset:${selectedPreset?.provider ?? ''}`;
    if (initializedTargetKeyRef.current === targetKey) {
      return;
    }
    initializedTargetKeyRef.current = targetKey;

    setTestResult(null);
    setErrorMsg('');
    setShowPassword(false);

    if (editingAccount) {
      setEmail(editingAccount.email);
      setDisplayName(editingAccount.display_name);
      setProvider(editingAccount.provider);
      setImapHost(editingAccount.imap_host);
      setImapPort(editingAccount.imap_port);
      setPassword('');
      setProxyMode(editingAccount.proxy_mode);
      setCustomProxy(editingAccount.custom_proxy);
      setInitialFetchLimit(
        editingAccount.initial_fetch_limit === -1
          ? -1
          : editingAccount.initial_fetch_limit || 50
      );
      setEnabled(editingAccount.enabled);
    } else if (selectedPreset) {
      setEmail('');
      setDisplayName('');
      setProvider(selectedPreset.provider);
      setImapHost(selectedPreset.imap_host);
      setImapPort(selectedPreset.imap_port || 993);
      setPassword('');
      setProxyMode(selectedPreset.default_proxy_mode || 'direct');
      setCustomProxy('');
      setInitialFetchLimit(50);
      setEnabled(true);
    }
  }, [editingAccount, selectedPreset]);

  const currentPreset = localizedPresets.find((x) => x.provider === provider);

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
    else if (
      domain === 'icloud.com' ||
      domain === 'me.com' ||
      domain === 'mac.com'
    )
      matched = 'icloud';
    else if (
      domain === 'outlook.com' ||
      domain === 'hotmail.com' ||
      domain === 'live.com'
    )
      matched = 'outlook';
    else if (domain === 'yahoo.com' || domain === 'ymail.com')
      matched = 'yahoo';
    else if (domain === 'yandex.com' || domain === 'yandex.ru')
      matched = 'yandex';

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
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : tr('测试请求失败', 'Connection test failed')
      );
    } finally {
      setTesting(false);
    }
  };

  const handleSaveSingle = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    try {
      const limitNum = Number(initialFetchLimit);
      const payload = {
        email,
        display_name: displayName,
        provider,
        imap_host: imapHost,
        imap_port: Number(imapPort) || 993,
        password,
        proxy_mode: proxyMode,
        custom_proxy: customProxy,
        initial_fetch_limit: limitNum < 0 ? -1 : limitNum || 50,
        enabled,
      };
      if (editingAccount) {
        await api.updateAccount(editingAccount.id, payload);
      } else {
        await api.createAccount(payload);
      }
      onSaved();
      onClose();
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : tr('保存失败', 'Failed to save')
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    if (
      !window.confirm(
        tr(
          `确认移除邮箱 ${editingAccount.email} 及其本地缓存邮件吗？`,
          `Remove mailbox ${editingAccount.email} and its locally cached messages?`
        )
      )
    ) {
      return;
    }
    setSaving(true);
    try {
      await api.deleteAccount(editingAccount.id);
      onSaved();
      onClose();
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof Error ? err.message : tr('删除失败', 'Failed to delete')
      );
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:border-blue-500 outline-none';

  return (
    <form
      onSubmit={handleSaveSingle}
      className="p-6 overflow-y-auto space-y-4 text-xs"
    >
      {!editingAccount && (
        <div className="flex items-center justify-between pb-1">
          <button
            type="button"
            onClick={onBackToPicker}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>{tr('重新选择服务商', 'Change Provider')}</span>
          </button>

          <div className="flex items-center gap-2">
            <ProviderBadge provider={provider} size="sm" />
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {currentPreset?.label || tr('自定义 IMAP', 'Custom IMAP')}
            </span>
          </div>
        </div>
      )}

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
                  {currentPreset.auth_button_label ||
                    tr('获取授权码', 'Get App Password')}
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
                  <span>
                    {currentPreset.secondary_label ||
                      tr('安全设置', 'Security Settings')}
                  </span>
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
            {tr('邮箱地址 *', 'Email Address *')}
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
            {tr('左侧栏备注别名（选填）', 'Display Alias (Optional)')}
          </label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder={tr('如：美区主号 / 工作 02', 'e.g. Primary US / Work 02')}
            className={inputCls}
          />
        </div>
      </div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="font-medium text-slate-700 dark:text-slate-300">
            {provider === 'gmail'
              ? tr('16 位应用专用密码 *', '16-char App Password *')
              : tr(
                  'IMAP 客户端授权码 / 专用密码 *',
                  'IMAP App Password / Auth Code *'
                )}
            {editingAccount && (
              <span className="text-slate-400 dark:text-slate-500 font-normal ml-1">
                {tr(
                  '（留空则保持原已加密密码不变）',
                  '(Leave blank to keep existing encrypted password)'
                )}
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
              <span>{tr('去生成授权码', 'Generate App Password')}</span>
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
                ? tr(
                    '••••••••••••（如需更换请重新输入）',
                    '•••••••••••• (Enter new password to replace)'
                  )
                : provider === 'gmail'
                ? tr(
                    'abcd efgh ijkl mnop（支持带空格直接粘贴）',
                    'abcd efgh ijkl mnop (spaces stripped automatically)'
                  )
                : tr('粘贴应用专用密码或授权码', 'Paste your app password or auth code')
            }
            className={`${inputCls} pr-9 font-mono`}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            title={
              showPassword
                ? tr('隐藏密码', 'Hide password')
                : tr('显示密码', 'Show password')
            }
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
            {tr('IMAP 服务器', 'IMAP Server')}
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
            {tr('SSL 端口', 'SSL Port')}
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
            {tr('网络路由策略', 'Network Routing')}
          </label>
          <select
            value={proxyMode}
            onChange={(e) => setProxyMode(e.target.value)}
            className={inputCls}
          >
            <option value="auto_proxy">
              {tr(
                '自动走全局代理（海外邮箱推荐）',
                'Auto Proxy (Recommended for Gmail/Global)'
              )}
            </option>
            <option value="direct">
              {tr(
                '强制直连（QQ / 163 防风控推荐）',
                'Direct Connection (Best for Domestic Mail)'
              )}
            </option>
            <option value="custom">
              {tr('为此账号单独指定代理', 'Custom Proxy for This Account')}
            </option>
          </select>
        </div>

        <div>
          <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
            {tr('首次同步拉取数量', 'Initial Sync Limit')}
          </label>
          <select
            value={initialFetchLimit}
            onChange={(e) => setInitialFetchLimit(Number(e.target.value))}
            className={inputCls}
          >
            <option value={20}>{tr('最新 20 封', 'Latest 20 emails')}</option>
            <option value={50}>
              {tr('最新 50 封（默认）', 'Latest 50 emails (Default)')}
            </option>
            <option value={100}>{tr('最新 100 封', 'Latest 100 emails')}</option>
            <option value={200}>{tr('最新 200 封', 'Latest 200 emails')}</option>
            <option value={500}>{tr('最新 500 封', 'Latest 500 emails')}</option>
            <option value={-1}>
              {tr('全部邮件（按批倒序回填）', 'All emails (batched backfill)')}
            </option>
          </select>
        </div>
      </div>

      {editingAccount && (
        <FullSyncSection
          editingAccount={editingAccount}
          enabled={enabled}
          onTriggered={() => {
            setInitialFetchLimit(-1);
            onSaved();
          }}
          onError={setErrorMsg}
        />
      )}

      {proxyMode === 'custom' && (
        <div>
          <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
            {tr('自定义代理地址', 'Custom Proxy URL')}
          </label>
          <input
            type="text"
            value={customProxy}
            onChange={(e) => setCustomProxy(e.target.value)}
            placeholder={tr(
              'http://127.0.0.1:7890 或 socks5://127.0.0.1:10808',
              'http://127.0.0.1:7890 or socks5://127.0.0.1:10808'
            )}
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
            {tr(
              '启用后台 IMAP IDLE 实时收件监听',
              'Enable background IMAP IDLE live listening'
            )}
          </span>
        </label>
      )}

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
                  {tr(
                    `连接与登录验证通过（耗时 ${testResult.latency_ms} ms）`,
                    `Connection & login verified (${testResult.latency_ms} ms)`
                  )}
                </div>
                <div className="text-[11px] opacity-85">
                  {tr(
                    `收件箱共 ${testResult.message_count} 封邮件 · 路由: ${testResult.effective_route} · ${
                      testResult.supports_idle ? '支持 IDLE 实时推送' : '轮询模式'
                    }`,
                    `Inbox: ${testResult.message_count} messages · Route: ${testResult.effective_route} · ${
                      testResult.supports_idle
                        ? 'IDLE Push Supported'
                        : 'Polling Mode'
                    }`
                  )}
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

      <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
        <div>
          {editingAccount && (
            <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/15 font-medium cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{tr('移除账号', 'Remove Account')}</span>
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
            <span>{tr('测试连接', 'Test Connection')}</span>
          </button>

          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium disabled:opacity-50 cursor-pointer"
          >
            {saving
              ? tr('保存中...', 'Saving...')
              : editingAccount
              ? tr('保存修改', 'Save Changes')
              : tr('保存并启动监听', 'Save & Start Listening')}
          </button>
        </div>
      </div>
    </form>
  );
};
