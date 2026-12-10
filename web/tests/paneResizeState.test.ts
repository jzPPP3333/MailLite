import assert from 'node:assert/strict';
import {
  CLASSIC_SIDEBAR_WIDTH_KEY,
  STORAGE_HARD_LIMITS,
  TG_INSPECTOR_WIDTH_KEY,
  clearStoredPaneWidth,
  computeRubberBandOffset,
  getClassicListBounds,
  getClassicSidebarBounds,
  getTGInspectorBounds,
  getTGLeftBounds,
  readStoredPaneWidth,
  resolveEffectivePaneWidth,
  resolvePaneContinuousScrub,
  resolvePaneDragFrame,
  resolvePaneMorphRelease,
  resolvePaneReleaseOutcome,
  resolveSeparatorKeyAdjustment,
  writeStoredPaneWidth,
} from '../src/utils/paneResizeState.ts';

// Mock localStorage for persistence tests
const memStore = new Map<string, string>();
(globalThis as Record<string, unknown>).window = {
  innerWidth: 1440,
};
(globalThis as Record<string, unknown>).localStorage = {
  getItem: (k: string) => memStore.get(k) ?? null,
  setItem: (k: string, v: string) => memStore.set(k, v),
  removeItem: (k: string) => memStore.delete(k),
};

// 1. 经典三栏双栏协同视口预算保护：宽屏自由拉伸，窄屏自动保护右侧阅读区至少 340px
{
  const wideLeft = getClassicSidebarBounds({
    viewportWidth: 1600,
    isMacWindowed: false,
  });
  assert.equal(wideLeft.defaultWidth, 256);
  assert.equal(wideLeft.minWidth, 224);
  assert.equal(wideLeft.maxWidth, 420);

  const wideList = getClassicListBounds({
    viewportWidth: 1600,
    effectiveLeftFootprint: 360,
  });
  assert.equal(wideList.minWidth, 280);
  assert.equal(wideList.maxWidth, 680);

  const compactList = getClassicListBounds({
    viewportWidth: 960,
    effectiveLeftFootprint: 300,
  });
  assert.equal(compactList.maxWidth, 280);
  assert.equal(resolveEffectivePaneWidth(520, compactList), 280);
  assert.equal(resolveEffectivePaneWidth(520, wideList), 520);
}

// 2. TeleMail 左栏与右栏尺寸预算及响应式默认基准
{
  const tgMid = getTGLeftBounds({ viewportWidth: 900, isMacWindowed: false });
  assert.equal(tgMid.defaultWidth, 344);
  assert.equal(tgMid.minWidth, 272);
  assert.equal(tgMid.maxWidth, 504);

  const tgWideMac = getTGLeftBounds({
    viewportWidth: 1440,
    isMacWindowed: true,
  });
  assert.equal(tgWideMac.defaultWidth, 356);
  assert.equal(tgWideMac.minWidth, 280);
  assert.equal(tgWideMac.maxWidth, 540);

  const inspectorBounds = getTGInspectorBounds({ roomStageWidth: 780 });
  assert.equal(inspectorBounds.defaultWidth, 302);
  assert.equal(inspectorBounds.minWidth, 260);
  assert.equal(inspectorBounds.maxWidth, 380);
}

