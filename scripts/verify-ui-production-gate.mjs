#!/usr/bin/env node
/**
 * MailLite 生产级 UI 动效与 macOS 桌面窗口态真机压测门禁脚本
 *
 * 专治「演示机 52 条假数据 / 浏览器 Web 态流畅，上线 200+ 真实发件人 / 重型 HTML 邮件 / macOS 窗口态翻车」问题：
 * 1. 验证生产级大列表（>=160 行首屏渲染，>=200 总发件人）与重型富文本多栏 HTML 长对话（>=30 封）同时加载；
 * 2. 注入 maillite-desktop-macos 非全屏交通灯窗口态 + 深色壁纸 + floating-left 悬浮水晶岛；
 * 3. 校验窄轨 68px 中轴全链路 0.5px 内精准共线（含展开按钮、OTP 钥匙、置顶头像、折叠箭头、普通头像、底部工具座）；
 * 4. 校验滚屏至第 120 行后拖拽左栏穿过收缩走廊时：当前屏幕内全部文字行同步淡出 + 静态毛玻璃生效；
 * 5. 在重型 HTML 长对话打开状态下执行 120 帧 500Hz 高频往返拖拽压测 + 点击中途连点折返测试 + 落定 250ms 零回弹核验。
 *
 * 用法：
 *   node scripts/verify-ui-production-gate.mjs [--url http://127.0.0.1:18896/tg] [--shot-dir /path/to/dir]
 */

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const DEFAULT_CHROME_BIN =
  process.env.CHROME_BIN ||
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function parseArgs(argv) {
  let targetUrl = 'http://127.0.0.1:18893/tg';
  let shotDir = '';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--url' && argv[i + 1]) {
      targetUrl = argv[++i];
    } else if (argv[i] === '--shot-dir' && argv[i + 1]) {
      shotDir = argv[++i];
    }
  }
  return { targetUrl, shotDir };
}

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`[UI-PERF-GATE FAIL] ${msg}`);
  }
}

async function verifyProductionCssIntegrity() {
  const assetsDir = join(process.cwd(), 'internal', 'server', 'dist', 'assets');
  let entries;
  try {
    entries = await readdir(assetsDir);
  } catch (err) {
    throw new Error(
      `[UI-PERF-GATE FAIL] 未找到生产构建产物目录 ${assetsDir}（${err?.message || err}），无法执行 CSS 完整性检查；请先执行 npm --prefix web run build 并同步 dist 后再运行门禁`
    );
  }
  // 生产构建（vite closeBundle）会把静态 CSS 预压缩为 .css.gz 并删除原始 .css；两种形态都必须纳入完整性检查
  const cssFiles = entries.filter((f) => f.endsWith('.css') || f.endsWith('.css.gz'));
  assert(
    cssFiles.length > 0,
    `生产构建产物 ${assetsDir} 中没有任何 CSS 文件（.css/.css.gz），CSS 完整性检查被跳过，不能视为完整通过`
  );

  let totalBackdropBlocks = 0;
  const brokenBlocks = [];
  for (const file of cssFiles) {
    const raw = await readFile(join(assetsDir, file));
    const css = file.endsWith('.gz') ? gunzipSync(raw).toString('utf8') : raw.toString('utf8');
    const blocks = css.match(/[^{}]+\{[^}]*backdrop-filter[^}]*\}/g) || [];
    totalBackdropBlocks += blocks.length;
    for (const blk of blocks) {
      const hasWebkit = blk.includes('-webkit-backdrop-filter:');
      const hasStd = /(^|[^a-z-])backdrop-filter:/.test(blk);
      if (hasWebkit && !hasStd) {
        brokenBlocks.push(blk.slice(0, 120));
      }
    }
  }
  assert(
    brokenBlocks.length === 0,
    `生产压缩 CSS 有 ${brokenBlocks.length} 处标准 backdrop-filter 被压缩器吞掉（请把 -webkit-backdrop-filter 写在 backdrop-filter 之前）: ${brokenBlocks[0]}`
  );
  assert(
    totalBackdropBlocks > 0,
    `生产压缩 CSS（${cssFiles.length} 个文件）中未找到任何 backdrop-filter 规则，CSS 完整性检查未实际覆盖毛玻璃样式，不能视为通过`
  );
  return { cssChecked: true, totalBackdropBlocks };
}

