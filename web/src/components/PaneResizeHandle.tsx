import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  finishPaneInteractiveResize,
  startPaneCollapseTransition,
  startPaneInteractiveResize,
  type PaneTransitionSide,
} from '../utils/paneMotionCoordinator';
import {
  resolveEffectivePaneWidth,
  resolvePaneContinuousScrub,
  resolvePaneMorphRelease,
  resolveSeparatorKeyAdjustment,
  type ContinuousScrubProfile,
  type PaneResizeBounds,
} from '../utils/paneResizeState';
import {
  SNAP_COLLAPSE_SPRING,
  SNAP_EXPAND_SPRING,
  animatePaneSpring,
  type ActivePaneSpringController,
} from '../utils/paneSpringAnimator';

export type PaneSlotKind =
  | 'tg-left'
  | 'tg-right'
  | 'classic-left'
  | 'classic-list';

export interface PaneResizeHandleProps {
  /** 'left' 表示分栏位于左侧（向右拖拉宽）；'right' 表示分栏位于右侧（向左拖拉宽） */
  anchor: 'left' | 'right';
  /** 过渡方向标记（供全局布局静默协调器标识左/右分栏） */
  motionSide?: PaneTransitionSide;
  /** 当前持久化的展开偏好宽度（未自定义时为 null） */
  preferredWidth: number | null;
  /** 当前动态视口约束边界 */
  bounds: PaneResizeBounds;
  /** 当前分栏是否处于收起状态（窄轨或关闭） */
  collapsed?: boolean;
  /** 手柄无障碍名称 */
  ariaLabel: string;
  /** 鼠标悬停提示 */
  title: string;
  /** 外层定位类名（决定绝对定位坐标与热区高度） */
  className: string;
  /** 外层内联样式 */
  style?: React.CSSProperties;
  /** 目标分栏槽位标识（用于 O(1) 定位目标侧栏 DOM 执行 120FPS 零 React 重渲染直写形变） */
  dataHookAttr: PaneSlotKind;
  /** 最终更新展开宽度并持久化（传 null 表示双击/按键复位回自适应默认宽度） */
  onChangeWidth: (nextWidth: number | null, commit: boolean) => void;
  /** 最终落定收合状态变化 */
  onChangeCollapsed?: (nextCollapsed: boolean) => void;
}

const DRAG_ACTIVATION_PX = 3;
const VELOCITY_WINDOW_MS = 90;

interface PointerSample {
  x: number;
  t: number;
}

function computePointerVelocityXPerMs(
  samples: readonly PointerSample[],
  nowMs: number
): number {
  if (samples.length < 2) return 0;
  const latest = samples[samples.length - 1];
  // 手指停住超过 65ms 再松开视为静止释放
  if (nowMs - latest.t > 65) return 0;
  let anchorSample = samples[0];
  for (let i = samples.length - 2; i >= 0; i--) {
    anchorSample = samples[i];
    if (latest.t - anchorSample.t >= 26) break;
  }
  const dt = latest.t - anchorSample.t;
  if (dt <= 2) return 0;
  return (latest.x - anchorSample.x) / dt;
}

interface AnchorTrackCoords {
  top0: number;
  right0: number;
  top1: number;
  right1: number;
}

interface TargetDomContext {
  slot: PaneSlotKind;
  paneEl: HTMLElement | null;
  stageEl: HTMLElement | null;
  frostedVeilEl: HTMLElement | null;
  featherVeilEl: HTMLElement | null;
  topCollapsibleEl: HTMLElement | null;
  collapseAnchorEl: HTMLElement | null;
  subbarGridEl: HTMLElement | null;
  subbarInnerEl: HTMLElement | null;
  railOtpGridEl: HTMLElement | null;
  railOtpInnerEl: HTMLElement | null;
  railBottomGridEl: HTMLElement | null;
  railBottomInnerEl: HTMLElement | null;
  pinnedTrackEl: HTMLElement | null;
  pinnedTrayEl: HTMLElement | null;
  pinnedFoldChevronEl: HTMLElement | null;
  pinnedHairlineEl: HTMLElement | null;
  pinnedStripEl: HTMLElement | null;
  capsuleSpacerEl: HTMLElement | null;
  capsuleSpacerExpandedH: number;
  pinnedFlowGridEl: HTMLElement | null;
  pinnedFlowRevealH: number;
  listTrackEl: HTMLElement | null;
  detailCols: HTMLElement[];
  railBadges: HTMLElement[];
  selectedRows: HTMLElement[];
  macSlots: HTMLElement[];
  isMacWindowed: boolean;
  macSlotHeightPx: number;
  actualRailWidth: number;
  railBorderX: number;
  railShiftX: number;
  anchorCoords: AnchorTrackCoords;
  subbarHeightPx: number;
  railOtpHeightPx: number;
  railBottomHeightPx: number;
}

function resolveTgAnchorTrackCoords(
  seamMode: string,
  isMacWindowed: boolean
): AnchorTrackCoords {
  if (seamMode === 'floating-left') {
    return isMacWindowed
      ? { top0: 5, right0: 11, top1: 42, right1: 16 }
      : { top0: 8, right0: 11, top1: 10, right1: 15 };
  }
  if (seamMode === 'twin-islands') {
    return isMacWindowed
      ? { top0: 8, right0: 12, top1: 52, right1: 20 }
      : { top0: 12, right0: 12, top1: 10, right1: 14.5 };
  }
  return isMacWindowed
    ? { top0: 12, right0: 12, top1: 60, right1: 24.5 }
    : { top0: 12, right0: 12, top1: 10, right1: 14.5 };
}

function isInsideCollapsedPinnedContainer(el: HTMLElement): boolean {
  return Boolean(
    el.closest(
      '.tg-pinned-flow-grid[data-has-pinned-dock="0"], .tg-pinned-flow-grid:not([data-has-pinned-dock="1"])[data-pinned-grid-open="0"], .tg-pinned-extra-grid[data-expanded="0"]'
    )
  );
}

function resolveLiveCollapsedState(
  slot: PaneSlotKind,
  paneEl: HTMLElement | null,
  fallbackCollapsed: boolean
): boolean {
  if ((slot === 'tg-left' || slot === 'classic-left') && paneEl) {
    return paneEl.dataset.collapsed === '1';
  }
  return fallbackCollapsed;
}

function selectVisibleMorphElements(
  paneEl: HTMLElement | null,
  selector: string,
  maxCount: number
): HTMLElement[] {
  if (!paneEl) return [];
  const all = Array.from(paneEl.querySelectorAll<HTMLElement>(selector));
  if (all.length <= maxCount) {
    return all.filter((el) => !isInsideCollapsedPinnedContainer(el));
  }

  const scrollHost = paneEl.querySelector<HTMLElement>('.tg-pane-list-scroll');
  if (!scrollHost) {
    return all
      .filter((el) => !isInsideCollapsedPinnedContainer(el))
      .slice(0, maxCount);
  }

  const vp = scrollHost.getBoundingClientRect();
  if (vp.height <= 0) {
    return all
      .filter((el) => !isInsideCollapsedPinnedContainer(el))
      .slice(0, maxCount);
  }

  const minTop = vp.top - 180;
  const maxBottom = vp.bottom + 180;
  const picked: HTMLElement[] = [];
  const mainStreamHost = scrollHost.querySelector<HTMLElement>(
    '[data-tg-main-stream="1"]'
  );

  // 1) 将节点按结构分桶：容器外固定节点、流内置顶/非单调节点、主会话流单调节点
  const inScrollNonStream: HTMLElement[] = [];
  let inMainStream: HTMLElement[] = [];
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    if (!scrollHost.contains(el)) {
      picked.push(el);
    } else if (mainStreamHost && mainStreamHost.contains(el)) {
      inMainStream.push(el);
    } else {
      inScrollNonStream.push(el);
    }
  }

  const getAnchorRect = (el: HTMLElement): DOMRect => {
    const outer = el.closest<HTMLElement>('.tg-sender-row-outer');
    return (outer ?? el).getBoundingClientRect();
  };

  // 2) 对主会话流之外的少量节点（如 .tg-pinned-flow-grid，可能处于 sticky 置顶窥视或 0fr 折叠态）先跳过隐藏容器并线性按视口收集
  if (!mainStreamHost && inScrollNonStream.length > maxCount) {
    inMainStream = inScrollNonStream.filter(
      (el) => !isInsideCollapsedPinnedContainer(el)
    );
  } else {
    for (let i = 0; i < inScrollNonStream.length && picked.length < maxCount; i++) {
      const el = inScrollNonStream[i];
      if (isInsideCollapsedPinnedContainer(el)) continue;
      const r = getAnchorRect(el);
      if (r.height <= 0 && r.width <= 0) continue;
      if (r.bottom >= minTop && r.top <= maxBottom) {
        picked.push(el);
      }
    }
  }

  // 3) 仅对严格纵向单调递增的主会话流 [data-tg-main-stream="1"] 以外层 .tg-sender-row-outer 为锚点做单调二分定位：
  //    外层行盒子即使处于 content-visibility:auto 离屏态也保持准确单调的 rect，避免子元素返回 {0,0,0,0} 误判与唤醒离屏子树
  if (inMainStream.length > 0 && picked.length < maxCount) {
    let lo = 0;
    let hi = inMainStream.length - 1;
    let firstCandidate = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = getAnchorRect(inMainStream[mid]);
      if (r.bottom < minTop) {
        lo = mid + 1;
      } else {
        firstCandidate = mid;
        hi = mid - 1;
      }
    }
    const startIdx = Math.max(0, firstCandidate - 4);
    for (let i = startIdx; i < inMainStream.length; i++) {
      const el = inMainStream[i];
      const r = getAnchorRect(el);
      if (r.height <= 0 && r.width <= 0) continue;
      if (r.top > maxBottom) break;
      if (r.bottom >= minTop) {
        picked.push(el);
        if (picked.length >= maxCount) break;
      }
    }
  }

  return picked.length > 0
    ? picked
    : all.filter((el) => !isInsideCollapsedPinnedContainer(el)).slice(0, maxCount);
}

