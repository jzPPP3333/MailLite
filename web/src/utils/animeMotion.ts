import {
  animate,
  createTimeline,
  spring,
  stagger,
  waapi,
  type JSAnimation,
  type Spring,
  type WAAPIAnimation,
} from 'animejs';
import { isPaneResizing, isPaneTransitioning } from './paneMotionCoordinator.ts';

/**
 * MailLite 全局 Anime.js 5.1 动效核心原语库：
 * 1. 遵循 Emil Kowalski & Apple Fluid Design 准则：
 *    - 高频键盘连按（如 J/K 切信 < 140ms）自动跳过动画，保持零延迟跟手；
 *    - 入场采用微欠阻尼物理弹簧（scale 0.955 -> 1，绝不从 scale(0) 凭空蹦出）；
 *    - 退场采用不对称极速曲线（130~155ms outCubic），比入场更干脆；
 * 2. 严格遵守桌面端工程红线：
 *    - 全屏模态遮罩仅做纯 opacity 过渡，严禁写入内联 backdropFilter（规避 macOS WKWebView 覆盖 iframe 闪黑）；
 *    - 分栏拖拽/折叠期间（isPaneTransitioning / isPaneResizing）自动抑制非必要测量型动画，保障 120Hz 帧率；
 *    - 完整兼容 prefers-reduced-motion 无障碍降级与 Node 单元测试环境。
 */

const rapidChannelTimestamps = new Map<string, number>();

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function canRunBrowserAnimation(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof document !== 'undefined' &&
    typeof HTMLElement !== 'undefined'
  );
}

export function canRunRichMotion(): boolean {
  if (!canRunBrowserAnimation()) return false;
  if (prefersReducedMotion()) return false;
  if (isPaneResizing()) return false;
  return true;
}

/**
 * 检测指定交互通道是否处于高频连击状态（如用户长按或极速连按 J/K 切换邮件）：
 * 间隔小于 minIntervalMs 时返回 true，调用方应跳过位移动画以维持零延迟响应。
 */
export function shouldSkipRapidRepeatAnimation(
  channelKey: string,
  minIntervalMs = 145,
  nowMs?: number
): boolean {
  const now =
    nowMs ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const prev = rapidChannelTimestamps.get(channelKey);
  rapidChannelTimestamps.set(channelKey, now);
  if (prev === undefined) return false;
  return now - prev < minIntervalMs;
}

export function resetRapidRepeatChannelForTest(): void {
  rapidChannelTimestamps.clear();
}

/**
 * 统一物理弹簧生成器（按需实例化，确保每次动画拥有独立求解状态）
 */
export const ANIME_SPRINGS = {
  /** 模态框与预览卡片入场：微弹沉稳，无轻浮晃动 */
  modalEnter: (): Spring => spring({ bounce: 0.14, duration: 310 }),
  /** 分段胶囊与激活底块滑移：紧致跟手 */
  pillSlide: (): Spring => spring({ bounce: 0.15, duration: 265 }),
  /** 即时通讯新气泡与悬浮圆球浮出：轻盈灵动 */
  bubblePop: (): Spring => spring({ bounce: 0.2, duration: 295 }),
  /** 微交互点亮（星标、打勾、守信小猫轻拍）：清脆触感 */
  tactilePop: (): Spring => spring({ bounce: 0.36, duration: 400 }),
  /** 侧边抽屉推拉：近临界阻尼，严丝合缝落座 */
  drawerSlide: (): Spring => spring({ bounce: 0.05, duration: 310 }),
};

export interface CancellableMotionHandle {
  cancel: () => void;
}

const NOOP_HANDLE: CancellableMotionHandle = {
  cancel: () => undefined,
};

function safeCancelAnimations(
  list: Array<WAAPIAnimation | JSAnimation | null | undefined>
): void {
  for (const anim of list) {
    if (!anim) continue;
    try {
      anim.cancel();
    } catch {
      // 忽略已销毁节点的清理异常
    }
  }
}

function revertSingleAnimation(
  anim: WAAPIAnimation | JSAnimation | null | undefined
): void {
  if (!anim) return;
  try {
    anim.revert();
  } catch {
    try {
      anim.cancel();
    } catch {
      // 忽略已销毁节点的清理异常
    }
  }
}

