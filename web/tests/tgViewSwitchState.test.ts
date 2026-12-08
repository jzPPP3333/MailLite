import {
  resolveInitialTGViewMode,
  resolveViewModeForSelectedChat,
  resolveViewModeTransition,
  shouldClearChatOnQuickFilterChange,
  shouldClearEmptyScopedSenderChat,
  shouldClearSenderOnCategoryChange,
  shouldClearSenderOnCustomFolderChange,
} from '../src/utils/tgViewSwitchState.ts';
import type { SenderThread, TGCustomFolder } from '../src/api/client.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function mockSenderThread(overrides: Partial<SenderThread> = {}): SenderThread {
  return {
    sender_key: 'alice@example.com',
    sender_name: 'Alice',
    sender_address: 'alice@example.com',
    category: 'people',
    category_override: '',
    scene: 'people',
    scene_override: '',
    folder_ids: [10],
    is_pinned: false,
    is_muted: false,
    is_archived: false,
    total_count: 5,
    unread_count: 1,
    otp_count: 0,
    outbound_count: 1,
    starred_count: 0,
    account_count: 1,
    last_message_id: 100,
    last_account_id: 1,
    last_account_email: 'box1@example.com',
    last_account_name: 'Box 1',
    last_account_provider: 'gmail',
    last_direction: 'inbound',
    last_subject: 'Hello',
    last_snippet: 'Hi there',
    last_otp_code: '',
    last_verify_url: '',
    last_received_at: '2026-12-08T10:00:00Z',
    last_is_read: false,
    last_is_starred: false,
    last_has_attachments: false,
    ...overrides,
  };
}

// 1. 核心 Bug 现场：从「所有聊天 (sender)」切换到「按邮箱频道查看 (channel)」，右栏原本打开的联系人会话必须立即清退联动
{
  const toChannel = resolveViewModeTransition({
    prevMode: 'sender',
    nextMode: 'channel',
    activeChat: {
      kind: 'sender',
      senderKey: 'alice@example.com',
      senderName: 'Alice',
      senderAddress: 'alice@example.com',
    },
    folder: 'unread',
    accountScopeId: 2,
  });

  assert(
    toChannel.clearedActiveChat === true && toChannel.nextActiveChat === null,
    '切到按邮箱频道查看时，右栏不得继续残留旧联系人对话'
  );
  assert(
    toChannel.nextFolder === 'all',
    '切到按邮箱频道查看时，应清除在频道顶栏不可见的旧子筛选 folder'
  );
}

// 2. 核心 Bug 反向现场：从「按邮箱频道查看 (channel)」切回「所有聊天/所有邮箱 (sender)」，右栏原本打开的邮箱频道必须立即清退联动
{
  const backToSender = resolveViewModeTransition({
    prevMode: 'channel',
    nextMode: 'sender',
    activeChat: { kind: 'channel', accountId: 2 },
    folder: 'all',
    accountScopeId: 2,
  });

  assert(
    backToSender.clearedActiveChat === true && backToSender.nextActiveChat === null,
    '从邮箱频道切回所有聊天时，右栏不得继续残留单邮箱频道视图'
  );
  assert(
    backToSender.nextAccountScopeId === 0,
    '从邮箱频道切回所有聊天时，应自动恢复为全部邮箱范围 (accountScopeId=0)'
  );
}

// 3. 置顶常驻的「验证码速递 Bot」在两种视图下均存在，切换视图模式时予以保留
{
  const keepOtpBot = resolveViewModeTransition({
    prevMode: 'sender',
    nextMode: 'channel',
    activeChat: { kind: 'otp_bot' },
    folder: 'all',
    accountScopeId: 1,
  });

  assert(
    keepOtpBot.clearedActiveChat === false &&
      keepOtpBot.nextActiveChat?.kind === 'otp_bot',
    '切换视图模式时应保留跨视图共用的验证码速递 Bot'
  );
}

// 4. URL 深链与 ⌘K 选择目标反向对齐左栏视图模式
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

// 5. 切换单邮箱范围后，若原联系人在新邮箱下无任何往来（0 封），应清退避免悬挂空会话；有搜索词或全部邮箱模式则不误清
{
  const senderChat = {
    kind: 'sender' as const,
    senderKey: 'only-box1@example.com',
    senderName: 'Only Box 1',
    senderAddress: 'only-box1@example.com',
  };
  assert(
    shouldClearEmptyScopedSenderChat({
      activeChat: senderChat,
      accountScopeId: 2,
      chatSearch: '',
      fetchedTotal: 0,
    }) === true,
    '切换到单邮箱 2 且该联系人在邮箱 2 下 0 封邮件时，右栏应自动退出该异箱会话'
  );
  assert(
    shouldClearEmptyScopedSenderChat({
      activeChat: senderChat,
      accountScopeId: 2,
      chatSearch: 'keyword-not-found',
      fetchedTotal: 0,
    }) === false,
    '会话内搜索词未命中时不应误关当前会话'
  );
  assert(
    shouldClearEmptyScopedSenderChat({
      activeChat: senderChat,
      accountScopeId: 0,
      chatSearch: '',
      fetchedTotal: 0,
    }) === false,
    '全部邮箱模式下新建空白收件人会话不应被误清'
  );
}

// 6. 左栏切换「人物 / 订阅」分类、快捷筛选（验证码 / 星标 / 未读）及自定义文件夹时的右栏联动
{
  const aliceChat = {
    kind: 'sender' as const,
    senderKey: 'alice@example.com',
    senderName: 'Alice',
    senderAddress: 'alice@example.com',
  };
  const aliceThread = mockSenderThread({
    category: 'people',
    folder_ids: [10],
    otp_count: 0,
    starred_count: 0,
    unread_count: 0,
  });

  assert(
    shouldClearSenderOnCategoryChange({
      nextCategory: 'feeds',
      activeChat: aliceChat,
      resolvedCategory: aliceThread.category,
    }) === true,
    '左栏切到「订阅」而右栏当前为「人物」会话时应清退右栏'
  );
  assert(
    shouldClearSenderOnCategoryChange({
      nextCategory: 'people',
      activeChat: aliceChat,
      resolvedCategory: aliceThread.category,
    }) === false,
    '左栏切到「人物」且右栏当前即为「人物」会话时应保留右栏'
  );

  assert(
    shouldClearChatOnQuickFilterChange({
      nextFolder: 'otp',
      activeChat: aliceChat,
      currentSenderThread: aliceThread,
      hasUnreadInLoadedMessages: false,
    }) === true,
    '左栏切到「验证码」筛选而当前会话无任何验证码时应清退右栏'
  );

  const folder20: TGCustomFolder = {
    id: 20,
    name: 'Work Box',
    icon: 'briefcase',
    color: 'blue',
    sort_order: 1,
    account_ids: [2],
    sender_keys: [],
    patterns: [],
    thread_count: 3,
    unread_count: 1,
  };
  assert(
    shouldClearSenderOnCustomFolderChange({
      nextFolderId: 20,
      activeChat: aliceChat,
      currentSenderThread: aliceThread,
      targetFolder: folder20,
    }) === true,
    '左栏切到按邮箱归类的自定义文件夹 20 而当前会话不在 folder_ids 中时应清退右栏'
  );
  assert(
    shouldClearSenderOnCustomFolderChange({
      nextFolderId: 10,
      activeChat: aliceChat,
      currentSenderThread: aliceThread,
      targetFolder: undefined,
    }) === false,
    '左栏切到当前会话所属的自定义文件夹 10 时应保留右栏'
  );
}

console.log('tgViewSwitchState tests passed');
