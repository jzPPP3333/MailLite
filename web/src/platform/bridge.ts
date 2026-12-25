// 极薄跨端原生宿主桥接层（纯标准同源 HTTP，零绑定 Wails/Tauri 私有 SDK，桌面端 Wails v3 与未来 gomobile 100% 共用）
import { useSyncExternalStore } from 'react';
import {
  ACTIVE_MODAL_SELECTOR,
  evaluateWindowDragTarget,
} from '../utils/desktopWindowDrag';
import { stripTrackingParamsPreservingOrder } from '../utils/trackingStrip';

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
  route?: string;
  classic_layout?: 'floating-paper' | 'tri-islands';
  has_unsaved_draft?: boolean;
}

export interface HostNavigatePayload {
  route?: '/' | '/tg' | (string & {});
  chat?: 'otp_bot' | string;
  message_id?: number;
  sender_key?: string;
  open_settings?: boolean;
  open_updates?: boolean;
  open_palette?: boolean;
  compose?: boolean;
  fullscreen?: boolean;
  /** 宿主菜单「释放内存」请求：释放已渲染正文与缓存，但不重新加载界面 */
  release_memory?: boolean;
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
let lastSyncedHostRoute: string | null = null;
let lastSyncedHostClassicLayout: 'floating-paper' | 'tri-islands' | null = null;
let lastSyncedHostDraftState: boolean | null = null;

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

export function syncRouteRootClasses(isTG: boolean): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('maillite-route-tg', isTG);
  root.classList.toggle('maillite-route-classic', !isTG);
}

