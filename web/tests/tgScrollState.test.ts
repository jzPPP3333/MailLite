import {
  TG_CROSS_CHAT_HOLD_MS,
  TG_PRIORITIZE_TAIL_COUNT,
  TG_STREAM_LOADING_DELAY_MS,
  areTGStreamMessageSnapshotsEqual,
  buildTGStreamKey,
  buildTGStreamScopeKey,
  computeBodyToggleScrollTop,
  computeBudgetedRichHydrationSet,
  computePaneResizeAnchorScrollTop,
  computePrependScrollCompensation,
  computeReadingAnchorScrollTop,
  createTGStreamSnapshotCache,
  decideStreamLayoutScrollAction,
  evaluateStickyBottomOnScroll,
  resolveActiveRoomStreamSnapshot,
  resolveInitialStreamScrollAction,
  resolveStableRichCollapseState,
  resolveTGRenderScopeIdentity,
  resolveTGStreamPresentation,
  shouldInvalidateStreamKeyForIncomingMessage,
  shouldKeepStickToBottomOnScroll,
  shouldPrioritizeTGMessageHydration,
  type PaneResizeScrollAnchor,
  type PrependAnchorSnapshot,
  type ReadingScrollAnchor,
  type StreamScrollTrackerState,
} from '../src/utils/tgScrollState.ts';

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

// 9. 还原核心 Bug 现场：从无滚动条短对话切换到长对话，首帧阻断提前消费 settledScopeKey 并在新消息到达帧可靠置底
{
  const shortIdentity = 'sender:10002@qq.com';
  const shortScope = buildTGStreamScopeKey({
    chatIdentity: shortIdentity,
    chatKind: 'sender',
    viewMode: 'sender',
    accountScopeId: 0,
  });

  // 先进入短对话（最新消息 id=500，今天 08:16 刚发的测试邮件）
  let tracker: StreamScrollTrackerState = {
    settledScopeKey: '',
    prevLatestId: 0,
    lastHandledFocusNonce: 0,
  };

  const enterShort = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity: shortIdentity,
    scopeKey: shortScope,
    loading: false,
    orderedMessageIds: [499, 500],
    hasPrependAnchor: false,
    stickToBottom: true,
    distFromBottom: 0,
  });
  tracker = enterShort.nextTracker;
  assert(
    enterShort.action.kind === 'reset_to_bottom' &&
      tracker.settledScopeKey === shortScope &&
      tracker.prevLatestId === 500,
    '首次进入短对话应正常初始化 tracker 并置底'
  );

  // 点击切换到长对话（Microsoft 帐户团队，共 24 封，最新消息 id=480 为昨天收到，比短对话的 500 小）
  const longIdentity = 'sender:account-security-noreply@accountprotection.microsoft.com';
  const longScope = buildTGStreamScopeKey({
    chatIdentity: longIdentity,
    chatKind: 'sender',
    viewMode: 'sender',
    accountScopeId: 0,
  });

  // Render #1：activeChat 已切到 Microsoft，但父组件 useEffect 尚未触发 loadChatMessages（loadingChat 仍为 false，messagesDesc 仍是联系人甲的 2 封）
  const frame1Snapshot = resolveActiveRoomStreamSnapshot({
    activeChatIdentity: longIdentity,
    targetScopeKey: longScope,
    loadedChatIdentity: shortIdentity,
    loadedScopeKey: shortScope,
    loadingChat: false,
    messagesDesc: [{ id: 500 }, { id: 499 }],
    totalChatMessages: 2,
  });

  assert(
    frame1Snapshot.isCrossChatPending &&
      frame1Snapshot.effectiveLoading === true &&
      frame1Snapshot.visibleMessagesDesc.length === 0 &&
      frame1Snapshot.visibleTotal === 0,
    '跨对话切换首帧（useEffect 尚未启动）必须同步标记 effectiveLoading=true 并隐藏上一对话残留气泡'
  );

  const frame1Decision = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity: longIdentity,
    scopeKey: longScope,
    loading: frame1Snapshot.effectiveLoading,
    orderedMessageIds: frame1Snapshot.visibleMessagesDesc.map((m) => m.id),
    hasPrependAnchor: false,
    stickToBottom: true,
    distFromBottom: 0,
  });
  tracker = frame1Decision.nextTracker;
  assert(
    frame1Decision.action.kind === 'wait_scope_ready' &&
      tracker.settledScopeKey === shortScope,
    '切换首帧数据未就绪时严禁提前将 settledScopeKey 更新为新对话'
  );

  // Render #3：长对话 24 封邮件请求返回并挂载 DOM（scrollHeight=5200, clientHeight=720, scrollTop 仍为短对话留下的 0）
  const longAscIds = Array.from({ length: 24 }, (_, idx) => 457 + idx); // 457..480
  const longDescMsgs = [...longAscIds].reverse().map((id) => ({ id }));
  const frame3Snapshot = resolveActiveRoomStreamSnapshot({
    activeChatIdentity: longIdentity,
    targetScopeKey: longScope,
    loadedChatIdentity: longIdentity,
    loadedScopeKey: longScope,
    loadingChat: false,
    messagesDesc: longDescMsgs,
    totalChatMessages: 24,
  });

  assert(
    !frame3Snapshot.effectiveLoading &&
      frame3Snapshot.visibleMessagesDesc.length === 24,
    '长对话数据到达后快照应解除 loading 并暴露新会话消息'
  );

  const frame3Decision = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity: longIdentity,
    scopeKey: longScope,
    loading: frame3Snapshot.effectiveLoading,
    orderedMessageIds: longAscIds,
    hasPrependAnchor: false,
    stickToBottom: true,
    distFromBottom: 5200 - 0 - 720,
  });
  tracker = frame3Decision.nextTracker;
  assert(
    frame3Decision.action.kind === 'reset_to_bottom' &&
      tracker.settledScopeKey === longScope &&
      tracker.prevLatestId === 480,
    '长对话真实 DOM 挂载完成帧必须触发 reset_to_bottom 滚到最底部最新消息'
  );
}

