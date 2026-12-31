import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCheck,
  Clock,
  Code2,
  ListTodo,
  CalendarDays,
  Video,
  Copy,
  EyeOff,
  FileKey2,
  FileText as FileTextIcon,
  Globe,
  Image as ImageIcon,
  Inbox,
  KeyRound,
  Keyboard,
  Languages,
  Loader2,
  Mail,
  MailOpen,
  MessageSquare,
  MessageCircleMore,
  MessageSquareWarning,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Star,
  Sun,
  X,
} from 'lucide-react';
import {
  ApiRequestError,
  api,
  copyText,
  type Account,
  type MailFilter,
  type MessageSummary,
  type OutboxItemSummary,
  type OverviewCounts,
  type SavedSearch,
} from '../api/client';
import { SearchHighlightText } from './SearchHighlightText';
import { extractSearchHighlightTerms, pushRecentSearch } from '../utils/searchQuery';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence } from '../hooks/useAnimeMotion';
import { usePrivacyMask } from '../hooks/usePrivacyMask';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { useWallpaper } from '../hooks/useWallpaper';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs } from '../mailPrefs';
import { openExternalUrl } from '../platform/bridge';
import type { ResolvedTheme } from '../theme';
import { resolveBuiltinPreset } from '../utils/wallpaperPrefs';
import {
  cycleAttachmentThumbHeightPreset,
  resolveAttachmentThumbPresetKey,
} from '../utils/attachmentPreview';
import { formatLocalizedRelativeTime } from '../utils/time';
import {
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
} from '../utils/updateAvailability';
import {
  OFFICIAL_FEEDBACK_EMAIL,
  shouldHideFeedbackBotForOfficialSelf,
} from '../utils/officialFeedback';
import {
  GITHUB_ISSUES_URL,
  GITHUB_REPO_PATH,
  GITHUB_REPO_URL,
  GitHubIcon,
} from './GitHubIcon';
import { getProviderDotColor } from './ProviderBadge';
import { DiagnosticLogModal } from './DiagnosticLogModal';
import type { ClassicFilterChangeSource } from '../utils/classicScope';

type SmartFilter = MailFilter;

interface CommandPaletteProps {
  open: boolean;
  counts: OverviewCounts;
  accounts: Account[];
  recentMessages: MessageSummary[];
  selectedFilter: SmartFilter;
  selectedAccountId: number;
  sidebarCollapsed: boolean;
  resolvedTheme: ResolvedTheme;
  onClose: () => void;
  onSelectMessage: (msg: MessageSummary) => void;
  onSelectFilter: (
    filter: SmartFilter,
    accountId?: number,
    source?: ClassicFilterChangeSource
  ) => void;
  onSyncAll: () => void;
  onMarkAllRead: () => void;
  onToggleSidebar: () => void;
  onOpenCompose?: () => void;
  onClickFeedback?: () => void;
  onOpenAddAccount: () => void;
  onOpenBackupAccount?: () => void;
  onOpenShareLinks?: () => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings: () => void;
  onOpenUpdates?: () => void;
  onToggleTheme: () => void;
  onSwitchTelegram?: () => void;
  currentSearch?: string;
  savedSearches?: SavedSearch[];
  onApplySavedSearch?: (search: SavedSearch) => void;
  onApplySearchQuery?: (query: string) => void;
  onSaveCurrentSearch?: () => void | Promise<void>;
  onOpenShortcuts?: () => void;
}

interface PaletteEntry {
  id: string;
  section: 'otp' | 'messages' | 'views' | 'actions';
  title: string;
  subtitle: string;
  badge?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
}

