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
  /** 当前流是否与最新 roomAccountScopeId 同步完成，防止缓存切换竞态下用旧作用域快照误判 */
  isLiveStreamSynced?: boolean;
  /** 后端返回的全量跨箱关联账号 ID 列表（单账号筛选态下同样完整保留） */
  threadAccountIds?: readonly number[];
}

export interface CompactAccountLike {
  id: number;
  email: string;
  display_name?: string;
}

/**
 * 归一化比较标题与邮箱地址，判断是否属于重复显示（忽略大小写、首尾空白与尖括号/引号）。
 */
export function shouldSuppressDuplicateEmailSubtitle(
  title: string,
  email: string
): boolean {
  const norm = (raw: string) =>
    raw
      .trim()
      .replace(/^[<"'\s]+|[>"'\s]+$/g, '')
      .toLowerCase();
  const cleanTitle = norm(title);
  const cleanEmail = norm(email);
  return Boolean(cleanTitle && cleanEmail && cleanTitle === cleanEmail);
}

/**
 * 合并联系人全量跨箱 account_ids 与当前已加载消息中的 account_id，返回升序去重列表。
 */
export function collectThreadAccountIds(
  threadAccountIds?: readonly number[],
  loadedMessagesAccountIds?: readonly number[]
): number[] {
  const set = new Set<number>();
  if (threadAccountIds) {
    for (const id of threadAccountIds) {
      if (id > 0) set.add(id);
    }
  }
  if (loadedMessagesAccountIds) {
    for (const id of loadedMessagesAccountIds) {
      if (id > 0) set.add(id);
    }
  }
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * 生成紧凑且无重名歧义的邮箱账号短标签：
 * - 优先使用用户配置的 display_name；
 * - 未配置 display_name 时默认取 @ 前缀；若存在多个无备注账号共享同一前缀，自动带出域名或完整邮箱消歧。
 */
export function formatAccountCompactLabel(
  account: CompactAccountLike | undefined | null,
  allAccounts: readonly CompactAccountLike[]
): string {
  if (!account) return '';
  const dn = (account.display_name || '').trim();
  if (dn) return dn;
  const email = (account.email || '').trim();
  if (!email) return '';
  const at = email.indexOf('@');
  if (at <= 0) return email;
  const local = email.slice(0, at);
  const localLower = local.toLowerCase();
  const hasPrefixCollision = allAccounts.some((other) => {
    if (other.id === account.id) return false;
    const otherDisplayName = (other.display_name || '').trim();
    if (otherDisplayName) {
      return otherDisplayName.toLowerCase() === localLower;
    }
    const otherEmail = (other.email || '').trim();
    const oAt = otherEmail.indexOf('@');
    if (oAt <= 0) return false;
    return otherEmail.slice(0, oAt).toLowerCase() === localLower;
  });
  return hasPrefixCollision ? email : local;
}

/**
 * 当用户在右栏（顶栏漏斗或右侧联系人侧栏）切换单账号范围时，计算右栏与左栏的联动范围：
 * - 清除过滤 (0)：右栏归零；若左栏原本锁在同一个单账号上则同步清零，否则保留左栏独立视角；
 * - 切向单账号 (>0)：右栏切到该账号；若左栏原本也处于单账号过滤态则联动切过去，若左栏在全部邮箱则保持 0 不打断左栏全局列表。
 */
export function resolveRoomAndSidebarScopeChange(params: {
  nextAccountId: number;
  currentSidebarAccountScopeId: number;
  currentRoomAccountScopeId: number;
}): { nextSidebarAccountScopeId: number; nextRoomAccountScopeId: number } {
  const {
    nextAccountId,
    currentSidebarAccountScopeId,
    currentRoomAccountScopeId,
  } = params;
  if (nextAccountId <= 0) {
    return {
      nextRoomAccountScopeId: 0,
      nextSidebarAccountScopeId:
        currentSidebarAccountScopeId === currentRoomAccountScopeId
          ? 0
          : currentSidebarAccountScopeId,
    };
  }
  return {
    nextRoomAccountScopeId: nextAccountId,
    nextSidebarAccountScopeId:
      currentSidebarAccountScopeId > 0 ? nextAccountId : 0,
  };
}

/**
 * 当用户在左栏切换多邮箱胶囊（全部邮箱 ⇄ 单邮箱）时，决策右栏当前会话的有效邮箱过滤范围：
 * - 若切回「全部邮箱 (0)」：右栏同步恢复 0（若原本就是 0 则零请求不闪烁）；
 * - 若右栏联系人具备权威全量跨箱 account_ids：目标账号在其中则立即切换，不在其中则 0ms 保持无空屏 (0)；
 * - 若无权威 account_ids 且内存已完整加载当前未过滤快照（且流已同步）：不含目标账号时 0ms 保持原范围不动；
 * - 若该联系人在目标邮箱确实存在往来邮件（跨邮箱共有联系人），或当前打开的是 otp_bot / 空态，则同步应用单邮箱过滤。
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
    isLiveStreamSynced = true,
    threadAccountIds,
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

  if (threadAccountIds && threadAccountIds.length > 0) {
    if (threadAccountIds.includes(nextSidebarAccountScopeId)) {
      return nextSidebarAccountScopeId;
    }
    return 0;
  }

  const hasCompleteUnscopedSnapshot =
    isLiveStreamSynced &&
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