function resolveTargetDomContext(
  handleEl: HTMLElement,
  slot: PaneSlotKind,
  fallbackRailWidth: number
): TargetDomContext {
  const cl =
    typeof document !== 'undefined' ? document.documentElement.classList : null;
  const isMacWindowed = Boolean(
    cl &&
      cl.contains('maillite-desktop-macos') &&
      !cl.contains('maillite-desktop-fullscreen')
  );
  const defaultAnchor: AnchorTrackCoords = {
    top0: 12,
    right0: 12,
    top1: 10,
    right1: 14.5,
  };

  if (slot === 'tg-left') {
    const paneEl =
      handleEl.parentElement?.querySelector<HTMLElement>(
        '.tg-left-pane-shell'
      ) ?? null;
    const computed = paneEl ? window.getComputedStyle(paneEl) : null;
    const cssRail = computed
      ? parseFloat(computed.getPropertyValue('--pane-rail-w'))
      : NaN;
    const seamMode =
      paneEl?.closest<HTMLElement>('[data-tg-seam]')?.dataset.tgSeam ??
      'floating-left';
    const cssBorderX = computed
      ? parseFloat(computed.getPropertyValue('--pane-rail-border-x'))
      : NaN;
    const railBorderX =
      Number.isFinite(cssBorderX) && cssBorderX >= 0
        ? cssBorderX
        : seamMode === 'floating-left' || seamMode === 'twin-islands'
        ? 2
        : 1;
    const actualRailWidth =
      Number.isFinite(cssRail) && cssRail > 0 ? cssRail : fallbackRailWidth;
    const railShiftX = (actualRailWidth - railBorderX) / 2 - 39;

      const capsuleSpacerEl =
        paneEl?.querySelector<HTMLElement>('[data-tg-capsule-spacer="1"]') ??
        null;
      const rawSpacerH = capsuleSpacerEl
        ? parseFloat(
            capsuleSpacerEl.style.getPropertyValue('--tg-capsule-spacer-h') ||
              '0'
          )
        : 0;
      const capsuleSpacerExpandedH =
        Number.isFinite(rawSpacerH) && rawSpacerH > 0 ? rawSpacerH : 0;
      const pinnedFlowGridEl =
        paneEl?.querySelector<HTMLElement>(
          '.tg-pinned-flow-grid[data-has-pinned-dock="1"]'
        ) ?? null;
      const pinnedFlowRevealH =
        pinnedFlowGridEl && pinnedFlowGridEl.dataset.pinnedGridOpen === '0'
          ? pinnedFlowGridEl.querySelector<HTMLElement>('.tg-pinned-rows-group')
              ?.scrollHeight ?? 0
          : 0;

      return {
      slot,
      paneEl,
      stageEl: null,
      frostedVeilEl:
        paneEl?.querySelector<HTMLElement>('.pane-duo-frosted-veil') ?? null,
      featherVeilEl:
        paneEl?.querySelector<HTMLElement>('.pane-right-feather-veil') ?? null,
      topCollapsibleEl:
        paneEl?.querySelector<HTMLElement>('.tg-top-collapsible-row') ?? null,
      collapseAnchorEl:
        paneEl?.querySelector<HTMLElement>('.tg-top-collapse-anchor') ?? null,
      subbarGridEl:
        paneEl?.querySelector<HTMLElement>('.tg-subbar-collapse-grid') ?? null,
      subbarInnerEl:
        paneEl?.querySelector<HTMLElement>('.tg-subbar-collapse-inner') ?? null,
      railOtpGridEl:
        paneEl?.querySelector<HTMLElement>('.tg-rail-otp-collapse-grid') ??
        null,
      railOtpInnerEl:
        paneEl?.querySelector<HTMLElement>('.tg-rail-otp-collapse-inner') ??
        null,
      railBottomGridEl:
        paneEl?.querySelector<HTMLElement>('.tg-rail-bottom-dock-grid') ?? null,
      railBottomInnerEl:
        paneEl?.querySelector<HTMLElement>('.tg-rail-bottom-dock-inner') ??
        null,
      // 流内置顶对话框现已融入 .tg-pane-list-track 同轴平移，不再对 .tg-pinned-rows-group 施加重复位移与锁宽
      pinnedTrackEl: null,
      pinnedTrayEl:
        paneEl?.querySelector<HTMLElement>('.tg-pinned-tray-card') ?? null,
      pinnedFoldChevronEl:
        paneEl?.querySelector<HTMLElement>('.tg-pinned-fold-chevron-wrap') ??
        null,
      pinnedHairlineEl:
        paneEl?.querySelector<HTMLElement>('.tg-pinned-dock-hairline') ?? null,
      // 写外层胶囊包裹层，与滚动连续交接 rAF 写的内层 [data-tg-pinned-strip="1"] 严格物理隔离零冲突
      pinnedStripEl:
        paneEl?.querySelector<HTMLElement>('[data-tg-capsule-overlay="1"]') ??
        null,
      capsuleSpacerEl,
      capsuleSpacerExpandedH,
      pinnedFlowGridEl,
      pinnedFlowRevealH,
      listTrackEl:
        paneEl?.querySelector<HTMLElement>('.tg-pane-list-track') ?? null,
      detailCols: selectVisibleMorphElements(
        paneEl,
        '.tg-row-detail-col, .tg-list-full-only',
        40
      ),
      railBadges: selectVisibleMorphElements(
        paneEl,
        '.tg-row-rail-badge, .tg-row-rail-pin',
        36
      ),
      selectedRows: paneEl
        ? Array.from(
            paneEl.querySelectorAll<HTMLElement>(
              document.documentElement.hasAttribute('data-mh-wallpaper')
                ? '.tg-chat-row[data-tg-selected="1"], .tg-chat-row[data-tg-pinned="1"]'
                : '.tg-chat-row[data-tg-selected="1"]'
            )
          )
        : [],
      macSlots: paneEl
        ? Array.from(
            paneEl.querySelectorAll<HTMLElement>('.tg-mac-rail-toggle-slot')
          )
        : [],
      isMacWindowed,
      macSlotHeightPx: seamMode === 'floating-left' ? 38 : 44,
      actualRailWidth,
      railBorderX,
      railShiftX,
      anchorCoords: resolveTgAnchorTrackCoords(seamMode, isMacWindowed),
      subbarHeightPx: 36,
      railOtpHeightPx: 54,
      railBottomHeightPx: 98,
    };
  }

  if (slot === 'classic-left') {
    const paneEl =
      handleEl.parentElement?.querySelector<HTMLElement>(
        '.classic-sidebar-shell'
      ) ?? null;
    const cssRail = paneEl
      ? parseFloat(
          window.getComputedStyle(paneEl).getPropertyValue('--pane-rail-w')
        )
      : NaN;
    return {
      slot,
      paneEl,
      stageEl: null,
      frostedVeilEl:
        paneEl?.querySelector<HTMLElement>('.pane-duo-frosted-veil') ?? null,
      featherVeilEl:
        paneEl?.querySelector<HTMLElement>('.pane-right-feather-veil') ?? null,
      topCollapsibleEl: null,
      collapseAnchorEl: null,
      subbarGridEl: null,
      subbarInnerEl: null,
      railOtpGridEl: null,
      railOtpInnerEl: null,
      railBottomGridEl: null,
      railBottomInnerEl: null,
      pinnedTrackEl: null,
      pinnedTrayEl: null,
      pinnedFoldChevronEl: null,
      pinnedHairlineEl: null,
      pinnedStripEl: null,
      capsuleSpacerEl: null,
      capsuleSpacerExpandedH: 0,
      pinnedFlowGridEl: null,
      pinnedFlowRevealH: 0,
      listTrackEl: null,
      detailCols: [],
      railBadges: [],
      selectedRows: [],
      macSlots: [],
      isMacWindowed,
      macSlotHeightPx: 44,
      actualRailWidth:
        Number.isFinite(cssRail) && cssRail > 0 ? cssRail : fallbackRailWidth,
      railBorderX: 2,
      railShiftX: 0,
      anchorCoords: defaultAnchor,
      subbarHeightPx: 0,
      railOtpHeightPx: 0,
      railBottomHeightPx: 94,
    };
  }

  if (slot === 'classic-list') {
    const paneEl =
      handleEl.parentElement?.querySelector<HTMLElement>(
        '.classic-list-island'
      ) ?? null;
    return {
      slot,
      paneEl,
      stageEl: null,
      frostedVeilEl: null,
      featherVeilEl: null,
      topCollapsibleEl: null,
      collapseAnchorEl: null,
      subbarGridEl: null,
      subbarInnerEl: null,
      railOtpGridEl: null,
      railOtpInnerEl: null,
      railBottomGridEl: null,
      railBottomInnerEl: null,
      pinnedTrackEl: null,
      pinnedTrayEl: null,
      pinnedFoldChevronEl: null,
      pinnedHairlineEl: null,
      pinnedStripEl: null,
      capsuleSpacerEl: null,
      capsuleSpacerExpandedH: 0,
      pinnedFlowGridEl: null,
      pinnedFlowRevealH: 0,
      listTrackEl: null,
      detailCols: [],
      railBadges: [],
      selectedRows: [],
      macSlots: [],
      isMacWindowed,
      macSlotHeightPx: 0,
      actualRailWidth: 0,
      railBorderX: 0,
      railShiftX: 0,
      anchorCoords: defaultAnchor,
      subbarHeightPx: 0,
      railOtpHeightPx: 0,
      railBottomHeightPx: 0,
    };
  }

  // tg-right
  const stageEl = handleEl.closest<HTMLElement>('[data-tg-room-stage="1"]');
  const paneEl =
    stageEl?.querySelector<HTMLElement>('.tg-inspector-floating-drawer') ??
    null;
  return {
    slot,
    paneEl,
    stageEl,
    frostedVeilEl: null,
    featherVeilEl: null,
    topCollapsibleEl: null,
    collapseAnchorEl: null,
    subbarGridEl: null,
    subbarInnerEl: null,
    railOtpGridEl: null,
    railOtpInnerEl: null,
    railBottomGridEl: null,
    railBottomInnerEl: null,
    pinnedTrackEl: null,
    pinnedTrayEl: null,
    pinnedFoldChevronEl: null,
    pinnedHairlineEl: null,
    pinnedStripEl: null,
    capsuleSpacerEl: null,
    capsuleSpacerExpandedH: 0,
    pinnedFlowGridEl: null,
    pinnedFlowRevealH: 0,
    listTrackEl: null,
    detailCols: [],
    railBadges: [],
    selectedRows: [],
    macSlots: [],
    isMacWindowed,
    macSlotHeightPx: 0,
    actualRailWidth: 0,
    railBorderX: 0,
    railShiftX: 0,
    anchorCoords: defaultAnchor,
    subbarHeightPx: 0,
    railOtpHeightPx: 0,
    railBottomHeightPx: 0,
  };
}

