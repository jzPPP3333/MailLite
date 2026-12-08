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
 * 计算左栏在「所有聊天 (sender)」与「按邮箱频道查看 (channel)」间切换时的状态：
 * - 对标 Telegram Desktop 与经典三栏 (/)：切换左栏视图或分类后，右栏已打开的会话保持原样不中断（不自动清退、也不静默打开新列表首项误标已读），直到用户手动点击新会话再切换；
 * - 切到 channel 时重置在频道顶栏不可见的子筛选 folder 为 'all'；
 * - 从 channel 切回 sender 时清除隐藏期间残留的左栏单邮箱过滤 accountScopeId，回到完整的「全部邮箱」列表。
 */
export function resolveViewModeTransition(
  input: TGViewModeTransitionInput
): TGViewModeTransitionResult {
  const { prevMode, nextMode, activeChat, folder, accountScopeId } = input;

  const nextFolder: TGFolderFilter =
    nextMode === 'channel' ? 'all' : folder;
  const nextAccountScopeId =
    prevMode === 'channel' && nextMode === 'sender' ? 0 : accountScopeId;

  return {
    nextActiveChat: activeChat,
    clearedActiveChat: false,
    nextFolder,
    nextAccountScopeId,
    nextViewingArchived: false,
  };
}

/**
 * 当用户手动点选或通过 ⌘K 命令面板直接跳转到某个频道或联系人时，计算左栏应同步对齐的视图模式。
 */
export function resolveViewModeForSelectedChat(
  currentMode: TGViewMode,
  target: ActiveChatTarget
): TGViewMode {
  if (target.kind === 'channel') return 'channel';
  if (target.kind === 'sender') return 'sender';
  return currentMode;
}

export interface RoomAccountScopeDecisionInput {
  nextSidebarAccountScopeId: number;
  currentRoomAccountScopeId: number;
  activeChat: ActiveChatTarget | null;
  loadedChatIdentity: string;
  activeChatIdentity: string;
  loadedMessagesAccountIds: readonly number[];
  loadedMessagesCount: number;
  totalChatMessages: number;
  chatSearch: string;
}

/**
 * 当用户在左栏切换多邮箱胶囊（全部邮箱 ⇄ 单邮箱）时，决策右栏当前会话的有效邮箱过滤范围：
 * - 若切回「全部邮箱 (0)」：右栏同步恢复 0（若原本就是 0 则零请求不闪烁）；
 * - 若右栏当前打开的是仅属于邮箱 1 的联系人（内存已完整加载且不含邮箱 2），左栏切去邮箱 2 时 0ms 保持右栏原范围不动，
 *   防止把用户正在阅读的右栏对话刷成 0 封空壳；
 * - 若该联系人在邮箱 2 确实存在往来邮件（跨邮箱共有联系人），或当前打开的是 otp_bot / 空态，则同步应用单邮箱过滤。
 */
export function resolveRoomAccountScopeOnSidebarChange(
  input: RoomAccountScopeDecisionInput
): number {
  const {
    nextSidebarAccountScopeId,
    currentRoomAccountScopeId,
    activeChat,
    loadedChatIdentity,
    activeChatIdentity,
    loadedMessagesAccountIds,
    loadedMessagesCount,
    totalChatMessages,
    chatSearch,
  } = input;

  if (nextSidebarAccountScopeId <= 0) {
    return 0;
  }
  if (!activeChat || activeChat.kind === 'otp_bot') {
    return nextSidebarAccountScopeId;
  }
  if (activeChat.kind === 'channel') {
    return 0;
  }

  const hasCompleteUnscopedSnapshot =
    loadedChatIdentity === activeChatIdentity &&
    currentRoomAccountScopeId === 0 &&
    chatSearch.trim() === '' &&
    totalChatMessages > 0 &&
    loadedMessagesCount === totalChatMessages;

  if (
    hasCompleteUnscopedSnapshot &&
    !loadedMessagesAccountIds.includes(nextSidebarAccountScopeId)
  ) {
    return currentRoomAccountScopeId;
  }

  return nextSidebarAccountScopeId;
}

/**
 * 对于超过单页（>40 封）的长对话或从单邮箱 A 直接切向单邮箱 B 的场景，
 * 若尝试按新单邮箱拉取返回 0 封（且无会话内搜索词），判定应回退保留原会话全量消息而不刷成空白页。
 */
export function shouldFallbackEmptyScopedRoom(params: {
  activeChat: ActiveChatTarget | null;
  roomAccountScopeId: number;
  chatSearch: string;
  fetchedTotal: number;
}): boolean {
  const { activeChat, roomAccountScopeId, chatSearch, fetchedTotal } = params;
  if (activeChat?.kind !== 'sender') return false;
  if (roomAccountScopeId <= 0) return false;
  if (chatSearch.trim() !== '') return false;
  return fetchedTotal === 0;
}
