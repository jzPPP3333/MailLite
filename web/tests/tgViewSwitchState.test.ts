import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectThreadAccountIds,
  formatAccountCompactLabel,
  resolveAccountCompactLabel,
  resolveInitialTGViewMode,
  resolveRoomAccountScopeOnSidebarChange,
  resolveRoomAndSidebarScopeChange,
  resolveViewModeForSelectedChat,
  resolveViewModeTransition,
  shouldFallbackEmptyScopedRoom,
  shouldSuppressDuplicateEmailSubtitle,
  splitCompactLabelParts,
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

// 5. 跨邮箱联系人：即使刚切回全部邮箱且内存快照尚未同步 (isLiveStreamSynced=false)，切向第二个账号也应立即生效不被误吞
{
  const sharedPeer = {
    kind: 'sender' as const,
    senderKey: 'peer@example.com',
    senderName: 'peer@example.com',
    senderAddress: 'peer@example.com',
  };
  const viaAuthoritativeIds = resolveRoomAccountScopeOnSidebarChange({
    nextSidebarAccountScopeId: 2,
    currentRoomAccountScopeId: 0,
    activeChat: sharedPeer,
    loadedChatIdentity: 'sender:peer@example.com',
    activeChatIdentity: 'sender:peer@example.com',
    loadedMessagesAccountIds: [1, 1, 1],
    loadedMessagesCount: 3,
    totalChatMessages: 3,
    chatSearch: '',
    isLiveStreamSynced: false,
    threadAccountIds: [1, 2],
  });
  assert(
    viaAuthoritativeIds === 2,
    '后端权威 threadAccountIds 含账号 2 时，左栏切向账号 2 必须立即生效'
  );

  const withoutAuthoritativeUnsynced = resolveRoomAccountScopeOnSidebarChange({
    nextSidebarAccountScopeId: 2,
    currentRoomAccountScopeId: 0,
    activeChat: sharedPeer,
    loadedChatIdentity: 'sender:peer@example.com',
    activeChatIdentity: 'sender:peer@example.com',
    loadedMessagesAccountIds: [1, 1, 1],
    loadedMessagesCount: 3,
    totalChatMessages: 3,
    chatSearch: '',
    isLiveStreamSynced: false,
  });
  assert(
    withoutAuthoritativeUnsynced === 2,
    'isLiveStreamSynced=false 时不得拿旧作用域缓存误判联系人不含账号 2'
  );

  const singleBoxOnly = resolveRoomAccountScopeOnSidebarChange({
    nextSidebarAccountScopeId: 2,
    currentRoomAccountScopeId: 1,
    activeChat: sharedPeer,
    loadedChatIdentity: 'sender:peer@example.com',
    activeChatIdentity: 'sender:peer@example.com',
    loadedMessagesAccountIds: [1, 1],
    loadedMessagesCount: 2,
    totalChatMessages: 2,
    chatSearch: '',
    isLiveStreamSynced: true,
    threadAccountIds: [1],
  });
  assert(
    singleBoxOnly === 0,
    '权威 threadAccountIds 仅含账号 1 时切去账号 2 应 0ms 回到 0 避免空屏闪烁'
  );
}

