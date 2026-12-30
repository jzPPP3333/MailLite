import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');

const providerBadgeSrc = await readFile(
  path.join(webRoot, 'src/components/ProviderBadge.tsx'),
  'utf8'
);
const sidebarSrc = await readFile(
  path.join(webRoot, 'src/components/Sidebar.tsx'),
  'utf8'
);
const cssSrc = await readFile(path.join(webRoot, 'src/index.css'), 'utf8');

// 1. AccountStatusDot 的全部 4 个返回分支：空 <span> 必须显式成块/弹性，避免宽高坍缩为 0x0
const dotStart = providerBadgeSrc.indexOf('export const AccountStatusDot');
assert.ok(dotStart >= 0, 'ProviderBadge.tsx 应导出 AccountStatusDot');
const dotSrc = providerBadgeSrc.slice(dotStart);

const sizedDotSpans = [
  ...dotSrc.matchAll(/<span\b[^>]*className="([^"]*\bw-1\.5\b[^"]*\bh-1\.5\b[^"]*)"[^>]*\/?>/g),
];
assert.ok(
  sizedDotSpans.length >= 4,
  `AccountStatusDot 应至少包含 4 个 6px 状态圆点 <span>，实际 ${sizedDotSpans.length}`
);
for (const [, className] of sizedDotSpans) {
  const tokens = className.split(/\s+/).filter(Boolean);
  assert.ok(
    tokens.includes('block') ||
      tokens.includes('inline-block') ||
      tokens.includes('inline-flex') ||
      tokens.includes('flex'),
    `AccountStatusDot 的尺寸 <span> 必须包含 block/inline-block/inline-flex/flex，实际 className: ${className}`
  );
}
assert.match(
  dotSrc,
  /animate-ping[\s\S]*relative block w-1\.5 h-1\.5 rounded-full/,
  'syncing 态应采用双层脉冲（外层 animate-ping + 内层实心圆点），避免闪烁消失'
);

// 2. Sidebar.tsx 中全部 3 处 <AccountStatusDot> 的外层定位容器：
//    必须带 classic-account-status-ring 及 flex 居中布局
const dotUsages = [...sidebarSrc.matchAll(/<AccountStatusDot\b/g)];
assert.equal(dotUsages.length, 3, 'Sidebar.tsx 应恰好有 3 处 AccountStatusDot 渲染');

const ringContainers = [
  ...sidebarSrc.matchAll(
    /<span\s+className="([^"]*\babsolute\b[^"]*)"[^>]*>(?:(?!<\/span>)[\s\S])*?<AccountStatusDot\b/g
  ),
];
assert.equal(
  ringContainers.length,
  3,
  'Sidebar.tsx 中 3 处 AccountStatusDot 外层绝对定位 <span> 均应被识别'
);

for (const [, className] of ringContainers) {
  const tokens = className.split(/\s+/).filter(Boolean);
  for (const required of [
    'classic-account-status-ring',
    'flex',
    'items-center',
    'justify-center',
    '-bottom-0.5',
    'rounded-full',
  ]) {
    assert.ok(
      tokens.includes(required),
      `状态圆点外层容器缺少 ${required}，实际 className: ${className}`
    );
  }
  assert.ok(
    tokens.includes('-right-0.5') || tokens.includes('-left-0.5'),
    `状态圆点外层容器应包含水平锚点 -right-0.5 或 -left-0.5，实际 className: ${className}`
  );
}

// 3. index.css 中浅色与深色壁纸下的 .classic-account-status-ring 覆盖规则
const lightRingRule = cssSrc.match(
  /html\[data-mh-wallpaper="both"\]\s+\.classic-account-status-ring\s*\{([^}]*)\}/
);
assert.ok(lightRingRule, 'index.css 应存在浅色壁纸下的 .classic-account-status-ring 规则');
assert.match(
  lightRingRule[1],
  /background-color:\s*rgba\(/,
  '浅色壁纸下 .classic-account-status-ring 应使用半透明底色'
);

const darkRingRule = cssSrc.match(
  /html\.dark\[data-mh-wallpaper="both"\]\s+\.classic-account-status-ring\s*\{([^}]*)\}/
);
assert.ok(darkRingRule, 'index.css 应存在深色壁纸下的 .classic-account-status-ring 规则');
assert.match(
  darkRingRule[1],
  /background-color:\s*rgba\(/,
  '深色壁纸下 .classic-account-status-ring 应使用半透明底色'
);

console.log('accountStatusDot tests passed');
