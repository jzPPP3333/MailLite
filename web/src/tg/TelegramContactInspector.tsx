import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Film,
  Filter,
  FolderPlus,
  KeyRound,
  Link2,
  Mail,
  PanelRight,
  Paperclip,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  SquarePen,
  X,
} from 'lucide-react';
import {
  api,
  copyText,
  type Account,
  type Attachment,
  type ChatBubbleMessage,
  type SenderThread,
  type TGCustomFolder,
  type TGPrefAction,
  type TGSceneKey,
  type TGSenderCategory,
} from '../api/client';
import {
  AttachmentPreviewModal,
  getAttachmentPreviewKind,
  shouldInlineMediaAttachment,
  type PreviewAttachmentTarget,
} from '../components/AttachmentPreviewModal';
import { SenderAvatar } from '../components/SenderAvatar';
import { VideoThumbnailPreview } from '../components/VideoThumbnailPreview';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { useMailDisplayPrefs } from '../mailPrefs';
import { handleAttachmentLinkClick } from '../platform/bridge';
import { computeAttachmentThumbMetrics } from '../utils/attachmentPreview';
import { OTPBotConnectPanel } from './OTPBotConnectPanel';
import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../utils/officialFeedback';
import {
  finishPaneCollapseTransition,
  markQuietPaneScrolling,
} from '../utils/paneMotionCoordinator';
import {
  isEditableTextEntryElement,
  shouldAutoDismissInspectorOnFocusOrInput,
  shouldAutoDismissInspectorOnPointerUp,
} from '../utils/tgInspectorDismiss';
import {
  collectThreadAccountIds,
  formatAccountCompactLabel,
  resolveAccountCompactLabel,
} from '../utils/tgViewSwitchState';
import { CompactAccountLabelText } from '../components/CompactAccountLabelText';
import type { ActiveChatTarget } from './TelegramChatList';
import { renderTGFolderIcon } from './TelegramFolderModal';
import {
  TG_SCENE_ORDER,
  extractWaitingInspectorItems,
  formatSceneShortLabel,
  formatTGBubbleTime,
  formatTGBytes,
  formatTGDatePill,
  getAttachmentKindBadge,
  getAvatarGradient,
  getAvatarInitials,
  getFolderColorStyles,
  inferLocalSenderCategory,
  inferLocalSenderScene,
  isSafeHttpUrl,
} from './tgUtils';

interface TelegramContactInspectorProps {
  open: boolean;
  activeChat: ActiveChatTarget | null;
  currentSenderThread?: SenderThread | null;
  customFolders?: TGCustomFolder[];
  accounts: Account[];
  accountScopeId: number;
  streamReady?: boolean;
  hasChatSearch?: boolean;
  messagesDesc: ChatBubbleMessage[];
  total: number;
  onClose: () => void;
  onChangeAccountScope: (accountId: number) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onToggleFolderMembership?: (folderId: number, senderKey: string) => void;
  onOpenCreateFolderForSender?: (senderKey: string) => void;
  onEditFolder?: (folder: TGCustomFolder) => void;
  onMarkChatAllRead: () => void;
  onOpenComposeTo?: (toEmail: string, defaultAccountId?: number) => void;
  onSyncAccount: (id: number) => void;
  onEditAccount: (acc: Account) => void;
  onUpdateSenderAlias?: (senderKey: string, customName: string) => Promise<void> | void;
  focusAliasNonce?: number;
  botsRefreshTick?: number;
  onBotsChanged?: () => void;
}

export const TelegramContactInspector: React.FC<
  TelegramContactInspectorProps
