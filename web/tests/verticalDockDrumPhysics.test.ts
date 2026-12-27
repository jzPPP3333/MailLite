import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXPANDED_LIST_DRUM_PRESET,
  MINI_RAIL_DOCK_DRUM_PRESET,
  blendAdaptiveDrumByGain,
  composeMiniRailItemTransform,
  computeAdaptiveDrumTransform,
  computeDockBellWeight,
  computeDockNeighborPushY,
} from '../src/utils/verticalDockDrumPhysics.ts';

// 1. 余弦钟形曲线：中心峰值 = 1，半程 = 0.5，超出影响半径严格归零
assert.equal(computeDockBellWeight(0, 74), 1);
assert.ok(Math.abs(computeDockBellWeight(37, 74) - 0.5) < 1e-6);
assert.equal(computeDockBellWeight(74, 74), 0);
assert.equal(computeDockBellWeight(120, 74), 0);

// 2. 纯 GPU 相邻推开位移：正中心不偏移，上方图标上移 (<0)，下方图标下移 (>0)，零布局高度抖动
assert.equal(computeDockNeighborPushY(0, 74, 4.5, 1), 0);
assert.ok(computeDockNeighborPushY(-37, 74, 4.5, 1) < -4);
assert.ok(computeDockNeighborPushY(37, 74, 4.5, 1) > 4);
assert.equal(computeDockNeighborPushY(80, 74, 4.5, 1), 0);
assert.equal(computeDockNeighborPushY(37, 74, 4.5, 0), 0);

