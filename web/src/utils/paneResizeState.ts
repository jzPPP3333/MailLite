/**
 * 桌面分栏自由拖拽调宽、视口自适应预算约束、吸附收合（带施密特防抖回差）与持久化纯函数集
 * 覆盖：
 * 1. 经典三栏 (/)：左侧邮箱导航栏 + 中间邮件列表栏（保障右侧阅读区最小可读净宽）
 * 2. TeleMail (/tg)：左侧会话列表栏 + 右侧联系人/Bot/频道详情栏（保障中间对话流最小净宽）
 */

export const CLASSIC_SIDEBAR_WIDTH_KEY = 'mh_classic_sidebar_width';
export const CLASSIC_LIST_WIDTH_KEY = 'mh_list_width';
export const TG_LEFT_WIDTH_KEY = 'mh_tg_left_width';
export const TG_INSPECTOR_WIDTH_KEY = 'mh_tg_inspector_width';

// 存储合法绝对物理上下限（读取 localStorage 时防脏数据污染，实际渲染再叠加当前视口动态预算 clamp）
export const STORAGE_HARD_LIMITS = {
  classicSidebar: { min: 210, max: 460 },
  classicList: { min: 260, max: 720 },
  tgLeft: { min: 256, max: 580 },
  tgInspector: { min: 248, max: 520 },
} as const;

export interface PaneResizeBounds {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  railWidth?: number;
  /** 展开态下拖窄至该像素及以下时自动吸附收起 */
  collapseThreshold?: number;
  /** 收起态下从窄轨拖宽至该像素及以上时自动展开跟手调宽 */
  expandThreshold?: number;
}

export function clampPaneWidth(width: number, bounds: PaneResizeBounds): number {
  if (!Number.isFinite(width)) return bounds.defaultWidth;
  const hi = Math.max(bounds.minWidth, bounds.maxWidth);
  return Math.round(Math.min(hi, Math.max(bounds.minWidth, width)));
}

export function resolveEffectivePaneWidth(
  preferredWidth: number | null | undefined,
  bounds: PaneResizeBounds
): number {
  if (preferredWidth === null || preferredWidth === undefined || !Number.isFinite(preferredWidth)) {
    return clampPaneWidth(bounds.defaultWidth, bounds);
  }
  return clampPaneWidth(preferredWidth, bounds);
}

export function detectMacDesktopWindowed(): boolean {
  if (typeof document === 'undefined' || !document.documentElement) return false;
  const cl = document.documentElement.classList;
  return (
    cl.contains('maillite-desktop-macos') &&
    !cl.contains('maillite-desktop-fullscreen')
  );
}

/**
 * 经典三栏 (/) 左侧邮箱导航栏尺寸预算：
 * - 普通桌面默认 256px（最小 224px 保障英文 Write / Feedback / /tg 三胶囊不裁切）
 * - macOS 桌面非全屏窗口态默认 280px（最小 244px 容纳原生红黄绿交通灯内嵌顶栏）
 * - 动态受视口总宽保护，确保中栏（至少 280px）+ 右侧阅读区（至少 340px）+ 外边距间隙（40px）不被挤爆
 */
export function getClassicSidebarBounds(params: {
  viewportWidth: number;
  isMacWindowed: boolean;
}): PaneResizeBounds {
  const defaultWidth = params.isMacWindowed ? 280 : 256;
  const minWidth = params.isMacWindowed ? 244 : 224;
  const railWidth = params.isMacWindowed ? 76 : 64;
  const reserveForListAndDetail = 280 + 340 + 40; // 660px
  const dynamicMax =
    params.viewportWidth >= 768
      ? Math.min(420, params.viewportWidth - reserveForListAndDetail)
      : 420;
  return {
    defaultWidth,
    minWidth,
    maxWidth: Math.max(minWidth, dynamicMax),
    railWidth,
    collapseThreshold: 156,
    expandThreshold: 136,
  };
}

