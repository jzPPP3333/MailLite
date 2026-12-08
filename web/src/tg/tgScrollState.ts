import type { ActiveChatTarget, TGFolderFilter, TGViewMode } from './TelegramChatList';

export interface BuildTGStreamKeyParams {
  target: ActiveChatTarget | null;
  viewMode: TGViewMode;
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
    const scope = viewMode === 'sender' && accountScopeId > 0 ? accountScopeId : 0;
    return `otp_bot|scope:${scope}|filter:otp|q:${cleanSearch}`;
  }
  if (target.kind === 'channel') {
    const chFilter = folder === 'otp' || folder === 'starred' ? folder : 'all';
    return `channel:${target.accountId}|scope:${target.accountId}|filter:${chFilter}|q:${cleanSearch}`;
  }
  const scope = accountScopeId > 0 ? accountScopeId : 0;
  return `sender:${target.senderKey}|scope:${scope}|filter:all|q:${cleanSearch}`;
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
  if (!params.streamKey || !params.streamReady || params.viewportClientHeight <= 0) {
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

  if (distFromBottom <= 110) {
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

  const scrolledUpFromLastPos =
    lastScrollTop > 0 && scrollTop < lastScrollTop - 2;
  if (scrolledUpFromLastPos) {
    return { stickToBottom: false, farFromBottom };
  }

  return { stickToBottom: distFromBottom <= 110, farFromBottom };
}

export interface TGStreamSnapshot<T extends { id: number }> {
  items: T[];
  total: number;
}

export interface TGStreamSnapshotCache<T extends { id: number }> {
  get: (streamKey: string) => TGStreamSnapshot<T> | undefined;
  set: (streamKey: string, snapshot: TGStreamSnapshot<T>) => void;
  patchMessage: (id: number, updater: (msg: T) => T) => void;
  patchAllMessages: (updater: (msg: T) => T) => void;
  removeMessage: (id: number) => void;
  clear: () => void;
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
          total: Math.max(0, snap.total - (snap.items.length - nextItems.length)),
        });
      }
    }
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
    clear,
  };
}
