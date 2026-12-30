import { useEffect, useRef } from 'react';
import {
  api,
  applyAccountOrder,
  type Account,
  type MessageSummary,
  type OutboxItemSummary,
  type OverviewCounts,
} from '../api/client';
import { emitHostNavigateLocal, type HostNavigatePayload } from '../platform/bridge';
import { getAppVisible, subscribeAppVisibility } from './useAppVisibility.ts';

export const SSE_RECONNECT_DELAYS_MS = [2500, 5000, 10000, 30000] as const;
export const SSE_STABLE_RESET_MS = 10_000;

export function computeSSEReconnectDelayMs(attempt: number): number {
  const normalized = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
  const index = Math.min(normalized, SSE_RECONNECT_DELAYS_MS.length - 1);
  return SSE_RECONNECT_DELAYS_MS[index];
}

export interface HistorySyncProgressPayload {
  account_id?: number;
  done?: boolean;
  synced?: number;
  inserted?: number;
  total?: number;
}

export interface MailboxSSEHandlers {
  onOverviewCounts: (counts: OverviewCounts) => void;
  onAccountUpdated: (account: Account) => void;
  onAccountDeleted: (accountId: number) => void;
  onAccountsReordered: (orderedIds: number[]) => void;
  onHistorySyncProgress?: (payload: HistorySyncProgressPayload) => void;
  onNewMessage?: (msg: MessageSummary) => void;
  onOutboxUpdated?: (payload: OutboxItemSummary) => void;
  onFocusMessage?: (payload: { message_id: number }) => void;
  onConnectionChange?: (connected: boolean) => void;
  onReconnect?: () => void;
}

interface SSEPacket {
  type?: unknown;
  payload?: unknown;
}

// 后台标签页/隐藏宿主态下的高频推送合并器：同类状态仅保留最新一条，恢复可见时一次性冲刷
export class HiddenSSECoalescer {
  private overviewCounts: OverviewCounts | null = null;
  private accountUpdated = new Map<number, Account>();
  private accountDeleted = new Set<number>();
  private accountsReordered: number[] | null = null;
  private historySyncProgress = new Map<number, HistorySyncProgressPayload>();
  private newMessage: MessageSummary | null = null;
  private outboxUpdated = new Map<number, OutboxItemSummary>();
  private updateProgress: unknown = null;
  private hasActionsChanged = false;
  private actionsChangedPayload: unknown = null;

  // 返回 true 表示已纳入合并队列；返回 false 表示应立即按原始逻辑派发（一次性导航/宿主事件等）
  enqueue(pkt: SSEPacket): boolean {
    const payload = pkt.payload;
    if (pkt.type === 'actions_changed') {
      this.hasActionsChanged = true;
      this.actionsChangedPayload = pkt.payload ?? null;
      return true;
    }
    if (!payload || typeof payload !== 'object') return false;
    switch (pkt.type) {
      case 'overview_counts':
        this.overviewCounts = payload as OverviewCounts;
        return true;
      case 'account_updated': {
        const account = payload as Account;
        const id = Number(account.id);
        this.accountDeleted.delete(id);
        this.accountUpdated.delete(id);
        this.accountUpdated.set(id, account);
        return true;
      }
      case 'account_deleted': {
        const id = Number('id' in payload ? payload.id : undefined);
        this.accountUpdated.delete(id);
        this.accountDeleted.add(id);
        return true;
      }
      case 'accounts_reordered': {
        if (!('ordered_ids' in payload) || !Array.isArray(payload.ordered_ids)) {
          return false;
        }
        this.accountsReordered = [...(payload.ordered_ids as number[])];
        return true;
      }
      case 'history_sync_progress': {
        const progress = payload as HistorySyncProgressPayload;
        const key = progress.account_id ?? 0;
        this.historySyncProgress.delete(key);
        this.historySyncProgress.set(key, progress);
        return true;
      }
      case 'new_message':
        this.newMessage = payload as MessageSummary;
        return true;
      case 'outbox_updated': {
        const item = payload as OutboxItemSummary;
        const id = Number(item.id);
        this.outboxUpdated.delete(id);
        this.outboxUpdated.set(id, item);
        return true;
      }
      case 'update_progress':
        this.updateProgress = payload;
        return true;
      default:
        return false;
    }
  }