// 3. Apple 橡皮筋软边界阻尼预兆 + 吸附收起 + 24px 施密特回差防抖
{
  assert.equal(computeRubberBandOffset(0, 100), 0);
  const d1 = computeRubberBandOffset(30, 100);
  const d2 = computeRubberBandOffset(80, 100);
  assert.ok(d1 > 0 && d2 > d1 && d2 < 45);

  const bounds = getTGLeftBounds({ viewportWidth: 1440, isMacWindowed: false });

  // 正常向右拉宽：356 + 80 = 436，无预兆形变
  const grow = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 356,
    startedCollapsed: false,
    currentlyCollapsed: false,
    deltaX: 80,
    rememberedExpandedWidth: 356,
    bounds,
  });
  assert.deepEqual(grow, {
    nextWidth: 436,
    visualWidth: 436,
    nextCollapsed: false,
    collapsePreview: 0,
    railStretchPreview: 0,
  });

  // 向左推入软边界阻尼区（rawTarget = 222，介于 minWidth 272 与 collapseThreshold 172 正中间）：
  // 记忆宽度稳守 minWidth 272，而屏幕 visualWidth 发生渐进橡皮筋收缩 (< 272) 且 collapsePreview 达到 0.5
  const softZone = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 356,
    startedCollapsed: false,
    currentlyCollapsed: false,
    deltaX: -134,
    rememberedExpandedWidth: 356,
    bounds,
  });
  assert.equal(softZone.nextCollapsed, false);
  assert.equal(softZone.nextWidth, 272);
  assert.ok(softZone.visualWidth < 272 && softZone.visualWidth > 235);
  assert.equal(softZone.collapsePreview, 0.5);

  // 继续向左推至 168px（<= 172）：触发吸附收起，保留记忆宽度 272，预览归零交由弹簧过渡滑入窄轨
  const snapped = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 356,
    startedCollapsed: false,
    currentlyCollapsed: false,
    deltaX: -188,
    rememberedExpandedWidth: 272,
    bounds,
  });
  assert.equal(snapped.nextCollapsed, true);
  assert.equal(snapped.nextWidth, 272);
  assert.equal(snapped.visualWidth, 64);
  assert.equal(snapped.collapsePreview, 0);

  // 施密特回差防抖：同次拖拽未松手微幅回移到 180px（< 172 + 24 = 196），保持收起但带窄轨轻微向右拉出张力
  const hysteresisHold = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 356,
    startedCollapsed: false,
    currentlyCollapsed: true,
    deltaX: -176,
    rememberedExpandedWidth: 272,
    bounds,
  });
  assert.equal(hysteresisHold.nextCollapsed, true);
  assert.equal(hysteresisHold.nextWidth, 272);
  assert.ok(hysteresisHold.visualWidth > 64);
  assert.ok(hysteresisHold.railStretchPreview > 0);

  // 继续向右拉回至 210px（>= 196）：平滑重展开
  const reopened = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 356,
    startedCollapsed: false,
    currentlyCollapsed: true,
    deltaX: -146,
    rememberedExpandedWidth: 272,
    bounds,
  });
  assert.equal(reopened.nextCollapsed, false);
  assert.equal(reopened.nextWidth, 272);
  assert.equal(reopened.collapsePreview, 0);

  // 从窄轨收起态向右拉动 +40px（104 < expandThreshold 148）：窄轨向右弹性探出预兆
  const railPulling = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 64,
    startedCollapsed: true,
    currentlyCollapsed: true,
    deltaX: 40,
    rememberedExpandedWidth: 356,
    bounds,
  });
  assert.equal(railPulling.nextCollapsed, true);
  assert.ok(railPulling.visualWidth > 64 && railPulling.visualWidth < 90);
  assert.ok(railPulling.railStretchPreview > 0.4);

  // 从窄轨收起态继续向右拉过阈值 (+240px => 304)：自动展开跟手
  const dragOutFromRail = resolvePaneDragFrame({
    anchor: 'left',
    startPhysicalWidth: 64,
    startedCollapsed: true,
    currentlyCollapsed: true,
    deltaX: 240,
    rememberedExpandedWidth: 356,
    bounds,
  });
  assert.equal(dragOutFromRail.nextCollapsed, false);
  assert.equal(dragOutFromRail.nextWidth, 304);
  assert.equal(dragOutFromRail.visualWidth, 304);
}

// 4. 松手瞬间轻拂动量投射 (Flick) 与正常调宽区防误触校验
{
  // 正常调宽区 (collapsePreview = 0) 即使快速向左拖松手，也绝不误收起侧栏
  const fastNormalResize = resolvePaneReleaseOutcome({
    anchor: 'left',
    currentlyCollapsed: false,
    collapsePreview: 0,
    railStretchPreview: 0,
    velocityXPerMs: -1.2,
    canToggleCollapse: true,
  });
  assert.deepEqual(fastNormalResize, {
    shouldToggleCollapse: false,
    nextCollapsed: false,
    needsSnapAnimation: false,
  });

  // 已进入临近隐藏阻尼区 (collapsePreview = 0.28) 且向左快速轻拂 (velocityX = -0.68 px/ms)：顺势收起并启用弹簧动画
  const flickCollapse = resolvePaneReleaseOutcome({
    anchor: 'left',
    currentlyCollapsed: false,
    collapsePreview: 0.28,
    railStretchPreview: 0,
    velocityXPerMs: -0.68,
    canToggleCollapse: true,
  });
  assert.deepEqual(flickCollapse, {
    shouldToggleCollapse: true,
    nextCollapsed: true,
    needsSnapAnimation: true,
  });

  // 在临近隐藏阻尼区停顿慢速松手 (velocityX = -0.05 px/ms)：不收起，但启用弹簧动画平滑回弹至 minWidth
  const slowReleaseSpringBack = resolvePaneReleaseOutcome({
    anchor: 'left',
    currentlyCollapsed: false,
    collapsePreview: 0.45,
    railStretchPreview: 0,
    velocityXPerMs: -0.05,
    canToggleCollapse: true,
  });
  assert.deepEqual(slowReleaseSpringBack, {
    shouldToggleCollapse: false,
    nextCollapsed: false,
    needsSnapAnimation: true,
  });
}