// 2. 同对话内搜索短结果（无滚动条）后清空搜索恢复完整长列表：ScopeKey 改变应重新置底，且搜索过渡期不闪白屏
{
  const chatIdentity = 'sender:team@github.com';
  const searchScope = buildTGStreamScopeKey({
    chatIdentity,
    chatKind: 'sender',
    accountScopeId: 0,
    search: 'deploy',
  });
  const fullScope = buildTGStreamScopeKey({
    chatIdentity,
    chatKind: 'sender',
    accountScopeId: 0,
    search: '',
  });
  assert(searchScope !== fullScope, '会话内搜索词变化应生成不同的 ScopeKey');

  let tracker: StreamScrollTrackerState = {
    settledScopeKey: searchScope,
    prevLatestId: 310,
    lastHandledFocusNonce: 0,
  };

  // 清空搜索词但新列表尚在请求中：同会话内保留当前可见列表避免闪白屏，同时 effectiveLoading=true
  const pendingSnap = resolveActiveRoomStreamSnapshot({
    activeChatIdentity: chatIdentity,
    targetScopeKey: fullScope,
    loadedChatIdentity: chatIdentity,
    loadedScopeKey: searchScope,
    loadingChat: false,
    messagesDesc: [{ id: 310 }],
    totalChatMessages: 1,
  });
  assert(
    !pendingSnap.isCrossChatPending &&
      pendingSnap.isScopePending &&
      pendingSnap.effectiveLoading &&
      pendingSnap.visibleMessagesDesc.length === 1,
    '同会话内切换搜索/账号过滤时不应清空当前气泡，但应阻塞置底直至新结果返回'
  );

  const settledDecision = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity,
    scopeKey: fullScope,
    loading: false,
    orderedMessageIds: [201, 205, 310, 315],
    hasPrependAnchor: false,
    stickToBottom: true,
    distFromBottom: 3600,
  });
  tracker = settledDecision.nextTracker;
  assert(
    settledDecision.action.kind === 'reset_to_bottom' &&
      tracker.settledScopeKey === fullScope,
    '清空搜索恢复完整长对话后必须自动滚回底部最新消息'
  );
}