function measureNaturalChildHeight(
  innerEl: HTMLElement | null,
  fallbackPx: number,
  maxSanityPx: number
): number {
  if (!innerEl) return fallbackPx;
  let sum = 0;
  const kids = innerEl.children;
  for (let i = 0; i < kids.length; i++) {
    sum += (kids[i] as HTMLElement).offsetHeight;
  }
  const raw = sum > 0 ? sum : innerEl.offsetHeight;
  if (raw > 0 && raw <= maxSanityPx) return raw;
  return fallbackPx;
}

/**
 * 起拖首帧一次性测量单轨伸缩槽位的自然像素高度，供连续手势 Scrub 期间精确插值（拖动全程零测高回流）
 */
function primeMorphSlotHeights(ctx: TargetDomContext): void {
  const { slot, paneEl } = ctx;
  if (!paneEl) return;

  if (slot === 'tg-left') {
    ctx.subbarHeightPx = measureNaturalChildHeight(ctx.subbarInnerEl, 36, 130);
    ctx.railOtpHeightPx = ctx.railOtpGridEl
      ? measureNaturalChildHeight(ctx.railOtpInnerEl, 54, 96)
      : 0;
    ctx.railBottomHeightPx = ctx.railBottomGridEl
      ? measureNaturalChildHeight(ctx.railBottomInnerEl, 98, 150)
      : 0;
    return;
  }

  if (slot === 'classic-left') {
    const dockInner = paneEl.querySelector<HTMLElement>(
      '.classic-rail-bottom-dock-inner'
    );
    paneEl.style.setProperty(
      '--mh-rail-dock-h',
      `${measureNaturalChildHeight(dockInner, 94, 140)}px`
    );
  }
}

/**
 * 单帧零 React 重渲染、零 1500 节点 CSS 变量继承级联直写：
 * - TeleMail 左栏直接写目标子元素非继承内联属性 (width / opacity / transform / backdropFilter)，
 *   彻底免除父容器 --mh-* 自定义变量引发的 1500 个子孙节点 Recalculate Style 风暴！
 * - 折叠走廊内展开舞台宽度死锁为固定 minWidth-1，内部会话行与置顶区 0 Layout Reflow！
 */
