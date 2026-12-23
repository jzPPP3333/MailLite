import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type AccountShare,
  type CreateAccountShareResponse,
} from '../api/client';
import { useI18n } from '../i18n';

import {
  applyShareRevoked,
  buildShareLink,
  copyShareLink as copyShareLinkRaw,
  resolveShareStatus,
  type ShareStatus,
} from '../utils/shareLinks';

export { applyShareRevoked, buildShareLink, resolveShareStatus, type ShareStatus };

export async function copyShareLink(
  url: string,
  writer: (text: string) => Promise<boolean> = copyText
): Promise<boolean> {
  return copyShareLinkRaw(url, writer);
}

export interface ShareLinksModalProps {
  open: boolean;
  accounts: Account[];
  initialAccountId?: number | null;
  onClose: () => void;
}

function uniqueEmails(list: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const email = (raw || '').trim().toLowerCase();
    if (!email || !email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    out.push(email);
  }
  return out;
}

function formatDateTime(raw?: string | null): string {
  if (!raw) return '—';
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleString();
}

export const ShareLinksModal: React.FC<ShareLinksModalProps> = ({
  open,
  accounts,
  initialAccountId,
  onClose,
}) => {
  const { tr } = useI18n();
  const [accountId, setAccountId] = useState<number>(() => {
    if (initialAccountId && accounts.some((acc) => acc.id === initialAccountId)) {
      return initialAccountId;
    }
    return accounts[0]?.id || 0;
  });
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const [selected, setSelected] = useState<string[]>(() => {
    const preferred =
      initialAccountId && accounts.some((acc) => acc.id === initialAccountId)
        ? initialAccountId
        : accounts[0]?.id || 0;
    const acc = accounts.find((item) => item.id === preferred) || null;
    return uniqueEmails([acc?.email]);
  });
  const [extraRecipients, setExtraRecipients] = useState<string[]>([]);
  const [customRecipient, setCustomRecipient] = useState('');
  const [label, setLabel] = useState('');
  const [otpOnly, setOtpOnly] = useState(true);
  const [ttlSeconds, setTtlSeconds] = useState(3600);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreateAccountShareResponse | null>(null);
  const [copied, setCopied] = useState(false);
  const [shares, setShares] = useState<AccountShare[]>([]);
  const [loadingShares, setLoadingShares] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState('');

  const selectedAccount = useMemo(
    () => accounts.find((acc) => acc.id === accountId) || null,
    [accounts, accountId]
  );
  const generatedRecipients = useMemo(
    () =>
      uniqueEmails([
        selectedAccount?.email,
        ...(selectedAccount?.identities || []).map((ident) => ident.email),
      ]),
    [selectedAccount]
  );
  const allRecipients = useMemo(
    () => uniqueEmails([...generatedRecipients, ...extraRecipients]),
    [generatedRecipients, extraRecipients]
  );
  const catchallDomain = (selectedAccount?.catchall_domain || '')
    .trim()
    .toLowerCase()
    .replace(/^@+/, '');

  const refreshShares = async () => {
    setLoadingShares(true);
    try {
      const list = await api.listShares();
      setShares(Array.isArray(list) ? list : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingShares(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    const preferred =
      initialAccountId && accounts.some((acc) => acc.id === initialAccountId)
        ? initialAccountId
        : accounts[0]?.id || 0;
    setAccountId(preferred);
    setLabel('');
    setOtpOnly(true);
    setTtlSeconds(3600);
    setCreated(null);
    setCopied(false);
    setError('');
    void refreshShares();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialAccountId]);

  useEffect(() => {
    if (!open) return;
    const acc = accounts.find((item) => item.id === accountId) || null;
    const base = uniqueEmails([acc?.email]);
    setSelected(base);
    setExtraRecipients([]);
    setCustomRecipient('');
    setCreated(null);
    setCopied(false);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, open]);

  if (!open) return null;

  const handleToggleRecipient = (email: string) => {
    setSelected((prev) =>
      prev.includes(email) ? prev.filter((item) => item !== email) : [...prev, email]
    );
  };

  const handleAddCustomRecipient = () => {
    const raw = customRecipient.trim().toLowerCase();
    if (!catchallDomain) return;
    if (!raw) return;
    const candidate = raw.includes('@') ? raw : `${raw}@${catchallDomain}`;
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate);
    if (!valid || !candidate.endsWith(`@${catchallDomain}`)) {
      setError(
        tr(
          `请输入 @${catchallDomain} 下的合法子地址，例如 user1@${catchallDomain}`,
          `Enter a valid sub-address under @${catchallDomain}, e.g. user1@${catchallDomain}`
        )
      );
      return;
    }
    setError('');
    setExtraRecipients((prev) =>
      prev.includes(candidate) ? prev : [...prev, candidate]
    );
    setSelected((prev) => (prev.includes(candidate) ? prev : [...prev, candidate]));
    setCustomRecipient('');
  };

  const handleCreate = async () => {
    if (!selectedAccount || creating) return;
    const recipients = uniqueEmails(selected);
    if (recipients.length === 0) {
      setError(
        tr('请至少选择 1 个授权收件邮箱地址', 'Select at least one allowed recipient address')
      );
      return;
    }
    setCreating(true);
    setError('');
    try {
      const result = await api.createShare({
        account_id: selectedAccount.id,
        label: label.trim(),
        allowed_recipients: recipients,
        otp_only: otpOnly,
        ttl_seconds: ttlSeconds,
      });
      setCreated(result);
      setCopied(false);
      setShares((prev) => [result.share, ...prev.filter((item) => item.id !== result.share.id)]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async () => {
    if (!created) return;
    const url = buildShareLink(window.location.origin, created.share_path || created.token);
    const ok = await copyShareLink(url);
    setCopied(ok);
  };

  const handleRevoke = async (share: AccountShare) => {
    if (busyId !== null) return;
    setBusyId(share.id);
    setError('');
    try {
      await api.revokeShare(share.id);
      setShares((prev) => applyShareRevoked(prev, share.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (share: AccountShare) => {
    if (busyId !== null) return;
    setBusyId(share.id);
    setError('');
    try {
      await api.deleteShare(share.id);
      setShares((prev) => prev.filter((item) => item.id !== share.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const statusText = (status: ShareStatus) =>
    status === 'active'
      ? tr('生效中', 'Active')
      : status === 'expired'
        ? tr('已过期', 'Expired')
        : tr('已吊销', 'Revoked');

  const statusClass = (status: ShareStatus) =>
    status === 'active'
      ? 'bg-emerald-500/15 text-emerald-500 border-emerald-500/30'
      : status === 'expired'
        ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
        : 'bg-rose-500/15 text-rose-500 border-rose-500/30';

  const fullCreatedLink = created
    ? buildShareLink(
        typeof window !== 'undefined' ? window.location.origin : '',
        created.share_path || created.token
      )
    : '';

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/50 p-3 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      data-testid="share-links-modal"
      data-mh-modal-open="1"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[92vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-black/10 bg-white shadow-2xl dark:border-white/10 dark:bg-[#1a1a1f] dark:text-zinc-100">
        <header className="flex items-center justify-between gap-3 border-b border-black/10 px-5 py-4 dark:border-white/10">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-blue-500" />
            <div>
              <h2 className="text-base font-semibold">
                {tr('免密只读临时分享', 'Read-only Temporary Share')}
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                {tr(
                  '外部访客无需登录，仅可查看白名单收件人的增量邮件',
                  'Guests need no login and only see incremental mail for allowed recipients'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-500 hover:bg-black/5 dark:hover:bg-white/10"
            aria-label={tr('关闭', 'Close')}
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-600 dark:text-rose-300">
              {error}
            </div>
          )}

          <section className="space-y-3 rounded-xl border border-black/10 p-4 dark:border-white/10">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('分享账号', 'Account')}
                </span>
                <select
                  value={accountId}
                  onChange={(e) => setAccountId(Number(e.target.value) || 0)}
                  className="w-full rounded-lg border border-black/10 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-white/15"
                >
                  {accounts.length === 0 && <option value={0}>{tr('暂无账号', 'No accounts')}</option>}
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.email}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('备注名称（可选）', 'Label (optional)')}
                </span>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  maxLength={80}
                  placeholder={tr('例如：给临时助手的收件链接', 'e.g. temp assistant inbox')}
                  className="w-full rounded-lg border border-black/10 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-white/15"
                />
              </label>
            </div>

            <div className="space-y-2">
              <div className="text-sm text-zinc-500 dark:text-zinc-400">
                {tr('授权收件邮箱白名单（任意邮件含其他收件人将被拦截）', 'Allowed recipients (mail with any other recipient is blocked)')}
              </div>
              <div className="flex flex-wrap gap-2" data-testid="share-recipient-list">
                {allRecipients.map((email) => {
                  const checked = selected.includes(email);
                  return (
                    <button
                      type="button"
                      key={email}
                      onClick={() => handleToggleRecipient(email)}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                        checked
                          ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-300'
                          : 'border-black/10 text-zinc-500 dark:border-white/15 dark:text-zinc-400'
                      }`}
                      aria-pressed={checked}
                    >
                      {checked && <Check className="h-3.5 w-3.5" />}
                      {email}
                    </button>
                  );
                })}
                {allRecipients.length === 0 && (
                  <span className="text-xs text-zinc-500">{tr('该账号暂无可用邮箱', 'No recipients available')}</span>
                )}
              </div>
              {catchallDomain && (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={customRecipient}
                    onChange={(e) => setCustomRecipient(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddCustomRecipient();
                      }
                    }}
                    placeholder={`user1@${catchallDomain}`}
                    className="min-w-[180px] flex-1 rounded-lg border border-black/10 bg-transparent px-3 py-1.5 text-xs outline-none focus:border-blue-500 dark:border-white/15"
                  />
                  <button
                    type="button"
                    onClick={handleAddCustomRecipient}
                    className="inline-flex items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1.5 text-xs hover:border-blue-500 dark:border-white/15"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {tr('添加子地址', 'Add sub-address')}
                  </button>
                </div>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('有效期', 'Expires in')}
                </span>
                <select
                  value={ttlSeconds}
                  onChange={(e) => setTtlSeconds(Number(e.target.value) || 3600)}
                  className="w-full rounded-lg border border-black/10 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-500 dark:border-white/15"
                >
                  <option value={900}>{tr('15 分钟', '15 minutes')}</option>
                  <option value={3600}>{tr('1 小时', '1 hour')}</option>
                  <option value={86400}>{tr('24 小时', '24 hours')}</option>
                  <option value={604800}>{tr('7 天', '7 days')}</option>
                  <option value={2592000}>{tr('30 天（上限）', '30 days (max)')}</option>
                </select>
              </label>
              <div className="space-y-1 text-sm">
                <span className="text-zinc-500 dark:text-zinc-400">
                  {tr('内容范围', 'Content scope')}
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setOtpOnly(true)}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      otpOnly
                        ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-300'
                        : 'border-black/10 text-zinc-500 dark:border-white/15'
                    }`}
                  >
                    {tr('仅验证码与验证链接', 'Codes & verification links only')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setOtpOnly(false)}
                    className={`rounded-lg border px-3 py-2 text-xs ${
                      !otpOnly
                        ? 'border-blue-500 bg-blue-500/10 text-blue-600 dark:text-blue-300'
                        : 'border-black/10 text-zinc-500 dark:border-white/15'
                    }`}
                  >
                    {tr('含纯文本正文', 'Include plain text body')}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                {tr('仅捕获创建后的新邮件，历史邮件不会出现', 'Only new mail after creation is included')}
              </span>
              <button
                type="button"
                onClick={() => void handleCreate()}
                disabled={creating || !selectedAccount || uniqueEmails(selected).length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {creating ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Link2 className="h-4 w-4" />
                )}
                {creating ? tr('生成中…', 'Creating…') : tr('生成临时分享链接', 'Create share link')}
              </button>
            </div>
          </section>

          {created && (
            <section
              className="space-y-2 rounded-xl border border-blue-500/30 bg-blue-500/10 p-4"
              data-testid="share-created-result"
            >
              <div className="text-sm font-semibold text-blue-600 dark:text-blue-300">
                {tr('分享链接已生成（明文令牌仅本次展示，请立即复制）', 'Share link created (token is shown once, copy it now)')}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code
                  data-testid="share-created-link"
                  className="min-w-0 flex-1 break-all rounded-lg border border-blue-500/20 bg-white/70 px-3 py-2 text-xs dark:bg-black/30"
                >
                  {fullCreatedLink}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white"
                >
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? tr('已复制', 'Copied') : tr('一键复制分享链接', 'Copy share link')}
                </button>
              </div>
              <div className="text-xs text-zinc-500 dark:text-zinc-400">
                {tr('路径：', 'Path: ')}
                <span className="font-mono">{created.share_path}</span>
              </div>
            </section>
          )}

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">{tr('现有分享记录', 'Existing shares')}</h3>
              <button
                type="button"
                onClick={() => void refreshShares()}
                className="inline-flex items-center gap-1 rounded-lg border border-black/10 px-2.5 py-1 text-xs text-zinc-500 hover:border-blue-500 dark:border-white/15"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingShares ? 'animate-spin' : ''}`} />
                {tr('刷新', 'Refresh')}
              </button>
            </div>
            {shares.length === 0 ? (
              <div className="rounded-xl border border-dashed border-black/10 px-3 py-6 text-center text-xs text-zinc-500 dark:border-white/15">
                {loadingShares ? tr('加载中…', 'Loading…') : tr('暂无分享记录', 'No shares yet')}
              </div>
            ) : (
              <div className="space-y-2">
                {shares.map((share) => {
                  const status = resolveShareStatus(share);
                  const account = accounts.find((acc) => acc.id === share.account_id);
                  const busy = busyId === share.id;
                  return (
                    <div
                      key={share.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-black/10 px-3 py-2.5 text-xs dark:border-white/10"
                      data-testid={`share-row-${share.id}`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`rounded-full border px-2 py-0.5 ${statusClass(status)}`}>
                            {statusText(status)}
                          </span>
                          <span className="font-mono text-zinc-500">{share.token_prefix}</span>
                          <span className="truncate font-medium">
                            {share.label || account?.email || `#${share.account_id}`}
                          </span>
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400">
                          {account?.email ? `${account.email} · ` : ''}
                          {tr('收件人：', 'Recipients: ')}
                          {share.allowed_recipients.join(', ')}
                        </div>
                        <div className="text-zinc-500 dark:text-zinc-400">
                          {share.otp_only ? tr('仅验证码', 'OTP only') : tr('含纯文本', 'Plain text')} ·{' '}
                          {tr('访问 ', 'Visits ')}
                          {share.access_count} · {tr('过期于 ', 'Expires ')}
                          {formatDateTime(share.expires_at)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {status === 'active' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRevoke(share)}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 px-2.5 py-1.5 text-amber-600 hover:bg-amber-500/10 disabled:opacity-50 dark:text-amber-300"
                          >
                            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Ban className="h-3.5 w-3.5" />}
                            {tr('吊销', 'Revoke')}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDelete(share)}
                          className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 py-1.5 text-rose-600 hover:bg-rose-500/10 disabled:opacity-50 dark:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          {tr('移除', 'Remove')}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};

export default ShareLinksModal;
