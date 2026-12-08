import {
  computeSilentRefreshLimit,
  mergeSilentRefreshSnapshot,
  mergeUniquePage,
  shouldAutoLoadNextOnScroll,
  shouldAutoLoadOlderOnScrollUp,
} from '../src/utils/pagination.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

interface MockMail {
  id: number;
}

// 1. 常规分页追加与 SSE 插入导致的边界重复项去重
{
  const page1: MockMail[] = Array.from({ length: 60 }, (_, i) => ({
    id: 300 - i,
  }));
  // 模拟请求在途期间 SSE 刚插入了 id=301，导致 offset=60 拉回的第一条是原本末尾的 id=241（重复）
  const prevWithSSE: MockMail[] = [{ id: 301 }, ...page1];
  const incomingPage2: MockMail[] = Array.from({ length: 60 }, (_, i) => ({
    id: 241 - i,
  }));

  const res = mergeUniquePage({
    prev: prevWithSSE,
    incoming: incomingPage2,
    requestOffset: 60,
    total: 261,
    pageSize: 60,
    getKey: (m) => m.id,
  });

  assert(res.addedCount === 59, '应过滤掉 1 条重叠 ID 并追加其余 59 条');
  assert(res.items.length === 120, '合并后总条数应为 61 + 59 = 120 且无重复');
  assert(
    new Set(res.items.map((x) => x.id)).size === 120,
    '合并结果中的所有 ID 必须唯一'
  );
  assert(res.nextOffset === 120, 'nextOffset 应推进至 60 + 60 = 120');
  assert(!res.exhausted, '120 < 261 且当页满 60 条时不应标记为 exhausted');
}

// 2. 尾页不足一页或后端返回空数组时必须立即标记 exhausted，杜绝触底死循环
{
  const prev: MockMail[] = Array.from({ length: 240 }, (_, i) => ({
    id: 500 - i,
  }));
  const tailIncoming: MockMail[] = Array.from({ length: 20 }, (_, i) => ({
    id: 260 - i,
  }));

  const tailRes = mergeUniquePage({
    prev,
    incoming: tailIncoming,
    requestOffset: 240,
    total: 260,
    pageSize: 60,
    getKey: (m) => m.id,
  });
  assert(tailRes.items.length === 260, '尾页合并后应达到 260 条');
  assert(tailRes.exhausted, '当页返回 20 < 60 条时必须标记 exhausted');

  // 模拟并发删除导致 total 尚未刷新但后端实际已无更多数据返回空数组
  const emptyRes = mergeUniquePage({
    prev,
    incoming: [],
    requestOffset: 240,
    total: 260,
    pageSize: 60,
    getKey: (m) => m.id,
  });
  assert(
    emptyRes.exhausted && emptyRes.addedCount === 0,
    '后端返回空页时即使 total 仍大于 prev.length 也必须标记 exhausted 防止死循环'
  );
}

// 3. 极端情况：整页数据全部与现有列表重复时，nextOffset 仍须单调前进并在抵达 total 时终止
{
  const prev: MockMail[] = Array.from({ length: 120 }, (_, i) => ({
    id: 120 - i,
  }));
  const allDupIncoming = prev.slice(60, 120);

  const dupStep = mergeUniquePage({
    prev,
    incoming: allDupIncoming,
    requestOffset: 60,
    total: 120,
    pageSize: 60,
    getKey: (m) => m.id,
  });
  assert(dupStep.addedCount === 0, '全重复页新增计数应为 0');
  assert(dupStep.nextOffset === 120, 'nextOffset 必须从 60 单调推进到 120');
  assert(dupStep.exhausted, '抵达 total=120 时必须终止后续自动加载');
}

// 4. 后台静默刷新窗口计算与深滚列表防截断合并
{
  assert(
    computeSilentRefreshLimit(60, 60, 200) === 60,
    '仅加载首屏时静默刷新保持 60 条'
  );
  assert(
    computeSilentRefreshLimit(180, 60, 200) === 180,
    '已滚到 180 条时静默刷新应一次请求 180 条保持滚动深度'
  );
  assert(
    computeSilentRefreshLimit(260, 60, 200) === 200,
    '超过后端单次上限 200 时封顶请求 200 条'
  );

  const deepPrev: MockMail[] = Array.from({ length: 240 }, (_, i) => ({
    id: 240 - i,
  }));
  const freshTop200: MockMail[] = [
    { id: 241 },
    ...deepPrev.slice(0, 199),
  ];
  const mergedSnap = mergeSilentRefreshSnapshot({
    prev: deepPrev,
    freshHead: freshTop200,
    total: 260,
    pageSize: 60,
    requestedLimit: 200,
    maxBackendLimit: 200,
    getKey: (m) => m.id,
    excludeKeys: new Set([3]),
  });

  assert(
    mergedSnap.items[0].id === 241 && mergedSnap.items.length === 239,
    '深滚超过 200 条时静默刷新应保留尾部已加载条目并剔除正在删除的 ID'
  );
  assert(!mergedSnap.exhausted, '239 < 260 时仍可继续向下触底加载剩余邮件');
}