// 6. 顶栏漏斗切换与左栏联动 + 重复邮箱副标题判重 + 同前缀账号短标签消歧
{
  const fromAllToAcc2 = resolveRoomAndSidebarScopeChange({
    nextAccountId: 2,
    currentSidebarAccountScopeId: 0,
    currentRoomAccountScopeId: 0,
  });
  assert(
    fromAllToAcc2.nextRoomAccountScopeId === 2 &&
      fromAllToAcc2.nextSidebarAccountScopeId === 0,
    '左栏处于全部邮箱时，右栏顶栏漏斗选账号 2 仅过滤右栏不打断左栏全局列表'
  );

  const switchAcc1ToAcc2 = resolveRoomAndSidebarScopeChange({
    nextAccountId: 2,
    currentSidebarAccountScopeId: 1,
    currentRoomAccountScopeId: 1,
  });
  assert(
    switchAcc1ToAcc2.nextRoomAccountScopeId === 2 &&
      switchAcc1ToAcc2.nextSidebarAccountScopeId === 2,
    '左右均锁在账号 1 时，右栏顶栏漏斗切到账号 2 应联动更新左右范围'
  );

  const clearIndependentRoom = resolveRoomAndSidebarScopeChange({
    nextAccountId: 0,
    currentSidebarAccountScopeId: 3,
    currentRoomAccountScopeId: 1,
  });
  assert(
    clearIndependentRoom.nextRoomAccountScopeId === 0 &&
      clearIndependentRoom.nextSidebarAccountScopeId === 3,
    '清除右栏账号 1 过滤时，若左栏在账号 3 则不应误清左栏'
  );

  assert(
    shouldSuppressDuplicateEmailSubtitle(
      'peer@example.com',
      'Peer@example.com'
    ) === true,
    '主标题与副标题邮箱大小写无关相同时应判重隐藏重复邮箱'
  );
  assert(
    shouldSuppressDuplicateEmailSubtitle('设计合作方', 'peer@example.com') ===
      false,
    '主标题为自定义备注或人名时应保留下方邮箱地址'
  );

  const mergedIds = collectThreadAccountIds([2, 1], [3, 2, 0]);
  assert(
    mergedIds.join(',') === '1,2,3',
    'collectThreadAccountIds 应合并去重并升序排列'
  );

  const collisionAccounts = [
    { id: 1, email: 'alice@gmail.com', display_name: '' },
    { id: 2, email: 'alice@outlook.com', display_name: '' },
    { id: 3, email: 'bob@icloud.com', display_name: '工作主箱' },
  ];
  assert(
    formatAccountCompactLabel(collisionAccounts[0], collisionAccounts) ===
      'alice@gmail.com' &&
      formatAccountCompactLabel(collisionAccounts[1], collisionAccounts) ===
        'alice@outlook.com' &&
      formatAccountCompactLabel(collisionAccounts[2], collisionAccounts) ===
        '工作主箱',
    '无备注且同前缀账号应自动展示完整邮箱消歧，有备注账号优先展示备注'
  );

  const displayNameCollisionAccounts = [
    { id: 10, email: 'alice@gmail.com', display_name: '' },
    { id: 11, email: 'work@company.com', display_name: 'Alice' },
    { id: 12, email: 'charlie@icloud.com', display_name: '' },
  ];
  assert(
    formatAccountCompactLabel(
      displayNameCollisionAccounts[0],
      displayNameCollisionAccounts
    ) === 'alice@gmail.com' &&
      formatAccountCompactLabel(
        displayNameCollisionAccounts[1],
        displayNameCollisionAccounts
      ) === 'Alice' &&
      formatAccountCompactLabel(
        displayNameCollisionAccounts[2],
        displayNameCollisionAccounts
      ) === 'charlie',
    '无备注账号的邮箱前缀若与其他账号的 display_name 大小写无关撞名，应展示完整邮箱消歧'
  );

  // 用户真实反馈场景：hadeweix@outlook.com 与 hadeweix@foxmail.com 同用户名不同后缀，加上不撞名的 unique_dev@qq.com
  const feedbackAccounts = [
    { id: 101, email: 'hadeweix@outlook.com', display_name: '' },
    { id: 102, email: 'hadeweix@foxmail.com', display_name: '' },
    { id: 103, email: 'unique_dev@qq.com', display_name: '' },
  ];
  assert(
    resolveAccountCompactLabel(
      { accountId: 101, accountEmail: 'hadeweix@outlook.com', accountName: '' },
      feedbackAccounts
    ) === 'hadeweix@outlook.com' &&
      resolveAccountCompactLabel(
        { accountId: 102, accountEmail: 'hadeweix@foxmail.com', accountName: '' },
        feedbackAccounts
      ) === 'hadeweix@foxmail.com' &&
      resolveAccountCompactLabel(
        { accountId: 103, accountEmail: 'unique_dev@qq.com', accountName: '' },
        feedbackAccounts
      ) === 'unique_dev',
    '同用户名不同邮局后缀时应自动附带 @后缀 消歧，用户名唯一时仅保留极简用户名不带 @xxx.com'
  );

  // 缺失 accountId（仅凭 accountEmail 匹配）时不应与自身发生假性碰撞
  assert(
    resolveAccountCompactLabel(
      { accountEmail: 'unique_dev@qq.com' },
      feedbackAccounts
    ) === 'unique_dev' &&
      resolveAccountCompactLabel(
        { accountEmail: 'hadeweix@OUTLOOK.com' },
        feedbackAccounts
      ) === 'hadeweix@outlook.com',
    '缺失 accountId 仅凭大小写无关邮箱回退匹配时，不应与自身假性碰撞且能正确识别重名账号'
  );

  // 两个不同邮箱被配置了相同 display_name 时也应自动消歧
  const dupDisplayAccounts = [
    { id: 201, email: 'hadeweix@outlook.com', display_name: 'hadeweix' },
    { id: 202, email: 'hadeweix@foxmail.com', display_name: 'hadeweix' },
    { id: 203, email: 'a@outlook.com', display_name: '工作号' },
    { id: 204, email: 'b@foxmail.com', display_name: '工作号' },
  ];
  assert(
    formatAccountCompactLabel(dupDisplayAccounts[0], dupDisplayAccounts) ===
      'hadeweix@outlook.com' &&
      formatAccountCompactLabel(dupDisplayAccounts[1], dupDisplayAccounts) ===
        'hadeweix@foxmail.com' &&
      formatAccountCompactLabel(dupDisplayAccounts[2], dupDisplayAccounts) ===
        '工作号 (outlook.com)' &&
      formatAccountCompactLabel(dupDisplayAccounts[3], dupDisplayAccounts) ===
        '工作号 (foxmail.com)',
    '两个不同邮箱配置相同 display_name 时也应自动附带域名后缀消歧'
  );

  // 保后缀拆分：纯邮箱拆出前缀与 @后缀 供窄标签中段省略，纯用户名或带空格备注保持单段
  const emailParts = splitCompactLabelParts('hadeweix@outlook.com');
  const shortParts = splitCompactLabelParts('unique_dev');
  const remarkParts = splitCompactLabelParts('工作号 (outlook.com)');
  assert(
    emailParts.head === 'hadeweix' &&
      emailParts.domainSuffix === '@outlook.com' &&
      shortParts.head === 'unique_dev' &&
      shortParts.domainSuffix === '' &&
      remarkParts.head === '工作号 (outlook.com)' &&
      remarkParts.domainSuffix === '',
    'splitCompactLabelParts 应准确分离完整邮箱的 @后缀 以防窄标签尾部截断丢失后缀'
  );
}

