// 已渲染邮件正文与模块级缓存的运行时内存预算。
//
// 背景：每封 HTML 邮件在 NativeRichMailBody 里都用 DOMParser 解析成一份独立文档，
// 再把节点搬进 Shadow DOM。只要这份渲染结果还被引用，解析文档与它的事件监听、
// 排版对象就会一直留在 WebContent 进程里。仅靠换会话卸载组件不够稳：
// 组件偶尔被上层缓存/闭包留住时，正文就跟着跨会话累积。
//
// 这里做三件事：
// 1. 登记每份已渲染正文，给一个 LRU 顺序与作用域（会话 / 线程 / 单封）；
// 2. 超出预算时按最久未使用顺序释放，释放后组件回退为轻量占位，进入视口再重建；
// 3. 切换作用域与宿主「释放内存」时按作用域整批释放，并让各调用方注册的缓存裁剪函数一起跑。

export interface RenderedBodyHandle {
  /** 稳定标识：同一份正文重复挂载时替换旧句柄 */
  id: string;
  /** 所属作用域（会话标识 / 线程标识 / 单封标识），切换作用域时整批释放 */
  scope: string;
  /** 释放渲染结果，返回是否真的释放了内容 */
  release: () => boolean;
  /** 是否仍持有渲染结果 */
  isLive: () => boolean;
  /**
   * 几何可见性：按调用瞬间的布局矩形判断是否在视口（含预读余量）内。
   * 不依赖 IntersectionObserver：不同 WebKit 版本对视口内正文的上报时机与裁剪口径
   * 并不一致，用矩形自行判断才能保证预算在真实窗口里同样生效。
   */
  isVisible?: () => boolean;
}

export interface MemoryReleaseStats {
  releasedBodies: number;
  releasedCaches: number;
}

export const DEFAULT_MAX_LIVE_RENDERED_BODIES = 12;

/** 宿主「释放内存」完成后广播的事件名，供各视图弹出轻提示 */
export const MEMORY_RELEASED_EVENT = 'maillite:memory-released';

const handles = new Map<string, RenderedBodyHandle>();
const visibleIds = new Set<string>();
const releasers = new Set<() => number>();

let maxLiveRenderedBodies = DEFAULT_MAX_LIVE_RENDERED_BODIES;
let currentScope = '';
let enforceTimer: ReturnType<typeof setTimeout> | null = null;

// 预算回收延迟到下一轮空闲：先让 IntersectionObserver 报告视口可见性，
// 避免刚进入会话时把屏幕上的正文当成「最久未使用」回收掉，造成可见闪烁。
const BUDGET_ENFORCE_DELAY_MS = 260;

function scheduleBudgetEnforcement(): void {
  if (enforceTimer !== null) return;
  if (typeof setTimeout !== 'function') {
    enforceRenderedBodyBudget();
    return;
  }
  enforceTimer = setTimeout(() => {
    enforceTimer = null;
    enforceRenderedBodyBudget();
  }, BUDGET_ENFORCE_DELAY_MS);
}

// 可见性判定：几何优先（调用瞬间的真实布局），IO 上报作为兜底。
function handleIsVisible(handle: RenderedBodyHandle): boolean {
  if (visibleIds.has(handle.id)) return true;
  if (typeof handle.isVisible !== 'function') return false;
  try {
    return handle.isVisible();
  } catch {
    return false;
  }
}

const liveCount = (): number => {
  let count = 0;
  for (const handle of handles.values()) {
    if (safeIsLive(handle)) count += 1;
  }
  return count;
};

function safeIsLive(handle: RenderedBodyHandle): boolean {
  try {
    return handle.isLive();
  } catch {
    return false;
  }
}

function safeRelease(handle: RenderedBodyHandle): boolean {
  try {
    return handle.release();
  } catch {
    return false;
  }
}

/** 调整同一时刻允许挂载的正文数量；传 0 或负数视为不限制。 */
export function setMaxLiveRenderedBodies(next: number): void {
  maxLiveRenderedBodies =
    typeof next === 'number' && Number.isFinite(next) && next > 0
      ? Math.floor(next)
      : 0;
  scheduleBudgetEnforcement();
}

export function getMaxLiveRenderedBodies(): number {
  return maxLiveRenderedBodies;
}

export function getRenderScope(): string {
  return currentScope;
}

/**
 * 切换渲染作用域：把其它作用域已渲染的正文一次性释放。
 * 返回本次释放的正文数量。
 */
export function setRenderScope(scope: string, releasePrevious = true): number {
  const next = scope || '';
  if (next === currentScope) return 0;
  currentScope = next;
  if (!releasePrevious) return 0;
  return releaseRenderedBodies({ exceptScope: next });
}

/**
 * 登记一份已渲染正文。返回注销函数；注销只影响本次登记，句柄被后续登记替换时注销无效。
 */
export function registerRenderedBody(
  handle: RenderedBodyHandle
): () => void {
  if (!handle || !handle.id) return () => {};
  handles.delete(handle.id);
  handles.set(handle.id, handle);
  scheduleBudgetEnforcement();
  return () => {
    if (handles.get(handle.id) === handle) {
      handles.delete(handle.id);
      visibleIds.delete(handle.id);
    }
  };
}

