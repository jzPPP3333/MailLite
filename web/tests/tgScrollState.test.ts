import {
  buildTGStreamScopeKey,
  computeBodyToggleScrollTop,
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

console.log('tgScrollState tests passed');