// 3. 在底部发出或收到高度超过 260px 的长气泡/多附件消息：应自动平滑滚到底部，而非误弹未读新消息角标
{
  const scopeKey = 'sender:alice@example.com|acc:0|flt:all|q:';
  const tracker: StreamScrollTrackerState = {
    settledScopeKey: scopeKey,
    prevLatestId: 600,
    lastHandledFocusNonce: 0,
  };

  // 新消息 id=601 插入 DOM 后自身高度 420px，导致 commit 后现算的 distFromBottom=420 >= 260，但插入前用户处于 stickToBottom=true
  const decisionAtBottom = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity: 'sender:alice@example.com',
    scopeKey,
    loading: false,
    orderedMessageIds: [599, 600, 601],
    hasPrependAnchor: false,
    stickToBottom: true,
    distFromBottom: 420,
  });
  assert(
    decisionAtBottom.action.kind === 'smooth_to_bottom',
    '原本贴底时插入 >260px 的高消息气泡仍应自动平滑置底'
  );

  // 若用户此前主动上滑翻阅历史（stickToBottom=false 且 distFromBottom=900），收到新消息则只累加角标不强拉滚动条
  const decisionScrolledUp = decideStreamLayoutScrollAction({
    tracker,
    chatIdentity: 'sender:alice@example.com',
    scopeKey,
    loading: false,
    orderedMessageIds: [599, 600, 602],
    hasPrependAnchor: false,
    stickToBottom: false,
    distFromBottom: 900,
  });
  assert(
    decisionScrolledUp.action.kind === 'increment_new_below',
    '用户上滑阅读历史时收到新消息应仅增加未读角标而不打断阅读位置'
  );
}

// 4. 异步图片撑高 scrollHeight 或底部回复框长高收缩 clientHeight 时保持 stickToBottom；用户主动上滑则解除吸附
{
  const keepOnImageGrow = shouldKeepStickToBottomOnScroll({
    prevStickToBottom: true,
    scrollTop: 1200,
    scrollHeight: 2400, // 从 1900 异步涨到 2400
    clientHeight: 700,
    lastKnownScrollHeight: 1900,
    lastKnownClientHeight: 700,
  });
  assert(keepOnImageGrow === true, '图片异步加载撑高内容时不得误解除底部吸附');

  const keepOnDockGrow = shouldKeepStickToBottomOnScroll({
    prevStickToBottom: true,
    scrollTop: 1200,
    scrollHeight: 1900,
    clientHeight: 520, // 底部输入框换行加粘贴附件使视口从 700 缩到 520
    lastKnownScrollHeight: 1900,
    lastKnownClientHeight: 700,
  });
  assert(keepOnDockGrow === true, '底部回复框长高挤压视口时不得误解除底部吸附');

  const releaseOnUserScrollUp = shouldKeepStickToBottomOnScroll({
    prevStickToBottom: true,
    scrollTop: 900, // 用户主动上滑 300px（distFromBottom = 1900 - 900 - 700 = 300 >= 140）
    scrollHeight: 1900,
    clientHeight: 700,
    lastKnownScrollHeight: 1900,
    lastKnownClientHeight: 700,
  });
  assert(releaseOnUserScrollUp === false, '用户主动向上滚动离开底部区域后应立即解除吸附');
}