export function safeRevertAnimations(
  list: Array<WAAPIAnimation | JSAnimation | null | undefined>
): void {
  for (const anim of list) {
    revertSingleAnimation(anim);
  }
}

function clearElementMotionInlineStyles(
  el: HTMLElement | SVGElement | null | undefined
): void {
  if (!el) return;
  el.style.opacity = '';
  el.style.transform = '';
}

function animateWaapiEnter(
  targets: HTMLElement | Array<HTMLElement>,
  params: Parameters<typeof waapi.animate>[1]
): WAAPIAnimation {
  const list = Array.isArray(targets) ? targets : [targets];
  for (const el of list) {
    clearElementMotionInlineStyles(el);
  }
  const userOnComplete = params.onComplete;
  return waapi.animate(targets, {
    ...params,
    onComplete: (self) => {
      revertSingleAnimation(self);
      for (const el of list) {
        clearElementMotionInlineStyles(el);
      }
      userOnComplete?.call(self, self);
    },
  });
}

function clearMicroFeedbackStyles(
  target: HTMLElement | SVGElement,
  anim?: { revert?: () => unknown } | null
): void {
  try {
    anim?.revert?.();
  } catch {
    // ignore
  }
  target.style.transform = '';
  target.style.opacity = '';
}

/**
 * 模态框双向合成器动画 —— 入场（WAAPI 硬件加速 + 可选内部区块微差级联）
 */
export function runModalEnterAnimation(params: {
  backdropEl?: HTMLElement | null;
  panelEl?: HTMLElement | null;
  variant?: 'modal' | 'lightbox' | 'palette';
}): CancellableMotionHandle {
  const { backdropEl, panelEl, variant = 'modal' } = params;
  if (!canRunBrowserAnimation()) return NOOP_HANDLE;

  const activeAnims: Array<WAAPIAnimation | JSAnimation> = [];

  if (prefersReducedMotion()) {
    if (backdropEl) {
      activeAnims.push(
        animateWaapiEnter(backdropEl, {
          opacity: [0, 1],
          duration: 110,
          ease: 'ease-out',
        })
      );
    }
    if (panelEl) {
      activeAnims.push(
        animateWaapiEnter(panelEl, {
          opacity: [0, 1],
          duration: 110,
          ease: 'ease-out',
        })
      );
    }
    return { cancel: () => safeRevertAnimations(activeAnims) };
  }

  // 遮罩仅做纯 opacity 过渡，严禁触碰 backdropFilter（守护 macOS WKWebView 零闪黑）
  if (backdropEl) {
    activeAnims.push(
      animateWaapiEnter(backdropEl, {
        opacity: [0, 1],
        duration: variant === 'palette' ? 130 : 185,
        ease: 'outQuad',
      })
    );
  }

  if (panelEl) {
    if (variant === 'palette') {
      // 聚光灯命令面板高频使用：极速轻快响应，不做大幅度弹簧拖沓
      activeAnims.push(
        animateWaapiEnter(panelEl, {
          opacity: [0, 1],
          transform: [
            'translate3d(0, -6px, 0) scale(0.982)',
            'translate3d(0, 0, 0) scale(1)',
          ],
          duration: 150,
          ease: 'outQuart',
        })
      );
    } else if (variant === 'lightbox') {
      activeAnims.push(
        animateWaapiEnter(panelEl, {
          opacity: [0, 1],
          transform: [
            'translate3d(0, 8px, 0) scale(0.94)',
            'translate3d(0, 0, 0) scale(1)',
          ],
          ease: ANIME_SPRINGS.modalEnter(),
        })
      );
    } else {
      activeAnims.push(
        animateWaapiEnter(panelEl, {
          opacity: [0, 1],
          transform: [
            'translate3d(0, 10px, 0) scale(0.955)',
            'translate3d(0, 0, 0) scale(1)',
          ],
          ease: ANIME_SPRINGS.modalEnter(),
        })
      );

      // 若面板内标记了级联子项 [data-anime-stagger]，触发克制的错峰浮现
      const staggerItems = Array.from(
        panelEl.querySelectorAll<HTMLElement>('[data-anime-stagger]')
      ).slice(0, 12);
      if (staggerItems.length > 1 && !isPaneTransitioning()) {
        activeAnims.push(
          animateWaapiEnter(staggerItems, {
            opacity: [0, 1],
            transform: ['translate3d(0, 6px, 0)', 'translate3d(0, 0, 0)'],
            duration: 220,
            delay: stagger(24, { start: 25, ease: 'outQuad' }),
            ease: 'outCubic',
          })
        );
      }
    }
  }

  return {
    cancel: () => safeRevertAnimations(activeAnims),
  };
}

