import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const providerBadgeSrc = readFileSync(
  fileURLToPath(new URL('../src/components/ProviderBadge.tsx', import.meta.url)),
  'utf8'
);
const sidebarSrc = readFileSync(
  fileURLToPath(new URL('../src/components/Sidebar.tsx', import.meta.url)),
  'utf8'
);
const indexCssSrc = readFileSync(
  fileURLToPath(new URL('../src/index.css', import.meta.url)),
  'utf8'
);

// 1. AccountStatusDot 必须显式具备块级/弹性布局类，防止在非 flex 容器中坍缩成 0x0 只剩描边黑壳
const dotSectionIdx = providerBadgeSrc.indexOf('export const AccountStatusDot');
assert.ok(dotSectionIdx > 0, '应存在 AccountStatusDot 组件定义');
const dotSection = providerBadgeSrc.slice(dotSectionIdx);

const dotSpans = [...dotSection.matchAll(/className="([^"]*w-1\.5 h-1\.5[^"]*)"/g)];
assert.ok(dotSpans.length >= 4, 'AccountStatusDot 应覆盖 listening/syncing/error/default 四种状态');
for (const match of dotSpans) {
  const cls = match[1];
  assert.match(
    cls,
    /\b(block|inline-block|inline-flex|flex)\b/,
    `AccountStatusDot 尺寸节点缺少块级/弹性 display 类，将在非 flex 容器坍缩为 0x0: ${cls}`
  );
}

// 2. Sidebar 中全部 AccountStatusDot 外层描边容器必须具备 flex 居中与壁纸适配类名
const ringMatches = [...sidebarSrc.matchAll(/className="([^"]*classic-account-status-ring[^"]*)"/g)];
assert.equal(ringMatches.length, 3, 'Sidebar 网格/列表/窄栏 3 处账号状态描边容器均应挂载 classic-account-status-ring');
for (const match of ringMatches) {
  const cls = match[1];
  assert.match(cls, /\bflex\b/, `描边容器应启用 flex 防止基线漂移: ${cls}`);
  assert.match(cls, /\bitems-center\b/, `描边容器应垂直居中: ${cls}`);
  assert.match(cls, /\bjustify-center\b/, `描边容器应水平居中: ${cls}`);
}

// 3. 壁纸模式下应覆盖纯色描边底，防止半透明侧栏出现硬黑圈
assert.match(
  indexCssSrc,
  /html\[data-mh-wallpaper="both"\]\s+\.classic-account-status-ring/,
  '亮色壁纸模式应定义 .classic-account-status-ring 适配规则'
);
assert.match(
  indexCssSrc,
  /html\.dark\[data-mh-wallpaper="both"\]\s+\.classic-account-status-ring/,
  '暗色壁纸模式应定义 .classic-account-status-ring 适配规则'
);

console.log('accountStatusDot tests passed');
