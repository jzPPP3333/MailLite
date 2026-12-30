import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAccountRailMonogram,
  resolveAccountRailIdentity,
  resolveAccountRailShortLabel,
  resolveAccountRailTone,
  type RailAccountLike,
} from '../src/utils/accountRailIdentity.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');

// 1. 多个同服务商 Gmail 分配彼此不同的稳定柔和配色
{
  const accounts: RailAccountLike[] = [
    { id: 1, email: 'work@gmail.com', display_name: '工作主号', provider: 'gmail' },
    { id: 2, email: 'alex@gmail.com', display_name: '个人生活', provider: 'gmail' },
    { id: 3, email: 'billing@gmail.com', display_name: '账单收据', provider: 'gmail' },
    { id: 4, email: 'dev@gmail.com', display_name: '测试号', provider: 'gmail' },
  ];

  const indices = accounts.map((acc) => resolveAccountRailTone(acc, accounts).paletteIndex);
  assert.equal(new Set(indices).size, 4, '4 个同商 Gmail 应分配 4 种不同色板索引');
  assert.ok(
    indices.every((i) => i >= 0 && i < 8),
    `色板索引应在 0..7 之间，实际: ${indices.join(',')}`
  );
}

// 2. 优先使用合法的自定义 accent_color 并展开 3 位 HEX
{
  const acc: RailAccountLike = {
    id: 10,
    email: 'vip@gmail.com',
    display_name: '主力',
    accent_color: '#f5a',
  };
  const tone = resolveAccountRailTone(acc, [acc]);
  assert.equal(tone.customHex, '#ff55aa');
  assert.equal(tone.paletteIndex, -1);
}

// 3. 中文备注取首字，英文分隔/驼峰取双字母缩写，中英混排词取规范英文双字母
assert.equal(buildAccountRailMonogram('工作主号'), '工');
assert.equal(buildAccountRailMonogram('Apple 开发者'), 'AP');
assert.equal(buildAccountRailMonogram('work.alex'), 'WA');
assert.equal(buildAccountRailMonogram('dev-ops'), 'DO');
assert.equal(buildAccountRailMonogram('JohnDoe'), 'JD');
assert.equal(buildAccountRailMonogram('billing'), 'BI');

// 4. 多个纯数字 QQ 号前两位撞车时自动取末两位消歧
{
  const accounts: RailAccountLike[] = [
    { id: 1, email: '10248811@qq.com', display_name: '', provider: 'qq' },
    { id: 2, email: '10249922@qq.com', display_name: '', provider: 'qq' },
  ];
  assert.equal(resolveAccountRailIdentity(accounts[0], accounts).monogram, '11');
  assert.equal(resolveAccountRailIdentity(accounts[1], accounts).monogram, '22');
}

// 5. 不同服务商同前缀保留简洁前缀，同服务商/自定义域同前缀补域名首段消歧
{
  const crossProvider: RailAccountLike[] = [
    { id: 1, email: 'alex@gmail.com', display_name: '', provider: 'gmail' },
    { id: 2, email: 'alex@outlook.com', display_name: '', provider: 'outlook' },
  ];
  assert.equal(resolveAccountRailShortLabel(crossProvider[0], crossProvider), 'alex');
  assert.equal(resolveAccountRailShortLabel(crossProvider[1], crossProvider), 'alex');

  const sameCustomProvider: RailAccountLike[] = [
    { id: 3, email: 'ops@alpha.io', display_name: '', provider: 'custom' },
    { id: 4, email: 'ops@beta.io', display_name: '', provider: 'custom' },
  ];
  assert.equal(resolveAccountRailShortLabel(sameCustomProvider[0], sameCustomProvider), 'ops·alpha');
  assert.equal(resolveAccountRailShortLabel(sameCustomProvider[1], sameCustomProvider), 'ops·beta');

  // 同服务商同前缀且域名首段也撞车时（如 acme.com 与 acme.io），保留完整域名消歧
  const sameDomainLeadPeers: RailAccountLike[] = [
    { id: 5, email: 'ops@acme.com', display_name: '', provider: 'custom' },
    { id: 6, email: 'ops@acme.io', display_name: '', provider: 'custom' },
  ];
  assert.equal(
    resolveAccountRailShortLabel(sameDomainLeadPeers[0], sameDomainLeadPeers),
    'ops·acme.com'
  );
  assert.equal(
    resolveAccountRailShortLabel(sameDomainLeadPeers[1], sameDomainLeadPeers),
    'ops·acme.io'
  );
}

// 6. Sidebar.tsx 与 index.css 回归守卫：整轨统一滚动、文件夹压零、方案 A 短标
{
  const sidebarSrc = await readFile(path.join(webRoot, 'src/components/Sidebar.tsx'), 'utf8');
  const cssSrc = await readFile(path.join(webRoot, 'src/index.css'), 'utf8');

  assert.match(
    sidebarSrc,
    /classic-sidebar-scroll-body[\s\S]*classic-nav-section[\s\S]*classic-smart-nav-wrap[\s\S]*classic-accounts-rail-stage[\s\S]*classic-rail-bottom-dock-grid/,
    'Sidebar.tsx 应将写信区、智能信箱、窄轨邮箱与底部工具座纳入统一滚动容器 classic-sidebar-scroll-body'
  );
  assert.match(
    sidebarSrc,
    /resolveAccountRailIdentity\(acc,\s*accounts\)/,
    'Sidebar.tsx 窄轨邮箱应使用 resolveAccountRailIdentity 生成方章缩写与短标'
  );
  assert.match(
    cssSrc,
    /\.classic-sidebar-shell\[data-collapsed="1"\]:not\(\[data-morph-scrub="1"\]\)\s+\.classic-rail-fold-grid\s*\{[^}]*grid-template-rows:\s*0fr/,
    'index.css 应在收起态通过 CSS Grid 0fr 平滑折叠 .classic-rail-fold-grid，避免出现空洞或末尾跳变'
  );
  assert.doesNotMatch(
    sidebarSrc,
    /\{!isRail\s*&&\s*\(\s*<div[^>]*data-sidebar-actions-group="1"/,
    '行动分组不应在 isRail 切换时通过条件卸载造成动画末尾二次跳变'
  );
  assert.match(
    cssSrc,
    /\.classic-sidebar-shell\[data-collapsed="1"\]:not\(\[data-morph-scrub="1"\]\)\s+\.classic-accounts-rail-stage\s*\{[^}]*position:\s*relative/,
    'index.css 应在收起态让 .classic-accounts-rail-stage 回归文档流随整轨一起滚动'
  );
}

console.log('accountRailIdentity tests passed');