// 3. 顶底自适应展平 + 纯 2D 正交滚筒投影（scaleY < scaleX 模拟滚筒曲面，无 rotateX Z 轴冲突）
const topAtZero = computeAdaptiveDrumTransform({
  itemCenterY: 118,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 0,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(topAtZero.isFlat, true);
assert.equal(topAtZero.scaleX, 1);
assert.equal(topAtZero.scaleY, 1);

const bottomWithOverflow = computeAdaptiveDrumTransform({
  itemCenterY: 690,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 0,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(bottomWithOverflow.isFlat, false);
assert.ok(bottomWithOverflow.scaleY < bottomWithOverflow.scaleX);
assert.ok(bottomWithOverflow.scaleX < 1);
assert.ok(bottomWithOverflow.opacity < 1);

// 4. 滚到最底部 (remainBottom = 0) 时末行自动展平为 100%
const bottomAtEnd = computeAdaptiveDrumTransform({
  itemCenterY: 690,
  viewportTop: 100,
  viewportBottom: 700,
  scrollTop: 800,
  scrollHeight: 1400,
  clientHeight: 600,
  preset: EXPANDED_LIST_DRUM_PRESET,
});
assert.equal(bottomAtEnd.isFlat, true);
assert.equal(bottomAtEnd.scaleX, 1);
assert.equal(bottomAtEnd.scaleY, 1);

// 5. 收起态窄轨融合合成：峰值 1.22x，零 DOM 高度侵入
const idleCompose = composeMiniRailItemTransform({
  drum: topAtZero,
  dockWeight: 0,
  neighborPushYPx: 0,
  preset: MINI_RAIL_DOCK_DRUM_PRESET,
});
assert.equal(idleCompose.isIdleFlat, true);

const peakCompose = composeMiniRailItemTransform({
  drum: topAtZero,
  dockWeight: 1,
  neighborPushYPx: 0,
  preset: MINI_RAIL_DOCK_DRUM_PRESET,
});
assert.equal(peakCompose.isIdleFlat, false);
assert.ok(Math.abs(peakCompose.scaleX - 1.22) < 1e-6);
assert.ok(Math.abs(peakCompose.scaleY - 1.22) < 1e-6);
assert.ok(Math.abs(peakCompose.translateXPx - 1.5) < 1e-6);

// 6. 滚筒增益平滑混合：gain=0 完全展平，gain=0.5 中间插值，gain=1 保持原值
const zeroGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 0);
assert.equal(zeroGainDrum.isFlat, true);
assert.equal(zeroGainDrum.scaleX, 1);
assert.equal(zeroGainDrum.scaleY, 1);
assert.equal(zeroGainDrum.pullYPx, 0);
assert.equal(zeroGainDrum.opacity, 1);

const halfGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 0.5);
assert.equal(halfGainDrum.isFlat, false);
assert.ok(halfGainDrum.scaleX > bottomWithOverflow.scaleX && halfGainDrum.scaleX < 1);
assert.ok(halfGainDrum.scaleY > bottomWithOverflow.scaleY && halfGainDrum.scaleY < 1);
assert.ok(halfGainDrum.opacity > bottomWithOverflow.opacity && halfGainDrum.opacity < 1);

const fullGainDrum = blendAdaptiveDrumByGain(bottomWithOverflow, 1);
assert.deepEqual(fullGainDrum, bottomWithOverflow);

// 7. 源码级静态防回归断言：消除信件/联系人上下滑动边缘滚筒缩放、离屏高度跳变与悬停闪烁
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (relPath: string) =>
  fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');

const messageListSrc = readSrc('src/components/MessageList.tsx');
const tgChatListSrc = readSrc('src/tg/TelegramChatList.tsx');
const tgChatRowsSrc = readSrc('src/tg/chatlist/TelegramChatRows.tsx');
const dockHookSrc = readSrc('src/hooks/useVerticalDockDrum.tsx');
const indexCssSrc = readSrc('src/index.css');

// 7.1 MessageList 与 TelegramChatList 不再挂载 useListDrumScroll，且已清理无用滚筒 DOM 属性
assert.equal(messageListSrc.includes('useListDrumScroll'), false);
assert.equal(tgChatListSrc.includes('useListDrumScroll'), false);
assert.equal(messageListSrc.includes('data-drum-anchor'), false);
assert.equal(messageListSrc.includes('data-drum-target'), false);
assert.equal(tgChatListSrc.includes('data-drum-anchor'), false);
assert.equal(tgChatListSrc.includes('data-drum-target'), false);
assert.equal(tgChatRowsSrc.includes('data-drum-anchor'), false);
assert.equal(tgChatRowsSrc.includes('data-drum-target'), false);
// 保留窄轨程序坞所需槽位属性
assert.equal(tgChatRowsSrc.includes('data-dock-slot="1"'), true);
assert.equal(tgChatRowsSrc.includes('data-dock-item="1"'), true);

// 7.2 MessageList 信件行不再使用 transition-all，已收敛为精确属性过渡
assert.equal(messageListSrc.includes('transition-all duration-100'), false);
assert.equal(messageListSrc.includes('transition-all duration-300'), false);
assert.equal(
  messageListSrc.includes('transition-[transform,background-color,border-color,box-shadow] duration-150'),
  true
);
assert.equal(
  messageListSrc.includes('transition-[background-color,border-color,box-shadow] duration-120'),
  true
);
assert.equal(
  messageListSrc.includes('transition-[background-color,border-color,box-shadow] duration-150'),
  true
);

// 7.3 useVerticalDockDrum：窄轨取消边缘滚筒压暗缩放（采用 FLAT_DRUM_RESULT），useListDrumScroll 为空操作
assert.equal(dockHookSrc.includes('computeAdaptiveDrumTransform'), false);
assert.equal(dockHookSrc.includes('const drum = FLAT_DRUM_RESULT;'), true);
assert.equal(dockHookSrc.includes('export function useListDrumScroll('), true);
assert.equal(dockHookSrc.includes('data-drum-anchor'), false);

// 7.4 index.css：经典邮件行保持不使用 content-visibility（避免行高不一导致滚动高度漂移与入场动画中断）；
// 仅行高恒定的 /tg 普通会话行（排除置顶行）启用视口外跳过，且补齐滚动期悬停冻结与入场动画中断
assert.equal(
  /\.classic-mail-row\s*\{[^}]*content-visibility/.test(indexCssSrc),
  false
);
assert.equal(indexCssSrc.includes('contain-intrinsic-size: auto 78px'), false);
assert.equal(
  indexCssSrc.includes('.tg-pane-list-scroll .tg-sender-row-outer:not([data-pinned-outer="1"])'),
  true
);
assert.equal(
  indexCssSrc.includes('contain-intrinsic-size: auto 58px'),
  true
);
assert.equal(
  indexCssSrc.includes(
    '.pane-quiet-scrollbar[data-scrolling="1"] .classic-mail-row:not([data-classic-selected="1"]):not([data-classic-highlighted="1"]):hover'
  ),
  true
);
assert.equal(
  indexCssSrc.includes(
    '[data-classic-layout="tri-islands"] .pane-quiet-scrollbar[data-scrolling="1"] .classic-mail-row:not([data-classic-selected="1"]):not([data-classic-highlighted="1"]):hover'
  ),
  true
);
assert.equal(
  indexCssSrc.includes(
    '.classic-editorial-workbench[data-mh-palette="warm-paper"] .pane-quiet-scrollbar[data-scrolling="1"] .classic-mail-row:not([data-classic-selected="1"]):not([data-classic-highlighted="1"]):hover'
  ),
  true
);
// 邮件 ⇄ 联系人切换已改为单合成层 useLayoutEffect 纸页叠化，不再使用全行/全芯片 .classic-list-swapping 动画，避免双闪与 GPU 合成层爆炸
assert.equal(indexCssSrc.includes('.classic-list-swapping'), false);
assert.equal(indexCssSrc.includes('classicSwapRowIn'), false);
assert.equal(indexCssSrc.includes('classicSwapChipIn'), false);
assert.equal(
  indexCssSrc.includes('.classic-view-capsule[data-mode="contacts"] .classic-view-capsule-glyph.is-mail'),
  true
);
assert.equal(
  indexCssSrc.includes('.classic-view-capsule[data-mode="mail"] .classic-view-capsule-glyph.is-contacts'),
  true
);

console.log('verticalDockDrumPhysics tests passed');
