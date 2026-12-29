import type {
  ActiveChatTarget,
  TGFolderFilter,
  TGViewMode,
} from '../tg/TelegramChatList';

export interface BuildTGStreamKeyParams {
  target: ActiveChatTarget | null;
  viewMode?: TGViewMode;
  accountScopeId: number;
  folder: TGFolderFilter;
  search: string;
}

/**
 * 计算唯一标识当前 TeleMail 消息流数据集的 key。
 * 当联系人、频道、账号筛选范围、特殊文件夹过滤或会话内搜索词任一维度变化时，streamKey 均会改变，
 * 确保只有与当前目标 streamKey 严格匹配的已加载消息才会触发首屏贴底与渲染，杜绝跨会话旧消息串台与提前盖章。
 */
export function buildTGStreamKey(params: BuildTGStreamKeyParams): string {
  const { target, viewMode, accountScopeId, folder, search } = params;
  if (!target) return '';

  const cleanSearch = search.trim();
  if (target.kind === 'otp_bot') {
    const scope =
      viewMode === 'channel' ? 0 : accountScopeId > 0 ? accountScopeId : 0;
    return `otp_bot|scope:${scope}|filter:otp|q:${cleanSearch}`;
  }
  if (target.kind === 'channel') {
    const chFilter = folder === 'otp' || folder === 'starred' ? folder : 'all';
    return `channel:${target.accountId}|scope:${target.accountId}|filter:${chFilter}|q:${cleanSearch}`;
  }
  const scope = accountScopeId > 0 ? accountScopeId : 0;
  const senderFilter = folder === 'spam' ? 'spam' : 'all';
  return `sender:${target.senderKey}|scope:${scope}|filter:${senderFilter}|q:${cleanSearch}`;
}

export interface SnapBottomRequest {
  nonce: number;
  smooth: boolean;
}

export type StreamScrollDecision =
  | { kind: 'restore_prepend_anchor' }
  | { kind: 'wait_stream_ready' }
  | { kind: 'focus_target_message'; targetId: number; nonce: number }
  | { kind: 'snap_to_bottom'; smooth: boolean }
  | { kind: 'new_message_arrived'; shouldScroll: boolean }
  | { kind: 'noop' };

export interface PrependAnchorSnapshot {
  streamKey: string;
  anchorMessageId: number;
  prevAnchorContentBottom: number;
  prevScrollHeight: number;
  prevScrollTop: number;
  settleUntil: number;
}

export interface ComputePrependCompensationParams {
  currentScrollTop: number;
  currentScrollHeight: number;
  currentAnchorContentBottom: number | null;
  snapshot: PrependAnchorSnapshot;
}

export interface PrependCompensationResult {
  nextScrollTop: number;
  nextAnchorContentBottom: number;
  delta: number;
}

/**
 * 计算对话流顶部插入更早历史消息（以及紧随其后的富文本二阶段高度收敛/内联图片加载）时的零跳动滚动补偿：
 * - 优先锚定原视口消息 DOM 的下边缘在滚动内容坐标系中的纵坐标（anchorContentBottom），
 *   天然免疫顶部“加载更早”胶囊显隐、原首条消息日期分割线上移及重复主题头折叠带来的像素偏移；
 * - 以浏览器当前实时 currentScrollTop（配合容器 overflow-anchor: none）叠加 delta，不打断用户正在进行中的触控板惯性滚动。
 */
export function computePrependScrollCompensation(
  params: ComputePrependCompensationParams
): PrependCompensationResult {
  const {
    currentScrollTop,
    currentScrollHeight,
    currentAnchorContentBottom,
    snapshot,
  } = params;

  if (
    currentAnchorContentBottom !== null &&
    Number.isFinite(currentAnchorContentBottom) &&
    snapshot.prevAnchorContentBottom > 0
  ) {
    const delta = currentAnchorContentBottom - snapshot.prevAnchorContentBottom;
    return {
      nextScrollTop: Math.max(0, currentScrollTop + delta),
      nextAnchorContentBottom: currentAnchorContentBottom,
      delta,
    };
  }

  const fallbackDelta = Math.max(
    0,
    currentScrollHeight - snapshot.prevScrollHeight
  );
  return {
    nextScrollTop: Math.max(0, currentScrollTop + fallbackDelta),
    nextAnchorContentBottom: 0,
    delta: fallbackDelta,
  };
}

export interface ResolveStreamScrollParams {
  streamKey: string;
  streamReady: boolean;
  settledStreamKey: string;
  hasPrependAnchor: boolean;
  prependAnchorStreamKey?: string;
  viewportClientHeight: number;
  latestId: number;
  latestDirection?: string;
  prevLatestId: number;
  distFromBottom: number;
  stickToBottom: boolean;
  focusedMessageTarget?: { id: number; nonce: number } | null;
  lastHandledFocusNonce: number;
  hasFocusedMessageInList: boolean;
  snapBottomRequest?: SnapBottomRequest | null;
  lastHandledSnapNonce: number;
}