// 5. 展开正文与收起正文视口锚定：防止长邮件收起高度坍缩时自动跳到最新邮件
{
  // 5a. 核心 Bug 现场：20 封长对话中展开历史第 10 封长邮件（顶部 offset=1500，展开高 3500px，折叠高 520px），
  // 用户下滑读完到该邮件末尾（scrollTop=4340, beforeTop=-2840, beforeBottom=660），点击「收起正文 ▴」。
  // 收起瞬间整个流 scrollHeight 从 6780 坍缩回 3800（视口 800，maxScrollTop=3000），浏览器将 scrollTop 钳制到了最底部 3000（即跳到最新邮件，此时第 10 封 afterTop = 1500 - 3000 = -1500）。
  // computeBodyToggleScrollTop 必须把第 10 封平稳拉回视口 140px~660px（收起/展开按钮留在 y=660 原位），算得 scrollTop = 1500 - 140 = 1360。
  const collapsedScrollTop = computeBodyToggleScrollTop({
    mode: 'collapse',
    scrollTop: 3000, // 已被浏览器错误触底钳制到 maxScrollTop
    scrollHeight: 3800,
    clientHeight: 800,
    beforeTopOffset: -2840,
    beforeBottomOffset: 660,
    afterTopOffset: -1500, // 1500 - 3000
    afterHeight: 520,
  });
  assert(
    collapsedScrollTop === 1360,
    `收起历史长邮件后应精准锚定回该邮件（期望 1360，实际 ${collapsedScrollTop}），严禁跳到最底部最新邮件`
  );

  // 5b. 用户将长邮件末尾滚到视口偏上方（beforeBottom=200）时点击「收起正文 ▴」：
  // rawTop = 200 - 520 = -320 < 16，应自动将折叠卡片顶部夹紧对齐到视口顶部 16px 留白处（scrollTop = 1500 - 16 = 1484），避免整张卡缩进视口上方消失
  const collapsedNearTopClick = computeBodyToggleScrollTop({
    mode: 'collapse',
    scrollTop: 3000,
    scrollHeight: 3800,
    clientHeight: 800,
    beforeTopOffset: -3300,
    beforeBottomOffset: 200,
    afterTopOffset: -1500,
    afterHeight: 520,
  });
  assert(
    collapsedNearTopClick === 1484,
    `在视口上方点击收起时应将折叠卡片顶部对齐 16px 留白（期望 1484，实际 ${collapsedNearTopClick}）`
  );

  // 5c. 收起前邮件顶部原本就在视口内（beforeTop=110 >= 16）：保持顶部固定在 110px 不动，底边自然向上收拢
  const collapsedTopVisible = computeBodyToggleScrollTop({
    mode: 'collapse',
    scrollTop: 1450,
    scrollHeight: 3800,
    clientHeight: 800,
    beforeTopOffset: 110,
    beforeBottomOffset: 790,
    afterTopOffset: 50, // offset=1500, 1500 - 1450 = 50
    afterHeight: 500,
  });
  assert(
    collapsedTopVisible === 1390, // 1500 - 110 = 1390
    `顶部已在视口内收起时应保持消息顶部不动（期望 1390，实际 ${collapsedTopVisible}）`
  );

  // 5d. 点击「展开正文 ▾」（expand）：锁定当前消息顶部视口偏移不变，正文向下自然展开
  const expandedKeepTop = computeBodyToggleScrollTop({
    mode: 'expand',
    scrollTop: 1800, // 假设浏览器误锚定下方节点发生偏移
    scrollHeight: 6780,
    clientHeight: 800,
    beforeTopOffset: 96,
    beforeBottomOffset: 616,
    afterTopOffset: -300, // offset=1500, 1500 - 1800 = -300
    afterHeight: 3500,
  });
  assert(
    expandedKeepTop === 1404, // 1500 - 96 = 1404
    `展开正文时应保持该消息顶部视口位置不变（期望 1404，实际 ${expandedKeepTop}）`
  );

  // 5e. 矮视口（clientHeight=460）下收起高卡片（afterHeight=540 > availHeight）：顶部对齐 16px 留白
  const collapsedShortViewport = computeBodyToggleScrollTop({
    mode: 'collapse',
    scrollTop: 3340,
    scrollHeight: 3800,
    clientHeight: 460,
    beforeTopOffset: -2900,
    beforeBottomOffset: 420,
    afterTopOffset: -1840, // 1500 - 3340
    afterHeight: 540,
  });
  assert(
    collapsedShortViewport === 1484, // 1500 - 16 = 1484
    `矮视口收起高卡片时应将消息顶部对齐 16px（期望 1484，实际 ${collapsedShortViewport}）`
  );

  // 5f. auto 模式（切换排版/关闭译文）：高度大幅缩小时按 collapse 锚定回视口
  const autoShrinkScrollTop = computeBodyToggleScrollTop({
    mode: 'auto',
    scrollTop: 3000,
    scrollHeight: 3800,
    clientHeight: 800,
    beforeTopOffset: -2200,
    beforeBottomOffset: 620,
    afterTopOffset: -1500,
    afterHeight: 420,
  });
  assert(
    autoShrinkScrollTop === 1300, // rawTop = 620 - 420 = 200 -> 1500 - 200 = 1300
    `auto 模式高度大幅缩小时应按收起策略锚定（期望 1300，实际 ${autoShrinkScrollTop}）`
  );
}

// 14. 回归测试：短对话（总可滚高度 <= 110px，例如单封折叠长邮件）用户上滑到顶部后必须立即解除贴底，严禁开合右栏时强拽回底
{
  const shortChatWheelUp = evaluateStickyBottomOnScroll({
    scrollTop: 0,
    scrollHeight: 690,
    clientHeight: 600,
    lastScrollTop: 90,
    lastScrollHeight: 690,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: true,
  });
  assert(
    shortChatWheelUp.stickToBottom === false,
    '短对话中用户主动滚轮上滑至顶部（dist=90 <= 110）必须解除 stickToBottom'
  );

  // 拖动滚动条拇指向上（未触发 wheel 事件但 scrollTop 减小且内容高度未缩水）：同样必须解除贴底
  const shortChatThumbDragUp = evaluateStickyBottomOnScroll({
    scrollTop: 12,
    scrollHeight: 690,
    clientHeight: 600,
    lastScrollTop: 90,
    lastScrollHeight: 690,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: false,
  });
  assert(
    shortChatThumbDragUp.stickToBottom === false,
    '短对话向上拖动滚动条（scrollHeight 未缩水）应解除 stickToBottom'
  );

  // 关闭右栏导致内容变宽高度缩水、浏览器被迫钳制 scrollTop 减小：不应误杀原贴底态
  const rightPaneCloseShrinkClamp = evaluateStickyBottomOnScroll({
    scrollTop: 3200,
    scrollHeight: 3800,
    clientHeight: 600,
    lastScrollTop: 3400,
    lastScrollHeight: 4000,
    lastClientHeight: 600,
    prevStickToBottom: true,
    userScrolledUp: false,
  });
  assert(
    rightPaneCloseShrinkClamp.stickToBottom === true,
    '关闭右栏导致内容高度缩水、浏览器自动钳制 scrollTop 时必须保持贴底态'
  );
}

