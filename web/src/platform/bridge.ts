// 极薄跨端原生宿主桥接层（纯标准同源 HTTP，零绑定 Wails/Tauri 私有 SDK，桌面端 Wails v3 与未来 gomobile 100% 共用）
import { useSyncExternalStore } from 'react';
import {
  ACTIVE_MODAL_SELECTOR,
  evaluateWindowDragTarget,
} from '../utils/desktopWindowDrag';

export type HostPlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'web';

export type HostCloseAction = 'hide' | 'destroy_webview' | 'quit';

export interface HostState {
  is_host: boolean;
  platform: HostPlatform;
  mode?: 'local' | 'attach' | 'remote';
  edition?: string;
  version?: string;
  port?: number;
  backend_url?: string;
  remote_url?: string;
  data_dir?: string;
  portable?: boolean;
  close_action?: HostCloseAction;
  autostart?: boolean;
  autostart_support?: boolean;
  language?: 'zh' | 'en';
  theme?: 'light' | 'dark' | 'system';
  fullscreen?: boolean;
  attached_notice?: string;
  cli_autostart_warn?: boolean;
}

export interface HostPrefsUpdate {
  close_action?: HostCloseAction;
  autostart?: boolean;
  language?: 'zh' | 'en';
  theme?: 'light' | 'dark' | 'system';
  route?: '/' | '/tg';
  classic_layout?: 'floating-paper' | 'tri-islands';
}

export interface HostNavigatePayload {
  route?: '/' | '/tg';
  chat?: 'otp_bot' | string;
  message_id?: number;
  sender_key?: string;
  open_settings?: boolean;
  open_updates?: boolean;
  open_palette?: boolean;
  compose?: boolean;
  fullscreen?: boolean;
}

const DEFAULT_WEB_STATE: HostState = {
  is_host: false,
  platform: 'web',
};

let cachedState: HostState = DEFAULT_WEB_STATE;
let initPromise: Promise<HostState> | null = null;
const listeners = new Set<(state: HostState) => void>();
const installedRoots = new WeakSet<Document | ShadowRoot>();
let dragHandlerInstalled = false;

let hostFullscreenSyncInstalled = false;
let lastSyncedHostRoute: '/' | '/tg' | null = null;
let lastSyncedHostClassicLayout: 'floating-paper' | 'tri-islands' | null = null;

function postNativeWindowMessage(message: string): boolean {
  if (typeof window === 'undefined' || window !== window.top) return false;
  try {
    const win = window as unknown as {
      chrome?: { webview?: { postMessage?: (msg: string) => void } };
      webkit?: {
        messageHandlers?: {
          external?: { postMessage?: (msg: string) => void };
        };
      };
    };
    if (win.webkit?.messageHandlers?.external?.postMessage) {
      win.webkit.messageHandlers.external.postMessage(message);
      return true;
    }
    if (win.chrome?.webview?.postMessage) {
      win.chrome.webview.postMessage(message);
      return true;
    }
  } catch {
    // ignore native bridge invocation errors
  }
  return false;
}

function resolveEventElement(target: EventTarget | null): HTMLElement | null {
  if (target instanceof HTMLElement) return target;
  if (target instanceof Element) return target.parentElement;
  if (target instanceof Node) return target.parentElement;
  return null;
}

function isWindowDragTarget(ev: MouseEvent, includeMacTopStrip: boolean): boolean {
  const el = resolveEventElement(ev.target);
  const hasActiveModal =
    typeof document !== 'undefined' &&
    Boolean(document.querySelector(ACTIVE_MODAL_SELECTOR));

  return evaluateWindowDragTarget({
    el,
    ev,
    includeMacTopStrip,
    platform: getHostPlatform(),
    viewportWidth: window.innerWidth,
    hasActiveModal,
    getComputedStyle: (target) => window.getComputedStyle(target as Element),
  });
}

/**
 * 安装极薄原生窗口拖拽与双击缩放监听（零 Wails SDK 依赖，直接复用 WebView 原生 external / webview 通道）
 */
