import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckSquare,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  FileText,
  Forward,
  KeyRound,
  Languages,
  Link2,
  Loader2,
  Mail,
  MailOpen,
  Reply,
  Star,
  Trash2,
} from 'lucide-react';
import { api, type ChatBubbleMessage } from '../../api/client';
import { IS_LITE_EDITION } from '../../edition';
import { useI18n } from '../../i18n';
import type { DefaultMailBodyMode } from '../../mailPrefs';
import { handleRawMessageExportClick } from '../../platform/bridge';
import { detectMailTargetLang } from '../../utils/mailLanguage';
import {
  computeBubbleContextMenuPosition,
  isEventTargetInsideMenu,
  resolveBubbleCopyPayload,
  resolveVisibleBubbleMenuActions,
  shouldDismissBubbleMenuOnScroll,
} from '../../utils/tgBubbleContextMenu';

export interface BubbleContextMenuState {
  anchorX: number;
  anchorY: number;
  msg: ChatBubbleMessage;
  isOutbound: boolean;
  replyTargetId?: number;
  effectiveBodyMode: DefaultMailBodyMode;
  rawBody: string;
  selectedText: string;
  linkHref: string;
}

interface TelegramMessageContextMenuProps {
  menu: BubbleContextMenuState;
  isTranslatedOpen: boolean;
  isTranslating: boolean;
  onClose: () => void;
  onJumpToReplyTarget?: (targetId: number) => void;
  onQuoteReply: (msg: ChatBubbleMessage) => void;
  onForward?: (msg: ChatBubbleMessage) => void;
  onCopyText: (text: string, toastLabel: string) => void;
  onToggleTranslate: (msg: ChatBubbleMessage) => void;
  onOpenHTMLModal: (msg: ChatBubbleMessage) => void;
  onToggleStar: (msg: ChatBubbleMessage) => void;
  onToggleRead: (msg: ChatBubbleMessage) => void;
  onChangeBodyMode: (msg: ChatBubbleMessage, mode: DefaultMailBodyMode) => void;
  onDelete: (msg: ChatBubbleMessage) => void;
  onSelectForBatch?: (msg: ChatBubbleMessage) => void;
}

const ESTIMATED_MENU_WIDTH = 212;
const ESTIMATED_MENU_HEIGHT = 296;

export const TelegramMessageContextMenu: React.FC<
  TelegramMessageContextMenuProps