  flush(handlers: MailboxSSEHandlers): void {
    const overviewCounts = this.overviewCounts;
    const deletedIds = Array.from(this.accountDeleted);
    const updatedAccounts = Array.from(this.accountUpdated.values());
    const orderedIds = this.accountsReordered;
    const historyProgress = Array.from(this.historySyncProgress.values());
    const newestMessage = this.newMessage;
    const outboxItems = Array.from(this.outboxUpdated.values());
    const latestProgress = this.updateProgress;
    const hasActionsChanged = this.hasActionsChanged;
    const actionsChangedPayload = this.actionsChangedPayload;
    this.clear();

    if (overviewCounts) handlers.onOverviewCounts(overviewCounts);
    for (const id of deletedIds) handlers.onAccountDeleted(id);
    for (const account of updatedAccounts) handlers.onAccountUpdated(account);
    if (orderedIds) handlers.onAccountsReordered(orderedIds);
    for (const payload of historyProgress) handlers.onHistorySyncProgress?.(payload);
    if (newestMessage) handlers.onNewMessage?.(newestMessage);
    for (const payload of outboxItems) handlers.onOutboxUpdated?.(payload);
    if (hasActionsChanged && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('maillite:actions-changed', {
          detail: actionsChangedPayload,
        })
      );
    }
    if (latestProgress && typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('maillite:update-progress', {
          detail: latestProgress,
        })
      );
    }
  }

  clear(): void {
    this.overviewCounts = null;
    this.accountUpdated.clear();
    this.accountDeleted.clear();
    this.accountsReordered = null;
    this.historySyncProgress.clear();
    this.newMessage = null;
    this.outboxUpdated.clear();
    this.updateProgress = null;
    this.hasActionsChanged = false;
    this.actionsChangedPayload = null;
  }
}

function dispatchSSEPacket(
  type: unknown,
  payload: unknown,
  cur: MailboxSSEHandlers
): void {
  if (type === 'actions_changed') {
    window.dispatchEvent(
      new CustomEvent('maillite:actions-changed', { detail: payload ?? null })
    );
    return;
  }
  if (!payload) return;
  const payloadIsObject = typeof payload === 'object';
  if (type === 'overview_counts') {
    cur.onOverviewCounts(payload as OverviewCounts);
  } else if (type === 'account_updated') {
    cur.onAccountUpdated(payload as Account);
  } else if (type === 'account_deleted') {
    const rawId = payloadIsObject && 'id' in payload ? payload.id : undefined;
    cur.onAccountDeleted(Number(rawId));
  } else if (type === 'accounts_reordered') {
    if (payloadIsObject && 'ordered_ids' in payload && Array.isArray(payload.ordered_ids)) {
      cur.onAccountsReordered(payload.ordered_ids as number[]);
    }
  } else if (type === 'history_sync_progress') {
    cur.onHistorySyncProgress?.(payload as HistorySyncProgressPayload);
  } else if (type === 'new_message') {
    cur.onNewMessage?.(payload as MessageSummary);
  } else if (type === 'outbox_updated') {
    cur.onOutboxUpdated?.(payload as OutboxItemSummary);
  } else if (type === 'focus_message') {
    const rawMessageId =
      payloadIsObject && 'message_id' in payload ? payload.message_id : 0;
    const mid = Number(rawMessageId || 0);
    if (mid > 0) {
      cur.onFocusMessage?.({ message_id: mid });
    }
  } else if (type === 'host_navigate') {
    emitHostNavigateLocal(payload as HostNavigatePayload);
  } else if (type === 'oauth_flow_updated') {
    window.dispatchEvent(
      new CustomEvent('maillite:oauth-flow-updated', {
        detail: payload,
      })
    );
  } else if (type === 'update_staged') {
    window.dispatchEvent(
      new CustomEvent('maillite:update-staged', {
        detail: payload,
      })
    );
  } else if (type === 'update_progress') {
    window.dispatchEvent(
      new CustomEvent('maillite:update-progress', {
        detail: payload,
      })
    );
  }
}

// 从当前地址栏无副作用读取待定位的邮件目标（支持 ?msg=123 / ?message_id=123 / ?focus_msg=123 / ?msg=latest）
export function peekFocusMessageFromLocation(): number | 'latest' | null {
  if (typeof window === 'undefined') return null;
  const q = new URLSearchParams(window.location.search);
  const raw = (
    q.get('msg') ||
    q.get('message_id') ||
    q.get('focus_msg') ||
    ''
  ).trim();
  if (!raw) return null;
  if (raw.toLowerCase() === 'latest') return 'latest';
  const parsed = Number(raw);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  return null;
}