function installDesktopWindowDrag(): void {
  if (dragHandlerInstalled || typeof window === 'undefined' || window !== window.top) {
    return;
  }
  dragHandlerInstalled = true;

  let canDrag = false;
  let dragging = false;
  let startX = 0;
  let startY = 0;

  const reset = () => {
    canDrag = false;
    dragging = false;
  };

  window.addEventListener(
    'mousedown',
    (ev: MouseEvent) => {
      reset();
      if (!isHostApp() || ev.button !== 0 || ev.detail !== 1) return;
      if (isWindowDragTarget(ev, false)) {
        canDrag = true;
        startX = ev.screenX;
        startY = ev.screenY;
      }
    },
    { capture: true }
  );

  window.addEventListener(
    'mousemove',
    (ev: MouseEvent) => {
      if (!canDrag) return;
      // 兼容部分 WKWebView 中 mousemove.buttons 为 0 的行为：仅在明确上报非左键状态时取消
      if (typeof ev.buttons === 'number' && ev.buttons !== 0 && (ev.buttons & 1) === 0) {
        reset();
        return;
      }
      if (
        Math.abs(ev.screenX - startX) < 2 &&
        Math.abs(ev.screenY - startY) < 2
      ) {
        return;
      }
      canDrag = false;
      dragging = postNativeWindowMessage('wails:drag');
    },
    { capture: true }
  );

  window.addEventListener('mouseup', reset, { capture: true });
  window.addEventListener('blur', reset);

  window.addEventListener(
    'click',
    (ev: MouseEvent) => {
      if (dragging) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        dragging = false;
      }
    },
    { capture: true }
  );

  window.addEventListener(
    'dblclick',
    (ev: MouseEvent) => {
      if (!isHostApp() || getHostPlatform() !== 'macos' || ev.button !== 0) {
        return;
      }
      if (isWindowDragTarget(ev, true)) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        postNativeWindowMessage('wails:drag:doubleclick');
      }
    },
    { capture: true }
  );
}

function applyPlatformClasses(st: HostState): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('maillite-desktop', Boolean(st.is_host));
  root.classList.toggle('maillite-desktop-macos', Boolean(st.is_host && st.platform === 'macos'));
  root.classList.toggle('maillite-desktop-fullscreen', Boolean(st.is_host && st.fullscreen));
  root.classList.toggle('maillite-desktop-windows', Boolean(st.is_host && st.platform === 'windows'));
  root.classList.toggle('maillite-desktop-linux', Boolean(st.is_host && st.platform === 'linux'));
}

function installHostFullscreenSync(): void {
  if (hostFullscreenSyncInstalled || typeof window === 'undefined') return;
  hostFullscreenSyncInstalled = true;
  window.addEventListener('maillite:host-navigate', (ev: Event) => {
    const detail = (ev as CustomEvent<HostNavigatePayload>).detail;
    if (detail && typeof detail.fullscreen === 'boolean' && cachedState.is_host) {
      if (Boolean(cachedState.fullscreen) !== detail.fullscreen) {
        setCachedState({ ...cachedState, fullscreen: detail.fullscreen });
      }
    }
  });
}

export function syncHostRoute(route: '/' | '/tg'): void {
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('maillite-route-tg', route === '/tg');
    root.classList.toggle('maillite-route-classic', route === '/');
  }
  void initPlatformBridge().then((st) => {
    if (!st.is_host) return;
    if (lastSyncedHostRoute === route) return;
    lastSyncedHostRoute = route;
    void updateHostPrefs({ route });
  });
}

export function syncHostClassicLayout(
  classicLayout: 'floating-paper' | 'tri-islands'
): void {
  void initPlatformBridge().then((st) => {
    if (!st.is_host) return;
    if (lastSyncedHostClassicLayout === classicLayout) return;
    lastSyncedHostClassicLayout = classicLayout;
    void updateHostPrefs({ classic_layout: classicLayout });
  });
}

function setCachedState(next: HostState): void {
  cachedState = next;
  applyPlatformClasses(next);
  listeners.forEach((fn) => {
    try {
      fn(next);
    } catch {
      // ignore listener errors
    }
  });
}

function isEnLocale(): boolean {
  try {
    return localStorage.getItem('mh_lang') === 'en';
  } catch {
    return false;
  }
}

export function isHostApp(): boolean {
  return Boolean(cachedState.is_host);
}

export function useIsHostApp(): boolean {
  return useSyncExternalStore(subscribeHostState, isHostApp, () => false);
}

export function getHostPlatform(): HostPlatform {
  return cachedState.platform || 'web';
}

export function getCachedHostState(): HostState {
  return cachedState;
}

