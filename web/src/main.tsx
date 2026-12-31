import React, {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import ReactDOM from 'react-dom/client';
import { waapi, type WAAPIAnimation } from 'animejs';
import { BootSplashStage } from './components/BootSplashStage';
import { PrivacyModePill } from './components/PrivacyModePill';
import { IS_LITE_EDITION } from './edition';
import { useGlobalPrivacyMaskShortcut } from './hooks/usePrivacyMask';
import { getCurrentLocale, I18nProvider, useI18n } from './i18n';
import { initPlatformBridge, onHostNavigate, syncRouteRootClasses } from './platform/bridge';

const loadClassicApp = () =>
  import('./App').then((m) => ({ default: m.App }));
const loadTelegramApp = () =>
  import('./tg/TelegramApp').then((m) => ({ default: m.TelegramApp }));
const LazyApp = React.lazy(loadClassicApp);
const LazyTelegramApp = React.lazy(loadTelegramApp);
import {
  buildWorkbenchFallbackPlan,
  buildWorkbenchIrisPlan,
  canRunRichMotion,
  resolveWorkbenchDirection,
  safeRevertAnimations,
} from './utils/animeMotion';
import { applyPrivacyMaskDomAttrs, readPrivacyMaskPrefs } from './utils/privacyPrefs';
import { notifyMemoryReleased, releaseRuntimeMemory } from './utils/renderMemory';
import './index.css';

// 首帧挂载前同步隐私屏蔽属性，避免录屏途中刷新页面闪露真实邮箱
applyPrivacyMaskDomAttrs(readPrivacyMaskPrefs());
void initPlatformBridge();

const PREFERRED_UI_KEY = 'mh_preferred_ui';
const CHUNK_RELOAD_GUARD_KEY = 'mh_chunk_reload_ts';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

function isDynamicChunkLoadError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
      ? err
      : '';
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(
    msg
  );
}

function tryAutoReloadOnChunkSkew(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const now = Date.now();
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY) || '0');
    if (last > 0 && now - last < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
  } catch {
    // sessionStorage 受限时仅放弃防抖记录，不自动循环刷新
    return false;
  }
  window.location.reload();
  return true;
}

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (ev) => {
    if (tryAutoReloadOnChunkSkew()) {
      ev.preventDefault();
    }
  });
}

function readPreferredUI(): 'tg' | 'classic' | null {
  try {
    const v = localStorage.getItem(PREFERRED_UI_KEY);
    if (v === 'tg' || v === 'classic') return v;
  } catch {
    // ignore
  }
  return null;
}

function savePreferredUI(ui: 'tg' | 'classic'): void {
  try {
    localStorage.setItem(PREFERRED_UI_KEY, ui);
  } catch {
    // ignore
  }
}

function detectIsTelegramRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  if (p === '/tg' || p.startsWith('/tg/')) return true;

  const q = new URLSearchParams(window.location.search);
  const uiParam = (q.get('ui') || '').toLowerCase();
  if (uiParam === 'tg') return true;
  if (uiParam === 'classic') return false;

  // 访问根路径 '/' 时：优先尊重浏览器当前历史帧记录（支持前进/后退精确还原），其次恢复上次停留视图
  if (p === '/' || p === '') {
    const histUi = (window.history?.state as { mhUi?: string } | null)?.mhUi;
    if (histUi === 'tg') return true;
    if (histUi === 'classic') return false;

    const pref = readPreferredUI();
    if (pref === 'tg') return true;
    if (pref === 'classic') return false;
    return IS_LITE_EDITION;
  }
  return false;
}

function syncRouteHeadBranding(
  isTG: boolean,
  tr: (zh: string, en: string) => string
): void {
  const mf = document.getElementById('mh-manifest');
  const at = document.getElementById('mh-apple-title');
  const fSvg = document.getElementById('mh-favicon-svg');
  const fPng = document.getElementById('mh-favicon-png');
  const aIcon = document.getElementById('mh-apple-icon');

  if (fSvg) fSvg.setAttribute('href', '/icon.svg?v=3');
  if (fPng) fPng.setAttribute('href', '/icon-192.png?v=3');
  if (aIcon) aIcon.setAttribute('href', '/icon-180.png?v=3');

  if (isTG) {
    document.title = IS_LITE_EDITION
      ? tr('TeleMail · 多邮箱对话看信台', 'TeleMail · Chat-Style Multi-Mailbox Inbox')
      : tr('TeleMail · Telegram 对话看信台', 'TeleMail · Chat-Style Multi-Mailbox Inbox');
    if (mf) mf.setAttribute('href', '/tg-manifest.webmanifest?v=3');
    if (at) at.setAttribute('content', 'TeleMail');
  } else {
    document.title = tr(
      'MailLite · 多邮箱聚合收件台',
      'MailLite · Multi-Mailbox Real-Time Inbox'
    );
    if (mf) mf.setAttribute('href', '/manifest.webmanifest?v=3');
    if (at) at.setAttribute('content', 'MailLite');
  }
}