// 5. 右锚定分栏（TeleMail 右侧详情栏）镜像拖拽方向、软边界预兆与向右轻拂收起
{
  const rightBounds = getTGInspectorBounds({ roomStageWidth: 1080 });

  const widenRight = resolvePaneDragFrame({
    anchor: 'right',
    startPhysicalWidth: 302,
    startedCollapsed: false,
    currentlyCollapsed: false,
    deltaX: -78,
    rememberedExpandedWidth: 302,
    bounds: rightBounds,
  });
  assert.equal(widenRight.nextWidth, 380);
  assert.equal(widenRight.nextCollapsed, false);

  // 向右轻拂收起右栏 (anchor = 'right' 时向右 velocityX > 0 为收起方向)
  const flickCloseRight = resolvePaneReleaseOutcome({
    anchor: 'right',
    currentlyCollapsed: false,
    collapsePreview: 0.3,
    railStretchPreview: 0,
    velocityXPerMs: 0.72,
    canToggleCollapse: true,
  });
  assert.deepEqual(flickCloseRight, {
    shouldToggleCollapse: true,
    nextCollapsed: true,
    needsSnapAnimation: true,
  });
}

// 6. 键盘无障碍微调与复位
{
  const rightBounds = getTGInspectorBounds({ roomStageWidth: 1080 });
  const keyWiden = resolveSeparatorKeyAdjustment({
    key: 'ArrowLeft',
    shiftKey: true,
    anchor: 'right',
    currentWidth: 302,
    bounds: rightBounds,
  });
  assert.equal(keyWiden.handled, true);
  assert.equal(keyWiden.nextWidth, 350);

  const keyReset = resolveSeparatorKeyAdjustment({
    key: 'Enter',
    anchor: 'right',
    currentWidth: 420,
    bounds: rightBounds,
  });
  assert.equal(keyReset.handled, true);
  assert.equal(keyReset.resetToDefault, true);
  assert.equal(keyReset.nextWidth, 302);
}

// 7. 本地持久化读写与异常脏值过滤
{
  writeStoredPaneWidth(CLASSIC_SIDEBAR_WIDTH_KEY, 318.4);
  assert.equal(
    readStoredPaneWidth(
      CLASSIC_SIDEBAR_WIDTH_KEY,
      STORAGE_HARD_LIMITS.classicSidebar
    ),
    318
  );

  memStore.set(TG_INSPECTOR_WIDTH_KEY, '9999');
  assert.equal(
    readStoredPaneWidth(TG_INSPECTOR_WIDTH_KEY, STORAGE_HARD_LIMITS.tgInspector),
    null
  );

  clearStoredPaneWidth(CLASSIC_SIDEBAR_WIDTH_KEY);
  assert.equal(
    readStoredPaneWidth(
      CLASSIC_SIDEBAR_WIDTH_KEY,
      STORAGE_HARD_LIMITS.classicSidebar
    ),
    null
  );
}