/**
 * 模态框双向合成器动画 —— 退场（不对称极速收合，完成后回调卸载）
 */
export function runModalExitAnimation(params: {
  backdropEl?: HTMLElement | null;
  panelEl?: HTMLElement | null;
  durationMs?: number;
  onComplete: () => void;
}): CancellableMotionHandle {
  const { backdropEl, panelEl, durationMs = 150, onComplete } = params;
  if (!canRunBrowserAnimation()) {
    onComplete();
    return NOOP_HANDLE;
  }

  const effectiveDuration = prefersReducedMotion() ? 90 : durationMs;
  const activeAnims: Array<WAAPIAnimation | JSAnimation> = [];
  let finished = false;

  const finishOnce = () => {
    if (finished) return;
    finished = true;
    onComplete();
  };

  const fallbackTimer = window.setTimeout(finishOnce, effectiveDuration + 35);

  if (backdropEl) {
    activeAnims.push(
      waapi.animate(backdropEl, {
        opacity: 0,
        duration: effectiveDuration,
        ease: 'outQuad',
        ...(!panelEl
          ? {
              onComplete: () => {
                window.clearTimeout(fallbackTimer);
                finishOnce();
              },
            }
          : {}),
      })
    );
  }

  if (panelEl) {
    const panelAnim = waapi.animate(panelEl, {
      opacity: 0,
      transform: prefersReducedMotion()
        ? 'translate3d(0, 0, 0) scale(1)'
        : 'translate3d(0, 6px, 0) scale(0.968)',
      duration: effectiveDuration,
      ease: 'outCubic',
      onComplete: () => {
        window.clearTimeout(fallbackTimer);
        finishOnce();
      },
    });
    activeAnims.push(panelAnim);
  } else if (!backdropEl) {
    window.clearTimeout(fallbackTimer);
    finishOnce();
  }

  return {
    cancel: () => {
      finished = true;
      window.clearTimeout(fallbackTimer);
      safeCancelAnimations(activeAnims);
    },
  };
}

/**
 * 移动端抽屉双向滑入滑出动画
 */
export function runDrawerEnterAnimation(params: {
  backdropEl?: HTMLElement | null;
  drawerEl?: HTMLElement | null;
  side?: 'left' | 'right';
}): CancellableMotionHandle {
  const { backdropEl, drawerEl, side = 'left' } = params;
  if (!canRunBrowserAnimation()) return NOOP_HANDLE;

  const activeAnims: Array<WAAPIAnimation> = [];
  const offset = side === 'left' ? '-100%' : '100%';

  if (backdropEl) {
    activeAnims.push(
      animateWaapiEnter(backdropEl, {
        opacity: [0, 1],
        duration: prefersReducedMotion() ? 100 : 200,
        ease: 'outQuad',
      })
    );
  }
  if (drawerEl) {
    activeAnims.push(
      animateWaapiEnter(drawerEl, {
        opacity: prefersReducedMotion() ? [0, 1] : [1, 1],
        transform: prefersReducedMotion()
          ? ['translate3d(0, 0, 0)', 'translate3d(0, 0, 0)']
          : [`translate3d(${offset}, 0, 0)`, 'translate3d(0, 0, 0)'],
        duration: prefersReducedMotion() ? 100 : 280,
        ease: prefersReducedMotion() ? 'ease-out' : 'cubic-bezier(0.32, 0.72, 0, 1)',
      })
    );
  }

  return { cancel: () => safeRevertAnimations(activeAnims) };
}