> = ({
  menu,
  isTranslatedOpen,
  isTranslating,
  onClose,
  onJumpToReplyTarget,
  onQuoteReply,
  onForward,
  onCopyText,
  onToggleTranslate,
  onOpenHTMLModal,
  onToggleStar,
  onToggleRead,
  onChangeBodyMode,
  onDelete,
  onSelectForBatch,
}) => {
  const { tr } = useI18n();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const { msg, isOutbound, effectiveBodyMode, rawBody, selectedText, linkHref } =
    menu;

  const [pos, setPos] = useState(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    return computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: ESTIMATED_MENU_WIDTH,
      menuHeight: ESTIMATED_MENU_HEIGHT,
      viewportWidth: vw,
      viewportHeight: vh,
    });
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const next = computeBubbleContextMenuPosition({
      anchorX: menu.anchorX,
      anchorY: menu.anchorY,
      menuWidth: rect.width || ESTIMATED_MENU_WIDTH,
      menuHeight: rect.height || ESTIMATED_MENU_HEIGHT,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    });
    setPos((prev) =>
      prev.x === next.x && prev.y === next.y ? prev : next
    );
  }, [
    menu.anchorX,
    menu.anchorY,
    menu.msg.id,
    menu.selectedText,
    menu.linkHref,
    isTranslatedOpen,
  ]);

  useEffect(() => {
    const onPointerDown = (ev: MouseEvent | PointerEvent) => {
      if (isEventTargetInsideMenu(ev.target, menuRef.current)) {
        return;
      }
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === 'Escape') {
        ev.stopPropagation();
        onClose();
      }
    };
    const onExternalScroll = (ev: Event) => {
      if (!shouldDismissBubbleMenuOnScroll(ev.target, menuRef.current)) {
        return;
      }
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
  }, [onClose]);

  const copyPayload = resolveBubbleCopyPayload({
    selectedText,
    rawBody,
    subject:
      isTranslatedOpen && msg.translated_subject
        ? msg.translated_subject
        : msg.subject,
  });

  const actions = resolveVisibleBubbleMenuActions({
    isLite: IS_LITE_EDITION,
    isOutbound,
    hasForwardHandler: Boolean(onForward),
    hasReplyTarget: Boolean(menu.replyTargetId && onJumpToReplyTarget),
    hasHTML: Boolean(msg.has_html),
    hasOTPCode: Boolean(msg.otp_code),
    hasSelectedText: copyPayload.isSelection,
    hasCopyableBody: Boolean(copyPayload.text),
    hasLinkHref: Boolean(linkHref),
  });

  const hasTopContextCopy =
    actions.copySelection || actions.copyLink || actions.copyOTP;

  const targetTransLang = !IS_LITE_EDITION
    ? detectMailTargetLang(msg.subject, msg.text_body, msg.html_body)
    : 'zh-CN';

  const itemCls =
    'w-full px-3 py-1.5 rounded-lg flex items-center gap-2.5 text-left text-[12.5px] font-medium text-[#1d1d1f] dark:text-tg-text hover:bg-black/[0.06] dark:hover:bg-white/[0.09] transition-colors cursor-pointer';
  const iconCls = 'w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted shrink-0';

  const bodyModeOptions: Array<{ key: DefaultMailBodyMode; label: string }> = [
    { key: 'original', label: tr('原信', 'Orig') },
    { key: 'rich', label: tr('富文本', 'Rich') },
    { key: 'plain', label: tr('纯文本', 'Plain') },
  ];

  const menuNode = (
    <div
      ref={menuRef}
      role="menu"
      aria-label={tr('消息操作菜单', 'Message actions')}
      style={{ left: pos.x, top: pos.y }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      className="fixed z-50 w-52 max-h-[82vh] overflow-y-auto p-1.5 rounded-xl tg-mac-menu text-[#1d1d1f] dark:text-tg-text tg-pop-in select-none desktop-no-drag"
    >
      {actions.copySelection && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyText(
              copyPayload.text,
              tr('✓ 已复制选中内容', '✓ Copied selection')
            );
            onClose();
          }}
          className={itemCls}
        >
          <Copy className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          <span className="truncate">
            {tr('复制选中内容', 'Copy selection')}
          </span>
        </button>
      )}

      {actions.copyOTP && msg.otp_code && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyText(
              msg.otp_code!,
              tr(`✓ 已复制验证码 ${msg.otp_code}`, `✓ Copied OTP ${msg.otp_code}`)
            );
            onClose();
          }}
          className={itemCls}
        >
          <KeyRound className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          <span className="truncate font-mono">
            {tr(`复制验证码 ${msg.otp_code}`, `Copy OTP ${msg.otp_code}`)}
          </span>
        </button>
      )}

      {actions.copyLink && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyText(
              linkHref,
              tr('✓ 已复制链接地址', '✓ Copied link address')
            );
            onClose();
          }}
          className={itemCls}
        >
          <Link2 className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          <span className="truncate">{tr('复制链接地址', 'Copy link')}</span>
        </button>
      )}

      {hasTopContextCopy && (
        <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
      )}

      {actions.jumpToReplyTarget && menu.replyTargetId && onJumpToReplyTarget && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onJumpToReplyTarget(menu.replyTargetId!);
            onClose();
          }}
          className={itemCls}
        >
          <CornerUpLeft className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          <span>{tr('定位到原邮件', 'Jump to replied email')}</span>
        </button>
      )}

      {!IS_LITE_EDITION && actions.reply && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onQuoteReply(msg);
            onClose();
          }}
          className={itemCls}
        >
          <Reply className={iconCls} />
          <span>{tr('引用回复', 'Reply')}</span>
        </button>
      )}

      {!IS_LITE_EDITION && actions.forward && onForward && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onForward(msg);
            onClose();
          }}
          className={itemCls}
        >
          <Forward className={iconCls} />
          <span>{tr('转发邮件', 'Forward')}</span>
        </button>
      )}

      {actions.copyText && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onCopyText(
              copyPayload.text,
              tr('✓ 已复制消息文本', '✓ Copied message text')
            );
            onClose();
          }}
          className={itemCls}
        >
          <Copy className={iconCls} />
          <span>{tr('复制文本', 'Copy text')}</span>
        </button>
      )}

      {!IS_LITE_EDITION && actions.translate && (
        <button
          type="button"
          role="menuitem"
          disabled={isTranslating}
          onClick={() => {
            onToggleTranslate(msg);
            onClose();
          }}
          className={itemCls}
        >
          {isTranslating ? (
            <Loader2 className="w-3.5 h-3.5 text-tg-accent animate-spin shrink-0" />
          ) : (
            <Languages
              className={`w-3.5 h-3.5 shrink-0 ${
                isTranslatedOpen
                  ? 'text-tg-accent'
                  : 'text-[#6e6e73] dark:text-tg-muted'
              }`}
            />
          )}
          <span>
            {isTranslatedOpen
              ? tr('显示原文', 'Show original')
              : targetTransLang === 'en'
              ? tr('翻译为英文', 'Translate to English')
              : tr('翻译为中文', 'Translate to Chinese')}
          </span>
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenHTMLModal(msg);
          onClose();
        }}
        className={itemCls}
      >
        {msg.has_html ? (
          <ExternalLink className={iconCls} />
        ) : (
          <FileText className={iconCls} />
        )}
        <span>
          {msg.has_html
            ? tr('打开原信排版', 'Open original view')
            : tr('查看邮件详情', 'View email details')}
        </span>
      </button>

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onToggleStar(msg);
          onClose();
        }}
        className={itemCls}
      >
        <Star
          className={`w-3.5 h-3.5 shrink-0 ${
            msg.is_starred
              ? 'fill-amber-400 text-amber-400'
              : 'text-[#6e6e73] dark:text-tg-muted'
          }`}
        />
        <span>
          {msg.is_starred ? tr('取消星标', 'Unstar') : tr('加星标', 'Star')}
        </span>
      </button>

      {actions.toggleRead && (
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onToggleRead(msg);
            onClose();
          }}
          className={itemCls}
        >
          {msg.is_read ? (
            <Mail className={iconCls} />
          ) : (
            <MailOpen className="w-3.5 h-3.5 text-tg-accent shrink-0" />
          )}
          <span>
            {msg.is_read
              ? tr('标为未读', 'Mark as unread')
              : tr('标为已读', 'Mark as read')}
          </span>
        </button>
      )}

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
          <CheckSquare className={iconCls} />
          <span>{tr('多选此邮件', 'Select email')}</span>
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
        <Download className={iconCls} />
        <span>{tr('导出原信 (.eml)', 'Export .eml')}</span>
      </a>

      {actions.bodyModeSegment && (
        <div className="mt-1 pt-1 border-t border-black/[0.07] dark:border-white/[0.09] px-1">
          <div className="grid grid-cols-3 gap-0.5 p-0.5 rounded-lg bg-black/[0.05] dark:bg-white/[0.07] text-[11px]">
            {bodyModeOptions.map((opt) => {
              const active = effectiveBodyMode === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    onChangeBodyMode(msg, opt.key);
                    onClose();
                  }}
                  className={`py-1 rounded-md font-medium text-center transition-colors cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-tg-elevated text-tg-accent-ink dark:text-white shadow-2xs'
                      : 'text-[#6e6e73] dark:text-tg-muted hover:text-[#1d1d1f] dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onDelete(msg);
          onClose();
        }}
        className="w-full px-3 py-1.5 rounded-lg flex items-center gap-2.5 text-left text-[12.5px] font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 dark:hover:bg-rose-500/15 transition-colors cursor-pointer"
      >
        <Trash2 className="w-3.5 h-3.5 shrink-0" />
        <span>{tr('删除', 'Delete')}</span>
      </button>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(menuNode, document.body);
  }
  return menuNode;
};
