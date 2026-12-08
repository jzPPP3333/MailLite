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
 * 当切换联系人/频道/验证码箱、切换多邮箱过滤范围、切换频道子筛选或变更会话内搜索词时，
 * Scope Key 均会变化，用于精确对齐异步返回的列表数据归属并在新列表就绪时可靠滚到底部。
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

/**
 * 计算当前激活会话传给气泡流与右侧信息栏的一致性视图快照：
 * - 跨会话切换尚未返回新会话首屏数据时，立即隔离上一会话残留气泡与附件，避免跨会话错位闪现；
 * - 在父组件 useEffect 尚未异步置位 loadingChat 的首帧渲染期，通过 loadedScopeKey !== targetScopeKey
 *   同步给出 effectiveLoading = true，彻底阻断子组件 useLayoutEffect 在旧短对话 DOM 上抢跑消费置底状态。
 */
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
    visibleMessagesDesc: isCrossChatPending ? (EMPTY_MESSAGES as T[]) : messagesDesc,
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

/**
 * 决策对话流 useLayoutEffect 在每次提交后的滚动行为（纯函数）。
 */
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

  // 切换到新会话或新的过滤/搜索作用域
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

  // 同一已就绪作用域内触发显式消息定位跳转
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

  // 同一已就绪作用域内收到或发出更新的底部消息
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

/**
 * 在 onScroll 事件中计算是否继续维持底部吸附（stickToBottom）：
 * - 若 scrollHeight 刚因异步图片/富文本撑高而陡增，或 clientHeight 因底部回复框长高而收缩，
 *   保持原有的底部吸附状态不被瞬时增大的 distFromBottom 误判为用户手动上滑；
 * - 其余正常滚动按距离底部 < 140px 判定吸附。
 */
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