/**
 * 决策 TeleMail 消息视口在布局提交阶段的滚动行为：
 * 1. 数据流尚未与目标 streamKey 对齐或视口处于隐藏态（clientHeight <= 0）时等待，绝不提前标记 settledStreamKey；
 * 2. 初次进入/切换会话流（settledStreamKey !== streamKey）时：若有指定消息聚焦请求则定位该消息，否则同步瞬时直达最底部；
 * 3. 同一会话内存在显式跳转（搜索聚焦消息或再次点击回底）时优先响应；
 * 4. 同一会话内历史分页加载（hasPrependAnchor）保持原阅读锚点不跳动；
 * 5. 同一会话停留期间新消息到达（latestId > prevLatestId）：贴底状态或本人发出的消息自动滚到底部，向上翻阅历史时仅累加未读角标。
 */
export function resolveInitialStreamScrollAction(
  params: ResolveStreamScrollParams
): StreamScrollDecision {
  if (
    !params.streamKey ||
    !params.streamReady ||
    params.viewportClientHeight <= 0
  ) {
    return { kind: 'wait_stream_ready' };
  }

  const hasPendingFocus = Boolean(
    params.focusedMessageTarget &&
      params.focusedMessageTarget.nonce !== params.lastHandledFocusNonce &&
      params.hasFocusedMessageInList
  );

  if (params.settledStreamKey !== params.streamKey) {
    if (hasPendingFocus && params.focusedMessageTarget) {
      return {
        kind: 'focus_target_message',
        targetId: params.focusedMessageTarget.id,
        nonce: params.focusedMessageTarget.nonce,
      };
    }
    return { kind: 'snap_to_bottom', smooth: false };
  }

  if (hasPendingFocus && params.focusedMessageTarget) {
    return {
      kind: 'focus_target_message',
      targetId: params.focusedMessageTarget.id,
      nonce: params.focusedMessageTarget.nonce,
    };
  }

  if (
    params.snapBottomRequest &&
    params.snapBottomRequest.nonce > 0 &&
    params.snapBottomRequest.nonce !== params.lastHandledSnapNonce
  ) {
    return { kind: 'snap_to_bottom', smooth: params.snapBottomRequest.smooth };
  }

  const prependMatchesCurrentStream =
    params.hasPrependAnchor &&
    (!params.prependAnchorStreamKey ||
      params.prependAnchorStreamKey === params.streamKey);
  if (prependMatchesCurrentStream) {
    return { kind: 'restore_prepend_anchor' };
  }

  if (params.latestId > params.prevLatestId) {
    const isSelfOutbound = params.latestDirection === 'outbound';
    const nearBottom = params.stickToBottom || params.distFromBottom < 260;
    return {
      kind: 'new_message_arrived',
      shouldScroll: isSelfOutbound || nearBottom,
    };
  }

  return { kind: 'noop' };
}

export interface EvaluateStickyScrollParams {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  lastScrollTop: number;
  lastScrollHeight: number;
  lastClientHeight: number;
  prevStickToBottom: boolean;
  userScrolledUp: boolean;
}

export interface StickyScrollEvaluation {
  stickToBottom: boolean;
  farFromBottom: boolean;
}

/**
 * 在 onScroll 事件中精确更新贴底状态（stickToBottom）：
 * - 区分“用户主动上滑翻阅历史”与“富文本折叠/图片异步加载/底部输入框增高导致的被动尺寸变化”，
 *   防止异步排版期间误丢贴底状态，同时确保用户一旦主动上滑绝不被后续慢速图片强拽回底部。
 */
export function evaluateStickyBottomOnScroll(
  params: EvaluateStickyScrollParams
): StickyScrollEvaluation {
  const {
    scrollTop,
    scrollHeight,
    clientHeight,
    lastScrollTop,
    lastScrollHeight,
    lastClientHeight,
    prevStickToBottom,
    userScrolledUp,
  } = params;

  const distFromBottom = Math.max(0, scrollHeight - scrollTop - clientHeight);
  const farFromBottom = distFromBottom > 220;

  // 仅真正紧贴最底边（<= 6px）才无条件认定贴底，防止短对话（总可滚高度 <= 110px）向上滚到顶部后仍被误锁贴底
  if (distFromBottom <= 6) {
    return { stickToBottom: true, farFromBottom: false };
  }

  if (userScrolledUp) {
    return { stickToBottom: false, farFromBottom };
  }

  const passiveContentGrew =
    lastScrollHeight > 0 && scrollHeight > lastScrollHeight + 4;
  const passiveViewportShrank =
    lastClientHeight > 0 && clientHeight < lastClientHeight - 4;

  if ((passiveContentGrew || passiveViewportShrank) && prevStickToBottom) {
    return { stickToBottom: true, farFromBottom: false };
  }

  const passiveShrinkClamp =
    (lastScrollHeight > 0 && scrollHeight < lastScrollHeight - 2) ||
    (lastClientHeight > 0 && clientHeight > lastClientHeight + 2);
  const scrolledUpFromLastPos =
    lastScrollTop > 0 && scrollTop < lastScrollTop - 2;
  if (scrolledUpFromLastPos && !passiveShrinkClamp) {
    return { stickToBottom: false, farFromBottom };
  }

  if (distFromBottom <= 110) {
    return { stickToBottom: true, farFromBottom: false };
  }

  return { stickToBottom: false, farFromBottom };
}

