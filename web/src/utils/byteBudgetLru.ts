import type { MessageDetailCache } from './mailSwitchState';
import type { TGStreamSnapshot, TGStreamSnapshotCache } from './tgScrollState';
import type {
  ClassicThreadCacheSnapshot,
  ClassicThreadSnapshotCache,
} from './classicContactView';

export interface MessageBytesLike {
  html_body?: string | null;
  text_body?: string | null;
  translated_html?: string | null;
  translated_body?: string | null;
  subject?: string | null;
  translated_subject?: string | null;
  snippet?: string | null;
  from_name?: string | null;
  from_address?: string | null;
  to_address?: string | null;
  attachments?: ReadonlyArray<unknown> | null;
}

export interface ByteBudgetLruOptions<V> {
  maxEntries: number;
  maxBytes: number;
  estimateBytes: (value: V) => number;
}

export interface ByteBudgetLruStats {
  entries: number;
  bytes: number;
  maxEntries: number;
  maxBytes: number;
}

export interface ByteBudgetCacheOptions {
  maxEntries: number;
  maxBytes: number;
}

/**
 * 通用双上限（条数 + 估算字节数）LRU 缓存。
 * - 迭代 / entries() / keys() 顺序均为最久未使用 → 最近使用；
 * - get 命中会刷新访问顺序，peek / has 不刷新；
 * - maxBytes <= 0 时关闭字节预算限制；
 * - 单条超过 maxBytes 时仍保留刚写入的该条，并驱逐其余全部旧条目。
 */
export class ByteBudgetLRU<K, V> {
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly estimateBytes: (value: V) => number;
  private readonly store = new Map<K, { value: V; bytes: number }>();
  private totalBytes = 0;

  constructor(options: ByteBudgetLruOptions<V>) {
    const rawEntries = Math.floor(Number(options.maxEntries));
    this.maxEntries =
      Number.isFinite(rawEntries) && rawEntries >= 1 ? rawEntries : 1;
    const rawBytes = Math.floor(Number(options.maxBytes));
    this.maxBytes = Number.isFinite(rawBytes) && rawBytes > 0 ? rawBytes : 0;
    this.estimateBytes = options.estimateBytes;
  }

  get size(): number {
    return this.store.size;
  }

  private measure(value: V): number {
    const raw = Number(this.estimateBytes(value));
    return Number.isFinite(raw) && raw > 0 ? Math.ceil(raw) : 0;
  }

  get(key: K): V | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  peek(key: K): V | undefined {
    return this.store.get(key)?.value;
  }

  has(key: K): boolean {
    return this.store.has(key);
  }

  set(key: K, value: V): void {
    const prev = this.store.get(key);
    if (prev) {
      this.store.delete(key);
      this.totalBytes -= prev.bytes;
    }
    const bytes = this.measure(value);
    this.store.set(key, { value, bytes });
    this.totalBytes += bytes;

    while (
      this.store.size > this.maxEntries ||
      (this.maxBytes > 0 && this.totalBytes > this.maxBytes)
    ) {
      if (this.store.size <= 1) break;
      const oldestKey = this.store.keys().next().value as K | undefined;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }
  }

  delete(key: K): boolean {
    const existing = this.store.get(key);
    if (!existing) return false;
    this.store.delete(key);
    this.totalBytes -= existing.bytes;
    return true;
  }

  clear(): void {
    this.store.clear();
    this.totalBytes = 0;
  }

  pruneExcept(keepKey?: K | null): number {
    const hasKeep = keepKey !== null && keepKey !== undefined;
    let removed = 0;
    for (const key of Array.from(this.store.keys())) {
      if (hasKeep && (key === keepKey || Object.is(key, keepKey))) continue;
      if (this.delete(key)) removed += 1;
    }
    return removed;
  }

  entries(): Array<[K, V]> {
    const out: Array<[K, V]> = [];
    for (const [key, entry] of this.store.entries()) {
      out.push([key, entry.value]);
    }
    return out;
  }