type ViewTransitionLike = {
  ready?: Promise<void>;
  finished: Promise<void>;
};

const RootRouter: React.FC = () => {
  const [initialBootIsTG] = useState<boolean>(() => detectIsTelegramRoute());
  const [isTG, setIsTG] = useState<boolean>(initialBootIsTG);
  const [fallbackSwitchSeq, setFallbackSwitchSeq] = useState<number>(0);

  const isTGRef = useRef<boolean>(isTG);
  isTGRef.current = isTG;
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageAnimRef = useRef<WAAPIAnimation | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const vtSeqRef = useRef<number>(0);
  const vtAnimsRef = useRef<Animation[]>([]);
  const lastOriginRef = useRef<{ x: number; y: number; ts: number } | null>(null);

  const cancelActiveVTAnimations = useCallback((anims?: Animation[]) => {
    const list = anims ?? vtAnimsRef.current;
    for (const anim of list) {
      try {
        anim.cancel();
      } catch {
        // 忽略已释放动画实例
      }
    }
    if (!anims || anims === vtAnimsRef.current) {
      vtAnimsRef.current = [];
    } else {
      vtAnimsRef.current = vtAnimsRef.current.filter((a) => !anims.includes(a));
    }
  }, []);

  const { tr } = useI18n();
  useGlobalPrivacyMaskShortcut();

  useEffect(() => {
    return () => {
      cancelActiveVTAnimations();
    };
  }, [cancelActiveVTAnimations]);

  // 捕获最近一次指针/按钮触发坐标，用于 `/` ⇄ `/tg` ViewTransition 光学光圈揭幕定位
  useEffect(() => {
    const capturePointer = (ev: PointerEvent) => {
      if (ev.clientX > 0 || ev.clientY > 0) {
        lastOriginRef.current = { x: ev.clientX, y: ev.clientY, ts: performance.now() };
      }
    };
    const captureClick = (ev: MouseEvent) => {
      if (ev.clientX > 0 || ev.clientY > 0) {
        lastOriginRef.current = { x: ev.clientX, y: ev.clientY, ts: performance.now() };
        return;
      }
      if (ev.target instanceof Element) {
        const rect = ev.target.getBoundingClientRect();
        if (rect.width > 0 || rect.height > 0) {
          lastOriginRef.current = {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
            ts: performance.now(),
          };
        }
      }
    };
    window.addEventListener('pointerdown', capturePointer, { capture: true, passive: true });
    window.addEventListener('click', captureClick, { capture: true, passive: true });
    return () => {
      window.removeEventListener('pointerdown', capturePointer, { capture: true });
      window.removeEventListener('click', captureClick, { capture: true });
    };
  }, []);

  // 过渡结束后再摘除 <html> 上的过渡标记：立即 removeAttribute 会让 <html> 属性变更触发整页
  // （数千节点）同步样式重算，正好卡在光圈动画落定的那一帧；放到空闲时段清理，画面已稳定无感知。
  const scheduleWorkbenchVtAttrCleanup = useCallback((seq: number) => {
    const cleanup = () => {
      if (seq !== vtSeqRef.current) return;
      document.documentElement.removeAttribute('data-mh-workbench-vt');
      document.documentElement.removeAttribute('data-mh-workbench-dir');
    };
    const idle = (window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    }).requestIdleCallback;
    if (typeof idle === 'function') {
      idle(cleanup, { timeout: 1200 });
    } else {
      window.setTimeout(cleanup, 180);
    }
  }, []);

  const clearStageInlineStyles = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    el.style.clipPath = '';
    el.style.transform = '';
    el.style.opacity = '';
  }, []);

  const triggerWorkbenchSwitch = useCallback(
    (nextIsTG: boolean, options?: { preferIris?: boolean }) => {
      const prevIsTG = isTGRef.current;
      if (prevIsTG === nextIsTG) return;
      isTGRef.current = nextIsTG;

      const commitSwitch = () => {
        if (isTGRef.current !== nextIsTG) return;

        if (!canRunRichMotion() || document.visibilityState === 'hidden') {
          lastOriginRef.current = null;
          setIsTG(nextIsTG);
          return;
        }

        const preferIris = options?.preferIris ?? true;
        const now = performance.now();
        const recentOrigin =
          preferIris &&
          lastOriginRef.current &&
          now - lastOriginRef.current.ts <= 650
            ? lastOriginRef.current
            : null;
        lastOriginRef.current = null;

        const docWithVT = document as Document & {
          startViewTransition?: (cb: () => void) => ViewTransitionLike;
        };

        if (typeof docWithVT.startViewTransition === 'function') {
          const supportsClipCircle =
            typeof CSS !== 'undefined' &&
            typeof CSS.supports === 'function' &&
            CSS.supports('clip-path', 'circle(50% at 50% 50%)');
          const useIrisReveal = Boolean(recentOrigin && supportsClipCircle);
          const direction = resolveWorkbenchDirection(nextIsTG);
          const mySeq = ++vtSeqRef.current;
          const myAnims: Animation[] = [];
          // 启动新一轮 ViewTransition 前立即撤销上一轮挂在 documentElement 上的 fill:forwards 伪元素动画，
          // 防止上一轮 to-classic 的 ::view-transition-old(root) circle(0px) 残留导致下一轮底层旧视图首帧被裁空
          cancelActiveVTAnimations();

          try {
            document.documentElement.setAttribute(
              'data-mh-workbench-vt',
              useIrisReveal ? 'iris' : 'fade'
            );
            document.documentElement.setAttribute('data-mh-workbench-dir', direction);
            const vt = docWithVT.startViewTransition(() => {
              try {
                flushSync(() => {
                  setIsTG(nextIsTG);
                });
              } catch {
                setIsTG(nextIsTG);
              }
            });

            if (useIrisReveal && recentOrigin && vt.ready) {
              const plan = buildWorkbenchIrisPlan({
                nextIsTG,
                originX: recentOrigin.x,
                originY: recentOrigin.y,
                viewportWidth: window.innerWidth || 1440,
                viewportHeight: window.innerHeight || 900,
              });
              const readyPromise = vt.ready;
              void (async () => {
                try {
                  await readyPromise;
                  if (mySeq !== vtSeqRef.current) return;
                  for (const layer of plan.layers) {
                    const anim = document.documentElement.animate(layer.keyframes, {
                      duration: layer.durationMs,
                      delay: layer.delayMs ?? 0,
                      easing: layer.easing,
                      fill: 'forwards',
                      pseudoElement: layer.pseudoElement,
                    });
                    myAnims.push(anim);
                    vtAnimsRef.current.push(anim);
                  }
                } catch {
                  // 旧过渡在就绪前被新切换中断时安全忽略
                }
              })();
            }

            void (async () => {
              try {
                await vt.finished;
              } catch {
                // 快速连点跳过旧 ViewTransition 时会产生预期内的 AbortError，静默吸收避免未捕获拒绝报错
              } finally {
                cancelActiveVTAnimations(myAnims);
                if (mySeq === vtSeqRef.current) {
                  scheduleWorkbenchVtAttrCleanup(mySeq);
                }
              }
            })();
            return;
          } catch {
            cancelActiveVTAnimations(myAnims);
            if (mySeq === vtSeqRef.current) {
              scheduleWorkbenchVtAttrCleanup(mySeq);
            }
          }
        }

        setIsTG(nextIsTG);
        setFallbackSwitchSeq((s) => s + 1);
      };

      // 先预加载目标视图懒加载分片，再提交切换与 ViewTransition，保证零白屏闪烁
      const preload = nextIsTG ? loadTelegramApp() : loadClassicApp();
      void preload.then(commitSwitch, commitSwitch);
    },
    [cancelActiveVTAnimations, scheduleWorkbenchVtAttrCleanup]
  );

  // 不支持 ViewTransition 的旧版引擎单实例合成器显影兜底（结束与中断严格 revert 归零内联样式）
  useLayoutEffect(() => {
    if (fallbackSwitchSeq === 0) return;

    safeRevertAnimations([stageAnimRef.current]);
    stageAnimRef.current = null;
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }

    const stageEl = stageRef.current;
    if (!stageEl || !canRunRichMotion()) {
      clearStageInlineStyles();
      return;
    }

    clearStageInlineStyles();
    let settled = false;
    const settleCleanly = () => {
      if (settled) return;
      settled = true;
      safeRevertAnimations([stageAnimRef.current]);
      stageAnimRef.current = null;
      clearStageInlineStyles();
    };

    const plan = buildWorkbenchFallbackPlan(isTG);
    settleTimerRef.current = setTimeout(settleCleanly, plan.settleSafetyMs);
    stageAnimRef.current = waapi.animate(stageEl, {
      opacity: plan.opacity,
      transform: plan.transform,
      duration: plan.durationMs,
      ease: plan.easing,
      onComplete: () => {
        if (settleTimerRef.current) {
          clearTimeout(settleTimerRef.current);
          settleTimerRef.current = null;
        }
        settleCleanly();
      },
    });

    return () => {
      if (settleTimerRef.current) {
        clearTimeout(settleTimerRef.current);
        settleTimerRef.current = null;
      }
      safeRevertAnimations([stageAnimRef.current]);
      stageAnimRef.current = null;
      clearStageInlineStyles();
    };
  }, [fallbackSwitchSeq, isTG, clearStageInlineStyles]);

  useEffect(() => {
    const p = window.location.pathname.toLowerCase();
    const uiParam = (
      new URLSearchParams(window.location.search).get('ui') || ''
    ).toLowerCase();
    if (p === '/tg' || p.startsWith('/tg/') || uiParam === 'tg') {
      savePreferredUI('tg');
    } else if (uiParam === 'classic') {
      savePreferredUI('classic');
    }

    syncRouteHeadBranding(isTG, tr);
    syncRouteRootClasses(isTG);
    const prevState =
      window.history.state && typeof window.history.state === 'object'
        ? (window.history.state as Record<string, unknown>)
        : {};
    if (isTG) {
      savePreferredUI('tg');
      if (p === '/' || p === '') {
        window.history.replaceState(
          { ...prevState, mhUi: 'tg' },
          '',
          `/tg${window.location.search}`
        );
      } else if (prevState.mhUi !== 'tg') {
        window.history.replaceState(
          { ...prevState, mhUi: 'tg' },
          '',
          `${window.location.pathname}${window.location.search}`
        );
      }
    } else {
      savePreferredUI('classic');
      if (prevState.mhUi !== 'classic') {
        window.history.replaceState(
          { ...prevState, mhUi: 'classic' },
          '',
          `${window.location.pathname}${window.location.search}`
        );
      }
    }

    const onPopState = () => {
      triggerWorkbenchSwitch(detectIsTelegramRoute(), { preferIris: false });
    };
    // 兼容 Safari / Safari Web App (Add to Dock)：当阅读器不可用并透传 ⌘⇧R 时，按用户直觉执行刷新
    const onCaptureKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.metaKey &&
        ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.isComposing &&
        ev.key.toLowerCase() === 'r'
      ) {
        ev.preventDefault();
        window.location.reload();
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onCaptureKeyDown, { capture: true });
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onCaptureKeyDown, { capture: true });
    };
  }, [isTG, tr, triggerWorkbenchSwitch]);

  const navigateTo = useCallback(
    (
      targetPath: '/' | '/tg',
      searchQuery = '',
      options?: { preferIris?: boolean }
    ) => {
      const targetUi = targetPath === '/tg' ? 'tg' : 'classic';
      const nextIsTG = targetPath === '/tg';
      savePreferredUI(targetUi);
      const normalizedQuery = searchQuery
        ? searchQuery.startsWith('?')
          ? searchQuery
          : `?${searchQuery}`
        : '';
      const fullUrl = normalizedQuery ? `${targetPath}${normalizedQuery}` : targetPath;
      if (
        window.location.pathname !== targetPath ||
        window.location.search !== normalizedQuery
      ) {
        window.history.pushState({ mhUi: targetUi }, '', fullUrl);
      } else {
        window.history.replaceState({ mhUi: targetUi }, '', fullUrl);
      }
      triggerWorkbenchSwitch(nextIsTG, options);
    },
    [triggerWorkbenchSwitch]
  );

  useEffect(() => {
    return onHostNavigate((payload) => {
      // 宿主菜单「释放内存」：只释放已渲染正文与缓存，不重新加载界面、不丢当前会话
      if (payload.release_memory) {
        notifyMemoryReleased(releaseRuntimeMemory());
      }
      const rawRoute = typeof payload.route === 'string' ? payload.route.trim() : '';
      let targetPath: '/' | '/tg' | null = null;
      const params = new URLSearchParams();

      if (rawRoute === '/' || rawRoute.startsWith('/?')) {
        targetPath = '/';
        const qIdx = rawRoute.indexOf('?');
        if (qIdx >= 0) {
          new URLSearchParams(rawRoute.slice(qIdx + 1)).forEach((v, k) => params.set(k, v));
        }
      } else if (rawRoute === '/tg' || rawRoute.startsWith('/tg?')) {
        targetPath = '/tg';
        const qIdx = rawRoute.indexOf('?');
        if (qIdx >= 0) {
          new URLSearchParams(rawRoute.slice(qIdx + 1)).forEach((v, k) => params.set(k, v));
        }
      }

      if (payload.chat === 'otp_bot' || payload.chat === 'otp') {
        targetPath = '/tg';
        params.set('chat', 'otp');
      } else if (targetPath === '/tg' && typeof payload.sender_key === 'string' && payload.sender_key.trim()) {
        params.set('sender', payload.sender_key.trim());
      }

      const mid = Number(payload.message_id || 0);
      if (Number.isInteger(mid) && mid > 0) {
        params.set('message_id', String(mid));
      }

      if (targetPath) {
        navigateTo(targetPath, params.toString(), { preferIris: false });
      }
    });
  }, [navigateTo]);

  return (
    <div className="relative h-dvh w-screen overflow-hidden bg-[#f4f3ef] dark:bg-[#0e1117]">
      <div
        ref={stageRef}
        data-mh-workbench-active={isTG ? 'tg' : 'classic'}
        className="relative z-20 h-dvh w-screen"
      >
        <Suspense fallback={null}>
          {isTG ? (
            <LazyTelegramApp key="wb-tg" onNavigateClassic={() => navigateTo('/')} />
          ) : (
            <LazyApp
              key="wb-classic"
              onNavigateTelegram={(query?: string) => navigateTo('/tg', query || '')}
            />
          )}
        </Suspense>
      </div>

      <PrivacyModePill />
      <BootSplashStage initialIsTG={initialBootIsTG} />
    </div>
  );
};