export const TG_STREAM_LOADING_DELAY_MS = 180;
export const TG_CROSS_CHAT_HOLD_MS = 140;
export const TG_STREAM_CACHE_FRESH_MS = 12_000;
export const TG_PRIORITIZE_TAIL_COUNT = 5;
export const TG_PRIORITIZE_FOCUS_RADIUS = 1;
export const TG_SYNC_HYDRATE_MAX_RICH_COUNT = 2;
export const TG_SYNC_HYDRATE_HTML_CHAR_BUDGET = 48_000;

/**
 * 计算 TeleMail 当前 DOM 实际正在渲染的正文所属作用域标识：
 * - 跨会话保帧过渡期间（尚未切换为目标会话消息），保留旧 messagesChatIdentity，避免误杀保帧画面；
 * - 其余场景（尤其是命中缓存 0ms 渲染目标会话时），优先采用 activeChatIdentity，
 *   彻底杜绝 messagesChatIdentity 晚一帧更新导致 setRenderScope 误把刚挂载的新会话主卡片 Shadow DOM 抽空闪烁。
 */
export function resolveTGRenderScopeIdentity(params: {
  isCrossChatHolding: boolean;
  activeChatIdentity: string;
  messagesChatIdentity: string;
}): string {
  if (params.isCrossChatHolding) {
    return params.messagesChatIdentity || params.activeChatIdentity || 'idle';
  }
  return params.activeChatIdentity || params.messagesChatIdentity || 'idle';
}

export interface ChatSnapshotComparableMessage {
  id: number;
  is_read?: boolean;
  is_starred?: boolean;
  subject?: string;
  html_body?: string | null;
  text_body?: string | null;
  translated_body?: string | null;
  translated_html?: string | null;
}

/**
 * 判断后台静默刷新返回的消息列表是否与当前渲染快照完全一致：
 * 一致时保持原数组引用不触发多余 React 重绘，消除切完会话 15ms 后不必要的二次刷新抖动。
 */
export function areTGStreamMessageSnapshotsEqual<
  T extends ChatSnapshotComparableMessage
>(prev: readonly T[], next: readonly T[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.id !== b.id ||
      a.is_read !== b.is_read ||
      a.is_starred !== b.is_starred ||
      a.subject !== b.subject ||
      (a.html_body?.length || 0) !== (b.html_body?.length || 0) ||
      (a.text_body?.length || 0) !== (b.text_body?.length || 0) ||
      (a.translated_body?.length || 0) !== (b.translated_body?.length || 0) ||
      (a.translated_html?.length || 0) !== (b.translated_html?.length || 0)
    ) {
      return false;
    }
  }
  return true;
}

export interface TGStreamPresentationInput<T> {
  targetStreamKey: string;
  activeChatIdentity: string;
  loadedStreamKey: string;
  messagesChatIdentity: string;
  messagesDesc: T[];
  totalChatMessages: number;
  cachedSnapshot?: { items: T[]; total: number };
  fallbackTotal: number;
  loadingChat: boolean;
  crossChatHoldExpired: boolean;
}

export interface TGStreamPresentation<T> {
  isLiveStreamSynced: boolean;
  isSameChatScopePending: boolean;
  isCrossChatHolding: boolean;
  effectiveMessagesDesc: T[];
  effectiveTotalMessages: number;
  inspectorMessagesDesc: T[];
  effectiveStreamReady: boolean;
  effectiveLoadingChat: boolean;
}

const EMPTY_STREAM_ITEMS: never[] = [];

/**
 * 统一决策 TeleMail 切换会话 / 筛选作用域时的消息流展示与短窗保帧策略：
 * - 命中实时同步或 LRU 缓存：0ms 呈现目标会话消息；
 * - 跨会话切换且尚未命中缓存：在 TG_CROSS_CHAT_HOLD_MS（140ms）宽限期内保留上一会话消息用于柔和淡降过渡
 *   （isCrossChatHolding = true），消除切会话瞬间的整屏黑空闪断；超时未返回才清空等待加载胶囊；
 * - inspectorMessagesDesc 绝不泄露旧会话消息，避免右侧详情栏或底栏路由短暂串台。
 */