// 15. 分栏开合/调宽中栏零跳动滚动锚点（bottom / top / message 三态）
{
  const bottomAnchor: PaneResizeScrollAnchor = {
    mode: 'bottom',
    streamKey: 'k1',
    settleUntil: Date.now() + 500,
  };
  assert(
    computePaneResizeAnchorScrollTop({
      anchor: bottomAnchor,
      currentScrollTop: 3200,
      scrollHeight: 4180,
      clientHeight: 600,
    }) === 3580,
    'bottom 锚点在右栏打开内容折行增高时应实时紧贴新底部'
  );

  const topAnchor: PaneResizeScrollAnchor = {
    mode: 'top',
    streamKey: 'k1',
    settleUntil: Date.now() + 500,
  };
  assert(
    computePaneResizeAnchorScrollTop({
      anchor: topAnchor,
      currentScrollTop: 48,
      scrollHeight: 740,
      clientHeight: 600,
    }) === 0,
    'top 锚点在右栏开关期间应牢牢锁定 scrollTop=0'
  );

  const msgAnchor: PaneResizeScrollAnchor = {
    mode: 'message',
    streamKey: 'k1',
    anchorMessageId: 108,
    beforeTopOffset: 42,
    settleUntil: Date.now() + 500,
  };
  // 打开右栏使上方 10 条历史消息折行增高 165px，锚点消息被推下至 207px：需补偿 +165px 回原位 42px
  assert(
    computePaneResizeAnchorScrollTop({
      anchor: msgAnchor,
      currentScrollTop: 1200,
      scrollHeight: 4200,
      clientHeight: 600,
      currentAnchorTopOffset: 207,
    }) === 1365,
    'message 锚点应精确抵消上方消息折行高度变化，保证当前阅读消息 0px 漂移'
  );
}

// 16. 折叠富文本消息滞回判定：防止右栏开合 zoom/折行微变导致折叠态在临界高度反复翻转
{
  // 首次 700px > 680px 进入折叠态
  const entered = resolveStableRichCollapseState({
    collapsible: true,
    forceCollapsible: false,
    measuredHeight: 700,
    collapseTriggerHeight: 680,
    collapseMaxHeight: 540,
    prevIsLong: false,
  });
  assert(entered === true, '超过 collapseTriggerHeight 应进入折叠态');

  // 打开右栏 zoom 后视觉高度降为 560px（低于 680px 但高于 540 - 16 = 524px）：必须维持折叠态不闪跳展开
  const stayedCollapsed = resolveStableRichCollapseState({
    collapsible: true,
    forceCollapsible: false,
    measuredHeight: 560,
    collapseTriggerHeight: 680,
    collapseMaxHeight: 540,
    prevIsLong: true,
  });
  assert(
    stayedCollapsed === true,
    '已折叠消息在滞回缓冲带内（524 < h <= 680）应保持折叠，杜绝开关右栏反复翻转'
  );

  // 当内容确实缩至 500px <= 524px（无需裁切）时才释放折叠态
  const released = resolveStableRichCollapseState({
    collapsible: true,
    forceCollapsible: false,
    measuredHeight: 500,
    collapseTriggerHeight: 680,
    collapseMaxHeight: 540,
    prevIsLong: true,
  });
  assert(released === false, '视觉高度远低于折叠上限时应自然释放折叠态');
}

