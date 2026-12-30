import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filterSettingsSearch } from '../src/components/settings/settingsCatalog.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');

// 1. 纯 Web / Linux / Docker 环境不暴露无锚点 DOM 的桌面项与本机弹窗项
{
  const linuxWebDesktop = filterSettingsSearch('托盘', {
    isHost: false,
    hasDesktopAutostart: false,
    hasDesktopNotify: false,
  });
  assert.equal(
    linuxWebDesktop.some((e) => e.id === 'desktop-host'),
    false,
    '非宿主且无 LaunchAgent 的环境不应展示 desktop-host 搜索项'
  );

  const linuxWebRemote = filterSettingsSearch('NAS', {
    isHost: false,
    hasDesktopAutostart: false,
    hasDesktopNotify: false,
  });
  assert.equal(
    linuxWebRemote.some((e) => e.id === 'remote-server'),
    false,
    '非桌面宿主环境不应展示 remote-server 搜索项'
  );

  const linuxWebNotify = filterSettingsSearch('弹窗', {
    isHost: false,
    hasDesktopAutostart: false,
    hasDesktopNotify: false,
  });
  assert.equal(
    linuxWebNotify.some((e) => e.id === 'desktop-notify'),
    false,
    '非宿主非 macOS 环境不应展示 desktop-notify 搜索项'
  );
}

// 2. macOS 本地 Web 与桌面宿主按实际能力露出对应锚点
{
  const macWebAutostart = filterSettingsSearch('自启', {
    isHost: false,
    hasDesktopAutostart: true,
    hasDesktopNotify: true,
  });
  assert.equal(
    macWebAutostart.some((e) => e.id === 'desktop-host'),
    true,
    '支持 LaunchAgent 的本机 macOS Web 应保留 desktop-host 搜索项'
  );

  const hostHits = filterSettingsSearch('远程', { isHost: true });
  assert.equal(
    hostHits.some((e) => e.id === 'remote-server'),
    true,
    '桌面宿主应展示 remote-server 搜索项'
  );
}

// 3. 日历订阅与 Cloudflare 入站桥接已收录并可检索
{
  const calHits = filterSettingsSearch('日历 ics', false);
  assert.equal(
    calHits.some(
      (e) =>
        e.id === 'calendar-inbound' &&
        e.anchorId === 'settings-security-integrations'
    ),
    true,
    '搜索「日历 ics」应命中 calendar-inbound 并指向 settings-security-integrations'
  );

  const cfHits = filterSettingsSearch('cloudflare', false);
  assert.equal(
    cfHits.some((e) => e.id === 'calendar-inbound'),
    true,
    '搜索 cloudflare 应命中 calendar-inbound'
  );
}

// 4. SecurityAndApiSection 控件统一性与高亮联动守卫
{
  const secSrc = await readFile(
    path.join(webRoot, 'src/components/settings/SecurityAndApiSection.tsx'),
    'utf8'
  );
  assert.match(
    secSrc,
    /id="settings-security-integrations"\s+highlighted=\{highlightedAnchor === 'settings-security-integrations'\}/,
    '日历订阅与入站桥接分组应接入 highlightedAnchor 搜索高亮'
  );
  assert.match(
    secSrc,
    /data-settings-cf-inbound="1"[\s\S]*?<SettingsToggle\b[\s\S]*?cf_inbound_enabled/,
    'Cloudflare 入站开关应使用统一 SettingsToggle 而非原生 checkbox'
  );
  assert.doesNotMatch(
    secSrc,
    /请点击设置窗口底部「保存」/,
    '提示语应统一为「保存更改」'
  );
}

// 5. MessageList 手风琴子目录防抖与切账号清空残影回归守卫
{
  const listSrc = await readFile(
    path.join(webRoot, 'src/components/MessageList.tsx'),
    'utf8'
  );
  assert.match(
    listSrc,
    /const subMailScopeKey = `\$\{selectedAccountId\}\|\$\{subMailEffectiveFilter\}\|\$\{debouncedSubMailSearch\}`/,
    '手风琴子目录 subMailScopeKey 应使用防抖后的 debouncedSubMailSearch'
  );
  assert.match(
    listSrc,
    /const staleScopeReset =\s*opts\.reset && existing\.scopeKey !== subMailScopeKey;/,
    '跨作用域重置请求失败时应清理旧子邮件，避免滞留上一邮箱数据'
  );
}

console.log('settingsCatalog tests passed');