export function subscribeHostState(listener: (state: HostState) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function refreshHostState(): Promise<HostState> {
  try {
    const res = await fetch('/api/host/state', {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      setCachedState(DEFAULT_WEB_STATE);
      return DEFAULT_WEB_STATE;
    }
    const data = (await res.json()) as HostState;
    if (!data || !data.is_host) {
      setCachedState(DEFAULT_WEB_STATE);
      return DEFAULT_WEB_STATE;
    }
    setCachedState(data);
    return data;
  } catch {
    setCachedState(DEFAULT_WEB_STATE);
    return DEFAULT_WEB_STATE;
  }
}

export function initPlatformBridge(): Promise<HostState> {
  if (!initPromise) {
    initPromise = (async () => {
      try {
        const res = await fetch('/api/host/state', {
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) {
          initPromise = null;
          setCachedState(DEFAULT_WEB_STATE);
          return DEFAULT_WEB_STATE;
        }
        const data = (await res.json()) as HostState;
        if (!data || !data.is_host) {
          setCachedState(DEFAULT_WEB_STATE);
          return DEFAULT_WEB_STATE;
        }
        setCachedState(data);
        if (typeof document !== 'undefined') {
          installHostLinkInterceptor(document);
          installDesktopWindowDrag();
          installHostFullscreenSync();
          // 桌面端持久化语言优先于系统默认语言，避免重启 App 后重置为英文
          if (data.language === 'zh' || data.language === 'en') {
            try {
              const current = localStorage.getItem('mh_lang');
              if (current !== data.language) {
                localStorage.setItem('mh_lang', data.language);
                window.dispatchEvent(
                  new CustomEvent('maillite:sync-lang', { detail: data.language })
                );
              }
            } catch {
              // ignore
            }
          }
          // 随机端口模式下本地无主题记录时，从宿主持久化偏好回填并同步主题状态
          if (data.theme === 'light' || data.theme === 'dark' || data.theme === 'system') {
            try {
              if (!localStorage.getItem('mh_theme_mode')) {
                localStorage.setItem('mh_theme_mode', data.theme);
                window.dispatchEvent(
                  new CustomEvent('maillite:sync-theme', { detail: data.theme })
                );
              }
            } catch {
              // ignore
            }
          }
        }
        return data;
      } catch {
        // 启动瞬间若请求偶发失败，清空缓存 Promise 允许下次交互自动重试
        initPromise = null;
        setCachedState(DEFAULT_WEB_STATE);
        return DEFAULT_WEB_STATE;
      }
    })();
  }
  return initPromise;
}

function isExternalHref(rawHref: string): boolean {
  const s = (rawHref || '').trim();
  if (!s) return false;
  if (/^mailto:/i.test(s)) return true;
  if (!/^https?:/i.test(s)) return false;
  try {
    const target = new URL(s, window.location.href);
    return target.origin !== window.location.origin;
  } catch {
    return false;
  }
}

export async function openExternalUrl(rawURL: string): Promise<boolean> {
  const cleaned = (rawURL || '').trim();
  if (!cleaned || /[\u0000-\u001f\u007f-\u009f]/.test(cleaned)) {
    return false;
  }
  try {
    const u = new URL(cleaned);
    if (
      u.protocol !== 'http:' &&
      u.protocol !== 'https:' &&
      u.protocol !== 'mailto:'
    ) {
      return false;
    }
  } catch {
    return false;
  }
  if (!isHostApp()) {
    window.open(cleaned, '_blank', 'noopener,noreferrer');
    return true;
  }
  try {
    const res = await fetch('/api/host/open-external', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: cleaned }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function copyHostClipboard(text: string): Promise<boolean> {
  if (!isHostApp()) return false;
  try {
    const res = await fetch('/api/host/clipboard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function saveHostAttachment(
  messageId: number,
  attachmentId: number,
  filename: string,
  rawEml = false
): Promise<{ ok: boolean; cancelled?: boolean; saved_path?: string; error?: string }> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/save-attachment', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_id: messageId,
        attachment_id: rawEml ? 0 : attachmentId,
        raw_eml: rawEml || undefined,
        filename,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.error ||
          (isEn ? `Save failed (${res.status})` : `保存失败 (${res.status})`),
      };
    }
    return {
      ok: true,
      cancelled: Boolean(data.cancelled),
      saved_path: data.saved_path || '',
    };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.message || (isEn ? 'Failed to save attachment' : '保存附件失败'),
    };
  }
}

export async function saveHostTextFile(
  filename: string,
  content: string
): Promise<{ ok: boolean; cancelled?: boolean; saved_path?: string; error?: string }> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/save-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, content }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.error ||
          (isEn ? `Save failed (${res.status})` : `保存失败 (${res.status})`),
      };
    }
    const savedPath = data.saved_path || '';
    const cancelled = Boolean(data.cancelled);
    if (!cancelled && savedPath) {
      showHostDownloadToast(savedPath, filename.toLowerCase().endsWith('.mlbak'));
    }
    return {
      ok: true,
      cancelled,
      saved_path: savedPath,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : isEn
            ? 'Failed to save file'
            : '保存文件失败',
    };
  }
}

