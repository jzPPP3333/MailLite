import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Archive,
  ArchiveRestore,
  Ban,
  Bell,
  BellOff,
  Check,
  CheckCheck,
  CheckSquare,
  Copy,
  Download,
  Eye,
  FolderPlus,
  Forward,
  KeyRound,
  Mail,
  MailOpen,
  MessageSquare,
  Pin,
  PinOff,
  Reply,
  ReplyAll,
  RotateCcw,
  Clock,
  ListTodo,
  CalendarPlus,
  ShieldCheck,
  Star,
  Trash2,
  UserSearch,
} from 'lucide-react';
import {
  api,
  type Account,
  type MessageSummary,
  type SenderThread,
  type TGCustomFolder,
  type TGPrefAction,
  type TGSceneKey,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import { handleRawMessageExportClick } from '../platform/bridge';
import { renderTGFolderIcon } from '../tg/TelegramFolderModal';
import { resolveThreadScene } from '../tg/chatlist/TelegramChatRows';
import {
  TG_SCENE_ORDER,
  computeConversationKey,
  formatSceneShortLabel,
  getFolderColorStyles,
} from '../tg/tgUtils';
import { canMessageReplyAll } from '../utils/mailReply';
import {
  runPopoverEnterAnimation,
  runPopoverExitAnimation,
  type CancellableMotionHandle,
} from '../utils/animeMotion';
import { isOfficialFeedbackEmail } from '../utils/officialFeedback';
import {
  computeBubbleContextMenuPosition,
  isEventTargetInsideMenu,
  shouldDismissBubbleMenuOnScroll,
} from '../utils/tgBubbleContextMenu';

export interface ClassicMessageContextMenuState {
  anchorX: number;
  anchorY: number;
  msg: MessageSummary;
}

export interface ClassicContactContextMenuState {
  anchorX: number;
  anchorY: number;
  thread: SenderThread;
}

export function resolveMessageContactIdentity(msg: MessageSummary): {
  senderKey: string;
  senderName: string;
  senderAddress: string;
} {
  const isOutbound = msg.direction === 'outbound';
  const senderKey = (
    msg.sender_key ||
    computeConversationKey(
      msg.direction,
      msg.from_address,
      msg.from_name,
      msg.to_address
    )
  )
    .trim()
    .toLowerCase();
  const senderAddress = (
    isOutbound ? msg.to_address || senderKey : msg.from_address || senderKey
  ).trim();
  const senderName = (
    isOutbound
      ? senderAddress || senderKey
      : msg.from_name || msg.from_address || senderKey
  ).trim();
  return {
    senderKey,
    senderName: senderName || senderAddress || senderKey,
    senderAddress: senderAddress || senderKey,
  };
}

interface ClassicMessageContextMenuProps {
  menu: ClassicMessageContextMenuState;
  senderThread?: SenderThread | null;
  customFolders: TGCustomFolder[];
  accounts?: Account[];
  onClose: () => void;
  onOpenMessage: (msg: MessageSummary) => void;
  onReply?: (msg: MessageSummary) => void;
  onReplyAll?: (msg: MessageSummary) => void;
  onForward?: (msg: MessageSummary) => void;
  onViewContactMessages: (contact: {
    senderKey: string;
    senderName: string;
    senderAddress: string;
  }) => void;
  onOpenContactThread?: (msg: MessageSummary) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onOpenInTelegram?: (contact: {
    senderKey: string;
    senderName: string;
    senderAddress: string;
  }) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onToggleFolderMembership: (folderId: number, senderKey: string) => void;
  onEditFolder: (folder: TGCustomFolder) => void;
  onOpenCreateFolder: (initialSenderKey?: string) => void;
  onToggleRead: (msg: MessageSummary) => void;
  onToggleStar: (msg: MessageSummary) => void;
  onSelectForBatch?: (msg: MessageSummary) => void;
  onCopyText: (text: string, toastLabel: string) => void;
  onDelete: (msg: MessageSummary) => void;
  /** 行动快捷项：稍后处理 (H) */
  onSnoozeMessage?: (msg: MessageSummary) => void;
  /** 行动快捷项：转为待办 (T) */
  onConvertToTask?: (msg: MessageSummary) => void;
  /** 行动快捷项：加入日程 */
  onAddToCalendar?: (msg: MessageSummary) => void;
}

const ESTIMATED_MSG_MENU_WIDTH = 240;
const ESTIMATED_MSG_MENU_HEIGHT = 430;

export const ClassicMessageContextMenu: React.FC<
  ClassicMessageContextMenuProps
> = ({
  menu,
  senderThread,
  customFolders,
  accounts,
  onClose,
  onOpenMessage,
  onReply,
  onReplyAll,
  onForward,
  onViewContactMessages,
  onOpenContactThread,
  onMarkSenderRead,
  onOpenInTelegram,
  onPrefAction,
  onToggleFolderMembership,
  onEditFolder,
  onOpenCreateFolder,
  onToggleRead,
  onToggleStar,
  onSelectForBatch,
  onCopyText,
  onDelete,
  onSnoozeMessage,
  onConvertToTask,
  onAddToCalendar,
}) => {
  const { tr } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const animHandleRef = useRef<CancellableMotionHandle | null>(null);
  const closingRef = useRef(false);
  const { msg } = menu;

  const dismissAnimated = useCallback(() => {
    if (menuRef.current) {
      menuRef.current.style.pointerEvents = 'none';
    }
    if (closingRef.current) return;
    closingRef.current = true;
    animHandleRef.current?.cancel();
    animHandleRef.current = runPopoverExitAnimation(
      menuRef.current,
      () => {
        closingRef.current = false;
        onClose();
      },
      110
    );
  }, [onClose]);
  const isOutbound = msg.direction === 'outbound';
  const contact = useMemo(() => resolveMessageContactIdentity(msg), [msg]);
  const isFeedbackBot = isOfficialFeedbackEmail(
    contact.senderAddress || contact.senderKey
  );
  const isBlocked = Boolean(msg.sender_blocked || senderThread?.is_blocked);
  const isPinned = Boolean(senderThread?.is_pinned);
  const isMuted = Boolean(senderThread?.is_muted);
  const showReplyAll = Boolean(
    !IS_LITE_EDITION &&
      onReplyAll &&
      canMessageReplyAll(msg, { accounts })
  );

  const [pos, setPos] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    return computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: ESTIMATED_MSG_MENU_WIDTH,
      menuHeight: ESTIMATED_MSG_MENU_HEIGHT,
      viewportWidth: vw,
      viewportHeight: vh,
    });
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    el.style.pointerEvents = '';
    closingRef.current = false;
    animHandleRef.current?.cancel();
    const rect = el.getBoundingClientRect();
    const next = computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: rect.width || ESTIMATED_MSG_MENU_WIDTH,
      menuHeight: rect.height || ESTIMATED_MSG_MENU_HEIGHT,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    setPos((prev) =>
      prev.x === next.x && prev.y === next.y ? prev : next
    );
    const originX = Math.max(0, Math.round(menu.anchorX - next.x));
    const originY = Math.max(0, Math.round(menu.anchorY - next.y));
    animHandleRef.current = runPopoverEnterAnimation(
      el,
      `${originX}px ${originY}px`
    );
    return () => {
      animHandleRef.current?.cancel();
    };
  }, [menu.anchorX, menu.anchorY, msg.id, customFolders.length, isBlocked]);

  useEffect(() => {
    const onPointerDown = (ev: MouseEvent | PointerEvent) => {
      if (isEventTargetInsideMenu(ev.target, menuRef.current)) return;
      dismissAnimated();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        dismissAnimated();
      }
    };
    const onExternalScroll = (ev: Event) => {
      if (!shouldDismissBubbleMenuOnScroll(ev.target, menuRef.current)) return;
      onClose();
    };
    const onDismiss = () => onClose();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onExternalScroll, true);
    window.addEventListener('wheel', onExternalScroll, { capture: true, passive: true });
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onExternalScroll, true);
      window.removeEventListener('wheel', onExternalScroll, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [onClose, dismissAnimated]);

  const itemCls =
    'w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-[#1d1d1f] dark:text-tg-text hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer';
  const iconCls = 'w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted shrink-0';
  const kbdCls = 'text-[10px] font-mono text-[#8e8e93] dark:text-tg-subtle shrink-0';
  const sepCls = 'my-1 border-t border-black/[0.07] dark:border-white/[0.09]';

  const menuNode = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr('邮件操作菜单', 'Email actions')}
      style={{ left: pos.x, top: pos.y }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="fixed z-50 w-60 max-h-[84vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu text-[#1d1d1f] dark:text-tg-text select-none desktop-no-drag"
    >
      {msg.otp_code && (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCopyText(
                msg.otp_code,
                tr(`已复制验证码 ${msg.otp_code}`, `Copied OTP ${msg.otp_code}`)
              );
              onClose();
            }}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2.5 min-w-0">
              <KeyRound className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              <span className="truncate font-mono text-emerald-700 dark:text-emerald-300">
                {tr(`复制验证码 ${msg.otp_code}`, `Copy OTP ${msg.otp_code}`)}
              </span>
            </span>
          </button>
          <div className={sepCls} />
        </>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenMessage(msg);
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <Eye className={iconCls} />
          <span className="truncate">{tr('打开', 'Open')}</span>
        </span>
      </button>

      {onSelectForBatch && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onSelectForBatch(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <CheckSquare className={iconCls} />
            <span className="truncate">{tr('多选此邮件', 'Select email')}</span>
          </span>
        </button>
      )}

      {!IS_LITE_EDITION && onReply && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onReply(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <Reply className={iconCls} />
            <span className="truncate">{tr('回复', 'Reply')}</span>
          </span>
          <span className={kbdCls}>R</span>
        </button>
      )}

      {showReplyAll && onReplyAll && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onReplyAll(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <ReplyAll className={iconCls} />
            <span className="truncate">{tr('全部回复', 'Reply All')}</span>
          </span>
          <span className={kbdCls}>A</span>
        </button>
      )}

      {!IS_LITE_EDITION && onForward && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onForward(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <Forward className={iconCls} />
            <span className="truncate">{tr('转发', 'Forward')}</span>
          </span>
          <span className={kbdCls}>F</span>
        </button>
      )}

      {!IS_LITE_EDITION && (onSnoozeMessage || onConvertToTask || onAddToCalendar) && (
        <>
          <div className={sepCls} />
          {onSnoozeMessage && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onSnoozeMessage(msg);
                onClose();
              }}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <Clock className={iconCls} />
                <span className="truncate">{tr('稍后处理', 'Snooze')}</span>
              </span>
              <span className={kbdCls}>H</span>
            </button>
          )}
          {onConvertToTask && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onConvertToTask(msg);
                onClose();
              }}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <ListTodo className={iconCls} />
                <span className="truncate">{tr('转为待办', 'Convert to task')}</span>
              </span>
              <span className={kbdCls}>T</span>
            </button>
          )}
          {onAddToCalendar && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onAddToCalendar(msg);
                onClose();
              }}
              className={itemCls}
            >
              <span className="inline-flex items-center gap-2.5 min-w-0">
                <CalendarPlus className={iconCls} />
                <span className="truncate">{tr('加入日程', 'Add to calendar')}</span>
              </span>
            </button>
          )}
        </>
      )}

      <div className={sepCls} />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onViewContactMessages(contact);
          onClose();
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-semibold text-tg-accent-ink dark:text-tg-accent-soft hover:bg-tg-accent/10 dark:hover:bg-tg-accent/20 transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <UserSearch className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {tr('查看此联系人的邮件', 'View all from this contact')}
          </span>
        </span>
        {senderThread && senderThread.total_count > 0 && (
          <span className="text-[10.5px] tabular-nums opacity-80 shrink-0">
            {senderThread.total_count}
          </span>
        )}
      </button>

      {onOpenContactThread && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenContactThread(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <MessageSquare className="w-3.5 h-3.5 text-tg-accent shrink-0" />
            <span className="truncate">
              {tr('右栏聚合往来对话', 'View as contact thread')}
            </span>
          </span>
        </button>
      )}

      {!IS_LITE_EDITION && onOpenInTelegram && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenInTelegram(contact);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <MessageSquare className={iconCls} />
            <span className="truncate">
              {tr('在 TeleMail 对话中打开', 'Open in TeleMail chat')}
            </span>
          </span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onMarkSenderRead(contact.senderKey);
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <CheckCheck className={iconCls} />
          <span className="truncate">
            {tr('此联系人全部标为已读', 'Mark contact as read')}
          </span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPrefAction(contact.senderKey, isPinned ? 'unpin' : 'pin');
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          {isPinned ? (
            <PinOff className={iconCls} />
          ) : (
            <Pin className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          )}
          <span className="truncate">
            {isPinned
              ? tr('取消置顶此联系人', 'Unpin contact')
              : tr('置顶此联系人', 'Pin contact')}
          </span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPrefAction(contact.senderKey, isMuted ? 'unmute' : 'mute');
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          {isMuted ? (
            <Bell className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          ) : (
            <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          )}
          <span className="truncate">
            {isMuted
              ? tr('开启此联系人通知', 'Unmute contact')
              : tr('静音此联系人', 'Mute contact')}
          </span>
        </span>
      </button>

      {!isFeedbackBot && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPrefAction(contact.senderKey, isBlocked ? 'unblock' : 'block');
            onClose();
          }}
          className={
            isBlocked
              ? 'w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 dark:hover:bg-emerald-500/15 transition-colors cursor-pointer'
              : 'w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/15 transition-colors cursor-pointer'
          }
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            {isBlocked ? (
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Ban className="w-3.5 h-3.5 shrink-0" />
            )}
            <span className="truncate">
              {isBlocked
                ? tr('取消屏蔽发件人', 'Unblock sender')
                : tr('屏蔽发件人', 'Block sender')}
            </span>
          </span>
        </button>
      )}

      <div className={sepCls} />
      <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
        {tr('分类到文件夹', 'Classify to Folder')}
      </div>

      {customFolders.map((cf) => {
        const skNorm = contact.senderKey;
        const explicitMember = (cf.sender_keys || []).includes(skNorm);
        const viaAutoRule =
          !explicitMember && Boolean(senderThread?.folder_ids?.includes(cf.id));
        const active = explicitMember || viaAutoRule;
        const st = getFolderColorStyles(cf.color);
        return (
          <button
            key={cf.id}
            type="button"
            role="menuitem"
            onClick={() => {
              if (viaAutoRule) onEditFolder(cf);
              else onToggleFolderMembership(cf.id, skNorm);
              onClose();
            }}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              {renderTGFolderIcon(cf.icon, `w-3.5 h-3.5 ${st.idleIcon}`)}
              <span className="truncate">{cf.name}</span>
            </span>
            {viaAutoRule ? (
              <span className="text-[10px] text-tg-accent-ink dark:text-tg-accent-soft font-medium shrink-0">
                {tr('规则命中', 'Auto')}
              </span>
            ) : (
              active && <Check className="w-3.5 h-3.5 text-tg-accent shrink-0" />
            )}
          </button>
        );
      })}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const sk = contact.senderKey;
          onClose();
          onOpenCreateFolder(sk);
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center gap-2 text-left text-[12px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
      >
        <FolderPlus className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">
          {tr('+ 新建文件夹并归入', '+ New folder with contact')}
        </span>
      </button>

      <div className={sepCls} />

      {!isOutbound && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleRead(msg);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            {msg.is_read ? (
              <Mail className={iconCls} />
            ) : (
              <MailOpen className="w-3.5 h-3.5 text-tg-accent shrink-0" />
            )}
            <span className="truncate">
              {msg.is_read
                ? tr('标为未读', 'Mark as unread')
                : tr('标为已读', 'Mark as read')}
            </span>
          </span>
          <span className={kbdCls}>U</span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleStar(msg);
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <Star
            className={`w-3.5 h-3.5 shrink-0 ${
              msg.is_starred
                ? 'fill-amber-400 text-amber-400'
                : 'text-[#6e6e73] dark:text-tg-muted'
            }`}
          />
          <span className="truncate">
            {msg.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
          </span>
        </span>
        <span className={kbdCls}>S</span>
      </button>

      {contact.senderAddress && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyText(
              contact.senderAddress,
              tr('已复制发件人邮箱', 'Copied sender email')
            );
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <Copy className={iconCls} />
            <span className="truncate">
              {tr('复制联系人邮箱', 'Copy email address')}
            </span>
          </span>
        </button>
      )}

      <a
        href={api.getRawMessageUrl(msg.id)}
        download={`maillite-${msg.id}.eml`}
        role="menuitem"
        onClick={(e) => {
          handleRawMessageExportClick(e, msg.id, `maillite-${msg.id}.eml`);
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <Download className={iconCls} />
          <span className="truncate">
            {tr('保存为 .eml 原信', 'Save as .eml')}
          </span>
        </span>
      </a>

      <div className={sepCls} />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onDelete(msg);
          onClose();
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <Trash2 className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{tr('删除', 'Delete')}</span>
        </span>
        <span className="text-[10px] font-mono opacity-75 shrink-0">#</span>
      </button>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(menuNode, document.body);
  }
  return menuNode;
};

interface ClassicContactContextMenuProps {
  menu: ClassicContactContextMenuState;
  customFolders: TGCustomFolder[];
  onClose: () => void;
  onViewContactMessages: (contact: {
    senderKey: string;
    senderName: string;
    senderAddress: string;
  }) => void;
  onComposeToContact?: (email: string) => void;
  onOpenInTelegram?: (contact: {
    senderKey: string;
    senderName: string;
    senderAddress: string;
  }) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onToggleFolderMembership: (folderId: number, senderKey: string) => void;
  onEditFolder: (folder: TGCustomFolder) => void;
  onOpenCreateFolder: (initialSenderKey?: string) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onCopyText: (text: string, toastLabel: string) => void;
}

const ESTIMATED_CONTACT_MENU_WIDTH = 240;
const ESTIMATED_CONTACT_MENU_HEIGHT = 410;

export const ClassicContactContextMenu: React.FC<
  ClassicContactContextMenuProps
> = ({
  menu,
  customFolders,
  onClose,
  onViewContactMessages,
  onComposeToContact,
  onOpenInTelegram,
  onPrefAction,
  onToggleFolderMembership,
  onEditFolder,
  onOpenCreateFolder,
  onMarkSenderRead,
  onCopyText,
}) => {
  const { tr } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const animHandleRef = useRef<CancellableMotionHandle | null>(null);
  const closingRef = useRef(false);
  const { thread } = menu;

  const dismissAnimated = useCallback(() => {
    if (menuRef.current) {
      menuRef.current.style.pointerEvents = 'none';
    }
    if (closingRef.current) return;
    closingRef.current = true;
    animHandleRef.current?.cancel();
    animHandleRef.current = runPopoverExitAnimation(
      menuRef.current,
      () => {
        closingRef.current = false;
        onClose();
      },
      110
    );
  }, [onClose]);
  const ctxResolvedScene = useMemo<TGSceneKey>(
    () => resolveThreadScene(thread),
    [thread]
  );
  const isFeedbackBot = isOfficialFeedbackEmail(
    thread.sender_address || thread.sender_key
  );
  const contact = {
    senderKey: thread.sender_key,
    senderName: thread.sender_name,
    senderAddress: thread.sender_address || thread.sender_key,
  };

  const [pos, setPos] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    return computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: ESTIMATED_CONTACT_MENU_WIDTH,
      menuHeight: ESTIMATED_CONTACT_MENU_HEIGHT,
      viewportWidth: vw,
      viewportHeight: vh,
    });
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    el.style.pointerEvents = '';
    closingRef.current = false;
    animHandleRef.current?.cancel();
    const rect = el.getBoundingClientRect();
    const next = computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: rect.width || ESTIMATED_CONTACT_MENU_WIDTH,
      menuHeight: rect.height || ESTIMATED_CONTACT_MENU_HEIGHT,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    setPos((prev) =>
      prev.x === next.x && prev.y === next.y ? prev : next
    );
    const originX = Math.max(0, Math.round(menu.anchorX - next.x));
    const originY = Math.max(0, Math.round(menu.anchorY - next.y));
    animHandleRef.current = runPopoverEnterAnimation(
      el,
      `${originX}px ${originY}px`
    );
    return () => {
      animHandleRef.current?.cancel();
    };
  }, [menu.anchorX, menu.anchorY, thread.sender_key, customFolders.length]);

  useEffect(() => {
    const onPointerDown = (ev: MouseEvent | PointerEvent) => {
      if (isEventTargetInsideMenu(ev.target, menuRef.current)) return;
      dismissAnimated();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        dismissAnimated();
      }
    };
    const onExternalScroll = (ev: Event) => {
      if (!shouldDismissBubbleMenuOnScroll(ev.target, menuRef.current)) return;
      onClose();
    };
    const onDismiss = () => onClose();

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onExternalScroll, true);
    window.addEventListener('wheel', onExternalScroll, { capture: true, passive: true });
    window.addEventListener('resize', onDismiss);
    window.addEventListener('blur', onDismiss);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onExternalScroll, true);
      window.removeEventListener('wheel', onExternalScroll, true);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('blur', onDismiss);
    };
  }, [onClose, dismissAnimated]);

  const itemCls =
    'w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-medium text-[#1d1d1f] dark:text-tg-text hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer';
  const iconCls = 'w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted shrink-0';
  const sepCls = 'my-1 border-t border-black/[0.07] dark:border-white/[0.09]';

  const menuNode = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr('联系人操作菜单', 'Contact actions')}
      style={{ left: pos.x, top: pos.y }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="fixed z-50 w-60 max-h-[84vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu text-[#1d1d1f] dark:text-tg-text select-none desktop-no-drag"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onViewContactMessages(contact);
          onClose();
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left text-[12.5px] font-semibold text-tg-accent-ink dark:text-tg-accent-soft hover:bg-tg-accent/10 dark:hover:bg-tg-accent/20 transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <UserSearch className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {tr('查看此联系人的邮件', 'View all messages')}
          </span>
        </span>
        <span className="text-[10.5px] tabular-nums opacity-80 shrink-0">
          {thread.total_count}
        </span>
      </button>

      {!IS_LITE_EDITION && onComposeToContact && contact.senderAddress && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onComposeToContact(contact.senderAddress);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <Reply className={iconCls} />
            <span className="truncate">{tr('给此联系人写信', 'Compose email')}</span>
          </span>
        </button>
      )}

      {!IS_LITE_EDITION && onOpenInTelegram && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onOpenInTelegram(contact);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <MessageSquare className={iconCls} />
            <span className="truncate">
              {tr('在 TeleMail 对话中打开', 'Open in TeleMail chat')}
            </span>
          </span>
        </button>
      )}

      <div className={sepCls} />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPrefAction(thread.sender_key, thread.is_pinned ? 'unpin' : 'pin');
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          {thread.is_pinned ? (
            <PinOff className={iconCls} />
          ) : (
            <Pin className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          )}
          <span className="truncate">
            {thread.is_pinned ? tr('取消置顶', 'Unpin') : tr('置顶联系人', 'Pin contact')}
          </span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPrefAction(thread.sender_key, thread.is_muted ? 'unmute' : 'mute');
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          {thread.is_muted ? (
            <Bell className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          ) : (
            <BellOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          )}
          <span className="truncate">
            {thread.is_muted
              ? tr('开启新信通知', 'Unmute notifications')
              : tr('静音免打扰', 'Mute notifications')}
          </span>
        </span>
      </button>

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onPrefAction(
            thread.sender_key,
            thread.is_archived ? 'unarchive' : 'archive'
          );
          onClose();
        }}
        className={itemCls}
      >
        <span className="inline-flex items-center gap-2.5 min-w-0">
          {thread.is_archived ? (
            <ArchiveRestore className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          ) : (
            <Archive className={iconCls} />
          )}
          <span className="truncate">
            {thread.is_archived ? tr('移出归档夹', 'Unarchive') : tr('归档此联系人', 'Archive')}
          </span>
        </span>
      </button>

      {!isFeedbackBot && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPrefAction(
              thread.sender_key,
              thread.is_blocked ? 'unblock' : 'block'
            );
            onClose();
          }}
          className={
            thread.is_blocked
              ? 'w-full px-3 py-1.5 rounded-lg flex items-center gap-2.5 text-left text-[12.5px] font-medium text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition-colors cursor-pointer'
              : 'w-full px-3 py-1.5 rounded-lg flex items-center gap-2.5 text-left text-[12.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer'
          }
        >
          {thread.is_blocked ? (
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          ) : (
            <Ban className="w-3.5 h-3.5 shrink-0" />
          )}
          <span className="truncate">
            {thread.is_blocked
              ? tr('取消屏蔽发件人', 'Unblock sender')
              : tr('屏蔽发件人', 'Block sender')}
          </span>
        </button>
      )}

      <div className={sepCls} />
      <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
        {tr('分类文件夹', 'Contact Folders')}
      </div>

      {customFolders.map((cf) => {
        const skNorm = thread.sender_key.trim().toLowerCase();
        const explicitMember = (cf.sender_keys || []).includes(skNorm);
        const viaAutoRule =
          !explicitMember && (thread.folder_ids || []).includes(cf.id);
        const active = explicitMember || viaAutoRule;
        const st = getFolderColorStyles(cf.color);
        return (
          <button
            key={cf.id}
            type="button"
            role="menuitem"
            onClick={() => {
              if (viaAutoRule) onEditFolder(cf);
              else onToggleFolderMembership(cf.id, thread.sender_key);
              onClose();
            }}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              {renderTGFolderIcon(cf.icon, `w-3.5 h-3.5 ${st.idleIcon}`)}
              <span className="truncate">{cf.name}</span>
            </span>
            {viaAutoRule ? (
              <span className="text-[10px] text-tg-accent-ink dark:text-tg-accent-soft font-medium shrink-0">
                {tr('规则命中', 'Auto')}
              </span>
            ) : (
              active && <Check className="w-3.5 h-3.5 text-tg-accent shrink-0" />
            )}
          </button>
        );
      })}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          const sk = thread.sender_key;
          onClose();
          onOpenCreateFolder(sk);
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center gap-2 text-left text-[12px] font-medium text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
      >
        <FolderPlus className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">
          {tr('+ 新建文件夹并归入', '+ New folder with contact')}
        </span>
      </button>

      <div className={sepCls} />
      <div className="px-2.5 pt-1 pb-1.5">
        <div className="flex items-center justify-between mb-1">
          <span className="text-[10.5px] font-semibold text-[#8e8e93]">
            {tr('智能场景分类', 'Smart Scene')}
          </span>
          {(thread.scene_override || thread.category_override) && (
            <button
              type="button"
              onClick={() => {
                onPrefAction(thread.sender_key, 'clear_category');
                onClose();
              }}
              className="inline-flex items-center gap-0.5 text-[10px] text-[#8e8e93] hover:text-tg-accent cursor-pointer"
            >
              <RotateCcw className="w-2.5 h-2.5" />
              <span>{tr('自动', 'Auto')}</span>
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {TG_SCENE_ORDER.map((sc) => {
            const active = ctxResolvedScene === sc;
            return (
              <button
                key={sc}
                type="button"
                onClick={() => {
                  onPrefAction(thread.sender_key, `set_scene:${sc}` as TGPrefAction);
                  onClose();
                }}
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-tg-accent text-white'
                    : 'bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.08] dark:hover:bg-white/[0.14] text-[#6e6e73] dark:text-tg-muted'
                }`}
              >
                {formatSceneShortLabel(sc, tr)}
              </button>
            );
          })}
        </div>
      </div>

      {contact.senderAddress && (
        <>
          <div className={sepCls} />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onCopyText(
                contact.senderAddress,
                tr('已复制联系人邮箱', 'Copied contact email')
              );
              onClose();
            }}
            className={itemCls}
          >
            <span className="inline-flex items-center gap-2.5 min-w-0">
              <Copy className={iconCls} />
              <span className="truncate">
                {tr('复制联系人邮箱', 'Copy email address')}
              </span>
            </span>
          </button>
        </>
      )}

      {thread.unread_count > 0 && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onMarkSenderRead(thread.sender_key);
            onClose();
          }}
          className={itemCls}
        >
          <span className="inline-flex items-center gap-2.5 min-w-0">
            <CheckCheck className="w-3.5 h-3.5 text-tg-accent shrink-0" />
            <span className="truncate">
              {tr('标为全部已读', 'Mark all as read')}
            </span>
          </span>
        </button>
      )}
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(menuNode, document.body);
  }
  return menuNode;
};