export function syncHostRoute(route: string): void {
  const normalized = (route || '').trim() || '/';
  const isTG = normalized === '/tg' || normalized.startsWith('/tg?');
  syncRouteRootClasses(isTG);
  // 同步去重，确保连续上报顺序与实际调用顺序一致（避免异步 then 内乱序发请求）
  if (lastSyncedHostRoute === normalized) return;
  lastSyncedHostRoute = normalized;
  void initPlatformBridge().then((st) => {
    if (!st.is_host) return;
    void updateHostPrefs({ route: normalized });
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

export function syncHostDraftState(hasUnsavedDraft: boolean): void {
  const next = Boolean(hasUnsavedDraft);
  void initPlatformBridge().then((st) => {
    if (!st.is_host) return;
    if (lastSyncedHostDraftState === next) return;
    lastSyncedHostDraftState = next;
    void updateHostPrefs({ has_unsaved_draft: next });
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
  const cleaned = stripTrackingParamsPreservingOrder((rawURL || '').trim());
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
  const isEn = isEnLocale();
  const fileName = savedPath.split(/[/\\]/).pop() || savedPath;
  const label = isBackup
    ? isEn
      ? `Saved backup: ${fileName}`
      : `已保存备份包：${fileName}`
    : isEn
      ? `Saved: ${fileName}`
      : `已保存附件：${fileName}`;
  showDownloadFeedbackToast({
    message: label,
    revealPath: savedPath,
  });
}

function showDownloadFeedbackToast(opts: {
  message: string;
  revealPath?: string;
  tone?: 'default' | 'error';
  durationMs?: number;
}): void {
  if (typeof document === 'undefined' || !opts.message) return;
  const existing = document.getElementById('mh-host-download-toast');
  if (existing) existing.remove();

  const isEn = isEnLocale();
  const isError = opts.tone === 'error';

  const toast = document.createElement('div');
  toast.id = 'mh-host-download-toast';
  toast.className = isError
    ? 'fixed right-5 bottom-5 z-[120] max-w-sm px-3.5 py-2.5 rounded-xl bg-rose-950/94 text-rose-100 text-xs shadow-2xl border border-rose-400/25 flex items-center gap-3 tg-pop-in'
    : 'fixed right-5 bottom-5 z-[120] max-w-sm px-3.5 py-2.5 rounded-xl bg-slate-900/94 dark:bg-slate-800/95 text-white text-xs shadow-2xl border border-white/12 flex items-center gap-3 tg-pop-in';

  const textSpan = document.createElement('span');
  textSpan.className = 'truncate';
  textSpan.textContent = opts.message;
  toast.appendChild(textSpan);

  if (!isError && opts.revealPath && isHostApp()) {
    const revealBtn = document.createElement('button');
    revealBtn.type = 'button';
    revealBtn.className =
      'shrink-0 px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-medium cursor-pointer';
    revealBtn.textContent = isEn ? 'Show in Folder' : '打开所在目录';
    revealBtn.onclick = () => {
      void revealHostPath(opts.revealPath!);
      toast.remove();
    };
    toast.appendChild(revealBtn);
  }

  document.body.appendChild(toast);

  window.setTimeout(() => {
    toast.remove();
  }, opts.durationMs ?? (isError ? 4500 : 5500));
}

export interface BatchAttachmentDownloadItem {
  message_id: number;
  attachment_id: number;
  filename: string;
}

export interface BatchAttachmentDownloadResult {
  ok: boolean;
  cancelled?: boolean;
  saved_count?: number;
  skipped_count?: number;
  saved_path?: string;
  saved_dir?: string;
  mode?: 'single' | 'dir' | 'zip' | 'web-single' | 'web-zip';
  error?: string;
}

function parseContentDispositionFilename(raw: string | null): string {
  if (!raw) return '';
  const utf8Match = raw.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^"|"$/g, ''));
    } catch {
      // fallback to plain filename
    }
  }
  const plainMatch = raw.match(/filename\s*=\s*(?:"([^"]+)"|([^;]+))/i);
  const candidate = (plainMatch?.[1] || plainMatch?.[2] || '').trim();
  return candidate.replace(/^"|"$/g, '');
}

function triggerBrowserUrlDownload(url: string, filename: string): void {
  if (typeof document === 'undefined') return;
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function postHostBatchAttachmentsSave(
  payload: Record<string, unknown>,
  archiveName: string,
  isEn: boolean
): Promise<BatchAttachmentDownloadResult> {
  try {
    const res = await fetch('/api/host/save-attachments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errMsg = await resolveBatchFetchError(
        res,
        isEn,
        'Batch save failed',
        '批量保存失败'
      );
      showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
      return { ok: false, error: errMsg };
    }
    const data = await res.json().catch(() => ({}));
    const cancelled = Boolean(data.cancelled);
    const savedCount = Number(data.saved_count || 0);
    const skippedCount = Number(data.skipped_count || 0);
    const savedPath = String(data.saved_path || '');
    const savedDir = String(data.saved_dir || '');
    const mode = (data.mode || 'dir') as BatchAttachmentDownloadResult['mode'];

    if (!cancelled && savedCount > 0) {
      const folderName = savedDir ? savedDir.split(/[/\\]/).pop() || savedDir : '';
      const fileName = savedPath ? savedPath.split(/[/\\]/).pop() || savedPath : '';
      const skipSuffix =
        skippedCount > 0
          ? isEn
            ? ` (${skippedCount} skipped)`
            : `（跳过 ${skippedCount} 个不可用）`
          : '';
      let msg = '';
      if (mode === 'dir' && folderName) {
        msg = isEn
          ? `Saved ${savedCount} files to ${folderName}${skipSuffix}`
          : `已保存 ${savedCount} 个附件到「${folderName}」${skipSuffix}`;
      } else if (mode === 'zip' && savedPath) {
        const zipName = fileName || archiveName;
        msg = isEn
          ? `Saved ${savedCount} files as ${zipName}${skipSuffix}`
          : `已打包保存 ${savedCount} 个附件：${zipName}${skipSuffix}`;
      } else if (mode === 'single' && fileName) {
        msg = isEn
          ? `Saved: ${fileName}${skipSuffix}`
          : `已保存附件：${fileName}${skipSuffix}`;
      } else {
        msg = isEn
          ? `Saved ${savedCount} files${skipSuffix}`
          : `已保存 ${savedCount} 个附件${skipSuffix}`;
      }
      showDownloadFeedbackToast({
        message: msg,
        revealPath: savedPath || undefined,
      });
    }

    return {
      ok: true,
      cancelled,
      saved_count: savedCount,
      skipped_count: skippedCount,
      saved_path: savedPath,
      saved_dir: savedDir,
      mode,
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error
        ? err.message
        : isEn
          ? 'Failed to save attachments'
          : '批量保存附件失败';
    showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
    return { ok: false, error: errMsg };
  }
}

/**
 * 统一多附件一键下载入口：
 * - 单选 1 个附件：直接下载原文件（Web 原生 <a download> / 桌面端单文件另存为），不套多余 ZIP 壳；
 * - 多选 ≥2 个附件：桌面宿主模式调用原生目录选择器直接落盘原文件（自动去重防覆盖并支持一键定位）；
 *   Web 浏览器模式调用 /api/attachments/batch-download 一次性打包 ZIP 下载，绕开浏览器多文件弹窗拦截。
 */
export async function downloadAttachmentsBatch(
  rawItems: readonly BatchAttachmentDownloadItem[],
  options?: { archiveName?: string }
): Promise<BatchAttachmentDownloadResult> {
  const isEn = isEnLocale();
  const seen = new Set<string>();
  const items: BatchAttachmentDownloadItem[] = [];
  for (const it of rawItems) {
    if (!it || it.message_id <= 0 || it.attachment_id <= 0) continue;
    const key = `${it.message_id}:${it.attachment_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      message_id: it.message_id,
      attachment_id: it.attachment_id,
      filename: (it.filename || '').trim() || `attachment-${it.attachment_id}.bin`,
    });
  }

  if (items.length === 0) {
    return {
      ok: false,
      error: isEn ? 'Please select at least one attachment' : '请至少选择一个附件',
    };
  }

  // 单项直下原文件
  if (items.length === 1) {
    const only = items[0];
    if (isHostApp()) {
      const res = await saveHostAttachment(
        only.message_id,
        only.attachment_id,
        only.filename
      );
      if (res.ok && !res.cancelled && res.saved_path) {
        showHostDownloadToast(res.saved_path);
      } else if (!res.ok && res.error) {
        showDownloadFeedbackToast({ message: res.error, tone: 'error' });
      }
      return {
        ok: res.ok,
        cancelled: res.cancelled,
        saved_count: res.ok && !res.cancelled ? 1 : 0,
        saved_path: res.saved_path,
        mode: 'single',
        error: res.error,
      };
    }
    triggerBrowserUrlDownload(
      `/api/messages/${only.message_id}/attachments/${only.attachment_id}`,
      only.filename
    );
    return { ok: true, saved_count: 1, mode: 'web-single' };
  }

  const archiveName =
    (options?.archiveName || '').trim() || `maillite-attachments-${items.length}.zip`;

  // 桌面原生宿主模式：弹出目录选择器直接保存原文件（或自动降级保存 ZIP）
  if (isHostApp()) {
    return postHostBatchAttachmentsSave(
      {
        items,
        archive_name: archiveName,
      },
      archiveName,
      isEn
    );
  }

  // 普通浏览器模式：调用流式 ZIP 打包接口，一次性触发下载
  try {
    const res = await fetch('/api/attachments/batch-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: items.map(({ message_id, attachment_id }) => ({
          message_id,
          attachment_id,
        })),
        archive_name: archiveName,
      }),
    });
    if (!res.ok) {
      const errMsg = await resolveBatchFetchError(
        res,
        isEn,
        'Batch download failed',
        '批量下载失败'
      );
      showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
      return { ok: false, error: errMsg };
    }
    const parsed = await downloadZipResponseWithToast(res, archiveName, items.length);

    const skipSuffix =
      parsed.skippedCount > 0
        ? isEn
          ? ` (${parsed.skippedCount} skipped)`
          : `（跳过 ${parsed.skippedCount} 个不可用）`
        : '';
    showDownloadFeedbackToast({
      message: isEn
        ? `Downloading ${parsed.includedCount} attachments (ZIP)${skipSuffix}`
        : `已开始下载 ${parsed.includedCount} 个附件（ZIP）${skipSuffix}`,
      durationMs: 4000,
    });

    return {
      ok: true,
      saved_count: parsed.includedCount,
      skipped_count: parsed.skippedCount,
      mode: 'web-zip',
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error
        ? err.message
        : isEn
          ? 'Batch download failed'
          : '批量下载附件失败';
    showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
    return { ok: false, error: errMsg };
  }
}

function dedupePositiveMessageIds(messageIds: readonly number[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of messageIds) {
    const id = Number(raw);
    if (!Number.isFinite(id) || id <= 0 || !Number.isInteger(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

async function resolveBatchFetchError(
  res: Response,
  isEn: boolean,
  fallbackEn: string,
  fallbackZh: string
): Promise<string> {
  const data = (await res.json().catch(() => ({}))) as { error?: unknown };
  const serverError = typeof data?.error === 'string' ? data.error.trim() : '';
  if (serverError) return serverError;
  return isEn ? `${fallbackEn} (${res.status})` : `${fallbackZh} (${res.status})`;
}

async function downloadZipResponseWithToast(
  res: Response,
  fallbackArchiveName: string,
  fallbackIncludedCount: number
): Promise<{ includedCount: number; skippedCount: number }> {
  const blob = await res.blob();
  const resolvedName =
    parseContentDispositionFilename(res.headers.get('Content-Disposition')) ||
    fallbackArchiveName;
  const includedHeader = res.headers.get('X-Batch-Included-Count');
  const skippedHeader = res.headers.get('X-Batch-Skipped-Count');
  const parsedIncluded =
    includedHeader != null && includedHeader !== '' ? Number(includedHeader) : Number.NaN;
  const includedCount = Number.isFinite(parsedIncluded) ? parsedIncluded : fallbackIncludedCount;
  const skippedCount = Number(skippedHeader || 0) || 0;

  const objectUrl = URL.createObjectURL(blob);
  try {
    triggerBrowserUrlDownload(objectUrl, resolvedName);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10000);
  }
  return { includedCount, skippedCount };
}

/**
 * 批量导出邮件为 .eml：
 * - 单封：复用单封 .eml 导出（桌面端原生另存为 / Web 直下 raw）；
 * - 多封：桌面宿主模式调用 /api/host/save-messages-eml 走原生文件/目录保存对话框；
 *   Web 模式调用 /api/messages/batch-eml 一次性打包 ZIP 下载并反馈导出数与跳过数。
 */
export async function downloadMessagesEMLBatch(
  messageIds: readonly number[],
  options?: { archiveName?: string }
): Promise<BatchAttachmentDownloadResult> {
  const isEn = isEnLocale();
  const uniqueIds = dedupePositiveMessageIds(messageIds);
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      error: isEn ? 'Please select at least one message' : '请至少选择一封邮件',
    };
  }

  if (uniqueIds.length === 1) {
    const onlyId = uniqueIds[0];
    const filename = `maillite-${onlyId}.eml`;
    if (isHostApp()) {
      const res = await saveHostAttachment(onlyId, 0, filename, true);
      if (res.ok && !res.cancelled && res.saved_path) {
        showHostDownloadToast(res.saved_path);
      } else if (!res.ok && res.error) {
        showDownloadFeedbackToast({ message: res.error, tone: 'error' });
      }
      return {
        ok: res.ok,
        cancelled: res.cancelled,
        saved_count: res.ok && !res.cancelled ? 1 : 0,
        saved_path: res.saved_path,
        mode: 'single',
        error: res.error,
      };
    }
    triggerBrowserUrlDownload(`/api/messages/${onlyId}/raw`, filename);
    return { ok: true, saved_count: 1, mode: 'web-single' };
  }

  const archiveName =
    (options?.archiveName || '').trim() || `maillite-emails-${uniqueIds.length}.zip`;

  if (isHostApp()) {
    try {
      const res = await fetch('/api/host/save-messages-eml', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: uniqueIds,
          archive_name: archiveName,
        }),
      });
      if (!res.ok) {
        const errMsg = await resolveBatchFetchError(
          res,
          isEn,
          'Batch export failed',
          '批量导出邮件失败'
        );
        showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
        return { ok: false, error: errMsg };
      }
      const data = await res.json().catch(() => ({}));
      const cancelled = Boolean(data.cancelled);
      const savedCount = Number(data.saved_count || 0);
      const skippedCount = Number(data.skipped_count || 0);
      const savedPath = String(data.saved_path || '');
      const savedDir = String(data.saved_dir || '');
      const mode = (data.mode || 'zip') as BatchAttachmentDownloadResult['mode'];

      if (!cancelled && savedCount > 0) {
        const folderName = savedDir ? savedDir.split(/[/\\]/).pop() || savedDir : '';
        const fileName = savedPath ? savedPath.split(/[/\\]/).pop() || savedPath : '';
        const skipSuffix =
          skippedCount > 0
            ? isEn
              ? ` (${skippedCount} skipped)`
              : `（跳过 ${skippedCount} 封）`
            : '';
        let msg = '';
        if (mode === 'dir' && folderName) {
          msg = isEn
            ? `Saved ${savedCount} messages (.eml) to ${folderName}${skipSuffix}`
            : `已导出 ${savedCount} 封邮件到「${folderName}」${skipSuffix}`;
        } else if (mode === 'single' && fileName) {
          msg = isEn
            ? `Saved message: ${fileName}${skipSuffix}`
            : `已导出原信：${fileName}${skipSuffix}`;
        } else if (savedPath) {
          const zipName = fileName || archiveName;
          msg = isEn
            ? `Saved ${savedCount} messages as ${zipName}${skipSuffix}`
            : `已打包导出 ${savedCount} 封邮件：${zipName}${skipSuffix}`;
        } else {
          msg = isEn
            ? `Saved ${savedCount} messages${skipSuffix}`
            : `已导出 ${savedCount} 封邮件${skipSuffix}`;
        }
        showDownloadFeedbackToast({
          message: msg,
          revealPath: savedPath || undefined,
        });
      }

      return {
        ok: true,
        cancelled,
        saved_count: savedCount,
        skipped_count: skippedCount,
        saved_path: savedPath,
        saved_dir: savedDir,
        mode,
      };
    } catch (err: unknown) {
      const errMsg =
        err instanceof Error
          ? err.message
          : isEn
            ? 'Batch export failed'
            : '批量导出邮件失败';
      showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
      return { ok: false, error: errMsg };
    }
  }

  try {
    const res = await fetch('/api/messages/batch-eml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: uniqueIds,
        archive_name: archiveName,
      }),
    });
    if (!res.ok) {
      const errMsg = await resolveBatchFetchError(
        res,
        isEn,
        'Batch export failed',
        '批量导出邮件失败'
      );
      showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
      return { ok: false, error: errMsg };
    }
    const parsed = await downloadZipResponseWithToast(res, archiveName, uniqueIds.length);
    const skipSuffix =
      parsed.skippedCount > 0
        ? isEn
          ? ` (${parsed.skippedCount} skipped)`
          : `（跳过 ${parsed.skippedCount} 封）`
        : '';
    showDownloadFeedbackToast({
      message: isEn
        ? `Downloading ${parsed.includedCount} messages (EML ZIP)${skipSuffix}`
        : `已开始下载 ${parsed.includedCount} 封邮件（EML ZIP）${skipSuffix}`,
      durationMs: 4000,
    });
    return {
      ok: true,
      saved_count: parsed.includedCount,
      skipped_count: parsed.skippedCount,
      mode: 'web-zip',
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error
        ? err.message
        : isEn
          ? 'Batch export failed'
          : '批量导出邮件失败';
    showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
    return { ok: false, error: errMsg };
  }
}

/**
 * 按邮件 ID 列表批量下载这些邮件的全部真实附件：
 * - 桌面宿主模式：调用 /api/host/save-attachments（支持 dir / single / zip 三模式与定位文件）；
 * - 普通浏览器模式：调用 /api/attachments/batch-download 打包 ZIP 下载。
 */
export async function downloadMessageAttachmentsBatch(
  messageIds: readonly number[],
  options?: { archiveName?: string }
): Promise<BatchAttachmentDownloadResult> {
  const isEn = isEnLocale();
  const uniqueIds = dedupePositiveMessageIds(messageIds);
  if (uniqueIds.length === 0) {
    return {
      ok: false,
      error: isEn ? 'Please select at least one message' : '请至少选择一封邮件',
    };
  }
  const archiveName =
    (options?.archiveName || '').trim() || `maillite-attachments-${uniqueIds.length}.zip`;

  if (isHostApp()) {
    return postHostBatchAttachmentsSave(
      {
        message_ids: uniqueIds,
        archive_name: archiveName,
      },
      archiveName,
      isEn
    );
  }

  try {
    const res = await fetch('/api/attachments/batch-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message_ids: uniqueIds,
        archive_name: archiveName,
      }),
    });
    if (!res.ok) {
      const errMsg = await resolveBatchFetchError(
        res,
        isEn,
        'Batch download failed',
        '批量下载附件失败'
      );
      showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
      return { ok: false, error: errMsg };
    }
    const parsed = await downloadZipResponseWithToast(res, archiveName, uniqueIds.length);
    const skipSuffix =
      parsed.skippedCount > 0
        ? isEn
          ? ` (${parsed.skippedCount} skipped)`
          : `（跳过 ${parsed.skippedCount} 个不可用）`
        : '';
    showDownloadFeedbackToast({
      message: isEn
        ? `Downloading ${parsed.includedCount} attachments (ZIP)${skipSuffix}`
        : `已开始下载 ${parsed.includedCount} 个附件（ZIP）${skipSuffix}`,
      durationMs: 4000,
    });
    return {
      ok: true,
      saved_count: parsed.includedCount,
      skipped_count: parsed.skippedCount,
      mode: 'web-zip',
    };
  } catch (err: unknown) {
    const errMsg =
      err instanceof Error
        ? err.message
        : isEn
          ? 'Batch download failed'
          : '批量下载附件失败';
    showDownloadFeedbackToast({ message: errMsg, tone: 'error' });
    return { ok: false, error: errMsg };
  }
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