/**
 * 经典三栏 (/) 中间邮件列表栏尺寸预算：
 * - 默认 388px，可自由缩小至 280px 或拉宽至 680px
 * - 根据当前左栏实际占位（窄轨或自定义展开宽度）动态保护右侧邮件详情阅读区至少 340px 净宽
 */
export function getClassicListBounds(params: {
  viewportWidth: number;
  effectiveLeftFootprint: number;
}): PaneResizeBounds {
  const defaultWidth = 388;
  const minWidth = 280;
  const reserveForDetailAndGaps = 340 + 40; // 380px
  const dynamicMax =
    params.viewportWidth >= 768
      ? Math.min(
          680,
          params.viewportWidth -
            Math.max(0, params.effectiveLeftFootprint) -
            reserveForDetailAndGaps
        )
      : 680;
  return {
    defaultWidth,
    minWidth,
    maxWidth: Math.max(minWidth, dynamicMax),
  };
}

/**
 * TeleMail (/tg) 左侧会话列表栏尺寸预算：
 * - 维持响应式默认基准（768~1023px 默认 344px，>=1024px 默认 356px）
 * - 支持自由缩小至 272px（macOS 非全屏窗口态 280px）或拉宽至 540px，保障右侧对话舞台至少 380px 净宽
 */
export function getTGLeftBounds(params: {
  viewportWidth: number;
  isMacWindowed: boolean;
}): PaneResizeBounds {
  const defaultWidth =
    params.viewportWidth > 0 && params.viewportWidth < 1024 ? 344 : 356;
  const minWidth = params.isMacWindowed ? 280 : 272;
  const railWidth = params.isMacWindowed ? 76 : 64;
  const reserveForRoomStage = 380 + 16; // 396px
  const dynamicMax =
    params.viewportWidth >= 768
      ? Math.min(540, params.viewportWidth - reserveForRoomStage)
      : 540;
  return {
    defaultWidth,
    minWidth,
    maxWidth: Math.max(minWidth, dynamicMax),
    railWidth,
    collapseThreshold: 172,
    expandThreshold: 148,
  };
}

/**
 * TeleMail (/tg) 右侧联系人/Bot/频道详情侧栏尺寸预算：
 * - 默认 302px，支持自由缩小至 260px 或拉宽至 480px
 * - 根据右侧对话舞台实际可用宽度动态限幅，保障中间对话气泡列与底部回复岛至少 380px 净宽
 */
export function getTGInspectorBounds(params: {
  roomStageWidth: number;
}): PaneResizeBounds {
  const defaultWidth = 302;
  const minWidth = 260;
  const reserveForStream = 380 + 20; // 400px
  const dynamicMax =
    params.roomStageWidth > 0
      ? Math.min(480, params.roomStageWidth - reserveForStream)
      : 480;
  return {
    defaultWidth,
    minWidth,
    maxWidth: Math.max(minWidth, dynamicMax),
    collapseThreshold: 184,
  };
}

export interface PaneDragFrameInput {
  /** 'left' 表示分栏贴左（向右拖变宽）；'right' 表示分栏贴右（向左拖变宽） */
  anchor: 'left' | 'right';
  /** 本次按下起拖时的物理像素宽度（若起拖时已收起，则为窄轨宽度或 0） */
  startPhysicalWidth: number;
  /** 起拖时是否处于收起状态 */
  startedCollapsed: boolean;
  /** 上一帧是否处于收起状态（用于施密特回差防抖） */
  currentlyCollapsed: boolean;
  /** 指针相对起拖点的水平位移 (clientX - startX) */
  deltaX: number;
  /** 收起前保存的展开偏好宽度（吸附收起时不破坏此记忆值） */
  rememberedExpandedWidth: number;
  bounds: PaneResizeBounds;
}