// 6. /tg 顶栏四方栏（App 与功能菜单）不再重复陈列「切换到经典三栏视图」，仅保留二级栏右侧独立切换胶囊
{
  const testsDir = path.dirname(fileURLToPath(import.meta.url));
  const topBarSrc = fs.readFileSync(
    path.resolve(testsDir, '../src/tg/chatlist/TelegramChatTopBar.tsx'),
    'utf8'
  );
  const appMenuStart = topBarSrc.indexOf('ref={appMenuRef}');
  const appMenuEnd = topBarSrc.indexOf('data-tg-menu-check-updates="1"');
  assert(
    appMenuStart > 0 && appMenuEnd > appMenuStart,
    'TelegramChatTopBar 应包含四方栏下拉菜单 appMenuRef 与检查更新尾项'
  );
  const appMenuBody = topBarSrc.slice(appMenuStart, appMenuEnd);
  assert(
    !appMenuBody.includes('onSwitchClassic') &&
      !appMenuBody.includes('切换到经典三栏视图') &&
      !appMenuBody.includes('Classic 3-Pane View'),
    '/tg 四方栏（App 与功能菜单）内不应再包含切换三栏选项'
  );
  assert(
    !appMenuBody.includes('onMarkAllChatsRead') &&
      !appMenuBody.includes('一键全部已读') &&
      !appMenuBody.includes('Mark all as read'),
    '/tg 四方栏（App 与功能菜单）内不应再包含一键全部已读选项'
  );
  assert(
    topBarSrc.includes('data-tg-classic-entry="1"'),
    '/tg 二级控制条右侧独立切换三栏胶囊入口应继续保留'
  );
  assert(
    topBarSrc.includes('data-tg-mark-all-read="1"'),
    '/tg 二级控制条右侧停靠区应提供一键已读入口'
  );
}

console.log('tgViewSwitchState tests passed');
