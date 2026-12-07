export interface SandboxFrameSlot {
  key: string;
  identity: string;
  src: string;
  title: string;
  dark: boolean;
  ready: boolean;
}

export type SandboxSlotVisibility =
  | 'foreground'
  | 'preload_under_backdrop'
  | 'immediate_active';

/**
 * 解析沙箱帧所属的邮件内容身份标识（同一封邮件切换主题/译文/外链图时 identity 相同；切换到另一封邮件时 identity 改变）
 */
export function resolveFrameIdentity(
  frameKey: string,
  explicitIdentity?: string
): string {
  const trimmed = (explicitIdentity || '').trim();
  if (trimmed) return trimmed;
  const dashIdx = frameKey.indexOf('-');
  return dashIdx > 0 ? frameKey.slice(0, dashIdx) : frameKey;
}

/**
 * 计算沙箱 iframe 槽位状态转移：
 * - 同一封邮件内切换显示参数（如日夜主题、译文/双语、显示图片）时，保留顶层已就绪旧帧做双缓冲零闪烁换肤；
 * - 跨邮件切换（identity 变化）时，立即卸载上一封邮件旧帧，彻底杜绝“表头已切到新邮件、正文仍残留上一封旧邮件等待外链图片 onload”的错位延迟。
 */
export function transitionSandboxSlots(
  prevSlots: readonly SandboxFrameSlot[],
  nextInput: Omit<SandboxFrameSlot, 'ready'>
): SandboxFrameSlot[] {
  const lastReady = [...prevSlots].reverse().find((s) => s.ready);
  if (lastReady && lastReady.key === nextInput.key) {
    return [lastReady];
  }

  const nextSlot: SandboxFrameSlot = {
    ...nextInput,
    ready: false,
  };

  const isSameMail = Boolean(
    lastReady && lastReady.identity === nextInput.identity
  );
  return isSameMail && lastReady ? [lastReady, nextSlot] : [nextSlot];
}

/**
 * 标记指定沙箱槽位加载完成并收敛冗余旧帧
 */
export function commitSandboxSlotReady(
  prevSlots: readonly SandboxFrameSlot[],
  readyKey: string
): SandboxFrameSlot[] {
  const idx = prevSlots.findIndex((s) => s.key === readyKey);
  if (idx === -1) return [...prevSlots];
  if (prevSlots[idx].ready && prevSlots.length === 1) {
    return [...prevSlots];
  }

  const updated = prevSlots.map((s) =>
    s.key === readyKey ? { ...s, ready: true } : s
  );
  const latest = updated[updated.length - 1];
  if (idx === updated.length - 1) {
    return [latest];
  }
  // 仅当后续待加载帧仍属同一封邮件时保留刚就绪帧作为过渡背景；若已切往其他邮件则只保留最新邮件帧
  if (updated[idx].identity === latest.identity) {
    return [updated[idx], latest];
  }
  return [latest];
}

/**
 * 计算单个沙箱帧的可见性层级：
 * - 已就绪帧置于顶层 foreground；
 * - 同封邮件换参且存在顶层旧帧保底时，新帧置于底层 preload_under_backdrop 预渲染；
 * - 首次打开或跨邮件切换无旧帧遮挡时，直接作为 immediate_active (opacity-100) 呈现，
 *   让本地几毫秒内返回的 HTML 文本排版首帧即刻可见并支持滚轮滚动，无需等待慢速外链图片触发 window.onload。
 */
export function computeSandboxSlotVisibility(
  slot: SandboxFrameSlot,
  hasReadyBackdrop: boolean
): SandboxSlotVisibility {
  if (slot.ready) return 'foreground';
  if (hasReadyBackdrop) return 'preload_under_backdrop';
  return 'immediate_active';
}