function cleanText(raw?: string): string {
  if (!raw) return '';
  return raw
    .replace(/[\u00ad\u034f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface CommandPaletteInnerProps extends CommandPaletteProps {
  backdropRef: React.RefObject<HTMLDivElement | null>;
  panelRef: React.RefObject<HTMLDivElement | null>;
  onOpenDiagnosticLogs: () => void;
}

const CommandPaletteInner: React.FC<CommandPaletteInnerProps> = ({
  open,
  backdropRef,
  panelRef,
  onOpenDiagnosticLogs,
  counts,
  accounts,
  recentMessages,
  selectedFilter,
  selectedAccountId,
  sidebarCollapsed,
  resolvedTheme,
  onClose,
  onSelectMessage,
  onSelectFilter,
  onSyncAll,
  onMarkAllRead,
  onToggleSidebar,
  onOpenCompose,
  onClickFeedback,
  onOpenAddAccount,
  onOpenBackupAccount,
  onOpenShareLinks,
  onEditAccount,
  onOpenSettings,
  onOpenUpdates,
  onToggleTheme,
  onSwitchTelegram,
  currentSearch = '',
  savedSearches = [],
  onApplySavedSearch,
  onApplySearchQuery,
  onSaveCurrentSearch,
  onOpenShortcuts,
}) => {
  const { isEn, toggleLang, tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const {
    defaultBodyMode,
    allowRemoteImages,
    attachmentThumbHeight,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
  } = useMailDisplayPrefs();
  const {
    enabled: privacyEnabled,
    scope: privacyScope,
    style: privacyStyle,
    toggleEnabled: togglePrivacyEnabled,
    cycleScope: cyclePrivacyScope,
    toggleStyle: togglePrivacyStyle,
  } = usePrivacyMask();
  const {
    prefs: wallpaperPrefs,
    active: wallpaperActive,
    cycleNextWallpaper,
    toggleWallpaperEnabled,
  } = useWallpaper();

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [searchingFTS, setSearchingFTS] = useState(false);
  const [searchAllAccounts, setSearchAllAccounts] = useState(false);
  const [remoteMessages, setRemoteMessages] = useState<MessageSummary[]>([]);
  const [remoteTotal, setRemoteTotal] = useState(0);
  const [ftsError, setFtsError] = useState<string | null>(null);
  const [latestOTPMessage, setLatestOTPMessage] =
    useState<MessageSummary | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [batchTestStatus, setBatchTestStatus] = useState<{
    running: boolean;
    text?: string;
    error?: string;
  } | null>(null);
  const [pendingOutbox, setPendingOutbox] = useState<OutboxItemSummary[]>([]);

  const activeAccount = useMemo(
    () => accounts.find((a) => a.id === selectedAccountId) || null,
    [accounts, selectedAccountId]
  );

  const runBatchTestAllAccounts = useCallback(async () => {
    if (accounts.length === 0) return;
    setBatchTestStatus({ running: true });
    try {
      const res = await api.batchTestAccounts({
        account_ids: accounts.map((a) => a.id),
      });
      setBatchTestStatus({
        running: false,
        text: tr(
          `批量验活完成：通过 ${res.success_count} / 失败 ${res.failed_count}`,
          `Batch test complete: ${res.success_count} passed / ${res.failed_count} failed`
        ),
      });
    } catch (err: unknown) {
      setBatchTestStatus({
        running: false,
        error:
          err instanceof Error
            ? err.message
            : tr('批量验活失败', 'Batch test failed'),
      });
    }
  }, [accounts, tr]);

  // 打开面板时重置输入、聚焦搜索框，并实时获取最新验证码供回车一键复制
  useEffect(() => {
    if (!open) {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
      return;
    }

    setQuery('');
    setActiveIndex(0);
    setRemoteMessages([]);
    setRemoteTotal(0);
    setFtsError(null);
    setCopiedCode(null);
    setBatchTestStatus(null);
    setSearchAllAccounts(false);
    setPendingOutbox([]);

    const localOTP = recentMessages.find((m) => Boolean(m.otp_code)) || null;
    setLatestOTPMessage(localOTP);

    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 20);

    let cancelled = false;
    api
      .listOutbox('pending')
      .then((items) => {
        if (!cancelled) {
          setPendingOutbox(Array.isArray(items) ? items : []);
        }
      })
      .catch(() => {
        // 忽略待发队列查询失败
      });
    (async () => {
      try {
        const scoped = await api.listMessages({
          account_id: selectedAccountId,
          filter: 'otp',
          limit: 1,
        });
        if (cancelled) return;
        if (scoped.items && scoped.items.length > 0) {
          setLatestOTPMessage(scoped.items[0]);
          return;
        }
        if (selectedAccountId > 0) {
          const globalRes = await api.listMessages({
            filter: 'otp',
            limit: 1,
          });
          if (!cancelled && globalRes.items && globalRes.items.length > 0) {
            setLatestOTPMessage(globalRes.items[0]);
          }
        }
      } catch {
        // 忽略瞬时网络错误，保留本地候选验证码
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(focusTimer);
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
    // 仅在面板打开状态或账号范围变化时拉取最新验证码
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedAccountId]);

  // 输入关键词时联动 SQLite FTS5 实时检索全库邮件正文、主题、发件人与验证码
  useEffect(() => {
    if (!open) return;
    const kw = query.trim();
    if (!kw) {
      setRemoteMessages([]);
      setRemoteTotal(0);
      setFtsError(null);
      setSearchingFTS(false);
      return;
    }

    let cancelled = false;
    setSearchingFTS(true);
    setFtsError(null);
    const effectiveAccountId = searchAllAccounts ? 0 : selectedAccountId;

    const timer = setTimeout(async () => {
      try {
        const res = await api.listMessages({
          account_id: effectiveAccountId,
          search: kw,
          sort: 'relevance',
          limit: 12,
        });
        if (!cancelled) {
          setRemoteMessages(res.items || []);
          setRemoteTotal(res.total || 0);
          setFtsError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setRemoteMessages([]);
          setRemoteTotal(0);
          setFtsError(
            err instanceof ApiRequestError
              ? err.message
              : err instanceof Error
              ? err.message
              : null
          );
        }
      } finally {
        if (!cancelled) setSearchingFTS(false);
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, selectedAccountId, searchAllAccounts]);

  const accentBg = IS_LITE_EDITION
    ? 'bg-emerald-600 dark:bg-emerald-600 text-white'
    : 'bg-tg-accent dark:bg-tg-selected text-white';

  const accentIconText = IS_LITE_EDITION
    ? 'text-emerald-600 dark:text-emerald-400'
    : 'text-tg-accent dark:text-tg-accent-soft';

  const entries = useMemo<PaletteEntry[]>(() => {
    const kw = query.trim().toLowerCase();
    const list: PaletteEntry[] = [];

    // 1. 验证码快捷项
    const otpMsg = latestOTPMessage;
    if (
      otpMsg?.otp_code &&
      (!kw ||
        otpMsg.otp_code.toLowerCase().includes(kw) ||
        'otp'.includes(kw) ||
        'code'.includes(kw) ||
        '验证码'.includes(kw) ||
        (otpMsg.from_name || '').toLowerCase().includes(kw) ||
        (otpMsg.from_address || '').toLowerCase().includes(kw) ||
        (otpMsg.subject || '').toLowerCase().includes(kw))
    ) {
      const code = otpMsg.otp_code;
      const senderLabel = otpMsg.from_name || otpMsg.from_address || '';
      list.push({
        id: `otp-copy-${otpMsg.id}-${code}`,
        section: 'otp',
        title:
          copiedCode === code
            ? tr(`已复制最新验证码 ${code}`, `Copied latest OTP ${code}`)
            : tr(`一键复制验证码 ${code}`, `Copy latest OTP ${code}`),
        subtitle: `${senderLabel ? `${senderLabel} · ` : ''}${cleanText(
          otpMsg.subject
        )}`,
        badge: tr('回车复制', 'Enter to copy'),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-white flex items-center justify-center shrink-0">
            {copiedCode === code ? (
              <Check className="w-4 h-4" />
            ) : (
              <Copy className="w-4 h-4" />
            )}
          </div>
        ),
        run: async () => {
          await copyText(code);
          setCopiedCode(code);
          if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
          closeTimerRef.current = setTimeout(() => {
            closeTimerRef.current = null;
            onClose();
          }, 320);
        },
      });

      list.push({
        id: `otp-open-msg-${otpMsg.id}`,
        section: 'otp',
        title: tr('查看这封验证码邮件原文', 'Open Latest OTP Email'),
        subtitle: `${senderLabel}${
          otpMsg.account_email ? ` · ${otpMsg.account_email}` : ''
        }`,
        badge: formatLocalizedRelativeTime(otpMsg.received_at, isEn, {
          compactMinutes: true,
        }),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
        ),
        run: () => {
          onSelectMessage(otpMsg);
          onClose();
        },
      });
    }

    const highlightTerms = extractSearchHighlightTerms(query);
    // 2. 邮件全文匹配 (有关键词走 FTS5，空关键词展示最近邮件)
    const msgSource = kw ? remoteMessages : recentMessages.slice(0, 6);
    for (const m of msgSource.slice(0, 10)) {
      const sender =
        m.from_name || m.from_address || tr('未知发件人', 'Unknown Sender');
      const snippetPreview =
        kw && m.search_snippet ? m.search_snippet : m.snippet;
      list.push({
        id: `msg:${m.id}`,
        section: 'messages',
        title: cleanText(m.subject) || tr('（无主题邮件）', '(No subject)'),
        subtitle: `${sender}${m.otp_code ? ` · [${m.otp_code}]` : ''}${
          snippetPreview ? ` · ${cleanText(snippetPreview)}` : ''
        }`,
        badge: formatLocalizedRelativeTime(m.received_at, isEn, {
          compactMinutes: true,
        }),
        icon: (
          <div
            className={`w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated ${accentIconText} flex items-center justify-center shrink-0 relative`}
          >
            {m.is_read ? (
              <MailOpen className="w-4 h-4 opacity-75" />
            ) : (
              <Mail className="w-4 h-4" />
            )}
            {!m.is_read && (
              <span className="w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft absolute -top-0.5 -right-0.5 ring-2 ring-white dark:ring-tg-panel" />
            )}
          </div>
        ),
        run: () => {
          if (kw) pushRecentSearch(query.trim());
          onSelectMessage(m);
          onClose();
        },
      });
    }

    if (kw && onApplySearchQuery && !ftsError) {
      list.push({
        id: 'apply-search-to-list',
        section: 'messages',
        title:
          remoteTotal > 0
            ? tr(
                `在主列表中查看全部 ${remoteTotal} 封匹配邮件`,
                `View all ${remoteTotal} matching emails in list`
              )
            : tr(
                `在主列表中应用搜索「${query.trim()}」`,
                `Apply search "${query.trim()}" in list`
              ),
        subtitle: tr(
          '支持按相关度排序、组合快捷筛选与批量操作',
          'Sort by relevance, refine filters, or batch-process results'
        ),
        badge: tr('回车展开', 'Open'),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated text-tg-accent dark:text-tg-accent-soft flex items-center justify-center shrink-0">
            <Search className="w-4 h-4" />
          </div>
        ),
        run: () => {
          pushRecentSearch(query.trim());
          onApplySearchQuery(query.trim());
          onClose();
        },
      });
    }
    void highlightTerms;

    // 单账号模式下搜不到邮件时，提供一键扩展到全账号搜索
    if (
      kw &&
      !searchingFTS &&
      selectedAccountId > 0 &&
      !searchAllAccounts &&
      remoteMessages.length === 0
    ) {
      list.push({
        id: 'search-expand-all-accounts',
        section: 'messages',
        title: tr(
          `在全部邮箱中搜索「${query.trim()}」`,
          `Search "${query.trim()}" across all mailboxes`
        ),
        subtitle: tr(
          '当前限定在单个账号范围，点击或回车立即全局检索',
          'Currently scoped to a single account — press Enter to search everywhere'
        ),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated text-tg-accent dark:text-tg-accent-soft flex items-center justify-center shrink-0">
            <Globe className="w-4 h-4" />
          </div>
        ),
        run: () => {
          setSearchAllAccounts(true);
        },
      });
    }

    // 3. 智能聚合箱与邮箱账号切换
    const showSentView = !IS_LITE_EDITION || (counts.sent ?? 0) > 0;
    const smartViews: Array<{
      key: SmartFilter;
      keywords: string;
      title: string;
      subtitle: string;
      count: number;
      icon: React.ReactNode;
    }> = [
      {
        key: 'all',
        keywords: 'all inbox 全部 收件箱 聚合 邮箱',
        title: tr('全部收件', 'Inbox'),
        subtitle: tr('查看全部已绑定邮箱的主收件箱聚合流', 'Unified inbox across all mailboxes'),
        count: counts.total,
        icon: <Inbox className="w-4 h-4 text-blue-500" />,
      },
      {
        key: 'unread',
        keywords: 'unread 未读 新邮件',
        title: tr('未读邮件', 'Unread'),
        subtitle: tr('仅聚焦尚未阅读的待处理邮件', 'Focus on unread messages only'),
        count: counts.unread,
        icon: <MailOpen className="w-4 h-4 text-indigo-500" />,
      },
      {
        key: 'otp',
        keywords: 'otp code 验证码 专箱 安全',
        title: tr('验证码', 'OTP'),
        subtitle: tr('跨收件箱与垃圾箱浏览全部验证码邮件', 'All emails with extracted verification codes'),
        count: counts.otp,
        icon: <KeyRound className="w-4 h-4 text-emerald-500" />,
      },
      {
        key: 'starred',
        keywords: 'star starred 星标 收藏 重要',
        title: tr('星标邮件', 'Starred'),
        subtitle: tr('查看所有已加星标的重要邮件', 'Browse all starred messages'),
        count: counts.starred,
        icon: <Star className="w-4 h-4 text-amber-500" />,
      },
      ...(showSentView
        ? [
            {
              key: 'sent' as const,
              keywords: 'sent outbound 已发送 发件 发件箱',
              title: tr('已发送', 'Sent'),
              subtitle: tr('查看所有已发出的邮件记录', 'Browse all sent messages'),
              count: counts.sent ?? 0,
              icon: <Send className="w-4 h-4 text-sky-500" />,
            },
          ]
        : []),
      {
        key: 'spam',
        keywords: 'spam junk trash 垃圾 垃圾邮件 垃圾箱 隔离',
        title: tr('垃圾邮件', 'Spam'),
        subtitle: tr('独立浏览 Spam / Junk 垃圾邮件文件夹', 'Isolated Spam & Junk folder messages'),
        count: counts.spam_unread || counts.spam || 0,
        icon: <ShieldAlert className="w-4 h-4 text-rose-500" />,
      },
      ...(!IS_LITE_EDITION
        ? [
            {
              key: 'tasks' as const,
              keywords: 'tasks todo 待办 行动 任务 到期',
              title: tr('待办', 'Tasks'),
              subtitle: tr('查看全部待办并标记完成 / 删除', 'Manage all tasks — complete or delete'),
              count: counts.tasks_open ?? 0,
              icon: <ListTodo className="w-4 h-4 text-violet-500" />,
            },
            {
              key: 'calendar' as const,
              keywords: 'calendar schedule 日程 行动 议程',
              title: tr('日程', 'Calendar'),
              subtitle: tr('按 今天 / 明天 / 本周 / 更晚 查看全部日程', 'All events grouped by day period'),
              count: counts.upcoming_events ?? 0,
              icon: <CalendarDays className="w-4 h-4 text-sky-500" />,
            },
            {
              key: 'meetings' as const,
              keywords: 'meetings meeting 会议 邀请 入会 行动',
              title: tr('会议', 'Meetings'),
              subtitle: tr('汇总邮件中的会议邀请并快速接受 / 暂定 / 拒绝', 'Meeting invites from mail with one-click RSVP'),
              count: counts.upcoming_meetings ?? 0,
              icon: <Video className="w-4 h-4 text-teal-500" />,
            },
            {
              key: 'snoozed' as const,
              keywords: 'snooze snoozed later 稍后处理 稍后 延后 回流',
              title: tr('稍后处理', 'Snoozed'),
              subtitle: tr('查看预定稍后回流的邮件并支持提前回流', 'Snoozed messages with one-click return now'),
              count: counts.snoozed ?? 0,
              icon: <Clock className="w-4 h-4 text-amber-500" />,
            },
          ]
        : []),
    ];

    for (const v of smartViews) {
      if (
        !kw ||
        v.title.toLowerCase().includes(kw) ||
        v.keywords.toLowerCase().includes(kw)
      ) {
        const isCurrent = selectedAccountId === 0 && selectedFilter === v.key;
        list.push({
          id: `view:${v.key}`,
          section: 'views',
          title: v.title,
          subtitle: v.subtitle,
          badge: isCurrent
            ? tr(`当前 · ${v.count}`, `Active · ${v.count}`)
            : String(v.count),
          icon: (
            <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
              {v.icon}
            </div>
          ),
          run: () => {
            onSelectFilter(v.key, 0);
            onClose();
          },
        });
      }
    }

    const matchCurrentScope = Boolean(
      activeAccount &&
        (!kw ||
          'all'.includes(kw) ||
          'unread'.includes(kw) ||
          '全部'.includes(kw) ||
          '未读'.includes(kw) ||
          activeAccount.email.toLowerCase().includes(kw) ||
          (activeAccount.display_name || '').toLowerCase().includes(kw))
    );

    if (activeAccount && matchCurrentScope) {
      const accLabel = activeAccount.display_name || activeAccount.email;
      const isAccAll = selectedFilter === 'all';
      const isAccUnread = selectedFilter === 'unread';
      list.push({
        id: `active-acc-all:${activeAccount.id}`,
        section: 'views',
        title: tr(`${accLabel} · 全部邮件`, `${accLabel} · All Mail`),
        subtitle: tr(
          `查看当前邮箱的全部邮件 (${activeAccount.email})`,
          `Show all emails in current mailbox (${activeAccount.email})`
        ),
        badge: isAccAll
          ? tr(`当前 · ${activeAccount.total_count}`, `Active · ${activeAccount.total_count}`)
          : String(activeAccount.total_count),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
            <Inbox className="w-4 h-4 text-blue-500" />
          </div>
        ),
        run: () => {
          onSelectFilter('all', activeAccount.id, 'account');
          onClose();
        },
      });
      list.push({
        id: `active-acc-unread:${activeAccount.id}`,
        section: 'views',
        title: tr(`${accLabel} · 未读邮件`, `${accLabel} · Unread`),
        subtitle: tr(
          `仅看当前邮箱的未读邮件 (${activeAccount.email})`,
          `Show unread emails only in current mailbox (${activeAccount.email})`
        ),
        badge: isAccUnread
          ? tr(`当前 · ${activeAccount.unread_count}`, `Active · ${activeAccount.unread_count}`)
          : String(activeAccount.unread_count),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
            <Mail className="w-4 h-4 text-indigo-500" />
          </div>
        ),
        run: () => {
          onSelectFilter('unread', activeAccount.id, 'account');
          onClose();
        },
      });
    }

    const matchedAccounts = accounts.filter((acc) => {
      if (activeAccount && acc.id === activeAccount.id && matchCurrentScope) {
        return false;
      }
      if (!kw) return true;
      return (
        acc.email.toLowerCase().includes(kw) ||
        (acc.display_name || '').toLowerCase().includes(kw) ||
        (acc.provider || '').toLowerCase().includes(kw) ||
        'account'.includes(kw) ||
        'unread'.includes(kw) ||
        '未读'.includes(kw) ||
        '账号'.includes(kw) ||
        '邮箱'.includes(kw)
      );
    });

    const wantsUnreadOnly = kw.includes('未读') || kw.includes('unread');

    for (const acc of matchedAccounts.slice(0, kw ? 12 : 6)) {
      if (wantsUnreadOnly && acc.unread_count === 0 && selectedAccountId !== acc.id) {
        continue;
      }
      const dotColor = getProviderDotColor(acc.provider);
      const isCurrent = selectedAccountId === acc.id;
      const targetFilter: SmartFilter = wantsUnreadOnly ? 'unread' : 'all';
      list.push({
        id: `account:${acc.id}:${targetFilter}`,
        section: 'views',
        title: wantsUnreadOnly
          ? `${acc.display_name || acc.email} · ${tr('未读邮件', 'Unread')}`
          : acc.display_name || acc.email,
        subtitle: `${
          wantsUnreadOnly
            ? tr('直达此邮箱未读邮件', 'Jump to unread emails')
            : tr('切换至邮箱全部邮件', 'Switch to mailbox all mail')
        } · ${acc.email}`,
        badge: isCurrent
          ? selectedFilter === 'unread'
            ? tr('当前 · 未读', 'Active · Unread')
            : tr('当前 · 全部', 'Active · All')
          : acc.unread_count > 0
          ? tr(`${acc.unread_count} 未读`, `${acc.unread_count} unread`)
          : String(acc.total_count),
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
            <span className={`w-2.5 h-2.5 rounded-full ${dotColor}`} />
          </div>
        ),
        run: () => {
          onSelectFilter(targetFilter, acc.id, 'account');
          onClose();
        },
      });
    }

    // 3.1 已保存搜索快捷入口（与侧栏保存列表同源）
    for (const saved of savedSearches) {
      if (
        kw &&
        !saved.name.toLowerCase().includes(kw) &&
        !saved.query.toLowerCase().includes(kw) &&
        !'saved search 已保存 搜索 条件'.includes(kw)
      ) {
        continue;
      }
      list.push({
        id: `saved-search:${saved.id}`,
        section: 'views',
        title: saved.name,
        subtitle: `${tr('已保存搜索', 'Saved search')} · ${saved.query}`,
        badge: saved.pinned ? tr('置顶', 'Pinned') : undefined,
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
            <Search className={`w-4 h-4 ${accentIconText}`} />
          </div>
        ),
        run: () => {
          onApplySavedSearch?.(saved);
          onClose();
        },
      });
    }

    // 4. 快捷操作命令
    const commands: Array<{
      id: string;
      keywords: string;
      title: string;
      subtitle: string;
      icon: React.ReactNode;
      run: () => void;
    }> = [
      ...(!IS_LITE_EDITION && onOpenCompose
        ? [
            {
              id: 'cmd-compose',
              keywords: 'compose write new send mail 写信 新邮件 发信 撰写',
              title: tr('撰写新邮件', 'Compose New Email'),
              subtitle: tr(
                '打开写信弹窗（支持 Cc/Bcc、粘贴截图与本地草稿防丢，快捷键 C）',
                'Open compose modal with Cc/Bcc, screenshot paste & draft autosave (C)'
              ),
              icon: <SquarePen className="w-4 h-4 text-blue-500" />,
              run: () => {
                onClose();
                onOpenCompose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-sync-all',
        keywords: 'sync refresh 同步 刷新 收信 拉取',
        title: tr('立即同步全部邮箱', 'Sync All Mailboxes Now'),
        subtitle: tr(
          '主动触发所有在线邮箱巡检拉取最新邮件',
          'Trigger immediate IMAP check across all connected accounts'
        ),
        icon: <RefreshCw className="w-4 h-4 text-emerald-500" />,
        run: () => {
          onSyncAll();
          onClose();
        },
      },
      ...(currentSearch.trim() && onSaveCurrentSearch
        ? [
            {
              id: 'cmd-save-current-search',
              keywords: 'save search current 保存 当前 搜索 条件',
              title: tr('保存当前搜索条件', 'Save Current Search'),
              subtitle: tr(
                `将「${currentSearch.trim().slice(0, 80)}」保存到侧栏与命令面板`,
                `Save "${currentSearch.trim().slice(0, 80)}" to sidebar & palette`
              ),
              icon: <Search className="w-4 h-4 text-blue-500" />,
              run: () => {
                void onSaveCurrentSearch();
              },
            },
          ]
        : []),
      ...(onOpenShortcuts
        ? [
            {
              id: 'cmd-open-shortcuts',
              keywords:
                'shortcut shortcuts keyboard help operators syntax 快捷键 键盘 帮助 算子 语法 速查 ?',
              title: tr(
                '查看键盘快捷键与搜索算子',
                'Keyboard Shortcuts & Search Operators'
              ),
              subtitle: tr(
                'Alt+F 沉浸阅读 · Alt+C 复制验证码 · from:/has:/filename:/re: 算子速查',
                'Alt+F immersive · Alt+C copy OTP · from:/has:/filename:/re: operators'
              ),
              icon: <Keyboard className="w-4 h-4 text-violet-500" />,
              run: () => {
                onClose();
                onOpenShortcuts();
              },
            },
          ]
        : []),
      ...(accounts.length > 0
        ? [
            {
              id: 'cmd-batch-test-accounts',
              keywords:
                'batch test verify ping health connection 批量 验活 检测 全部 邮箱 连接',
              title: tr(
                `批量验活全部已绑邮箱（${accounts.length}）`,
                `Batch Test All Connected Mailboxes (${accounts.length})`
              ),
              subtitle: tr(
                '错峰并发检测全部账号 IMAP / Graph 连通性并汇总通过数与失败数',
                'Staggered concurrency health check across all accounts with pass/fail summary'
              ),
              icon: <ShieldCheck className="w-4 h-4 text-emerald-500" />,
              run: () => {
                void runBatchTestAllAccounts();
              },
            },
          ]
        : []),
      {
        id: 'cmd-mark-all-read',
        keywords: 'read mark 已读 全部已读 清除未读',
        title: tr('当前视图全部标为已读', 'Mark Current View as Read'),
        subtitle: activeAccount
          ? tr(
              `将 ${activeAccount.display_name || activeAccount.email} 内未读邮件标为已读`,
              `Mark all unread messages in ${activeAccount.display_name || activeAccount.email} as read`
            )
          : tr(
              '将全部收件箱未读邮件一键标为已读',
              'Mark all unread messages across all mailboxes as read'
            ),
        icon: <CheckCheck className="w-4 h-4 text-blue-500" />,
        run: () => {
          onMarkAllRead();
          onClose();
        },
      },
      {
        id: 'cmd-body-mode',
        keywords:
          'html rich plain original 富文本 原信排版 纯文本 默认排版 排版 阅读',
        title: tr(
          `切换默认打开排版（当前：${
            defaultBodyMode === 'original'
              ? '原信排版'
              : defaultBodyMode === 'rich'
              ? '富文本'
              : '纯文本'
          }）`,
          `Cycle Default Mail View (Current: ${
            defaultBodyMode === 'original'
              ? 'Original Layout'
              : defaultBodyMode === 'rich'
              ? 'Rich HTML'
              : 'Plain Text'
          })`
        ),
        subtitle: tr(
          '在「富文本 → 原信排版 → 纯文本」三种默认打开方式间一键切换',
          'Cycle default view between Rich HTML, Original Layout, and Plain Text'
        ),
        icon: <Code2 className="w-4 h-4 text-blue-500" />,
        run: () => {
          const next =
            defaultBodyMode === 'rich'
              ? 'original'
              : defaultBodyMode === 'original'
              ? 'plain'
              : 'rich';
          setDefaultBodyMode(next);
          onClose();
        },
      },
      ...(!IS_LITE_EDITION
        ? [
            {
              id: 'cmd-remote-images',
              keywords: 'image remote block show 外链 图片 屏蔽 展示 显示 隐私',
              title: allowRemoteImages
                ? tr(
                    '切换为「默认屏蔽外链图片」',
                    'Switch to Block Remote Images by Default'
                  )
                : tr(
                    '切换为「默认展示外链图片」',
                    'Switch to Show Remote Images by Default'
                  ),
              subtitle: tr(
                '控制打开邮件时默认加载外部图标配图，或默认拦截外链图片',
                'Control whether external images in emails are loaded or blocked by default'
              ),
              icon: allowRemoteImages ? (
                <ShieldCheck className="w-4 h-4 text-amber-500" />
              ) : (
                <ImageIcon className="w-4 h-4 text-blue-500" />
              ),
              run: () => {
                setAllowRemoteImages(!allowRemoteImages);
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-attachment-thumb-height',
        keywords:
          'image thumbnail height size photo attachment 图片 缩略图 高度 规格 大小 小图 紧凑 清晰',
        title: (() => {
          const preset = resolveAttachmentThumbPresetKey(attachmentThumbHeight);
          const presetLabelZh =
            preset === 'compact'
              ? '紧凑'
              : preset === 'standard'
              ? '标准'
              : preset === 'large'
              ? '清晰'
              : '自定义';
          const presetLabelEn =
            preset === 'compact'
              ? 'Compact'
              : preset === 'standard'
              ? 'Standard'
              : preset === 'large'
              ? 'Large'
              : 'Custom';
          return tr(
            `切换附件缩略图高度（当前：${attachmentThumbHeight}px · ${presetLabelZh}）`,
            `Cycle Attachment Thumbnail Height (Current: ${attachmentThumbHeight}px · ${presetLabelEn})`
          );
        })(),
        subtitle: tr(
          '在紧凑 (48px)、标准 (78px)、清晰 (128px) 间切换，或在系统设置中精确自定义高度',
          'Cycle between Compact (48px), Standard (78px), and Large (128px), or customize in Settings'
        ),
        icon: <ImageIcon className="w-4 h-4 text-sky-500" />,
        run: () => {
          setAttachmentThumbHeight(
            cycleAttachmentThumbHeightPreset(attachmentThumbHeight)
          );
          onClose();
        },
      },
      {
        id: 'cmd-cycle-wallpaper',
        keywords:
          'wallpaper background backdrop image glass acrylic 壁纸 背景 换图 磨砂 微透 毛玻璃 画布',
        title: (() => {
          const curDesc = !wallpaperActive
            ? tr('纯净无图', 'None')
            : wallpaperPrefs.sourceKind === 'custom'
            ? tr('自定义图片', 'Custom Image')
            : (() => {
                const p = resolveBuiltinPreset(wallpaperPrefs.presetId);
                return tr(p.nameZh, p.nameEn);
              })();
          return tr(
            `切换背景壁纸（当前：${curDesc}）`,
            `Cycle Background Wallpaper (Current: ${curDesc})`
          );
        })(),
        subtitle: tr(
          '在已上传的本地壁纸、内置精选渐变与纯净默认间循环切换，或在系统设置中精调微透度',
          'Cycle through uploaded wallpapers, curated presets & pure canvas, or tune translucency in Settings'
        ),
        icon: <Sparkles className="w-4 h-4 text-violet-500" />,
        run: () => {
          void cycleNextWallpaper();
          onClose();
        },
      },
      {
        id: 'cmd-toggle-wallpaper',
        keywords:
          'wallpaper toggle enable disable off pure 壁纸 开关 开启 关闭 纯净 背景',
        title: wallpaperActive
          ? tr('关闭背景壁纸（恢复纯净默认画布）', 'Disable Wallpaper (Pure Default Canvas)')
          : tr('开启背景壁纸（微透磨砂模式）', 'Enable Background Wallpaper (Subtle Tint)'),
        subtitle: tr(
          '一键在微透壁纸氛围与纯净无壁纸界面间切换',
          'Quickly toggle between subtle wallpaper ambiance and solid default canvas'
        ),
        icon: <ImageIcon className="w-4 h-4 text-indigo-500" />,
        run: () => {
          toggleWallpaperEnabled();
          onClose();
        },
      },
      {
        id: 'cmd-toggle-privacy-mask',
        keywords:
          'privacy mask blur redact screenshot record share hide 隐私 屏蔽 打码 模糊 涂抹 截屏 录屏 分享',
        title: privacyEnabled
          ? tr('关闭隐私屏蔽模式', 'Disable Privacy Shield')
          : tr('开启隐私屏蔽模式（截屏 / 录屏分享）', 'Enable Privacy Shield (Screenshot / Record)'),
        subtitle: tr(
          `快捷键 Alt+P · 当前：${
            privacyScope === 'full' ? '全部内容' : '仅身份与验证码'
          } / ${privacyStyle === 'blur' ? '柔雾模糊' : '安全涂抹'}`,
          `Shortcut Alt+P · Current: ${
            privacyScope === 'full' ? 'Full Content' : 'Identity & OTP'
          } / ${privacyStyle === 'blur' ? 'Soft Blur' : 'Solid Redact'}`
        ),
        icon: <EyeOff className="w-4 h-4 text-emerald-500" />,
        run: () => {
          togglePrivacyEnabled();
          onClose();
        },
      },
      {
        id: 'cmd-cycle-privacy-scope',
        keywords:
          'privacy scope identity full blur redact 隐私 范围 仅身份 全部内容 模糊 涂抹',
        title:
          privacyScope === 'full'
            ? tr('隐私屏蔽切换为「仅遮身份与验证码」', 'Privacy Shield: Switch to Identity & OTP Only')
            : tr('隐私屏蔽切换为「全部内容遮蔽」', 'Privacy Shield: Switch to Full Content Mask'),
        subtitle: tr(
          '按 Alt+Shift+P 也可快速切换范围，或在系统设置中切换柔雾/涂抹风格',
          'Also press Alt+Shift+P to switch scope, or change Blur/Redact style in Settings'
        ),
        icon: <ShieldCheck className="w-4 h-4 text-emerald-500" />,
        run: () => {
          cyclePrivacyScope();
          onClose();
        },
      },
      {
        id: 'cmd-toggle-privacy-style',
        keywords:
          'privacy style blur redact solid bar 隐私 风格 柔雾 模糊 安全 涂抹 遮罩条',
        title:
          privacyStyle === 'blur'
            ? tr('隐私遮蔽风格切换为「安全涂抹条」', 'Privacy Style: Switch to Solid Redact')
            : tr('隐私遮蔽风格切换为「柔雾模糊」', 'Privacy Style: Switch to Soft Blur'),
        subtitle: tr(
          '柔雾适合录屏展示质感，涂抹条防止去模糊还原',
          'Soft Blur preserves UI aesthetics for video; Solid Redact blocks de-blurring'
        ),
        icon: <Sparkles className="w-4 h-4 text-emerald-500" />,
        run: () => {
          togglePrivacyStyle();
          onClose();
        },
      },
      {
        id: 'cmd-toggle-sidebar',
        keywords: 'sidebar panel 侧栏 侧边栏 折叠 展开 收起',
        title: sidebarCollapsed
          ? tr('展开左侧邮箱导航栏', 'Expand Left Sidebar')
          : tr('收起左侧邮箱导航栏', 'Collapse Left Sidebar'),
        subtitle: tr(
          '释放更多桌面端阅读与邮件列表宽度',
          'Toggle left navigation rail for a wider reading canvas'
        ),
        icon: sidebarCollapsed ? (
          <PanelLeftOpen className="w-4 h-4 text-slate-500 dark:text-slate-300" />
        ) : (
          <PanelLeftClose className="w-4 h-4 text-slate-500 dark:text-slate-300" />
        ),
        run: () => {
          onToggleSidebar();
          onClose();
        },
      },
      ...(onEditAccount && accounts.length > 0
        ? [
            {
              id: 'cmd-manage-accounts',
              keywords: 'account mailbox detail info config status 管理 查看 邮箱 账号 详情 状态 配置',
              title: activeAccount
                ? tr(
                    `查看当前邮箱详情 · ${activeAccount.display_name || activeAccount.email}`,
                    `View Mailbox Details · ${activeAccount.display_name || activeAccount.email}`
                  )
                : tr(
                    `查看已添加邮箱详情与配置 (${accounts.length})`,
                    `View Connected Mailbox Details (${accounts.length})`
                  ),
              subtitle: IS_LITE_EDITION
                ? tr(
                    '查看 IMAP、认证方式、同步状态、代理与编辑账号配置',
                    'Inspect IMAP, auth method, sync status, proxy & settings'
                  )
                : tr(
                    '查看 IMAP/SMTP、认证方式、同步状态、代理与编辑账号配置',
                    'Inspect IMAP/SMTP, auth method, sync status, proxy & settings'
                  ),
              icon: <SlidersHorizontal className={`w-4 h-4 ${accentIconText}`} />,
              run: () => {
                onClose();
                onEditAccount(activeAccount || accounts[0]);
              },
            },
            ...(kw
              ? accounts.map((acc) => ({
                  id: `cmd-account-detail-${acc.id}`,
                  keywords: `account detail info config 邮箱 账号 详情 配置 ${acc.email} ${acc.display_name || ''} ${acc.provider}`,
                  title: tr(
                    `邮箱详情 · ${acc.display_name || acc.email}`,
                    `Mailbox Details · ${acc.display_name || acc.email}`
                  ),
                  subtitle: `${acc.email} · ${acc.imap_host}:${acc.imap_port} · ${tr(
                    `${acc.total_count} 封`,
                    `${acc.total_count} msgs`
                  )}`,
                  icon: (
                    <SlidersHorizontal className="w-4 h-4 text-slate-500 dark:text-slate-300" />
                  ),
                  run: () => {
                    onClose();
                    onEditAccount(acc);
                  },
                }))
              : []),
          ]
        : []),
      {
        id: 'cmd-add-account',
        keywords: 'add account new 添加 新增 绑定 邮箱 账号 imap',
        title: tr('添加新邮箱账号', 'Add Mailbox Account'),
        subtitle: tr(
          '连接 Gmail、QQ、163、Outlook 或自定义 IMAP 邮箱',
          'Connect Gmail, Outlook, iCloud, QQ, 163 or custom IMAP'
        ),
        icon: <Plus className="w-4 h-4 text-emerald-500" />,
        run: () => {
          onClose();
          onOpenAddAccount();
        },
      },
      {
        id: 'cmd-backup-account',
        keywords:
          'backup export import migrate encrypted mlbak 备份 导出 导入 迁移 加密 恢复 还原',
        title: tr(
          '导出 / 导入邮箱口令加密备份包 (.mlbak)',
          'Export / Import Encrypted Mailbox Backup (.mlbak)'
        ),
        subtitle: tr(
          '一键备份或迁移邮箱配置、授权码、Outlook OAuth2 刷新令牌、代理及 /tg 分组',
          'Back up or restore mailbox configs, app passwords, OAuth2 tokens, proxies & /tg folders'
        ),
        icon: <FileKey2 className="w-4 h-4 text-blue-500" />,
        run: () => {
          onClose();
          if (onOpenBackupAccount) {
            onOpenBackupAccount();
          } else {
            onOpenAddAccount();
          }
        },
      },
      ...(onOpenShareLinks
        ? [
            {
              id: 'cmd-share-links',
              keywords:
                'share link temporary readonly otp read-only 临时 只读 分享 免密 链接 验证码 收件人',
              title: tr('免密只读临时分享', 'Read-only Temporary Share Links'),
              subtitle: tr(
                '为白名单收件人生成免登录只读临时链接，仅展示新增邮件的验证码与正文',
                'Create read-only guest links for allowed recipients with OTP & plain text only'
              ),
              icon: <ShieldCheck className="w-4 h-4 text-blue-500" />,
              run: () => {
                onClose();
                onOpenShareLinks();
              },
            },
          ]
        : []),
      {
        id: 'cmd-settings',
        keywords: 'settings config proxy qr theme 设置 配置 代理 扫码 通知 更新',
        title: tr('打开系统设置', 'Open Settings'),
        subtitle: IS_LITE_EDITION
          ? tr(
              '配置外观主题、代理分流与手机扫码直连',
              'Theme, proxy routing & mobile QR pairing'
            )
          : tr(
              '配置外观主题、代理分流、通知推送与版本更新',
              'Theme, proxy routing, notifications & updates'
            ),
        icon: <Settings className="w-4 h-4 text-slate-500 dark:text-slate-300" />,
        run: () => {
          onClose();
          onOpenSettings();
        },
      },
      {
        id: 'view-diagnostic-logs',
        keywords:
          'diagnostic diagnostics logs debug error export sanitized 诊断 日志 错误 排障 导出 脱敏',
        title: tr('查看本地诊断日志', 'View Local Diagnostic Logs'),
        subtitle: tr(
          '按错误筛选、预览或导出已脱敏的本地运行日志',
          'Filter errors, preview, or export sanitized local runtime logs'
        ),
        icon: <FileTextIcon className="w-4 h-4 text-sky-500" />,
        run: () => {
          onOpenDiagnosticLogs();
          onClose();
        },
      },
      ...(onOpenUpdates
        ? [
            {
              id: 'cmd-updates',
              keywords:
                'update upgrade version release auto 更新 升级 版本 自动更新',
              title: updateState.hasUpdate
                ? `${tr('软件更新', 'Software Updates')} · ${updateShortLabel}`
                : tr('软件更新', 'Software Updates'),
              subtitle: updateState.hasUpdate
                ? `${updateHint} · ${tr('点击查看更新说明与升级选项', 'Click to view release notes & upgrade')}`
                : IS_LITE_EDITION
                ? tr(
                    '检查新版本并查看更新说明',
                    'Check for updates and read release notes'
                  )
                : tr(
                    '检查新版本、查看更新说明与自动更新',
                    'Check for updates, release notes & auto-update'
                  ),
              icon: (
                <span className="relative inline-flex items-center justify-center">
                  <RefreshCw className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                  {updateState.hasUpdate && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full bg-tg-accent dark:bg-tg-accent-soft ring-2 ring-white dark:ring-tg-panel"
                    />
                  )}
                </span>
              ),
              run: () => {
                onClose();
                onOpenUpdates();
              },
            },
          ]
        : []),
      {
        id: 'cmd-theme',
        keywords: 'theme dark light 夜间 日间 主题 深色 浅色 外观',
        title:
          resolvedTheme === 'dark'
            ? tr('切换为日间浅色模式', 'Switch to Light Mode')
            : tr('切换为夜间深色模式', 'Switch to Dark Mode'),
        subtitle: tr('即时切换界面明暗外观配色', 'Toggle light/dark appearance'),
        icon:
          resolvedTheme === 'dark' ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4 text-blue-500" />
          ),
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      {
        id: 'cmd-language',
        keywords: 'lang language english chinese 语言 中文 英文 切换',
        title: isEn
          ? '切换界面语言为简体中文'
          : 'Switch Interface Language to English',
        subtitle: tr(
          '在简体中文与英文界面之间即时切换',
          'Toggle UI copy between English and Simplified Chinese'
        ),
        icon: <Languages className="w-4 h-4 text-indigo-500" />,
        run: () => {
          toggleLang();
          onClose();
        },
      },
    ];

    if (onSwitchTelegram) {
      commands.push({
        id: 'cmd-switch-tg',
        keywords: 'tg telegram telemail 对话 气泡 聊天 视图',
        title: tr('切换到 TeleMail 对话看信视图 (/tg)', 'Switch to TeleMail Chat View (/tg)'),
        subtitle: tr(
          '前往类 Telegram 聊天气泡与发件人分组看信界面',
          'Open Telegram-style conversational inbox (/tg)'
        ),
        icon: <MessageSquare className="w-4 h-4 text-tg-accent-ink dark:text-tg-accent-soft" />,
        run: () => {
          onClose();
          onSwitchTelegram();
        },
      });
    }

    if (
      !IS_LITE_EDITION &&
      onClickFeedback &&
      !shouldHideFeedbackBotForOfficialSelf(accounts, 0)
    ) {
      commands.push({
        id: 'cmd-official-feedback',
        keywords:
          'feedback official support bug suggest bot maillite 官方 反馈 机器人 建议 客服 报错 联系开发者',
        title: tr(
          '与 MailLite 官方反馈 Bot 对话 / 查看官方回信',
          'Chat with MailLite Feedback Bot / View Replies'
        ),
        subtitle: tr(
          `@feedback_bot · ${OFFICIAL_FEEDBACK_EMAIL} · 纯标准邮件双向沟通，无第三方上报`,
          `@feedback_bot · ${OFFICIAL_FEEDBACK_EMAIL} · Direct email feedback with zero telemetry`
        ),
        icon: <MessageCircleMore className={`w-4 h-4 ${accentIconText}`} />,
        run: () => {
          onClose();
          onClickFeedback();
        },
      });
    }
    commands.push(
      {
        id: 'cmd-open-github-repo',
        keywords: 'github repo repository star source 开源 仓库 源码 项目',
        title: tr('打开 MailLite GitHub 开源仓库', 'Open MailLite GitHub Repository'),
        subtitle: tr(
          `github.com/${GITHUB_REPO_PATH} · 查看源码、文档或点亮 Star`,
          `github.com/${GITHUB_REPO_PATH} · Source code, docs & Star`
        ),
        icon: <GitHubIcon className="w-4 h-4 text-slate-700 dark:text-slate-200" />,
        run: () => {
          onClose();
          void openExternalUrl(GITHUB_REPO_URL);
        },
      },
      {
        id: 'cmd-open-github-issues',
        keywords: 'github issue bug feedback report 反馈 问题 建议 报错',
        title: tr('提交 Bug 或功能反馈 (GitHub Issues)', 'Report Issue or Feedback on GitHub'),
        subtitle: tr(
          `github.com/${GITHUB_REPO_PATH}/issues · 反馈问题或提出新建议`,
          `github.com/${GITHUB_REPO_PATH}/issues · Submit bug report or feature request`
        ),
        icon: <MessageSquareWarning className="w-4 h-4 text-amber-500" />,
        run: () => {
          onClose();
          void openExternalUrl(GITHUB_ISSUES_URL);
        },
      }
    );

    for (const item of pendingOutbox) {
      if (item.status && item.status !== 'pending') continue;
      const deliverDate = new Date(item.deliver_at);
      const deliverLabel = Number.isNaN(deliverDate.getTime())
        ? item.deliver_at
        : deliverDate.toLocaleString(isEn ? 'en-US' : 'zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
      const targetLabel = (item.subject || '').trim() || item.to || `#${item.id}`;
      const outboxKeywords = `outbox scheduled pending send later cancel 定时 待发 取消 撤回 ${item.to || ''} ${item.subject || ''}`;
      if (
        !kw ||
        targetLabel.toLowerCase().includes(kw) ||
        deliverLabel.toLowerCase().includes(kw) ||
        outboxKeywords.toLowerCase().includes(kw)
      ) {
        commands.push({
          id: `cmd-cancel-outbox-${item.id}`,
          keywords: outboxKeywords,
          title: tr(
            `取消定时邮件：${targetLabel}`,
            `Cancel scheduled email: ${targetLabel}`
          ),
          subtitle: tr(
            `将于 ${deliverLabel} 发出 · 收件人 ${item.to || '-'}`,
            `Scheduled for ${deliverLabel} · To ${item.to || '-'}`
          ),
          icon: <Clock className="w-4 h-4 text-amber-500" />,
          run: () => {
            onClose();
            void api
              .cancelOutbox(item.id)
              .then(() => {
                setPendingOutbox((prev) => prev.filter((x) => x.id !== item.id));
              })
              .catch(() => {
                // 已被 Worker 抢占投递时保持静默，由 SSE 刷新状态
              });
          },
        });
      }
    }

    for (const cmd of commands) {
      if (
        !kw ||
        cmd.title.toLowerCase().includes(kw) ||
        cmd.subtitle.toLowerCase().includes(kw) ||
        cmd.keywords.toLowerCase().includes(kw)
      ) {
        list.push({
          id: cmd.id,
          section: 'actions',
          title: cmd.title,
          subtitle: cmd.subtitle,
          icon: (
            <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated flex items-center justify-center shrink-0">
              {cmd.icon}
            </div>
          ),
          run: cmd.run,
        });
      }
    }

    return list;
  }, [
    query,
    latestOTPMessage,
    copiedCode,
    remoteMessages,
    pendingOutbox,
    recentMessages,
    searchingFTS,
    selectedAccountId,
    searchAllAccounts,
    counts,
    accounts,
    selectedFilter,
    activeAccount,
    runBatchTestAllAccounts,
    sidebarCollapsed,
    resolvedTheme,
    defaultBodyMode,
    allowRemoteImages,
    attachmentThumbHeight,
    isEn,
    accentIconText,
    tr,
    toggleLang,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
    wallpaperPrefs,
    wallpaperActive,
    cycleNextWallpaper,
    toggleWallpaperEnabled,
    privacyEnabled,
    privacyScope,
    privacyStyle,
    togglePrivacyEnabled,
    cyclePrivacyScope,
    togglePrivacyStyle,
    onClose,
    onSelectMessage,
    onSelectFilter,
    onSyncAll,
    onMarkAllRead,
    onToggleSidebar,
    onOpenCompose,
    onClickFeedback,
    onOpenAddAccount,
    onOpenShareLinks,
    onEditAccount,
    onOpenSettings,
    onOpenDiagnosticLogs,
    onOpenUpdates,
    onToggleTheme,
    onSwitchTelegram,
    currentSearch,
    savedSearches,
    onApplySavedSearch,
    onSaveCurrentSearch,
    onOpenShortcuts,
    updateState.hasUpdate,
    updateHint,
    updateShortLabel,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, searchAllAccounts]);

  const safeIndex =
    entries.length === 0 ? -1 : Math.min(activeIndex, entries.length - 1);

  // 键盘上下移动时自动将高亮项滚动至可见区域
  useEffect(() => {
    if (!open || safeIndex < 0) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-palette-idx="${safeIndex}"]`
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, safeIndex]);

  // 面板打开时在 window 级接管上下选择、回车执行与 Esc 关闭，防止点击空白处失焦导致按键无效
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (entries.length > 0) {
          setActiveIndex((prev) => (prev + 1) % entries.length);
        }
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (entries.length > 0) {
          setActiveIndex((prev) => (prev - 1 + entries.length) % entries.length);
        }
        return;
      }
      if (e.key === 'Enter' && safeIndex >= 0 && entries[safeIndex]) {
        if (e.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        entries[safeIndex].run();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, entries, safeIndex, onClose]);

  const sectionTitle = (sec: PaletteEntry['section']) => {
    switch (sec) {
      case 'otp':
        return tr('最新验证码速递', 'Latest OTPs');
      case 'messages':
        return query.trim()
          ? tr('邮件全文匹配 (FTS5)', 'Full-Text Email Matches')
          : tr('最近收件', 'Recent Emails');
      case 'views':
        return tr('视图与邮箱直达', 'Views & Mailboxes');
      case 'actions':
        return tr('快捷操作', 'Quick Actions');
    }
  };

  return (
    <div
      ref={backdropRef}
      data-mh-modal-open={open ? '1' : undefined}
      onClick={onClose}
      role="dialog"
      aria-modal={open ? 'true' : undefined}
      aria-label={tr('聚光灯全文搜索与快捷指令面板', 'Spotlight Command Palette')}
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-start justify-center pt-[10vh] px-3 sm:px-6 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl bg-white/98 dark:bg-tg-panel/98 backdrop-blur-xl border border-slate-200/90 dark:border-tg-elevated shadow-2xl overflow-hidden flex flex-col max-h-[76vh]"
      >
        {/* 聚光灯搜索输入栏 */}
        <div className="px-4 py-3.5 border-b border-slate-200/80 dark:border-tg-canvas flex items-center gap-2.5">
          {searchingFTS ? (
            <Loader2 className={`w-4 h-4 ${accentIconText} animate-spin shrink-0`} />
          ) : (
            <Search className={`w-4 h-4 ${accentIconText} shrink-0`} />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(
              '搜索邮件全文、验证码、邮箱账号或输入快捷指令...',
              'Search emails, OTP codes, mailboxes, or quick actions...'
            )}
            className="flex-1 min-w-0 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
          />

          {/* 单账号模式下允许一键切换仅当前账号 / 全部账号范围 */}
          {activeAccount && (
            <button
              type="button"
              onClick={() => setSearchAllAccounts((v) => !v)}
              title={
                searchAllAccounts
                  ? tr('当前搜索全部邮箱，点击切回当前账号范围', 'Searching all mailboxes; click to scope to current account')
                  : tr('当前仅搜此账号，点击切换为搜索全部邮箱', 'Scoped to current account; click to search all mailboxes')
              }
              className={`hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors shrink-0 cursor-pointer ${
                searchAllAccounts
                  ? 'bg-slate-100 dark:bg-tg-input border-slate-200 dark:border-tg-border text-slate-600 dark:text-tg-muted'
                  : IS_LITE_EDITION
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800/70 text-emerald-700 dark:text-emerald-300'
                  : 'bg-tg-accent/10 dark:bg-tg-accent/22 border-tg-accent/25 dark:border-tg-accent/35 text-tg-accent-ink dark:text-tg-accent-bright'
              }`}
            >
              <span className="max-w-[100px] truncate">
                {searchAllAccounts
                  ? tr('全部邮箱', 'All Mailboxes')
                  : activeAccount.display_name || activeAccount.email}
              </span>
            </button>
          )}

          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              title={tr('清空搜索', 'Clear search')}
              aria-label={tr('清空搜索', 'Clear search')}
              className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:text-tg-faint dark:hover:text-slate-200 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-tg-input text-[10px] font-mono text-slate-500 dark:text-tg-muted shrink-0">
            ESC
          </kbd>
        </div>

        {ftsError && (
          <div
            role="alert"
            className="mx-4 mb-2 px-3 py-2 rounded-xl border bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-[11px] flex items-center gap-2"
          >
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{ftsError}</span>
          </div>
        )}

        {batchTestStatus && (
          <div
            className={`mx-4 mb-2 px-3 py-2 rounded-xl border text-[11px] flex items-center gap-2 ${
              batchTestStatus.running
                ? 'bg-blue-50 dark:bg-blue-500/15 border-blue-200/70 dark:border-blue-500/30 text-blue-700 dark:text-blue-300'
                : batchTestStatus.error
                ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300'
                : 'bg-emerald-50 dark:bg-emerald-500/15 border-emerald-200/70 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
            }`}
          >
            {batchTestStatus.running && (
              <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            )}
            <span className="truncate">
              {batchTestStatus.running
                ? tr(
                    '正在批量验活全部已绑邮箱...',
                    'Batch testing all connected mailboxes...'
                  )
                : batchTestStatus.error || batchTestStatus.text}
            </span>
          </div>
        )}

        {/* 搜索结果与快捷指令滚动区 */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-1">
          {entries.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400 dark:text-tg-faint">
              {tr(
                '未找到匹配的邮件、验证码、邮箱或快捷指令',
                'No matching emails, OTPs, mailboxes, or actions found'
              )}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const prevSec = idx > 0 ? entries[idx - 1].section : null;
              const showHeader = prevSec !== entry.section;
              const active = idx === safeIndex;

              return (
                <React.Fragment key={entry.id}>
                  {showHeader && (
                    <div className="px-2.5 pt-2 pb-1 text-[10.5px] font-semibold text-slate-400 dark:text-tg-subtle flex items-center gap-1.5 select-none">
                      {entry.section === 'otp' && (
                        <KeyRound className="w-3 h-3" />
                      )}
                      {entry.section === 'messages' && (
                        <Mail className="w-3 h-3" />
                      )}
                      {entry.section === 'views' && (
                        <Inbox className="w-3 h-3" />
                      )}
                      {entry.section === 'actions' && (
                        <Sparkles className="w-3 h-3" />
                      )}
                      <span>{sectionTitle(entry.section)}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    data-palette-idx={idx}
                    onMouseMove={() => {
                      if (activeIndex !== idx) setActiveIndex(idx);
                    }}
                    onClick={() => entry.run()}
                    className={`w-full px-2.5 py-2 rounded-xl flex items-center gap-3 text-left transition-colors cursor-pointer ${
                      active
                        ? accentBg
                        : 'hover:bg-slate-100/80 dark:hover:bg-tg-surface text-slate-900 dark:text-tg-text'
                    }`}
                  >
                    {entry.icon}
                    <div className="min-w-0 flex-1">
                      <div
                        data-privacy={
                          entry.section === 'otp'
                            ? 'otp'
                            : entry.section === 'messages'
                            ? 'content'
                            : undefined
                        }
                        className="text-xs font-semibold truncate"
                      >
                        {entry.section === 'messages' &&
                        entry.id.startsWith('msg:') ? (
                          <SearchHighlightText
                            text={entry.title}
                            terms={extractSearchHighlightTerms(query)}
                          />
                        ) : (
                          entry.title
                        )}
                      </div>
                      <div
                        data-privacy={
                          entry.section === 'otp'
                            ? 'identity'
                            : entry.section === 'messages'
                            ? 'identity'
                            : undefined
                        }
                        className={`text-[11px] truncate mt-0.5 ${
                          active
                            ? 'text-white/85'
                            : 'text-slate-500 dark:text-tg-subtle'
                        }`}
                      >
                        {entry.section === 'messages' &&
                        entry.id.startsWith('msg:') ? (
                          <SearchHighlightText
                            text={entry.subtitle}
                            terms={extractSearchHighlightTerms(query)}
                          />
                        ) : (
                          entry.subtitle
                        )}
                      </div>
                    </div>
                    {entry.badge && (
                      <span
                        className={`shrink-0 text-[10.5px] px-2 py-0.5 rounded-full tabular-nums ${
                          active
                            ? 'bg-white/20 text-white font-medium'
                            : 'bg-slate-100 dark:bg-tg-input text-slate-500 dark:text-tg-muted'
                        }`}
                      >
                        {entry.badge}
                      </span>
                    )}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        {/* 底部键盘操作提示栏 */}
        <div className="px-4 py-2 bg-slate-50/90 dark:bg-tg-canvas-deep border-t border-slate-200/80 dark:border-tg-canvas flex items-center justify-between text-[11px] text-slate-400 dark:text-tg-faint select-none">
          <span>
            {tr(
              '↑↓ 选择项目 · Enter 立即跳转或执行',
              '↑↓ Navigate · Enter Open or execute'
            )}
          </span>
          <span className="font-mono">⌘K / Ctrl+K</span>
        </div>
      </div>
    </div>
  );
};

// 关闭态零开销拦截：避免宿主切换侧栏或更新列表时在后台重算近千行指令与图标列表；同时通过 useModalPresence 实现 150ms 极速打开 + 115ms 干脆收合
export const CommandPalette: React.FC<CommandPaletteProps> = React.memo(
  (props) => {
    const { mounted, backdropRef, panelRef } = useModalPresence(props.open, {
      variant: 'palette',
    });
    const [diagModalOpen, setDiagModalOpen] = useState(false);
    const handleOpenDiagnosticLogs = React.useCallback(
      () => setDiagModalOpen(true),
      []
    );
    return (
      <>
        {mounted ? (
          <CommandPaletteInner
            {...props}
            backdropRef={backdropRef}
            panelRef={panelRef}
            onOpenDiagnosticLogs={handleOpenDiagnosticLogs}
          />
        ) : null}
        <DiagnosticLogModal
          open={diagModalOpen}
          mode="viewer"
          onClose={() => setDiagModalOpen(false)}
        />
      </>
    );
  },
  (prev, next) => !prev.open && !next.open
);