interface ErrorBoundaryState {
  error: Error | null;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    if (isDynamicChunkLoadError(error) && tryAutoReloadOnChunkSkew()) {
      return;
    }
    console.error('[MailLite] Uncaught UI render error:', error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }
    const isEn = getCurrentLocale() === 'en';
    const onTGRoute = detectIsTelegramRoute();
    const detail = `${error.name || 'Error'}: ${error.message || 'Unknown error'}`;

    const handleSwitchAlternateView = () => {
      if (onTGRoute) {
        savePreferredUI('classic');
        window.location.assign('/?ui=classic');
      } else {
        savePreferredUI('tg');
        window.location.assign('/tg');
      }
    };

    return (
      <div className="h-dvh w-screen flex items-center justify-center p-6 bg-slate-50 text-slate-900 dark:bg-tg-canvas dark:text-tg-text desktop-drag-region">
        <div className="w-full max-w-md rounded-2xl bg-white dark:bg-tg-panel border border-slate-200 dark:border-tg-border-strong shadow-2xl p-6 space-y-4 desktop-no-drag">
          <div className="space-y-1">
            <h2 className="text-base font-semibold">
              {isEn ? 'Interface Rendering Error' : '界面加载或渲染发生异常'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-tg-muted leading-relaxed">
              {isEn
                ? 'Backend assets may have been updated or a view encountered an unexpected state. Your mailbox data is safe — reload to recover immediately.'
                : '后台服务可能刚完成版本更新，或当前视图遇到异常状态。您的本地邮件数据安全无损，点击下方按钮即可立即恢复。'}
            </p>
          </div>
          <pre className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/80 dark:border-rose-800/60 text-[11px] font-mono text-rose-700 dark:text-rose-300 whitespace-pre-wrap break-all max-h-40 overflow-y-auto select-text">
            {detail}
          </pre>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="flex-1 py-2 px-4 rounded-xl bg-tg-accent hover:bg-tg-accent-hover text-white text-xs font-semibold cursor-pointer"
            >
              {isEn ? 'Reload Interface' : '重新加载界面'}
            </button>
            <button
              type="button"
              onClick={handleSwitchAlternateView}
              className="py-2 px-3.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-tg-surface dark:hover:bg-tg-elevated text-slate-700 dark:text-tg-text text-xs font-medium cursor-pointer"
            >
              {onTGRoute
                ? isEn
                  ? 'Classic View'
                  : '切回三栏视图'
                : isEn
                ? 'TG View'
                : '切换 TG 视图'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <I18nProvider>
        <RootRouter />
      </I18nProvider>
    </AppErrorBoundary>
  </React.StrictMode>
);
