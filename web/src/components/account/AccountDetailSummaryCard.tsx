import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Copy,
  Globe,
  KeyRound,
  Mail,
  RefreshCw,
  Send,
  Server,
} from 'lucide-react';
import { copyText, type Account, type ProviderPreset } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import {
  formatAccountExactDateTime,
  resolveAccountAuthSummary,
  resolveAccountProxySummary,
  resolveAccountStatusBadge,
  resolveAccountSyncPolicySummary,
} from '../../utils/accountDetail';
import { formatLocalizedRelativeTime } from '../../utils/time';
import { AccountStatusDot, ProviderBadge } from '../ProviderBadge';

export interface AccountDetailSummaryCardProps {
  account: Account;
  preset?: ProviderPreset;
  onSyncAccount?: (id: number) => void;
}

export const AccountDetailSummaryCard: React.FC<AccountDetailSummaryCardProps> = ({
  account,
  preset,
  onSyncAccount,
}) => {
  const { isEn, tr } = useI18n();
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [triggeringSync, setTriggeringSync] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (copyTimerRef.current) {
      clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
    if (syncTimerRef.current) {
      clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    setCopiedEmail(false);
    setTriggeringSync(false);
  }, [account.id]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      if (syncTimerRef.current) {
        clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
      }
    };
  }, []);

  const statusBadge = resolveAccountStatusBadge(account, tr);
  const authSummary = resolveAccountAuthSummary(account, tr);
  const proxySummary = resolveAccountProxySummary(account, tr);
  const syncPolicySummary = resolveAccountSyncPolicySummary(account, tr);
  const lastSyncRel = account.last_sync_at
    ? formatLocalizedRelativeTime(account.last_sync_at, isEn)
    : '';
  const lastSyncExact = formatAccountExactDateTime(account.last_sync_at, isEn);
  const createdExact = formatAccountExactDateTime(account.created_at, isEn);

  const badgeToneCls =
    statusBadge.tone === 'emerald'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30'
      : statusBadge.tone === 'blue'
      ? 'bg-sky-50 text-sky-700 border-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30'
      : statusBadge.tone === 'rose'
      ? 'bg-rose-50 text-rose-700 border-rose-200/80 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30'
      : 'bg-slate-100 text-slate-600 border-slate-200/80 dark:bg-white/[0.07] dark:text-tg-muted dark:border-white/[0.1]';

  const handleCopyEmail = async () => {
    await copyText(account.email);
    setCopiedEmail(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedEmail(false), 1600);
  };

  const handleSyncNow = () => {
    if (!onSyncAccount) return;
    setTriggeringSync(true);
    onSyncAccount(account.id);
    if (syncTimerRef.current) clearTimeout(syncTimerRef.current);
    syncTimerRef.current = setTimeout(() => setTriggeringSync(false), 1200);
  };

  const isSyncSpinning = triggeringSync || account.status === 'syncing';
  const smtpEndpoint =
    account.smtp_host && account.smtp_host.trim()
      ? `${account.smtp_host.trim()}:${account.smtp_port && account.smtp_port > 0 ? account.smtp_port : 465}`
      : tr('按服务商自动推导', 'Auto-inferred by provider');

  return (
    <div
      data-account-detail-card={account.id}
      className="rounded-xl border border-slate-200/90 dark:border-white/[0.09] bg-slate-50/75 dark:bg-tg-canvas/65 p-3.5 space-y-3"
    >
      {/* 身份与实时状态行 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <ProviderBadge provider={account.provider} />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                data-privacy="identity"
                className="font-semibold text-[13px] text-slate-900 dark:text-tg-text truncate"
              >
                {account.display_name || account.email}
              </span>
              {preset?.label && (
                <span className="shrink-0 px-1.5 py-[0.5px] rounded bg-slate-200/75 dark:bg-white/[0.08] text-[10px] font-medium text-slate-600 dark:text-tg-muted">
                  {preset.label}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 mt-0.5 min-w-0">
              <span
                data-privacy="identity"
                className="text-[11px] font-mono text-slate-500 dark:text-tg-subtle truncate select-text"
              >
                {account.email}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyEmail()}
                title={copiedEmail ? tr('已复制邮箱地址', 'Copied') : tr('复制邮箱地址', 'Copy email address')}
                className="p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 dark:text-tg-subtle dark:hover:text-white dark:hover:bg-white/10 transition-colors cursor-pointer shrink-0"
              >
                {copiedEmail ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-medium ${badgeToneCls}`}
          >
            <AccountStatusDot status={account.status} error={account.last_error} />
            <span>{statusBadge.label}</span>
          </span>

          {onSyncAccount && account.enabled && (
            <button
              type="button"
              onClick={handleSyncNow}
              title={tr('立即同步此邮箱', 'Sync this mailbox now')}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-200/90 dark:border-white/[0.1] bg-white hover:bg-slate-100/80 dark:bg-tg-elevated dark:hover:bg-tg-hover text-[11px] font-medium text-slate-700 dark:text-tg-text transition-colors cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${isSyncSpinning ? 'animate-spin text-tg-accent dark:text-tg-accent-soft' : ''}`}
              />
              <span>{tr('同步', 'Sync')}</span>
            </button>
          )}
        </div>
      </div>

      {/* 结构化详情网格：无需展开高级选项即可一览全部连接与同步详情 */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2.5 border-t border-slate-200/75 dark:border-white/[0.08]">
        <div className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-tg-panel/70 border border-slate-200/60 dark:border-white/[0.06] space-y-0.5 min-w-0">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400 dark:text-tg-subtle">
            <KeyRound className="w-3 h-3 shrink-0" />
            <span>{tr('认证方式', 'Authentication')}</span>
          </div>
          <div className="text-[11.5px] font-semibold text-slate-800 dark:text-tg-text truncate">
            {authSummary.title}
          </div>
          <div
            title={authSummary.detail}
            className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate"
          >
            {authSummary.detail}
          </div>
        </div>

        <div className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-tg-panel/70 border border-slate-200/60 dark:border-white/[0.06] space-y-0.5 min-w-0">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400 dark:text-tg-subtle">
            <Mail className="w-3 h-3 shrink-0" />
            <span>{tr('邮件与同步策略', 'Messages & Sync')}</span>
          </div>
          <div className="text-[11.5px] font-semibold text-slate-800 dark:text-tg-text tabular-nums truncate">
            {tr(
              `共 ${account.total_count} 封 · ${account.unread_count} 未读`,
              `${account.total_count} total · ${account.unread_count} unread`
            )}
          </div>
          <div className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate">
            {syncPolicySummary}
          </div>
        </div>

        <div className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-tg-panel/70 border border-slate-200/60 dark:border-white/[0.06] space-y-0.5 min-w-0">
          <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400 dark:text-tg-subtle">
            <Server className="w-3 h-3 shrink-0" />
            <span>{tr('收信服务器 (IMAP)', 'Incoming (IMAP)')}</span>
          </div>
          <div className="text-[11.5px] font-mono font-medium text-slate-800 dark:text-tg-text truncate select-text">
            {account.imap_host}:{account.imap_port}
          </div>
          <div className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate">
            {account.enabled
              ? tr('已启用后台实时收件监听', 'Background IDLE enabled')
              : tr('后台监听已暂停', 'Background listening paused')}
          </div>
        </div>

        {!IS_LITE_EDITION ? (
          <div className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-tg-panel/70 border border-slate-200/60 dark:border-white/[0.06] space-y-0.5 min-w-0">
            <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400 dark:text-tg-subtle">
              <Send className="w-3 h-3 shrink-0" />
              <span>{tr('发信服务器 (SMTP)', 'Outgoing (SMTP)')}</span>
            </div>
            <div className="text-[11.5px] font-mono font-medium text-slate-800 dark:text-tg-text truncate select-text">
              {smtpEndpoint}
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate">
              {tr('代理：', 'Proxy: ')}
              {proxySummary}
            </div>
          </div>
        ) : (
          <div className="px-2.5 py-2 rounded-lg bg-white/80 dark:bg-tg-panel/70 border border-slate-200/60 dark:border-white/[0.06] space-y-0.5 min-w-0">
            <div className="flex items-center gap-1 text-[10.5px] font-medium text-slate-400 dark:text-tg-subtle">
              <Globe className="w-3 h-3 shrink-0" />
              <span>{tr('连接代理路由', 'Proxy Routing')}</span>
            </div>
            <div className="text-[11.5px] font-medium text-slate-800 dark:text-tg-text truncate">
              {proxySummary}
            </div>
            <div className="text-[10.5px] text-slate-500 dark:text-tg-muted truncate">
              {tr('Lite 纯收件模式（零 SMTP 发信）', 'Lite receive-only mode')}
            </div>
          </div>
        )}
      </div>

      {/* 底部时间元信息条 */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[10.5px] text-slate-500 dark:text-tg-subtle px-0.5">
        <span
          title={lastSyncExact || undefined}
          className="inline-flex items-center gap-1 tabular-nums"
        >
          <Clock className="w-3 h-3 shrink-0 opacity-75" />
          <span>
            {tr('最近同步：', 'Last sync: ')}
            {lastSyncRel || tr('尚未同步', 'Never')}
          </span>
        </span>
        {createdExact && (
          <span className="tabular-nums">
            {tr('添加于 ', 'Added ')}
            {createdExact}
          </span>
        )}
      </div>
    </div>
  );
};