export function resolveTGStreamPresentation<T>(
  input: TGStreamPresentationInput<T>
): TGStreamPresentation<T> {
  const {
    targetStreamKey,
    activeChatIdentity,
    loadedStreamKey,
    messagesChatIdentity,
    messagesDesc,
    totalChatMessages,
    cachedSnapshot,
    fallbackTotal,
    loadingChat,
    crossChatHoldExpired,
  } = input;

  const isLiveStreamSynced = Boolean(
    targetStreamKey && loadedStreamKey === targetStreamKey
  );
  const isSameChatScopePending = Boolean(
    !isLiveStreamSynced &&
      !cachedSnapshot &&
      activeChatIdentity &&
      messagesChatIdentity === activeChatIdentity
  );
  const isCrossChatPending = Boolean(
    targetStreamKey &&
      !isLiveStreamSynced &&
      !cachedSnapshot &&
      activeChatIdentity &&
      messagesChatIdentity &&
      messagesChatIdentity !== activeChatIdentity &&
      messagesDesc.length > 0
  );
  const isCrossChatHolding = isCrossChatPending && !crossChatHoldExpired;

  const effectiveMessagesDesc = isLiveStreamSynced
    ? messagesDesc
    : cachedSnapshot
    ? cachedSnapshot.items
    : isSameChatScopePending || isCrossChatHolding
    ? messagesDesc
    : (EMPTY_STREAM_ITEMS as T[]);

  const inspectorMessagesDesc = isLiveStreamSynced
    ? messagesDesc
    : cachedSnapshot
    ? cachedSnapshot.items
    : isSameChatScopePending
    ? messagesDesc
    : (EMPTY_STREAM_ITEMS as T[]);

  const effectiveTotalMessages = isLiveStreamSynced
    ? totalChatMessages
    : cachedSnapshot
    ? cachedSnapshot.total
    : isSameChatScopePending
    ? totalChatMessages
    : fallbackTotal;

  const effectiveStreamReady = Boolean(
    targetStreamKey && (isLiveStreamSynced || cachedSnapshot !== undefined)
  );
  const effectiveLoadingChat = Boolean(
    targetStreamKey &&
      !effectiveStreamReady &&
      (loadingChat || loadedStreamKey !== targetStreamKey)
  );

  return {
    isLiveStreamSynced,
    isSameChatScopePending,
    isCrossChatHolding,
    effectiveMessagesDesc,
    effectiveTotalMessages,
    inspectorMessagesDesc,
    effectiveStreamReady,
    effectiveLoadingChat,
  };
}

export interface HydrationBudgetMessageLike {
  has_html?: boolean;
  html_body?: string | null;
}

/**
 * 按 HTML 字符预算计算首屏应立即同步水合的消息下标集合：
 * - 纯文本消息（无 Shadow DOM 开销）不占富文本预算，确保底部短验证码/短回复气泡上方的首张富文本大卡片首帧同步就位；
 * - 最新 1 封（或聚焦目标）富文本邮件无条件首帧同步水合；
 * - 继续向上扫描至多 TG_PRIORITIZE_TAIL_COUNT 条：仅当累计富文本封数 <= 2 且累计 HTML 字符数 <= 48KB 时才同步水合，
 *   防止 16~40 封重型 HTML 会话（250KB+）在首帧同步水合多封大邮件导致主线程百毫秒级卡顿。
 */
export function computeBudgetedRichHydrationSet(
  messages: readonly HydrationBudgetMessageLike[],
  focusedIndex = -1
): Set<number> {
  const result = new Set<number>();
  const len = messages.length;
  if (len <= 0) return result;

  let richCount = 0;
  let htmlChars = 0;

  const tryInclude = (idx: number, forceFirstRich: boolean): boolean => {
    if (idx < 0 || idx >= len || result.has(idx)) return true;
    const msg = messages[idx];
    const bodyLen = msg?.has_html && msg.html_body ? msg.html_body.length : 0;
    if (bodyLen <= 0) {
      result.add(idx);
      return true;
    }
    if (forceFirstRich && richCount === 0) {
      result.add(idx);
      richCount += 1;
      htmlChars += bodyLen;
      return true;
    }
    if (
      richCount < TG_SYNC_HYDRATE_MAX_RICH_COUNT &&
      htmlChars + bodyLen <= TG_SYNC_HYDRATE_HTML_CHAR_BUDGET
    ) {
      result.add(idx);
      richCount += 1;
      htmlChars += bodyLen;
      return true;
    }
    return false;
  };

  if (focusedIndex >= 0 && focusedIndex < len) {
    tryInclude(focusedIndex, true);
    for (let d = 1; d <= TG_PRIORITIZE_FOCUS_RADIUS; d++) {
      tryInclude(focusedIndex + d, false);
      tryInclude(focusedIndex - d, false);
    }
  }

  const minTailIdx = Math.max(0, len - TG_PRIORITIZE_TAIL_COUNT);
  for (let i = len - 1; i >= minTailIdx; i--) {
    const ok = tryInclude(i, focusedIndex < 0);
    if (!ok && richCount >= TG_SYNC_HYDRATE_MAX_RICH_COUNT) {
      break;
    }
  }

  return result;
}

