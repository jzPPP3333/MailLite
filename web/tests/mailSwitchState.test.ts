import {
  commitSandboxSlotReady,
  computeSandboxSlotVisibility,
  createMessageDetailCache,
  pickNeighborPrefetchIds,
  resolveFrameIdentity,
  transitionSandboxSlots,
  type SandboxFrameSlot,
} from '../src/utils/mailSwitchState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 跨邮件切换（如从 Google One id=101 切到 Discord id=102）：必须立即丢弃旧帧且新帧立即可见
{
  const googleOneReady: SandboxFrameSlot = {
    key: '101-orig-0-light-img1-host0',
    identity: resolveFrameIdentity('101-orig-0-light-img1-host0', '101'),
    src: '/api/messages/101/html',
    title: 'message-101',
    dark: false,
    ready: true,
  };

  const switchedToDiscord = transitionSandboxSlots([googleOneReady], {
    key: '102-orig-0-dark-img1-host0',
    identity: resolveFrameIdentity('102-orig-0-dark-img1-host0', '102'),
    src: '/api/messages/102/html?theme=dark',
    title: 'message-102',
    dark: true,
  });

  assert(
    switchedToDiscord.length === 1 && switchedToDiscord[0].identity === '102',
    '跨邮件切换必须立即移除上一封邮件的旧 iframe，严禁旧正文残留'
  );
  const hasBackdrop = switchedToDiscord.some((s) => s.ready);
  assert(!hasBackdrop, '跨邮件切换不应携带旧邮件 ready 背景帧');
  assert(
    computeSandboxSlotVisibility(switchedToDiscord[0], hasBackdrop) ===
      'immediate_active',
    '跨邮件新帧应立即处于可见激活态，不得被 opacity-0 阻塞至外链图片 window.onload'
  );
}

// 2. 同一封邮件内切换主题或译文模式（id=102 不变）：应保留双缓冲顶层旧帧直至新帧就绪
{
  const discordOrigReady: SandboxFrameSlot = {
    key: '102-orig-0-dark-img1-host0',
    identity: '102',
    src: '/api/messages/102/html?theme=dark',
    title: 'message-102',
    dark: true,
    ready: true,
  };

  const togglingTranslate = transitionSandboxSlots([discordOrigReady], {
    key: '102-zh-1-dark-img1-host0',
    identity: '102',
    src: '/api/messages/102/html?translated=1&r=1&theme=dark',
    title: 'message-102',
    dark: true,
  });

  assert(
    togglingTranslate.length === 2 &&
      togglingTranslate[0].ready &&
      !togglingTranslate[1].ready,
    '同一封邮件内切换译文/主题应保留旧帧做双缓冲无闪烁过渡'
  );
  assert(
    computeSandboxSlotVisibility(togglingTranslate[1], true) ===
      'preload_under_backdrop',
    '同邮件双缓冲新帧应在旧帧下方预渲染'
  );

  const promoted = commitSandboxSlotReady(
    togglingTranslate,
    '102-zh-1-dark-img1-host0'
  );
  assert(
    promoted.length === 1 &&
      promoted[0].key === '102-zh-1-dark-img1-host0' &&
      promoted[0].ready,
    '新参数帧 onLoad 后应原子替换旧参数帧'
  );
}

// 3. LRU 缓存容量淘汰、状态同步修补与悬停预取 In-Flight 并发合并
await (async () => {
  const cache = createMessageDetailCache<{
    id: number;
    subject: string;
    is_read: boolean;
    is_starred: boolean;
  }>(3);

  let loadCount = 0;
  const loader = async (id: number) => {
    loadCount++;
    await new Promise((r) => setTimeout(r, 15));
    return {
      id,
      subject: `Mail #${id}`,
      is_read: false,
      is_starred: false,
    };
  };

  // 模拟鼠标悬停预取尚未返回时用户立即点击：应复用同一个请求而非重复请求两次
  const [pHover, pClick] = await Promise.all([
    cache.fetchOrReuse(10, loader),
    cache.fetchOrReuse(10, loader),
  ]);
  assert(loadCount === 1, '并发预取与点击应复用同一 In-Flight 请求');
  assert(pHover.subject === 'Mail #10' && pClick.id === 10, '合并请求返回结果应一致');

  // 补丁同步（已读/星标变更立即反映到缓存）
  cache.patch(10, (d) => ({ ...d, is_read: true, is_starred: true }));
  assert(
    cache.get(10)?.is_read === true && cache.get(10)?.is_starred === true,
    'patch 后再次切回该邮件应命中最新已读与星标状态'
  );

  // 验证 LRU 淘汰最久未访问项（容量 3：已有 10，写入 11, 12，访问 10 刷新热度，写入 13 应淘汰 11）
  await cache.fetchOrReuse(11, loader);
  await cache.fetchOrReuse(12, loader);
  assert(cache.get(10) !== undefined, '访问 10 刷新 LRU');
  await cache.fetchOrReuse(13, loader);
  assert(cache.get(11) === undefined, '最久未访问的 11 应被 LRU 淘汰');
    assert(
      cache.get(10) !== undefined &&
        cache.get(12) !== undefined &&
        cache.get(13) !== undefined,
      '近期活跃邮件 10/12/13 应保留在缓存中'
    );

    // 验证在途预取 (inflight) 期间触发乐观 patch / delete 不会被延迟返回的旧响应覆盖或复活
    let resolveSlow!: (v: MockDetail) => void;
    const pSlow = cache.fetchOrReuse(
      99,
      () =>
        new Promise<MockDetail>((resolve) => {
          resolveSlow = resolve;
        })
    );
    cache.patch(99, (d) => ({ ...d, is_starred: true }));
    cache.patchAll((d) => (d.id === 99 ? { ...d, is_read: true } : d));
    resolveSlow({ id: 99, subject: 'Mail #99', is_read: false, is_starred: false });
    const settled99 = await pSlow;
    assert(
      settled99.is_starred === true &&
        settled99.is_read === true &&
        cache.get(99)?.is_starred === true &&
        cache.get(99)?.is_read === true,
      '在途预取期间触发的乐观 patch / patchAll 必须在响应到达时按序重放生效'
    );

    let resolveDeleted!: (v: MockDetail) => void;
    const pDeleted = cache.fetchOrReuse(
      100,
      () =>
        new Promise<MockDetail>((resolve) => {
          resolveDeleted = resolve;
        })
    );
    cache.delete(100);
    resolveDeleted({ id: 100, subject: 'Deleted', is_read: false, is_starred: false });
    await pDeleted;
    assert(cache.get(100) === undefined, '在途预取期间已删除的邮件响应到达后不得复活写入缓存');
  })();

// 4. 相邻邮件预取候选顺序（优先下一封、其次上一封）
{
  const list = [{ id: 501 }, { id: 500 }, { id: 499 }, { id: 498 }];
  const mid = pickNeighborPrefetchIds(list, 500);
  assert(
    mid.length === 2 && mid[0] === 499 && mid[1] === 501,
    '选中中间邮件时应优先预取下一封与上一封'
  );
  const first = pickNeighborPrefetchIds(list, 501);
  assert(
    first.length === 1 && first[0] === 500,
    '选中首封邮件时应仅预取下一封'
  );
}

console.log('mailSwitchState tests passed');
