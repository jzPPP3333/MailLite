import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  Bookmark,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  Columns3,
  Copy,
  EyeOff,
  FileKey2,
  FolderPlus,
  Image as ImageIcon,
  KeyRound,
  Keyboard,
  Languages,
  Layers,
  LayoutList,
  Link2,
  ListChecks,
  Loader2,
  Mail,
  MessageSquare,
  MessageCircleMore,
  MessageSquareWarning,
  Moon,
  Plus,
  Radio,
  RefreshCw,
  Rss,
  Search,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  SquarePen,
  Sun,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type ChannelThread,
  type MessageSummary,
  type OTPBotSummary,
  type OutboxItemSummary,
  type SavedSearch,
  type SenderThread,
  type TGCustomFolder,
  type TGListGroupSortMode,
} from '../api/client';
import {
  GITHUB_ISSUES_URL,
  GITHUB_REPO_PATH,
  GITHUB_REPO_URL,
  GitHubIcon,
} from '../components/GitHubIcon';
import { IS_LITE_EDITION } from '../edition';
import { useModalPresence } from '../hooks/useAnimeMotion';
import { usePrivacyMask } from '../hooks/usePrivacyMask';
import { useUpdateAvailability } from '../hooks/useUpdateAvailability';
import { useTGSeamStyle } from '../hooks/useTGSeamStyle';
import { useWallpaper } from '../hooks/useWallpaper';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs } from '../mailPrefs';
import { openExternalUrl } from '../platform/bridge';
import type { ResolvedTheme } from '../theme';
import { TG_SEAM_AUTO_OPTIONS, TG_SEAM_OPTIONS } from '../utils/tgSeamPrefs';
import { resolveBuiltinPreset } from '../utils/wallpaperPrefs';
import {
  cycleAttachmentThumbHeightPreset,
  resolveAttachmentThumbPresetKey,
} from '../utils/attachmentPreview';
import {
  cycleBubbleMaxHeightPreset,
  resolveBubbleMaxHeightPresetKey,
} from '../utils/bubbleHeight';
import {
  formatUpdateBadgeHint,
  formatUpdateShortLabel,
} from '../utils/updateAvailability';
import type { ActiveChatTarget } from './TelegramChatList';
import { renderTGFolderIcon } from './TelegramFolderModal';
import { SenderAvatar } from '../components/SenderAvatar';
import { SearchHighlightText } from '../components/SearchHighlightText';
import { extractSearchHighlightTerms } from '../utils/searchQuery';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
  shouldHideFeedbackBotForOfficialSelf,
} from '../utils/officialFeedback';
import {
  cleanPreviewText,
  computeConversationKey,
  formatTGChatListTime,
  getAvatarGradient,
  getAvatarInitials,
  getFolderColorStyles,
  inferLocalSenderCategory,
} from './tgUtils';

interface TelegramCommandPaletteProps {
  open: boolean;
  senders: SenderThread[];
  channels: ChannelThread[];
  customFolders?: TGCustomFolder[];
  groupSortMode?: TGListGroupSortMode;
  accounts: Account[];
  otpBot: OTPBotSummary;
  accountScopeId: number;
  resolvedTheme: ResolvedTheme;
  chatDisplayMode: 'bubble' | 'card';
  pinnedStripCollapsed?: boolean;
  onClose: () => void;
  onSelectChat: (target: ActiveChatTarget | { kind: 'action_bot' }) => void;
  onFocusMessage?: (messageId: number) => void;
  onSelectCustomFolder?: (folderId: number) => void;
  onOpenCreateFolder?: () => void;
  onChangeGroupSortMode?: (mode: TGListGroupSortMode) => void;
  onOpenTriage: () => void;
  onSyncAll: () => void;
  onToggleChatDisplayMode: () => void;
  onTogglePinnedStrip?: () => void;
  onToggleTheme: () => void;
  onOpenCompose?: () => void;
  onOpenAddAccount?: () => void;
  onOpenBackupAccount?: () => void;
  onEditAccount?: (acc: Account) => void;
  onOpenSettings?: () => void;
  onOpenUpdates?: () => void;
  onOpenShareLinks?: () => void;
  onOpenShortcuts?: () => void;
  onMarkAllRead?: () => void | Promise<unknown>;
  currentSearch?: string;
  savedSearches?: SavedSearch[];
  onApplySavedSearch?: (search: SavedSearch) => void;
  onSaveSearch?: (query: string) => void | Promise<void>;
  onDeleteSavedSearch?: (search: SavedSearch) => void | Promise<void>;
  onSwitchClassic: () => void;
}

interface PaletteEntry {
  id: string;
  section: 'otp' | 'saved' | 'threads' | 'messages' | 'actions';
  title: string;
  subtitle: string;
  badge?: string;
  icon: React.ReactNode;
  run: () => void | Promise<void>;
  onDelete?: () => void | Promise<void>;
  deleteTitle?: string;
}

interface TelegramCommandPaletteInnerProps extends TelegramCommandPaletteProps {
  backdropRef: React.RefObject<HTMLDivElement | null>;
  panelRef: React.RefObject<HTMLDivElement | null>;
}