function writeDirectDomScrubFrame(
  ctx: TargetDomContext,
  profile: ContinuousScrubProfile,
  bounds: PaneResizeBounds,
  pillEl: HTMLElement | null,
  anchor: 'left' | 'right'
): void {
  const { slot, paneEl, stageEl } = ctx;

  if (slot === 'tg-left') {
    if (!paneEl) return;
    if (paneEl.dataset.morphScrub !== '1') {
      paneEl.dataset.morphScrub = '1';
    }
    paneEl.style.width = `${profile.liveWidth}px`;

    const p = profile.morphProgress;
    const inMorph = profile.inMorphZone && p > 0.002;
    const nextHalf = p >= 0.5 ? 'rail' : 'expanded';
    if (paneEl.dataset.morphHalf !== nextHalf) {
      paneEl.dataset.morphHalf = nextHalf;
    }

    if (!inMorph) {
      if (paneEl.dataset.morphZone) delete paneEl.dataset.morphZone;
      const fullInnerW = Math.max(bounds.minWidth, profile.liveWidth) - ctx.railBorderX;
      if (ctx.pinnedTrackEl) {
        ctx.pinnedTrackEl.style.width = `${fullInnerW}px`;
        ctx.pinnedTrackEl.style.transform = 'translate3d(0px, 0, 0)';
      }
      if (ctx.listTrackEl) {
        ctx.listTrackEl.style.width = `${Math.max(120, fullInnerW - 16)}px`;
        ctx.listTrackEl.style.transform = 'translate3d(0px, 0, 0)';
      }
      if (ctx.pinnedFoldChevronEl) {
        ctx.pinnedFoldChevronEl.style.transform = 'translate3d(0px, 0, 0)';
      }
      if (ctx.pinnedTrayEl) {
        ctx.pinnedTrayEl.style.setProperty('--tg-tray-op', '1');
      }
      if (ctx.pinnedHairlineEl) {
        ctx.pinnedHairlineEl.style.opacity = '0';
      }
      if (ctx.pinnedStripEl) {
        ctx.pinnedStripEl.style.opacity = '';
      }
      if (ctx.capsuleSpacerEl && ctx.capsuleSpacerExpandedH > 0) {
        ctx.capsuleSpacerEl.style.height = `${ctx.capsuleSpacerExpandedH}px`;
      }
      if (ctx.pinnedFlowGridEl && ctx.pinnedFlowRevealH > 0) {
        ctx.pinnedFlowGridEl.style.display = 'block';
        ctx.pinnedFlowGridEl.style.overflow = 'hidden';
        ctx.pinnedFlowGridEl.style.height = '0px';
        ctx.pinnedFlowGridEl.style.opacity = '0';
      }
      if (ctx.subbarGridEl) {
        ctx.subbarGridEl.style.display = '';
        ctx.subbarGridEl.style.overflow = '';
        ctx.subbarGridEl.style.height = '';
        ctx.subbarGridEl.style.opacity = '1';
      }
      if (ctx.railOtpGridEl) {
        ctx.railOtpGridEl.style.display = 'block';
        ctx.railOtpGridEl.style.overflow = 'hidden';
        ctx.railOtpGridEl.style.height = '0px';
        ctx.railOtpGridEl.style.opacity = '0';
      }
      if (ctx.railBottomGridEl) {
        ctx.railBottomGridEl.style.display = 'block';
        ctx.railBottomGridEl.style.overflow = 'hidden';
        ctx.railBottomGridEl.style.height = '0px';
        ctx.railBottomGridEl.style.opacity = '0';
      }
      for (let i = 0; i < ctx.detailCols.length; i++) {
        ctx.detailCols[i].style.opacity = '1';
      }
      for (let i = 0; i < ctx.railBadges.length; i++) {
        ctx.railBadges[i].style.opacity = '0';
        ctx.railBadges[i].style.transform = 'scale(0.55)';
      }
      for (let i = 0; i < ctx.selectedRows.length; i++) {
        ctx.selectedRows[i].style.setProperty('--tg-sel-morph-p', '0');
      }
      if (ctx.frostedVeilEl) {
        ctx.frostedVeilEl.style.visibility = 'hidden';
        ctx.frostedVeilEl.style.opacity = '0';
      }
      if (ctx.featherVeilEl) {
        ctx.featherVeilEl.style.opacity = '0';
      }
      if (ctx.topCollapsibleEl) {
        ctx.topCollapsibleEl.style.opacity = '1';
        ctx.topCollapsibleEl.style.transform = 'translate3d(0px, 0, 0)';
      }
      if (ctx.collapseAnchorEl) {
        ctx.collapseAnchorEl.style.top = `${ctx.anchorCoords.top0}px`;
        ctx.collapseAnchorEl.style.right = `${ctx.anchorCoords.right0}px`;
        ctx.collapseAnchorEl.style.width = '30px';
        ctx.collapseAnchorEl.style.height = '30px';
        ctx.collapseAnchorEl.style.borderRadius = '15px';
      }
      if (ctx.isMacWindowed) {
        for (const s of ctx.macSlots) s.style.height = '0px';
      }
    } else {
      if (paneEl.dataset.morphZone !== '1') {
        paneEl.dataset.morphZone = '1';
      }
      const lockedInnerW = bounds.minWidth - ctx.railBorderX;
      const shiftPx = Math.round(ctx.railShiftX * p * 100) / 100;
      const shiftTransform = `translate3d(${shiftPx}px, 0, 0)`;

      if (ctx.pinnedTrackEl) {
        const wStr = `${lockedInnerW}px`;
        if (ctx.pinnedTrackEl.style.width !== wStr) {
          ctx.pinnedTrackEl.style.width = wStr;
        }
        ctx.pinnedTrackEl.style.transform = shiftTransform;
      }
      if (ctx.listTrackEl) {
        const lwStr = `${Math.max(120, lockedInnerW - 16)}px`;
        if (ctx.listTrackEl.style.width !== lwStr) {
          ctx.listTrackEl.style.width = lwStr;
        }
        ctx.listTrackEl.style.transform = shiftTransform;
      }
      if (ctx.pinnedFoldChevronEl) {
        ctx.pinnedFoldChevronEl.style.transform = `translate3d(${
          Math.round(14 * p * 100) / 100
        }px, 0, 0)`;
      }
      if (ctx.pinnedTrayEl) {
        const trayOp = Math.max(0, Math.round((1 - p * 1.35) * 1000) / 1000);
        ctx.pinnedTrayEl.style.setProperty('--tg-tray-op', String(trayOp));
      }
      if (ctx.pinnedHairlineEl) {
        ctx.pinnedHairlineEl.style.opacity = String(profile.railOpacity);
      }
      if (ctx.pinnedStripEl) {
        ctx.pinnedStripEl.style.opacity = String(profile.textOpacity);
      }
      if (ctx.capsuleSpacerEl && ctx.capsuleSpacerExpandedH > 0) {
        ctx.capsuleSpacerEl.style.height = `${
          Math.round((1 - p) * ctx.capsuleSpacerExpandedH * 10) / 10
        }px`;
      }
      if (ctx.pinnedFlowGridEl && ctx.pinnedFlowRevealH > 0) {
        ctx.pinnedFlowGridEl.style.display = 'block';
        ctx.pinnedFlowGridEl.style.overflow = 'hidden';
        ctx.pinnedFlowGridEl.style.height = `${
          Math.round(p * ctx.pinnedFlowRevealH * 10) / 10
        }px`;
        ctx.pinnedFlowGridEl.style.opacity = String(profile.railOpacity);
      }

      if (ctx.subbarGridEl) {
        ctx.subbarGridEl.style.display = 'block';
        ctx.subbarGridEl.style.overflow = 'hidden';
        ctx.subbarGridEl.style.height = `${
          Math.round((1 - p) * ctx.subbarHeightPx * 10) / 10
        }px`;
        ctx.subbarGridEl.style.opacity = String(profile.textOpacity);
      }
      if (ctx.railOtpGridEl) {
        ctx.railOtpGridEl.style.display = 'block';
        ctx.railOtpGridEl.style.overflow = 'hidden';
        ctx.railOtpGridEl.style.height = `${
          Math.round(p * ctx.railOtpHeightPx * 10) / 10
        }px`;
        ctx.railOtpGridEl.style.opacity = String(profile.railOpacity);
      }
      if (ctx.railBottomGridEl) {
        ctx.railBottomGridEl.style.display = 'block';
        ctx.railBottomGridEl.style.overflow = 'hidden';
        ctx.railBottomGridEl.style.height = `${
          Math.round(p * ctx.railBottomHeightPx * 10) / 10
        }px`;
        ctx.railBottomGridEl.style.opacity = String(profile.railOpacity);
      }

      const textOpStr = String(profile.textOpacity);
      for (let i = 0; i < ctx.detailCols.length; i++) {
        ctx.detailCols[i].style.opacity = textOpStr;
      }

      const badgeOpStr = String(profile.railOpacity);
      const badgeScaleStr = `scale(${
        Math.round((0.55 + 0.45 * profile.railOpacity) * 1000) / 1000
      })`;
      for (let i = 0; i < ctx.railBadges.length; i++) {
        ctx.railBadges[i].style.opacity = badgeOpStr;
        ctx.railBadges[i].style.transform = badgeScaleStr;
      }

      const selPStr = String(Math.round(p * 1000) / 1000);
      for (let i = 0; i < ctx.selectedRows.length; i++) {
        ctx.selectedRows[i].style.setProperty('--tg-sel-morph-p', selPStr);
      }

      if (ctx.frostedVeilEl) {
        if (profile.frostedVeilOpacity <= 0.005) {
          ctx.frostedVeilEl.style.visibility = 'hidden';
          ctx.frostedVeilEl.style.opacity = '0';
        } else {
          ctx.frostedVeilEl.style.visibility = 'visible';
          ctx.frostedVeilEl.style.opacity = String(profile.frostedVeilOpacity);
        }
      }
      if (ctx.featherVeilEl) {
        ctx.featherVeilEl.style.opacity = String(profile.veilOpacity);
      }
      if (ctx.topCollapsibleEl) {
        ctx.topCollapsibleEl.style.opacity = textOpStr;
        ctx.topCollapsibleEl.style.transform = `translate3d(${
          Math.round(-8 * p * 10) / 10
        }px, 0, 0)`;
      }
      if (ctx.collapseAnchorEl) {
        const { top0, right0, top1, right1 } = ctx.anchorCoords;
        const size = Math.round((30 + p * 4) * 10) / 10;
        const radius = Math.round((15 - p * 4) * 10) / 10;
        ctx.collapseAnchorEl.style.top = `${
          Math.round((top0 + p * (top1 - top0)) * 10) / 10
        }px`;
        ctx.collapseAnchorEl.style.right = `${
          Math.round((right0 + p * (right1 - right0)) * 10) / 10
        }px`;
        ctx.collapseAnchorEl.style.width = `${size}px`;
        ctx.collapseAnchorEl.style.height = `${size}px`;
        ctx.collapseAnchorEl.style.borderRadius = `${radius}px`;
      }
      if (ctx.isMacWindowed) {
        const slotH = `${Math.round(p * ctx.macSlotHeightPx * 10) / 10}px`;
        for (const s of ctx.macSlots) s.style.height = slotH;
      }
    }
  } else if (slot === 'classic-left') {
    if (!paneEl) return;
    if (paneEl.dataset.morphScrub !== '1') {
      paneEl.dataset.morphScrub = '1';
    }
    paneEl.style.width = `${profile.liveWidth}px`;
    const p = profile.morphProgress;
    const inMorph = profile.inMorphZone && p > 0.002;
    const nextHalf = p >= 0.5 ? 'rail' : 'expanded';
    if (paneEl.dataset.morphHalf !== nextHalf) {
      paneEl.dataset.morphHalf = nextHalf;
    }

    if (!inMorph) {
      if (paneEl.dataset.morphZone) delete paneEl.dataset.morphZone;
      if (paneEl.dataset.expCulled) delete paneEl.dataset.expCulled;
      if (paneEl.dataset.railCulled !== '1') paneEl.dataset.railCulled = '1';
      paneEl.style.setProperty(
        '--mh-classic-left-w',
        `${Math.max(bounds.minWidth, profile.liveWidth)}px`
      );
      paneEl.style.setProperty('--mh-morph-p', '0');
      paneEl.style.setProperty('--mh-morph-text-opacity', '1');
      paneEl.style.setProperty('--mh-morph-exp-opacity', '1');
      paneEl.style.setProperty('--mh-morph-exp-scale', '1');
      paneEl.style.setProperty('--mh-morph-rail-opacity', '0');
      paneEl.style.setProperty('--mh-morph-rail-scale', '0.93');
      paneEl.style.setProperty('--mh-morph-veil-opacity', '0');
      if (ctx.frostedVeilEl) {
        ctx.frostedVeilEl.style.visibility = 'hidden';
        ctx.frostedVeilEl.style.opacity = '0';
      }
    } else {
      if (paneEl.dataset.morphZone !== '1') {
        paneEl.dataset.morphZone = '1';
      }
      if (profile.expandedOpacity <= 0.005) {
        if (paneEl.dataset.expCulled !== '1') paneEl.dataset.expCulled = '1';
      } else if (paneEl.dataset.expCulled) {
        delete paneEl.dataset.expCulled;
      }
      if (profile.railOpacity <= 0.005) {
        if (paneEl.dataset.railCulled !== '1') paneEl.dataset.railCulled = '1';
      } else if (paneEl.dataset.railCulled) {
        delete paneEl.dataset.railCulled;
      }
      paneEl.style.setProperty('--mh-classic-left-w', `${bounds.minWidth}px`);
      paneEl.style.setProperty('--mh-morph-p', String(p));
      paneEl.style.setProperty(
        '--mh-morph-text-opacity',
        String(profile.textOpacity)
      );
      paneEl.style.setProperty(
        '--mh-morph-exp-opacity',
        String(profile.expandedOpacity)
      );
      paneEl.style.setProperty(
        '--mh-morph-exp-scale',
        String(profile.expandedScale)
      );
      paneEl.style.setProperty(
        '--mh-morph-rail-opacity',
        String(profile.railOpacity)
      );
      paneEl.style.setProperty(
        '--mh-morph-rail-scale',
        String(profile.railScale)
      );
      paneEl.style.setProperty(
        '--mh-morph-veil-opacity',
        String(profile.veilOpacity)
      );
      if (ctx.frostedVeilEl) {
        if (profile.frostedVeilOpacity <= 0.005) {
          ctx.frostedVeilEl.style.visibility = 'hidden';
          ctx.frostedVeilEl.style.opacity = '0';
        } else {
          ctx.frostedVeilEl.style.visibility = 'visible';
          ctx.frostedVeilEl.style.opacity = String(profile.frostedVeilOpacity);
        }
      }
    }
  } else if (slot === 'classic-list') {
    if (!paneEl) return;
    paneEl.style.width = `${profile.liveWidth}px`;
  } else if (slot === 'tg-right') {
    if (!stageEl) return;
    if (stageEl.dataset.inspectorScrub !== '1') {
      stageEl.dataset.inspectorScrub = '1';
    }
    if (profile.liveWidth >= bounds.minWidth) {
      if (ctx.paneEl) {
        ctx.paneEl.style.width = `${profile.liveWidth}px`;
        ctx.paneEl.style.transform = 'translate3d(0px, 0, 0)';
        ctx.paneEl.style.opacity = '1';
      }
      stageEl.style.setProperty(
        '--mh-tg-inspector-w',
        `${profile.liveWidth}px`
      );
      stageEl.style.removeProperty('--mh-inspector-live-w');
    } else {
      const clampedVisible = Math.max(0, profile.liveWidth);
      const slideRatio = Math.min(
        1,
        Math.max(
          0,
          (bounds.minWidth - clampedVisible) / Math.max(1, bounds.minWidth)
        )
      );
      const slideOutPx =
        Math.round((bounds.minWidth - clampedVisible) * 10) / 10;
      const opacity =
        Math.round((0.2 + 0.8 * (1 - slideRatio)) * 1000) / 1000;
      if (ctx.paneEl) {
        ctx.paneEl.style.width = `${bounds.minWidth}px`;
        ctx.paneEl.style.transform = `translate3d(${slideOutPx}px, 0, 0)`;
        ctx.paneEl.style.opacity = String(opacity);
      }
      stageEl.style.setProperty(
        '--mh-inspector-live-w',
        `${clampedVisible}px`
      );
    }
  }

  if (pillEl) {
    const p = profile.morphProgress;
    if (p > 0.01) {
      const h = Math.round(52 - p * 20);
      const shiftX =
        (anchor === 'left' ? -1 : 1) * (Math.round(p * 2 * 10) / 10);
      const scaleX = Math.round((1 + p * 0.25) * 100) / 100;
      pillEl.style.height = `${h}px`;
      pillEl.style.transform = `translate3d(${shiftX}px, 0, 0) scaleX(${scaleX})`;
    } else if (pillEl.style.height) {
      pillEl.style.height = '';
      pillEl.style.transform = '';
    }
  }
}

