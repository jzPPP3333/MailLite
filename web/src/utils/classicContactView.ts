export type MailTimeBucket = 'today' | 'yesterday' | 'this_week' | 'earlier';

export function getMailTimeBucket(
  rawTime?: string | null,
  nowMs: number = Date.now()
): MailTimeBucket {
  if (!rawTime) return 'earlier';
  const ts = new Date(rawTime).getTime();
  if (Number.isNaN(ts)) return 'earlier';

  const now = new Date(nowMs);
  const startOfToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate()
  ).getTime();
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;

  // 本周按周一起算（若今天是周一则本周起点与今天重合，此时昨天归 yesterday）
  const dayOfWeek = now.getDay(); // 0=Sun, 1=Mon, ...
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const startOfWeek = startOfToday - daysSinceMonday * 24 * 60 * 60 * 1000;

  if (ts >= startOfToday) return 'today';
  if (ts >= startOfYesterday) return 'yesterday';
  if (ts >= startOfWeek) return 'this_week';
  return 'earlier';
}

export function formatMailTimeBucketLabel(
  bucket: MailTimeBucket,
  tr: (zh: string, en: string) => string
): string {
  switch (bucket) {
    case 'today':
      return tr('今天', 'Today');
    case 'yesterday':
      return tr('昨天', 'Yesterday');
    case 'this_week':
      return tr('本周', 'This Week');
    default:
      return tr('更早', 'Earlier');
  }
}

export interface TimeBucketGroup<T> {
  bucket: MailTimeBucket;
  items: T[];
}

export function groupItemsByTimeBucket<T>(
  items: readonly T[],
  getTime: (item: T) => string | undefined,
  nowMs: number = Date.now()
): Array<TimeBucketGroup<T>> {
  if (items.length === 0) return [];
  const groups: Array<TimeBucketGroup<T>> = [];
  for (const item of items) {
    const bucket = getMailTimeBucket(getTime(item), nowMs);
    const last = groups[groups.length - 1];
    if (last && last.bucket === bucket) {
      last.items.push(item);
    } else {
      groups.push({ bucket, items: [item] });
    }
  }
  return groups;
}

export interface ClassicContactDrillTarget {
  senderKey: string;
  senderName: string;
  senderAddress: string;
}

export type ClassicContactSubFilter = 'all' | 'unread' | 'starred';

export type ClassicListViewMode = 'messages' | 'contacts';

export type ClassicDetailViewMode = 'single' | 'thread';

export type ClassicThreadStyle = 'bubble' | 'card';

export const CLASSIC_DETAIL_VIEW_MODE_KEY = 'mh_classic_detail_view_mode';
export const CLASSIC_THREAD_STYLE_KEY = 'mh_classic_thread_style';

export function readClassicDetailViewMode(): ClassicDetailViewMode {
  try {
    const raw = localStorage.getItem(CLASSIC_DETAIL_VIEW_MODE_KEY);
    if (raw === 'thread' || raw === 'single') return raw;
  } catch {
    // ignore storage access errors
  }
  return 'single';
}

export function writeClassicDetailViewMode(mode: ClassicDetailViewMode): void {
  try {
    localStorage.setItem(CLASSIC_DETAIL_VIEW_MODE_KEY, mode);
  } catch {
    // ignore storage access errors
  }
}

export function readClassicThreadStyle(): ClassicThreadStyle {
  try {
    const raw = localStorage.getItem(CLASSIC_THREAD_STYLE_KEY);
    if (raw === 'card' || raw === 'bubble') return raw;
  } catch {
    // ignore storage access errors
  }
  return 'bubble';
}

export function writeClassicThreadStyle(style: ClassicThreadStyle): void {
  try {
    localStorage.setItem(CLASSIC_THREAD_STYLE_KEY, style);
  } catch {
    // ignore storage access errors
  }
}

export interface ClassicThreadMessageLike {
  id: number;
  received_at: string;
}

/**
 * 合并同一联系人的聚合消息流（保持后端一致的 received_at DESC, id DESC 排序并按 id 去重）：
 * - reset=true 时以最新一页为主，同时保留已存在于本地且比最新页末尾更早的历史记录（避免静默刷新丢掉已翻页的历史）；
 * - reset=false（加载更早历史页）时按 id 去重并重新按时间倒序稳定归位。
 */