const TelegramCommandPaletteInner: React.FC<TelegramCommandPaletteInnerProps> = ({
  open,
  backdropRef,
  panelRef,
  senders,
  channels,
  customFolders = [],
  groupSortMode = 'time',
  accounts,
  otpBot,
  accountScopeId,
  resolvedTheme,
  chatDisplayMode,
  pinnedStripCollapsed = false,
  onClose,
  onSelectChat,
  onFocusMessage,
  onSelectCustomFolder,
  onOpenCreateFolder,
  onChangeGroupSortMode,
  onOpenTriage,
  onSyncAll,
  onToggleChatDisplayMode,
  onTogglePinnedStrip,
  onToggleTheme,
  onOpenCompose,
  onOpenAddAccount,
  onOpenBackupAccount,
  onEditAccount,
  onOpenSettings,
  onOpenUpdates,
  onOpenShareLinks,
  onOpenShortcuts,
  onMarkAllRead,
  currentSearch = '',
  savedSearches = [],
  onApplySavedSearch,
  onSaveSearch,
  onDeleteSavedSearch,
  onSwitchClassic,
}) => {
  const { isEn, toggleLang, tr } = useI18n();
  const updateState = useUpdateAvailability();
  const updateHint = formatUpdateBadgeHint(updateState, tr);
  const updateShortLabel = formatUpdateShortLabel(updateState, tr);
  const {
    defaultBodyMode,
    allowRemoteImages,
    attachmentThumbHeight,
    bubbleMaxHeight,
    collapseLongBubbles,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
    setBubbleMaxHeight,
    setCollapseLongBubbles,
  } = useMailDisplayPrefs();
  const { seamStyle, setSeamStyle, autoMode, setAutoMode } = useTGSeamStyle();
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
  const [remoteSenders, setRemoteSenders] = useState<SenderThread[]>([]);
  const [remoteMessages, setRemoteMessages] = useState<MessageSummary[]>([]);
  const [ftsError, setFtsError] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [pendingOutbox, setPendingOutbox] = useState<OutboxItemSummary[]>([]);
  const [batchTestStatus, setBatchTestStatus] = useState<{
    running: boolean;
    text?: string;
    error?: string;
  } | null>(null);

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
    setRemoteSenders([]);
    setRemoteMessages([]);
    setFtsError(null);
    setCopiedCode(null);
    setBatchTestStatus(null);
    setPendingOutbox([]);
    let cancelled = false;
    if (!IS_LITE_EDITION) {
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
    }
    const t = setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => {
      cancelled = true;
      clearTimeout(t);
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [open]);

  // 输入关键词时联动 SQLite FTS5 搜索全库联系人与邮件正文
  useEffect(() => {
    if (!open) return;
    const kw = query.trim();
    if (!kw) {
      setRemoteSenders([]);
      setRemoteMessages([]);
      setFtsError(null);
      setSearchingFTS(false);
      return;
    }

    let cancelled = false;
    setSearchingFTS(true);
    setFtsError(null);
    const timer = setTimeout(async () => {
      try {
        const [thRes, msgRes] = await Promise.all([
          api.listTGThreads({
            mode: 'sender',
            account_id: accountScopeId,
            search: kw,
            limit: 12,
          }),
          api.listMessages({
            account_id: accountScopeId,
            search: kw,
            sort: 'relevance',
            limit: 12,
          }),
        ]);
        if (!cancelled) {
          setRemoteSenders(thRes.senders || []);
          setRemoteMessages(msgRes.items || []);
          setFtsError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setRemoteSenders([]);
          setRemoteMessages([]);
          setFtsError(err instanceof Error ? err.message : null);
        }
      } finally {
        if (!cancelled) setSearchingFTS(false);
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, accountScopeId]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const kw = query.trim().toLowerCase();
    const list: PaletteEntry[] = [];

    // 1. 验证码快捷项
    if (
      otpBot.last_otp_code &&
      (!kw ||
        otpBot.last_otp_code.toLowerCase().includes(kw) ||
        'otp'.includes(kw) ||
        '验证码'.includes(kw) ||
        otpBot.last_sender_name.toLowerCase().includes(kw))
    ) {
      const code = otpBot.last_otp_code;
      list.push({
        id: `otp-copy-${code}`,
        section: 'otp',
        title:
          copiedCode === code
            ? tr(`已复制最新验证码 ${code}`, `Copied latest OTP ${code}`)
            : tr(`一键复制验证码 ${code}`, `Copy latest OTP ${code}`),
        subtitle: `${
          otpBot.last_sender_name ? `${otpBot.last_sender_name} · ` : ''
        }${cleanPreviewText(otpBot.last_subject)}`,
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
        id: 'otp-open-bot',
        section: 'otp',
        title: tr('打开「验证码速递 Bot」', 'Open OTP Express Bot'),
        subtitle: tr(
          `查看全部 ${otpBot.total_count} 条提取验证码记录`,
          `Browse all ${otpBot.total_count} extracted OTP messages`
        ),
        badge: otpBot.unread_count > 0 ? String(otpBot.unread_count) : undefined,
        icon: (
          <div className="w-8 h-8 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
        ),
        run: () => {
          onSelectChat({ kind: 'otp_bot' });
          onClose();
        },
      });

      if (!IS_LITE_EDITION) {
        list.push({
          id: 'action-bot-open',
          section: 'otp',
          title: tr('打开「行动助手 Bot」', 'Open Actions Assistant Bot'),
          subtitle: tr(
            '查看全局待办、日程与稍后处理，支持完成、RSVP 与定位原对话',
            'Browse tasks, events & snoozed mail with one-click actions'
          ),
          icon: (
            <div className="w-8 h-8 rounded-full bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4" />
            </div>
          ),
          run: () => {
            onSelectChat({ kind: 'action_bot' });
            onClose();
          },
        });
      }
    }

    // 1.5 已保存搜索（无输入或匹配时展示，点击直接回填到 /tg 搜索框，支持右侧一键删除）
    for (const saved of savedSearches) {
      if (
        kw &&
        !saved.name.toLowerCase().includes(kw) &&
        !saved.query.toLowerCase().includes(kw) &&
        !'saved search bookmark 已保存 搜索 书签 条件'.includes(kw)
      ) {
        continue;
      }
      list.push({
        id: `saved-search:${saved.id}`,
        section: 'saved',
        title: saved.name,
        subtitle: `${tr('已保存搜索', 'Saved search')} · ${saved.query}`,
        badge: saved.pinned ? tr('置顶', 'Pinned') : undefined,
        icon: (
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated text-tg-accent-ink dark:text-tg-accent-soft flex items-center justify-center shrink-0">
            <Bookmark className="w-4 h-4" />
          </div>
        ),
        run: () => {
          onApplySavedSearch?.(saved);
          onClose();
        },
        onDelete: onDeleteSavedSearch
          ? () => onDeleteSavedSearch(saved)
          : undefined,
        deleteTitle: tr(
          `删除已保存搜索「${saved.name}」`,
          `Delete saved search "${saved.name}"`
        ),
      });
    }

    // 2. 联系人对话与邮箱频道
    const sourceSenders = kw ? remoteSenders : senders.slice(0, 8);
    for (const s of sourceSenders) {
      const isFeedbackBot = isOfficialFeedbackEmail(
        s.sender_address || s.sender_key
      );
      const displayName = isFeedbackBot
        ? getOfficialFeedbackBotName(tr)
        : s.sender_name;
      const cat =
        s.category ||
        inferLocalSenderCategory(
          s.sender_address,
          s.sender_key,
          s.category_override,
          s.otp_count,
          Boolean(s.last_verify_url),
          s.outbound_count || 0
        );
      const grad = getAvatarGradient(s.sender_key);
      const ini = getAvatarInitials(displayName, s.sender_address);
      list.push({
        id: `sender:${s.sender_key}`,
        section: 'threads',
        title: isFeedbackBot ? `${displayName} · BOT` : displayName,
        subtitle:
          cleanPreviewText(s.last_subject) ||
          s.sender_address ||
          cleanPreviewText(s.last_snippet),
        badge: formatTGChatListTime(s.last_received_at),
        icon: isFeedbackBot ? (
          <SenderAvatar
            address={OFFICIAL_FEEDBACK_EMAIL}
            name="MailLite"
            sizeClass="w-8 h-8 shrink-0"
            roundedClass="rounded-full"
          />
        ) : (
          <div
            className={`w-8 h-8 ${
              cat === 'feeds' ? 'rounded-xl' : 'rounded-full'
            } bg-gradient-to-br ${grad} text-white font-bold text-xs flex items-center justify-center shrink-0`}
          >
            {ini}
          </div>
        ),
        run: () => {
          onSelectChat({
            kind: 'sender',
            senderKey: s.sender_key,
            senderName: displayName,
            senderAddress: s.sender_address,
          });
          onClose();
        },
      });
    }

    // 匹配邮箱频道
    const matchedChannels = (
      channels.length > 0
        ? channels
        : accounts.map((a) => ({
            account_id: a.id,
            email: a.email,
            display_name: a.display_name,
            unread_count: a.unread_count,
          }))
    ).filter((ch) => {
      if (!kw) return false;
      return (
        ch.email.toLowerCase().includes(kw) ||
        (ch.display_name || '').toLowerCase().includes(kw)
      );
    });

    for (const ch of matchedChannels.slice(0, 4)) {
      list.push({
        id: `channel:${ch.account_id}`,
        section: 'threads',
        title: ch.display_name || ch.email,
        subtitle: `${tr('邮箱频道', 'Mailbox Channel')} · ${ch.email}`,
        badge: ch.unread_count > 0 ? String(ch.unread_count) : undefined,
        icon: isOfficialFeedbackEmail(ch.email) ? (
          <SenderAvatar
            address={ch.email}
            name="MailLite"
            sizeClass="w-8 h-8 shrink-0"
            roundedClass="rounded-full"
          />
        ) : (
          <div className="w-8 h-8 rounded-full bg-tg-accent/15 text-tg-accent-ink dark:text-tg-accent-soft flex items-center justify-center shrink-0">
            <Radio className="w-4 h-4" />
          </div>
        ),
        run: () => {
          onSelectChat({ kind: 'channel', accountId: ch.account_id });
          onClose();
        },
      });
    }

    // 3. FTS5 全文搜索命中的具体邮件
    if (kw && remoteMessages.length > 0) {
      for (const m of remoteMessages.slice(0, 8)) {
        const convKey = computeConversationKey(
          m.direction,
          m.from_address,
          m.from_name,
          m.to_address
        );
        const peerName =
          m.direction === 'outbound'
            ? m.to_address
            : m.from_name || m.from_address;
        const peerAddr =
          m.direction === 'outbound' ? m.to_address : m.from_address;
        const snippetPreview =
          kw && m.search_snippet ? m.search_snippet : m.snippet;
        list.push({
          id: `msg:${m.id}`,
          section: 'messages',
          title:
            cleanPreviewText(m.subject) || tr('（无主题邮件）', '(No subject)'),
          subtitle: `${peerName}${
            m.otp_code ? ` · [${m.otp_code}]` : ''
          } · ${cleanPreviewText(snippetPreview)}`,
          badge: formatTGChatListTime(m.received_at),
          icon: (
            <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-elevated text-tg-accent-ink dark:text-tg-accent-soft flex items-center justify-center shrink-0">
              <Mail className="w-4 h-4" />
            </div>
          ),
          run: () => {
            if (onFocusMessage) {
              onFocusMessage(m.id);
            } else {
              onSelectChat({
                kind: 'sender',
                senderKey: convKey,
                senderName: peerName,
                senderAddress: peerAddr,
              });
            }
            onClose();
          },
        });
      }
    }

    // 4. 自定义会话文件夹快速跳转 + 快捷操作命令
    for (const f of customFolders) {
      if (
        !kw ||
        f.name.toLowerCase().includes(kw) ||
        'folder'.includes(kw) ||
        '文件夹'.includes(kw)
      ) {
        const st = getFolderColorStyles(f.color);
        list.push({
          id: `custom-folder:${f.id}`,
          section: 'actions',
          title: `${tr('切换至文件夹：', 'Switch to Folder: ')}${f.name}`,
          subtitle: tr(
            `包含 ${f.thread_count} 个联系人会话${
              f.unread_count > 0 ? ` · ${f.unread_count} 封未读` : ''
            }`,
            `${f.thread_count} conversations${
              f.unread_count > 0 ? ` · ${f.unread_count} unread` : ''
            }`
          ),
          badge: f.unread_count > 0 ? String(f.unread_count) : undefined,
          icon: (
            <div
              className={`w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-input ${st.idleIcon} flex items-center justify-center shrink-0`}
            >
              {renderTGFolderIcon(f.icon, 'w-4 h-4')}
            </div>
          ),
          run: () => {
            onSelectCustomFolder?.(f.id);
            onClose();
          },
        });
      }
    }

    const effectiveSaveQuery = (query.trim() || currentSearch.trim()).trim();
    const alreadySavedEffectiveQuery = effectiveSaveQuery
      ? savedSearches.some(
          (s) => s.query.trim().toLowerCase() === effectiveSaveQuery.toLowerCase()
        )
      : false;

    const commands: Array<{
      id: string;
      keywords: string;
      title: string;
      subtitle: string;
      icon: React.ReactNode;
      run: () => void | Promise<void>;
    }> = [
      ...(effectiveSaveQuery && !alreadySavedEffectiveQuery && onSaveSearch
        ? [
            {
              id: 'cmd-save-current-search',
              keywords: `save search bookmark 保存 搜索 书签 条件 ${effectiveSaveQuery.toLowerCase()}`,
              title: tr(
                `保存搜索条件「${effectiveSaveQuery.slice(0, 48)}」`,
                `Save Search "${effectiveSaveQuery.slice(0, 48)}"`
              ),
              subtitle: tr(
                '保存到命令面板，下次打开 ⌘K 可一键复现此过滤条件',
                'Save to command palette for one-click reuse via ⌘K'
              ),
              icon: <Bookmark className="w-4 h-4 text-tg-accent" />,
              run: async () => {
                await onSaveSearch(effectiveSaveQuery);
              },
            },
          ]
        : []),
      ...(!IS_LITE_EDITION && onOpenCompose
        ? [
            {
              id: 'cmd-compose',
              keywords: 'compose write new send mail 写信 新邮件 发邮件 撰写',
              title: tr('撰写新邮件', 'Compose New Email'),
              subtitle: tr(
                '打开极简写信器（支持 Cc/Bcc、粘贴截图与草稿防丢，快捷键 C）',
                'Open compose modal with Cc/Bcc, screenshot paste & draft autosave (C)'
              ),
              icon: <SquarePen className="w-4 h-4 text-tg-accent" />,
              run: () => {
                onClose();
                onOpenCompose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-new-folder',
        keywords: 'folder 新建 文件夹 标签 分组 custom',
        title: tr('新建 Telegram 自定义会话文件夹', 'Create Custom Chat Folder'),
        subtitle: tr(
          '按联系人或整个收件箱创建专属标签页（如工作客户 / 财务报销）',
          'Group specific contacts or whole mailboxes into a dedicated tab'
        ),
        icon: <FolderPlus className="w-4 h-4 text-tg-accent" />,
        run: () => {
          onClose();
          onOpenCreateFolder?.();
        },
      },
      {
        id: 'cmd-sort-scene',
        keywords: 'scene 场景 智能 分类 折叠 group',
        title:
          groupSortMode === 'scene'
            ? tr('恢复「按时间分段」会话列表', 'Switch List to Time Buckets')
            : tr('切换列表为「智能场景折叠分组」', 'Group Chats by Smart Scenes'),
        subtitle: tr(
          '自动归类为验证码安全、真人往来、账单财务、开发运维与订阅推广',
          'Auto-group into Security, People, Billing, Dev & Promo'
        ),
        icon: <Layers className="w-4 h-4 text-tg-accent" />,
        run: () => {
          onChangeGroupSortMode?.(groupSortMode === 'scene' ? 'time' : 'scene');
          onClose();
        },
      },
      {
        id: 'cmd-sort-unread-volume',
        keywords: 'sort unread volume 未读 优先 频次 封数 排序',
        title:
          groupSortMode === 'unread_first'
            ? tr('切换列表为「按往来封数频次排序」', 'Sort Chats by Message Volume')
            : tr(
                '切换列表为「未读与星标优先」',
                'Sort Chats by Unread & Starred First'
              ),
        subtitle: tr(
          '在未读待办置顶与高频发件人排行间快速切换',
          'Switch between unread-first priority and total message count ranking'
        ),
        icon: <ArrowUpDown className="w-4 h-4 text-emerald-500" />,
        run: () => {
          onChangeGroupSortMode?.(
            groupSortMode === 'unread_first' ? 'volume' : 'unread_first'
          );
          onClose();
        },
      },
      {
        id: 'cmd-triage',
        keywords: 'triage 分拣 清理 归档 已读 clean',
        title: tr('打开「一分钟今日分拣」', 'Open Quick Triage'),
        subtitle: tr(
          '批量标已读未读验证码、一键折叠机器通知（支持撤销）',
          'Batch mark OTPs read & archive feed notifications with Undo'
        ),
        icon: <ListChecks className="w-4 h-4 text-tg-accent" />,
        run: () => {
          onClose();
          onOpenTriage();
        },
      },
      {
        id: 'cmd-display-mode',
        keywords: 'card bubble 卡片 气泡 模式 view',
        title:
          chatDisplayMode === 'bubble'
            ? tr('切换为「邮件卡片」阅读模式', 'Switch to Email Cards mode')
            : tr('切换为「聊天气泡」对话模式', 'Switch to Chat Bubbles mode'),
        subtitle: tr(
          '在轻快聊天气泡与舒展完整邮件卡片间随时切换',
          'Toggle between compact chat bubbles and full email cards'
        ),
        icon:
          chatDisplayMode === 'bubble' ? (
            <LayoutList className="w-4 h-4 text-tg-accent" />
          ) : (
            <MessageSquare className="w-4 h-4 text-tg-accent" />
          ),
        run: () => {
          onToggleChatDisplayMode();
          onClose();
        },
      },
      ...(onTogglePinnedStrip
        ? [
            {
              id: 'cmd-toggle-pinned-strip',
              keywords:
                'pinned strip collapse fold hide show top bar otp bot 折叠 收起 展开 隐藏 显示 顶部 快捷 圆形 聚合 置顶 验证码',
              title: pinnedStripCollapsed
                ? tr('展开顶部快捷置顶栏', 'Expand Top Quick-Access Strip')
                : tr('折叠顶部快捷置顶栏', 'Collapse Top Quick-Access Strip'),
              subtitle: tr(
                '折叠或展开列表顶部的验证码 Bot、官方反馈与置顶头像条',
                'Toggle the top strip for OTP Bot, Feedback Bot, and pinned avatars'
              ),
              icon: pinnedStripCollapsed ? (
                <ChevronDown className="w-4 h-4 text-tg-accent" />
              ) : (
                <ChevronUp className="w-4 h-4 text-tg-accent" />
              ),
              run: () => {
                onTogglePinnedStrip();
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-body-mode',
        keywords:
          'html rich plain original 富文本 原信排版 纯文本 默认排版 排版',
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
          '在「原信排版 → 富文本 → 纯文本」三种默认打开方式间一键切换',
          'Cycle default view between Original Layout, Rich HTML, and Plain Text'
        ),
        icon: <Code2 className="w-4 h-4 text-tg-accent" />,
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
              keywords: 'image remote block show 外链 图片 屏蔽 展示 显示',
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
                <ImageIcon className="w-4 h-4 text-tg-accent" />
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
        icon: <ImageIcon className="w-4 h-4 text-tg-accent" />,
        run: () => {
          setAttachmentThumbHeight(
            cycleAttachmentThumbHeightPreset(attachmentThumbHeight)
          );
          onClose();
        },
      },
      {
        id: 'cmd-bubble-max-height',
        keywords:
          'bubble height collapse expand long message max height 气泡 高度 最大高度 折叠 展开 长邮件',
        title: (() => {
          const preset = resolveBubbleMaxHeightPresetKey(bubbleMaxHeight);
          const presetLabelZh =
            preset === 'compact'
              ? '小'
              : preset === 'standard'
              ? '中'
              : preset === 'large'
              ? '大'
              : '自定义';
          const presetLabelEn =
            preset === 'compact'
              ? 'Small'
              : preset === 'standard'
              ? 'Medium'
              : preset === 'large'
              ? 'Large'
              : 'Custom';
          return tr(
            `切换消息气泡最大高度（当前：${bubbleMaxHeight}px · ${presetLabelZh}）`,
            `Cycle Message Bubble Max Height (Current: ${bubbleMaxHeight}px · ${presetLabelEn})`
          );
        })(),
        subtitle: tr(
          '在小 (320px)、中 (540px)、大 (840px) 间切换，或在系统设置中精确自定义高度',
          'Cycle between Small (320px), Medium (540px), and Large (840px), or customize in Settings'
        ),
        icon: <MessageSquare className="w-4 h-4 text-tg-accent" />,
        run: () => {
          if (!collapseLongBubbles) setCollapseLongBubbles(true);
          setBubbleMaxHeight(cycleBubbleMaxHeightPreset(bubbleMaxHeight));
          onClose();
        },
      },
      {
        id: 'cmd-toggle-collapse-long-bubbles',
        keywords:
          'expand full body collapse long message bubble 展开 完整 正文 折叠 长邮件 开关',
        title: collapseLongBubbles
          ? tr('切换为默认展开完整正文（关闭自动折叠）', 'Always Expand Long Message Bodies')
          : tr('恢复默认折叠超长正文', 'Enable Auto-collapse for Long Bodies'),
        subtitle: collapseLongBubbles
          ? tr(
              `当前超出 ${bubbleMaxHeight}px 会自动折叠；开启后长邮件直接完整展示`,
              `Currently collapses bodies taller than ${bubbleMaxHeight}px; turn off to always show full text`
            )
          : tr(
              `当前已完整展示长正文；开启后恢复按 ${bubbleMaxHeight}px 自动折叠`,
              `Currently showing full long bodies; re-enable to collapse at ${bubbleMaxHeight}px`
            ),
        icon: <MessageSquare className="w-4 h-4 text-tg-accent" />,
        run: () => {
          setCollapseLongBubbles(!collapseLongBubbles);
          onClose();
        },
      },
      {
        id: 'cmd-sync-all',
        keywords: 'sync refresh 同步 刷新 收信',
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
      ...(onMarkAllRead
        ? [
            {
              id: 'cmd-mark-all-read',
              keywords: 'read mark all unread 已读 全部已读 清除未读 当前范围',
              title: tr(
                '将当前范围未读全部标为已读',
                'Mark All Unread in Current Scope as Read'
              ),
              subtitle: tr(
                '一键清除当前筛选、邮箱或文件夹范围内的全部未读邮件',
                'Mark all unread emails in the active scope, mailbox, or folder as read'
              ),
              icon: <CheckCheck className="w-4 h-4 text-tg-accent" />,
              run: () => {
                void onMarkAllRead();
                onClose();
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
                'Alt+F 沉浸阅读 · Alt+C 复制验证码 · ? 速查 · from:/has:/re: 算子',
                'Alt+F immersive · Alt+C copy OTP · ? help · from:/has:/re: operators'
              ),
              icon: <Keyboard className="w-4 h-4 text-violet-500" />,
              run: () => {
                onClose();
                onOpenShortcuts();
              },
            },
          ]
        : []),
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
              icon: <Link2 className="w-4 h-4 text-tg-accent" />,
              run: () => {
                onClose();
                onOpenShareLinks();
              },
            },
          ]
        : []),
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
          '在已上传的本地壁纸、内置精选渐变与纯净默认间循环切换，或在系统设置中上传新图',
          'Cycle through uploaded wallpapers, curated presets & pure canvas, or upload in Settings'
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
        id: 'cmd-cycle-seam',
        keywords:
          'seam border island floating atmospheric split 分栏 交界 边框 双岛 悬浮 渐融',
        title: (() => {
          const cur =
            TG_SEAM_OPTIONS.find((o) => o.key === seamStyle) ||
            TG_SEAM_OPTIONS[0];
          return tr(
            `切换分栏交界衔接样式（当前：${cur.shortZh}）`,
            `Cycle Pane Seam Style (Current: ${cur.shortEn})`
          );
        })(),
        subtitle: tr(
          '在 1 渐融无界、2 悬浮左岛、4 对称双岛与 0 经典细线间循环（Alt+1/2/4/0）',
          'Cycle between 1 Seamless, 2 Floating Rail, 4 Twin Islands & 0 Classic (Alt+1/2/4/0)'
        ),
        icon: <Columns3 className="w-4 h-4 text-sky-500" />,
        run: () => {
          const idx = TG_SEAM_OPTIONS.findIndex((o) => o.key === seamStyle);
          const next =
            TG_SEAM_OPTIONS[(idx + 1 + TG_SEAM_OPTIONS.length) % TG_SEAM_OPTIONS.length];
          setSeamStyle(next.key);
          onClose();
        },
      },
      {
        id: 'cmd-cycle-seam-auto',
        keywords:
          'seam auto switch launch daily adaptive 自动切换 分栏 交界 每日 启动 智能',
        title: (() => {
          const cur =
            TG_SEAM_AUTO_OPTIONS.find((o) => o.key === autoMode) ||
            TG_SEAM_AUTO_OPTIONS[0];
          return tr(
            `切换分栏交界自动模式（当前：${cur.shortZh}）`,
            `Cycle Pane Seam Auto Mode (Current: ${cur.shortEn})`
          );
        })(),
        subtitle: tr(
          '在 关闭、每次启动、每日一换 与 智能适配 间循环',
          'Cycle between Off, On Launch, Daily & Adaptive'
        ),
        icon: <Columns3 className="w-4 h-4 text-sky-500" />,
        run: () => {
          const idx = TG_SEAM_AUTO_OPTIONS.findIndex((o) => o.key === autoMode);
          const next =
            TG_SEAM_AUTO_OPTIONS[
              (idx + 1 + TG_SEAM_AUTO_OPTIONS.length) % TG_SEAM_AUTO_OPTIONS.length
            ];
          setAutoMode(next.key);
          onClose();
        },
      },
      {
        id: 'cmd-theme',
        keywords: 'theme dark light 夜间 日间 主题 深色 浅色',
        title:
          resolvedTheme === 'dark'
            ? tr('切换为日间浅色模式', 'Switch to Light Mode')
            : tr('切换为夜间深色模式', 'Switch to Dark Mode'),
        subtitle: tr(
          '即时切换界面明暗外观配色',
          'Toggle light/dark appearance'
        ),
        icon:
          resolvedTheme === 'dark' ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4 text-tg-accent" />
          ),
        run: () => {
          onToggleTheme();
          onClose();
        },
      },
      ...(onEditAccount && accounts.length > 0
        ? [
            {
              id: 'cmd-manage-accounts',
              keywords: 'account mailbox detail info config status 管理 查看 邮箱 账号 详情 状态 配置',
              title: tr(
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
              icon: <SlidersHorizontal className="w-4 h-4 text-tg-accent" />,
              run: () => {
                onClose();
                const target =
                  (accountScopeId > 0
                    ? accounts.find((a) => a.id === accountScopeId)
                    : undefined) || accounts[0];
                if (target) onEditAccount(target);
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
                    <SlidersHorizontal className="w-4 h-4 text-slate-500 dark:text-tg-muted" />
                  ),
                  run: () => {
                    onClose();
                    onEditAccount(acc);
                  },
                }))
              : []),
          ]
        : []),
      ...(onOpenAddAccount
        ? [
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
          ]
        : []),
      ...(onOpenSettings
        ? [
            {
              id: 'cmd-settings',
              keywords:
                'settings config proxy qr theme 设置 配置 代理 扫码 通知 更新',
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
              icon: (
                <Settings className="w-4 h-4 text-slate-500 dark:text-tg-muted" />
              ),
              run: () => {
                onClose();
                onOpenSettings();
              },
            },
          ]
        : []),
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
                  <RefreshCw className="w-4 h-4 text-tg-accent" />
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
      {
        id: 'cmd-classic',
        keywords: 'classic 三栏 传统 视图 workbench',
        title: tr('切换到经典三栏收件工作台', 'Switch to Classic 3-Pane View'),
        subtitle: tr(
          '前往传统三栏高效邮件列表与详情视图 (/)',
          'Open classic 3-column inbox workbench (/)'
        ),
        icon: (
          <Columns3 className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft" />
        ),
        run: () => {
          onClose();
          onSwitchClassic();
        },
      },
      ...(!IS_LITE_EDITION &&
      accounts.length > 0 &&
      !shouldHideFeedbackBotForOfficialSelf(accounts, accountScopeId)
        ? [
            {
              id: 'cmd-official-feedback',
              keywords:
                'feedback official support bug suggest wish feature bot maillite 官方 反馈 许愿 愿望 机器人 建议 新功能 客服 报错 联系开发者',
              title: tr(
                '与 MailLite 官方反馈 Bot 对话（许愿 / 报 Bug / 提改进）',
                'Chat with MailLite Feedback Bot'
              ),
              subtitle: tr(
                `${OFFICIAL_FEEDBACK_BOT_HANDLE} · ${OFFICIAL_FEEDBACK_EMAIL} · 纯标准邮件双向沟通，支持粘贴截图`,
                `${OFFICIAL_FEEDBACK_BOT_HANDLE} · ${OFFICIAL_FEEDBACK_EMAIL} · Direct email chat with the developer`
              ),
              icon: (
                <MessageCircleMore className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft" />
              ),
              run: () => {
                onSelectChat({
                  kind: 'sender',
                  senderKey: OFFICIAL_FEEDBACK_EMAIL,
                  senderName: getOfficialFeedbackBotName(tr),
                  senderAddress: OFFICIAL_FEEDBACK_EMAIL,
                });
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-open-github-repo',
        keywords: 'github repo repository star source 开源 仓库 源码 项目',
        title: tr('打开 MailLite GitHub 开源仓库', 'Open MailLite GitHub Repository'),
        subtitle: tr(
          `github.com/${GITHUB_REPO_PATH} · 查看源码、文档或点亮 Star`,
          `github.com/${GITHUB_REPO_PATH} · Source code, docs & Star`
        ),
        icon: <GitHubIcon className="w-4 h-4 text-slate-700 dark:text-tg-text" />,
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
      },
    ];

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
      const outboxKeywords = `outbox scheduled pending send later cancel 定时 待发 队列 取消 撤回 ${item.to || ''} ${item.subject || ''}`;
      if (
        !kw ||
        targetLabel.toLowerCase().includes(kw) ||
        deliverLabel.toLowerCase().includes(kw) ||
        outboxKeywords.toLowerCase().includes(kw)
      ) {
        commands.unshift({
          id: `cmd-cancel-outbox-${item.id}`,
          keywords: outboxKeywords,
          title: tr(
            `取消待发邮件：${targetLabel}`,
            `Cancel pending email: ${targetLabel}`
          ),
          subtitle: tr(
            `预计 ${deliverLabel} 发出 · 收件人 ${item.to || '-'}`,
            `Scheduled ${deliverLabel} · To ${item.to || '-'}`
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
            <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-tg-input flex items-center justify-center shrink-0">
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
    otpBot,
    copiedCode,
    remoteSenders,
    senders,
    channels,
    customFolders,
    groupSortMode,
    accounts,
    accountScopeId,
    remoteMessages,
    chatDisplayMode,
    pinnedStripCollapsed,
    resolvedTheme,
    defaultBodyMode,
    allowRemoteImages,
    attachmentThumbHeight,
    bubbleMaxHeight,
    collapseLongBubbles,
    isEn,
    tr,
    toggleLang,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
    setBubbleMaxHeight,
    setCollapseLongBubbles,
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
    onSelectChat,
    onSelectCustomFolder,
    onOpenCreateFolder,
    onChangeGroupSortMode,
    onOpenTriage,
    onToggleChatDisplayMode,
    onTogglePinnedStrip,
    onSyncAll,
    onToggleTheme,
    onOpenCompose,
    onOpenAddAccount,
    onEditAccount,
    onOpenSettings,
    onOpenUpdates,
    onOpenShareLinks,
    onOpenShortcuts,
    onMarkAllRead,
    currentSearch,
    savedSearches,
    onApplySavedSearch,
    onSaveSearch,
    onDeleteSavedSearch,
    pendingOutbox,
    runBatchTestAllAccounts,
    onSwitchClassic,
    updateState.hasUpdate,
    updateHint,
    updateShortLabel,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const safeIndex =
    entries.length === 0 ? -1 : Math.min(activeIndex, entries.length - 1);

  // 键盘上下导航时自动将当前高亮项滚动到可视范围内
  useEffect(() => {
    if (!open || safeIndex < 0) return;
    const container = listRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-palette-idx="${safeIndex}"]`
    );
    el?.scrollIntoView({ block: 'nearest' });
  }, [open, safeIndex]);

  // 面板开启时在 window 级响应方向键、回车与 Esc，避免点击空白区域失焦导致键盘失效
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
      case 'saved':
        return tr('已保存搜索', 'Saved Searches');
      case 'threads':
        return query.trim()
          ? tr('匹配的联系人与频道', 'Matching Conversations')
          : tr('最近活跃会话', 'Recent Conversations');
      case 'messages':
        return tr('邮件全文匹配 (FTS5)', 'Full-Text Email Matches');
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
      style={!open ? { pointerEvents: 'none' } : undefined}
      className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs flex items-start justify-center pt-[10vh] px-3 sm:px-6 desktop-no-drag"
    >
      <div
        ref={panelRef}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl rounded-2xl bg-white/98 dark:bg-tg-panel/98 backdrop-blur-xl border border-slate-200/90 dark:border-tg-elevated shadow-2xl overflow-hidden flex flex-col max-h-[76vh]"
      >
        {/* 聚光灯搜索输入栏 */}
        <div className="px-4 py-3.5 border-b border-slate-200/80 dark:border-tg-canvas flex items-center gap-3">
          {searchingFTS ? (
            <Loader2 className="w-4 h-4 text-tg-accent animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-tg-accent dark:text-tg-accent-soft shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr(
              '搜索联系人、邮件全文、验证码或输入快捷动作...',
              'Search contacts, full-text emails, OTP codes, or actions...'
            )}
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-tg-faint outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              title={tr('清空搜索', 'Clear search')}
              aria-label={tr('清空搜索', 'Clear search')}
              className="p-1 rounded-full text-slate-400 hover:text-slate-600 dark:text-tg-faint dark:hover:text-slate-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-tg-input text-[10px] font-mono text-slate-500 dark:text-tg-muted">
            ESC
          </kbd>
        </div>

        {batchTestStatus && (
          <div
            className={`mx-4 mt-2 px-3 py-2 rounded-xl border text-[11px] flex items-center gap-2 ${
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

        {ftsError && (
          <div
            role="alert"
            className="mx-4 mb-2 px-3 py-2 rounded-xl border bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 text-[11px] flex items-center gap-2"
          >
            <span className="truncate">{ftsError}</span>
          </div>
        )}

        {/* 搜索结果与快捷指令滚动区 */}
        <div ref={listRef} className="flex-1 overflow-y-auto p-2 space-y-1">
          {entries.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400 dark:text-tg-faint">
              {tr(
                '未找到匹配的联系人、验证码或邮件内容',
                'No matching contacts, OTPs, or emails found'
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
                      {entry.section === 'saved' && (
                        <Bookmark className="w-3 h-3" />
                      )}
                      {entry.section === 'threads' && (
                        <Users className="w-3 h-3" />
                      )}
                      {entry.section === 'actions' && (
                        <Rss className="w-3 h-3" />
                      )}
                      <span>{sectionTitle(entry.section)}</span>
                    </div>
                  )}

                  <div
                    data-palette-idx={idx}
                    onMouseMove={() => {
                      if (activeIndex !== idx) setActiveIndex(idx);
                    }}
                    className={`group/pitem w-full rounded-xl flex items-center transition-colors ${
                      active
                        ? 'bg-tg-accent dark:bg-tg-selected text-white'
                        : 'hover:bg-slate-100/80 dark:hover:bg-tg-surface text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => entry.run()}
                      className="flex-1 min-w-0 px-2.5 py-2 flex items-center gap-3 text-left cursor-pointer"
                    >
                      {entry.icon}
                      <div className="min-w-0 flex-1">
                        <div
                          data-privacy={
                            entry.section === 'otp'
                              ? 'otp'
                              : entry.section === 'threads'
                              ? 'identity'
                              : entry.section === 'messages'
                              ? 'content'
                              : undefined
                          }
                          className="text-xs font-semibold truncate"
                        >
                          {entry.section === 'messages' ||
                          entry.section === 'threads' ? (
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
                            entry.section === 'otp' || entry.section === 'messages'
                              ? 'identity'
                              : entry.section === 'threads'
                              ? 'content'
                              : undefined
                          }
                          className={`text-[11px] truncate mt-0.5 ${
                            active
                              ? 'text-white/85'
                              : 'text-slate-500 dark:text-tg-subtle'
                          }`}
                        >
                          {entry.section === 'messages' ||
                          entry.section === 'threads' ? (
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
                    {entry.onDelete && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void entry.onDelete?.();
                        }}
                        title={entry.deleteTitle || tr('删除', 'Delete')}
                        aria-label={entry.deleteTitle || tr('删除', 'Delete')}
                        className={`mr-2 p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 ${
                          active
                            ? 'text-white/80 hover:text-white hover:bg-white/15'
                            : 'text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:text-tg-subtle dark:hover:text-rose-300 dark:hover:bg-rose-950/40'
                        }`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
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

// 关闭态零开销拦截：避免左栏开合或列表变更时在后台重算全量联系人、频道与指令列表；同时通过 useModalPresence 实现 150ms 极速打开 + 115ms 干脆收合
export const TelegramCommandPalette: React.FC<TelegramCommandPaletteProps> =
  React.memo(
    (props) => {
      const { mounted, backdropRef, panelRef } = useModalPresence(props.open, {
        variant: 'palette',
      });
      if (!mounted) return null;
      return (
        <TelegramCommandPaletteInner
          {...props}
          backdropRef={backdropRef}
          panelRef={panelRef}
        />
      );
    },
    (prev, next) => !prev.open && !next.open
  );