/**
 * 轻量下标级兜底判定（无消息体信息时按尾部窗口与聚焦半径判定）。
 */
export function shouldPrioritizeTGMessageHydration(params: {
  idx: number;
  totalCount: number;
  focusedIndex?: number;
}): boolean {
  const { idx, totalCount, focusedIndex = -1 } = params;
  if (totalCount <= 0 || idx < 0 || idx >= totalCount) return false;
  if (idx >= totalCount - TG_PRIORITIZE_TAIL_COUNT) return true;
  if (
    focusedIndex >= 0 &&
    Math.abs(idx - focusedIndex) <= TG_PRIORITIZE_FOCUS_RADIUS
  ) {
    return true;
  }
  return false;
}

export interface TGStreamSnapshot<T extends { id: number }> {
  items: T[];
  total: number;
  fetchedAt?: number;
}

export interface TGStreamSnapshotCache<T extends { id: number }> {
  get: (streamKey: string) => TGStreamSnapshot<T> | undefined;
  set: (streamKey: string, snapshot: TGStreamSnapshot<T>) => void;
  patchMessage: (id: number, updater: (msg: T) => T) => void;
  patchAllMessages: (updater: (msg: T) => T) => void;
  removeMessage: (id: number) => void;
  invalidateMatching: (predicate: (streamKey: string) => boolean) => number;
  clear: () => void;
}

export interface IncomingMessageCacheInvalidationInput {
  streamKey: string;
  senderKey: string;
  accountId: number;
  hasOtpCode: boolean;
}

/**
 * 判断新邮件到达时某个会话快照缓存 key 是否需要精准失效，
 * 避免任意一封无关新邮件清空全部数十个联系人缓存导致下次点选重现加载延迟。
 */
export function shouldInvalidateStreamKeyForIncomingMessage(
  input: IncomingMessageCacheInvalidationInput
): boolean {
  const { streamKey, senderKey, accountId, hasOtpCode } = input;
  if (!streamKey) return false;
  if (senderKey && streamKey.startsWith(`sender:${senderKey}|`)) {
    return true;
  }
  if (accountId > 0 && streamKey.startsWith(`channel:${accountId}|`)) {
    return true;
  }
  if (hasOtpCode && streamKey.startsWith('otp_bot|')) {
    return true;
  }
  return false;
}

/**
 * 轻量 LRU 会话首屏消息快照缓存：
 * 支持最近浏览过的发件人会话在来回切换时 0ms 瞬开并首帧直达最底部，同时与星标、已读、删除、翻译等乐观更新保持实时同步。
 */
export function createTGStreamSnapshotCache<T extends { id: number }>(
  maxEntries = 24
): TGStreamSnapshotCache<T> {
  const limit = Math.max(1, maxEntries);
  const store = new Map<string, TGStreamSnapshot<T>>();

  const get = (streamKey: string): TGStreamSnapshot<T> | undefined => {
    if (!streamKey) return undefined;
    const hit = store.get(streamKey);
    if (!hit) return undefined;
    store.delete(streamKey);
    store.set(streamKey, hit);
    return hit;
  };

  const set = (streamKey: string, snapshot: TGStreamSnapshot<T>): void => {
    if (!streamKey) return;
    if (store.has(streamKey)) {
      store.delete(streamKey);
    } else if (store.size >= limit) {
      const oldest = store.keys().next().value;
      if (oldest !== undefined) {
        store.delete(oldest);
      }
    }
    store.set(streamKey, snapshot);
  };

  const patchMessage = (id: number, updater: (msg: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      if (snap.items.some((m) => m.id === id)) {
        store.set(key, {
          ...snap,
          items: snap.items.map((m) => (m.id === id ? updater(m) : m)),
        });
      }
    }
  };

  const patchAllMessages = (updater: (msg: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      store.set(key, {
        ...snap,
        items: snap.items.map(updater),
      });
    }
  };

  const removeMessage = (id: number): void => {
    for (const [key, snap] of store.entries()) {
      const nextItems = snap.items.filter((m) => m.id !== id);
      if (nextItems.length !== snap.items.length) {
        store.set(key, {
          items: nextItems,
          total: Math.max(
            0,
            snap.total - (snap.items.length - nextItems.length)
          ),
        });
      }
    }
  };

  const invalidateMatching = (
    predicate: (streamKey: string) => boolean
  ): number => {
    let removed = 0;
    for (const key of Array.from(store.keys())) {
      if (predicate(key)) {
        store.delete(key);
        removed += 1;
      }
    }
    return removed;
  };

  const clear = (): void => {
    store.clear();
  };

  return {
    get,
    set,
    patchMessage,
    patchAllMessages,
    removeMessage,
    invalidateMatching,
    clear,
  };
}

export interface TGStreamScopeParams {
  chatIdentity: string;
  chatKind?: 'sender' | 'channel' | 'otp_bot' | null;
  viewMode?: 'sender' | 'channel';
  accountScopeId?: number;
  channelFilter?: string;
  search?: string;
}

