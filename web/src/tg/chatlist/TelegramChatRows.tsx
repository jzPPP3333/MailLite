import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle, Archive, ArchiveRestore, ArrowUp, Ban, Bell, BellOff, Check, CheckCheck, CheckSquare,
  Copy, Download, FolderPlus, KeyRound, Link2, ListTodo, MoreVertical, Paperclip, Pencil, Pin, PinOff,
  Radio, RefreshCw, RotateCcw, ShieldCheck, SlidersHorizontal, Star,
} from 'lucide-react';
import {
  copyText,
  type Account, type ChannelThread, type OTPBotSummary, type SenderThread,
  type TGCustomFolder, type TGListGroupSortMode, type TGPrefAction, type TGSceneKey,
} from '../../api/client';
import { useI18n } from '../../i18n';
import { CompactAccountLabelText } from '../../components/CompactAccountLabelText';
import { resolveAccountCompactLabel } from '../../utils/accountCompactLabel';
import { parseAccountConnectionError } from '../../utils/accountError';
import type { ActiveChatTarget, TelegramActiveChatTarget } from '../TelegramChatList';
import { renderTGFolderIcon } from '../TelegramFolderModal';
import { SenderAvatar } from '../../components/SenderAvatar';
import { SearchHighlightText } from '../../components/SearchHighlightText';
import { formatSearchMatchBadge } from '../../utils/searchQuery';
import {
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from '../../utils/officialFeedback';
import {
  TG_SCENE_ORDER, cleanPreviewText, formatSceneShortLabel, formatTGChatListTime,
  getAvatarGradient, getAvatarInitials, getFolderColorStyles,
  inferLocalSenderCategory, inferLocalSenderScene,
} from '../tgUtils';

export interface ContextMenuState {
  x: number;
  y: number;
  thread: SenderThread;
}

export interface OTPBotContextMenuState {
  x: number;
  y: number;
}

export function resolveThreadScene(item: SenderThread): TGSceneKey {
  const cat =
    item.category ||
    inferLocalSenderCategory(
      item.sender_address,
      item.sender_key,
      item.category_override,
      item.otp_count,
      Boolean(item.last_verify_url),
      item.outbound_count || 0
    );
  return (
    item.scene ||
    inferLocalSenderScene(
      item.sender_address,
      item.sender_key,
      item.sender_name,
      item.last_subject,
      cat,
      item.scene_override,
      item.otp_count,
      Boolean(item.last_verify_url)
    )
  );
}

interface TelegramSenderRowProps {
  item: SenderThread;
  selected: boolean;
  isSwiped: boolean;
  collapsed?: boolean;
  primaryFolder?: TGCustomFolder;
  groupSortMode: TGListGroupSortMode;
  accounts?: readonly Account[];
  accountsCount: number;
  accountScopeId: number;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onPrefetchChat?: (chat: ActiveChatTarget) => void;
  onSwipeChange: (key: string | null) => void;
  onOpenContextMenu: (e: React.MouseEvent, thread: SenderThread) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  selectionMode?: boolean;
  checked?: boolean;
  onToggleSelect?: (senderKey: string, shiftKey: boolean) => void;
  highlightTerms?: readonly string[];
  isSearching?: boolean;
}

export const TelegramSenderRow: React.FC<TelegramSenderRowProps> = React.memo(({
  item, selected, isSwiped, primaryFolder, groupSortMode, accounts = [], accountsCount,
  accountScopeId, onSelectChat, onPrefetchChat, onSwipeChange, onOpenContextMenu,
  onMarkSenderRead, onPrefAction, selectionMode = false, checked = false, onToggleSelect,
  highlightTerms = [], isSearching = false,
}) => {
  const { tr } = useI18n();
  const touchStartRef = useRef<{ x: number; y: number; key: string } | null>(null);
  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current) {
        clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);

  const isFeedbackBot = isOfficialFeedbackEmail(
    item.sender_address || item.sender_key
  );
  const displaySenderName = isFeedbackBot
    ? getOfficialFeedbackBotName(tr)
    : item.sender_name;
  const grad = getAvatarGradient(item.sender_key);
  const initials = getAvatarInitials(displaySenderName, item.sender_address);
  const cat =
    item.category ||
    inferLocalSenderCategory(
      item.sender_address,
      item.sender_key,
      item.category_override,
      item.otp_count,
      Boolean(item.last_verify_url),
      item.outbound_count || 0
    );

  // 对标 ChatInbox：仅真人往来未静音会话采用苹果蓝高亮时间与角标；订阅/通知采用克制中性灰角标
  const isPeopleUnread = item.unread_count > 0 && cat === 'people' && !item.is_muted;
  const hoverBtnCls =
    'hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white';

  const compactAccountLabel = resolveAccountCompactLabel(
    {
      accountId: item.last_account_id,
      accountEmail: item.last_account_email,
      accountName: item.last_account_name,
    },
    accounts
  );

  const dockBadgeLabel =
    item.unread_count > 0
      ? tr(`${item.unread_count} 未读`, `${item.unread_count} unread`)
      : accountsCount > 1 && (item.account_count || 0) > 1
      ? tr(`跨 ${item.account_count} 邮箱`, `${item.account_count} boxes`)
      : compactAccountLabel;

  const dockPreviewCore =
    cleanPreviewText(item.last_subject) ||
    cleanPreviewText(item.last_snippet) ||
    item.sender_address;
  const dockTimeStr = formatTGChatListTime(item.last_received_at);
  const dockSummary = item.last_otp_code
    ? `[${item.last_otp_code}] ${dockPreviewCore}`.trim()
    : dockPreviewCore;
  const dockSubLabel = dockTimeStr
    ? `${dockSummary} · ${dockTimeStr}`
    : dockSummary;

  return (
    <div
      data-dock-slot="1"
      data-dock-title={displaySenderName}
      data-dock-badge={dockBadgeLabel || undefined}
      data-dock-sub={dockSubLabel || undefined}
      data-pinned-outer={item.is_pinned ? '1' : undefined}
      className={`tg-sender-row-outer relative rounded-[10px] ${
        isSwiped ? 'overflow-hidden' : ''
      }`}
    >
      {/* 移动端左滑露出的快捷动作底栏 */}
      {isSwiped && (
        <div className="absolute inset-y-0 right-0 flex items-center gap-1 pr-1 z-10 md:hidden">
          {item.unread_count > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMarkSenderRead(item.sender_key);
                onSwipeChange(null);
              }}
              className="h-11 px-2.5 rounded-lg bg-tg-accent text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
            >
              <CheckCheck className="w-3.5 h-3.5" />
              <span>{tr('已读', 'Read')}</span>
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrefAction(item.sender_key, item.is_pinned ? 'unpin' : 'pin');
              onSwipeChange(null);
            }}
            className="h-11 px-2.5 rounded-lg bg-amber-500 text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
          >
            <Pin className="w-3.5 h-3.5" />
            <span>{item.is_pinned ? tr('取置', 'Unpin') : tr('置顶', 'Pin')}</span>
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPrefAction(item.sender_key, item.is_archived ? 'unarchive' : 'archive');
              onSwipeChange(null);
            }}
            className="h-11 px-2.5 rounded-lg bg-neutral-600 text-white text-[11px] font-semibold flex flex-col items-center justify-center cursor-pointer"
          >
            <Archive className="w-3.5 h-3.5" />
            <span>{item.is_archived ? tr('还原', 'Restore') : tr('归档', 'Archive')}</span>
          </button>
        </div>
      )}

      <div
        data-dock-item="1"
        data-tg-selected={selected ? '1' : undefined}
        data-tg-pinned={item.is_pinned ? '1' : undefined}
        data-tg-thread-selection={selectionMode ? '1' : undefined}
        data-tg-thread-checked={selectionMode && checked ? '1' : undefined}
        onMouseDown={(e) => {
          if ((selectionMode || e.metaKey || e.ctrlKey || e.shiftKey) && e.shiftKey) {
            e.preventDefault();
          }
        }}
        onContextMenu={(e) => onOpenContextMenu(e, item)}
        onPointerDown={(e) => {
          if (e.button === 0 && !selected && !isSwiped) {
            onPrefetchChat?.({
              kind: 'sender',
              senderKey: item.sender_key,
              senderName: displaySenderName,
              senderAddress: item.sender_address,
            });
          }
        }}
        onMouseEnter={() => {
          if (selected || isSwiped || !onPrefetchChat) return;
          if (hoverPrefetchTimerRef.current) {
            clearTimeout(hoverPrefetchTimerRef.current);
          }
          hoverPrefetchTimerRef.current = setTimeout(() => {
            hoverPrefetchTimerRef.current = null;
            onPrefetchChat({
              kind: 'sender',
              senderKey: item.sender_key,
              senderName: displaySenderName,
              senderAddress: item.sender_address,
            });
          }, 35);
        }}
        onMouseLeave={() => {
          if (hoverPrefetchTimerRef.current) {
            clearTimeout(hoverPrefetchTimerRef.current);
            hoverPrefetchTimerRef.current = null;
          }
        }}
        onTouchStart={(e) => {
          const t = e.touches[0];
          touchStartRef.current = { x: t.clientX, y: t.clientY, key: item.sender_key };
        }}
        onTouchEnd={(e) => {
          const start = touchStartRef.current;
          if (!start || start.key !== item.sender_key) return;
          const end = e.changedTouches[0];
          const dx = end.clientX - start.x;
          const dy = Math.abs(end.clientY - start.y);
          if (dy < 30 && dx < -48) onSwipeChange(item.sender_key);
          else if (dy < 30 && dx > 36 && isSwiped) onSwipeChange(null);
        }}
        onClick={(e) => {
          if (selectionMode) {
            e.preventDefault();
            if (e.shiftKey) {
              try {
                window.getSelection()?.removeAllRanges();
              } catch {
                // ignore
              }
            }
            onToggleSelect?.(item.sender_key, e.shiftKey);
            return;
          }
          if (isSwiped) {
            onSwipeChange(null);
            return;
          }
          if (e.metaKey || e.ctrlKey || e.shiftKey) {
            if (onToggleSelect) {
              e.preventDefault();
              if (e.shiftKey) {
                try {
                  window.getSelection()?.removeAllRanges();
                } catch {
                  // ignore
                }
              }
              onToggleSelect(item.sender_key, e.shiftKey);
              return;
            }
          }
          onSelectChat({
            kind: 'sender',
            senderKey: item.sender_key,
            senderName: displaySenderName,
            senderAddress: item.sender_address,
          });
        }}
        className={`tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer ${
          isSwiped ? '-translate-x-36 md:translate-x-0' : ''
        } ${
          selectionMode
            ? `select-none ${checked ? 'bg-tg-accent/10 ring-1 ring-tg-accent/40 dark:bg-tg-accent/16' : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.05]'}`
            : ''
        }`}
      >
        {selectionMode && (
          <button
            type="button"
            role="checkbox"
            aria-checked={checked}
            aria-label={checked ? tr('取消选择会话', 'Deselect chat') : tr('选择会话', 'Select chat')}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(item.sender_key, e.shiftKey);
            }}
            className={`shrink-0 w-[18px] h-[18px] rounded-full border-[1.5px] flex items-center justify-center transition-colors cursor-pointer ${
              checked
                ? 'bg-tg-accent border-tg-accent text-white'
                : 'border-black/25 dark:border-white/30 bg-transparent hover:border-tg-accent'
            }`}
          >
            {checked && <Check className="w-3 h-3 stroke-[3]" />}
          </button>
        )}
        {/* 优先匹配零外联离线品牌矢量图标，官方反馈 Bot 叠加认证蓝勾，其余未命中则回退人物圆头像 / 订阅圆角方形渐变头像 */}
        <div className="relative shrink-0">
          <SenderAvatar
            address={item.sender_address || item.sender_key}
            name={isFeedbackBot ? 'MailLite' : displaySenderName}
            sizeClass="w-10.5 h-10.5 shadow-2xs"
            roundedClass={
              isFeedbackBot
                ? 'rounded-full'
                : cat === 'feeds'
                ? 'rounded-[10px]'
                : 'rounded-full'
            }
            tgFallback={
              <div
                className={`w-10.5 h-10.5 ${
                  isFeedbackBot
                    ? 'rounded-full'
                    : cat === 'feeds'
                    ? 'rounded-[10px]'
                    : 'rounded-full'
                } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-[13px] shadow-2xs shrink-0`}
              >
                {initials}
              </div>
            }
          />
          {isFeedbackBot && (
            <span
              aria-hidden="true"
              className="absolute -bottom-0.5 -right-0.5 w-[15px] h-[15px] rounded-full bg-tg-accent border-[1.5px] border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] text-white flex items-center justify-center shadow-2xs"
            >
              <Check className="w-2.5 h-2.5 stroke-[3]" />
            </span>
          )}
          {!isFeedbackBot && item.is_pinned && item.unread_count === 0 && (
            <span
              aria-hidden="true"
              className="tg-row-rail-pin pointer-events-none absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-white dark:bg-tg-elevated border border-black/[0.08] dark:border-white/[0.12] text-[#86868b] dark:text-tg-muted flex items-center justify-center shadow-2xs"
            >
              <Pin className="w-2 h-2 rotate-45" />
            </span>
          )}
          {item.unread_count > 0 && (
            <span
              aria-hidden="true"
              className={`tg-row-rail-badge pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] shadow-2xs ${
                isPeopleUnread
                  ? 'bg-tg-accent text-white'
                  : 'bg-[#7c7c82] dark:bg-[#636366] text-white'
              }`}
            >
              {item.unread_count > 99 ? '99+' : item.unread_count}
            </span>
          )}
        </div>

        <div className="tg-row-detail-col min-w-0 flex-1 overflow-hidden">
          {/* 第一行：联系人名 + BOT/文件夹微标/状态图标 + 时间 / 悬停快捷操作条 */}
          <div className="relative flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <span
                data-privacy="identity"
                className={`text-[13.5px] truncate text-[#1d1d1f] dark:text-tg-text ${
                  item.unread_count > 0 ? 'font-bold' : 'font-semibold'
                }`}
              >
                <SearchHighlightText
                  text={displaySenderName}
                  terms={highlightTerms}
                />
              </span>
              {isFeedbackBot && (
                <span className="shrink-0 px-1.5 py-[0.5px] rounded-[4px] bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-soft text-[9.5px] font-bold tracking-wider uppercase">
                  BOT
                </span>
              )}
              {primaryFolder && (
                <span
                  className={`shrink-0 inline-flex items-center gap-0.5 px-1.5 py-[1px] rounded-full text-[9.5px] font-medium max-w-[78px] ${
                    getFolderColorStyles(primaryFolder.color).miniTag
                  }`}
                >
                  {renderTGFolderIcon(primaryFolder.icon, 'w-2.5 h-2.5')}
                  <span className="truncate">{primaryFolder.name}</span>
                </span>
              )}
              {item.is_muted && (
                <BellOff className="w-3 h-3 shrink-0 text-[#8e8e93] dark:text-tg-faint" />
              )}
              {item.starred_count > 0 && (
                <Star className="w-3 h-3 shrink-0 fill-amber-400 text-amber-400" />
              )}
            </div>

            <div className="tg-chat-row-time flex items-center gap-1 shrink-0">
              {item.is_pinned && (
                <Pin className="w-3 h-3 rotate-45 text-tg-accent/85 dark:text-tg-accent-soft/90" />
              )}
              <span
                className={`text-[11px] tabular-nums ${
                  isPeopleUnread
                    ? 'text-tg-accent dark:text-tg-accent-soft font-semibold'
                    : selected
                    ? 'text-[#486581] dark:text-[#b4c8de]'
                    : 'text-[#86868b] dark:text-tg-subtle'
                }`}
              >
                {formatTGChatListTime(item.last_received_at)}
              </span>
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className={`${selectionMode ? 'hidden' : 'hidden md:flex'} tg-chat-row-actions items-center gap-0.5 pl-4 absolute right-0 top-1/2 -translate-y-1/2 z-10`}
            >
              {item.unread_count > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkSenderRead(item.sender_key);
                  }}
                  title={tr('标为已读', 'Mark as read')}
                  className="p-1 rounded-md hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-tg-accent dark:text-tg-accent-soft transition-colors cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPrefAction(item.sender_key, item.is_pinned ? 'unpin' : 'pin');
                }}
                title={item.is_pinned ? tr('取消置顶', 'Unpin') : tr('置顶会话', 'Pin chat')}
                className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
              >
                {item.is_pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPrefAction(item.sender_key, item.is_archived ? 'unarchive' : 'archive');
                }}
                title={item.is_archived ? tr('移出归档', 'Unarchive') : tr('归档折叠', 'Archive')}
                className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
              >
                {item.is_archived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
              </button>

              <button
                type="button"
                onClick={(e) => onOpenContextMenu(e, item)}
                title={tr('更多选项', 'More options')}
                className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
              >
                <MoreVertical className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* 第二行：消息摘要（搜索态优先展示后端精准上下文片段 + 命中来源微标 + 清晰选中态对比度） */}
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <div
              className={`text-[12.5px] truncate flex items-center gap-1 min-w-0 ${
                selected
                  ? item.unread_count > 0
                    ? 'text-[#1c2b3a] dark:text-[#eef5fc]'
                    : 'text-[#3a526a] dark:text-[#c7d8ea]'
                  : item.unread_count > 0
                  ? 'text-[#3a3a3c] dark:text-[#d1d1d6]'
                  : 'text-[#86868b] dark:text-tg-subtle'
              }`}
            >
              {item.last_direction === 'outbound' && (
                <span
                  title={tr('你是最后写信的人', 'You sent the last message')}
                  className={`inline-flex items-center shrink-0 ${
                    selected
                      ? 'text-[#486581] dark:text-[#b4c8de]'
                      : 'text-[#86868b] dark:text-tg-subtle'
                  }`}
                >
                  <ArrowUp className="w-3 h-3 stroke-[2.2]" />
                </span>
              )}
              {(() => {
                const badgeField =
                  isSearching &&
                  highlightTerms.length > 0 &&
                  Array.isArray(item.search_matches)
                    ? item.search_matches.find(
                        (f) =>
                          f === 'attachment' ||
                          f === 'translated' ||
                          f === 'alias' ||
                          (f === 'body' &&
                            !item.search_matches?.includes('subject'))
                      )
                    : undefined;
                const badgeText = badgeField
                  ? formatSearchMatchBadge(badgeField, tr)
                  : '';
                return badgeText ? (
                  <span className="shrink-0 px-1.5 py-[0.5px] rounded bg-amber-500/16 text-amber-800 dark:bg-amber-400/20 dark:text-amber-200 text-[9.5px] font-medium">
                    {badgeText}
                  </span>
                ) : null;
              })()}
              {item.last_otp_code && (
                <span
                  data-privacy="otp"
                  className="font-mono font-semibold shrink-0 tabular-nums text-emerald-600 dark:text-emerald-400"
                >
                  [{item.last_otp_code}]
                </span>
              )}
              {!item.last_otp_code && item.last_verify_url && (
                <Link2 className="w-3.5 h-3.5 shrink-0 text-tg-accent dark:text-tg-accent-soft" />
              )}
              {item.last_has_attachments && <Paperclip className="w-3 h-3 shrink-0 opacity-75" />}
              <span data-privacy="content" className="truncate">
                <SearchHighlightText
                  text={
                    (isSearching && highlightTerms.length > 0 && item.search_snippet
                      ? cleanPreviewText(item.search_snippet)
                      : '') ||
                    cleanPreviewText(item.last_subject) ||
                    cleanPreviewText(item.last_snippet) ||
                    tr('（无主题）', '(No subject)')
                  }
                  terms={highlightTerms}
                />
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {isSearching && (
                <span
                  title={tr(`当前搜索命中 ${item.total_count} 封邮件`, `${item.total_count} matching messages`)}
                  className={`shrink-0 text-[10px] px-1.5 py-[1px] rounded-full font-semibold tabular-nums ${
                    selected
                      ? 'bg-tg-accent/18 text-tg-accent-ink dark:bg-tg-accent/35 dark:text-[#d6eaff]'
                      : 'bg-amber-500/14 text-amber-800 dark:bg-amber-400/18 dark:text-amber-200'
                  }`}
                >
                  {tr(`命中 ${item.total_count}`, `${item.total_count} hit`)}
                </span>
              )}
              {!isSearching && groupSortMode === 'volume' && (
                <span
                  title={tr(`历史往来邮件共 ${item.total_count} 封`, `${item.total_count} total messages`)}
                  className="shrink-0 text-[10px] px-1.5 py-[1px] rounded-full font-semibold tabular-nums bg-black/[0.06] dark:bg-white/[0.1] text-[#6e6e73] dark:text-tg-muted"
                >
                  {tr(`${item.total_count} 封`, `${item.total_count} msgs`)}
                </span>
              )}

              {accountsCount > 1 && accountScopeId === 0 && (item.account_count || 0) > 1 && (
                <span
                  title={tr(
                    `此发件人横跨你的 ${item.account_count} 个收件邮箱 · 最近收件: ${item.last_account_email}`,
                    `Across ${item.account_count} of your mailboxes · Latest: ${item.last_account_email}`
                  )}
                  className="shrink-0 text-[10px] px-1.5 py-[1px] rounded font-medium tabular-nums bg-tg-accent/10 dark:bg-white/[0.12] text-tg-accent-ink dark:text-tg-accent-soft"
                >
                  {tr(`跨 ${item.account_count} 邮箱`, `${item.account_count} boxes`)}
                </span>
              )}

              {item.unread_count > 0 ? (
                <span
                  className={`shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full text-[11px] font-semibold flex items-center justify-center tabular-nums ${
                    isPeopleUnread
                      ? 'bg-tg-accent text-white'
                      : 'bg-black/26 text-white dark:bg-white/24 dark:text-tg-text'
                  }`}
                >
                  {item.unread_count > 99 ? '99+' : item.unread_count}
                </span>
              ) : (
                !isSearching &&
                accountsCount > 1 &&
                accountScopeId === 0 &&
                (item.account_count || 0) <= 1 && (
                  <span
                    data-allhub-sender-account={item.last_account_email}
                    title={tr(`关联收件邮箱: ${item.last_account_email}`, `Received by: ${item.last_account_email}`)}
                    className={`shrink-0 inline-flex items-center text-[10px] px-1.5 py-[1px] rounded max-w-[152px] min-w-0 overflow-hidden ${
                      selected
                        ? 'bg-[#1273de]/12 text-[#2d4a66] dark:bg-white/[0.14] dark:text-[#d2e3f5]'
                        : 'bg-black/[0.05] text-[#6e6e73] dark:bg-white/[0.08] dark:text-[#a1a1aa]'
                    }`}
                  >
                    <CompactAccountLabelText label={compactAccountLabel} />
                  </span>
                )
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}, (prev, next) =>
  prev.item === next.item &&
  prev.selected === next.selected &&
  prev.isSwiped === next.isSwiped &&
  prev.primaryFolder === next.primaryFolder &&
  prev.groupSortMode === next.groupSortMode &&
  prev.accounts === next.accounts &&
  prev.accountsCount === next.accountsCount &&
  prev.accountScopeId === next.accountScopeId &&
  prev.onSelectChat === next.onSelectChat &&
  prev.onPrefetchChat === next.onPrefetchChat &&
  prev.onSwipeChange === next.onSwipeChange &&
  prev.onOpenContextMenu === next.onOpenContextMenu &&
  prev.onMarkSenderRead === next.onMarkSenderRead &&
  prev.onPrefAction === next.onPrefAction &&
  prev.selectionMode === next.selectionMode &&
  prev.checked === next.checked &&
  prev.onToggleSelect === next.onToggleSelect &&
  prev.highlightTerms === next.highlightTerms &&
  prev.isSearching === next.isSearching
);

interface TelegramChannelRowProps {
  channel: ChannelThread;
  rawAccount?: Account;
  selected: boolean;
  collapsed?: boolean;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onPrefetchChat?: (chat: ActiveChatTarget) => void;
  onSyncAccount: (id: number) => void;
  onFullSyncAccount?: (id: number) => void;
  onEditAccount: (acc: Account) => void;
}

export const TelegramChannelRow: React.FC<TelegramChannelRowProps> = React.memo(({
  channel: ch, rawAccount, selected, onSelectChat, onPrefetchChat, onSyncAccount,
  onFullSyncAccount, onEditAccount,
}) => {
  const { tr } = useI18n();
  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (hoverPrefetchTimerRef.current) {
        clearTimeout(hoverPrefetchTimerRef.current);
      }
    };
  }, []);
  const title = ch.display_name || ch.email;
  const isOfficialChannel = isOfficialFeedbackEmail(ch.email);
  const grad = getAvatarGradient(ch.email);
  const initials = getAvatarInitials(title, ch.email);

  const progressPct =
    rawAccount?.sync_total && rawAccount.sync_total > 0
      ? Math.min(100, Math.max(6, Math.round(((rawAccount.sync_synced || 0) / rawAccount.sync_total) * 100)))
      : 15;

  const dockChannelBadge =
    ch.unread_count > 0
      ? tr(`${ch.unread_count} 未读`, `${ch.unread_count} unread`)
      : ch.status === 'listening'
      ? tr('实时监听', 'Live')
      : ch.status === 'error'
      ? tr('连接异常', 'Error')
      : '';
  const dockChannelSub =
    cleanPreviewText(ch.last_subject) ||
    cleanPreviewText(ch.last_snippet) ||
    ch.email;

  return (
    <div
      data-dock-slot="1"
      data-dock-title={title}
      data-dock-badge={dockChannelBadge || undefined}
      data-dock-sub={dockChannelSub || undefined}
    >
      <div
        data-dock-item="1"
        data-tg-selected={selected ? '1' : undefined}
        onPointerDown={(e) => {
          if (e.button === 0 && !selected) {
            onPrefetchChat?.({ kind: 'channel', accountId: ch.account_id });
          }
        }}
        onMouseEnter={() => {
          if (selected || !onPrefetchChat) return;
          if (hoverPrefetchTimerRef.current) {
            clearTimeout(hoverPrefetchTimerRef.current);
          }
          hoverPrefetchTimerRef.current = setTimeout(() => {
            hoverPrefetchTimerRef.current = null;
            onPrefetchChat({ kind: 'channel', accountId: ch.account_id });
          }, 65);
        }}
        onMouseLeave={() => {
          if (hoverPrefetchTimerRef.current) {
            clearTimeout(hoverPrefetchTimerRef.current);
            hoverPrefetchTimerRef.current = null;
          }
        }}
        onClick={() => onSelectChat({ kind: 'channel', accountId: ch.account_id })}
        onContextMenu={(e) => {
          if (!rawAccount) return;
          e.preventDefault();
          e.stopPropagation();
          onEditAccount(rawAccount);
        }}
        title={tr('点击打开频道 · 右键查看邮箱详情与配置', 'Open channel · Right-click for mailbox details')}
        className="tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer"
      >
      <div className="relative shrink-0">
        {isOfficialChannel ? (
          <SenderAvatar
            address={ch.email}
            name="MailLite"
            sizeClass="w-10.5 h-10.5 shadow-2xs"
            roundedClass="rounded-full"
          />
        ) : (
          <div className={`w-10.5 h-10.5 rounded-full bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-[13px] shadow-2xs`}>
            {initials}
          </div>
        )}
        <span
          title={ch.status === 'listening' ? tr('IMAP IDLE 实时监听中', 'IMAP IDLE live listening') : ch.last_error || ch.status}
          className={`absolute right-0 bottom-0 w-3 h-3 rounded-full border-2 border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] ${
            ch.status === 'listening'
              ? 'bg-emerald-500'
              : ch.status === 'syncing' || ch.status === 'connecting'
              ? 'bg-tg-accent animate-pulse'
              : ch.status === 'error'
              ? 'bg-rose-500'
              : 'bg-neutral-400'
          }`}
        />
        {ch.unread_count > 0 && (
          <span
            aria-hidden="true"
            className="tg-row-rail-badge pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-tg-accent text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] shadow-2xs"
          >
            {ch.unread_count > 99 ? '99+' : ch.unread_count}
          </span>
        )}
      </div>

      <div className="tg-row-detail-col min-w-0 flex-1">
        <div className="relative flex items-center justify-between gap-2">
          <div data-allhub-channel-email={ch.email} className="flex items-center gap-1.5 min-w-0">
            <Radio className="w-3.5 h-3.5 shrink-0 text-tg-accent dark:text-tg-accent-soft" />
            <span className="text-[13.5px] font-semibold truncate text-[#1d1d1f] dark:text-tg-text">
              {title}
            </span>
          </div>

          <span
            className={`${
              ch.status === 'error' && ch.last_error ? '' : 'tg-chat-row-time'
            } shrink-0 text-[11px] tabular-nums ${
              ch.unread_count > 0
                ? 'text-tg-accent dark:text-tg-accent-soft font-semibold'
                : 'text-[#86868b] dark:text-tg-subtle'
            }`}
          >
            {formatTGChatListTime(ch.last_received_at)}
          </span>

          {!(ch.status === 'error' && ch.last_error) && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="tg-chat-row-actions flex items-center gap-0.5 pl-4 absolute right-0 top-1/2 -translate-y-1/2 z-10"
            >
              {onFullSyncAccount && rawAccount && rawAccount.enabled && !rawAccount.syncing_full && !rawAccount.sync_queued && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onFullSyncAccount(ch.account_id);
                  }}
                  title={
                    rawAccount.full_sync_done
                      ? tr('重新扫描并补齐全部历史邮件', 'Re-scan & backfill all historical emails')
                      : tr('一键拉取此频道全部历史邮件', 'Pull all historical emails for this channel')
                  }
                  className="p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-tg-accent dark:text-tg-muted dark:hover:text-tg-accent-soft cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSyncAccount(ch.account_id);
                }}
                title={tr('同步此邮箱频道', 'Sync this mailbox channel')}
                className="p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${ch.status === 'syncing' ? 'animate-spin text-tg-accent' : ''}`} />
              </button>
              {rawAccount && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onEditAccount(rawAccount);
                  }}
                  title={tr('查看邮箱详情与配置', 'View mailbox details & settings')}
                  className="p-1 rounded hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] dark:text-tg-muted cursor-pointer"
                >
                  <SlidersHorizontal className="w-3 h-3" />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="mt-0.5 flex items-center justify-between gap-2">
          {rawAccount?.syncing_full ? (
            <div className="min-w-0 flex-1 space-y-1 py-0.5">
              <div className="text-xs truncate font-medium text-tg-accent dark:text-tg-accent-soft">
                {tr(
                  `正在按批回填历史邮件 · ${rawAccount.sync_synced || 0} / ${rawAccount.sync_total || '?'}`,
                  `Backfilling history · ${rawAccount.sync_synced || 0} / ${rawAccount.sync_total || '?'}`
                )}
              </div>
              <div className="w-full h-1 rounded-full overflow-hidden bg-black/[0.08] dark:bg-white/[0.12]">
                <div
                  className="h-full rounded-full transition-all duration-300 bg-tg-accent dark:bg-tg-accent-soft"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            </div>
          ) : rawAccount?.sync_queued ? (
            <div className="text-xs truncate font-medium text-[#6e6e73] dark:text-tg-muted">
              {tr('排队等待全量回填 · 实时收信正常', 'Queued for history backfill · Live sync active')}
            </div>
          ) : ch.status === 'error' && ch.last_error ? (() => {
            const parsedErr = parseAccountConnectionError(ch.last_error);
            return (
              <div className="min-w-0 flex-1 space-y-1.5 py-0.5">
                <div
                  title={ch.last_error}
                  className="text-xs leading-snug flex items-start gap-1 text-rose-500 dark:text-rose-400"
                >
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span className={selected ? 'whitespace-normal break-words' : 'line-clamp-2 break-words'}>
                    {parsedErr.summary}
                  </span>
                </div>
                {rawAccount && (
                  <div className="flex flex-wrap items-center gap-1.5 pl-4.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditAccount(rawAccount);
                      }}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-[10.5px] font-semibold whitespace-nowrap shrink-0 shadow-2xs cursor-pointer transition-colors"
                    >
                      {parsedErr.kind === 'auth' ? (
                        <KeyRound className="w-2.5 h-2.5 shrink-0" />
                      ) : (
                        <SlidersHorizontal className="w-2.5 h-2.5 shrink-0" />
                      )}
                      <span>
                        {parsedErr.kind === 'auth'
                          ? tr('重新认证', 'Re-auth')
                          : tr('查看并修复', 'Fix')}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSyncAccount(ch.account_id);
                      }}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-black/[0.06] hover:bg-black/[0.1] dark:bg-white/[0.09] dark:hover:bg-white/[0.16] text-[#3a3a3c] dark:text-tg-text text-[10.5px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors"
                    >
                      <RefreshCw className="w-2.5 h-2.5 shrink-0" />
                      <span>{tr('重试', 'Retry')}</span>
                    </button>
                  </div>
                )}
              </div>
            );
          })() : ch.last_message_id > 0 ? (
            <div className="text-[12.5px] truncate text-[#86868b] dark:text-tg-subtle">
              {ch.last_otp_code && (
                <span
                  data-privacy="otp"
                  className="font-mono font-semibold mr-1 tabular-nums text-emerald-600 dark:text-emerald-400"
                >
                  [{ch.last_otp_code}]
                </span>
              )}
              <span
                data-privacy="identity"
                className="text-[#3a3a3c] dark:text-[#d1d1d6] font-medium"
              >
                {ch.last_direction === 'outbound' ? tr('↑ ', '↑ ') : `${ch.last_from_name || ch.last_from_address}: `}
              </span>
              <span data-privacy="content">
                {cleanPreviewText(ch.last_subject) || cleanPreviewText(ch.last_snippet)}
              </span>
            </div>
          ) : (
            <div className="text-xs truncate text-[#8e8e93] dark:text-tg-faint">
              {ch.status === 'listening' ? tr('频道监听就绪 · 暂无邮件', 'Listening · No messages yet') : tr('暂无收件记录', 'No messages yet')}
            </div>
          )}

          {ch.unread_count > 0 && (
            <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-tg-accent text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
              {ch.unread_count > 99 ? '99+' : ch.unread_count}
            </span>
          )}
        </div>
      </div>
      </div>
    </div>
  );
}, (prev, next) =>
  prev.channel === next.channel &&
  prev.rawAccount === next.rawAccount &&
  prev.selected === next.selected &&
  prev.onSelectChat === next.onSelectChat &&
  prev.onPrefetchChat === next.onPrefetchChat &&
  prev.onSyncAccount === next.onSyncAccount &&
  prev.onFullSyncAccount === next.onFullSyncAccount &&
  prev.onEditAccount === next.onEditAccount
);