// 17. 会话切换防黑框闪烁：延迟阈值合理 + 新邮件到达仅精准失效受影响会话缓存，保留其余联系人瞬开热缓存
{
  assert(
    TG_STREAM_LOADING_DELAY_MS >= 120 && TG_STREAM_LOADING_DELAY_MS <= 300,
    '延迟加载门槛应落在 120~300ms 区间，过滤本地 SQLite 毫秒级查询闪烁'
  );

  const cache = createTGStreamSnapshotCache<{ id: number }>(10);
  cache.set('sender:google@accounts.google.com|scope:0|filter:all|q:', {
    items: [{ id: 1 }],
    total: 1,
  });
  cache.set('sender:claude@email.claude.com|scope:0|filter:all|q:', {
    items: [{ id: 2 }],
    total: 1,
  });
  cache.set('channel:3|scope:3|filter:all|q:', {
    items: [{ id: 3 }],
    total: 1,
  });
  cache.set('otp_bot|scope:0|filter:otp|q:', {
    items: [{ id: 4 }],
    total: 1,
  });

  // 收到非验证码的 Google 新邮件（账号 3）：仅失效 Google、频道 3，保留 Claude 与 OTP Bot 缓存
  const removedNonOtp = cache.invalidateMatching((key) =>
    shouldInvalidateStreamKeyForIncomingMessage({
      streamKey: key,
      senderKey: 'google@accounts.google.com',
      accountId: 3,
      hasOtpCode: false,
    })
  );
  assert(removedNonOtp === 2, '非验证码新邮件应仅精准失效目标发件人与所属频道 2 项缓存');
  assert(
    cache.get('sender:google@accounts.google.com|scope:0|filter:all|q:') === undefined &&
      cache.get('channel:3|scope:3|filter:all|q:') === undefined,
    '受影响的发件人与频道缓存应被清除'
  );
  assert(
    cache.get('sender:claude@email.claude.com|scope:0|filter:all|q:')?.items[0].id === 2 &&
      cache.get('otp_bot|scope:0|filter:otp|q:')?.items[0].id === 4,
    '无关联系人与未命中验证码的 OTP Bot 缓存必须完好保留，维持 0ms 瞬开'
  );

  // 收到带验证码的新邮件：应同时失效 otp_bot 缓存
  const removedOtp = cache.invalidateMatching((key) =>
    shouldInvalidateStreamKeyForIncomingMessage({
      streamKey: key,
      senderKey: 'verify@example.com',
      accountId: 5,
      hasOtpCode: true,
    })
  );
  assert(
    removedOtp === 1 && cache.get('otp_bot|scope:0|filter:otp|q:') === undefined,
    '含验证码的新邮件应精准失效 otp_bot 缓存'
  );
}

// 18. 阅读锚点滚动补偿：上方内容撑高/收缩时保持当前阅读消息视觉位置不变
{
  const anchor: ReadingScrollAnchor = {
    streamKey: 'k1',
    messageId: 42,
    topOffset: -350,
  };
  // 上方富文本/图片撑高 500px，锚点消息被推下至 +150：scrollTop 同步 +500
  assert(
    computeReadingAnchorScrollTop({
      anchor,
      currentScrollTop: 1000,
      scrollHeight: 5000,
      clientHeight: 600,
      currentAnchorTopOffset: 150,
    }) === 1500,
    '锚点上方内容撑高时 scrollTop 应正向补偿，保持阅读位置不漂移'
  );

  // 上方内容收缩：锚点从 topOffset 100 上移至 -50，scrollTop 应反向补偿 -150
  const shrinkAnchor: ReadingScrollAnchor = {
    streamKey: 'k1',
    messageId: 42,
    topOffset: 100,
  };
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 1000,
      scrollHeight: 5000,
      clientHeight: 600,
      currentAnchorTopOffset: -50,
    }) === 850,
    '锚点上方内容收缩时 scrollTop 应反向补偿'
  );

  // 漂移 < 1px（如仅下方内容增长）：无需补偿返回 null
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 1000,
      scrollHeight: 5200,
      clientHeight: 600,
      currentAnchorTopOffset: 100.4,
    }) === null,
    '锚点漂移小于 1px 时应返回 null 避免无意义滚动'
  );

  // 夹紧到 [0, maxScrollTop]
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 100,
      scrollHeight: 5000,
      clientHeight: 600,
      currentAnchorTopOffset: -500,
    }) === 0,
    '正向补偿后低于 0 时应夹紧到 0'
  );
  assert(
    computeReadingAnchorScrollTop({
      anchor,
      currentScrollTop: 1300,
      scrollHeight: 2000,
      clientHeight: 600,
      currentAnchorTopOffset: 150,
    }) === 1400,
    '补偿后超过 maxScrollTop 时应夹紧到最大可滚位置'
  );

  // 隐藏态或锚点偏移无效时返回 null
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 1000,
      scrollHeight: 5000,
      clientHeight: 0,
      currentAnchorTopOffset: 200,
    }) === null,
    'clientHeight <= 0 应返回 null'
  );
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 1000,
      scrollHeight: 5000,
      clientHeight: 600,
      currentAnchorTopOffset: null,
    }) === null,
    'currentAnchorTopOffset 为 null 应返回 null'
  );
  assert(
    computeReadingAnchorScrollTop({
      anchor: shrinkAnchor,
      currentScrollTop: 1000,
      scrollHeight: 5000,
      clientHeight: 600,
      currentAnchorTopOffset: Number.NaN,
    }) === null,
    'currentAnchorTopOffset 为 NaN 应返回 null'
  );
}