/**
 * 构建唯一标识当前 TeleMail 对话流查询作用域的 Key。
 */
export function buildTGStreamScopeKey(params: TGStreamScopeParams): string {
  const identity = (params.chatIdentity || '').trim();
  if (!identity) return '';

  const kind = params.chatKind || null;
  let effectiveAccountScope = 0;
  if (kind === 'otp_bot') {
    effectiveAccountScope =
      params.viewMode === 'channel' ? 0 : params.accountScopeId || 0;
  } else if (kind === 'sender') {
    effectiveAccountScope = params.accountScopeId || 0;
  }

  const rawFilter = (params.channelFilter || '').trim();
  const effectiveFilter =
    kind === 'channel' && (rawFilter === 'otp' || rawFilter === 'starred')
      ? rawFilter
      : 'all';

  const normalizedSearch = (params.search || '').trim();
  return `${identity}|acc:${effectiveAccountScope}|flt:${effectiveFilter}|q:${normalizedSearch}`;
}

export interface RoomStreamSnapshotInput<T> {
  activeChatIdentity: string;
  targetScopeKey: string;
  loadedChatIdentity: string;
  loadedScopeKey: string;
  loadingChat: boolean;
  messagesDesc: T[];
  totalChatMessages: number;
}

export interface RoomStreamSnapshot<T> {
  isCrossChatPending: boolean;
  isScopePending: boolean;
  effectiveLoading: boolean;
  visibleMessagesDesc: T[];
  visibleTotal: number;
}

const EMPTY_MESSAGES: never[] = [];

export function resolveActiveRoomStreamSnapshot<T>(
  input: RoomStreamSnapshotInput<T>
): RoomStreamSnapshot<T> {
  const {
    activeChatIdentity,
    targetScopeKey,
    loadedChatIdentity,
    loadedScopeKey,
    loadingChat,
    messagesDesc,
    totalChatMessages,
  } = input;

  if (!activeChatIdentity || !targetScopeKey) {
    return {
      isCrossChatPending: false,
      isScopePending: false,
      effectiveLoading: false,
      visibleMessagesDesc: EMPTY_MESSAGES as T[],
      visibleTotal: 0,
    };
  }

  const isCrossChatPending = loadedChatIdentity !== activeChatIdentity;
  const isScopePending = loadedScopeKey !== targetScopeKey;

  return {
    isCrossChatPending,
    isScopePending,
    effectiveLoading: loadingChat || isScopePending,
    visibleMessagesDesc: isCrossChatPending
      ? (EMPTY_MESSAGES as T[])
      : messagesDesc,
    visibleTotal: isCrossChatPending ? 0 : totalChatMessages,
  };
}

export interface StreamScrollTrackerState {
  settledScopeKey: string;
  prevLatestId: number;
  lastHandledFocusNonce: number;
}

export interface StreamScrollDecisionInput {
  tracker: StreamScrollTrackerState;
  chatIdentity: string;
  scopeKey: string;
  loading: boolean;
  orderedMessageIds: readonly number[];
  hasPrependAnchor: boolean;
  focusedMessageTarget?: { id: number; nonce: number } | null;
  stickToBottom: boolean;
  distFromBottom: number;
}

export type StreamLayoutScrollAction =
  | { kind: 'none' }
  | { kind: 'wait_scope_ready' }
  | { kind: 'restore_prepend_anchor' }
  | { kind: 'reset_to_bottom' }
  | { kind: 'focus_target'; targetId: number; nonce: number }
  | { kind: 'smooth_to_bottom' }
  | { kind: 'increment_new_below' };

export interface StreamScrollDecisionResult {
  nextTracker: StreamScrollTrackerState;
  action: StreamLayoutScrollAction;
}