export interface MessageDetailCache<T extends { id: number }> {
  get: (id: number) => T | undefined;
  set: (detail: T) => T;
  patch: (id: number, updater: (prev: T) => T) => void;
  patchAll: (updater: (prev: T) => T) => void;
  delete: (id: number) => void;
  clear: () => void;
  size: () => number;
  fetchOrReuse: (
    id: number,
    loader: (id: number) => Promise<T>,
    forceRefresh?: boolean
  ) => Promise<T>;
}

/**
 * 创建带 LRU 淘汰与并发 In-Flight 请求去重合并的客户端邮件详情缓存
 */
export function createMessageDetailCache<T extends { id: number }>(
  maxEntries = 80
): MessageDetailCache<T> {
  const limit = Math.max(1, maxEntries);
  const store = new Map<number, T>();
  const inflight = new Map<number, Promise<T>>();
  const pendingPatches = new Map<number, Array<(prev: T) => T>>();

  const enqueuePendingPatch = (id: number, updater: (prev: T) => T): void => {
    const list = pendingPatches.get(id);
    if (list) {
      list.push(updater);
    } else {
      pendingPatches.set(id, [updater]);
    }
  };

  const get = (id: number): T | undefined => {
    const hit = store.get(id);
    if (!hit) return undefined;
    // 刷新 LRU 访问顺序
    store.delete(id);
    store.set(id, hit);
    return hit;
  };

  const set = (detail: T): T => {
    if (store.has(detail.id)) {
      store.delete(detail.id);
    } else if (store.size >= limit) {
      const oldestKey = store.keys().next().value;
      if (oldestKey !== undefined) {
        store.delete(oldestKey);
      }
    }
    store.set(detail.id, detail);
    return detail;
  };

  const patch = (id: number, updater: (prev: T) => T): void => {
    const cur = store.get(id);
    if (cur) {
      store.set(id, updater(cur));
    }
    if (inflight.has(id)) {
      enqueuePendingPatch(id, updater);
    }
  };

  const patchAll = (updater: (prev: T) => T): void => {
    for (const [id, val] of store.entries()) {
      store.set(id, updater(val));
    }
    for (const id of inflight.keys()) {
      enqueuePendingPatch(id, updater);
    }
  };

  const remove = (id: number): void => {
    store.delete(id);
    inflight.delete(id);
    pendingPatches.delete(id);
  };

  const clear = (): void => {
    store.clear();
    inflight.clear();
    pendingPatches.clear();
  };

  const fetchOrReuse = (
    id: number,
    loader: (id: number) => Promise<T>,
    forceRefresh = false
  ): Promise<T> => {
    if (!forceRefresh) {
      const cached = get(id);
      if (cached) {
        return Promise.resolve(cached);
      }
      const pending = inflight.get(id);
      if (pending) {
        return pending;
      }
    }

    pendingPatches.delete(id);
    const req = loader(id)
      .then((res) => {
        if (inflight.get(id) !== req) {
          return res;
        }
        const queued = pendingPatches.get(id);
        let finalRes = res;
        if (queued && queued.length > 0) {
          for (const fn of queued) {
            finalRes = fn(finalRes);
          }
        }
        pendingPatches.delete(id);
        set(finalRes);
        return finalRes;
      })
      .finally(() => {
        if (inflight.get(id) === req) {
          inflight.delete(id);
          pendingPatches.delete(id);
        }
      });

    inflight.set(id, req);
    return req;
  };

  return {
    get,
    set,
    patch,
    patchAll,
    delete: remove,
    clear,
    size: () => store.size,
    fetchOrReuse,
  };
}

/**
 * 计算当前选中邮件紧邻的上下封预取 ID（优先下一封、其次上一封），支撑 J/K 键盘流与连续阅读 0ms 瞬切
 */
export function pickNeighborPrefetchIds(
  items: ReadonlyArray<{ id: number }>,
  activeId: number
): number[] {
  const idx = items.findIndex((m) => m.id === activeId);
  if (idx < 0) return [];
  const out: number[] = [];
  if (idx + 1 < items.length) {
    out.push(items[idx + 1].id);
  }
  if (idx - 1 >= 0) {
    out.push(items[idx - 1].id);
  }
  return out;
}
