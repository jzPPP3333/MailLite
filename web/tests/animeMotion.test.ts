import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JSAnimation, WAAPIAnimation } from 'animejs';
import {
  ANIME_SPRINGS,
  buildWorkbenchFallbackPlan,
  buildWorkbenchIrisPlan,
  canRunBrowserAnimation,
  prefersReducedMotion,
  resetRapidRepeatChannelForTest,
  resolveWorkbenchDirection,
  runChatHeaderSwitchAnimation,
  runChatRoomSwitchAnimation,
  runModalEnterAnimation,
  runModalExitAnimation,
  runPaperRevealAnimation,
  safeRevertAnimations,
  shouldSkipRapidRepeatAnimation,
} from '../src/utils/animeMotion.ts';
import {
  clearWarmWorkbenchCache,
  invalidateWarmMessagesAndThreads,
  readWarmDefaultMessages,
  readWarmDefaultTGThreads,
  readWarmOverview,
  readWarmPresets,
  writeWarmDefaultMessages,
  writeWarmDefaultTGThreads,
  writeWarmOverview,
  writeWarmPresets,
} from '../src/utils/workbenchWarmCache.ts';

await (async () => {
  // 1. Node 纯逻辑环境下安全无副作用降级
  assert.equal(canRunBrowserAnimation(), false);
  assert.equal(prefersReducedMotion(), false);

  const enterHandle = runModalEnterAnimation({ backdropEl: null, panelEl: null });
  enterHandle.cancel();

  let exitCalled = false;
  const exitHandle = runModalExitAnimation({
    backdropEl: null,
    panelEl: null,
    onComplete: () => {
      exitCalled = true;
    },
  });
  assert.equal(exitCalled, true);
  exitHandle.cancel();

  // 2. Anime.js 5.1 物理弹簧预设可正常求解（0 -> 1 收敛）
  const modalSpring = ANIME_SPRINGS.modalEnter();
  const pillSpring = ANIME_SPRINGS.pillSlide();
  assert.equal(typeof modalSpring.solve, 'function');
  assert.equal(modalSpring.solve(0), 0);
  assert.ok(pillSpring.settlingDuration > 0);

  // 3. 高频键盘连按门控：145ms 内连续触发自动跳过位移动画，停顿后恢复动画
  resetRapidRepeatChannelForTest();
  assert.equal(shouldSkipRapidRepeatAnimation('mail-jk', 145, 1000), false);
  assert.equal(shouldSkipRapidRepeatAnimation('mail-jk', 145, 1080), true);
  assert.equal(shouldSkipRapidRepeatAnimation('mail-jk', 145, 1140), true);
  assert.equal(shouldSkipRapidRepeatAnimation('mail-jk', 145, 1320), false);

  // 独立通道互不干扰
  assert.equal(shouldSkipRapidRepeatAnimation('settings-tab', 145, 1330), false);

  // 4. prefers-reduced-motion 媒体查询感知与快速连按/降级分支内联样式归零
  (globalThis as Record<string, unknown>).window = {
    matchMedia: (q: string) => ({
      matches: q.includes('prefers-reduced-motion'),
    }),
  };
  assert.equal(prefersReducedMotion(), true);

  (globalThis as Record<string, unknown>).document = {};
  (globalThis as Record<string, unknown>).HTMLElement = class {};
  const fakePaperEl = {
    style: {
      opacity: '0.42',
      transform: 'translate3d(0, 5px, 0)',
    },
  } as unknown as HTMLElement;
  runPaperRevealAnimation(fakePaperEl, 'mail-jk');
  assert.equal(fakePaperEl.style.opacity, '');
  assert.equal(fakePaperEl.style.transform, '');

  fakePaperEl.style.opacity = '0.3';
  fakePaperEl.style.transform = 'translate3d(0, 7px, 0)';
  runChatRoomSwitchAnimation(fakePaperEl, 'tg-room-reduced');
  assert.equal(fakePaperEl.style.opacity, '');
  assert.equal(fakePaperEl.style.transform, '');

  fakePaperEl.style.opacity = '0.4';
  fakePaperEl.style.transform = 'translate3d(5px, 0, 0)';
  runChatHeaderSwitchAnimation(fakePaperEl, 'tg-header-reduced');
  assert.equal(fakePaperEl.style.opacity, '');
  assert.equal(fakePaperEl.style.transform, '');

  // 开启丰富动效门控但命中快速连按跳过时，同样必须清理残留内联 opacity / transform
  (globalThis as Record<string, unknown>).window = {
    matchMedia: () => ({ matches: false }),
  };
  resetRapidRepeatChannelForTest();
  shouldSkipRapidRepeatAnimation('rapid-paper', 145, 2000);
  fakePaperEl.style.opacity = '0.5';
  fakePaperEl.style.transform = 'scale(0.98)';
  const origPerf = globalThis.performance;
  Object.defineProperty(globalThis, 'performance', {
    value: { now: () => 2050 },
    configurable: true,
  });
  runPaperRevealAnimation(fakePaperEl, 'rapid-paper');
  assert.equal(fakePaperEl.style.opacity, '');
  assert.equal(fakePaperEl.style.transform, '');
  Object.defineProperty(globalThis, 'performance', {
    value: origPerf,
    configurable: true,
  });

  delete (globalThis as Record<string, unknown>).window;
  delete (globalThis as Record<string, unknown>).document;
  delete (globalThis as Record<string, unknown>).HTMLElement;

  // 5. safeRevertAnimations 优先 revert 还原内联样式，异常时回退 cancel
  let revertedCount = 0;
  let fallbackCancelledCount = 0;
  safeRevertAnimations([
    null,
    undefined,
    {
      revert: () => {
        revertedCount += 1;
      },
      cancel: () => {
        fallbackCancelledCount += 1;
      },
    } as unknown as WAAPIAnimation,
    {
      revert: () => {
        throw new Error('detached');
      },
      cancel: () => {
        fallbackCancelledCount += 1;
      },
    } as unknown as JSAnimation,
  ]);
  assert.equal(revertedCount, 1);
  assert.equal(fallbackCancelledCount, 1);

  // 6. 热快照清理与失效：invalidateWarmMessagesAndThreads 与 clearWarmWorkbenchCache
  writeWarmOverview({
    counts: { total: 12, unread: 3, otp: 1, starred: 2 },
    accounts: [],
  });
  writeWarmDefaultMessages({ items: [], total: 12 });
  writeWarmDefaultTGThreads({
    mode: 'sender',
    senders: [],
    total: 5,
    otp_bot: {
      total_count: 1,
      unread_count: 0,
      last_message_id: 1,
      last_sender_name: 'GitHub',
      last_account: 'demo@example.com',
      last_subject: 'OTP',
      last_otp_code: '123456',
    },
    archived: { thread_count: 0, unread_count: 0 },
  });
  writeWarmPresets([
    {
      provider: 'gmail',
      label: 'Gmail',
      domain_desc: 'gmail.com',
      category: 'personal',
      badge: 'OAuth2',
      imap_host: 'imap.gmail.com',
      imap_port: 993,
      default_proxy_mode: 'auto_proxy',
      needs_imap_id: false,
      auth_hint: '',
      auth_url: '',
      auth_button_label: '',
    },
  ]);

  assert.notEqual(readWarmOverview(), null);
  assert.notEqual(readWarmDefaultMessages(), null);
  assert.notEqual(readWarmDefaultTGThreads(), null);
  assert.notEqual(readWarmPresets(), null);

  invalidateWarmMessagesAndThreads();
  assert.notEqual(readWarmOverview(), null);
  assert.equal(readWarmDefaultMessages(), null);
  assert.equal(readWarmDefaultTGThreads(), null);

  writeWarmDefaultMessages({ items: [], total: 8 });
  writeWarmDefaultTGThreads({
    mode: 'sender',
    senders: [],
    total: 2,
    otp_bot: {
      total_count: 0,
      unread_count: 0,
      last_message_id: 0,
      last_sender_name: '',
      last_account: '',
      last_subject: '',
      last_otp_code: '',
    },
    archived: { thread_count: 0, unread_count: 0 },
  });

  clearWarmWorkbenchCache();
  assert.equal(readWarmOverview(), null);
  assert.equal(readWarmDefaultMessages(), null);
  assert.equal(readWarmDefaultTGThreads(), null);
  assert.equal(readWarmPresets()?.length, 1);

  // 7. 顶层双工作台（经典三栏 `/` ⇄ TeleMail `/tg`）双向对称过渡规划
  assert.equal(resolveWorkbenchDirection(true), 'to-tg');
  assert.equal(resolveWorkbenchDirection(false), 'to-classic');

  const irisToTG = buildWorkbenchIrisPlan({
    nextIsTG: true,
    originX: -12,
    originY: 42,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.equal(irisToTG.direction, 'to-tg');
  assert.equal(irisToTG.originX, 0);
  assert.equal(irisToTG.originY, 42);
  assert.equal(irisToTG.layers[0]?.pseudoElement, '::view-transition-new(root)');
  assert.equal(
    irisToTG.layers[0]?.keyframes[0]?.clipPath,
    'circle(8px at 0px 42px)'
  );
  assert.equal(
    irisToTG.layers[0]?.keyframes[1]?.clipPath,
    `circle(${irisToTG.maxRadius}px at 0px 42px)`
  );
  assert.equal(irisToTG.layers[1]?.pseudoElement, '::view-transition-new(root)');
  assert.deepEqual(irisToTG.layers[1]?.keyframes, [{ opacity: 0 }, { opacity: 1 }]);
  assert.equal(irisToTG.layers[2]?.pseudoElement, '::view-transition-old(root)');

  const irisToClassic = buildWorkbenchIrisPlan({
    nextIsTG: false,
    originX: 300,
    originY: 28,
    viewportWidth: 1440,
    viewportHeight: 900,
  });
  assert.equal(irisToClassic.direction, 'to-classic');
  assert.equal(irisToClassic.layers[0]?.pseudoElement, '::view-transition-old(root)');
  assert.equal(
    irisToClassic.layers[0]?.keyframes[0]?.clipPath,
    `circle(${irisToClassic.maxRadius}px at 300px 28px)`
  );
  assert.equal(
    irisToClassic.layers[0]?.keyframes[1]?.clipPath,
    'circle(0px at 300px 28px)'
  );
  // 退出收拢应略快于进入展开，且尾段淡出与主时长严格对齐
  assert.ok(irisToClassic.layers[0]!.durationMs < irisToTG.layers[0]!.durationMs);
  assert.equal(
    (irisToClassic.layers[1]!.delayMs ?? 0) + irisToClassic.layers[1]!.durationMs,
    irisToClassic.layers[0]!.durationMs
  );
  assert.equal(irisToClassic.layers[2]?.pseudoElement, '::view-transition-new(root)');

  const fallbackToTG = buildWorkbenchFallbackPlan(true);
  const fallbackToClassic = buildWorkbenchFallbackPlan(false);
  assert.equal(fallbackToTG.direction, 'to-tg');
  assert.equal(fallbackToClassic.direction, 'to-classic');
  assert.match(fallbackToTG.transform[0], /translate3d\(18px,/);
  assert.match(fallbackToClassic.transform[0], /translate3d\(-18px,/);
  assert.ok(fallbackToTG.settleSafetyMs > fallbackToTG.durationMs);
  assert.ok(fallbackToClassic.settleSafetyMs > fallbackToClassic.durationMs);

  // 8. 回归守卫：`/` ⇄ `/tg` 切换不得再按 DOM 节点数量熔断 ViewTransition，避免工作台常驻数千节点时退化成左右平移兜底
  const testsDir = path.dirname(fileURLToPath(import.meta.url));
  const mainTsxSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/main.tsx'),
    'utf8'
  );
  assert.doesNotMatch(
    mainTsxSrc,
    /WORKBENCH_VT_MAX_DOM_ELEMENTS|domTooHeavyForViewTransition/,
    '不得按 DOM 节点数禁用工作台 ViewTransition 光圈过渡'
  );
  assert.match(
    mainTsxSrc,
    /if\s*\(\s*typeof\s+docWithVT\.startViewTransition\s*===\s*'function'\s*\)/,
    '支持 startViewTransition 时应直接走工作台双向光学光圈过渡'
  );
})();