export function mergeClassicThreadMessagesDesc<T extends ClassicThreadMessageLike>(
  prev: readonly T[],
  incoming: readonly T[],
  reset: boolean
): T[] {
  const byId = new Map<number, T>();
  if (!reset) {
    for (const item of prev) {
      byId.set(item.id, item);
    }
    for (const item of incoming) {
      byId.set(item.id, item);
    }
  } else {
    for (const item of incoming) {
      byId.set(item.id, item);
    }
    if (incoming.length > 0 && prev.length > incoming.length) {
      const oldestIncoming = incoming[incoming.length - 1];
      const oldestTs = new Date(oldestIncoming.received_at).getTime();
      for (const oldItem of prev) {
        if (byId.has(oldItem.id)) continue;
        const ts = new Date(oldItem.received_at).getTime();
        if (
          ts < oldestTs ||
          (ts === oldestTs && oldItem.id < oldestIncoming.id)
        ) {
          byId.set(oldItem.id, oldItem);
        }
      }
    }
  }

  return Array.from(byId.values()).sort((a, b) => {
    const ta = new Date(a.received_at).getTime() || 0;
    const tb = new Date(b.received_at).getTime() || 0;
    if (tb !== ta) return tb - ta;
    return b.id - a.id;
  });
}

export interface MinimalMailContactSource {
  direction?: string;
  sender_key?: string;
  from_name?: string;
  from_address?: string;
  to_address?: string;
}

/**
 * 从当前选中的邮件或已钻取的联系人中归一化解析右侧聚合对话的目标联系人。
 */
export function resolveClassicDetailContactTarget(params: {
  activeMail: MinimalMailContactSource | null;
  activeContact: ClassicContactDrillTarget | null;
  knownSender?: {
    sender_name?: string;
    custom_name?: string;
    sender_address?: string;
  } | null;
}): ClassicContactDrillTarget | null {
  const { activeMail, activeContact, knownSender } = params;
  if (activeMail) {
    const isOutbound = activeMail.direction === 'outbound';
    const rawPeerAddr = (
      isOutbound ? activeMail.to_address : activeMail.from_address
    )
      ?.trim() || '';
    const senderKey = (
      activeMail.sender_key ||
      rawPeerAddr ||
      activeMail.from_address ||
      activeMail.to_address ||
      ''
    )
      .trim()
      .toLowerCase();
    if (senderKey) {
      const senderAddress = (
        knownSender?.sender_address ||
        rawPeerAddr ||
        (senderKey.includes('@') ? senderKey : '') ||
        senderKey
      ).trim();
      const senderName = (
        knownSender?.custom_name?.trim() ||
        knownSender?.sender_name?.trim() ||
        (!isOutbound ? activeMail.from_name?.trim() : '') ||
        senderAddress ||
        senderKey
      ).trim();
      return {
        senderKey,
        senderName: senderName || senderKey,
        senderAddress: senderAddress || senderKey,
      };
    }
  }
  return activeContact;
}

export interface ClassicThreadCacheSnapshot<T> {
  items: T[];
  total: number;
  hasMoreOlder: boolean;
  updatedAt: number;
}

export interface ClassicThreadSnapshotCache<T> {
  get: (key: string) => ClassicThreadCacheSnapshot<T> | undefined;
  set: (key: string, snap: ClassicThreadCacheSnapshot<T>) => void;
  patchMessage: (msgId: number, patcher: (item: T) => T) => void;
  removeMessage: (msgId: number) => void;
  clear: () => void;
}

export function createClassicThreadSnapshotCache<T extends { id: number }>(
  maxEntries: number = 32
): ClassicThreadSnapshotCache<T> {
  const limit = Math.max(1, Math.floor(maxEntries));
  const store = new Map<string, ClassicThreadCacheSnapshot<T>>();

  const get = (key: string): ClassicThreadCacheSnapshot<T> | undefined => {
    const snap = store.get(key);
    if (!snap) return undefined;
    // 命中时刷新 LRU 顺序
    store.delete(key);
    store.set(key, snap);
    return snap;
  };

  const set = (key: string, snap: ClassicThreadCacheSnapshot<T>): void => {
    if (store.has(key)) store.delete(key);
    store.set(key, snap);
    while (store.size > limit) {
      const oldestKey = store.keys().next().value;
      if (oldestKey === undefined) break;
      store.delete(oldestKey);
    }
  };

  const patchMessage = (msgId: number, patcher: (item: T) => T): void => {
    for (const [key, snap] of store.entries()) {
      if (!snap.items.some((item) => item.id === msgId)) continue;
      store.set(key, {
        ...snap,
        items: snap.items.map((item) => (item.id === msgId ? patcher(item) : item)),
      });
    }
  };

  const removeMessage = (msgId: number): void => {
    for (const [key, snap] of store.entries()) {
      let removed = 0;
      const nextItems = snap.items.filter((item) => {
        if (item.id === msgId) {
          removed += 1;
          return false;
        }
        return true;
      });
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

  return { get, set, patchMessage, removeMessage, clear };
}
