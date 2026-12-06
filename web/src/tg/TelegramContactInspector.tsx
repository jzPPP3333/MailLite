import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  Filter,
  FolderPlus,
  KeyRound,
  Link2,
  Mail,
  Paperclip,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  SquarePen,
  Users,
  X,
  Rss,
} from 'lucide-react';
import {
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
import { IS_LITE_EDITION } from '../edition';
import { useI18n } from '../i18n';
import type { ActiveChatTarget } from './TelegramChatList';
import { renderTGFolderIcon } from './TelegramFolderModal';
import {
  TG_SCENE_ORDER,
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
}

export const TelegramContactInspector: React.FC<
  TelegramContactInspectorProps
> = ({
  open,
  activeChat,
  currentSenderThread,
  customFolders = [],
  accounts,
  accountScopeId,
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
}) => {
  const { tr } = useI18n();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  // 统计当前会话消息在各收件箱中的分布情况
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
          name: m.account_name || accObj?.display_name || '',
          provider: m.account_provider || accObj?.provider || '',
          count: 1,
          unread: m.is_read ? 0 : 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.count - a.count);
  }, [messagesDesc, accounts]);

  if (!open || !activeChat) return null;

  const isOTPBot = activeChat.kind === 'otp_bot';
  const isChannel = activeChat.kind === 'channel';
  const channelAccount = isChannel
    ? accounts.find((a) => a.id === activeChat.accountId)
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
    avatarSeed = emailAddr || String(activeChat.accountId);
  } else {
    title =
      currentSenderThread?.sender_name ||
      activeChat.senderName ||
      messagesDesc.find(
        (m) => m.direction !== 'outbound' && m.from_name?.trim()
      )?.from_name ||
      activeChat.senderAddress ||
      activeChat.senderKey;
    emailAddr =
      activeChat.senderAddress ||
      (activeChat.senderKey.includes('@') ? activeChat.senderKey : '');
    avatarSeed = activeChat.senderKey;
    catOverride = currentSenderThread?.category_override || '';
    sceneOverride = currentSenderThread?.scene_override || '';
    resolvedCat =
      currentSenderThread?.category ||
      inferLocalSenderCategory(
        emailAddr,
        activeChat.senderKey,
        catOverride,
        currentSenderThread?.otp_count || 0,
        Boolean(currentSenderThread?.last_verify_url),
        currentSenderThread?.outbound_count || 0
      );
    resolvedScene =
      currentSenderThread?.scene ||
      inferLocalSenderScene(
        emailAddr,
        activeChat.senderKey,
        title,
        currentSenderThread?.last_subject,
        resolvedCat,
        sceneOverride,
        currentSenderThread?.otp_count || 0,
        Boolean(currentSenderThread?.last_verify_url)
      );
  }

  const grad = getAvatarGradient(avatarSeed);
  const initials = getAvatarInitials(title, avatarSeed);
  const unreadLoaded = messagesDesc.filter((m) => !m.is_read).length;

  const panelBody = (
    <aside
      aria-label={tr('会话详情透视栏', 'Conversation inspector')}
      className="w-[300px] sm:w-[310px] h-full bg-white dark:bg-tg-panel border-l border-slate-200/80 dark:border-tg-canvas flex flex-col shrink-0 select-none overflow-hidden safe-area-top"
    >
      {/* 抽屉顶栏 */}
      <div className="h-14 px-3.5 border-b border-slate-200/80 dark:border-tg-canvas flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-slate-700 dark:text-tg-text">
          {isOTPBot
            ? tr('Bot 聚合详情', 'Bot Info')
            : isChannel
            ? tr('频道邮箱信息', 'Channel Info')
            : tr('联系人信息', 'Contact Info')}
        </span>
        <button
          type="button"
          onClick={onClose}
          title={tr('收起侧栏 (Alt+I)', 'Close inspector (Alt+I)')}
          className="p-1.5 rounded-full text-slate-500 hover:bg-slate-100 dark:text-tg-muted dark:hover:bg-tg-hover transition-colors cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3.5 py-4 space-y-4 safe-area-bottom">
        {/* 身份卡片头 */}
        <div className="flex flex-col items-center text-center">
          {isOTPBot ? (
            <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-sm">
              <KeyRound className="w-7 h-7" />
            </div>
          ) : (
            <div
              className={`w-16 h-16 ${
                !isChannel && resolvedCat === 'feeds'
                  ? 'rounded-2xl'
                  : 'rounded-full'
              } bg-gradient-to-br ${grad} flex items-center justify-center text-white font-bold text-lg shadow-sm`}
            >
              {initials}
            </div>
          )}

          <div className="mt-2.5 text-sm font-bold text-slate-900 dark:text-white break-all px-2 leading-snug">
            {title}
          </div>

          {emailAddr && (
            <button
              type="button"
              onClick={() => triggerCopy(emailAddr, 'peer_email')}
              title={tr('点击复制邮箱地址', 'Click to copy email address')}
              className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] text-slate-500 hover:text-tg-accent-ink hover:bg-slate-100 dark:text-tg-muted dark:hover:text-tg-accent-soft dark:hover:bg-tg-hover transition-colors cursor-pointer max-w-full"
            >
              <span className="truncate">{emailAddr}</span>
              {copiedKey === 'peer_email' ? (
                <Check className="w-3 h-3 text-emerald-500 shrink-0" />
              ) : (
                <Copy className="w-3 h-3 opacity-70 shrink-0" />
              )}
            </button>
          )}

          <div className="mt-1.5 text-[11px] text-slate-400 dark:text-tg-faint tabular-nums">
            {tr(`共 ${total} 封邮件记录`, `${total} total messages`)}
            {mailboxBreakdown.length > 1 &&
              ` · ${tr(
                `横跨 ${mailboxBreakdown.length} 个收件箱`,
                `across ${mailboxBreakdown.length} mailboxes`
              )}`}
          </div>

          {/* 人物 / 通知订阅 分类切换胶囊（仅发件人会话展示） */}
          {activeChat.kind === 'sender' && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
              <div className="inline-flex p-0.5 rounded-full bg-slate-100 dark:bg-tg-canvas text-[11px]">
                <button
                  type="button"
                  onClick={() =>
                    onPrefAction(activeChat.senderKey, 'set_people')
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                    resolvedCat === 'people'
                      ? 'bg-tg-accent dark:bg-tg-selected text-white shadow-2xs'
                      : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Users className="w-3 h-3" />
                  <span>{tr('人物', 'People')}</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onPrefAction(activeChat.senderKey, 'set_feeds')
                  }
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium transition-colors cursor-pointer ${
                    resolvedCat === 'feeds'
                      ? 'bg-tg-accent dark:bg-tg-selected text-white shadow-2xs'
                      : 'text-slate-500 dark:text-tg-subtle hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Rss className="w-3 h-3" />
                  <span>{tr('通知与订阅', 'Feeds')}</span>
                </button>
              </div>

              {catOverride && (
                <button
                  type="button"
                  onClick={() =>
                    onPrefAction(activeChat.senderKey, 'clear_category')
                  }
                  title={tr('恢复自动分类规则', 'Reset to automatic category')}
                  className="p-1 rounded-full text-slate-400 hover:text-tg-accent hover:bg-slate-100 dark:text-tg-faint dark:hover:text-tg-accent-soft dark:hover:bg-tg-hover cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
            </div>
          )}

          {/* 5 大智能场景归类胶囊条（仅发件人会话展示） */}
          {activeChat.kind === 'sender' && (
            <div className="mt-2 flex flex-wrap items-center justify-center gap-1">
              {TG_SCENE_ORDER.map((sc) => {
                const active = resolvedScene === sc;
                return (
                  <button
                    key={sc}
                    type="button"
                    onClick={() =>
                      onPrefAction(
                        activeChat.senderKey,
                        `set_scene:${sc}` as TGPrefAction
                      )
                    }
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-tg-accent/15 text-tg-accent-ink dark:bg-tg-selected dark:text-white'
                        : 'bg-slate-100/80 hover:bg-slate-200/70 dark:bg-tg-canvas-deep dark:hover:bg-tg-surface text-slate-500 dark:text-tg-subtle'
                    }`}
                  >
                    {formatSceneShortLabel(sc, tr)}
                  </button>
                );
              })}
              {sceneOverride && (
                <button
                  type="button"
                  onClick={() =>
                    onPrefAction(activeChat.senderKey, 'clear_scene')
                  }
                  title={tr('恢复自动场景识别', 'Reset scene override')}
                  className="p-0.5 rounded-full text-slate-400 hover:text-tg-accent dark:text-tg-faint dark:hover:text-tg-accent-soft cursor-pointer"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          )}
        </div>

        {/* 所属自定义会话文件夹（一键勾选归入或新建） */}
        {activeChat.kind === 'sender' &&
          (onToggleFolderMembership || onOpenCreateFolderForSender) && (
            <div className="p-2.5 rounded-2xl bg-slate-50/90 dark:bg-tg-surface/80 border border-slate-200/60 dark:border-tg-border space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-600 dark:text-tg-muted">
                  {tr('所属会话文件夹', 'Chat Folders')}
                </span>
                {onOpenCreateFolderForSender && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenCreateFolderForSender(activeChat.senderKey)
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-tg-accent-ink hover:text-tg-accent-hover dark:text-tg-accent-soft cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>{tr('新建', 'New')}</span>
                  </button>
                )}
              </div>

              {customFolders.length === 0 ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenCreateFolderForSender?.(activeChat.senderKey)
                  }
                  className="w-full py-1.5 px-2.5 rounded-xl border border-dashed border-slate-300 dark:border-tg-border-strong text-[11px] text-slate-500 hover:text-tg-accent-ink hover:border-tg-accent dark:text-tg-muted dark:hover:text-tg-accent-soft flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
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
                    const skNorm = activeChat.senderKey.trim().toLowerCase();
                    const explicitMember = (f.sender_keys || []).includes(
                      skNorm
                    );
                    const viaAutoRule =
                      !explicitMember &&
                      (currentSenderThread?.folder_ids || []).includes(f.id);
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
                              activeChat.senderKey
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
                            : 'bg-white hover:bg-slate-100 dark:bg-tg-panel dark:hover:bg-tg-hover text-slate-600 dark:text-tg-muted border border-slate-200/70 dark:border-tg-border-strong'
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
          )}

        {/* 快捷操作瓦片宫格 */}
        {activeChat.kind === 'sender' && (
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
                    currentSenderThread?.last_account_id
                  )
                }
                className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl bg-slate-50 hover:bg-sky-50 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-tg-accent-ink dark:text-tg-accent-soft text-[11px] font-medium transition-colors cursor-pointer"
              >
                <SquarePen className="w-4 h-4" />
                <span>{tr('写邮件', 'Compose')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  activeChat.senderKey,
                  currentSenderThread?.is_pinned ? 'unpin' : 'pin'
                )
              }
              className={`flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
                currentSenderThread?.is_pinned
                  ? 'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-selected/70 dark:text-white'
                  : 'bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted'
              }`}
            >
              {currentSenderThread?.is_pinned ? (
                <PinOff className="w-4 h-4" />
              ) : (
                <Pin className="w-4 h-4" />
              )}
              <span>
                {currentSenderThread?.is_pinned
                  ? tr('取消置顶', 'Unpin')
                  : tr('置顶', 'Pin')}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  activeChat.senderKey,
                  currentSenderThread?.is_muted ? 'unmute' : 'mute'
                )
              }
              className={`flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl text-[11px] font-medium transition-colors cursor-pointer ${
                currentSenderThread?.is_muted
                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted'
              }`}
            >
              {currentSenderThread?.is_muted ? (
                <Bell className="w-4 h-4" />
              ) : (
                <BellOff className="w-4 h-4" />
              )}
              <span>
                {currentSenderThread?.is_muted
                  ? tr('开启通知', 'Unmute')
                  : tr('静音', 'Mute')}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onPrefAction(
                  activeChat.senderKey,
                  currentSenderThread?.is_archived ? 'unarchive' : 'archive'
                )
              }
              className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted text-[11px] font-medium transition-colors cursor-pointer"
            >
              {currentSenderThread?.is_archived ? (
                <ArchiveRestore className="w-4 h-4 text-tg-accent" />
              ) : (
                <Archive className="w-4 h-4" />
              )}
              <span>
                {currentSenderThread?.is_archived
                  ? tr('移出归档', 'Restore')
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
              className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-tg-accent-ink dark:text-tg-accent-soft text-[11px] font-medium transition-colors cursor-pointer"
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
              className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted text-[11px] font-medium transition-colors cursor-pointer"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span>{tr('连接配置', 'Config')}</span>
            </button>
            <button
              type="button"
              disabled={unreadLoaded === 0}
              onClick={onMarkChatAllRead}
              className="flex flex-col items-center justify-center gap-1 py-2 px-1 rounded-xl bg-slate-50 hover:bg-slate-100 disabled:opacity-45 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt text-slate-600 dark:text-tg-muted text-[11px] font-medium transition-colors cursor-pointer"
            >
              <CheckCheck className="w-4 h-4" />
              <span>{tr('全部已读', 'Mark Read')}</span>
            </button>
          </div>
        )}

        {/* 本会话验证码与确认链接速查盒 */}
        {extractedCredentials.length > 0 && (
          <div>
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-tg-subtle mb-1.5 px-0.5">
              <span>{tr('验证码与验证链接', 'OTPs & Verify Links')}</span>
              <span className="tabular-nums">{extractedCredentials.length}</span>
            </div>
            <div className="rounded-xl bg-slate-50 dark:bg-tg-surface border border-slate-200/70 dark:border-tg-border divide-y divide-slate-200/70 dark:divide-tg-border overflow-hidden">
              {extractedCredentials.map((item) => (
                <div key={item.id} className="p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-slate-400 dark:text-tg-subtle tabular-nums">
                    <span className="truncate">
                      {formatTGDatePill(item.received_at)}{' '}
                      {formatTGBubbleTime(item.received_at)}
                    </span>
                    <span className="truncate max-w-[120px]">
                      {item.account_name || item.account_email.split('@')[0]}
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
                        className="flex-1 px-2 py-1 rounded-lg bg-tg-accent/12 hover:bg-tg-accent/20 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-bright text-[11px] font-medium inline-flex items-center justify-center gap-1 transition-colors"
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
                        className="p-1.5 rounded-lg bg-slate-200/70 hover:bg-slate-200 dark:bg-tg-elevated dark:hover:bg-tg-hover text-slate-600 dark:text-slate-200 cursor-pointer"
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

        {/* 跨邮箱往来分布 */}
        {!isChannel && mailboxBreakdown.length > 0 && (
          <div>
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-tg-subtle mb-1.5 px-0.5">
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
            <div className="rounded-xl bg-slate-50 dark:bg-tg-surface border border-slate-200/70 dark:border-tg-border divide-y divide-slate-200/70 dark:divide-tg-border overflow-hidden">
              {mailboxBreakdown.map((mb) => {
                const isScoped = accountScopeId === mb.accountId;
                return (
                  <div
                    key={mb.accountId}
                    onClick={() =>
                      accounts.length > 1 &&
                      onChangeAccountScope(isScoped ? 0 : mb.accountId)
                    }
                    className={`px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                      accounts.length > 1 ? 'cursor-pointer' : ''
                    } ${
                      isScoped
                        ? 'bg-tg-accent/12 dark:bg-tg-selected/50'
                        : 'hover:bg-slate-100/80 dark:hover:bg-tg-hover'
                    }`}
                  >
                    <div
                      data-allhub-inspector-account={mb.email}
                      className="min-w-0 flex items-center gap-1.5 flex-wrap"
                    >
                      <Mail className="w-3.5 h-3.5 text-tg-accent dark:text-tg-accent-soft shrink-0" />
                      <span className="font-medium text-slate-800 dark:text-slate-100 truncate max-w-[155px]">
                        {mb.name || mb.email}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                      {isScoped && (
                        <Filter className="w-3 h-3 text-tg-accent dark:text-tg-accent-soft" />
                      )}
                      <span className="text-[11px] text-slate-500 dark:text-tg-muted">
                        {mb.count} {tr('封', 'msgs')}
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
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-tg-subtle mb-1.5 px-0.5">
            <span className="inline-flex items-center gap-1">
              <Paperclip className="w-3 h-3" />
              <span>{tr('会话附件文件', 'Attachments')}</span>
            </span>
            <span className="tabular-nums">{collectedAttachments.length}</span>
          </div>

          {collectedAttachments.length === 0 ? (
            <div className="rounded-xl bg-slate-50 dark:bg-tg-surface border border-slate-200/70 dark:border-tg-border px-3 py-4 text-center text-[11px] text-slate-400 dark:text-tg-faint">
              {tr('已加载消息中暂无附件', 'No attachments in loaded messages')}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              {collectedAttachments.map(({ att, msgId }) => {
                const badge = getAttachmentKindBadge(
                  att.filename,
                  att.content_type
                );
                return (
                  <a
                    key={`${msgId}-${att.id}`}
                    href={`/api/messages/${msgId}/attachments/${att.id}`}
                    download={att.filename}
                    title={`${att.filename} (${formatTGBytes(att.size)})`}
                    className="group p-2.5 rounded-xl bg-slate-50 hover:bg-slate-100 dark:bg-tg-surface dark:hover:bg-tg-elevated-alt border border-slate-200/70 dark:border-tg-border flex flex-col justify-between gap-2 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold tracking-tight ${badge.cls}`}
                      >
                        {badge.ext}
                      </span>
                      <Download className="w-3.5 h-3.5 text-slate-400 group-hover:text-tg-accent dark:text-tg-subtle dark:group-hover:text-tg-accent-soft transition-colors" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-slate-800 dark:text-slate-100 truncate">
                        {att.filename}
                      </div>
                      <div className="text-[10px] text-slate-400 dark:text-tg-subtle tabular-nums">
                        {formatTGBytes(att.size)}
                      </div>
                    </div>
                  </a>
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
      {/* 桌面端常驻挤压式侧栏 */}
      <div className="hidden lg:flex h-full shrink-0">{panelBody}</div>

      {/* 移动端与窄屏平板右侧覆盖抽屉 */}
      <div
        onClick={onClose}
        className="lg:hidden fixed inset-0 z-40 bg-slate-950/45 backdrop-blur-xs flex justify-end"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="h-full shadow-2xl tg-pop-in"
        >
          {panelBody}
        </div>
      </div>
    </>
  );
};