// 5. 向下触底与对话流向上触顶滚动触发阈值判定
{
  assert(
    shouldAutoLoadNextOnScroll({
      scrollTop: 2950,
      scrollHeight: 3600,
      clientHeight: 520,
      thresholdPx: 200,
      hasMore: true,
      loading: false,
      loadingMore: false,
    }),
    '距离底部 130px (<= 200px) 且空闲时应自动触发加载下一批'
  );
  assert(
    !shouldAutoLoadNextOnScroll({
      scrollTop: 2200,
      scrollHeight: 3600,
      clientHeight: 520,
      thresholdPx: 200,
      hasMore: true,
      loading: false,
      loadingMore: false,
    }),
    '距离底部尚远时不应提前触发加载'
  );
  assert(
    !shouldAutoLoadNextOnScroll({
      scrollTop: 2950,
      scrollHeight: 3600,
      clientHeight: 520,
      hasMore: true,
      loading: false,
      loadingMore: true,
    }) &&
      !shouldAutoLoadNextOnScroll({
        scrollTop: 2950,
        scrollHeight: 3600,
        clientHeight: 520,
        hasMore: true,
        loading: false,
        loadingMore: false,
        failed: true,
      }),
    '在途加载中或上次失败待手动重试时严禁重复自动触发'
  );
  assert(
    !shouldAutoLoadNextOnScroll({
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      hasMore: true,
      loading: false,
      loadingMore: false,
    }),
    '容器处于 display:none 隐藏态 (clientHeight=0) 时严禁误触发'
  );

  // 对话流向上滚到顶
  assert(
    shouldAutoLoadOlderOnScrollUp({
      scrollTop: 80,
      prevScrollTop: 180,
      scrollHeight: 3200,
      clientHeight: 640,
      thresholdPx: 120,
      chatReady: true,
      hasMore: true,
      loading: false,
      loadingOlder: false,
    }),
    '对话流就绪后用户主动向上滚动进入顶部 120px 区间时应自动加载更早邮件'
  );
  assert(
    !shouldAutoLoadOlderOnScrollUp({
      scrollTop: 80,
      prevScrollTop: 40,
      scrollHeight: 3200,
      clientHeight: 640,
      thresholdPx: 120,
      chatReady: true,
      hasMore: true,
      loading: false,
      loadingOlder: false,
    }),
    '向下滚动经过顶部区间时不应触发加载更早邮件'
  );
  assert(
    !shouldAutoLoadOlderOnScrollUp({
      scrollTop: 0,
      prevScrollTop: 100,
      scrollHeight: 3200,
      clientHeight: 640,
      chatReady: false,
      hasMore: true,
      loading: false,
      loadingOlder: false,
    }),
    '会话尚未完成首次滚底定位 (chatReady=false) 时不得误触发'
  );
}

// 6. TeleMail (/tg) 左侧联系人列表 > 160 个会话多页触底合并与 300 上限静默刷新防截断
{
  interface MockSenderThread {
    sender_key: string;
  }
  const THREADS_PAGE_SIZE = 160;
  const MAX_THREADS_SILENT_LIMIT = 300;
  const all375: MockSenderThread[] = Array.from({ length: 375 }, (_, i) => ({
    sender_key: `contact-${i + 1}@example.com`,
  }));

  // 首屏 160 个会话 + SSE 期间新冒出 1 个新会话（使服务端列表整体右移 1 位）
  const page1WithLiveNew: MockSenderThread[] = [
    { sender_key: 'live-new@example.com' },
    ...all375.slice(0, 160),
  ];
  const shiftedServerList: MockSenderThread[] = [
    { sender_key: 'live-new@example.com' },
    ...all375,
  ];

  // 第 2 页（requestOffset = 160，服务端返回索引 160..319，其中第 1 条 contact-160 已在本地）
  const page2Res = mergeUniquePage({
    prev: page1WithLiveNew,
    incoming: shiftedServerList.slice(160, 320),
    requestOffset: 160,
    total: shiftedServerList.length,
    pageSize: THREADS_PAGE_SIZE,
    getKey: (s) => s.sender_key,
  });
  assert(
    page2Res.addedCount === 159 && page2Res.items.length === 320 && !page2Res.exhausted,
    '超过 160 个联系人触底加载第 2 页时应自动过滤边界重叠联系人并扩充至 320 个会话'
  );

  // 第 3 页尾页（requestOffset = 320，返回剩余 56 个联系人）
  const page3Res = mergeUniquePage({
    prev: page2Res.items,
    incoming: shiftedServerList.slice(320),
    requestOffset: page2Res.nextOffset,
    total: shiftedServerList.length,
    pageSize: THREADS_PAGE_SIZE,
    getKey: (s) => s.sender_key,
  });
  assert(
    page3Res.items.length === 376 && page3Res.exhausted,
    '第 3 页尾页不足 160 条时应完整拼齐全部 376 个联系人并标记 exhausted'
  );

  // 深滚至 376 个联系人后触发后台静默刷新，同时用户刚归档了尾部的 contact-360@example.com
  const reqLimit = computeSilentRefreshLimit(
    page3Res.items.length,
    THREADS_PAGE_SIZE,
    MAX_THREADS_SILENT_LIMIT
  );
  assert(reqLimit === 300, '深滚超过 300 个会话时静默刷新应按后端上限请求 300 条');

  const silentSnap = mergeSilentRefreshSnapshot({
    prev: page3Res.items,
    freshHead: shiftedServerList.slice(0, 300),
    total: 375,
    pageSize: THREADS_PAGE_SIZE,
    requestedLimit: reqLimit,
    maxBackendLimit: MAX_THREADS_SILENT_LIMIT,
    getKey: (s) => s.sender_key,
    excludeKeys: new Set(['contact-360@example.com']),
  });
  assert(
    silentSnap.items.length === 375 &&
      !silentSnap.items.some((s) => s.sender_key === 'contact-360@example.com'),
    '静默刷新应保留 300 条以外的已加载尾部会话并剔除刚归档的联系人'
  );
}

console.log('mailPagination tests passed');