export function decideStreamLayoutScrollAction(
  input: StreamScrollDecisionInput
): StreamScrollDecisionResult {
  const {
    tracker,
    chatIdentity,
    scopeKey,
    loading,
    orderedMessageIds,
    hasPrependAnchor,
    focusedMessageTarget,
    stickToBottom,
    distFromBottom,
  } = input;

  if (!chatIdentity || !scopeKey) {
    return {
      nextTracker: {
        settledScopeKey: '',
        prevLatestId: 0,
        lastHandledFocusNonce: tracker.lastHandledFocusNonce,
      },
      action: { kind: 'none' },
    };
  }

  if (hasPrependAnchor) {
    return {
      nextTracker: tracker,
      action: { kind: 'restore_prepend_anchor' },
    };
  }

  const latestId =
    orderedMessageIds.length > 0
      ? orderedMessageIds[orderedMessageIds.length - 1]
      : 0;

  const hasPendingFocus = Boolean(
    !loading &&
      focusedMessageTarget &&
      focusedMessageTarget.nonce !== tracker.lastHandledFocusNonce &&
      orderedMessageIds.includes(focusedMessageTarget.id)
  );

  if (tracker.settledScopeKey !== scopeKey) {
    if (loading) {
      return {
        nextTracker: tracker,
        action: { kind: 'wait_scope_ready' },
      };
    }

    if (hasPendingFocus && focusedMessageTarget) {
      return {
        nextTracker: {
          settledScopeKey: scopeKey,
          prevLatestId: latestId,
          lastHandledFocusNonce: focusedMessageTarget.nonce,
        },
        action: {
          kind: 'focus_target',
          targetId: focusedMessageTarget.id,
          nonce: focusedMessageTarget.nonce,
        },
      };
    }

    return {
      nextTracker: {
        settledScopeKey: scopeKey,
        prevLatestId: latestId,
        lastHandledFocusNonce: tracker.lastHandledFocusNonce,
      },
      action: { kind: 'reset_to_bottom' },
    };
  }

  if (hasPendingFocus && focusedMessageTarget) {
    return {
      nextTracker: {
        settledScopeKey: tracker.settledScopeKey,
        prevLatestId: Math.max(tracker.prevLatestId, latestId),
        lastHandledFocusNonce: focusedMessageTarget.nonce,
      },
      action: {
        kind: 'focus_target',
        targetId: focusedMessageTarget.id,
        nonce: focusedMessageTarget.nonce,
      },
    };
  }

  if (!loading && latestId > tracker.prevLatestId) {
    const nextTracker: StreamScrollTrackerState = {
      settledScopeKey: tracker.settledScopeKey,
      prevLatestId: latestId,
      lastHandledFocusNonce: tracker.lastHandledFocusNonce,
    };
    if (stickToBottom || distFromBottom < 260) {
      return {
        nextTracker,
        action: { kind: 'smooth_to_bottom' },
      };
    }
    return {
      nextTracker,
      action: { kind: 'increment_new_below' },
    };
  }

  return {
    nextTracker: tracker,
    action: { kind: 'none' },
  };
}

export interface ScrollStickinessInput {
  prevStickToBottom: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  lastKnownScrollHeight: number;
  lastKnownClientHeight: number;
}

export function shouldKeepStickToBottomOnScroll(
  input: ScrollStickinessInput
): boolean {
  const {
    prevStickToBottom,
    scrollTop,
    scrollHeight,
    clientHeight,
    lastKnownScrollHeight,
    lastKnownClientHeight,
  } = input;

  const distFromBottom = scrollHeight - scrollTop - clientHeight;
  const grewByAsyncContent =
    lastKnownScrollHeight > 0 && scrollHeight > lastKnownScrollHeight + 4;
  const shrunkByViewportResize =
    lastKnownClientHeight > 0 && clientHeight < lastKnownClientHeight - 2;

  if ((grewByAsyncContent || shrunkByViewportResize) && prevStickToBottom) {
    return true;
  }
  return distFromBottom < 140;
}

export type BodyToggleScrollMode = 'expand' | 'collapse' | 'auto';

export interface BodyToggleScrollAnchor {
  messageId: number;
  mode: BodyToggleScrollMode;
  /** 操作前消息节点顶部相对于滚动容器视口顶部的偏移 (msgRect.top - scrollRect.top) */
  beforeTopOffset: number;
  /** 操作前消息节点底部相对于滚动容器视口顶部的偏移 (msgRect.bottom - scrollRect.top) */
  beforeBottomOffset: number;
}

export interface BodyToggleScrollCalcInput {
  mode: BodyToggleScrollMode;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  beforeTopOffset: number;
  beforeBottomOffset: number;
  afterTopOffset: number;
  afterHeight: number;
  viewportPadding?: number;
}

/**
 * 计算单条消息原位「展开正文 / 收起正文 / 切换译文或排版」提交后的目标 scrollTop：
 * - 展开（expand）：锁定该消息顶部在视口中的纵坐标不变，使展开内容顺滑向下延伸，不跳往底部最新邮件；
 * - 收起（collapse）：
 *   1) 若收起前消息顶部已在视口内（>= pad），保持顶部原位不动、底边自然向上收拢；
 *   2) 若用户已下滑至长邮件尾部点击收起（顶部已滚出视口上方 < pad），以点击前的消息底边为基准保持操作按钮
 *      尽量留在指针原位，并夹紧到视口可见区内（矮视口装不下整卡时对齐顶部留白 pad），彻底消除收起后因
 *      Shadow DOM / 文本高度坍缩与浏览器触底钳制导致的“自动跳到最新邮件”。
 */