const settlingRafMap = new WeakMap<HTMLElement, number>();

function clearPendingMorphSettling(
  el: HTMLElement | null,
  datasetKey: 'morphSettling' | 'inspectorSettling'
): void {
  if (!el) return;
  const prevRaf = settlingRafMap.get(el);
  if (prevRaf !== undefined && typeof window !== 'undefined') {
    window.cancelAnimationFrame(prevRaf);
    settlingRafMap.delete(el);
  }
  delete el.dataset[datasetKey];
}

function armMorphSettling(
  el: HTMLElement | null,
  datasetKey: 'morphSettling' | 'inspectorSettling'
): void {
  if (!el) return;
  const prevRaf = settlingRafMap.get(el);
  if (prevRaf !== undefined && typeof window !== 'undefined') {
    window.cancelAnimationFrame(prevRaf);
    settlingRafMap.delete(el);
  }
  el.dataset[datasetKey] = '1';
}

function releaseMorphSettlingAfterCommit(
  el: HTMLElement | null,
  datasetKey: 'morphSettling' | 'inspectorSettling'
): void {
  if (!el) return;
  // 在过渡禁言标记生效期间强制提交一次最终稳态样式，确保 grid-template-rows / width / transform 零过渡直接落锁
  void el.offsetWidth;
  if (
    typeof window === 'undefined' ||
    typeof window.requestAnimationFrame !== 'function'
  ) {
    delete el.dataset[datasetKey];
    return;
  }
  const raf1 = window.requestAnimationFrame(() => {
    const raf2 = window.requestAnimationFrame(() => {
      settlingRafMap.delete(el);
      delete el.dataset[datasetKey];
    });
    settlingRafMap.set(el, raf2);
  });
  settlingRafMap.set(el, raf1);
}

/**
 * 弹簧精确抵达终点帧时：先挂过渡静默标记再对齐最终 collapsed 属性并清理内联样式，
 * 随后跨 React 提交帧解除静默，彻底杜绝子栏 grid-template-rows 与过渡属性二次重播闪弹
 */