// 8. 全行程 1:1 紧贴指针连续形变 (resolvePaneContinuousScrub) 与动量投射落定 (resolvePaneMorphRelease)
{
  const tgBounds = getTGLeftBounds({ viewportWidth: 1440, isMacWindowed: false });

  // 在正常展开区间 (>= minWidth=272)：双端 0px 零模糊锐利呈现，磨砂雾面层严格归零
  const crispOpen = resolvePaneContinuousScrub({
    rawTargetWidth: 320,
    rememberedExpandedWidth: 356,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.equal(crispOpen.inMorphZone, false);
  assert.equal(crispOpen.expandedOpacity, 1);
  assert.equal(crispOpen.expandedBlurPx, 0);
  assert.equal(crispOpen.railOpacity, 0);
  assert.equal(crispOpen.frostedVeilOpacity, 0);
  assert.equal(crispOpen.frostedBlurPx, 0);

  // 在初段折叠区 (230px, p ≈ 0.20)：展开舞台维持高可见度，单层空雾面节点满权重接管光路并渐进拉起磨砂模糊半径
  const earlyFold = resolvePaneContinuousScrub({
    rawTargetWidth: 230,
    rememberedExpandedWidth: 356,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.ok(earlyFold.expandedOpacity > 0.9);
  assert.equal(earlyFold.railOpacity, 0);
  assert.equal(earlyFold.frostedVeilOpacity, 1);
  assert.ok(earlyFold.frostedBlurPx > 8 && earlyFold.frostedBlurPx < 16);

  // 在 [railWidth=64, minWidth=272) 形变走廊中段 (150px)：边框 liveWidth 100% 紧贴指针零脱手，磨砂雾面层满峰值护航双舞台交接
  const midMorph = resolvePaneContinuousScrub({
    rawTargetWidth: 150,
    rememberedExpandedWidth: 356,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.equal(midMorph.liveWidth, 150);
  assert.equal(midMorph.inMorphZone, true);
  assert.ok(midMorph.morphProgress > 0.55 && midMorph.morphProgress < 0.62);
  assert.equal(midMorph.textOpacity, 0); // 150px 时单轨文字已干净退场不留切边残字
  assert.ok(midMorph.expandedBlurPx >= 15.5); // 展开舞台已柔化为饱满散景光斑
  assert.ok(midMorph.railOpacity > 0.25);
  assert.ok(midMorph.railBlurPx > 4 && midMorph.railBlurPx < 12);
  assert.ok(midMorph.frostedVeilOpacity > 0.95);

  // 在窄轨终点 (64px, p = 1.0)：窄轨舞台 0px 刀锋级对焦锐利，展开舞台与磨砂雾面层彻底归零
  const settledRail = resolvePaneContinuousScrub({
    rawTargetWidth: 64,
    rememberedExpandedWidth: 356,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.equal(settledRail.morphProgress, 1);
  assert.equal(settledRail.expandedOpacity, 0);
  assert.equal(settledRail.railOpacity, 1);
  assert.equal(settledRail.railBlurPx, 0);
  assert.equal(settledRail.frostedVeilOpacity, 0);

  // 拖过窄轨底线 (rawTargetWidth=20 < 64)：稳稳贴住 64px 零负向压缩，松手零回弹
  const pastRailFloor = resolvePaneContinuousScrub({
    rawTargetWidth: 20,
    rememberedExpandedWidth: 356,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.equal(pastRailFloor.liveWidth, 64);
  assert.equal(pastRailFloor.morphProgress, 1);
  assert.equal(pastRailFloor.railOpacity, 1);
  assert.equal(pastRailFloor.frostedVeilOpacity, 0);

  // 松手动量投射：在 236px (仅推入 36px) 处向左轻拂 (-0.52 px/ms)，顺势投射收起至 64px 窄轨
  const flickToRail = resolvePaneMorphRelease({
    anchor: 'left',
    startedCollapsed: false,
    liveWidth: 236,
    rememberedExpandedWidth: 356,
    velocityXPerMs: -0.52,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.deepEqual(flickToRail, {
    targetCollapsed: true,
    targetPhysicalWidth: 64,
    finalExpandedWidth: 272,
  });

  // 松手动量投射：在 244px 慢速松手，回弹至 minWidth=272
  const bounceBackOpen = resolvePaneMorphRelease({
    anchor: 'left',
    startedCollapsed: false,
    liveWidth: 244,
    rememberedExpandedWidth: 356,
    velocityXPerMs: 0,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.deepEqual(bounceBackOpen, {
    targetCollapsed: false,
    targetPhysicalWidth: 272,
    finalExpandedWidth: 272,
  });

  // 从窄轨 64px 向右轻拉至 100px 并向右轻拂 (+0.45 px/ms)，直接舒展弹回记忆宽度 356px
  const flickFromRail = resolvePaneMorphRelease({
    anchor: 'left',
    startedCollapsed: true,
    liveWidth: 100,
    rememberedExpandedWidth: 356,
    velocityXPerMs: 0.45,
    bounds: tgBounds,
    actualRailWidth: 64,
    canCollapse: true,
  });
  assert.deepEqual(flickFromRail, {
    targetCollapsed: false,
    targetPhysicalWidth: 356,
    finalExpandedWidth: 356,
  });
}

console.log('paneResizeState tests passed');
