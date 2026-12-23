import { useEffect, useRef } from 'react';
import {
  api,
  applyAccountOrder,
  type Account,
  type MessageSummary,
  type OutboxItemSummary,
  type OverviewCounts,
} from '../api/client';
import { emitHostNavigateLocal } from '../platform/bridge';

export interface MailboxSSEHandlers {
  onOverviewCounts: (counts: OverviewCounts) => void;
  onAccountUpdated: (account: Account) => void;
  onAccountDeleted: (accountId: number) => void;
  onAccountsReordered: (orderedIds: number[]) => void;
  onHistorySyncProgress?: (payload: {
    account_id?: number;
    done?: boolean;
    synced?: number;
    inserted?: number;
    total?: number;
  }) => void;
  onNewMessage?: (msg: MessageSummary) => void;
  onOutboxUpdated?: (payload: OutboxItemSummary) => void;
  onFocusMessage?: (payload: { message_id: number }) => void;
  onConnectionChange?: (connected: boolean) => void;
  onReconnect?: () => void;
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
    let disposed = false;
    let hasConnectedOnce = false;

    const connect = () => {
      if (disposed) return;
      es = new EventSource('/api/events');
      es.onopen = () => {
        if (disposed) return;
        const isReconnect = hasConnectedOnce;
        hasConnectedOnce = true;
        handlersRef.current.onConnectionChange?.(true);
        if (isReconnect) {
          handlersRef.current.onReconnect?.();
        }
      };
      es.onerror = () => {
        if (disposed) return;
        handlersRef.current.onConnectionChange?.(false);
        es?.close();
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = setTimeout(connect, 2500);
      };
      es.onmessage = (ev) => {
        if (disposed) return;
        try {
          const pkt = JSON.parse(ev.data);
          const cur = handlersRef.current;
          if (pkt.type === 'overview_counts' && pkt.payload) {
            cur.onOverviewCounts(pkt.payload);
          } else if (pkt.type === 'account_updated' && pkt.payload) {
            cur.onAccountUpdated(pkt.payload as Account);
          } else if (pkt.type === 'account_deleted' && pkt.payload) {
            cur.onAccountDeleted(Number(pkt.payload.id));
          } else if (
            pkt.type === 'accounts_reordered' &&
            Array.isArray(pkt.payload?.ordered_ids)
          ) {
            cur.onAccountsReordered(pkt.payload.ordered_ids);
          } else if (pkt.type === 'history_sync_progress' && pkt.payload) {
            cur.onHistorySyncProgress?.(pkt.payload);
          } else if (pkt.type === 'new_message' && pkt.payload) {
            cur.onNewMessage?.(pkt.payload as MessageSummary);
          } else if (pkt.type === 'outbox_updated' && pkt.payload) {
            cur.onOutboxUpdated?.(pkt.payload as OutboxItemSummary);
          } else if (pkt.type === 'focus_message' && pkt.payload) {
            const mid = Number(pkt.payload.message_id || 0);
            if (mid > 0) {
              cur.onFocusMessage?.({ message_id: mid });
            }
          } else if (pkt.type === 'host_navigate' && pkt.payload) {
            emitHostNavigateLocal(pkt.payload);
          } else if (pkt.type === 'oauth_flow_updated' && pkt.payload) {
            window.dispatchEvent(
              new CustomEvent('maillite:oauth-flow-updated', {
                detail: pkt.payload,
              })
            );
          } else if (pkt.type === 'update_staged' && pkt.payload) {
            window.dispatchEvent(
              new CustomEvent('maillite:update-staged', {
                detail: pkt.payload,
              })
            );
          }
        } catch {
          // 忽略格式异常的单帧事件
        }
      };
    };

    connect();
    return () => {
      disposed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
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
      if (document.visibilityState !== 'visible') return;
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
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    return () => {
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
    };
  }, [cooldownMs]);
}