// 邮件定位落地后无痕清理地址栏中的一次性 msg 参数，避免用户后续手动刷新时被重复拉回旧邮件
export function clearFocusMessageFromLocation(): void {
  if (typeof window === 'undefined') return;
  const q = new URLSearchParams(window.location.search);
  if (!q.has('msg') && !q.has('message_id') && !q.has('focus_msg')) return;
  q.delete('msg');
  q.delete('message_id');
  q.delete('focus_msg');
  const nextQuery = q.toString();
  const nextURL = `${window.location.pathname}${
    nextQuery ? `?${nextQuery}` : ''
  }${window.location.hash}`;
  window.history.replaceState(window.history.state, '', nextURL);
}

// 统一封装 Classic 与 TeleMail 共享的 /api/events 实时事件流与自动重连逻辑
export function useMailboxSSE(handlers: MailboxSSEHandlers): void {
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;

  useEffect(() => {
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let stableTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    let pendingReconnect = false;
    let disposed = false;
    let hasConnectedOnce = false;
    const coalescer = new HiddenSSECoalescer();

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const clearStableTimer = () => {
      if (stableTimer !== null) {
        clearTimeout(stableTimer);
        stableTimer = null;
      }
    };

    const connect = () => {
      if (disposed) return;
      clearRetryTimer();
      clearStableTimer();
      pendingReconnect = false;
      const source = new EventSource('/api/events');
      es = source;

      source.onopen = () => {
        if (disposed || es !== source) return;
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        pendingReconnect = false;
        handlersRef.current.onConnectionChange?.(true);
        if (isReconnect) {
          handlersRef.current.onReconnect?.();
        }
        clearStableTimer();
        stableTimer = setTimeout(() => {
          stableTimer = null;
          reconnectAttempt = 0;
        }, SSE_STABLE_RESET_MS);
      };

      source.onerror = () => {
        if (disposed || es !== source) return;
        handlersRef.current.onConnectionChange?.(false);
        source.close();
        es = null;
        clearStableTimer();
        reconnectAttempt += 1;
        if (!getAppVisible()) {
          clearRetryTimer();
          pendingReconnect = true;
          return;
        }
        const delay = computeSSEReconnectDelayMs(reconnectAttempt - 1);
        clearRetryTimer();
        retryTimer = setTimeout(() => {
          retryTimer = null;
          connect();
        }, delay);
      };

      source.onmessage = (ev) => {
        if (disposed || es !== source) return;
        let pkt: SSEPacket;
        try {
          pkt = JSON.parse(ev.data) as SSEPacket;
        } catch {
          // 忽略格式异常的单帧事件
          return;
        }
        if (!pkt || typeof pkt !== 'object') return;
        if (!getAppVisible() && coalescer.enqueue(pkt)) return;
        try {
          dispatchSSEPacket(pkt.type, pkt.payload, handlersRef.current);
        } catch {
          // 忽略单个事件派发异常，保持事件流继续消费
        }
      };
    };

    const unsubscribeVisibility = subscribeAppVisibility((visible) => {
      if (disposed) return;
      if (visible) {
        coalescer.flush(handlersRef.current);
        if (pendingReconnect || !es) {
          clearRetryTimer();
          clearStableTimer();
          reconnectAttempt = 0;
          connect();
        }
        return;
      }
      if (retryTimer !== null) {
        clearRetryTimer();
        pendingReconnect = true;
      }
    });

    connect();
    return () => {
      disposed = true;
      clearRetryTimer();
      clearStableTimer();
      unsubscribeVisibility();
      coalescer.clear();
      const source = es;
      es = null;
      source?.close();
    };
  }, []);
}

export function upsertAccountInList(prev: Account[], updated: Account): Account[] {
  const exists = prev.some((a) => a.id === updated.id);
  if (!exists) return [...prev, updated];
  return prev.map((a) => (a.id === updated.id ? updated : a));
}

export { applyAccountOrder };

// 窗口从后台切回可见/聚焦时自动节流触发一次增量同步（供双视图共享）
export function useWakeAutoSync(
  onSynced: () => void,
  cooldownMs = 4500
): void {
  const onSyncedRef = useRef(onSynced);
  onSyncedRef.current = onSynced;

  useEffect(() => {
    let lastAutoSync = Date.now();
    const onWake = () => {
      if (!getAppVisible()) return;
      const now = Date.now();
      if (now - lastAutoSync < cooldownMs) return;
      lastAutoSync = now;
      api
        .syncAll()
        .then(() => {
          onSyncedRef.current();
        })
        .catch(() => null);
    };
    const unsubscribeVisibility = subscribeAppVisibility((visible) => {
      if (visible) onWake();
    });
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      unsubscribeVisibility();
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [cooldownMs]);
}