export function runDrawerExitAnimation(params: {
  backdropEl?: HTMLElement | null;
  drawerEl?: HTMLElement | null;
  side?: 'left' | 'right';
  durationMs?: number;
  onComplete: () => void;
}): CancellableMotionHandle {
  const {
    backdropEl,
    drawerEl,
    side = 'left',
    durationMs = 210,
    onComplete,
  } = params;
  if (!canRunBrowserAnimation()) {
    onComplete();
    return NOOP_HANDLE;
  }

  const effectiveDuration = prefersReducedMotion() ? 90 : durationMs;
  const offset = side === 'left' ? '-100%' : '100%';
  const activeAnims: Array<WAAPIAnimation> = [];
  let finished = false;

  const finishOnce = () => {
    if (finished) return;
    finished = true;
    onComplete();
  };

  const fallbackTimer = window.setTimeout(finishOnce, effectiveDuration + 35);

  if (backdropEl) {
    activeAnims.push(
      waapi.animate(backdropEl, {
        opacity: 0,
        duration: effectiveDuration,
        ease: 'outQuad',
      })
    );
  }

  if (drawerEl) {
    activeAnims.push(
      waapi.animate(drawerEl, {
        opacity: prefersReducedMotion() ? 0 : 1,
        transform: prefersReducedMotion()
          ? 'translate3d(0, 0, 0)'
          : `translate3d(${offset}, 0, 0)`,
        duration: effectiveDuration,
        ease: 'cubic-bezier(0.32, 0.72, 0, 1)',
        onComplete: () => {
          window.clearTimeout(fallbackTimer);
          finishOnce();
        },
      })
    );
  } else {
    window.clearTimeout(fallbackTimer);
    finishOnce();
  }

  return {
    cancel: () => {
      finished = true;
      window.clearTimeout(fallbackTimer);
      safeCancelAnimations(activeAnims);
    },
  };
}

/**
 * 原点感知浮层菜单（Popover / ContextMenu）双向弹簧动画
 */
export function runPopoverEnterAnimation(
  menuEl: HTMLElement | null | undefined,
  transformOrigin?: string
): CancellableMotionHandle {
  if (!menuEl || !canRunBrowserAnimation()) return NOOP_HANDLE;
  if (transformOrigin) {
    menuEl.style.transformOrigin = transformOrigin;
  }
  if (prefersReducedMotion()) {
    const a = animateWaapiEnter(menuEl, {
      opacity: [0, 1],
      duration: 90,
      ease: 'ease-out',
    });
    return { cancel: () => safeRevertAnimations([a]) };
  }
  const anim = animateWaapiEnter(menuEl, {
    opacity: [0, 1],
    transform: [
      'translate3d(0, 4px, 0) scale(0.95)',
      'translate3d(0, 0, 0) scale(1)',
    ],
    duration: 180,
    ease: 'cubic-bezier(0.22, 1.12, 0.36, 1)',
  });
  return { cancel: () => safeRevertAnimations([anim]) };
}

export function runPopoverExitAnimation(
  menuEl: HTMLElement | null | undefined,
  onComplete: () => void,
  durationMs = 125
): CancellableMotionHandle {
  if (!menuEl || !canRunBrowserAnimation()) {
    onComplete();
    return NOOP_HANDLE;
  }
  const effectiveDuration = prefersReducedMotion() ? 75 : durationMs;
  let finished = false;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    onComplete();
  };
  const fallbackTimer = window.setTimeout(finishOnce, effectiveDuration + 30);
  const anim = waapi.animate(menuEl, {
    opacity: 0,
    transform: prefersReducedMotion()
      ? 'scale(1)'
      : 'translate3d(0, 2px, 0) scale(0.965)',
    duration: effectiveDuration,
    ease: 'outCubic',
    onComplete: () => {
      window.clearTimeout(fallbackTimer);
      finishOnce();
    },
  });
  return {
    cancel: () => {
      finished = true;
      window.clearTimeout(fallbackTimer);
      safeCancelAnimations([anim]);
    },
  };
}

/**
 * Toast / 撤销胶囊 / 悬浮圆球双向弹性进退场
 */