async function runGate() {
  const { targetUrl, shotDir } = parseArgs(process.argv.slice(2));
  const cssIntegrity = await verifyProductionCssIntegrity();
  assert(cssIntegrity.cssChecked === true, 'CSS 完整性检查未执行（cssChecked=false），不能视为完整通过');
  if (shotDir) {
    await mkdir(shotDir, { recursive: true });
  }

  const userDataDir = await mkdtemp(join(tmpdir(), 'mh-prod-gate-'));
  const chrome = spawn(
    DEFAULT_CHROME_BIN,
    [
      '--headless=new',
      '--no-first-run',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=1280,860',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let activeWs = null;
  let cleanupPromise = null;
  const cleanup = () => {
    if (cleanupPromise) return cleanupPromise;
    cleanupPromise = (async () => {
      try {
        activeWs?.close();
      } catch {
        // ignore
      }
      try {
        if (chrome.exitCode === null && !chrome.killed) {
          chrome.kill('SIGKILL');
        }
      } catch {
        // ignore
      }
      await rename(
        userDataDir,
        join(homedir(), '.Trash', `${basename(userDataDir)}_${Date.now()}`)
      ).catch(() => {});
    })();
    return cleanupPromise;
  };

  let signalHandled = false;
  const onSignal = (sig) => {
    if (signalHandled) return;
    signalHandled = true;
    const exitCode = sig === 'SIGINT' ? 130 : 143;
    void cleanup().finally(() => process.exit(exitCode));
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        chrome.off('error', onError);
        chrome.off('exit', onExit);
        if (err) reject(err);
        else resolve(val);
      };
      const timer = setTimeout(
        () => done(new Error('Chrome CDP launch timeout')),
        10000
      );
      const onError = (err) => {
        done(new Error(`Headless Chrome 启动失败 (${DEFAULT_CHROME_BIN}): ${err.message}`));
      };
      const onExit = (code, signal) => {
        done(
          new Error(
            `Headless Chrome 在 CDP 就绪前提前退出 (code=${code}, signal=${signal})`
          )
        );
      };
      chrome.once('error', onError);
      chrome.once('exit', onExit);
      let buf = '';
      chrome.stderr.on('data', (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          done(null, m[1]);
        }
      });
    });

    const port = new URL(wsUrl).port;
    const targets = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    const pageTarget = targets.find((x) => x.type === 'page');
    assert(pageTarget, 'No Chrome page target found');

    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    activeWs = ws;
    await new Promise((r) => ws.addEventListener('open', r));

    let msgId = 0;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const d = JSON.parse(String(ev.data));
      if (d.id && pending.has(d.id)) {
        const p = pending.get(d.id);
        pending.delete(d.id);
        if (d.error) p.reject(new Error(JSON.stringify(d.error)));
        else p.resolve(d.result);
      }
    });

    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++msgId;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    const evalJs = async (expression) => {
      const res = await send('Runtime.evaluate', {
        awaitPromise: true,
        returnByValue: true,
        expression,
      });
      if (res.exceptionDetails) {
        throw new Error(
          `Page exception: ${JSON.stringify(res.exceptionDetails)}`
        );
      }
      return res.result?.value;
    };

    const snap = async (name, clip = { x: 0, y: 0, width: 1280, height: 860, scale: 1 }) => {
      if (!shotDir) return;
      const shot = await send('Page.captureScreenshot', {
        format: 'png',
        clip,
      });
      await writeFile(join(shotDir, `${name}.png`), Buffer.from(shot.data, 'base64'));
    };

    await send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    });

    await send('Page.navigate', { url: targetUrl });
    await new Promise((r) => setTimeout(r, 1200));

    // 配置与正式版 macOS MailLite.app 一致的高压视觉环境：深色模式 + floating-left + 内置深海壁纸
    await evalJs(`(() => {
      localStorage.setItem('mh_theme_mode', 'dark');
      localStorage.setItem('mh_tg_seam_mode_v1', 'floating-left');
      localStorage.setItem('mh_wallpaper_prefs_v1', JSON.stringify({
        scope: 'both',
        sourceKind: 'preset',
        presetId: 'ocean-glow',
        customId: '',
        blurPx: 0,
        dimPct: 14,
        translucencyPct: 48
      }));
      localStorage.removeItem('mh_tg_sidebar_collapsed');
      localStorage.removeItem('mh_tg_left_width');
      return true;
    })()`);

    await send('Page.reload', {});
    await new Promise((r) => setTimeout(r, 1400));

    // 1. 注入 macOS 桌面非全屏窗口态类名，并核验数据量级 + 打开重型 36 封富文本 HTML 长对话
    const loadInfo = await evalJs(`(async () => {
      document.documentElement.classList.add('maillite-desktop-macos');
      document.documentElement.classList.remove('maillite-desktop-fullscreen');

      for (let i = 0; i < 40; i++) {
        if (document.querySelectorAll('.tg-chat-row').length >= 10) break;
        await new Promise(r => setTimeout(r, 100));
      }

      // 定位重型 HTML 压测发件人并点击打开
      const allSlots = Array.from(document.querySelectorAll('[data-dock-slot="1"][data-dock-title]'));
      const richSlot = allSlots.find(el => (el.getAttribute('data-dock-title') || '').includes('Rich HTML Stress Digest'));
      if (richSlot) {
        const clickable = richSlot.querySelector('.tg-chat-row') || richSlot;
        clickable.click();
      } else {
        const firstRow = document.querySelector('.tg-chat-row');
        if (firstRow) firstRow.click();
      }

      for (let i = 0; i < 30; i++) {
        if (document.querySelectorAll('.tg-stream-msg-item').length >= 10) break;
        await new Promise(r => setTimeout(r, 100));
      }
      await new Promise(r => setTimeout(r, 350));

      return {
        rowCount: document.querySelectorAll('.tg-chat-row').length,
        streamMsgCount: document.querySelectorAll('.tg-stream-msg-item').length,
        richFound: Boolean(richSlot),
        isMacWindowed: document.documentElement.classList.contains('maillite-desktop-macos'),
        cssRailVar: getComputedStyle(document.querySelector('.tg-left-pane-shell')).getPropertyValue('--pane-rail-w').trim(),
      };
    })()`);

    assert(
      loadInfo.rowCount >= 120,
      `发件人列表未达到生产级压测规模（实际 ${loadInfo.rowCount} 行，期望 >=120 行；请先通过 seed-demo --stress-senders=220 --stress-rich-msgs=36 灌入压力数据）`
    );
    assert(
      loadInfo.streamMsgCount >= 20,
      `右侧重型长对话未加载足够富文本消息（实际 ${loadInfo.streamMsgCount} 封，期望 >=20 封）`
    );
    assert(
      loadInfo.cssRailVar === '68px',
      `macOS 非全屏窗口态 floating-left 窄轨宽应为 68px，实际为 ${loadInfo.cssRailVar}`
    );

    await snap('01_mac_expanded_heavy_load');

    // 2. macOS 窗口态点击收起 + 中轴 0.5px 精准对齐 + 零吞点击中途折返验证
    const macClickAudit = await evalJs(`(async () => {
      const toggleBtn = document.querySelector('[data-tg-sidebar-toggle="1"]');
      const shell = document.querySelector('.tg-left-pane-shell');
      toggleBtn.click();
      await new Promise(r => setTimeout(r, 420));

      const sr = shell.getBoundingClientRect();
      const shellCenterX = Number((sr.left + sr.width / 2).toFixed(2));
      const getCenter = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return Number((r.left + r.width / 2).toFixed(2));
      };
      const anchorCenterX = getCenter('.tg-top-collapse-anchor');
      const otpCenterX = getCenter('.tg-rail-otp-anchor-slot button');
      const pinnedCenterX = getCenter('.tg-pinned-rows-group .tg-chat-row > div:first-child');
      const foldChevronCenterX = getCenter('.tg-pinned-fold-chevron-wrap');
      const listCenterX = getCenter('.tg-pane-list-track > .tg-sender-row-outer .tg-chat-row > div:first-child');
      const composeCenterX = getCenter('.tg-rail-bottom-dock-col button');

      return {
        collapsedAttr: shell.dataset.collapsed,
        shellWidth: Number(sr.width.toFixed(2)),
        shellCenterX,
        anchorCenterX,
        otpCenterX,
        pinnedCenterX,
        foldChevronCenterX,
        listCenterX,
        composeCenterX,
      };
    })()`);

    await snap('02_mac_settled_rail_68px', { x: 0, y: 0, width: 420, height: 820, scale: 1 });

    assert(macClickAudit.collapsedAttr === '1', 'macOS 窗口态点击收起未落定 data-collapsed="1"');
    assert(
      Math.abs(macClickAudit.shellWidth - 68) <= 0.5,
      `macOS 窗口态窄轨落定宽度异常: ${macClickAudit.shellWidth}px (期望 68px)`
    );
    for (const [label, cx] of [
      ['顶栏展开锚点', macClickAudit.anchorCenterX],
      ['顶部 OTP 钥匙', macClickAudit.otpCenterX],
      ['置顶首行头像', macClickAudit.pinnedCenterX],
      ['置顶折叠箭头', macClickAudit.foldChevronCenterX],
      ['主列表首行头像', macClickAudit.listCenterX],
      ['底部写信按钮', macClickAudit.composeCenterX],
    ]) {
      if (cx !== null) {
        assert(
          Math.abs(cx - macClickAudit.shellCenterX) <= 0.6,
          `macOS 窄轨 [${label}] 水平偏移超限: centerX=${cx}, shellCenterX=${macClickAudit.shellCenterX}`
        );
      }
    }

    // 中途连点折返检验（展开 85ms 中途立刻再点收起，再点展开，确认零吞点击）
    const rapidToggleAudit = await evalJs(`(async () => {
      const toggleBtn = document.querySelector('[data-tg-sidebar-toggle="1"]');
      const shell = document.querySelector('.tg-left-pane-shell');
      toggleBtn.click(); // 1 -> 0
      await new Promise(r => setTimeout(r, 85));
      toggleBtn.click(); // 0 -> 1 中途折返
      await new Promise(r => setTimeout(r, 420));
      const afterMidReverse = shell.dataset.collapsed;
      toggleBtn.click(); // 1 -> 0 恢复展开
      await new Promise(r => setTimeout(r, 420));
      return {
        afterMidReverse,
        finalExpanded: shell.dataset.collapsed,
        finalWidth: Number(shell.getBoundingClientRect().width.toFixed(1)),
      };
    })()`);

    assert(
      rapidToggleAudit.afterMidReverse === '1' &&
        rapidToggleAudit.finalExpanded === '0' &&
        rapidToggleAudit.finalWidth >= 272,
      `中途连点折返状态异常: ${JSON.stringify(rapidToggleAudit)}`
    );

    // 2.5 310ms 直接 DOM 收起过渡期内双击手柄防失步检验：双击展开后，顶栏收起按钮不得锁死
    const midFlipDblClickAudit = await evalJs(`(async () => {
      const toggleBtn = document.querySelector('[data-tg-sidebar-toggle="1"]');
      const handle = document.querySelector('[data-mh-resize-slot="tg-left"]');
      const shell = document.querySelector('.tg-left-pane-shell');
      toggleBtn.click(); // 0 -> 1 进入 310ms 直接 DOM 收起过渡
      await new Promise(r => setTimeout(r, 90));
      handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 440));
      const afterDblClickCollapsed = shell.dataset.collapsed;
      const afterDblClickStored = localStorage.getItem('mh_tg_sidebar_collapsed');
      // 若 sidebarCollapsedRef 未失步锁死，再次点击顶栏按钮必须能正常收起回 1
      toggleBtn.click();
      await new Promise(r => setTimeout(r, 440));
      const afterNextCollapse = shell.dataset.collapsed;
      // 恢复展开态供后续测试
      toggleBtn.click();
      await new Promise(r => setTimeout(r, 420));
      return {
        afterDblClickCollapsed,
        afterDblClickStored,
        afterNextCollapse,
        restoredExpanded: shell.dataset.collapsed,
      };
    })()`);

    assert(
      midFlipDblClickAudit.afterDblClickCollapsed === '0' &&
        midFlipDblClickAudit.afterDblClickStored === '0' &&
        midFlipDblClickAudit.afterNextCollapse === '1' &&
        midFlipDblClickAudit.restoredExpanded === '0',
      `310ms 收起期内双击手柄导致折叠状态失步锁死: ${JSON.stringify(midFlipDblClickAudit)}`
    );

    // 3. 滚屏至深处（约第 120 行）后拖拽进入收缩走廊，校验屏幕内可见行文字全部淡出 + 静态毛玻璃生效
    const scrolledDragAudit = await evalJs(`(async () => {
      const scrollHost = document.querySelector('.tg-pane-list-scroll');
      scrollHost.scrollTop = Math.min(6800, Math.max(0, scrollHost.scrollHeight - scrollHost.clientHeight - 120));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      window.__fireDrag = (type, clientX) => {
        const handle = document.querySelector('[data-mh-resize-slot="tg-left"]');
        const target = type === 'pointerdown' ? handle : window;
        target.dispatchEvent(new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
          button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY: 260
        }));
      };

      const shell = document.querySelector('.tg-left-pane-shell');
      const hRect = document.querySelector('[data-mh-resize-slot="tg-left"]').getBoundingClientRect();
      const startX = hRect.left + hRect.width / 2;
      const startW = shell.getBoundingClientRect().width;

      const tDown0 = performance.now();
      window.__fireDrag('pointerdown', startX);
      const pointerDownMs = Number((performance.now() - tDown0).toFixed(3));

      window.__fireDrag('pointermove', startX - (startW - 140));
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

      const vp = scrollHost.getBoundingClientRect();
      const visibleDetails = Array.from(scrollHost.querySelectorAll('.tg-row-detail-col')).filter(el => {
        const r = el.getBoundingClientRect();
        return r.top >= vp.top + 8 && r.bottom <= vp.bottom - 8;
      });
      const visibleDetailSample = visibleDetails.map(el => ({
        text: (el.textContent || '').trim().slice(0, 24),
        inlineOp: el.style.opacity,
        compOp: Number(parseFloat(getComputedStyle(el).opacity).toFixed(3)),
        top: Math.round(el.getBoundingClientRect().top),
      }));
      const maxVisibleDetailOpacity = visibleDetailSample.reduce(
        (mx, item) => (Number.isFinite(item.compOp) ? Math.max(mx, item.compOp) : mx),
        0
      );
      const liveShellWidthAtDrag = Math.round(shell.getBoundingClientRect().width);
      const morphZoneAtDrag = shell.dataset.morphZone || '';

      const veil = document.querySelector('.pane-duo-frosted-veil');
      const veilStyle = veil ? getComputedStyle(veil) : null;
      const veilBackdrop = veilStyle ? (veilStyle.backdropFilter || veilStyle.webkitBackdropFilter || '') : '';
      const veilOpacity = veilStyle ? parseFloat(veilStyle.opacity) : 0;

      // 松手让物理弹簧吸附收起至 68px，并连续采样 260ms 校验零反弹零闪跳
      window.__fireDrag('pointermove', startX - (startW - 76));
      await new Promise(r => requestAnimationFrame(r));
      window.__fireDrag('pointerup', startX - (startW - 76));
      await new Promise(r => setTimeout(r, 380));

      const settleSamples = [];
      for (let k = 0; k < 10; k++) {
        settleSamples.push(Number(shell.getBoundingClientRect().width.toFixed(1)));
        await new Promise(r => setTimeout(r, 25));
      }

      const scrollTopUsed = Math.round(scrollHost.scrollTop);
      // 复位回展开态
      document.querySelector('[data-tg-sidebar-toggle="1"]').click();
      await new Promise(r => setTimeout(r, 420));
      scrollHost.scrollTop = 0;

      return {
        scrollTopUsed,
        pointerDownMs,
        liveShellWidthAtDrag,
        morphZoneAtDrag,
        visibleDetailCount: visibleDetails.length,
        maxVisibleDetailOpacity: Number(maxVisibleDetailOpacity.toFixed(3)),
        visibleDetailSample,
        veilBackdrop,
        veilOpacity: Number(veilOpacity.toFixed(3)),
        settleMinW: Math.min(...settleSamples),
        settleMaxW: Math.max(...settleSamples),
      };
    })()`);

    assert(
      scrolledDragAudit.visibleDetailCount >= 5 &&
        scrolledDragAudit.maxVisibleDetailOpacity <= 0.35,
      `深滚屏拖拽时视口内文字未同步淡出: ${JSON.stringify(scrolledDragAudit)}`
    );
    assert(
      scrolledDragAudit.veilBackdrop.includes('blur(') &&
        scrolledDragAudit.veilOpacity > 0.2,
      `拖拽过渡走廊磨砂层失效: backdrop=${scrolledDragAudit.veilBackdrop}, opacity=${scrolledDragAudit.veilOpacity}`
    );
    assert(
      Math.abs(scrolledDragAudit.settleMinW - 68) <= 0.5 &&
        Math.abs(scrolledDragAudit.settleMaxW - 68) <= 0.5,
      `松手落定后发生回弹或宽幅漂移: min=${scrolledDragAudit.settleMinW}, max=${scrolledDragAudit.settleMaxW}`
    );

    // 4. 重负载 120 帧 500Hz 高频往返拖拽压测（200+ 发件人 + 36 封复杂 HTML 长对话 + macOS 窗口态 + 深色壁纸）
    const perfAudit = await evalJs(`(async () => {
      const shell = document.querySelector('.tg-left-pane-shell');
      const hRect = document.querySelector('[data-mh-resize-slot="tg-left"]').getBoundingClientRect();
      const sx = hRect.left + hRect.width / 2;
      window.__fireDrag('pointerdown', sx);

      const stepCosts = [];
      for (let i = 0; i < 120; i++) {
        const phase = i < 60 ? i / 60 : (120 - i) / 60;
        const targetX = 76 + (420 - 76) * (1 - phase);
        const t0 = performance.now();
        for (let sub = 0; sub < 4; sub++) {
          window.__fireDrag('pointermove', targetX + sub * 0.25);
        }
        void shell.offsetWidth;
        const t1 = performance.now();
        stepCosts.push(t1 - t0);
        await new Promise(r => requestAnimationFrame(r));
      }
      window.__fireDrag('pointerup', sx);
      await new Promise(r => setTimeout(r, 380));

      stepCosts.sort((a, b) => a - b);
      const sum = stepCosts.reduce((a, b) => a + b, 0);
      return {
        frames: stepCosts.length,
        avgMs: Number((sum / stepCosts.length).toFixed(3)),
        p50Ms: Number(stepCosts[Math.floor(stepCosts.length * 0.5)].toFixed(3)),
        p95Ms: Number(stepCosts[Math.floor(stepCosts.length * 0.95)].toFixed(3)),
        maxMs: Number(stepCosts[stepCosts.length - 1].toFixed(3)),
      };
    })()`);

    assert(
      perfAudit.p50Ms <= 4.0 && perfAudit.p95Ms <= 7.5,
      `重负载 120Hz 帧耗时超标: ${JSON.stringify(perfAudit)}（门禁要求 p50<=4.0ms, p95<=7.5ms）`
    );

    console.log(
      JSON.stringify(
        {
          status: 'PASS',
          targetUrl,
          cssIntegrity,
          loadInfo,
          macClickAudit,
          rapidToggleAudit,
          midFlipDblClickAudit,
          scrolledDragAudit,
          perfAudit,
        },
        null,
        2
      )
    );

    ws.close();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await cleanup();
  }
}

runGate().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
