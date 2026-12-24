import { useSyncExternalStore } from 'react';

export const HOST_VISIBILITY_EVENT = 'maillite:host-visibility';

const HIDDEN_ATTR = 'data-mh-hidden';

type VisibilityListener = (visible: boolean) => void;

let initialized = false;
let boundDocument: Document | null = null;
let boundWindow: Window | null = null;
let documentVisible = true;
let hostVisible = true;
let currentVisible = true;
const listeners = new Set<VisibilityListener>();

function syncDocumentAttribute(): void {
  const el = boundDocument?.documentElement;
  if (!el) return;
  if (currentVisible) {
    if (typeof el.removeAttribute === 'function') el.removeAttribute(HIDDEN_ATTR);
  } else if (typeof el.setAttribute === 'function') {
    el.setAttribute(HIDDEN_ATTR, '1');
  }
}

function recomputeVisibility(notify: boolean): void {
  const next = documentVisible && hostVisible;
  const changed = next !== currentVisible;
  currentVisible = next;
  syncDocumentAttribute();
  if (!changed || !notify) return;
  for (const listener of Array.from(listeners)) {
    try {
      listener(currentVisible);
    } catch {
      // 单个订阅回调异常不影响其余订阅者与状态同步
    }
  }
}

function handleDocumentVisibilityChange(): void {
  documentVisible = boundDocument ? boundDocument.visibilityState !== 'hidden' : true;
  recomputeVisibility(true);
}

function handleHostVisibilityChange(event: Event): void {
  const detail = (event as CustomEvent<{ visible?: unknown }>).detail;
  if (!detail || typeof detail !== 'object' || !('visible' in detail)) return;
  hostVisible = detail.visible === true;
  recomputeVisibility(true);
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;

  const doc = typeof document !== 'undefined' ? document : null;
  const win = typeof window !== 'undefined' ? window : null;
  boundDocument = doc;
  boundWindow = win;

  documentVisible = doc ? doc.visibilityState !== 'hidden' : true;
  hostVisible = true;
  currentVisible = documentVisible && hostVisible;

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('visibilitychange', handleDocumentVisibilityChange);
  }
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener(HOST_VISIBILITY_EVENT, handleHostVisibilityChange);
  }

  // 首次初始化监听器时同步一次当前可见状态到根节点属性
  syncDocumentAttribute();
}

export function getAppVisible(): boolean {
  ensureInitialized();
  return currentVisible;
}

export function subscribeAppVisibility(cb: VisibilityListener): () => void {
  ensureInitialized();
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getServerVisible(): boolean {
  return true;
}

export function useAppVisibility(): boolean {
  return useSyncExternalStore(subscribeAppVisibility, getAppVisible, getServerVisible);
}

export function __resetAppVisibilityForTest(): void {
  if (boundDocument && typeof boundDocument.removeEventListener === 'function') {
    boundDocument.removeEventListener('visibilitychange', handleDocumentVisibilityChange);
  }
  if (boundWindow && typeof boundWindow.removeEventListener === 'function') {
    boundWindow.removeEventListener(HOST_VISIBILITY_EVENT, handleHostVisibilityChange);
  }
  listeners.clear();
  initialized = false;
  boundDocument = null;
  boundWindow = null;
  documentVisible = true;
  hostVisible = true;
  currentVisible = true;
  ensureInitialized();
}