export function runFloatingEnterAnimation(
  el: HTMLElement | null | undefined,
  kind: 'toast-bottom' | 'toast-top' | 'orb' = 'toast-bottom'
): CancellableMotionHandle {
  if (!el || !canRunBrowserAnimation()) return NOOP_HANDLE;
  if (prefersReducedMotion()) {
    const a = animateWaapiEnter(el, { opacity: [0, 1], duration: 100, ease: 'ease-out' });
    return { cancel: () => safeRevertAnimations([a]) };
  }
  const fromTransform =
    kind === 'orb'
      ? 'translate3d(0, 10px, 0) scale(0.76)'
      : kind === 'toast-top'
      ? 'translate3d(0, -10px, 0) scale(0.96)'
      : 'translate3d(0, 12px, 0) scale(0.965)';

  const anim = animateWaapiEnter(el, {
    opacity: [0, 1],
    transform: [fromTransform, 'translate3d(0, 0, 0) scale(1)'],
    ease: ANIME_SPRINGS.bubblePop(),
  });
  return { cancel: () => safeRevertAnimations([anim]) };
}

export function runFloatingExitAnimation(
  el: HTMLElement | null | undefined,
  onComplete: () => void,
  kind: 'toast-bottom' | 'toast-top' | 'orb' = 'toast-bottom',
  durationMs = 155
): CancellableMotionHandle {
  if (!el || !canRunBrowserAnimation()) {
    onComplete();
    return NOOP_HANDLE;
  }
  const effectiveDuration = prefersReducedMotion() ? 85 : durationMs;
  const toTransform = prefersReducedMotion()
    ? 'translate3d(0, 0, 0) scale(1)'
    : kind === 'orb'
    ? 'translate3d(0, 8px, 0) scale(0.78)'
    : kind === 'toast-top'
    ? 'translate3d(0, -8px, 0) scale(0.97)'
    : 'translate3d(0, 10px, 0) scale(0.97)';

  let finished = false;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    onComplete();
  };
  const fallbackTimer = window.setTimeout(finishOnce, effectiveDuration + 30);

  const anim = waapi.animate(el, {
    opacity: 0,
    transform: toTransform,
    duration: effectiveDuration,
    ease: 'outCubic',
    onComplete: () => {
      window.clearTimeout(fallbackTimer);
      finishOnce();
    },
  });
  return {
    cancel: () => {
      finished = true;
      window.clearTimeout(fallbackTimer);
      safeCancelAnimations([anim]);
    },
  };
}

/**
 * 邮件信纸 / Tab 面板切换轻柔浮现（自动保护高频键盘连按）
 */
export function runPaperRevealAnimation(
  el: HTMLElement | null | undefined,
  channelKey = 'mail-reader'
): CancellableMotionHandle {
  if (!el) return NOOP_HANDLE;
  if (!canRunRichMotion() || isPaneTransitioning()) {
    el.style.opacity = '';
    el.style.transform = '';
    return NOOP_HANDLE;
  }
  if (shouldSkipRapidRepeatAnimation(channelKey, 145)) {
    el.style.opacity = '';
    el.style.transform = '';
    return NOOP_HANDLE;
  }
  const anim = animateWaapiEnter(el, {
    opacity: [0.35, 1],
    transform: ['translate3d(0, 5px, 0)', 'translate3d(0, 0, 0)'],
    duration: 185,
    ease: 'outQuart',
  });
  return { cancel: () => safeRevertAnimations([anim]) };
}

/**
 * 网格或列表子项错峰入场（支持 1D 序列与 Anime.js 2D Grid Stagger）
 */
