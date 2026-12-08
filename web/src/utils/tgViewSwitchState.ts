import type {
  SenderThread,
  TGCustomFolder,
  TGSenderCategory,
  TGSenderCategoryFilter,
} from '../api/client';
import type {
  ActiveChatTarget,
  TGFolderFilter,
  TGViewMode,
} from '../tg/TelegramChatList';

/**
 * 首屏初始化时根据 URL 深链目标对齐左栏视图模式，防止 URL 指定 ?channel=X 时左栏仍停留在 sender 模式（或反之）。
 */
export function resolveInitialTGViewMode(
  persistedMode: TGViewMode,
  initialChat: ActiveChatTarget | null
): TGViewMode {
  if (initialChat?.kind === 'channel') return 'channel';
  if (initialChat?.kind === 'sender') return 'sender';
  return persistedMode;
}

export interface TGViewModeTransitionInput {
  prevMode: TGViewMode;
  nextMode: TGViewMode;
  activeChat: ActiveChatTarget | null;
  folder: TGFolderFilter;
  accountScopeId: number;
}

export interface TGViewModeTransitionResult {
  nextActiveChat: ActiveChatTarget | null;
  clearedActiveChat: boolean;
  nextFolder: TGFolderFilter;
  nextAccountScopeId: number;
  nextViewingArchived: boolean;
}

/**
 * 计算左栏在「所有聊天 (sender)」与「按邮箱频道查看 (channel)」间切换时的联动状态：
 * 1. 切到 channel 时：若右栏当前打开的是单个联系人对话 (kind === 'sender')，立即清退为 null，避免右栏残留旧联系人；
 *    同时重置在 channel 顶栏不可见的子筛选 folder 为 'all'，确保全部邮箱频道与频道内邮件完整展示。
 * 2. 切回 sender 时：若右栏当前打开的是单个邮箱频道 (kind === 'channel')，立即清退为 null，避免右栏残留旧频道；
 *    若是从 channel 模式切回 sender，同步清除隐藏期间残留的 accountScopeId，回到完整的「全部邮箱」范围。
 * 3. 置顶常驻的验证码速递 Bot (kind === 'otp_bot') 在两种视图下均可见，予以保留并由 ScopeKey 自动刷新对应范围验证码。
 */
export function resolveViewModeTransition(
  input: TGViewModeTransitionInput
): TGViewModeTransitionResult {
  const { prevMode, nextMode, activeChat, folder, accountScopeId } = input;

  let nextActiveChat = activeChat;
  if (nextMode === 'channel' && activeChat?.kind === 'sender') {
    nextActiveChat = null;
  } else if (nextMode === 'sender' && activeChat?.kind === 'channel') {
    nextActiveChat = null;
  }

  const clearedActiveChat = nextActiveChat !== activeChat;
  const nextFolder: TGFolderFilter =
    nextMode === 'channel' ? 'all' : folder;
  const nextAccountScopeId =
    prevMode === 'channel' && nextMode === 'sender' ? 0 : accountScopeId;

  return {
    nextActiveChat,
    clearedActiveChat,
    nextFolder,
    nextAccountScopeId,
    nextViewingArchived: false,
  };
}

/**
 * 当用户通过 ⌘K 命令面板等入口直接点选某个频道或联系人时，计算左栏应同步对齐的视图模式。
 */
export function resolveViewModeForSelectedChat(
  currentMode: TGViewMode,
  target: ActiveChatTarget
): TGViewMode {
  if (target.kind === 'channel') return 'channel';
  if (target.kind === 'sender') return 'sender';
  return currentMode;
}

/**
 * 用户在左栏主动切换「全部 / 人物 / 订阅」分类胶囊时，判断右栏当前打开的联系人是否已不属于新分类。
 */
export function shouldClearSenderOnCategoryChange(params: {
  nextCategory: TGSenderCategoryFilter;
  activeChat: ActiveChatTarget | null;
  resolvedCategory: TGSenderCategory | null;
}): boolean {
  const { nextCategory, activeChat, resolvedCategory } = params;
  if (nextCategory === 'all' || activeChat?.kind !== 'sender') {
    return false;
  }
  if (!resolvedCategory) return false;
  return resolvedCategory !== nextCategory;
}

/**
 * 用户在左栏主动切换快捷筛选（所有聊天 / 未读 / 验证码 / 已加星标）时，
 * 判断右栏当前打开的会话是否明确不满足新筛选条件。
 */
export function shouldClearChatOnQuickFilterChange(params: {
  nextFolder: TGFolderFilter;
  activeChat: ActiveChatTarget | null;
  currentSenderThread: SenderThread | null;
  hasUnreadInLoadedMessages: boolean;
}): boolean {
  const {
    nextFolder,
    activeChat,
    currentSenderThread,
    hasUnreadInLoadedMessages,
  } = params;
  if (nextFolder === 'all' || !activeChat) return false;
  if (activeChat.kind !== 'sender') return false;
  if (!currentSenderThread) return false;

  if (nextFolder === 'otp') {
    return (currentSenderThread.otp_count || 0) <= 0;
  }
  if (nextFolder === 'starred') {
    return (currentSenderThread.starred_count || 0) <= 0;
  }
  if (nextFolder === 'unread') {
    return (
      (currentSenderThread.unread_count || 0) <= 0 &&
      !hasUnreadInLoadedMessages
    );
  }
  return false;
}

/**
 * 用户在左栏主动切换到某个自定义会话文件夹（支持按绑定邮箱、发件人或域名通配分类）时，
 * 判断右栏当前打开的联系人是否明确不属于该自定义文件夹。
 */
export function shouldClearSenderOnCustomFolderChange(params: {
  nextFolderId: number;
  activeChat: ActiveChatTarget | null;
  currentSenderThread: SenderThread | null;
  targetFolder: TGCustomFolder | undefined;
  matchesFolderPatterns?: boolean;
}): boolean {
  const {
    nextFolderId,
    activeChat,
    currentSenderThread,
    targetFolder,
    matchesFolderPatterns = false,
  } = params;
  if (nextFolderId <= 0 || activeChat?.kind !== 'sender') {
    return false;
  }
  if (currentSenderThread?.folder_ids) {
    return !currentSenderThread.folder_ids.includes(nextFolderId);
  }
  if (!targetFolder) return false;

  const skNorm = activeChat.senderKey.trim().toLowerCase();
  if ((targetFolder.sender_keys || []).includes(skNorm)) {
    return false;
  }
  if (matchesFolderPatterns) {
    return false;
  }
  if (!targetFolder.account_ids || targetFolder.account_ids.length === 0) {
    return true;
  }
  return false;
}

/**
 * 当左栏处于单邮箱过滤 (accountScopeId > 0) 时，
 * 若无搜索词情况下当前打开的联系人在新邮箱下实测 0 封往来，
 * 则判定应自动退出该异箱会话，避免右栏悬挂空白幽灵对话。
 */
export function shouldClearEmptyScopedSenderChat(params: {
  activeChat: ActiveChatTarget | null;
  accountScopeId: number;
  chatSearch: string;
  fetchedTotal: number;
}): boolean {
  const { activeChat, accountScopeId, chatSearch, fetchedTotal } = params;
  if (activeChat?.kind !== 'sender') return false;
  if (accountScopeId <= 0) return false;
  if (chatSearch.trim() !== '') return false;
  return fetchedTotal === 0;
}
