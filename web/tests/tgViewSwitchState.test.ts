import {
  resolveInitialTGViewMode,
  resolveRoomAccountScopeOnSidebarChange,
  resolveViewModeForSelectedChat,
  resolveViewModeTransition,
  shouldFallbackEmptyScopedRoom,
} from '../src/utils/tgViewSwitchState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 方案 A 核心：从「所有聊天 (sender)」切换到「按邮箱频道查看 (channel)」，右栏已打开的联系人会话保持不动（手动点选新频道再换）
{
  const aliceChat = {
    kind: 'sender' as const,
    senderKey: 'alice@example.com',
    senderName: 'Alice',
    senderAddress: 'alice@example.com',
  };
  const toChannel = resolveViewModeTransition({
    prevMode: 'sender',
    nextMode: 'channel',
    activeChat: aliceChat,
    folder: 'unread',
    accountScopeId: 2,
  });

  assert(
    toChannel.clearedActiveChat === false &&
      toChannel.nextActiveChat === aliceChat,
    '切到按邮箱频道查看时，右栏当前正在阅读的联系人对话应保持不动'
  );
  assert(
    toChannel.nextFolder === 'all',
    '切到按邮箱频道查看时，应清除在频道顶栏不可见的旧子筛选 folder'
  );
}

// 2. 反向切换：从「按邮箱频道查看 (channel)」切回「所有聊天 (sender)」，右栏已打开的邮箱频道同样保持不动，左栏恢复全部邮箱范围
{
  const chChat = { kind: 'channel' as const, accountId: 2 };
  const backToSender = resolveViewModeTransition({
    prevMode: 'channel',
    nextMode: 'sender',
    activeChat: chChat,
    folder: 'all',
    accountScopeId: 2,
  });

  assert(
    backToSender.clearedActiveChat === false &&
      backToSender.nextActiveChat === chChat,
    '从邮箱频道切回所有聊天时，右栏已打开的频道应保持不动直至用户手动点击新会话'
  );
  assert(
    backToSender.nextAccountScopeId === 0,
    '从邮箱频道切回所有聊天时，左栏应自动恢复为全部邮箱范围 (accountScopeId=0)'
  );
}

// 3. URL 深链与 ⌘K 选择目标反向对齐左栏视图模式
{
  assert(
    resolveInitialTGViewMode('sender', { kind: 'channel', accountId: 3 }) ===
      'channel',
    'URL 携带 ?channel=3 时首屏左栏应自动对齐为 channel 模式'
  );
  assert(
    resolveInitialTGViewMode('channel', {
      kind: 'sender',
      senderKey: 'bob@example.com',
      senderName: 'Bob',
      senderAddress: 'bob@example.com',
    }) === 'sender',
    'URL 携带 ?sender=bob 时首屏左栏应自动对齐为 sender 模式'
  );
  assert(
    resolveViewModeForSelectedChat('sender', {
      kind: 'channel',
      accountId: 1,
    }) === 'channel',
    '⌘K 直接选中邮箱频道时左栏应同步切到 channel 模式'
  );
}

// 4. 左栏切换多邮箱胶囊时的 0ms 异箱会话保护：仅属邮箱 1 的会话在左栏点邮箱 2 时不刷空；跨邮箱共有会话正常按邮箱 2 过滤
{
  const aliceOnlyBox1 = {
    kind: 'sender' as const,
    senderKey: 'alice@example.com',
    senderName: 'Alice',
    senderAddress: 'alice@example.com',
  };

  const keepUnscopedForBox2 = resolveRoomAccountScopeOnSidebarChange({
    nextSidebarAccountScopeId: 2,
    currentRoomAccountScopeId: 0,
    activeChat: aliceOnlyBox1,
    loadedChatIdentity: 'sender:alice@example.com',
    activeChatIdentity: 'sender:alice@example.com',
    loadedMessagesAccountIds: [1, 1, 1],
    loadedMessagesCount: 3,
    totalChatMessages: 3,
    chatSearch: '',
  });
  assert(
    keepUnscopedForBox2 === 0,
    '右栏联系人仅在邮箱 1 有邮件时，左栏切到邮箱 2 应 0ms 保持右栏 roomScope=0 不被刷成空会话'
  );

  const applyScopeForSharedContact = resolveRoomAccountScopeOnSidebarChange({
    nextSidebarAccountScopeId: 2,
    currentRoomAccountScopeId: 0,
    activeChat: {
      kind: 'sender',
      senderKey: 'noreply@github.com',
      senderName: 'GitHub',
      senderAddress: 'noreply@github.com',
    },
    loadedChatIdentity: 'sender:noreply@github.com',
    activeChatIdentity: 'sender:noreply@github.com',
    loadedMessagesAccountIds: [1, 2, 1],
    loadedMessagesCount: 3,
    totalChatMessages: 3,
    chatSearch: '',
  });
  assert(
    applyScopeForSharedContact === 2,
    '跨邮箱共有联系人在左栏切到邮箱 2 时应同步过滤展示邮箱 2 的往来邮件'
  );

  assert(
    shouldFallbackEmptyScopedRoom({
      activeChat: aliceOnlyBox1,
      roomAccountScopeId: 2,
      chatSearch: '',
      fetchedTotal: 0,
    }) === true,
    '超长对话或跨单邮箱直切返回 0 封时应触发回退保留原会话消息'
  );
  assert(
    shouldFallbackEmptyScopedRoom({
      activeChat: aliceOnlyBox1,
      roomAccountScopeId: 2,
      chatSearch: 'not-exist',
      fetchedTotal: 0,
    }) === false,
    '携带会话内搜索词未命中时不应误触发邮箱范围回退'
  );
}

console.log('tgViewSwitchState tests passed');
