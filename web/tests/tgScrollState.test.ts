import {
  buildTGStreamKey,
  computePrependScrollCompensation,
  createTGStreamSnapshotCache,
  evaluateStickyBottomOnScroll,
  resolveInitialStreamScrollAction,
  type PrependAnchorSnapshot,
} from '../src/tg/tgScrollState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 复现根因回归测试：点击发件人首帧（useEffect 尚未拉回新会话数据、streamReady=false）绝不能提前盖章或误判滚到底部
{
  const targetKey = buildTGStreamKey({
    target: {
      kind: 'sender',
      senderKey: 'googleplay-noreply@google.com',
      senderName: 'Google Play',
      senderAddress: 'googleplay-noreply@google.com',
    },
    viewMode: 'sender',
    accountScopeId: 0,
    folder: 'all',
    search: '',
  });

  // 首帧数据未就绪（旧版此处因 loading=false 提前把 prevChatKeyRef 盖章成新会话，导致后续纯文本列表停在 scrollTop=0）
  const frame1Decision = resolveInitialStreamScrollAction({
    streamKey: targetKey,
    streamReady: false,
    settledStreamKey: '',
    hasPrependAnchor: false,
    viewportClientHeight: 585,
    latestId: 0,
    prevLatestId: 0,
    distFromBottom: 0,
    stickToBottom: true,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    frame1Decision.kind === 'wait_stream_ready',
    '新会话消息尚未同步就绪前必须等待，严禁提前盖章 settledStreamKey'
  );

  // 第二帧真实消息到达（37 封纯文本/富文本邮件，scrollHeight=19668，scrollTop=0，distFromBottom=19083）：必须直达最底部且不误报未读角标
  const frame2Decision = resolveInitialStreamScrollAction({
    streamKey: targetKey,
    streamReady: true,
    settledStreamKey: '',
    hasPrependAnchor: false,
    viewportClientHeight: 585,
    latestId: 842,
    latestDirection: 'inbound',
    prevLatestId: 0,
    distFromBottom: 19083,
    stickToBottom: false,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    frame2Decision.kind === 'snap_to_bottom' && frame2Decision.smooth === false,
    '新会话数据就绪首帧必须瞬时直达最底部，不得因 distFromBottom >= 260 卡在顶部或误报新消息角标'
  );
}

// 2. 从较新的会话（latestId=950）切换到较早的历史长会话（latestId=620）：必须直达最底部
{
  const prevKey = 'sender:recent@example.com|scope:0|filter:all|q:';
  const olderChatKey = 'sender:older@example.com|scope:0|filter:all|q:';

  const decision = resolveInitialStreamScrollAction({
    streamKey: olderChatKey,
    streamReady: true,
    settledStreamKey: prevKey,
    hasPrependAnchor: false,
    viewportClientHeight: 640,
    latestId: 620,
    latestDirection: 'inbound',
    prevLatestId: 950,
    distFromBottom: 12400,
    stickToBottom: false,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    decision.kind === 'snap_to_bottom' && decision.smooth === false,
    '从新会话切换到 latestId 更小的历史会话时同样必须直达最底部'
  );
}

// 3. 同一发件人切换顶部收件邮箱过滤范围或会话内搜索词时，streamKey 改变并重新定位到底部
{
  const allScopeKey = buildTGStreamKey({
    target: {
      kind: 'sender',
      senderKey: 'notifications@github.com',
      senderName: 'GitHub',
      senderAddress: 'notifications@github.com',
    },
    viewMode: 'sender',
    accountScopeId: 0,
    folder: 'all',
    search: '',
  });
  const singleScopeKey = buildTGStreamKey({
    target: {
      kind: 'sender',
      senderKey: 'notifications@github.com',
      senderName: 'GitHub',
      senderAddress: 'notifications@github.com',
    },
    viewMode: 'sender',
    accountScopeId: 2,
    folder: 'all',
    search: '',
  });
  assert(allScopeKey !== singleScopeKey, '切换单邮箱过滤范围必须生成独立 streamKey');

  const decision = resolveInitialStreamScrollAction({
    streamKey: singleScopeKey,
    streamReady: true,
    settledStreamKey: allScopeKey,
    hasPrependAnchor: false,
    viewportClientHeight: 600,
    latestId: 310,
    prevLatestId: 900,
    distFromBottom: 4200,
    stickToBottom: false,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(decision.kind === 'snap_to_bottom', '切换账号过滤范围后新流就绪应重新定位至最底部');
}

// 4. 窄屏视口隐藏态（clientHeight === 0）时不提前消费就绪盖章，待进入房间可见后再直达底部
{
  const key = 'sender:alice@example.com|scope:0|filter:all|q:';
  const hiddenDecision = resolveInitialStreamScrollAction({
    streamKey: key,
    streamReady: true,
    settledStreamKey: '',
    hasPrependAnchor: false,
    viewportClientHeight: 0,
    latestId: 100,
    prevLatestId: 0,
    distFromBottom: 0,
    stickToBottom: true,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    hiddenDecision.kind === 'wait_stream_ready',
    '移动端会话容器隐藏 (clientHeight=0) 时不得提前盖章 settledStreamKey'
  );
}

// 5. 指定历史消息跳转（⌘K 搜索结果点击）、加载更早历史分页锚点与新消息到达分支
{
  const key = 'sender:bob@example.com|scope:0|filter:all|q:';

  const focusDecision = resolveInitialStreamScrollAction({
    streamKey: key,
    streamReady: true,
    settledStreamKey: '',
    hasPrependAnchor: false,
    viewportClientHeight: 600,
    latestId: 500,
    prevLatestId: 0,
    distFromBottom: 8000,
    stickToBottom: true,
    focusedMessageTarget: { id: 465, nonce: 77 },
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: true,
    lastHandledSnapNonce: 0,
  });
  assert(
    focusDecision.kind === 'focus_target_message' && focusDecision.targetId === 465,
    '从 ⌘K 指定跳转到某封历史消息时应优先聚焦目标消息而非滚到底部'
  );

  const prependDecision = resolveInitialStreamScrollAction({
    streamKey: key,
    streamReady: true,
    settledStreamKey: key,
    hasPrependAnchor: true,
    viewportClientHeight: 600,
    latestId: 500,
    prevLatestId: 500,
    distFromBottom: 9000,
    stickToBottom: false,
    lastHandledFocusNonce: 77,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    prependDecision.kind === 'restore_prepend_anchor',
    '点击加载更早历史消息时必须保持阅读锚点不跳回底部'
  );

  // 用户正在上方翻阅历史消息时收到对方新来信：不打断阅读，仅累加角标
  const inboundWhileReadingHistory = resolveInitialStreamScrollAction({
    streamKey: key,
    streamReady: true,
    settledStreamKey: key,
    hasPrependAnchor: false,
    viewportClientHeight: 600,
    latestId: 501,
    latestDirection: 'inbound',
    prevLatestId: 500,
    distFromBottom: 3200,
    stickToBottom: false,
    lastHandledFocusNonce: 77,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    inboundWhileReadingHistory.kind === 'new_message_arrived' &&
      inboundWhileReadingHistory.shouldScroll === false,
    '翻阅历史时收到对方新邮件不应强拽到底部'
  );

  // 用户引用历史消息在底部发出回信（outbound）：无论此前滚动条在哪，发信上屏应自动滚到底部
  const selfOutboundSent = resolveInitialStreamScrollAction({
    streamKey: key,
    streamReady: true,
    settledStreamKey: key,
    hasPrependAnchor: false,
    viewportClientHeight: 600,
    latestId: 502,
    latestDirection: 'outbound',
    prevLatestId: 501,
    distFromBottom: 3200,
    stickToBottom: false,
    lastHandledFocusNonce: 77,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    selfOutboundSent.kind === 'new_message_arrived' &&
      selfOutboundSent.shouldScroll === true,
    '本人刚发出的回信气泡落地时应自动滚至底部'
  );
}

// 6. 贴底滚动状态机：区分图片异步撑高/输入框长高与用户主动上滑
{
  // 图片异步加载使 scrollHeight 从 4000 增至 4600，用户并未上滑：保持 stickToBottom=true
  const afterImgLoad = evaluateStickyBottomOnScroll({
    scrollTop: 3400,
    scrollHeight: 4600,
    clientHeight: 600,
    lastScrollTop: 3400,
    lastScrollHeight: 4000,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: false,
  });
  assert(
    afterImgLoad.stickToBottom === true,
    '图片异步加载撑高容器时不得误判用户脱离底部'
  );

  // 底部回复框多行输入使视口 clientHeight 从 600 缩至 520：保持 stickToBottom=true
  const afterDockGrow = evaluateStickyBottomOnScroll({
    scrollTop: 3400,
    scrollHeight: 4000,
    clientHeight: 520,
    lastScrollTop: 3400,
    lastScrollHeight: 4000,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: false,
  });
  assert(
    afterDockGrow.stickToBottom === true,
    '回复输入框换行增高压缩视口时应保持贴底状态'
  );

  // 用户主动用滚轮向上翻看历史：立即解除 stickToBottom
  const afterUserWheelUp = evaluateStickyBottomOnScroll({
    scrollTop: 3100,
    scrollHeight: 4000,
    clientHeight: 600,
    lastScrollTop: 3400,
    lastScrollHeight: 4000,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: true,
  });
  assert(
    afterUserWheelUp.stickToBottom === false && afterUserWheelUp.farFromBottom === true,
    '用户主动上滑离开底部后应立即解除贴底锁定并展示回底按钮'
  );
}

// 7. 会话首屏快照 LRU 缓存与状态同步修补
{
  const cache = createTGStreamSnapshotCache<{
    id: number;
    is_starred: boolean;
    is_read: boolean;
  }>(2);

  cache.set('k1', { items: [{ id: 1, is_starred: false, is_read: true }], total: 1 });
  cache.set('k2', { items: [{ id: 2, is_starred: false, is_read: false }], total: 1 });
  assert(cache.get('k1')?.items[0].id === 1, '访问 k1 刷新 LRU 热度');

  cache.set('k3', { items: [{ id: 3, is_starred: false, is_read: true }], total: 1 });
  assert(cache.get('k2') === undefined, '最久未访问的 k2 应被 LRU 淘汰');

  cache.patchMessage(1, (m) => ({ ...m, is_starred: true }));
  assert(cache.get('k1')?.items[0].is_starred === true, 'patchMessage 应实时同步缓存中的星标状态');

  cache.removeMessage(1);
  assert(
    cache.get('k1')?.items.length === 0 && cache.get('k1')?.total === 0,
    'removeMessage 应同步移除已删邮件并扣减 total'
  );
}

// 8. 对话流上滑到顶无跳动锚点补偿：惯性滚动保持、日期/顶部胶囊消隐免疫与富文本二阶段折叠吸收
{
  const streamKey = 'sender:team@example.com|scope:0|filter:all|q:';
  // 请求发起瞬间：用户位于 scrollTop=110，首条可见消息 #41 的底边在内容坐标系纵坐标为 460（即距视口顶部 350px）
  const snap: PrependAnchorSnapshot = {
    streamKey,
    anchorMessageId: 41,
    prevAnchorContentBottom: 460,
    prevScrollHeight: 4200,
    prevScrollTop: 110,
    settleUntil: Date.now() + 5000,
  };

  // 请求在途的 40ms 内用户触控板惯性继续上滑到了 currentScrollTop=32（此时 #41 底边距视口顶部变为 460 - 32 = 428px）
  // 随后 40 封历史消息插入顶部，同时顶部“加载更早”胶囊消失 (-34px) 且 #41 原日期分割线上移消失 (-40px)，
  // 新测得 #41 底边在内容坐标系纵坐标变为 9860，总 scrollHeight 变为 13526（注意 scrollHeight 差值为 9326 != 9400）
  const step1 = computePrependScrollCompensation({
    currentScrollTop: 32,
    currentScrollHeight: 13526,
    currentAnchorContentBottom: 9860,
    snapshot: snap,
  });
  // 补偿后 #41 底边距视口顶部 = 9860 - step1.nextScrollTop，必须严格等于刚插入前一刻的 428px（0px 跳动）
  assert(
    9860 - step1.nextScrollTop === 460 - 32,
    '插入历史消息且顶部胶囊/日期头消隐、伴随在途惯性滚动时，锚点元素视觉位置必须 0px 偏移'
  );

  // 更新快照基准后，紧接着同一帧内上方新插入的长富文本邮件完成二阶段高度折叠（高度收缩 2400px，#41 底边从 9860 变为 7460）
  snap.prevAnchorContentBottom = step1.nextAnchorContentBottom;
  snap.prevScrollTop = step1.nextScrollTop;
  snap.prevScrollHeight = 13526;

  const step2 = computePrependScrollCompensation({
    currentScrollTop: step1.nextScrollTop,
    currentScrollHeight: 11126,
    currentAnchorContentBottom: 7460,
    snapshot: snap,
  });
  assert(
    step2.delta === -2400 && 7460 - step2.nextScrollTop === 428,
    '上方历史富文本二阶段折叠收缩时必须同步反向补偿 scrollTop，保持当前阅读切口绝对静止'
  );

  // 若在稳定窗口内用户切换到了另一个会话，旧会话的 prependAnchor 不得拦截新会话的首屏直达底部
  const switchedChatDecision = resolveInitialStreamScrollAction({
    streamKey: 'sender:other@example.com|scope:0|filter:all|q:',
    streamReady: true,
    settledStreamKey: streamKey,
    hasPrependAnchor: true,
    prependAnchorStreamKey: streamKey,
    viewportClientHeight: 600,
    latestId: 88,
    prevLatestId: 500,
    distFromBottom: 5000,
    stickToBottom: false,
    lastHandledFocusNonce: 0,
    hasFocusedMessageInList: false,
    lastHandledSnapNonce: 0,
  });
  assert(
    switchedChatDecision.kind === 'snap_to_bottom',
    '稳定窗口内切换到新会话时必须立即失效旧锚点并直达新会话底部'
  );
}

console.log('tgScrollState tests passed');