interface TelegramChatContextMenuProps {
  ctxMenu: ContextMenuState;
  customFolders: TGCustomFolder[];
  onClose: () => void;
  onPrefAction: (senderKey: string, action: TGPrefAction) => void;
  onEditFolder: (folder: TGCustomFolder) => void;
  onToggleFolderMembership: (folderId: number, senderKey: string) => void;
  onOpenCreateFolder: (initialSenderKey?: string) => void;
  onMarkSenderRead: (senderKey: string) => void;
  onEditSenderAlias?: (thread: SenderThread) => void;
  onSelectForBatch?: (thread: SenderThread) => void;
}

export const TelegramChatContextMenu: React.FC<TelegramChatContextMenuProps> = ({
  ctxMenu, customFolders, onClose, onPrefAction, onEditFolder,
  onToggleFolderMembership, onOpenCreateFolder, onMarkSenderRead,
  onEditSenderAlias, onSelectForBatch,
}) => {
  const { tr } = useI18n();
  const thread = ctxMenu.thread;

  const ctxResolvedScene = useMemo<TGSceneKey>(() => resolveThreadScene(thread), [thread]);
  const menuItemCls =
    'w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer';

  return (
    <div
      style={{ left: ctxMenu.x, top: ctxMenu.y }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-58 max-h-[82vh] overflow-y-auto p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in"
    >
      {onSelectForBatch && (
        <button
          type="button"
          onClick={() => {
            onSelectForBatch(thread);
            onClose();
          }}
          className={menuItemCls}
        >
          <CheckSquare className="w-3.5 h-3.5 text-tg-accent" />
          <span>{tr('多选此会话', 'Select chat')}</span>
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          onPrefAction(thread.sender_key, thread.is_pinned ? 'unpin' : 'pin');
          onClose();
        }}
        className={menuItemCls}
      >
        {thread.is_pinned ? (
          <>
            <PinOff className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
            <span>{tr('取消置顶', 'Unpin chat')}</span>
          </>
        ) : (
          <>
            <Pin className="w-3.5 h-3.5 text-tg-accent" />
            <span>{tr('置顶此对话', 'Pin chat')}</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => {
          onPrefAction(thread.sender_key, thread.is_muted ? 'unmute' : 'mute');
          onClose();
        }}
        className={menuItemCls}
      >
        {thread.is_muted ? (
          <>
            <Bell className="w-3.5 h-3.5 text-emerald-500" />
            <span>{tr('开启新信通知', 'Unmute notifications')}</span>
          </>
        ) : (
          <>
            <BellOff className="w-3.5 h-3.5 text-amber-500" />
            <span>{tr('静音免打扰', 'Mute notifications')}</span>
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => {
          onPrefAction(thread.sender_key, thread.is_archived ? 'unarchive' : 'archive');
          onClose();
        }}
        className={menuItemCls}
      >
        {thread.is_archived ? (
          <>
            <ArchiveRestore className="w-3.5 h-3.5 text-tg-accent" />
            <span>{tr('移出归档夹', 'Unarchive chat')}</span>
          </>
        ) : (
          <>
            <Archive className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
            <span>{tr('归档折叠会话', 'Archive chat')}</span>
          </>
        )}
      </button>

      {onEditSenderAlias &&
        !isOfficialFeedbackEmail(thread.sender_address || thread.sender_key) && (
          <button
            type="button"
            onClick={() => {
              onEditSenderAlias(thread);
              onClose();
            }}
            className={menuItemCls}
          >
            <Pencil className="w-3.5 h-3.5 text-tg-accent" />
            <span>
              {thread.custom_name
                ? tr('修改备注名', 'Edit Alias')
                : tr('设置备注名', 'Set Alias')}
            </span>
          </button>
        )}

      {!isOfficialFeedbackEmail(thread.sender_address || thread.sender_key) && (
        <button
          type="button"
          onClick={() => {
            onPrefAction(
              thread.sender_key,
              thread.is_blocked ? 'unblock' : 'block'
            );
            onClose();
          }}
          className={
            thread.is_blocked
              ? 'w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 cursor-pointer'
              : 'w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 cursor-pointer'
          }
        >
          {thread.is_blocked ? (
            <>
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{tr('取消屏蔽发件人', 'Unblock sender')}</span>
            </>
          ) : (
            <>
              <Ban className="w-3.5 h-3.5" />
              <span>{tr('屏蔽发件人', 'Block sender')}</span>
            </>
          )}
        </button>
      )}

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
      <div className="px-2.5 py-1 text-[10.5px] font-semibold text-[#8e8e93]">
        {tr('会话文件夹归属', 'Chat Folders')}
      </div>

      {customFolders.map((cf) => {
        const skNorm = thread.sender_key.trim().toLowerCase();
        const explicitMember = (cf.sender_keys || []).includes(skNorm);
        const viaAutoRule = !explicitMember && (thread.folder_ids || []).includes(cf.id);
        const active = explicitMember || viaAutoRule;
        const st = getFolderColorStyles(cf.color);
        return (
          <button
            key={cf.id}
            type="button"
            onClick={() => {
              if (viaAutoRule) onEditFolder(cf);
              else onToggleFolderMembership(cf.id, thread.sender_key);
              onClose();
            }}
            className="w-full px-3 py-1.5 rounded-xl flex items-center justify-between gap-2 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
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
        onClick={() => {
          const sk = thread.sender_key;
          onClose();
          onOpenCreateFolder(sk);
        }}
        className="w-full px-3 py-1.5 rounded-xl flex items-center gap-2 text-tg-accent-ink dark:text-tg-accent-soft hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer"
      >
        <FolderPlus className="w-3.5 h-3.5 shrink-0" />
        <span>{tr('+ 新建文件夹并归入', '+ New folder with contact')}</span>
      </button>

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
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

      {thread.unread_count > 0 && (
        <>
          <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
          <button
            type="button"
            onClick={() => {
              onMarkSenderRead(thread.sender_key);
              onClose();
            }}
            className={menuItemCls}
          >
            <CheckCheck className="w-3.5 h-3.5 text-tg-accent" />
            <span>{tr('标为全部已读', 'Mark all as read')}</span>
          </button>
        </>
      )}
    </div>
  );
};

interface TelegramOTPBotRowProps {
  otpBot: OTPBotSummary;
  selected: boolean;
  isPinned: boolean;
  groupSortMode: TGListGroupSortMode;
  accountsCount: number;
  accountScopeId: number;
  desktopCollapsed?: boolean;
  selectionMode?: boolean;
  onSelectChat: (chat: ActiveChatTarget) => void;
  onPrefetchChat?: (chat: ActiveChatTarget) => void;
  onTogglePinned?: () => void;
  onOpenContextMenu?: (e: React.MouseEvent) => void;
}

export const TelegramOTPBotRow: React.FC<TelegramOTPBotRowProps> = React.memo(({
  otpBot,
  selected,
  isPinned,
  groupSortMode,
  accountsCount,
  accountScopeId,
  desktopCollapsed = false,
  selectionMode = false,
  onSelectChat,
  onPrefetchChat,
  onTogglePinned,
  onOpenContextMenu,
}) => {
  const { tr } = useI18n();
  const [copiedCode, setCopiedCode] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverPrefetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (hoverPrefetchTimerRef.current) clearTimeout(hoverPrefetchTimerRef.current);
    };
  }, []);

  const botName = tr('验证码速递 Bot', 'OTP Express Bot');
  const timeStr = formatTGChatListTime(otpBot.last_received_at);
  const previewSubject = cleanPreviewText(otpBot.last_subject);
  const previewCore = previewSubject
    ? otpBot.last_sender_name
      ? `${otpBot.last_sender_name} · ${previewSubject}`
      : previewSubject
    : otpBot.last_sender_name ||
      tr('跨邮箱实时聚合一次性验证码', 'Real-time OTP codes across mailboxes');
  const dockBadgeLabel =
    otpBot.unread_count > 0
      ? tr(`${otpBot.unread_count} 未读`, `${otpBot.unread_count} unread`)
      : otpBot.last_otp_code
      ? `[${otpBot.last_otp_code}]`
      : 'BOT';
  const dockSubLabel = timeStr ? `${previewCore} · ${timeStr}` : previewCore;
  const hoverBtnCls =
    'hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white';

  const handleQuickCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!otpBot.last_otp_code) return;
    await copyText(otpBot.last_otp_code);
    setCopiedCode(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div
      data-dock-slot={!desktopCollapsed ? '1' : undefined}
      data-dock-title={botName}
      data-dock-badge={dockBadgeLabel || undefined}
      data-dock-sub={dockSubLabel || undefined}
      data-pinned-outer={isPinned ? '1' : undefined}
      data-tg-otp-bot-row="1"
      className="tg-otp-list-row-wrap"
    >
      <div className="tg-otp-list-row-inner">
        <div className="tg-sender-row-outer relative rounded-[10px]">
          <div
            data-dock-item={!desktopCollapsed ? '1' : undefined}
            data-tg-selected={selected ? '1' : undefined}
            data-tg-pinned={isPinned ? '1' : undefined}
            onContextMenu={(e) => onOpenContextMenu?.(e)}
            onPointerDown={(e) => {
              if (e.button === 0 && !selected) {
                onPrefetchChat?.({ kind: 'otp_bot' });
              }
            }}
            onMouseEnter={() => {
              if (selected || !onPrefetchChat) return;
              if (hoverPrefetchTimerRef.current) {
                clearTimeout(hoverPrefetchTimerRef.current);
              }
              hoverPrefetchTimerRef.current = setTimeout(() => {
                hoverPrefetchTimerRef.current = null;
                onPrefetchChat({ kind: 'otp_bot' });
              }, 65);
            }}
            onMouseLeave={() => {
              if (hoverPrefetchTimerRef.current) {
                clearTimeout(hoverPrefetchTimerRef.current);
                hoverPrefetchTimerRef.current = null;
              }
            }}
            onClick={() => onSelectChat({ kind: 'otp_bot' })}
            className="tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer"
          >
            {/* 翠绿钥匙圆头像 */}
            <div className="relative shrink-0">
              <div className="w-10.5 h-10.5 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-2xs shrink-0">
                <KeyRound className="w-4.5 h-4.5" />
              </div>
              {isPinned && otpBot.unread_count === 0 && (
                <span
                  aria-hidden="true"
                  className="tg-row-rail-pin pointer-events-none absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-white dark:bg-tg-elevated border border-black/[0.08] dark:border-white/[0.12] text-[#86868b] dark:text-tg-muted flex items-center justify-center shadow-2xs"
                >
                  <Pin className="w-2 h-2 rotate-45" />
                </span>
              )}
              {otpBot.unread_count > 0 && (
                <span
                  aria-hidden="true"
                  className="tg-row-rail-badge pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] shadow-2xs"
                >
                  {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                </span>
              )}
            </div>

            <div className="tg-row-detail-col min-w-0 flex-1 overflow-hidden">
              {/* 第一行：Bot 名称 + BOT 标识 + 时间 / 悬停快捷操作 */}
              <div className="relative flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 min-w-0">
                  <span
                    className={`text-[13.5px] truncate text-[#1d1d1f] dark:text-tg-text ${
                      otpBot.unread_count > 0 ? 'font-bold' : 'font-semibold'
                    }`}
                  >
                    {botName}
                  </span>
                  <span className="shrink-0 px-1.5 py-[0.5px] rounded-[4px] bg-emerald-500/14 text-emerald-700 dark:bg-emerald-500/24 dark:text-emerald-300 text-[9.5px] font-bold tracking-wider uppercase">
                    BOT
                  </span>
                </div>

                <div className="tg-chat-row-time flex items-center gap-1 shrink-0">
                  {isPinned && (
                    <Pin className="w-3 h-3 rotate-45 text-tg-accent/85 dark:text-tg-accent-soft/90" />
                  )}
                  {timeStr && (
                    <span
                      className={`text-[11px] tabular-nums ${
                        otpBot.unread_count > 0
                          ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                          : 'text-[#86868b] dark:text-tg-subtle'
                      }`}
                    >
                      {timeStr}
                    </span>
                  )}
                </div>

                <div
                  onClick={(e) => e.stopPropagation()}
                  className={`${
                    selectionMode ? 'hidden' : 'hidden md:flex'
                  } tg-chat-row-actions items-center gap-0.5 pl-4 absolute right-0 top-1/2 -translate-y-1/2 z-10`}
                >
                  {otpBot.last_otp_code && (
                    <button
                      type="button"
                      onClick={(e) => void handleQuickCopy(e)}
                      title={tr(
                        `一键复制最新验证码 ${otpBot.last_otp_code}`,
                        `Copy latest OTP ${otpBot.last_otp_code}`
                      )}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${
                        copiedCode
                          ? 'bg-emerald-600 text-white'
                          : 'hover:bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {copiedCode ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  {onTogglePinned && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePinned();
                      }}
                      title={
                        isPinned
                          ? tr('取消置顶（回到普通联系人栏）', 'Unpin (return to regular list)')
                          : tr('置顶到置顶对话框', 'Pin to pinned dialogs')
                      }
                      className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
                    >
                      {isPinned ? (
                        <PinOff className="w-3.5 h-3.5" />
                      ) : (
                        <Pin className="w-3.5 h-3.5" />
                      )}
                    </button>
                  )}

                  {onOpenContextMenu && (
                    <button
                      type="button"
                      onClick={(e) => onOpenContextMenu(e)}
                      title={tr('更多选项', 'More options')}
                      className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
                    >
                      <MoreVertical className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* 第二行：最新验证码摘要 + 未读 / 频次 / 关联邮箱 */}
              <div className="mt-0.5 flex items-center justify-between gap-2">
                <div
                  className={`text-[12.5px] truncate flex items-center gap-1 min-w-0 ${
                    otpBot.unread_count > 0
                      ? 'text-[#3a3a3c] dark:text-[#d1d1d6]'
                      : 'text-[#86868b] dark:text-tg-subtle'
                  }`}
                >
                  {otpBot.last_otp_code && (
                    <span
                      data-privacy="otp"
                      className="font-mono font-semibold shrink-0 tabular-nums text-emerald-600 dark:text-emerald-400"
                    >
                      [{otpBot.last_otp_code}]
                    </span>
                  )}
                  {!otpBot.last_otp_code && otpBot.last_verify_url && (
                    <Link2 className="w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                  <span data-privacy="content" className="truncate">
                    {previewCore}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {groupSortMode === 'volume' && otpBot.total_count > 0 && (
                    <span
                      title={tr(
                        `累计聚合验证码 ${otpBot.total_count} 条`,
                        `${otpBot.total_count} OTP messages`
                      )}
                      className="shrink-0 text-[10px] px-1.5 py-[1px] rounded-full font-semibold tabular-nums bg-black/[0.06] dark:bg-white/[0.1] text-[#6e6e73] dark:text-tg-muted"
                    >
                      {tr(`${otpBot.total_count} 条`, `${otpBot.total_count}`)}
                    </span>
                  )}

                  {otpBot.unread_count > 0 ? (
                    <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-emerald-600 text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                      {otpBot.unread_count > 99 ? '99+' : otpBot.unread_count}
                    </span>
                  ) : (
                    accountsCount > 1 &&
                    accountScopeId === 0 &&
                    otpBot.last_account && (
                      <span
                        data-privacy="identity"
                        title={tr(
                          `最近收码邮箱: ${otpBot.last_account}`,
                          `Latest OTP mailbox: ${otpBot.last_account}`
                        )}
                        className="shrink-0 inline-flex items-center text-[10px] px-1.5 py-[1px] rounded max-w-[132px] min-w-0 overflow-hidden bg-black/[0.05] dark:bg-white/[0.07] text-[#86868b] dark:text-tg-faint truncate"
                      >
                        {otpBot.last_account}
                      </span>
                    )
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

interface TelegramOTPBotContextMenuProps {
  ctxMenu: OTPBotContextMenuState;
  otpBot: OTPBotSummary;
  isPinned: boolean;
  onClose: () => void;
  onTogglePinned: () => void;
  onSelectOTPBot: () => void;
}

export const TelegramOTPBotContextMenu: React.FC<TelegramOTPBotContextMenuProps> = ({
  ctxMenu,
  otpBot,
  isPinned,
  onClose,
  onTogglePinned,
  onSelectOTPBot,
}) => {
  const { tr } = useI18n();
  const menuItemCls =
    'w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer';

  return (
    <div
      style={{ left: ctxMenu.x, top: ctxMenu.y }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-56 p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in"
    >
      <button
        type="button"
        onClick={() => {
          onTogglePinned();
          onClose();
        }}
        className={menuItemCls}
      >
        {isPinned ? (
          <>
            <PinOff className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
            <span>{tr('取消置顶（回普通栏）', 'Unpin from pinned dock')}</span>
          </>
        ) : (
          <>
            <Pin className="w-3.5 h-3.5 text-tg-accent" />
            <span>{tr('置顶到置顶对话框', 'Pin to pinned dialogs')}</span>
          </>
        )}
      </button>

      {otpBot.last_otp_code && (
        <button
          type="button"
          onClick={() => {
            void copyText(otpBot.last_otp_code);
            onClose();
          }}
          className={menuItemCls}
        >
          <Copy className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
          <span className="truncate">
            {tr('复制最新验证码 ', 'Copy OTP ')}
            <span data-privacy="otp">{otpBot.last_otp_code}</span>
          </span>
        </button>
      )}

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
      <button
        type="button"
        onClick={() => {
          onSelectOTPBot();
          onClose();
        }}
        className={menuItemCls}
      >
        <KeyRound className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
        <span>{tr('打开验证码速递 Bot', 'Open OTP Express Bot')}</span>
      </button>
    </div>
  );
};


export interface ActionBotCountsSummary {
  tasks_open?: number;
  upcoming_events?: number;
  upcoming_meetings?: number;
  snoozed?: number;
}

export interface ActionBotContextMenuState {
  x: number;
  y: number;
}

interface TelegramActionBotRowProps {
  selected: boolean;
  isPinned: boolean;
  counts?: ActionBotCountsSummary;
  selectionMode?: boolean;
  onSelectChat: (chat: TelegramActiveChatTarget) => void;
  onPrefetchChat?: (chat: TelegramActiveChatTarget) => void;
  onTogglePinned?: () => void;
  onOpenContextMenu?: (e: React.MouseEvent) => void;
}

export const TelegramActionBotRow: React.FC<TelegramActionBotRowProps> = React.memo(({
  selected,
  isPinned,
  counts,
  selectionMode = false,
  onSelectChat,
  onPrefetchChat,
  onTogglePinned,
  onOpenContextMenu,
}) => {
  const { tr } = useI18n();
  const totalTasks = counts?.tasks_open ?? 0;
  const totalEvents = Math.max(
    counts?.upcoming_events ?? 0,
    counts?.upcoming_meetings ?? 0
  );
  const totalSnoozed = counts?.snoozed ?? 0;
  const totalPending = totalTasks + totalEvents + totalSnoozed;
  const botName = tr('行动助手', 'Action Assistant');
  const hoverBtnCls =
    'hover:bg-black/[0.08] dark:hover:bg-white/[0.12] text-[#6e6e73] hover:text-[#1d1d1f] dark:text-tg-muted dark:hover:text-white';
  const dockBadgeLabel =
    totalPending > 0 ? tr(`${totalPending} 项待办`, `${totalPending} actions`) : 'BOT';
  const dockSubLabel = tr(
    `待办 ${totalTasks} · 日程 ${totalEvents} · 稍后 ${totalSnoozed}`,
    `${totalTasks} tasks · ${totalEvents} events · ${totalSnoozed} snoozed`
  );

  return (
    <div
      data-dock-slot="1"
      data-dock-title={botName}
      data-dock-badge={dockBadgeLabel}
      data-dock-sub={dockSubLabel}
      data-pinned-outer={isPinned ? '1' : undefined}
      data-tg-action-bot-row="1"
      className="tg-sender-row-outer relative rounded-[10px]"
    >
      <div
        data-dock-item="1"
        data-tg-selected={selected ? '1' : undefined}
        data-tg-pinned={isPinned ? '1' : undefined}
        onContextMenu={(e) => onOpenContextMenu?.(e)}
        onPointerDown={(e) => {
          if (e.button === 0 && !selected) {
            onPrefetchChat?.({ kind: 'action_bot' });
          }
        }}
        onClick={() => onSelectChat({ kind: 'action_bot' })}
        className="tg-chat-row flex items-center gap-2.5 px-2.5 py-2 rounded-[10px] cursor-pointer"
      >
        <div className="relative shrink-0">
          <div className="w-10.5 h-10.5 rounded-full bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center text-white shadow-2xs shrink-0">
            <ListTodo className="w-4.5 h-4.5" />
          </div>
          {isPinned && totalPending === 0 && (
            <span
              aria-hidden="true"
              className="tg-row-rail-pin pointer-events-none absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-white dark:bg-tg-elevated border border-black/[0.08] dark:border-white/[0.12] text-[#86868b] dark:text-tg-muted flex items-center justify-center shadow-2xs"
            >
              <Pin className="w-2 h-2 rotate-45" />
            </span>
          )}
          {totalPending > 0 && (
            <span
              aria-hidden="true"
              className="tg-row-rail-badge pointer-events-none absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-sky-600 text-white text-[10px] font-bold flex items-center justify-center tabular-nums border-[1.5px] border-[var(--tg-badge-ring-bg,var(--tg-row-bg))] shadow-2xs"
            >
              {totalPending > 99 ? '99+' : totalPending}
            </span>
          )}
        </div>

        <div className="tg-row-detail-col min-w-0 flex-1 overflow-hidden">
          <div className="relative flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 min-w-0">
              <span className="text-[13.5px] truncate font-semibold text-[#1d1d1f] dark:text-tg-text">
                {botName}
              </span>
              <span className="shrink-0 px-1.5 py-[0.5px] rounded-[4px] bg-sky-500/14 text-sky-700 dark:bg-sky-500/24 dark:text-sky-300 text-[9.5px] font-bold tracking-wider uppercase">
                BOT
              </span>
            </div>

            <div className="tg-chat-row-time flex items-center gap-1 shrink-0">
              {isPinned && (
                <Pin className="w-3 h-3 rotate-45 text-tg-accent/85 dark:text-tg-accent-soft/90" />
              )}
            </div>

            <div
              onClick={(e) => e.stopPropagation()}
              className={`${
                selectionMode ? 'hidden' : 'hidden md:flex'
              } tg-chat-row-actions items-center gap-0.5 pl-4 absolute right-0 top-1/2 -translate-y-1/2 z-10`}
            >
              {onTogglePinned && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTogglePinned();
                  }}
                  title={
                    isPinned
                      ? tr('取消置顶（回普通栏）', 'Unpin (return to regular list)')
                      : tr('置顶到置顶对话框', 'Pin to pinned dialogs')
                  }
                  className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
                >
                  {isPinned ? (
                    <PinOff className="w-3.5 h-3.5" />
                  ) : (
                    <Pin className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              {onOpenContextMenu && (
                <button
                  type="button"
                  onClick={(e) => onOpenContextMenu(e)}
                  title={tr('更多选项', 'More options')}
                  className={`p-1 rounded-md transition-colors cursor-pointer ${hoverBtnCls}`}
                >
                  <MoreVertical className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-0.5 flex items-center justify-between gap-2">
            <div className="text-[12.5px] truncate flex items-center gap-1 min-w-0 text-[#86868b] dark:text-tg-subtle">
              <span className="tabular-nums truncate">{dockSubLabel}</span>
            </div>
            {totalPending > 0 && (
              <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-sky-600 text-white text-[11px] font-semibold flex items-center justify-center tabular-nums">
                {totalPending > 99 ? '99+' : totalPending}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

interface TelegramActionBotContextMenuProps {
  ctxMenu: ActionBotContextMenuState;
  isPinned: boolean;
  onClose: () => void;
  onTogglePinned: () => void;
  onSelectActionBot: () => void;
}

export const TelegramActionBotContextMenu: React.FC<TelegramActionBotContextMenuProps> = ({
  ctxMenu,
  isPinned,
  onClose,
  onTogglePinned,
  onSelectActionBot,
}) => {
  const { tr } = useI18n();
  const menuItemCls =
    'w-full px-3 py-1.5 rounded-xl flex items-center gap-2.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.09] cursor-pointer';

  return (
    <div
      style={{ left: ctxMenu.x, top: ctxMenu.y }}
      onClick={(e) => e.stopPropagation()}
      className="fixed z-50 w-56 p-1.5 rounded-2xl tg-mac-menu text-xs text-[#1d1d1f] dark:text-tg-text tg-pop-in"
    >
      <button
        type="button"
        onClick={() => {
          onTogglePinned();
          onClose();
        }}
        className={menuItemCls}
      >
        {isPinned ? (
          <>
            <PinOff className="w-3.5 h-3.5 text-[#6e6e73] dark:text-tg-muted" />
            <span>{tr('取消置顶（回普通栏）', 'Unpin from pinned dock')}</span>
          </>
        ) : (
          <>
            <Pin className="w-3.5 h-3.5 text-tg-accent" />
            <span>{tr('置顶到置顶对话框', 'Pin to pinned dialogs')}</span>
          </>
        )}
      </button>

      <div className="my-1 border-t border-black/[0.07] dark:border-white/[0.09]" />
      <button
        type="button"
        onClick={() => {
          onSelectActionBot();
          onClose();
        }}
        className={menuItemCls}
      >
        <ListTodo className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
        <span>{tr('打开行动助手 Bot', 'Open Action Assistant Bot')}</span>
      </button>
    </div>
  );
};