  keys(): K[] {
    return Array.from(this.store.keys());
  }

  stats(): ByteBudgetLruStats {
    return {
      entries: this.store.size,
      bytes: this.totalBytes,
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }
}

const MESSAGE_STRING_FIELDS: ReadonlyArray<keyof MessageBytesLike> = [
  'html_body',
  'text_body',
  'translated_html',
  'translated_body',
  'subject',
  'translated_subject',
  'snippet',
  'from_name',
  'from_address',
  'to_address',
];

const MESSAGE_BASE_BYTES = 512;
const MESSAGE_LIST_BASE_BYTES = 256;
const ATTACHMENT_ESTIMATE_BYTES = 128;

/**
 * 估算单封邮件正文/元数据在 JS 堆中的常驻字节数：
 * 基础开销 512B + 字符串字段 UTF-16（每码元 2 字节）长度 + 每个附件 128B。
 */
export function estimateMessageBytes(msg: MessageBytesLike): number {
  let bytes = MESSAGE_BASE_BYTES;
  if (!msg || typeof msg !== 'object') return bytes;
  for (const field of MESSAGE_STRING_FIELDS) {
    const value = msg[field];
    if (typeof value === 'string') {
      bytes += value.length * 2;
    }
  }
  const attachments = msg.attachments;
  if (attachments && typeof attachments.length === 'number') {
    bytes += attachments.length * ATTACHMENT_ESTIMATE_BYTES;
  }
  return bytes;
}

/**
 * 估算消息列表快照字节数：基础开销 256B + 每条消息估算字节之和。
 */
export function estimateMessageListBytes(
  items: ReadonlyArray<MessageBytesLike>
): number {
  let bytes = MESSAGE_LIST_BASE_BYTES;
  if (!items) return bytes;
  for (const item of items) {
    bytes += estimateMessageBytes(item);
  }
  return bytes;
}

export interface ByteBudgetedMessageDetailCache<
  T extends { id: number } & MessageBytesLike
> extends MessageDetailCache<T> {
  pruneExcept: (keepId?: number | null) => number;
  stats: () => ByteBudgetLruStats;
}

/**
 * 兼容 MessageDetailCache<T> 的双上限字节预算详情缓存，
 * 保留并发 In-Flight 请求去重与 pending patch 合并语义。
 */
export function createByteBudgetedDetailCache<
  T extends { id: number } & MessageBytesLike
>({
  maxEntries,
  maxBytes,
}: ByteBudgetCacheOptions): ByteBudgetedMessageDetailCache<T> {
  const store = new ByteBudgetLRU<number, T>({
    maxEntries,
    maxBytes,
    estimateBytes: estimateMessageBytes,
  });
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

  const get = (id: number): T | undefined => store.get(id);

  const set = (detail: T): T => {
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
      if (!store.has(id)) continue;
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

  const pruneExcept = (keepId?: number | null): number =>
    store.pruneExcept(keepId);

  return {
    get,
    set,
    patch,
    patchAll,
    delete: remove,
    clear,
    size: () => store.size,
    fetchOrReuse,
    pruneExcept,
    stats: () => store.stats(),
  };
}

export interface ByteBudgetedTGStreamCache<
  T extends { id: number } & MessageBytesLike
> extends TGStreamSnapshotCache<T> {
  pruneExcept: (keepKey?: string | null) => number;
  stats: () => ByteBudgetLruStats;
}

/**
 * 兼容 TGStreamSnapshotCache<T> 的双上限字节预算会话快照缓存。
 */
export function createByteBudgetedTGStreamCache<
  T extends { id: number } & MessageBytesLike
>({
  maxEntries,
  maxBytes,
}: ByteBudgetCacheOptions): ByteBudgetedTGStreamCache<T> {
  const store = new ByteBudgetLRU<string, TGStreamSnapshot<T>>({
    maxEntries,
    maxBytes,
    estimateBytes: (snapshot) => estimateMessageListBytes(snapshot.items),
  });

  const get = (streamKey: string): TGStreamSnapshot<T> | undefined => {
    if (!streamKey) return undefined;
    return store.get(streamKey);
  };

  const set = (streamKey: string, snapshot: TGStreamSnapshot<T>): void => {
    if (!streamKey) return;
    store.set(streamKey, {
      ...snapshot,
      fetchedAt: snapshot.fetchedAt ?? Date.now(),
    });
  };

  const patchMessage = (id: number, updater: (msg: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      if (!store.has(key)) continue;
      if (!snap.items.some((m) => m.id === id)) continue;
      store.set(key, {
        ...snap,
        items: snap.items.map((m) => (m.id === id ? updater(m) : m)),
      });
    }
  };

  const patchAllMessages = (updater: (msg: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      if (!store.has(key)) continue;
      store.set(key, {
        ...snap,
        items: snap.items.map(updater),
      });
    }
  };

  const removeMessage = (id: number): void => {
    for (const [key, snap] of store.entries()) {
      if (!store.has(key)) continue;
      const nextItems = snap.items.filter((m) => m.id !== id);
      if (nextItems.length === snap.items.length) continue;
      store.set(key, {
        ...snap,
        items: nextItems,
        total: Math.max(0, snap.total - (snap.items.length - nextItems.length)),
      });
    }
  };

  const invalidateMatching = (
    predicate: (streamKey: string) => boolean
  ): number => {
    let removed = 0;
    for (const key of store.keys()) {
      if (predicate(key)) {
        if (store.delete(key)) removed += 1;
      }
    }
    return removed;
  };

  const clear = (): void => {
    store.clear();
  };

  const pruneExcept = (keepKey?: string | null): number =>
    store.pruneExcept(keepKey);

  return {
    get,
    set,
    patchMessage,
    patchAllMessages,
    removeMessage,
    invalidateMatching,
    clear,
    pruneExcept,
    stats: () => store.stats(),
  };
}

export interface ByteBudgetedClassicThreadCache<
  T extends { id: number } & MessageBytesLike
> extends ClassicThreadSnapshotCache<T> {
  pruneExcept: (keepKey?: string | null) => number;
  stats: () => ByteBudgetLruStats;
}

/**
 * 兼容 ClassicThreadSnapshotCache<T> 的双上限字节预算聚合会话快照缓存。
 */
export function createByteBudgetedClassicThreadCache<
  T extends { id: number } & MessageBytesLike
>({
  maxEntries,
  maxBytes,
}: ByteBudgetCacheOptions): ByteBudgetedClassicThreadCache<T> {
  const store = new ByteBudgetLRU<string, ClassicThreadCacheSnapshot<T>>({
    maxEntries,
    maxBytes,
    estimateBytes: (snapshot) => estimateMessageListBytes(snapshot.items),
  });

  const get = (key: string): ClassicThreadCacheSnapshot<T> | undefined =>
    store.get(key);

  const set = (key: string, snap: ClassicThreadCacheSnapshot<T>): void => {
    store.set(key, snap);
  };

  const patchMessage = (msgId: number, patcher: (item: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      if (!store.has(key)) continue;
      if (!snap.items.some((item) => item.id === msgId)) continue;
      store.set(key, {
        ...snap,
        items: snap.items.map((item) =>
          item.id === msgId ? patcher(item) : item
        ),
      });
    }
  };

  const removeMessage = (msgId: number): void => {
    for (const [key, snap] of store.entries()) {
      if (!store.has(key)) continue;
      const nextItems = snap.items.filter((item) => item.id !== msgId);
      const removed = snap.items.length - nextItems.length;
      if (removed === 0) continue;
      store.set(key, {
        ...snap,
        items: nextItems,
        total: Math.max(0, snap.total - removed),
      });
    }
  };

  const clear = (): void => {
    store.clear();
  };

  const pruneExcept = (keepKey?: string | null): number =>
    store.pruneExcept(keepKey);

  return {
    get,
    set,
    patchMessage,
    removeMessage,
    clear,
    pruneExcept,
    stats: () => store.stats(),
  };
}

export interface HostDraftStatePayload {
  hasUnsavedDraft: boolean;
  route: '/' | '/tg';
}

interface HostDraftBridge {
  setDraftState?: (payload: HostDraftStatePayload) => unknown;
}

interface MailLiteHostWindow {
  __MAILLITE_HOST__?: HostDraftBridge;
  mailliteHost?: HostDraftBridge;
  maillite?: HostDraftBridge;
  dispatchEvent?: (ev: Event) => boolean;
  CustomEvent?: typeof CustomEvent;
}

/**
 * 防御性向原生宿主桥接与页面事件总线同步写信草稿状态。
 * 在纯浏览器环境或桥接方法异常时均保持静默无副作用。
 */
export function reportHostDraftState(payload: HostDraftStatePayload): void {
  if (typeof window === 'undefined') return;
  const normalized: HostDraftStatePayload = {
    hasUnsavedDraft: Boolean(payload?.hasUnsavedDraft),
    route: payload?.route === '/tg' ? '/tg' : '/',
  };

  try {
    const win = window as unknown as MailLiteHostWindow;
    const bridges = [win.__MAILLITE_HOST__, win.mailliteHost, win.maillite];
    const calledFns = new Set<unknown>();
    for (const bridge of bridges) {
      if (!bridge || typeof bridge.setDraftState !== 'function') continue;
      const fn = bridge.setDraftState;
      if (calledFns.has(fn)) continue;
      calledFns.add(fn);
      try {
        fn.call(bridge, normalized);
      } catch {
        // 宿主桥接异常不得影响页面内草稿状态上报
      }
    }
  } catch {
    // ignore host bridge access errors
  }

  try {
    const win = window as unknown as MailLiteHostWindow;
    if (typeof win.dispatchEvent !== 'function') return;
    const EventCtor =
      typeof CustomEvent === 'function' ? CustomEvent : win.CustomEvent;
    if (typeof EventCtor !== 'function') return;
    win.dispatchEvent(
      new EventCtor('maillite:draft-state', {
        detail: {
          hasUnsavedDraft: normalized.hasUnsavedDraft,
          route: normalized.route,
          updatedAt: Date.now(),
        },
      })
    );
  } catch {
    // ignore event dispatch errors
  }
}

function parseVisibilityToken(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (typeof value !== 'string') return null;
  const token = value.trim().toLowerCase();
  if (token === 'hidden' || token === 'false' || token === '0') return false;
  if (token === 'visible' || token === 'true' || token === '1') return true;
  return null;
}

/**
 * 解析宿主/页面可见性事件：
 * - detail.visible（boolean 或 'visible'/'hidden'）
 * - detail.hidden（boolean 或 'visible'/'hidden'，取反语义）
 * - detail 本身为 'hidden' / 'visible'
 * 返回 true 表示可见，false 表示不可见，无法识别时返回 null。
 */
export function parseHostVisibilityEvent(ev: Event): boolean | null {
  if (!ev) return null;
  const detail = (ev as CustomEvent<unknown>).detail;
  if (detail === null || detail === undefined) return null;
  if (typeof detail === 'boolean' || typeof detail === 'string') {
    return parseVisibilityToken(detail);
  }
  if (typeof detail === 'object') {
    const record = detail as Record<string, unknown>;
    if ('visible' in record) {
      const parsedVisible = parseVisibilityToken(record.visible);
      if (parsedVisible !== null) return parsedVisible;
    }
    if ('hidden' in record) {
      const rawHidden = record.hidden;
      if (typeof rawHidden === 'string') {
        const token = rawHidden.trim().toLowerCase();
        if (token === 'hidden') return false;
        if (token === 'visible') return true;
      }
      const parsedHidden = parseVisibilityToken(rawHidden);
      if (parsedHidden !== null) return !parsedHidden;
    }
    const state = record.state ?? record.visibility;
    if (state !== undefined) {
      return parseVisibilityToken(state);
    }
  }
  return null;
}