// 19. 会话切换短窗保帧与零串台决策（resolveTGStreamPresentation）
{
  assert(
    TG_CROSS_CHAT_HOLD_MS > 0 && TG_CROSS_CHAT_HOLD_MS < TG_STREAM_LOADING_DELAY_MS,
    '短窗保帧时长应小于延迟加载胶囊阈值，确保超时后无缝衔接加载提示'
  );
  const prevMsgs = [{ id: 101 }, { id: 102 }];
  const cachedMsgs = [{ id: 201 }];

  // 跨会话切入且未命中缓存、处于宽限期内：消息流保帧淡降，但 streamReady=false 且详情面板不串台
  const holding = resolveTGStreamPresentation({
    targetStreamKey: 'sender:x|scope:0|filter:all|q:',
    activeChatIdentity: 'sender:x',
    loadedStreamKey: 'sender:vercel|scope:0|filter:all|q:',
    messagesChatIdentity: 'sender:vercel',
    messagesDesc: prevMsgs,
    totalChatMessages: 2,
    fallbackTotal: 3,
    loadingChat: true,
    crossChatHoldExpired: false,
  });
  assert(holding.isCrossChatHolding === true, '宽限期内应开启跨会话保帧过渡');
  assert(holding.effectiveMessagesDesc === prevMsgs, '保帧期消息流保留上一会话避免闪黑');
  assert(holding.inspectorMessagesDesc.length === 0, '保帧期右侧详情栏严禁泄露旧会话消息');
  assert(holding.effectiveStreamReady === false, '保帧期流未就绪，禁止提前贴底盖章');
  assert(holding.effectiveLoadingChat === true, '保帧期仍处于加载态');

  // 超过宽限期仍未返回：立即释放旧消息，进入等待加载态
  const expired = resolveTGStreamPresentation({
    targetStreamKey: 'sender:x|scope:0|filter:all|q:',
    activeChatIdentity: 'sender:x',
    loadedStreamKey: 'sender:vercel|scope:0|filter:all|q:',
    messagesChatIdentity: 'sender:vercel',
    messagesDesc: prevMsgs,
    totalChatMessages: 2,
    fallbackTotal: 3,
    loadingChat: true,
    crossChatHoldExpired: true,
  });
  assert(expired.isCrossChatHolding === false, '宽限期到期后应退出保帧');
  assert(expired.effectiveMessagesDesc.length === 0, '宽限期到期后应清空旧消息');
  assert(expired.effectiveStreamReady === false, '宽限期到期后仍未就绪');

  // 命中缓存：立即关闭保帧并 0ms 呈现目标会话
  const cachedHit = resolveTGStreamPresentation({
    targetStreamKey: 'sender:x|scope:0|filter:all|q:',
    activeChatIdentity: 'sender:x',
    loadedStreamKey: 'sender:vercel|scope:0|filter:all|q:',
    messagesChatIdentity: 'sender:vercel',
    messagesDesc: prevMsgs,
    totalChatMessages: 2,
    cachedSnapshot: { items: cachedMsgs, total: 1 },
    fallbackTotal: 3,
    loadingChat: false,
    crossChatHoldExpired: false,
  });
  assert(cachedHit.isCrossChatHolding === false, '命中缓存时不得进入旧会话保帧');
  assert(cachedHit.effectiveStreamReady === true, '命中缓存时应立即标记就绪');
  assert(cachedHit.effectiveMessagesDesc === cachedMsgs, '命中缓存时立即返回目标消息');
  assert(cachedHit.inspectorMessagesDesc === cachedMsgs, '命中缓存时详情栏同步使用目标消息');
}