export async function downloadOrSaveTextFile(
  filename: string,
  content: string,
  mimeType = 'application/octet-stream'
): Promise<{ ok: boolean; cancelled?: boolean; saved_path?: string; error?: string }> {
  if (isHostApp()) {
    return saveHostTextFile(filename, content);
  }
  if (typeof document === 'undefined') {
    return { ok: false, error: 'Document unavailable' };
  }
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    return { ok: true };
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2000);
  }
}

export async function revealHostPath(path: string): Promise<boolean> {
  if (!isHostApp() || !path) return false;
  try {
    const res = await fetch('/api/host/reveal-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function updateHostPrefs(patch: HostPrefsUpdate): Promise<HostState | null> {
  if (!isHostApp()) return null;
  try {
    const res = await fetch('/api/host/prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) return null;
    const next = (await res.json()) as HostState;
    if (next && next.is_host) {
      setCachedState(next);
    }
    return next;
  } catch {
    return null;
  }
}

export async function pickAndMigrateDataDir(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  state?: HostState;
  error?: string;
}> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/data-dir/pick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.error ||
          (isEn ? `Switch failed (${res.status})` : `切换失败 (${res.status})`),
      };
    }
    if (data.state && data.state.is_host) {
      setCachedState(data.state);
    }
    return {
      ok: true,
      cancelled: Boolean(data.cancelled),
      state: data.state,
    };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.message ||
        (isEn ? 'Failed to switch data directory' : '切换目录失败'),
    };
  }
}

export async function openHostDataDir(): Promise<boolean> {
  if (!isHostApp()) return false;
  try {
    const res = await fetch('/api/host/data-dir/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function testHostDesktopNotify(
  sound: boolean
): Promise<{ ok: boolean; permissionDenied?: boolean; error?: string }> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/test-notify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sound }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        permissionDenied:
          res.status === 403 && Boolean(data.permission_denied),
        error:
          data.error ||
          (isEn
            ? `Failed to send test notification (${res.status})`
            : `发送系统测试通知失败 (${res.status})`),
      };
    }
    return { ok: true };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : isEn
            ? 'Failed to send test notification'
            : '发送系统测试通知失败',
    };
  }
}

export async function openHostNotificationSettings(): Promise<boolean> {
  if (!isHostApp()) return false;
  try {
    const res = await fetch('/api/host/notification-settings/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function takeoverHostCLIService(): Promise<{
  ok: boolean;
  state?: HostState;
  error?: string;
}> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/takeover-cli-service', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.error ||
          (isEn
            ? `Takeover failed (${res.status})`
            : `停用并接管失败 (${res.status})`),
      };
    }
    if (data && data.is_host) {
      setCachedState(data);
    }
    return { ok: true, state: data };
  } catch (err: unknown) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : isEn
            ? 'Failed to take over legacy background service'
            : '停用并接管旧后台服务失败',
    };
  }
}

export async function switchHostConnectionMode(req: {
  mode: 'local' | 'remote';
  remote_url?: string;
  local_port?: number;
}): Promise<{ ok: boolean; state?: HostState; error?: string }> {
  const isEn = isEnLocale();
  if (!isHostApp()) {
    return {
      ok: false,
      error: isEn ? 'Not in desktop host mode' : '当前不在桌面宿主模式',
    };
  }
  try {
    const res = await fetch('/api/host/connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        ok: false,
        error:
          data.error ||
          (isEn
            ? `Failed to switch connection (${res.status})`
            : `切换连接失败 (${res.status})`),
      };
    }
    if (data && data.is_host) {
      setCachedState(data);
    }
    return { ok: true, state: data };
  } catch (err: any) {
    return {
      ok: false,
      error:
        err?.message ||
        (isEn ? 'Failed to switch connection' : '切换连接失败'),
    };
  }
}

/**
 * 在主文档或封闭 Shadow DOM 根节点安装外链点击拦截：
 * 只要运行在原生桌面/移动宿主模式下，点击任意外链或 target="_blank" 均交由系统默认浏览器打开，绝不跳离主窗口。
 */