> = React.memo(({
  open,
  activeChat,
  currentSenderThread,
  customFolders = [],
  accounts,
  accountScopeId,
  streamReady = true,
  hasChatSearch = false,
  messagesDesc,
  total,
  onClose,
  onChangeAccountScope,
  onPrefAction,
  onToggleFolderMembership,
  onOpenCreateFolderForSender,
  onEditFolder,
  onMarkChatAllRead,
  onOpenComposeTo,
  onSyncAccount,
  onEditAccount,
  onUpdateSenderAlias,
  focusAliasNonce = 0,
  botsRefreshTick,
  onBotsChanged,
}) => {
  const { tr } = useI18n();
  const { attachmentThumbHeight } = useMailDisplayPrefs();
  const inspectorThumbMetrics = useMemo(
    () => computeAttachmentThumbMetrics(attachmentThumbHeight, 'inspector'),
    [attachmentThumbHeight]
  );
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);
  const [failedImageKeys, setFailedImageKeys] = useState<
    Record<string, boolean>
  >({});
  const [editingAlias, setEditingAlias] = useState(false);
  const [aliasDraft, setAliasDraft] = useState('');
  const [savingAlias, setSavingAlias] = useState(false);
  const [aliasErr, setAliasErr] = useState('');
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const inspectorScrollRef = useRef<HTMLDivElement | null>(null);
  const aliasInputRef = useRef<HTMLInputElement | null>(null);
  const unscopedAccountCountsRef = useRef<Record<string, Record<number, number>>>({});
  const lastFocusAliasNonceRef = useRef<number>(focusAliasNonce);

  const activeChatKey = !activeChat
    ? ''
    : activeChat.kind === 'otp_bot'
    ? 'otp_bot'
    : activeChat.kind === 'channel'
    ? `channel:${activeChat.accountId}`
    : `sender:${activeChat.senderKey}`;

  const activeChatKeyRef = useRef(activeChatKey);
  activeChatKeyRef.current = activeChatKey;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setPreviewTarget(null);
    setFailedImageKeys({});
    setEditingAlias(false);
    setSavingAlias(false);
    setAliasErr('');
  }, [activeChatKey, open]);

  useEffect(() => {
    if (
      !activeChatKey ||
      accountScopeId !== 0 ||
      !streamReady ||
      hasChatSearch ||
      messagesDesc.length === 0
    ) {
      return;
    }
    const liveCounts: Record<number, number> = {};
    for (const m of messagesDesc) {
      liveCounts[m.account_id] = (liveCounts[m.account_id] || 0) + 1;
    }
    unscopedAccountCountsRef.current[activeChatKey] = liveCounts;
  }, [activeChatKey, accountScopeId, streamReady, hasChatSearch, messagesDesc]);

  useEffect(() => {
    if (
      open &&
      focusAliasNonce > 0 &&
      focusAliasNonce !== lastFocusAliasNonceRef.current &&
      activeChat?.kind === 'sender' &&
      !isOfficialFeedbackEmail(activeChat.senderAddress || activeChat.senderKey)
    ) {
      lastFocusAliasNonceRef.current = focusAliasNonce;
      setAliasDraft(currentSenderThread?.custom_name || '');
      setAliasErr('');
      setEditingAlias(true);
      window.setTimeout(() => {
        aliasInputRef.current?.focus();
        aliasInputRef.current?.select();
      }, 30);
    }
  }, [open, focusAliasNonce, activeChat, currentSenderThread?.custom_name]);

  useLayoutEffect(() => {
    if (open && inspectorScrollRef.current) {
      inspectorScrollRef.current.scrollTop = 0;
    }
  }, [activeChatKey, open]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const triggerCopy = async (text: string, key: string) => {
    if (!text) return;
    await copyText(text);
    setCopiedKey(key);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1600);
  };

  // 提取当前加载消息中的验证码与验证链接历史（按最新时间排序，最多展示 6 条）
  const extractedCredentials = useMemo(() => {
    return messagesDesc
      .filter((m) => Boolean(m.otp_code || m.verify_url))
      .slice(0, 6);
  }, [messagesDesc]);

  // 提取当前会话已加载消息中的全部非内联附件
  const collectedAttachments = useMemo(() => {
    const out: Array<{ att: Attachment; msgId: number; receivedAt: string }> =
      [];
    for (const m of messagesDesc) {
      for (const a of m.attachments || []) {
        if (!a.is_inline) {
          out.push({ att: a, msgId: m.id, receivedAt: m.received_at });
        }
      }
    }
    return out;
  }, [messagesDesc]);

  // 统计当前会话消息在各收件箱中的分布情况（单账号过滤态下保留全量关联邮箱，确保可随时切到其他账号）
  const mailboxBreakdown = useMemo(() => {
    const map = new Map<
      number,
      {
        accountId: number;
        email: string;
        name: string;
        provider: string;
        count: number;
        unread: number;
      }
    >();
    for (const m of messagesDesc) {
      const existing = map.get(m.account_id);
      if (existing) {
        existing.count += 1;
        if (!m.is_read) existing.unread += 1;
      } else {
        const accObj = accounts.find((a) => a.id === m.account_id);
        map.set(m.account_id, {
          accountId: m.account_id,
          email: m.account_email || accObj?.email || '',
          name:
            formatAccountCompactLabel(accObj, accounts) ||
            m.account_name ||
            accObj?.display_name ||
            '',
          provider: m.account_provider || accObj?.provider || '',
          count: 1,
          unread: m.is_read ? 0 : 1,
        });
      }
    }

    const cachedCounts = activeChatKey
      ? unscopedAccountCountsRef.current[activeChatKey] || {}
      : {};
    const allRelatedIds =
      activeChat?.kind === 'otp_bot'
        ? accounts.map((a) => a.id)
        : collectThreadAccountIds(
            currentSenderThread?.account_ids,
            [
              ...messagesDesc.map((m) => m.account_id),
              ...Object.keys(cachedCounts).map((k) => Number(k)),
            ]
          );

    for (const accId of allRelatedIds) {
      if (map.has(accId)) continue;
      const accObj = accounts.find((a) => a.id === accId);
      if (!accObj) continue;
      map.set(accId, {
        accountId: accObj.id,
        email: accObj.email,
        name: formatAccountCompactLabel(accObj, accounts) || accObj.email,
        provider: accObj.provider,
        count: cachedCounts[accId] || 0,
        unread: 0,
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.accountId - b.accountId;
    });
  }, [
    messagesDesc,
    accounts,
    activeChatKey,
    accountScopeId,
    activeChat?.kind,
    currentSenderThread?.account_ids,
  ]);

  const [drawerReady, setDrawerReady] = useState(false);
  useEffect(() => {
    const raf = requestAnimationFrame(() => setDrawerReady(true));
    return () => cancelAnimationFrame(raf);
  }, []);

  const lastActiveChatRef = useRef<ActiveChatTarget | null>(activeChat);
  const lastSenderThreadRef = useRef<SenderThread | null | undefined>(
    currentSenderThread
  );
  if (activeChat) {
    lastActiveChatRef.current = activeChat;
    lastSenderThreadRef.current = currentSenderThread;
  }
  const displayChat = activeChat ?? lastActiveChatRef.current;
  const displaySenderThread = activeChat
    ? currentSenderThread
    : lastSenderThreadRef.current;
  const effectiveOpen = Boolean(open && activeChat && drawerReady);
  const hasPreviewOpen = previewTarget !== null;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 桌面端右上角短舱悬浮荚：聚焦底部回复/搜索输入框打字，或在对话区空白处轻点时自动轻盈收起
  useEffect(() => {
    if (!effectiveOpen || typeof window === 'undefined' || typeof document === 'undefined') {
      return;
    }
    if (window.innerWidth > 0 && window.innerWidth < 768) {
      return;
    }

    let downPos: { x: number; y: number } | null = null;

    const isInsideModalOrMenu = (el: Element | null): boolean =>
      Boolean(
        el?.closest(
          '[role="dialog"], [aria-modal="true"], [data-mh-modal-open="1"], [role="menu"]'
        )
      );

    const isInsideNonOverlappingReplyDock = (
      el: Element,
      drawerEl: HTMLElement | null
    ): boolean => {
      const dockEl = el.closest<HTMLElement>('[data-tg-reply-dock="1"]');
      if (!dockEl) return false;
      if (!drawerEl) return true;
      const islandEl =
        dockEl.querySelector<HTMLElement>('.tg-dock-shrinkable-island') ||
        dockEl;
      const dockRect = islandEl.getBoundingClientRect();
      const drawerRect = drawerEl.getBoundingClientRect();
      if (drawerRect.width <= 0 || dockRect.width <= 0) return true;
      return dockRect.right <= drawerRect.left + 4;
    };

    const handlePointerDown = (ev: PointerEvent) => {
      if (
        ev.button !== 0 ||
        (ev.target instanceof Element &&
          Boolean(ev.target.closest('[data-mh-resize-handle="1"]')))
      ) {
        downPos = null;
        return;
      }
      downPos = { x: ev.clientX, y: ev.clientY };
    };

    const handlePointerUp = (ev: PointerEvent) => {
      const start = downPos;
      downPos = null;
      if (!start || ev.button !== 0) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      const drawerEl = drawerRef.current;
      const travel = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
      const selectionText =
        typeof window.getSelection === 'function'
          ? window.getSelection()?.toString().trim() || ''
          : '';

      const textEntryTarget = target.closest(
        'textarea, input, [contenteditable="true"]'
      );
      const isTextEntry = isEditableTextEntryElement(textEntryTarget);

      const roomStage = target.closest<HTMLElement>('[data-tg-room-stage="1"]');
      const insideAvoidedReplyDock = isInsideNonOverlappingReplyDock(
        target,
        drawerEl
      );
      const shouldDismiss = shouldAutoDismissInspectorOnPointerUp({
        insideDrawer: Boolean(drawerEl?.contains(target)),
        insideRoomStage: Boolean(roomStage),
        insideToggleTrigger: Boolean(
          target.closest('[data-tg-inspector-toggle="1"], [data-mh-resize-handle="1"]')
        ),
        insideAvoidedReplyDock,
        isTextEntryTarget: isTextEntry,
        insideNonInputInteractiveControl:
          !isTextEntry &&
          Boolean(
            target.closest(
              'button, a, select, label, summary, [role="button"]'
            )
          ),
        insideModalOrMenu: isInsideModalOrMenu(target),
        hasAttachmentPreviewOpen: hasPreviewOpen,
        pointerTravelPx: travel,
        hasActiveTextSelection: selectionText.length > 0,
      });

      if (shouldDismiss) {
        onCloseRef.current();
      }
    };

    const handleFocusOrInput = (ev: Event) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;
      const drawerEl = drawerRef.current;
      const roomStage = target.closest<HTMLElement>('[data-tg-room-stage="1"]');
      const insideAvoidedReplyDock = isInsideNonOverlappingReplyDock(
        target,
        drawerEl
      );
      if (
        shouldAutoDismissInspectorOnFocusOrInput({
          insideDrawer: Boolean(drawerEl?.contains(target)),
          insideRoomStage: Boolean(roomStage),
          insideModalOrMenu: isInsideModalOrMenu(target),
          insideAvoidedReplyDock,
          isTextEntryTarget: isEditableTextEntryElement(target),
        })
      ) {
        onCloseRef.current();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointerup', handlePointerUp, true);
    document.addEventListener('focusin', handleFocusOrInput, true);
    document.addEventListener('input', handleFocusOrInput, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('pointerup', handlePointerUp, true);
      document.removeEventListener('focusin', handleFocusOrInput, true);
      document.removeEventListener('input', handleFocusOrInput, true);
    };
  }, [effectiveOpen, hasPreviewOpen]);

  // 本地零外联提取「等待中」对方提问与我方跟进承诺
  const waitingEntries = useMemo(
    () => extractWaitingInspectorItems(messagesDesc, 4),
    [messagesDesc]
  );

  if (!displayChat) return null;

  const isOTPBot = displayChat.kind === 'otp_bot';
  const isChannel = displayChat.kind === 'channel';
  const isOfficialFeedbackBot =
    displayChat.kind === 'sender' &&
    isOfficialFeedbackEmail(displayChat.senderAddress || displayChat.senderKey);
  const channelAccount = isChannel
    ? accounts.find((a) => a.id === displayChat.accountId)
    : undefined;

  let title = '';
  let emailAddr = '';
  let avatarSeed = '';
  let resolvedCat: TGSenderCategory = 'people';
  let catOverride: '' | TGSenderCategory = '';
  let resolvedScene: TGSceneKey = 'people';
  let sceneOverride: '' | TGSceneKey = '';

  if (isOTPBot) {
    title = tr('验证码速递 Bot', 'OTP Express Bot');
    avatarSeed = 'otp_bot';
    resolvedCat = 'feeds';
    resolvedScene = 'security';
  } else if (isChannel) {
    title =
      channelAccount?.display_name ||
      channelAccount?.email ||
      tr('邮箱频道', 'Mailbox Channel');
    emailAddr = channelAccount?.email || '';
    avatarSeed = emailAddr || String(displayChat.accountId);
  } else {
    title = isOfficialFeedbackBot
      ? getOfficialFeedbackBotName(tr)
      : displaySenderThread?.custom_name?.trim() ||
        displaySenderThread?.sender_name?.trim() ||
        displayChat.senderName?.trim() ||
        messagesDesc.find(
          (m) => m.direction !== 'outbound' && m.from_name?.trim()
        )?.from_name ||
        displayChat.senderAddress ||
        displayChat.senderKey;
    emailAddr =
      displayChat.senderAddress ||
      (displayChat.senderKey.includes('@') ? displayChat.senderKey : '');
    avatarSeed = displayChat.senderKey;
    catOverride = displaySenderThread?.category_override || '';
    sceneOverride = displaySenderThread?.scene_override || '';
    resolvedCat =
      displaySenderThread?.category ||
      inferLocalSenderCategory(
        emailAddr,
        displayChat.senderKey,
        catOverride,
        displaySenderThread?.otp_count || 0,
        Boolean(displaySenderThread?.last_verify_url),
        displaySenderThread?.outbound_count || 0
      );
    resolvedScene =
      displaySenderThread?.scene ||
      inferLocalSenderScene(
        emailAddr,
        displayChat.senderKey,
        title,
        displaySenderThread?.last_subject,
        resolvedCat,
        sceneOverride,
        displaySenderThread?.otp_count || 0,
        Boolean(displaySenderThread?.last_verify_url)
      );
  }

  const grad = getAvatarGradient(avatarSeed);
  const initials = getAvatarInitials(title, avatarSeed);
  const unreadLoaded = messagesDesc.filter((m) => !m.is_read).length;
  const emailDomain = emailAddr.includes('@') ? emailAddr.split('@')[1] : '';
  const earliestLoadedMsg =
    messagesDesc.length > 0 ? messagesDesc[messagesDesc.length - 1] : null;

  const canEditAlias =
    displayChat.kind === 'sender' &&
    !isOfficialFeedbackBot &&
    Boolean(onUpdateSenderAlias);
  const currentAlias = displaySenderThread?.custom_name?.trim() || '';

  const startEditAlias = () => {
    if (!canEditAlias) return;
    setAliasDraft(currentAlias);
    setAliasErr('');
    setEditingAlias(true);
    window.setTimeout(() => {
      aliasInputRef.current?.focus();
      aliasInputRef.current?.select();
    }, 20);
  };

  const commitAlias = async (nextVal: string) => {
    if (!canEditAlias || !onUpdateSenderAlias || displayChat.kind !== 'sender' || savingAlias) {
      return;
    }
    const clean = nextVal.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);
    if (clean === currentAlias) {
      setEditingAlias(false);
      setAliasErr('');
      return;
    }
    const targetKey = activeChatKey;
    setSavingAlias(true);
    setAliasErr('');
    try {
      await onUpdateSenderAlias(displayChat.senderKey, clean);
      if (mountedRef.current && activeChatKeyRef.current === targetKey) {
        setEditingAlias(false);
      }
    } catch (err) {
      if (mountedRef.current && activeChatKeyRef.current === targetKey) {
        setAliasErr(
          err instanceof Error
            ? err.message
            : tr('保存备注失败，请重试', 'Failed to save alias')
        );
      }
    } finally {
      if (mountedRef.current && activeChatKeyRef.current === targetKey) {
        setSavingAlias(false);
      }
    }
  };

  const cardSurfaceCls =
    'tg-inspector-card rounded-2xl bg-white dark:bg-tg-canvas border border-black/[0.06] dark:border-white/[0.07]';
  const tileBtnBase =
    'tg-inspector-tile flex flex-col items-center justify-center gap-1 py-2.5 px-1 rounded-[12px] bg-white hover:bg-black/[0.035] dark:bg-white/[0.06] dark:hover:bg-white/[0.11] border border-black/[0.06] dark:border-white/[0.07] text-[11px] font-medium transition-colors cursor-pointer';

  const panelBody = (
    <aside
      ref={drawerRef}
      onTransitionEnd={(e) => {
        if (e.target === e.currentTarget && e.propertyName === 'transform') {
          finishPaneCollapseTransition('right');
        }
      }}
      data-open={effectiveOpen ? '1' : '0'}
      aria-hidden={!effectiveOpen}
      inert={!effectiveOpen || undefined}
      aria-label={tr('联系人信息侧栏', 'Contact inspector')}
      className="tg-inspector-floating-drawer flex flex-col select-none overflow-hidden max-md:safe-area-top desktop-no-drag"
    >
      {/* 悬浮抽屉紧凑顶栏：桌面端与左栏等高对称，右上角原位承接会话顶栏的 PanelRight 侧栏开关（免移位连点开/关） */}
      <div className="tg-inspector-topbar h-13.5 md:h-11 px-3.5 border-b border-black/[0.055] dark:border-white/[0.07] flex items-center justify-between shrink-0">
        <span className="text-[11.5px] font-semibold text-[#86868b] dark:text-tg-subtle">
          {isOTPBot || isOfficialFeedbackBot
            ? tr('Bot 详情', 'Bot Info')
            : isChannel
            ? tr('频道信息', 'Channel Info')
            : tr('联系人信息', 'Contact Info')}
        </span>
        <button
          type="button"
          data-tg-inspector-close="1"
          onClick={onClose}
          title={tr('收起侧栏 (Alt+I / Esc)', 'Close inspector (Alt+I / Esc)')}
          aria-label={tr('收起联系人信息', 'Close contact info')}
          className="md:hidden w-6.5 h-6.5 rounded-full hover:bg-black/[0.07] dark:hover:bg-white/[0.1] text-[#86868b] dark:text-tg-muted flex items-center justify-center transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-tg-inspector-docked-toggle="1"
          onClick={onClose}
          title={tr('收起联系人信息 (Alt+I / Esc)', 'Close contact info (Alt+I / Esc)')}
          aria-label={tr('收起联系人信息', 'Close contact info')}
          className="tg-inspector-docked-toggle hidden md:inline-flex w-7.5 h-7.5 rounded-full bg-tg-accent/14 hover:bg-tg-accent/22 text-tg-accent-ink dark:bg-tg-accent/25 dark:hover:bg-tg-accent/35 dark:text-tg-accent-soft ring-1 ring-tg-accent/30 items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          <PanelRight className="w-3.5 h-3.5 shrink-0" />
        </button>
      </div>

      <div
        ref={inspectorScrollRef}
        onScroll={(e) => markQuietPaneScrolling(e.currentTarget)}
        className="pane-quiet-scrollbar flex-1 min-h-0 overflow-y-auto px-3.5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))] space-y-4"
      >
        {/* 身份头像头 */}
        <div className="flex flex-col items-center text-center">
          {isOTPBot ? (
            <div className="w-16 h-16 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-xs">
              <KeyRound className="w-7 h-7" />
            </div>
          ) : !isChannel ? (
            <div className="relative">
              <SenderAvatar
                address={emailAddr || avatarSeed}
                name={isOfficialFeedbackBot ? 'MailLite' : title}
                sizeClass="w-16 h-16 shadow-xs"
                roundedClass={
                  isOfficialFeedbackBot
                    ? 'rounded-full'
                    : resolvedCat === 'feeds'
                    ? 'rounded-2xl'
                    : 'rounded-full'
                }
                tgFallback={
                  <div
                    className={`w-16 h-16 ${
                      isOfficialFeedbackBot
                        ? 'rounded-full'
                        : resolvedCat === 'feeds'
                        ? 'rounded-2xl'
                        : 'rounded-full'
                    } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-lg shadow-xs`}
                  >
                    {initials}
                  </div>
                }
              />
              {isOfficialFeedbackBot && (
                <span
                  aria-hidden="true"
                  className="absolute -bottom-0.5 -right-0.5 w-5 h-5 rounded-full bg-tg-accent border-2 border-tg-sidebar-light dark:border-tg-panel text-white flex items-center justify-center shadow-2xs"
                >
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
              )}
            </div>
          ) : isOfficialFeedbackEmail(channelAccount?.email) ? (
            <SenderAvatar
              address={channelAccount?.email || OFFICIAL_FEEDBACK_EMAIL}
              name="MailLite"
              sizeClass="w-16 h-16 shadow-xs"
              roundedClass="rounded-full"
            />
          ) : (
            <div
              className={`w-16 h-16 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-lg shadow-xs`}
            >
              {initials}
            </div>
          )}

          <div className="mt-2.5 flex items-center justify-center gap-1.5 flex-wrap px-2">
            <span
              data-privacy={isOTPBot || isOfficialFeedbackBot ? undefined : 'identity'}
              className="text-[15px] font-bold text-[#1d1d1f] dark:text-tg-text break-all leading-snug"
            >
              {title}
            </span>
            {canEditAlias && !editingAlias && (
              <button
                type="button"
                onClick={startEditAlias}
                title={
                  currentAlias
                    ? tr('修改联系人备注名', 'Edit contact alias')
                    : tr('给此联系人设置备注名', 'Add contact alias')
                }
                aria-label={tr('编辑联系人备注名', 'Edit contact alias')}
                className="p-1 rounded-full text-[#8e8e93] hover:text-tg-accent hover:bg-black/[0.05] dark:hover:bg-white/[0.09] transition-colors cursor-pointer shrink-0"
              >
                <Pencil className="w-3 h-3" />
              </button>
            )}
            {(isOTPBot || isOfficialFeedbackBot) && (
              <span className="px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                BOT
              </span>
            )}
          </div>

          {isOTPBot ? (
            <div className="mt-0.5 text-xs font-mono text-[#86868b] dark:text-tg-subtle">
              @otp_bot · {tr('本地确定性接码中枢', 'Local Offline OTP Hub')}
            </div>
          ) : isOfficialFeedbackBot ? (
            <div className="mt-0.5 text-xs font-mono text-[#86868b] dark:text-tg-subtle">
              {OFFICIAL_FEEDBACK_BOT_HANDLE} · {OFFICIAL_FEEDBACK_EMAIL}
            </div>
          ) : (
            emailDomain && (
              <div
                data-privacy="identity"
                className="mt-0.5 text-xs text-[#86868b] dark:text-tg-subtle"
              >
                {emailDomain}
              </div>
            )
          )}

          <div className="mt-1 text-[11px] text-[#8e8e93] dark:text-tg-faint tabular-nums">
            {tr(`${total} 封邮件`, `${total} messages`)}
            {collectedAttachments.length > 0 &&
              ` · ${tr(
                `${collectedAttachments.length} 个文件`,
                `${collectedAttachments.length} files`
              )}`}
          </div>

          {isOTPBot && (
            <div className="w-full text-left mt-3.5">
              <OTPBotConnectPanel
                refreshTick={botsRefreshTick}
                onBotsChanged={onBotsChanged}
              />
            </div>
          )}
        </div>

        {/* 对标 ChatInbox 右栏 4 颗苹果蓝圆角快捷操作瓦片 */}
        {displayChat.kind === 'sender' && (
          <div
            className={`grid ${
              IS_LITE_EDITION ? 'grid-cols-3' : 'grid-cols-4'
            } gap-1.5`}
          >
            {!IS_LITE_EDITION && onOpenComposeTo && (
              <button
                type="button"
                onClick={() =>
                  onOpenComposeTo(
                    emailAddr,
                    displaySenderThread?.last_account_id
                  )
                }
                className={`${tileBtnBase} text-tg-accent dark:text-tg-accent-soft`}
              >
                <SquarePen className="w-4 h-4" />
                <span>{tr('发邮件', 'Email')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  displayChat.senderKey,
                  displaySenderThread?.is_pinned ? 'unpin' : 'pin'
                )
              }
              className={`${tileBtnBase} ${
                displaySenderThread?.is_pinned
                  ? 'ring-1 ring-tg-accent/40 text-tg-accent dark:text-tg-accent-soft'
                  : 'text-tg-accent dark:text-tg-accent-soft'
              }`}
            >
              {displaySenderThread?.is_pinned ? (
                <PinOff className="w-4 h-4" />
              ) : (
                <Pin className="w-4 h-4" />
              )}
              <span>
                {displaySenderThread?.is_pinned
                  ? tr('取置', 'Unpin')
                  : tr('置顶', 'Pin')}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  displayChat.senderKey,
                  displaySenderThread?.is_muted ? 'unmute' : 'mute'
                )
              }
              className={`${tileBtnBase} ${
                displaySenderThread?.is_muted
                  ? 'text-amber-600 dark:text-amber-300'
                  : 'text-tg-accent dark:text-tg-accent-soft'
              }`}
            >
              {displaySenderThread?.is_muted ? (
                <Bell className="w-4 h-4" />
              ) : (
                <BellOff className="w-4 h-4" />
              )}
              <span>
                {displaySenderThread?.is_muted
                  ? tr('提醒', 'Unmute')
                  : tr('静音', 'Mute')}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  displayChat.senderKey,
                  displaySenderThread?.is_archived ? 'unarchive' : 'archive'
                )
              }
              className={`${tileBtnBase} text-tg-accent dark:text-tg-accent-soft`}
            >
              {displaySenderThread?.is_archived ? (
                <ArchiveRestore className="w-4 h-4" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
              <span>
                {displaySenderThread?.is_archived
                  ? tr('还原', 'Restore')
                  : tr('归档', 'Archive')}
              </span>
            </button>
          </div>
        )}

        {isChannel && channelAccount && (
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => onSyncAccount(channelAccount.id)}
              className={`${tileBtnBase} text-tg-accent dark:text-tg-accent-soft`}
            >
              <RefreshCw
                className={`w-4 h-4 ${
                  channelAccount.status === 'syncing' ? 'animate-spin' : ''
                }`}
              />
              <span>{tr('同步频道', 'Sync')}</span>
            </button>
            <button
              type="button"
              onClick={() => onEditAccount(channelAccount)}
              className={`${tileBtnBase} text-tg-accent dark:text-tg-accent-soft`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>{tr('连接配置', 'Config')}</span>
            </button>
            <button
              type="button"
              disabled={unreadLoaded === 0}
              onClick={onMarkChatAllRead}
              className={`${tileBtnBase} disabled:opacity-45 text-tg-accent dark:text-tg-accent-soft`}
            >
              <CheckCheck className="w-4 h-4" />
              <span>{tr('全部已读', 'Mark Read')}</span>
            </button>
          </div>
        )}

        {/* 对标 ChatInbox 右栏「等待中」上下文洞察组（100% 本地提取对方问题与我方承诺） */}
        {displayChat.kind === 'sender' &&
          resolvedCat === 'people' &&
          waitingEntries.length > 0 && (
            <div>
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
                <span>{tr('等待中', 'Waiting')}</span>
                <span className="tabular-nums">{waitingEntries.length}</span>
              </div>
              <div className={`${cardSurfaceCls} p-2 space-y-1`}>
                {waitingEntries.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      document
                        .getElementById(`tg-msg-${item.messageId}`)
                        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }}
                    className="w-full px-2 py-1.5 rounded-xl hover:bg-black/[0.04] dark:hover:bg-white/[0.06] flex items-start gap-2 text-left transition-colors cursor-pointer"
                  >
                    <span
                      className={`mt-0.5 shrink-0 px-1.5 py-[1px] rounded text-[10px] font-semibold ${
                        item.actor === 'peer'
                          ? 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/22 dark:text-amber-300'
                          : 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft'
                      }`}
                    >
                      {item.actor === 'peer'
                        ? tr('对方', 'Them')
                        : tr('你', 'You')}
                    </span>
                    <span className="text-xs text-[#1d1d1f] dark:text-tg-text leading-snug line-clamp-2">
                      {item.text}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

        {/* 对标 ChatInbox 右栏「关于」与分类归属卡片 */}
        <div>
          <div className="text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
            {tr('关于', 'About')}
          </div>
          <div
            className={`${cardSurfaceCls} divide-y divide-black/[0.05] dark:divide-white/[0.06] text-xs overflow-hidden`}
          >
            {canEditAlias && (
              <div className="px-3 py-2.5 space-y-1.5">
                {editingAlias ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#86868b] dark:text-tg-subtle shrink-0">
                        {tr('备注名', 'Alias')}
                      </span>
                      {currentAlias && (
                        <button
                          type="button"
                          disabled={savingAlias}
                          onClick={() => void commitAlias('')}
                          className="text-[10.5px] text-[#8e8e93] hover:text-rose-500 transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {tr('清除备注', 'Reset')}
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={aliasInputRef}
                        type="text"
                        value={aliasDraft}
                        maxLength={80}
                        disabled={savingAlias}
                        onChange={(e) => setAliasDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void commitAlias(aliasDraft);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingAlias(false);
                            setAliasErr('');
                          }
                        }}
                        placeholder={tr('输入备注名，留空恢复原名', 'Enter alias, blank to reset')}
                        className="flex-1 min-w-0 px-2 py-1 rounded-lg bg-black/[0.045] dark:bg-white/[0.08] border border-tg-accent/60 text-xs text-[#1d1d1f] dark:text-tg-text placeholder:text-[#8e8e93] outline-none"
                      />
                      <button
                        type="button"
                        disabled={savingAlias}
                        onClick={() => void commitAlias(aliasDraft)}
                        title={tr('保存备注', 'Save alias')}
                        className="px-2 py-1 rounded-lg bg-tg-accent hover:bg-tg-accent-hover text-white text-[11px] font-semibold shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {tr('保存', 'Save')}
                      </button>
                      <button
                        type="button"
                        disabled={savingAlias}
                        onClick={() => {
                          setEditingAlias(false);
                          setAliasErr('');
                        }}
                        title={tr('取消', 'Cancel')}
                        className="p-1 rounded-lg text-[#8e8e93] hover:text-[#1d1d1f] dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {aliasErr && (
                      <div className="text-[10.5px] text-rose-500">{aliasErr}</div>
                    )}
                  </>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#86868b] dark:text-tg-subtle shrink-0">
                      {tr('备注名', 'Alias')}
                    </span>
                    <button
                      type="button"
                      onClick={startEditAlias}
                      className="inline-flex items-center gap-1 min-w-0 text-right hover:text-tg-accent dark:hover:text-tg-accent-soft transition-colors cursor-pointer"
                    >
                      <span
                        className={`truncate ${
                          currentAlias
                            ? 'text-[#1d1d1f] dark:text-tg-text font-medium'
                            : 'text-[#8e8e93] dark:text-tg-faint'
                        }`}
                      >
                        {currentAlias || tr('添加备注...', 'Add alias...')}
                      </span>
                      <Pencil className="w-3 h-3 opacity-60 shrink-0" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {emailAddr && (
              <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#86868b] dark:text-tg-subtle shrink-0">
                  {tr('电子邮件', 'Email')}
                </span>
                <button
                  type="button"
                  onClick={() => triggerCopy(emailAddr, 'peer_email')}
                  title={tr('点击复制邮箱地址', 'Click to copy email')}
                  className="inline-flex items-center gap-1 text-[#1d1d1f] dark:text-tg-text hover:text-tg-accent dark:hover:text-tg-accent-soft min-w-0 cursor-pointer"
                >
                  <span className="truncate">{emailAddr}</span>
                  {copiedKey === 'peer_email' ? (
                    <Check className="w-3 h-3 text-emerald-500 shrink-0" />
                  ) : (
                    <Copy className="w-3 h-3 opacity-60 shrink-0" />
                  )}
                </button>
              </div>
            )}

            {earliestLoadedMsg && (
              <div className="px-3 py-2.5 flex items-center justify-between gap-2">
                <span className="text-[#86868b] dark:text-tg-subtle shrink-0">
                  {tr('往来记录', 'History')}
                </span>
                <span className="text-[#1d1d1f] dark:text-tg-text truncate tabular-nums">
                  {tr(`${total} 封邮件`, `${total} msgs`)} ·{' '}
                  {formatTGDatePill(earliestLoadedMsg.received_at)}
                </span>
              </div>
            )}

            {displayChat.kind === 'sender' && (
              <div className="px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#86868b] dark:text-tg-subtle shrink-0">
                    {tr('智能场景', 'Smart Scene')}
                  </span>
                  {(catOverride || sceneOverride) && (
                    <button
                      type="button"
                      onClick={() =>
                        onPrefAction(displayChat.senderKey, 'clear_category')
                      }
                      title={tr('恢复自动识别', 'Reset to automatic')}
                      className="inline-flex items-center gap-0.5 text-[10.5px] text-[#8e8e93] hover:text-tg-accent cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>{tr('自动', 'Auto')}</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1 pt-0.5">
                  {TG_SCENE_ORDER.map((sc) => {
                    const active = resolvedScene === sc;
                    return (
                      <button
                        key={sc}
                        type="button"
                        onClick={() =>
                          onPrefAction(
                            displayChat.senderKey,
                            `set_scene:${sc}` as TGPrefAction
                          )
                        }
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                          active
                            ? 'bg-tg-accent text-white'
                            : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#6e6e73] dark:text-tg-muted'
                        }`}
                      >
                        {formatSceneShortLabel(sc, tr)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 所属自定义会话文件夹（一键勾选归入或新建） */}
        {displayChat.kind === 'sender' &&
          (onToggleFolderMembership || onOpenCreateFolderForSender) && (
            <div>
              <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
                <span>{tr('会话文件夹', 'Chat Folders')}</span>
                {onOpenCreateFolderForSender && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCreateFolderForSender(displayChat.senderKey)
                    }
                    className="inline-flex items-center gap-0.5 text-[11px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{tr('新建', 'New')}</span>
                  </button>
                )}
              </div>

              <div className={`${cardSurfaceCls} p-2.5`}>
                {customFolders.length === 0 ? (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCreateFolderForSender?.(displayChat.senderKey)
                    }
                    className="w-full py-1.5 px-2.5 rounded-xl border border-dashed border-black/[0.14] dark:border-white/[0.16] text-[11px] text-[#6e6e73] hover:text-tg-accent-ink hover:border-tg-accent dark:text-tg-muted dark:hover:text-tg-accent-soft flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <FolderPlus className="w-3.5 h-3.5" />
                    <span>
                      {tr(
                        '创建文件夹并归入此联系人',
                        'Create folder with this contact'
                      )}
                    </span>
                  </button>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {customFolders.map((f) => {
                      const skNorm = displayChat.senderKey.trim().toLowerCase();
                      const explicitMember = (f.sender_keys || []).includes(
                        skNorm
                      );
                      const viaAutoRule =
                        !explicitMember &&
                        (displaySenderThread?.folder_ids || []).includes(f.id);
                      const active = explicitMember || viaAutoRule;
                      const st = getFolderColorStyles(f.color);

                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => {
                            if (viaAutoRule) {
                              onEditFolder?.(f);
                            } else {
                              onToggleFolderMembership?.(
                                f.id,
                                displayChat.senderKey
                              );
                            }
                          }}
                          title={
                            viaAutoRule
                              ? tr(
                                  '已通过域名通配或整箱邮箱规则自动归入（点击编辑规则）',
                                  'Included via domain or mailbox rule (click to edit)'
                                )
                              : explicitMember
                              ? tr('点击从此文件夹移出', 'Click to remove from folder')
                              : tr('点击加入此文件夹', 'Click to add to folder')
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer ${
                            active
                              ? st.activePill
                              : 'bg-black/[0.045] hover:bg-black/[0.08] dark:bg-white/[0.07] dark:hover:bg-white/[0.12] text-[#3a3a3c] dark:text-tg-muted'
                          }`}
                        >
                          {renderTGFolderIcon(
                            f.icon,
                            `w-3 h-3 ${active ? 'text-white' : st.idleIcon}`
                          )}
                          <span className="max-w-[110px] truncate">{f.name}</span>
                          {active && <Check className="w-2.5 h-2.5 opacity-90" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

        {/* 本会话验证码与确认链接速查盒 */}
        {extractedCredentials.length > 0 && (
          <div>
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
              <span>{tr('验证码与验证链接', 'OTPs & Verify Links')}</span>
              <span className="tabular-nums">{extractedCredentials.length}</span>
            </div>
            <div
              className={`${cardSurfaceCls} divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden`}
            >
              {extractedCredentials.map((item) => (
                <div key={item.id} className="p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-[#8e8e93] tabular-nums">
                    <span className="truncate">
                      {formatTGDatePill(item.received_at)}{' '}
                      {formatTGBubbleTime(item.received_at)}
                    </span>
                    <span
                      title={item.account_email || undefined}
                      className="inline-flex items-center min-w-0 max-w-[168px] overflow-hidden"
                    >
                      <CompactAccountLabelText
                        label={resolveAccountCompactLabel(
                          {
                            accountId: item.account_id,
                            accountEmail: item.account_email,
                            accountName: item.account_name,
                          },
                          accounts
                        )}
                      />
                    </span>
                  </div>

                  {item.otp_code && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerCopy(item.otp_code, `otp:${item.id}`)
                      }
                      className={`w-full px-2.5 py-1.5 rounded-lg flex items-center justify-between gap-2 text-xs font-mono font-bold transition-colors cursor-pointer ${
                        copiedKey === `otp:${item.id}`
                          ? 'bg-emerald-600 text-white'
                          : 'bg-emerald-500/12 hover:bg-emerald-500/20 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 shrink-0" />
                        <span className="tracking-wider tabular-nums">
                          {item.otp_code}
                        </span>
                      </span>
                      {copiedKey === `otp:${item.id}` ? (
                        <Check className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Copy className="w-3.5 h-3.5 opacity-80 shrink-0" />
                      )}
                    </button>
                  )}

                  {isSafeHttpUrl(item.verify_url) && (
                    <div className="flex items-center gap-1">
                      <a
                        href={item.verify_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 px-2 py-1 rounded-lg bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors"
                      >
                        <Link2 className="w-3 h-3 shrink-0" />
                        <span className="truncate">
                          {tr('打开确认链接', 'Open Link')}
                        </span>
                        <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-80" />
                      </a>
                      <button
                        type="button"
                        onClick={() =>
                          triggerCopy(item.verify_url!, `vurl:${item.id}`)
                        }
                        title={tr('复制确认链接', 'Copy verification link')}
                        className="p-1.5 rounded-lg bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#3a3a3c] dark:text-tg-text cursor-pointer"
                      >
                        {copiedKey === `vurl:${item.id}` ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* 跨邮箱往来分布（严格保留 data-allhub-inspector-account） */}
        {!isChannel && mailboxBreakdown.length > 0 && (
          <div>
            <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
              <span>{tr('关联收件邮箱', 'Connected Mailboxes')}</span>
              {accountScopeId > 0 && (
                <button
                  type="button"
                  onClick={() => onChangeAccountScope(0)}
                  className="text-[11px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:underline cursor-pointer"
                >
                  {tr('显示全部', 'Show all')}
                </button>
              )}
            </div>
            <div
              className={`${cardSurfaceCls} divide-y divide-black/[0.05] dark:divide-white/[0.06] overflow-hidden`}
            >
              {mailboxBreakdown.map((mb) => {
                const isScoped = accountScopeId === mb.accountId;
                return (
                  <div
                    key={mb.accountId}
                    onClick={() =>
                      accounts.length > 1 &&
                      onChangeAccountScope(isScoped ? 0 : mb.accountId)
                    }
                    className={`px-3 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                      accounts.length > 1 ? 'cursor-pointer' : ''
                    } ${
                      isScoped
                        ? 'bg-tg-accent/12 dark:bg-tg-accent/20'
                        : 'hover:bg-black/[0.035] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div
                      data-allhub-inspector-account={mb.email}
                      className="min-w-0 flex items-center gap-1.5 flex-wrap"
                    >
                      <Mail className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                      <span className="font-medium text-[#1d1d1f] dark:text-tg-text truncate max-w-[155px]">
                        {mb.name || mb.email}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                      {isScoped && (
                        <Filter className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft" />
                      )}
                      <span className="text-[11px] text-[#86868b] dark:text-tg-muted">
                        {mb.count > 0
                          ? `${mb.count} ${tr('封', 'msgs')}`
                          : tr('切换', 'Switch')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 往来附件网格 */}
        <div>
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#86868b] dark:text-tg-subtle mb-1.5 px-1">
            <span className="inline-flex items-center gap-1">
              <Paperclip className="w-3 h-3" />
              <span>{tr('会话附件文件', 'Attachments')}</span>
            </span>
            <span className="tabular-nums">{collectedAttachments.length}</span>
          </div>

          {collectedAttachments.length === 0 ? (
            <div
              className={`${cardSurfaceCls} px-3 py-4 text-center text-[11px] text-[#8e8e93] dark:text-tg-faint`}
            >
              {tr('已加载消息中暂无附件', 'No attachments in loaded messages')}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {collectedAttachments.map(({ att, msgId }) => {
                const itemKey = `${msgId}-${att.id}`;
                const badge = getAttachmentKindBadge(
                  att.filename,
                  att.content_type
                );
                const previewKind = getAttachmentPreviewKind(att);
                const isVideo = previewKind === 'video';
                const showInlineMedia =
                  !failedImageKeys[itemKey] && shouldInlineMediaAttachment(att);
                const inlineUrl = api.getAttachmentUrl(msgId, att.id, true);
                const downloadUrl = api.getAttachmentUrl(msgId, att.id, false);
                return (
                  <div
                    key={itemKey}
                    className={`group ${
                      isVideo ? 'group/attvid' : ''
                    } relative ${cardSurfaceCls} hover:bg-black/[0.03] dark:hover:bg-white/[0.06] transition-colors overflow-hidden`}
                  >
                    <a
                      href={previewKind ? inlineUrl : downloadUrl}
                      download={previewKind ? undefined : att.filename}
                      onClick={(e) => {
                        if (previewKind) {
                          e.preventDefault();
                          const msgAtts = messagesDesc
                            .find((m) => m.id === msgId)
                            ?.attachments?.filter((a) => !a.is_inline);
                          setPreviewTarget({
                            messageId: msgId,
                            attachment: att,
                            attachments: msgAtts,
                          });
                        } else {
                          handleAttachmentLinkClick(e, msgId, att.id, att.filename);
                        }
                      }}
                      title={
                        isVideo
                          ? `${att.filename} (${formatTGBytes(att.size)}) · ${tr('点击播放视频', 'Click to play video')}`
                          : previewKind
                          ? `${att.filename} (${formatTGBytes(att.size)}) · ${tr('点击预览', 'Click to preview')}`
                          : `${att.filename} (${formatTGBytes(att.size)})`
                      }
                      className="p-2 flex flex-col justify-between gap-1.5 h-full min-w-0 cursor-pointer"
                    >
                      {showInlineMedia ? (
                        <div
                          style={{ height: `${inspectorThumbMetrics.height}px` }}
                          className="w-full rounded-md bg-slate-50/90 dark:bg-black/35 border border-black/[0.05] dark:border-white/[0.07] flex items-center justify-center overflow-hidden"
                        >
                          {isVideo ? (
                            <VideoThumbnailPreview
                              src={inlineUrl}
                              variant={
                                inspectorThumbMetrics.compactOverlay
                                  ? 'compose'
                                  : 'inspector'
                              }
                              onError={() =>
                                setFailedImageKeys((prev) =>
                                  prev[itemKey] ? prev : { ...prev, [itemKey]: true }
                                )
                              }
                            />
                          ) : (
                            <img
                              src={inlineUrl}
                              alt={att.filename}
                              loading="lazy"
                              decoding="async"
                              onError={() =>
                                setFailedImageKeys((prev) =>
                                  prev[itemKey] ? prev : { ...prev, [itemKey]: true }
                                )
                              }
                              className="max-w-full max-h-full w-auto h-auto object-contain"
                            />
                          )}
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-1 pr-5.5 pt-0.5 px-0.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold tracking-tight ${badge.cls}`}
                          >
                            {badge.ext}
                          </span>
                          {previewKind === 'video' ? (
                            <Film className="w-3.5 h-3.5 text-[#8e8e93] group-hover:text-tg-accent dark:group-hover:text-tg-accent-soft transition-colors" />
                          ) : previewKind ? (
                            <Eye className="w-3.5 h-3.5 text-[#8e8e93] group-hover:text-tg-accent dark:group-hover:text-tg-accent-soft transition-colors" />
                          ) : null}
                        </div>
                      )}
                      <div className="min-w-0 px-0.5">
                        <div className="text-[11px] font-medium text-[#1d1d1f] dark:text-tg-text truncate">
                          {att.filename}
                        </div>
                        <div className="text-[10px] text-[#86868b] dark:text-tg-subtle tabular-nums">
                          {formatTGBytes(att.size)}
                        </div>
                      </div>
                    </a>
                    <a
                      href={downloadUrl}
                      download={att.filename}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAttachmentLinkClick(e, msgId, att.id, att.filename);
                      }}
                      title={tr('直接下载原文件', 'Download original file')}
                      className={`absolute top-2.5 right-2.5 z-10 p-1 rounded-md transition-colors ${
                        showInlineMedia
                          ? 'bg-slate-950/50 hover:bg-slate-950/75 text-white backdrop-blur-xs opacity-0 group-hover:opacity-100'
                          : 'hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#8e8e93] hover:text-tg-accent dark:hover:text-tg-accent-soft'
                      }`}
                    >
                      <Download className="w-3.5 h-3.5" />
                    </a>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );

  return (
    <>
      {/* 移动端半透明渐隐遮罩（桌面端自动隐藏，不阻挡边看右侧信息边滚左侧对话） */}
      <div
        data-open={effectiveOpen ? '1' : '0'}
        aria-hidden="true"
        onClick={onClose}
        className="tg-inspector-mobile-backdrop"
      />

      {/* 常驻 DOM 零重排悬浮抽屉（桌面端贴右圆角毛玻璃悬浮不挤压气泡流，移动端全高侧滑） */}
      {panelBody}

      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </>
  );
});