function finalizeDirectDomScrub(
  ctx: TargetDomContext,
  targetCollapsed: boolean,
  finalExpandedWidth: number | null,
  pillEl: HTMLElement | null
): void {
  const { slot, paneEl, stageEl } = ctx;

  if (pillEl) {
    pillEl.style.height = '';
    pillEl.style.transform = '';
  }

  if (slot === 'tg-left' || slot === 'classic-left') {
    if (!paneEl) return;
    armMorphSettling(paneEl, 'morphSettling');
    const widthVar =
      slot === 'tg-left' ? '--mh-tg-left-w' : '--mh-classic-left-w';
    paneEl.dataset.collapsed = targetCollapsed ? '1' : '0';
    paneEl.style.width = '';
    if (finalExpandedWidth !== null) {
      paneEl.style.setProperty(widthVar, `${Math.round(finalExpandedWidth)}px`);
    } else {
      paneEl.style.removeProperty(widthVar);
    }
    delete paneEl.dataset.morphScrub;
    delete paneEl.dataset.morphZone;
    delete paneEl.dataset.frostedActive;
    delete paneEl.dataset.morphHalf;
    delete paneEl.dataset.expCulled;
    delete paneEl.dataset.railCulled;

    if (ctx.pinnedTrackEl) {
      ctx.pinnedTrackEl.style.width = '';
      ctx.pinnedTrackEl.style.transform = '';
    }
    if (ctx.listTrackEl) {
      ctx.listTrackEl.style.width = '';
      ctx.listTrackEl.style.transform = '';
    }
    if (ctx.pinnedFoldChevronEl) {
      ctx.pinnedFoldChevronEl.style.transform = '';
    }
    if (ctx.pinnedTrayEl) {
      ctx.pinnedTrayEl.style.removeProperty('--tg-tray-op');
    }
    if (ctx.pinnedHairlineEl) {
      ctx.pinnedHairlineEl.style.opacity = '';
    }
    if (ctx.pinnedStripEl) {
      ctx.pinnedStripEl.style.opacity = '';
    }
    if (ctx.capsuleSpacerEl) {
      ctx.capsuleSpacerEl.style.height = '';
    }
    if (ctx.pinnedFlowGridEl) {
      ctx.pinnedFlowGridEl.style.display = '';
      ctx.pinnedFlowGridEl.style.overflow = '';
      ctx.pinnedFlowGridEl.style.height = '';
      ctx.pinnedFlowGridEl.style.opacity = '';
    }
    if (ctx.subbarGridEl) {
      ctx.subbarGridEl.style.display = '';
      ctx.subbarGridEl.style.overflow = '';
      ctx.subbarGridEl.style.height = '';
      ctx.subbarGridEl.style.opacity = '';
    }
    if (ctx.railOtpGridEl) {
      ctx.railOtpGridEl.style.display = '';
      ctx.railOtpGridEl.style.overflow = '';
      ctx.railOtpGridEl.style.height = '';
      ctx.railOtpGridEl.style.opacity = '';
    }
    if (ctx.railBottomGridEl) {
      ctx.railBottomGridEl.style.display = '';
      ctx.railBottomGridEl.style.overflow = '';
      ctx.railBottomGridEl.style.height = '';
      ctx.railBottomGridEl.style.opacity = '';
    }
    for (let i = 0; i < ctx.detailCols.length; i++) {
      ctx.detailCols[i].style.opacity = '';
    }
    for (let i = 0; i < ctx.railBadges.length; i++) {
      ctx.railBadges[i].style.opacity = '';
      ctx.railBadges[i].style.transform = '';
    }
    for (let i = 0; i < ctx.selectedRows.length; i++) {
      ctx.selectedRows[i].style.removeProperty('--tg-sel-morph-p');
    }
    if (ctx.frostedVeilEl) {
      ctx.frostedVeilEl.style.visibility = '';
      ctx.frostedVeilEl.style.opacity = '';
      ctx.frostedVeilEl.style.backdropFilter = '';
      (
        ctx.frostedVeilEl.style as CSSStyleDeclaration & {
          webkitBackdropFilter?: string;
        }
      ).webkitBackdropFilter = '';
    }
    if (ctx.featherVeilEl) {
      ctx.featherVeilEl.style.opacity = '';
    }
    if (ctx.topCollapsibleEl) {
      ctx.topCollapsibleEl.style.opacity = '';
      ctx.topCollapsibleEl.style.transform = '';
    }
    if (ctx.collapseAnchorEl) {
      ctx.collapseAnchorEl.style.top = '';
      ctx.collapseAnchorEl.style.right = '';
      ctx.collapseAnchorEl.style.width = '';
      ctx.collapseAnchorEl.style.height = '';
      ctx.collapseAnchorEl.style.borderRadius = '';
    }
    for (const s of ctx.macSlots) {
      s.style.height = '';
    }

    if (slot === 'classic-left') {
      paneEl.style.removeProperty('--mh-morph-p');
      paneEl.style.removeProperty('--mh-morph-text-opacity');
      paneEl.style.removeProperty('--mh-morph-exp-opacity');
      paneEl.style.removeProperty('--mh-morph-exp-scale');
      paneEl.style.removeProperty('--mh-morph-rail-opacity');
      paneEl.style.removeProperty('--mh-morph-rail-scale');
      paneEl.style.removeProperty('--mh-morph-veil-opacity');
      paneEl.style.removeProperty('--mh-rail-dock-h');
    }
    releaseMorphSettlingAfterCommit(paneEl, 'morphSettling');
  } else if (slot === 'classic-list') {
    if (!paneEl) return;
    paneEl.style.width = '';
    if (finalExpandedWidth !== null) {
      paneEl.style.setProperty(
        '--mh-list-w',
        `${Math.round(finalExpandedWidth)}px`
      );
    }
  } else if (slot === 'tg-right') {
    if (!stageEl) return;
    armMorphSettling(stageEl, 'inspectorSettling');
    if (ctx.paneEl) {
      ctx.paneEl.style.width = '';
      ctx.paneEl.style.transform = '';
      ctx.paneEl.style.opacity = '';
    }
    if (targetCollapsed) {
      stageEl.dataset.inspectorOpen = '0';
      if (paneEl) paneEl.dataset.open = '0';
    }
    if (finalExpandedWidth !== null) {
      stageEl.style.setProperty(
        '--mh-tg-inspector-w',
        `${Math.round(finalExpandedWidth)}px`
      );
    } else {
      stageEl.style.removeProperty('--mh-tg-inspector-w');
    }
    delete stageEl.dataset.inspectorScrub;
    stageEl.style.removeProperty('--mh-inspector-live-w');
    releaseMorphSettlingAfterCommit(stageEl, 'inspectorSettling');
  }
}

/**
 * 桌面级全行程 1:1 跟手连续形变分栏手柄：
 * - 从最大宽度一路推至窄轨底线全程 1:1 紧贴指针（零死区脱手、零未松手突跳、零每帧 React 重渲染）
 * - 收缩过渡走廊内实时按宽度驱动头像居中、选中框液态收束、文字早退、窄轨徽标与快捷坞浮现
 * - 松手瞬间由二阶物理弹簧直接继承手指瞬时速度（px/s），丝滑微弹落定至窄轨或展开位，且支持半途随时抓回打断
 */