export function installHostLinkInterceptor(root: Document | ShadowRoot): void {
  if (!root || installedRoots.has(root)) return;
  installedRoots.add(root);

  root.addEventListener(
    'click',
    (ev: Event) => {
      if (!isHostApp()) return;
      const mouseEv = ev as MouseEvent;
      if (mouseEv.defaultPrevented || mouseEv.button !== 0) return;

      const path = typeof mouseEv.composedPath === 'function' ? mouseEv.composedPath() : [];
      let anchor: HTMLAnchorElement | null = null;
      for (const node of path) {
        if (node instanceof HTMLAnchorElement && node.getAttribute('href')) {
          anchor = node;
          break;
        }
      }
      if (!anchor && mouseEv.target instanceof Element) {
        anchor = mouseEv.target.closest('a[href]') as HTMLAnchorElement | null;
      }
      if (!anchor) return;

      // 忽略附件下载链接（由各附件按钮统一走 saveHostAttachment）
      if (anchor.hasAttribute('download')) return;

      const rawHref = anchor.getAttribute('href') || '';
      const targetAttr = (anchor.getAttribute('target') || '').toLowerCase();
      if (isExternalHref(rawHref) || (targetAttr === '_blank' && /^https?:/i.test(anchor.href))) {
        mouseEv.preventDefault();
        mouseEv.stopPropagation();
        void openExternalUrl(anchor.href || rawHref);
      }
    },
    { capture: true }
  );
}

export function onHostNavigate(handler: (payload: HostNavigatePayload) => void): () => void {
  const listener = (ev: Event) => {
    const ce = ev as CustomEvent<HostNavigatePayload>;
    if (ce.detail && typeof ce.detail === 'object') {
      handler(ce.detail);
    }
  };
  window.addEventListener('maillite:host-navigate', listener);
  return () => {
    window.removeEventListener('maillite:host-navigate', listener);
  };
}

export function emitHostNavigateLocal(payload: HostNavigatePayload): void {
  window.dispatchEvent(new CustomEvent('maillite:host-navigate', { detail: payload }));
}

function showHostDownloadToast(savedPath: string, isBackup = false): void {
  if (typeof document === 'undefined' || !savedPath) return;
  const existing = document.getElementById('mh-host-download-toast');
  if (existing) existing.remove();

  const isEn = (localStorage.getItem('mh_lang') || '').toLowerCase() === 'en';
  const fileName = savedPath.split(/[/\\]/).pop() || savedPath;

  const toast = document.createElement('div');
  toast.id = 'mh-host-download-toast';
  toast.className =
    'fixed right-5 bottom-5 z-[120] max-w-sm px-3.5 py-2.5 rounded-xl bg-slate-900/94 dark:bg-slate-800/95 text-white text-xs shadow-2xl border border-white/12 flex items-center gap-3 tg-pop-in';

  const textSpan = document.createElement('span');
  textSpan.className = 'truncate';
  textSpan.textContent = isBackup
    ? isEn
      ? `Saved backup: ${fileName}`
      : `已保存备份包：${fileName}`
    : isEn
      ? `Saved: ${fileName}`
      : `已保存附件：${fileName}`;

  const revealBtn = document.createElement('button');
  revealBtn.type = 'button';
  revealBtn.className =
    'shrink-0 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer';
  revealBtn.textContent = isEn ? 'Show in Folder' : '打开所在目录';
  revealBtn.onclick = () => {
    void revealHostPath(savedPath);
    toast.remove();
  };

  toast.appendChild(textSpan);
  toast.appendChild(revealBtn);
  document.body.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, 5500);
}

/**
 * 附件下载统一处理：普通浏览器保持原生 <a download> 行为，桌面/移动宿主模式下调用原生另存为对话框并支持一键定位文件。
 */
export function handleAttachmentLinkClick(
  ev: { preventDefault: () => void; stopPropagation: () => void },
  messageId: number,
  attachmentId: number,
  filename: string
): void {
  if (!isHostApp()) return;
  ev.preventDefault();
  ev.stopPropagation();
  void saveHostAttachment(messageId, attachmentId, filename).then((res) => {
    if (res.ok && !res.cancelled && res.saved_path) {
      showHostDownloadToast(res.saved_path);
    }
  });
}

/**
 * 原信 (.eml) 导出统一处理：桌面宿主模式下弹出系统原生另存为对话框并支持一键定位文件。
 */
export function handleRawMessageExportClick(
  ev: { preventDefault: () => void; stopPropagation: () => void },
  messageId: number,
  filename?: string
): void {
  if (!isHostApp()) return;
  ev.preventDefault();
  ev.stopPropagation();
  const targetName = (filename || '').trim() || `maillite-${messageId}.eml`;
  void saveHostAttachment(messageId, 0, targetName, true).then((res) => {
    if (res.ok && !res.cancelled && res.saved_path) {
      showHostDownloadToast(res.saved_path);
    }
  });
}