// 20. 按 HTML 预算首屏优先水合（computeBudgetedRichHydrationSet）：兼顾短气泡上方可见大卡片零延迟与重型多封 HTML 零卡顿
{
  assert(TG_PRIORITIZE_TAIL_COUNT === 5, '首屏扫描窗口应覆盖最后 5 条消息');

  // 场景 A：3 条消息（[30KB 富文本大卡片, 纯文本验证码气泡, 纯文本留言回复气泡]）-> 第 0 条大卡片必须首帧同步水合
  const shortMixed = [
    { has_html: true, html_body: 'x'.repeat(30_000) },
    { has_html: false, html_body: '' },
    { has_html: false, html_body: '' },
  ];
  const shortSet = computeBudgetedRichHydrationSet(shortMixed);
  assert(
    shortSet.has(0) && shortSet.has(1) && shortSet.has(2),
    '底部短纯文本不消耗富文本预算，上方首张 30KB 富文本大卡片必须首帧同步水合'
  );

  // 场景 B：16 封每封 35KB 的重型富文本会话（总计 560KB，如真实 X / 营销通知会话）-> 首帧仅同步水合最底部 1 封，其余交由分帧队列逐帧水合
  const heavyRich = Array.from({ length: 16 }, () => ({
    has_html: true,
    html_body: 'h'.repeat(35_000),
  }));
  const heavySet = computeBudgetedRichHydrationSet(heavyRich);
  assert(
    heavySet.has(15) && heavySet.size === 1,
    '每封 35KB 的重型多封富文本会话首帧仅同步水合最新 1 封，杜绝主线程百毫秒卡死'
  );

  // 场景 C：中等富文本（每封 18KB）-> 累计 <= 48KB 且 <= 2 封，同步水合最后 2 封
  const mediumRich = Array.from({ length: 8 }, () => ({
    has_html: true,
    html_body: 'm'.repeat(18_000),
  }));
  const mediumSet = computeBudgetedRichHydrationSet(mediumRich);
  assert(
    mediumSet.has(7) && mediumSet.has(6) && mediumSet.size === 2,
    '中等体积富文本在 48KB 预算内同步水合最新 2 封'
  );

  // 场景 D：兜底下标函数
  assert(
    shouldPrioritizeTGMessageHydration({ idx: 36, totalCount: 40 }) === true &&
      shouldPrioritizeTGMessageHydration({ idx: 34, totalCount: 40 }) === false,
    '轻量下标兜底窗口校验正确'
  );
  assert(
    shouldPrioritizeTGMessageHydration({ idx: 11, totalCount: 40, focusedIndex: 12 }) === true &&
      shouldPrioritizeTGMessageHydration({ idx: 10, totalCount: 40, focusedIndex: 12 }) === false,
    '聚焦半径 ±1 校验正确'
  );
}

// 21. 渲染作用域与快照等值回归守卫（消灭缓存切回时 setRenderScope 误杀主卡片 Shadow DOM 闪空 1 帧与二次无效重绘）
{
  // 命中缓存（非跨会话保帧态）：即便 messagesChatIdentity 尚为旧会话，作用域也必须立即跟随 activeChatIdentity
  assert(
    resolveTGRenderScopeIdentity({
      isCrossChatHolding: false,
      activeChatIdentity: 'sender:system@vercel.com',
      messagesChatIdentity: 'sender:verify@x.com',
    }) === 'sender:system@vercel.com',
    '非保帧态下渲染作用域必须立即对齐 activeChatIdentity，避免误杀新会话刚挂载的 Shadow DOM'
  );

  // 跨会话短窗保帧态：页面上展示的仍是旧会话消息，作用域维持旧 messagesChatIdentity 保护保帧内容
  assert(
    resolveTGRenderScopeIdentity({
      isCrossChatHolding: true,
      activeChatIdentity: 'sender:verify@x.com',
      messagesChatIdentity: 'sender:system@vercel.com',
    }) === 'sender:system@vercel.com',
    '跨会话保帧态应保持旧会话作用域'
  );

  const snapA = [
    { id: 1, is_read: true, is_starred: false, subject: 'Hi', html_body: '<p>a</p>', text_body: 'a' },
    { id: 2, is_read: true, is_starred: true, subject: 'OTP', html_body: '<p>123</p>', text_body: '123' },
  ];
  const snapASame = snapA.map((x) => ({ ...x }));
  const snapADiffRead = [{ ...snapA[0], is_read: false }, { ...snapA[1] }];
  assert(
    areTGStreamMessageSnapshotsEqual(snapA, snapASame) === true,
    '字段完全一致的后台对账快照应判为相等以跳过无效重绘'
  );
  assert(
    areTGStreamMessageSnapshotsEqual(snapA, snapADiffRead) === false,
    '已读状态变化时必须识别差异并触发更新'
  );
}

console.log('tgScrollState tests passed');