export function computeBodyToggleScrollTop(
  input: BodyToggleScrollCalcInput
): number {
  const pad = input.viewportPadding ?? 16;
  const maxScrollTop = Math.max(0, input.scrollHeight - input.clientHeight);
  if (input.clientHeight <= 0) {
    return Math.max(0, Math.min(maxScrollTop, input.scrollTop));
  }

  const beforeHeight = Math.max(
    0,
    input.beforeBottomOffset - input.beforeTopOffset
  );
  const effectiveMode: 'expand' | 'collapse' =
    input.mode === 'auto'
      ? input.afterHeight < beforeHeight - 4
        ? 'collapse'
        : 'expand'
      : input.mode;

  let targetTopOffset: number;
  if (effectiveMode === 'expand') {
    targetTopOffset = input.beforeTopOffset;
  } else if (input.beforeTopOffset >= pad) {
    targetTopOffset = input.beforeTopOffset;
  } else {
    const rawTop = input.beforeBottomOffset - input.afterHeight;
    const availHeight = input.clientHeight - pad * 2;
    targetTopOffset =
      input.afterHeight <= availHeight
        ? Math.min(
            Math.max(rawTop, pad),
            input.clientHeight - pad - input.afterHeight
          )
        : pad;
  }

  const delta = input.afterTopOffset - targetTopOffset;
  return Math.max(0, Math.min(maxScrollTop, input.scrollTop + delta));
}

export type PaneResizeScrollAnchor =
  | {
      mode: 'bottom';
      streamKey: string;
      settleUntil: number;
    }
  | {
      mode: 'top';
      streamKey: string;
      settleUntil: number;
    }
  | {
      mode: 'message';
      streamKey: string;
      anchorMessageId: number;
      beforeTopOffset: number;
      settleUntil: number;
    };

export interface ComputePaneResizeScrollInput {
  anchor: PaneResizeScrollAnchor;
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  currentAnchorTopOffset?: number | null;
}

/**
 * 计算左/右分栏开合或拖拽调宽期间中栏消息视口的目标 scrollTop：
 * - bottom：贴底阅读态下始终紧跟最新底部，消除关闭右栏上漂与结束帧猛跳；
 * - top：已滚动至顶部阅读开头时牢牢锁定 0，不被短对话误判拽回底部；
 * - message：历史浏览态锁定当前首条可见消息相对视口顶部的纵坐标，完全抵消上方消息重排折行带来的高度差。
 */
export function computePaneResizeAnchorScrollTop(
  input: ComputePaneResizeScrollInput
): number | null {
  const {
    anchor,
    currentScrollTop,
    scrollHeight,
    clientHeight,
    currentAnchorTopOffset,
  } = input;
  if (clientHeight <= 0) return null;
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  if (anchor.mode === 'bottom') {
    return maxScrollTop;
  }
  if (anchor.mode === 'top') {
    return 0;
  }
  if (
    currentAnchorTopOffset === null ||
    currentAnchorTopOffset === undefined ||
    !Number.isFinite(currentAnchorTopOffset)
  ) {
    return null;
  }
  const delta = currentAnchorTopOffset - anchor.beforeTopOffset;
  return Math.max(0, Math.min(maxScrollTop, currentScrollTop + delta));
}

export interface RichCollapseStateInput {
  collapsible: boolean;
  forceCollapsible: boolean;
  measuredHeight: number;
  collapseTriggerHeight: number;
  collapseMaxHeight: number;
  prevIsLong: boolean;
}

/**
 * 富文本长消息折叠态滞回判定：
 * - 非折叠态需超过 collapseTriggerHeight 才触发折叠；
 * - 已折叠后仅当高度回落至 collapseMaxHeight - 16 以下时才退出折叠，
 *   防止右栏开合引起 zoom/折行微变在临界高度反复翻转折叠遮罩与展开按钮。
 */
export function resolveStableRichCollapseState(
  input: RichCollapseStateInput
): boolean {
  if (!input.collapsible) return false;
  if (input.forceCollapsible) return true;
  const h = Number.isFinite(input.measuredHeight) ? input.measuredHeight : 0;
  if (input.prevIsLong) {
    const releaseThreshold = Math.max(0, input.collapseMaxHeight - 16);
    return h > releaseThreshold;
  }
  return h > input.collapseTriggerHeight;
}

export interface ReadingScrollAnchor {
  streamKey: string;
  messageId: number;
  topOffset: number;
}

export interface ComputeReadingAnchorScrollInput {
  anchor: ReadingScrollAnchor;
  currentScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  currentAnchorTopOffset?: number | null;
}

export function computeReadingAnchorScrollTop(
  input: ComputeReadingAnchorScrollInput
): number | null {
  const {
    anchor,
    currentScrollTop,
    scrollHeight,
    clientHeight,
    currentAnchorTopOffset,
  } = input;
  if (clientHeight <= 0) return null;
  if (
    currentAnchorTopOffset === null ||
    currentAnchorTopOffset === undefined ||
    !Number.isFinite(currentAnchorTopOffset)
  ) {
    return null;
  }
  const delta = currentAnchorTopOffset - anchor.topOffset;
  if (Math.abs(delta) < 1) {
    return null;
  }
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  return Math.max(0, Math.min(maxScrollTop, currentScrollTop + delta));
}
