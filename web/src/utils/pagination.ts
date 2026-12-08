export interface MergeUniquePageParams<T> {
  prev: readonly T[];
  incoming: readonly T[];
  requestOffset: number;
  total: number;
  pageSize: number;
  getKey: (item: T) => string | number;
}

export interface MergeUniquePageResult<T> {
  items: T[];
  addedCount: number;
  nextOffset: number;
  exhausted: boolean;
}

/**
 * 按唯一键将下一页数据合并进当前已加载列表：
 * 1. 自动过滤因 SSE 实时插入新消息导致 offset 右移而产生的重复项（杜绝 React duplicate key）；
 * 2. 维护单调推进的 nextOffset，并在后端返回空页、不足一页或抵达 total 时标记 exhausted，从根源上杜绝触底自动加载死循环。
 */
export function mergeUniquePage<T>(
  params: MergeUniquePageParams<T>
): MergeUniquePageResult<T> {
  const { prev, incoming, requestOffset, total, pageSize, getKey } = params;
  const safeOffset = Math.max(0, requestOffset);
  const nextOffset = safeOffset + incoming.length;

  if (incoming.length === 0) {
    return {
      items: prev as T[],
      addedCount: 0,
      nextOffset,
      exhausted: true,
    };
  }

  const seen = new Set<string | number>();
  for (const item of prev) {
    seen.add(getKey(item));
  }

  const appended: T[] = [];
  for (const item of incoming) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      appended.push(item);
    }
  }

  const items = appended.length > 0 ? [...prev, ...appended] : (prev as T[]);
  const effectiveTotal = Math.max(0, total);
  const exhausted =
    incoming.length < pageSize ||
    (effectiveTotal > 0 &&
      (items.length >= effectiveTotal || nextOffset >= effectiveTotal));

  return {
    items,
    addedCount: appended.length,
    nextOffset,
    exhausted,
  };
}

/**
 * 计算后台静默刷新（如历史邮件回填同步、系统唤醒自动同步）时的请求窗口大小：
 * 若用户已向下滚动加载多页，尽量一次覆盖已加载深度（受限于后端单次查询上限 maxBackendLimit），避免静默刷新把列表截断回第一页。
 */
export function computeSilentRefreshLimit(
  currentLoadedCount: number,
  pageSize: number,
  maxBackendLimit: number
): number {
  if (currentLoadedCount <= pageSize) return pageSize;
  return Math.min(maxBackendLimit, currentLoadedCount);
}

/**
 * 合并后台静默刷新的头部最新快照与用户已深滚超过后端单次上限的尾部条目。
 */
export function mergeSilentRefreshSnapshot<T>(params: {
  prev: readonly T[];
  freshHead: readonly T[];
  total: number;
  pageSize: number;
  requestedLimit: number;
  maxBackendLimit: number;
  getKey: (item: T) => string | number;
  excludeKeys?: ReadonlySet<string | number>;
}): { items: T[]; nextOffset: number; exhausted: boolean } {
  const {
    prev,
    freshHead,
    total,
    pageSize,
    requestedLimit,
    maxBackendLimit,
    getKey,
    excludeKeys,
  } = params;

  const filteredHead = excludeKeys
    ? freshHead.filter((item) => !excludeKeys.has(getKey(item)))
    : [...freshHead];

  const effectiveTotal = Math.max(0, total);

  if (prev.length <= maxBackendLimit || freshHead.length < maxBackendLimit) {
    const exhausted =
      freshHead.length < Math.max(pageSize, requestedLimit) ||
      (effectiveTotal > 0 && filteredHead.length >= effectiveTotal) ||
      effectiveTotal === 0;
    return {
      items: filteredHead,
      nextOffset: filteredHead.length,
      exhausted,
    };
  }

  const seen = new Set<string | number>();
  const merged: T[] = [];
  for (const item of filteredHead) {
    const key = getKey(item);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }

  for (let i = maxBackendLimit; i < prev.length; i++) {
    const item = prev[i];
    const key = getKey(item);
    if (excludeKeys?.has(key)) continue;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(item);
    }
  }

  const capped =
    effectiveTotal > 0 && merged.length > effectiveTotal
      ? merged.slice(0, effectiveTotal)
      : merged;

  return {
    items: capped,
    nextOffset: capped.length,
    exhausted: effectiveTotal === 0 || capped.length >= effectiveTotal,
  };
}

/**
 * 判断向下滚动列表是否接近底部，用于触发下一批自动加载。
 */
export function shouldAutoLoadNextOnScroll(params: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  thresholdPx?: number;
  hasMore: boolean;
  loading: boolean;
  loadingMore: boolean;
  failed?: boolean;
}): boolean {
  const {
    scrollTop,
    scrollHeight,
    clientHeight,
    thresholdPx = 200,
    hasMore,
    loading,
    loadingMore,
    failed = false,
  } = params;
  if (!hasMore || loading || loadingMore || failed) return false;
  if (clientHeight <= 0 || scrollHeight <= 0) return false;
  const distFromBottom = scrollHeight - scrollTop - clientHeight;
  return distFromBottom <= thresholdPx;
}

/**
 * 判断正序对话流（如 TeleMail 气泡流）向上滚动是否接近顶部，用于无跳动自动加载更早历史邮件。
 * 严格要求当前会话已完成初始滚底、容器可滚动且用户正在向上滚动（scrollTop < prevScrollTop），防止刚进入会话时误触发。
 */
export function shouldAutoLoadOlderOnScrollUp(params: {
  scrollTop: number;
  prevScrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  thresholdPx?: number;
  chatReady: boolean;
  hasMore: boolean;
  loading: boolean;
  loadingOlder: boolean;
  failed?: boolean;
}): boolean {
  const {
    scrollTop,
    prevScrollTop,
    scrollHeight,
    clientHeight,
    thresholdPx = 120,
    chatReady,
    hasMore,
    loading,
    loadingOlder,
    failed = false,
  } = params;
  if (!chatReady || !hasMore || loading || loadingOlder || failed) return false;
  if (clientHeight <= 0 || scrollHeight <= clientHeight + 24) return false;
  if (scrollTop >= prevScrollTop) return false;
  return scrollTop <= thresholdPx;
}