export interface PaneDragFrameResult {
  /** 用于记忆与存盘的合法展开宽度（始终 >= minWidth） */
  nextWidth: number;
  /** 当前帧屏幕实时呈现的物理宽度（在临近收起/展开的软边界区包含橡皮筋阻尼形变） */
  visualWidth: number;
  /** 是否处于收起态 */
  nextCollapsed: boolean;
  /** 展开态下继续向隐藏方向推入软边界阻尼区的预兆进度 (0 ~ 1) */
  collapsePreview: number;
  /** 窄轨收起态下向展开方向拉动但尚未跨过展开阈值的蓄力进度 (0 ~ 1) */
  railStretchPreview: number;
}

const SNAP_HYSTERESIS_PX = 24;
const RUBBER_BAND_RESISTANCE = 0.46;
const RAIL_STRETCH_RESISTANCE = 0.34;

/**
 * Apple 流体界面橡皮筋渐进阻尼函数：
 * 在超出物理极值（如窄轨最左底线或最大拉伸上限）时提供柔和缓冲，消除生硬死墙感。
 */
export function computeRubberBandOffset(
  overshootPx: number,
  dimensionPx: number,
  resistance = RUBBER_BAND_RESISTANCE
): number {
  if (
    !Number.isFinite(overshootPx) ||
    !Number.isFinite(dimensionPx) ||
    overshootPx <= 0 ||
    dimensionPx <= 0
  ) {
    return 0;
  }
  return (
    (overshootPx * dimensionPx * resistance) /
    (dimensionPx + resistance * overshootPx)
  );
}