export const PaneResizeHandle: React.FC<PaneResizeHandleProps> = ({
  anchor,
  motionSide = anchor,
  preferredWidth,
  bounds,
  collapsed = false,
  ariaLabel,
  title,
  className,
  style,
  dataHookAttr,
  onChangeWidth,
  onChangeCollapsed,
}) => {
  const [dragging, setDragging] = useState(false);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLSpanElement | null>(null);
  const cleanupDragRef = useRef<((mode?: 'cancel' | 'unmount') => void) | null>(
    null
  );
  const activeSpringRef = useRef<ActivePaneSpringController | null>(null);
  const activeScrubSessionRef = useRef<{
    domCtx: TargetDomContext;
    fallbackCollapsed: boolean;
    fallbackWidth: number | null;
  } | null>(null);

  const liveStateRef = useRef({
    preferredWidth,
    bounds,
    collapsed,
    onChangeWidth,
    onChangeCollapsed,
  });
  liveStateRef.current = {
    preferredWidth,
    bounds,
    collapsed,
    onChangeWidth,
    onChangeCollapsed,
  };

  const abortActiveScrubAndSpring = useCallback(() => {
    activeSpringRef.current?.cancel();
    activeSpringRef.current = null;
    const sess = activeScrubSessionRef.current;
    if (sess) {
      activeScrubSessionRef.current = null;
      finalizeDirectDomScrub(
        sess.domCtx,
        sess.fallbackCollapsed,
        sess.fallbackWidth,
        pillRef.current
      );
      finishPaneInteractiveResize();
    }
  }, []);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.('unmount');
      cleanupDragRef.current = null;
      abortActiveScrubAndSpring();
    };
  }, [abortActiveScrubAndSpring]);

  const effectiveExpandedWidth = resolveEffectivePaneWidth(
    preferredWidth,
    bounds
  );
  const currentPhysicalWidth = collapsed
    ? bounds.railWidth ?? 0
    : effectiveExpandedWidth;

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();

      cleanupDragRef.current?.();

      const handleEl = e.currentTarget;
      const pointerId = e.pointerId;
      const startX = e.clientX;
      const now0 =
        typeof performance !== 'undefined' ? performance.now() : Date.now();
      const samples: PointerSample[] = [{ x: startX, t: now0 }];

      const snap = liveStateRef.current;
      const domCtx = resolveTargetDomContext(
        handleEl,
        dataHookAttr,
        snap.bounds.railWidth ?? 64
      );
      clearPendingMorphSettling(domCtx.paneEl, 'morphSettling');
      clearPendingMorphSettling(domCtx.stageEl, 'inspectorSettling');
      const canCollapse = Boolean(snap.onChangeCollapsed);

      // 若半途抓住了尚未落定的物理弹簧，直接从弹簧当前的真实屏幕位置无缝接管，零跳帧！
      let interruptedPos: number | null = null;
      const hadActiveScrub = activeScrubSessionRef.current !== null;
      if (activeSpringRef.current) {
        interruptedPos = activeSpringRef.current.getCurrentPosition();
        activeSpringRef.current.cancel();
        activeSpringRef.current = null;
      }

      const initialPreferred = snap.preferredWidth;
      const initialCollapsed = resolveLiveCollapsedState(
        dataHookAttr,
        domCtx.paneEl,
        snap.collapsed
      );
      const initialExpandedW = resolveEffectivePaneWidth(
        initialPreferred,
        snap.bounds
      );

      const measuredRectW =
        domCtx.paneEl?.getBoundingClientRect().width ?? 0;
      const startPhysicalWidth =
        interruptedPos !== null
          ? interruptedPos
          : measuredRectW > 0
          ? measuredRectW
          : initialCollapsed
          ? domCtx.actualRailWidth
          : initialExpandedW;

      let dragActivated = false;
      let latestLiveWidth = startPhysicalWidth;
      let latestRememberedW = initialExpandedW;
      let pendingClientX: number | null = null;
      let moveRafId: number | null = null;
      let lastWriteTs = -999;

      const applyScrubForClientX = (clientX: number, writeTs: number) => {
        lastWriteTs = writeTs;
        const deltaX = clientX - startX;
        const signedDelta = anchor === 'left' ? deltaX : -deltaX;
        const rawTargetWidth = startPhysicalWidth + signedDelta;
        const latestBounds = liveStateRef.current.bounds;

        const profile = resolvePaneContinuousScrub({
          rawTargetWidth,
          rememberedExpandedWidth: latestRememberedW,
          bounds: latestBounds,
          actualRailWidth: domCtx.actualRailWidth,
          canCollapse,
        });

        latestLiveWidth = profile.liveWidth;
        latestRememberedW = profile.rememberedExpandedWidth;

        writeDirectDomScrubFrame(
          domCtx,
          profile,
          latestBounds,
          pillRef.current,
          anchor
        );
      };

      if (interruptedPos !== null) {
        // 半途接管弹簧时立即激活跟手模式
        dragActivated = true;
        setDragging(true);
        if (!hadActiveScrub) {
          startPaneInteractiveResize(motionSide);
        }
        activeScrubSessionRef.current = {
          domCtx,
          fallbackCollapsed: initialCollapsed,
          fallbackWidth: initialPreferred,
        };
        primeMorphSlotHeights(domCtx);
      }

      try {
        handleEl.setPointerCapture(pointerId);
      } catch {
        // ignore synthetic events
      }

      const runSpringToSettle = (params: {
        fromWidth: number;
        targetWidth: number;
        targetCollapsed: boolean;
        finalWidthToPersist: number | null;
        velocityPxPerSec: number;
      }) => {
        const latestBounds = liveStateRef.current.bounds;
        const springConfig = params.targetCollapsed
          ? SNAP_COLLAPSE_SPRING
          : SNAP_EXPAND_SPRING;

        // 收起态严守 actualRailWidth 硬底线不负向下探、不反弹；展开态仅允许柔和上探弹性边界
        const railFloor = Math.max(0, domCtx.actualRailWidth);
        const minClamp = railFloor;
        const maxClamp = params.targetCollapsed
          ? Math.max(params.fromWidth, latestBounds.maxWidth)
          : latestBounds.maxWidth + 18;
        const effectiveInitialVelocity =
          params.targetCollapsed &&
          params.fromWidth <= railFloor + 0.35 &&
          params.velocityPxPerSec <= 0
            ? 0
            : params.velocityPxPerSec;

        activeSpringRef.current = animatePaneSpring({
          from: params.fromWidth,
          to: params.targetWidth,
          initialVelocityPxPerSec: effectiveInitialVelocity,
          config: springConfig,
          minClamp,
          maxClamp,
          onUpdate: (pos) => {
            const profile = resolvePaneContinuousScrub({
              rawTargetWidth: pos,
              rememberedExpandedWidth:
                params.finalWidthToPersist ?? latestBounds.defaultWidth,
              bounds: latestBounds,
              actualRailWidth: domCtx.actualRailWidth,
              canCollapse,
            });
            writeDirectDomScrubFrame(
              domCtx,
              profile,
              latestBounds,
              pillRef.current,
              anchor
            );
          },
          onComplete: () => {
            activeSpringRef.current = null;
            activeScrubSessionRef.current = null;
            finalizeDirectDomScrub(
              domCtx,
              params.targetCollapsed,
              params.finalWidthToPersist,
              pillRef.current
            );
            const cur = liveStateRef.current;
            if (
              cur.onChangeCollapsed &&
              (params.targetCollapsed !== cur.collapsed ||
                params.targetCollapsed !== initialCollapsed)
            ) {
              cur.onChangeCollapsed(params.targetCollapsed);
            }
            cur.onChangeWidth(params.finalWidthToPersist, true);
            finishPaneInteractiveResize();
          },
        });
      };

      let finished = false;
      const finish = (mode: 'commit' | 'cancel' | 'unmount') => {
        if (finished) return;
        finished = true;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', onPointerUp);
        window.removeEventListener('pointercancel', onPointerCancel);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onWindowBlur);
        handleEl.removeEventListener(
          'lostpointercapture',
          onLostPointerCapture
        );
        cleanupDragRef.current = null;

        if (moveRafId !== null) {
          cancelAnimationFrame(moveRafId);
          moveRafId = null;
        }
        if (mode !== 'unmount' && dragActivated && pendingClientX !== null) {
          const flushTs =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          applyScrubForClientX(pendingClientX, flushTs);
          pendingClientX = null;
        } else {
          pendingClientX = null;
        }

        try {
          if (handleEl.hasPointerCapture(pointerId)) {
            handleEl.releasePointerCapture(pointerId);
          }
        } catch {
          // ignore
        }

        if (mode === 'unmount') {
          if (dragActivated) {
            abortActiveScrubAndSpring();
          }
          return;
        }

        if (dragActivated) {
          setDragging(false);

          if (mode === 'cancel') {
            const restoreTarget = initialCollapsed
              ? domCtx.actualRailWidth
              : initialExpandedW;
            activeScrubSessionRef.current = {
              domCtx,
              fallbackCollapsed: initialCollapsed,
              fallbackWidth: initialPreferred,
            };
            runSpringToSettle({
              fromWidth: latestLiveWidth,
              targetWidth: restoreTarget,
              targetCollapsed: initialCollapsed,
              finalWidthToPersist: initialPreferred,
              velocityPxPerSec: 0,
            });
            return;
          }

          const nowRelease =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          const velXPerMs = computePointerVelocityXPerMs(samples, nowRelease);
          const signedVelPxPerSec =
            (anchor === 'left' ? velXPerMs : -velXPerMs) * 1000;

          const latestBounds = liveStateRef.current.bounds;
          const decision = resolvePaneMorphRelease({
            anchor,
            startedCollapsed: initialCollapsed,
            liveWidth: latestLiveWidth,
            rememberedExpandedWidth: latestRememberedW,
            velocityXPerMs: velXPerMs,
            bounds: latestBounds,
            actualRailWidth: domCtx.actualRailWidth,
            canCollapse,
          });

          const inNormalResizeBand =
            !decision.targetCollapsed &&
            latestLiveWidth >= latestBounds.minWidth &&
            latestLiveWidth <= latestBounds.maxWidth;
          const releaseVelocityPxPerSec = inNormalResizeBand
            ? 0
            : signedVelPxPerSec;

          activeScrubSessionRef.current = {
            domCtx,
            fallbackCollapsed: decision.targetCollapsed,
            fallbackWidth: decision.finalExpandedWidth,
          };
          runSpringToSettle({
            fromWidth: latestLiveWidth,
            targetWidth: decision.targetPhysicalWidth,
            targetCollapsed: decision.targetCollapsed,
            finalWidthToPersist: decision.finalExpandedWidth,
            velocityPxPerSec: releaseVelocityPxPerSec,
          });
        } else if (
          mode === 'commit' &&
          initialCollapsed &&
          liveStateRef.current.onChangeCollapsed
        ) {
          // 窄轨收起态下未拖动轻点边缝：丝滑展开回上次记忆的宽度
          startPaneCollapseTransition(310, motionSide);
          liveStateRef.current.onChangeCollapsed(false);
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        const nowMove =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        samples.push({ x: ev.clientX, t: nowMove });
        while (
          samples.length > 2 &&
          nowMove - samples[0].t > VELOCITY_WINDOW_MS
        ) {
          samples.shift();
        }

        const deltaX = ev.clientX - startX;

        if (!dragActivated) {
          if (Math.abs(deltaX) < DRAG_ACTIVATION_PX) return;
          dragActivated = true;
          setDragging(true);
          startPaneInteractiveResize(motionSide);
          activeScrubSessionRef.current = {
            domCtx,
            fallbackCollapsed: initialCollapsed,
            fallbackWidth: initialPreferred,
          };
          primeMorphSlotHeights(domCtx);
        }

        // 首帧直通 + 高刷指针 VSync rAF 合并：距上次写入 >= 7ms 时立即响应零延迟，同帧后续 500Hz/1000Hz 事件合并至下一显示帧写 1 次
        if (moveRafId === null && nowMove - lastWriteTs >= 7) {
          pendingClientX = null;
          applyScrubForClientX(ev.clientX, nowMove);
        } else {
          pendingClientX = ev.clientX;
          if (moveRafId === null) {
            moveRafId = requestAnimationFrame((rafTs) => {
              moveRafId = null;
              if (pendingClientX !== null) {
                const x = pendingClientX;
                pendingClientX = null;
                applyScrubForClientX(x, rafTs);
              }
            });
          }
        }
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish('commit');
      };

      const onPointerCancel = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish('cancel');
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && dragActivated) {
          ev.preventDefault();
          ev.stopPropagation();
          finish('cancel');
        }
      };

      const onWindowBlur = () => {
        finish('cancel');
      };

      const onLostPointerCapture = (ev: PointerEvent) => {
        if (ev.pointerId !== pointerId) return;
        finish('commit');
      };

      cleanupDragRef.current = (mode = 'cancel') => finish(mode);
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', onPointerUp);
      window.addEventListener('pointercancel', onPointerCancel);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onWindowBlur);
      handleEl.addEventListener('lostpointercapture', onLostPointerCapture);
    },
    [abortActiveScrubAndSpring, anchor, dataHookAttr, motionSide]
  );

  const handleDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      cleanupDragRef.current?.('unmount');
      cleanupDragRef.current = null;
      abortActiveScrubAndSpring();

      const handleEl = handleRef.current;
      const snap = liveStateRef.current;
      if (!handleEl) {
        if (snap.collapsed && snap.onChangeCollapsed) {
          startPaneCollapseTransition(310, motionSide);
          snap.onChangeCollapsed(false);
        }
        snap.onChangeWidth(null, true);
        return;
      }

      const domCtx = resolveTargetDomContext(
        handleEl,
        dataHookAttr,
        snap.bounds.railWidth ?? 64
      );
      const liveCollapsed = resolveLiveCollapsedState(
        dataHookAttr,
        domCtx.paneEl,
        snap.collapsed
      );
      clearPendingMorphSettling(domCtx.paneEl, 'morphSettling');
      clearPendingMorphSettling(domCtx.stageEl, 'inspectorSettling');
      if (liveCollapsed && snap.onChangeCollapsed) {
        startPaneCollapseTransition(310, motionSide);
        snap.onChangeCollapsed(false);
        snap.onChangeWidth(null, true);
        return;
      }

      const fromW =
        domCtx.paneEl?.getBoundingClientRect().width ||
        (liveCollapsed
          ? domCtx.actualRailWidth
          : resolveEffectivePaneWidth(snap.preferredWidth, snap.bounds));
      const targetW = snap.bounds.defaultWidth;

      startPaneInteractiveResize(motionSide);
      activeScrubSessionRef.current = {
        domCtx,
        fallbackCollapsed: false,
        fallbackWidth: null,
      };
      primeMorphSlotHeights(domCtx);

      activeSpringRef.current = animatePaneSpring({
        from: fromW,
        to: targetW,
        initialVelocityPxPerSec: 0,
        config: SNAP_EXPAND_SPRING,
        minClamp: Math.max(0, domCtx.actualRailWidth),
        maxClamp: snap.bounds.maxWidth + 16,
        onUpdate: (pos) => {
          const curBounds = liveStateRef.current.bounds;
          const profile = resolvePaneContinuousScrub({
            rawTargetWidth: pos,
            rememberedExpandedWidth: curBounds.defaultWidth,
            bounds: curBounds,
            actualRailWidth: domCtx.actualRailWidth,
            canCollapse: Boolean(liveStateRef.current.onChangeCollapsed),
          });
          writeDirectDomScrubFrame(
            domCtx,
            profile,
            curBounds,
            pillRef.current,
            anchor
          );
        },
        onComplete: () => {
          activeSpringRef.current = null;
          activeScrubSessionRef.current = null;
          finalizeDirectDomScrub(domCtx, false, null, pillRef.current);
          const cur = liveStateRef.current;
          if (
            cur.onChangeCollapsed &&
            (cur.collapsed ||
              liveCollapsed ||
              resolveLiveCollapsedState(dataHookAttr, domCtx.paneEl, cur.collapsed))
          ) {
            cur.onChangeCollapsed(false);
          }
          cur.onChangeWidth(null, true);
          finishPaneInteractiveResize();
        },
      });
    },
    [abortActiveScrubAndSpring, anchor, dataHookAttr, motionSide]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const handleEl = handleRef.current;
      const snap = liveStateRef.current;
      const domCtx = handleEl
        ? resolveTargetDomContext(
            handleEl,
            dataHookAttr,
            snap.bounds.railWidth ?? 64
          )
        : null;
      const liveCollapsed = resolveLiveCollapsedState(
        dataHookAttr,
        domCtx?.paneEl ?? null,
        snap.collapsed
      );
      const curExpanded = resolveEffectivePaneWidth(
        snap.preferredWidth,
        snap.bounds
      );
      const res = resolveSeparatorKeyAdjustment({
        key: e.key,
        shiftKey: e.shiftKey,
        anchor,
        currentWidth: curExpanded,
        collapsed: liveCollapsed,
        bounds: snap.bounds,
      });
      if (!res.handled) return;
      e.preventDefault();
      e.stopPropagation();

      if (
        snap.onChangeCollapsed &&
        (res.nextCollapsed !== liveCollapsed ||
          res.nextCollapsed !== snap.collapsed)
      ) {
        startPaneCollapseTransition(310, motionSide);
        snap.onChangeCollapsed(res.nextCollapsed);
      }
      if (res.resetToDefault) {
        snap.onChangeWidth(null, true);
      } else if (!res.nextCollapsed) {
        snap.onChangeWidth(res.nextWidth, true);
      }
    },
    [anchor, dataHookAttr, motionSide]
  );

  return (
    <div
      ref={handleRef}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuemin={bounds.minWidth}
      aria-valuemax={bounds.maxWidth}
      aria-valuenow={Math.round(currentPhysicalWidth)}
      data-mh-resize-handle="1"
      data-mh-resize-slot={dataHookAttr}
      data-active={dragging ? '1' : '0'}
      data-tg-seam-toggle={dataHookAttr === 'tg-left' ? '1' : undefined}
      data-classic-seam-toggle={dataHookAttr === 'classic-left' ? '1' : undefined}
      onPointerDown={handlePointerDown}
      onDoubleClick={handleDoubleClick}
      onKeyDown={handleKeyDown}
      title={title}
      style={style}
      className={`mh-pane-resize-handle hidden md:flex items-center justify-center cursor-col-resize select-none group desktop-no-drag focus:outline-none ${className}`}
    >
      <span
        ref={pillRef}
        aria-hidden="true"
        className={`mh-pane-resize-pill w-[3px] rounded-full transition-[height,background-color,box-shadow] duration-150 ${
          dragging
            ? 'h-13 bg-tg-accent dark:bg-tg-accent-soft shadow-[0_0_12px_rgba(18,115,222,0.55)]'
            : 'h-9 bg-transparent group-hover:bg-tg-accent/45 dark:group-hover:bg-tg-accent-soft/50 group-focus-visible:bg-tg-accent dark:group-focus-visible:bg-tg-accent-soft'
        }`}
      />
    </div>
  );
};
