import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cssPath = path.resolve(__dirname, '../src/index.css');
const css = fs.readFileSync(cssPath, 'utf8');

function extractBlock(selectorRegex: RegExp, label: string): string {
  const m = css.match(selectorRegex);
  assert.ok(m, `Expected CSS block for ${label}`);
  return m[0];
}

function parsePxProp(block: string, prop: string, label: string): number {
  const re = new RegExp(`${prop}\\s*:\\s*(\\d+(?:\\.\\d+)?)px`);
  const m = block.match(re);
  assert.ok(m, `Expected ${prop} in ${label}`);
  return Number(m[1]);
}

// 1. TeleMail 开合过渡与折叠态必须通过 --tg-topbar-inset-x 动态扣除顶栏左右内边距与边框，禁止写死 26px
const topCollapsibleBlock = extractBlock(
  /html\[data-mh-pane-animating="1"\]\[data-mh-pane-side="left"\]\s+\.tg-top-collapsible-row[\s\S]*?\{[\s\S]*?\}/,
  '.tg-top-collapsible-row transition min-width'
);
assert.match(
  topCollapsibleBlock,
  /var\(--tg-topbar-inset-x,\s*26px\)/,
  '.tg-top-collapsible-row must subtract var(--tg-topbar-inset-x, 26px) so macOS traffic-light padding never causes right-side buttons to jump'
);

// 2. macOS 桌面非全屏窗口态各外观模式的 --tg-topbar-inset-x 必须严格等于 padding-left + padding-right(12) + border-x
const macDefaultTopbar = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.desktop-tg-topbar\s*\{[\s\S]*?\}/,
  'macOS default .desktop-tg-topbar'
);
const macDefaultShell = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.tg-left-pane-shell\s*\{[\s\S]*?\}/,
  'macOS default .tg-left-pane-shell'
);
assert.equal(
  parsePxProp(macDefaultShell, '--tg-topbar-inset-x', 'macOS default shell'),
  parsePxProp(macDefaultTopbar, 'padding-left', 'macOS default topbar') + 12 + 1,
  'classic/atmospheric macOS --tg-topbar-inset-x must equal padding-left + 12 + 1'
);

const macFloatingTopbar = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.tg-workbench-shell\[data-tg-seam="floating-left"\]\s+\.desktop-tg-topbar\s*\{[\s\S]*?\}/,
  'macOS floating-left .desktop-tg-topbar'
);
const macFloatingShell = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.tg-workbench-shell\[data-tg-seam="floating-left"\]\s+\.tg-left-pane-shell\s*\{[\s\S]*?\}/,
  'macOS floating-left .tg-left-pane-shell'
);
assert.equal(
  parsePxProp(macFloatingShell, '--tg-topbar-inset-x', 'macOS floating-left shell'),
  parsePxProp(macFloatingTopbar, 'padding-left', 'macOS floating-left topbar') + 12 + 2,
  'floating-left macOS --tg-topbar-inset-x must equal padding-left + 12 + 2'
);

const macTwinTopbar = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.tg-workbench-shell\[data-tg-seam="twin-islands"\]\s+\.desktop-tg-topbar\s*\{[\s\S]*?\}/,
  'macOS twin-islands .desktop-tg-topbar'
);
const macTwinShell = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.tg-workbench-shell\[data-tg-seam="twin-islands"\]\s+\.tg-left-pane-shell\s*\{[\s\S]*?\}/,
  'macOS twin-islands .tg-left-pane-shell'
);
assert.equal(
  parsePxProp(macTwinShell, '--tg-topbar-inset-x', 'macOS twin-islands shell'),
  parsePxProp(macTwinTopbar, 'padding-left', 'macOS twin-islands topbar') + 12 + 2,
  'twin-islands macOS --tg-topbar-inset-x must equal padding-left + 12 + 2'
);

// 3. 经典三栏模式在拖拽走廊 (data-morph-zone="1") 同样保持 macOS 与 Web 锁宽同步，且区分悬浮信纸 (80px) 与经典三岛 (74px) 交通灯左距
assert.match(
  css,
  /\.classic-sidebar-shell\[data-morph-zone="1"\]\s+\.classic-top-collapsible-row/,
  'classic topbar must lock min-width in data-morph-zone="1"'
);
assert.match(
  css,
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.classic-sidebar-shell\[data-morph-zone="1"\]\s+\.classic-top-collapsible-row/,
  'classic macOS topbar must lock min-width in data-morph-zone="1"'
);

const classicPaperTopbar = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.desktop-classic-sidebar-topbar\s*\{[\s\S]*?\}/,
  'macOS floating-paper .desktop-classic-sidebar-topbar'
);
assert.equal(
  parsePxProp(classicPaperTopbar, 'padding-left', 'macOS floating-paper classic topbar'),
  80,
  'floating-paper macOS classic topbar must leave 80px (16 + 52 + 12px gap) for traffic lights'
);

const classicTriTopbar = extractBlock(
  /html\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\[data-classic-layout="tri-islands"\]\s+\.desktop-classic-sidebar-topbar\s*\{[\s\S]*?\}/,
  'macOS tri-islands .desktop-classic-sidebar-topbar'
);
assert.equal(
  parsePxProp(classicTriTopbar, 'padding-left', 'macOS tri-islands classic topbar'),
  74,
  'tri-islands macOS classic topbar must keep 74px (12 + 52 + 10px gap) inside the 10px outer gutter'
);

assert.match(
  css,
  /html\.maillite-route-classic\[data-mh-classic-layout="tri-islands"\]\.maillite-desktop-macos:not\(\.maillite-desktop-fullscreen\)\s+\.desktop-modal-topbar/,
  'Only tri-islands classic layout should offset modal topbar by extra 10px'
);

console.log('macTopbarInset tests passed');