export interface ContinuousScrubProfile {
  /** 屏幕实时物理宽度（全程 1:1 紧贴指针，仅在越过窄轨底线/最大上限时带微橡皮筋缓冲） */
  liveWidth: number;
  /** 合法记忆展开宽度（始终限制在 [minWidth, maxWidth]） */
  rememberedExpandedWidth: number;
  /** 是否处于 [railWidth, minWidth) 连续形变走廊 */
  inMorphZone: boolean;
  /** 归一化连续形变总进度 (0 = 完整展开态, 1 = 完全收起窄轨态) */
  morphProgress: number;
  /** 经典单轨文字与副控件透明度 (1 -> 0，在前 54% 行程平滑退场，杜绝窄宽切残字) */
  textOpacity: number;
  /** 展开舞台整体透明度 (1 -> 0，先带磨砂散景保持可见度再平滑消融，呈现 iPhone Duo 折叠玻璃质感) */
  expandedOpacity: number;
  /** 展开舞台光学高斯模糊半径 (0px -> 16px，折叠时柔化为饱满色彩散景光斑，展开时丝滑对焦锐利) */
  expandedBlurPx: number;
  /** 展开舞台微缩景深比例 (1 -> 0.964，向磨砂层深处轻微后退) */
  expandedScale: number;
  /** 窄轨舞台透明度 (0 -> 1，后半程从磨砂散景中浮现接棒) */
  railOpacity: number;
  /** 窄轨舞台光学对焦模糊半径 (13px -> 0px，由虚入实精准落锁至窄轨中轴) */
  railBlurPx: number;
  /** 窄轨舞台浮现比例 (0.93 -> 1) */
  railScale: number;
  /** 右缘同底色光学羽化帷幕透明度 */
  veilOpacity: number;
  /** iPhone Duo 磨砂光学玻璃层透明度（在折叠走廊主段迅速升至 1 接管光路杜绝清晰重影，两端静止态严格归零） */
  frostedVeilOpacity: number;
  /** iPhone Duo 磨砂光学玻璃层连续对焦模糊半径 (0px -> 16px -> 0px，仅作用于 0 子节点的顶层空雾面层，底层 DOM 零重光栅化) */
  frostedBlurPx: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * 全行程 1:1 跟手连续形变与 iPhone Duo 光学磨砂焦距解算器（纯函数）：
 * - 当指针在 [minWidth, maxWidth] 时：liveWidth 1:1 跟手，morphProgress = 0，双端 0px 零模糊锐利呈现
 * - 当指针继续向隐藏方向推进至 [railWidth, minWidth) 时：
 *   侧栏边框 1:1 紧贴指针连续缩放，展开舞台原位锁宽不挤压，渐入大半径光学散景模糊 (0 -> 16px)，
 *   同时窄轨舞台在磨砂雾面玻璃层护航下由虚对焦变实 (13px -> 0px)，彻底消除结构切换断层与裁切遮挡
 */
export function resolvePaneContinuousScrub(params: {
  rawTargetWidth: number;
  rememberedExpandedWidth: number;
  bounds: PaneResizeBounds;
  actualRailWidth: number;
  canCollapse: boolean;
}): ContinuousScrubProfile {
  const { bounds, actualRailWidth, canCollapse } = params;
  const minW = bounds.minWidth;
  const maxW = Math.max(minW, bounds.maxWidth);
  const safeRemembered = clampPaneWidth(params.rememberedExpandedWidth, bounds);

  const buildCrispExpandedProfile = (
    liveW: number,
    remW: number
  ): ContinuousScrubProfile => ({
    liveWidth: liveW,
    rememberedExpandedWidth: remW,
    inMorphZone: false,
    morphProgress: 0,
    textOpacity: 1,
    expandedOpacity: 1,
    expandedBlurPx: 0,
    expandedScale: 1,
    railOpacity: 0,
    railBlurPx: 13,
    railScale: 0.93,
    veilOpacity: 0,
    frostedVeilOpacity: 0,
    frostedBlurPx: 0,
  });

  // 超出最大宽度上限：极克制的 8px 软顶橡皮筋阻尼
  if (params.rawTargetWidth > maxW) {
    const over = params.rawTargetWidth - maxW;
    const damped = Math.min(8, computeRubberBandOffset(over, 48, 0.25));
    return buildCrispExpandedProfile(
      Math.round((maxW + damped) * 10) / 10,
      maxW
    );
  }

  if (!canCollapse) {
    if (params.rawTargetWidth < minW) {
      const under = minW - params.rawTargetWidth;
      const damped = Math.min(8, computeRubberBandOffset(under, 48, 0.25));
      return buildCrispExpandedProfile(
        Math.round((minW - damped) * 10) / 10,
        minW
      );
    }
    return buildCrispExpandedProfile(
      Math.round(params.rawTargetWidth * 10) / 10,
      clampPaneWidth(params.rawTargetWidth, bounds)
    );
  }

  // 正常展开调宽区
  if (params.rawTargetWidth >= minW) {
    const w = Math.round(params.rawTargetWidth * 10) / 10;
    return buildCrispExpandedProfile(w, clampPaneWidth(w, bounds));
  }

  // [actualRailWidth, minW) 连续形变走廊（含越过 actualRailWidth 后的 5px 触底微缓冲）
  const span = Math.max(1, minW - actualRailWidth);
  let liveWidth = params.rawTargetWidth;
  if (liveWidth < actualRailWidth) {
    const underRail = actualRailWidth - liveWidth;
    const railCushion =
      actualRailWidth > 0
        ? Math.min(5, computeRubberBandOffset(underRail, 36, 0.24))
        : 0;
    liveWidth = Math.max(0, actualRailWidth - railCushion);
  }

  const rawP = Math.min(1, Math.max(0, (minW - liveWidth) / span));
  const morphProgress = Math.round(rawP * 1000) / 1000;

  // 分层光学编排曲线（双向完全对称可逆）：
  // 1) 单轨文字细节在 p: 0.02 -> 0.54 内早退，避免切半个字
  const textOpacity =
    Math.round((1 - smoothstep(0.02, 0.54, rawP)) * 1000) / 1000;

  // 2) 展开舞台：初段先维持可见度并迅速拉起高斯散景 (0 -> 16px)，呈现 iPhone Duo 磨砂屏透出彩色图标光斑质感，中段平滑退净
  const expandedOpacity =
    Math.round((1 - smoothstep(0.14, 0.72, rawP)) * 1000) / 1000;
  const expandedBlurPx =
    Math.round(smoothstep(0, 0.58, rawP) * 16 * 100) / 100;
  const expandedScale =
    Math.round((1 - smoothstep(0, 0.72, rawP) * 0.036) * 10000) / 10000;

  // 3) 窄轨舞台：在 p: 0.36 -> 0.94 从磨砂深处由虚对焦变实 (13px -> 0px)
  const railOpacity =
    Math.round(smoothstep(0.36, 0.94, rawP) * 1000) / 1000;
  const railBlurPx =
    Math.round((1 - smoothstep(0.38, 0.98, rawP)) * 13 * 100) / 100;
  const railScale =
    Math.round((0.93 + smoothstep(0.36, 0.98, rawP) * 0.07) * 10000) / 10000;

  // 4) 右缘羽化帷幕与 iPhone Duo 单层空节点光学对焦雾面层：
  //    opacity 在起手 8% 行程内迅速满血接管光路（杜绝半透明混入清晰字产生双影），由 frostedBlurPx (0 -> 16px -> 0px) 驱动丝滑物理变焦
  const veilRise = smoothstep(0.01, 0.22, rawP);
  const veilFade = 1 - smoothstep(0.72, 0.98, rawP);
  const veilOpacity = Math.round(veilRise * veilFade * 1000) / 1000;

  const frostedRise = smoothstep(0.005, 0.09, rawP);
  const frostedFade = 1 - smoothstep(0.84, 0.995, rawP);
  const frostedVeilOpacity =
    Math.round(frostedRise * frostedFade * 1000) / 1000;

  const blurIn = smoothstep(0.0, 0.34, rawP);
  const blurOut = 1 - smoothstep(0.64, 0.99, rawP);
  const frostedBlurPx = Math.round(blurIn * blurOut * 16 * 100) / 100;

  return {
    liveWidth: Math.round(liveWidth * 10) / 10,
    rememberedExpandedWidth: safeRemembered,
    inMorphZone: true,
    morphProgress,
    textOpacity,
    expandedOpacity,
    expandedBlurPx,
    expandedScale,
    railOpacity,
    railBlurPx,
    railScale,
    veilOpacity,
    frostedVeilOpacity,
    frostedBlurPx,
  };
}

export interface MorphReleaseDecision {
  targetCollapsed: boolean;
  /** 弹簧最终落定的目标物理宽度（收起为 actualRailWidth，展开为 >= minWidth） */
  targetPhysicalWidth: number;
  /** 持久化记忆的展开宽度 */
  finalExpandedWidth: number;
}

/**
 * 松手瞬间的速度动量投射与落定目标裁决（Apple Fluid Interfaces 投影模型）：
 * - 结合当前实时位置与手指释放瞬时速度投射惯性落点
 * - 展开态向内推过 34% 形变走廊（或向内轻拂 <= -0.28 px/ms）即顺势弹簧收拢入坞
 * - 窄轨态向外拉过 28% 形变走廊（或向外轻拂 >= 0.28 px/ms）即顺势弹簧舒展至记忆宽度
 */
export function resolvePaneMorphRelease(params: {
  anchor: 'left' | 'right';
  startedCollapsed: boolean;
  liveWidth: number;
  rememberedExpandedWidth: number;
  velocityXPerMs: number;
  bounds: PaneResizeBounds;
  actualRailWidth: number;
  canCollapse: boolean;
}): MorphReleaseDecision {
  const { bounds, actualRailWidth, canCollapse } = params;
  const safeRemembered = clampPaneWidth(params.rememberedExpandedWidth, bounds);

  if (!canCollapse) {
    const clamped = clampPaneWidth(params.liveWidth, bounds);
    return {
      targetCollapsed: false,
      targetPhysicalWidth: clamped,
      finalExpandedWidth: clamped,
    };
  }

  // 向展开方向的速度为正，向收起方向的速度为负
  const signedExpandVelPerMs =
    params.anchor === 'left' ? params.velocityXPerMs : -params.velocityXPerMs;

  // 若松手时已在完整展开区间 (>= minWidth)
  if (params.liveWidth >= bounds.minWidth) {
    const clamped = clampPaneWidth(params.liveWidth, bounds);
    return {
      targetCollapsed: false,
      targetPhysicalWidth: clamped,
      finalExpandedWidth: clamped,
    };
  }

  const span = Math.max(1, bounds.minWidth - actualRailWidth);
  // 135ms 惯性动量投射位移
  const projectedWidth = params.liveWidth + signedExpandVelPerMs * 135;

  if (!params.startedCollapsed) {
    // 从展开态往内缩：过了 34% 行程（或带向内轻拂速度 <= -0.28 px/ms 且已进入过渡区 >= 14px）即收起
    const collapseLine = bounds.minWidth - span * 0.34;
    const flickedClose =
      signedExpandVelPerMs <= -0.28 &&
      bounds.minWidth - params.liveWidth >= 14;
    if (projectedWidth <= collapseLine || flickedClose) {
      return {
        targetCollapsed: true,
        targetPhysicalWidth: actualRailWidth,
        finalExpandedWidth: bounds.minWidth,
      };
    }
    return {
      targetCollapsed: false,
      targetPhysicalWidth: bounds.minWidth,
      finalExpandedWidth: bounds.minWidth,
    };
  }

  // 从窄轨收起态往外拉：拉过 28% 行程（或带向外轻拂速度 >= 0.28 px/ms 且已拉出 >= 10px）即弹开至舒适记忆宽度
  const expandLine = actualRailWidth + span * 0.28;
  const flickedOpen =
    signedExpandVelPerMs >= 0.28 &&
    params.liveWidth - actualRailWidth >= 10;
  if (projectedWidth >= expandLine || flickedOpen) {
    const targetOpenW = Math.max(bounds.minWidth, safeRemembered);
    return {
      targetCollapsed: false,
      targetPhysicalWidth: targetOpenW,
      finalExpandedWidth: targetOpenW,
    };
  }

  return {
    targetCollapsed: true,
    targetPhysicalWidth: actualRailWidth,
    finalExpandedWidth: safeRemembered,
  };
}

/**
 * 单帧拖拽几何与软边界物理预兆解算（纯函数）：
 * - 正常区间 [minWidth, maxWidth]：1:1 零延迟刚体跟手，collapsePreview = 0
 * - 临近隐藏区 (collapseThreshold < rawTarget < minWidth)：渐进橡皮筋阻尼微缩 + 输出 0~1 连续预兆进度
 * - 越过折合线 (rawTarget <= collapseThreshold)：触发吸附收起（内置 24px 施密特回差防临界微颤）
 * - 窄轨拉出区 (railWidth < rawTarget < expandThreshold)：窄轨向右微微弹性探出蓄力，越界后丝滑展开
 */
export function resolvePaneDragFrame(
  input: PaneDragFrameInput
): PaneDragFrameResult {
  const signedDelta = input.anchor === 'left' ? input.deltaX : -input.deltaX;
  const rawTarget = Math.round(input.startPhysicalWidth + signedDelta);
  const safeRemembered = clampPaneWidth(
    input.rememberedExpandedWidth,
    input.bounds
  );
  const baseRailW = input.bounds.railWidth ?? 0;

  if (input.currentlyCollapsed) {
    const reopenThreshold = input.startedCollapsed
      ? input.bounds.expandThreshold
      : input.bounds.collapseThreshold !== undefined
      ? input.bounds.collapseThreshold + SNAP_HYSTERESIS_PX
      : undefined;

    if (reopenThreshold !== undefined && rawTarget >= reopenThreshold) {
      const expandedW = clampPaneWidth(rawTarget, input.bounds);
      return {
        nextCollapsed: false,
        nextWidth: expandedW,
        visualWidth: expandedW,
        collapsePreview: 0,
        railStretchPreview: 0,
      };
    }

    if (
      reopenThreshold !== undefined &&
      baseRailW > 0 &&
      rawTarget > baseRailW
    ) {
      const pullSpan = Math.max(24, reopenThreshold - baseRailW);
      const pullOvershoot = Math.min(pullSpan, rawTarget - baseRailW);
      const stretchPx = computeRubberBandOffset(
        pullOvershoot,
        pullSpan,
        RAIL_STRETCH_RESISTANCE
      );
      return {
        nextCollapsed: true,
        nextWidth: safeRemembered,
        visualWidth: Math.round(baseRailW + stretchPx),
        collapsePreview: 0,
        railStretchPreview:
          Math.round(Math.min(1, pullOvershoot / pullSpan) * 1000) / 1000,
      };
    }

    return {
      nextCollapsed: true,
      nextWidth: safeRemembered,
      visualWidth: baseRailW,
      collapsePreview: 0,
      railStretchPreview: 0,
    };
  }

  const collapseThreshold = input.bounds.collapseThreshold;
  if (collapseThreshold !== undefined && rawTarget <= collapseThreshold) {
    return {
      nextCollapsed: true,
      nextWidth: safeRemembered,
      visualWidth: baseRailW,
      collapsePreview: 0,
      railStretchPreview: 0,
    };
  }

  if (collapseThreshold !== undefined && rawTarget < input.bounds.minWidth) {
    const zoneSpan = Math.max(24, input.bounds.minWidth - collapseThreshold);
    const overshoot = Math.min(zoneSpan, input.bounds.minWidth - rawTarget);
    const dampedShrink = computeRubberBandOffset(
      overshoot,
      zoneSpan,
      RUBBER_BAND_RESISTANCE
    );
    const previewProgress =
      Math.round(Math.min(1, overshoot / zoneSpan) * 1000) / 1000;
    return {
      nextCollapsed: false,
      nextWidth: input.bounds.minWidth,
      visualWidth: Math.max(
        collapseThreshold,
        Math.round(input.bounds.minWidth - dampedShrink)
      ),
      collapsePreview: previewProgress,
      railStretchPreview: 0,
    };
  }

  const clamped = clampPaneWidth(rawTarget, input.bounds);
  return {
    nextCollapsed: false,
    nextWidth: clamped,
    visualWidth: clamped,
    collapsePreview: 0,
    railStretchPreview: 0,
  };
}

export interface PaneReleaseOutcomeInput {
  anchor: 'left' | 'right';
  currentlyCollapsed: boolean;
  collapsePreview: number;
  railStretchPreview: number;
  /** 指针释放瞬间的水平速度 (px/ms，向右为正，向左为负) */
  velocityXPerMs: number;
  canToggleCollapse: boolean;
}

export interface PaneReleaseOutcomeResult {
  shouldToggleCollapse: boolean;
  nextCollapsed: boolean;
  /** 是否需要播放临界阻尼弹簧过渡（含轻拂动量收合或橡皮筋软边界松手回弹） */
  needsSnapAnimation: boolean;
}

const FLICK_VELOCITY_PX_PER_MS = 0.42;

/**
 * 松手瞬间动量投射与橡皮筋回弹判定：
 * - 仅当分栏已推入 `< minWidth` 临近隐藏预兆区 (`collapsePreview >= 0.14`) 且向收起方向轻拂 (`closingVelocity >= 0.42 px/ms`) 时，顺势完成收起（绝不在正常调宽区误收起）
 * - 窄轨收起态下向右拉出 (`railStretchPreview >= 0.16`) 且向右轻拂时，顺势完成展开
 * - 若停留在橡皮筋形变区慢速松手，则触发平滑弹性回弹归位
 */
export function resolvePaneReleaseOutcome(
  input: PaneReleaseOutcomeInput
): PaneReleaseOutcomeResult {
  // 向展开方向的速度为正，向收起方向的速度为负
  const signedExpandVelocity =
    input.anchor === 'left' ? input.velocityXPerMs : -input.velocityXPerMs;

  if (input.canToggleCollapse) {
    if (
      !input.currentlyCollapsed &&
      input.collapsePreview >= 0.14 &&
      signedExpandVelocity <= -FLICK_VELOCITY_PX_PER_MS
    ) {
      return {
        shouldToggleCollapse: true,
        nextCollapsed: true,
        needsSnapAnimation: true,
      };
    }

    if (
      input.currentlyCollapsed &&
      input.railStretchPreview >= 0.16 &&
      signedExpandVelocity >= FLICK_VELOCITY_PX_PER_MS
    ) {
      return {
        shouldToggleCollapse: true,
        nextCollapsed: false,
        needsSnapAnimation: true,
      };
    }
  }

  return {
    shouldToggleCollapse: false,
    nextCollapsed: input.currentlyCollapsed,
    needsSnapAnimation:
      input.collapsePreview > 0.005 || input.railStretchPreview > 0.005,
  };
}

export interface SeparatorKeyAdjustInput {
  key: string;
  shiftKey?: boolean;
  anchor: 'left' | 'right';
  currentWidth: number;
  collapsed?: boolean;
  bounds: PaneResizeBounds;
}

export interface SeparatorKeyAdjustResult {
  handled: boolean;
  resetToDefault?: boolean;
  nextWidth: number;
  nextCollapsed: boolean;
}

/**
 * 键盘无障碍分栏调宽（role="separator"）：
 * - ArrowLeft / ArrowRight：16px 步进（Shift 加速为 48px）；右锚定分栏自动镜像方向（向左键拉宽右栏）
 * - Home / Enter：一键复位至标准默认宽度
 */
export function resolveSeparatorKeyAdjustment(
  input: SeparatorKeyAdjustInput
): SeparatorKeyAdjustResult {
  const step = input.shiftKey ? 48 : 16;
  const isCollapsed = Boolean(input.collapsed);

  if (input.key === 'Home' || input.key === 'Enter') {
    return {
      handled: true,
      resetToDefault: true,
      nextWidth: clampPaneWidth(input.bounds.defaultWidth, input.bounds),
      nextCollapsed: false,
    };
  }

  if (input.key !== 'ArrowLeft' && input.key !== 'ArrowRight') {
    return {
      handled: false,
      nextWidth: clampPaneWidth(input.currentWidth, input.bounds),
      nextCollapsed: isCollapsed,
    };
  }

  const moveRight = input.key === 'ArrowRight';
  const growDelta =
    input.anchor === 'left'
      ? moveRight
        ? step
        : -step
      : moveRight
      ? -step
      : step;

  if (isCollapsed) {
    if (growDelta > 0) {
      return {
        handled: true,
        nextWidth: clampPaneWidth(input.currentWidth, input.bounds),
        nextCollapsed: false,
      };
    }
    return {
      handled: true,
      nextWidth: clampPaneWidth(input.currentWidth, input.bounds),
      nextCollapsed: true,
    };
  }

  return {
    handled: true,
    nextWidth: clampPaneWidth(input.currentWidth + growDelta, input.bounds),
    nextCollapsed: false,
  };
}

export function readStoredPaneWidth(
  storageKey: string,
  hardLimits: { min: number; max: number }
): number | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = Number(raw);
    if (
      !Number.isFinite(parsed) ||
      parsed < hardLimits.min ||
      parsed > hardLimits.max
    ) {
      return null;
    }
    return Math.round(parsed);
  } catch {
    return null;
  }
}

export function writeStoredPaneWidth(storageKey: string, width: number): void {
  if (typeof window === 'undefined' || !Number.isFinite(width)) return;
  try {
    localStorage.setItem(storageKey, String(Math.round(width)));
  } catch {
    // ignore
  }
}

export function clearStoredPaneWidth(storageKey: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}