export function runStaggerEntrance(
  elements: Array<HTMLElement> | NodeListOf<HTMLElement>,
  options?: {
    grid?: [number, number];
    stepMs?: number;
    startMs?: number;
    fromY?: number;
  }
): CancellableMotionHandle {
  const list = Array.from(elements).slice(0, 24);
  if (list.length === 0) return NOOP_HANDLE;
  if (!canRunRichMotion() || isPaneTransitioning()) {
    for (const el of list) {
      clearElementMotionInlineStyles(el);
    }
    return NOOP_HANDLE;
  }

  const stepMs = options?.stepMs ?? 24;
  const startMs = options?.startMs ?? 0;
  const fromY = options?.fromY ?? 7;

  const anim = animateWaapiEnter(list, {
    opacity: [0, 1],
    transform: [
      `translate3d(0, ${fromY}px, 0) scale(0.975)`,
      'translate3d(0, 0, 0) scale(1)',
    ],
    duration: 240,
    delay: options?.grid
      ? stagger(stepMs, { grid: options.grid, from: 'first', start: startMs })
      : stagger(stepMs, { start: startMs, ease: 'outQuad' }),
    ease: 'outCubic',
  });

  return { cancel: () => safeRevertAnimations([anim]) };
}

/**
 * 高频图标与按钮微物理反馈（星标点亮、复制打勾、日夜旋切、发送起飞）
 */
export function triggerMicroFeedback(
  target: HTMLElement | SVGElement | null | undefined,
  variant: 'star' | 'check' | 'theme' | 'send' | 'gentle' = 'gentle'
): void {
  if (!target || !canRunRichMotion()) return;

  if (variant === 'star') {
    animate(target, {
      scale: [1, 1.32, 0.93, 1],
      rotate: [0, -14, 7, 0],
      duration: 360,
      ease: 'outBack(1.8)',
      composition: 'replace',
      onComplete: (self) => clearMicroFeedbackStyles(target, self),
    });
    return;
  }

  if (variant === 'check') {
    animate(target, {
      scale: [0.68, 1.12, 1],
      rotate: [-15, 0],
      opacity: [0.3, 1],
      duration: 260,
      ease: 'outBack(1.6)',
      composition: 'replace',
      onComplete: (self) => clearMicroFeedbackStyles(target, self),
    });
    return;
  }

  if (variant === 'theme') {
    animate(target, {
      rotate: [-36, 0],
      scale: [0.76, 1],
      opacity: [0.4, 1],
      duration: 280,
      ease: ANIME_SPRINGS.tactilePop(),
      composition: 'replace',
      onComplete: (self) => clearMicroFeedbackStyles(target, self),
    });
    return;
  }

  if (variant === 'send') {
    const tl = createTimeline({
      defaults: { ease: 'outCubic' },
      onComplete: (self) => clearMicroFeedbackStyles(target, self),
    });
    tl.add(target, {
      translateX: [0, 3, 0],
      translateY: [0, -3, 0],
      scale: [1, 1.08, 1],
      duration: 260,
    });
    return;
  }

  animate(target, {
    scale: [0.92, 1],
    duration: 200,
    ease: 'outQuad',
    composition: 'replace',
    onComplete: (self) => clearMicroFeedbackStyles(target, self),
  });
}

/**
 * 写信弹窗发送成功时的“信纸轻盈升空消散”过渡
 */
export function runComposeSentFlight(
  panelEl: HTMLElement | null | undefined,
  backdropEl: HTMLElement | null | undefined,
  onComplete: () => void
): CancellableMotionHandle {
  if (!panelEl || !canRunRichMotion()) {
    onComplete();
    return NOOP_HANDLE;
  }

  let finished = false;
  const finishOnce = () => {
    if (finished) return;
    finished = true;
    onComplete();
  };
  const fallbackTimer = window.setTimeout(finishOnce, 260);
  const activeAnims: Array<WAAPIAnimation> = [];

  if (backdropEl) {
    activeAnims.push(
      waapi.animate(backdropEl, {
        opacity: 0,
        duration: 210,
        ease: 'outQuad',
      })
    );
  }

  activeAnims.push(
    waapi.animate(panelEl, {
      opacity: [1, 0],
      transform: [
        'translate3d(0, 0, 0) scale(1)',
        'translate3d(0, -18px, 0) scale(0.95)',
      ],
      duration: 215,
      ease: 'cubic-bezier(0.22, 1, 0.36, 1)',
      onComplete: () => {
        window.clearTimeout(fallbackTimer);
        finishOnce();
      },
    })
  );

  return {
    cancel: () => {
      finished = true;
      window.clearTimeout(fallbackTimer);
      safeCancelAnimations(activeAnims);
    },
  };
}