/**
 * 上报某份正文是否处于视口（含预读余量）内。
 * 预算回收时跳过视口内的正文，避免「刚释放就被重建」的抖动。
 */
export function setRenderedBodyVisible(id: string, visible: boolean): void {
  if (!id) return;
  if (visible) {
    visibleIds.add(id);
  } else {
    visibleIds.delete(id);
  }
}

export function isRenderedBodyVisible(id: string): boolean {
  return visibleIds.has(id);
}

/** 把句柄移到 LRU 队尾，表示刚被使用过，不优先释放。 */
export function touchRenderedBody(id: string): void {
  const handle = handles.get(id);
  if (!handle) return;
  handles.delete(id);
  handles.set(id, handle);
}

export interface ReleaseRenderedBodiesOptions {
  /** 只释放该作用域的正文 */
  scope?: string;
  /** 释放除该作用域之外的正文 */
  exceptScope?: string;
  /** 最多释放多少份，不传表示不限制 */
  limit?: number;
  /** 跳过视口内的正文（预算回收使用） */
  skipVisible?: boolean;
}

/** 按条件释放已渲染正文，返回实际释放的数量。 */
export function releaseRenderedBodies(
  options: ReleaseRenderedBodiesOptions = {}
): number {
  const { scope, exceptScope, limit, skipVisible } = options;
  let released = 0;
  for (const handle of Array.from(handles.values())) {
    if (scope !== undefined && handle.scope !== scope) continue;
    if (exceptScope !== undefined && handle.scope === exceptScope) continue;
    if (limit !== undefined && limit >= 0 && released >= limit) break;
    if (skipVisible && handleIsVisible(handle)) continue;
    if (!safeIsLive(handle)) continue;
    if (safeRelease(handle)) released += 1;
  }
  return released;
}

/** 立即执行一次预算回收（测试与宿主主动释放时使用），返回释放的正文数量。 */
export function enforceRenderedBodyBudgetNow(): number {
  return enforceRenderedBodyBudget();
}

function enforceRenderedBodyBudget(): number {
  if (maxLiveRenderedBodies <= 0) return 0;
  let excess = liveCount() - maxLiveRenderedBodies;
  if (excess <= 0) return 0;
  let released = 0;
  for (const handle of Array.from(handles.values())) {
    if (excess <= 0) break;
    // 视口内的正文保持挂载：宁可短暂超出预算，也不要在屏幕上反复销毁重建
    if (handleIsVisible(handle)) continue;
    if (!safeIsLive(handle)) continue;
    if (safeRelease(handle)) {
      excess -= 1;
      released += 1;
    }
  }
  return released;
}

export function countVisibleRenderedBodies(): number {
  let count = 0;
  for (const handle of handles.values()) {
    if (!safeIsLive(handle)) continue;
    if (handleIsVisible(handle)) count += 1;
  }
  return count;
}

export function countLiveRenderedBodies(): number {
  return liveCount();
}

export function getRenderedBodyStats(): {
  registered: number;
  live: number;
  visible: number;
  max: number;
  scope: string;
} {
  return {
    registered: handles.size,
    live: liveCount(),
    visible: countVisibleRenderedBodies(),
    max: maxLiveRenderedBodies,
    scope: currentScope,
  };
}

/**
 * 注册需要随「释放内存」一起裁剪的缓存清理函数。
 * 返回值用于注销（组件卸载时调用）。
 */
export function registerMemoryReleaser(releaser: () => number): () => void {
  if (typeof releaser !== 'function') return () => {};
  releasers.add(releaser);
  return () => {
    releasers.delete(releaser);
  };
}

export interface ReleaseRuntimeMemoryOptions {
  /**
   * 是否跳过视口内（含预读余量）的正文，默认 true。
   * 屏幕上正在看的内容立即释放再重建只会白费 CPU 并造成闪动，
   * 因此「释放内存」只回收看不到的正文，可见部分保持原样。
   */
  skipVisible?: boolean;
}

/** 释放已渲染正文并执行所有注册的缓存裁剪，返回释放计数。 */
export function releaseRuntimeMemory(
  options: ReleaseRuntimeMemoryOptions = {}
): MemoryReleaseStats {
  const skipVisible = options.skipVisible !== false;
  const releasedBodies = releaseRenderedBodies({ skipVisible });
  let releasedCaches = 0;
  for (const releaser of Array.from(releasers)) {
    try {
      const freed = releaser();
      if (typeof freed === 'number' && Number.isFinite(freed) && freed > 0) {
        releasedCaches += freed;
      }
    } catch {
      // 单个裁剪函数异常不影响其余释放
    }
  }
  return { releasedBodies, releasedCaches };
}

export function notifyMemoryReleased(stats: MemoryReleaseStats): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  if (typeof CustomEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(MEMORY_RELEASED_EVENT, { detail: stats }));
  } catch {
    // 事件广播失败时不影响内存释放本身
  }
}

/** 仅测试使用：清空登记表、缓存裁剪回调并复位预算上限。 */
export function resetRenderMemoryForTests(): void {
  if (enforceTimer !== null) {
    clearTimeout(enforceTimer);
    enforceTimer = null;
  }
  handles.clear();
  visibleIds.clear();
  releasers.clear();
  currentScope = '';
  maxLiveRenderedBodies = DEFAULT_MAX_LIVE_RENDERED_BODIES;
}
