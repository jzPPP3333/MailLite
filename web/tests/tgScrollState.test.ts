import {
  buildTGStreamScopeKey,
  decideStreamLayoutScrollAction,
  resolveActiveRoomStreamSnapshot,
  shouldKeepStickToBottomOnScroll,
  type StreamScrollTrackerState,
} from '../src/utils/tgScrollState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 还原核心 Bug 现场：从无滚动条短对话（雪山，2 封邮件，scrollTop=0）切换到长对话（Microsoft，24 封邮件）
// 父组件 useEffect 尚未置位 loadingChat=true 的首帧渲染期，必须阻断提前消费 settledScopeKey，并在新消息到达帧可靠置底
{
  const shortIdentity = 'sender:254674432@qq.com';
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

  // Render #1：activeChat 已切到 Microsoft，但父组件 useEffect 尚未触发 loadChatMessages（loadingChat 仍为 false，messagesDesc 仍是雪山的 2 封）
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

console.log('tgScrollState tests passed');
