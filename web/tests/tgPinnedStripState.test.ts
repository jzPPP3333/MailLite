import {
  TG_DISMISSED_OTP_PILL_ID_KEY,
  TG_OTP_PILL_FRESH_WINDOW_MS,
  TG_PINNED_STRIP_COLLAPSED_KEY,
  buildPinnedStripToggleTitle,
  parsePinnedStripCollapsed,
  serializePinnedStripCollapsed,
  shouldShowDynamicOTPPill,
  shouldShowPinnedStripRail,
} from '../src/utils/tgPinnedStripState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const zhTr = (zh: string) => zh;
const enTr = (_zh: string, en: string) => en;

// 1. 持久化序列化与解析（默认 0 高度收起）
{
  assert(
    TG_PINNED_STRIP_COLLAPSED_KEY === 'mh_tg_pinned_strip_collapsed',
    '存储 key 应保持稳定命名'
  );
  assert(parsePinnedStripCollapsed(null) === true, '默认应为折叠态 (true)');
  assert(parsePinnedStripCollapsed('0') === false, '"0" 应解析为展开态');
  assert(parsePinnedStripCollapsed('false') === false, '"false" 应兼容解析为展开态');
  assert(parsePinnedStripCollapsed('1') === true, '"1" 应解析为折叠态');
  assert(parsePinnedStripCollapsed('true') === true, '"true" 应兼容解析为折叠态');
  assert(serializePinnedStripCollapsed(true) === '1', '折叠态应序列化为 "1"');
  assert(serializePinnedStripCollapsed(false) === '0', '展开态应序列化为 "0"');
}

// 2. 顶部快捷聚合栏可展示条件（与用户手动折叠独立）
{
  const base = {
    viewingArchived: false,
    searchQuery: '',
    activeFolderId: 0,
    accountsCount: 1,
    otpTotalCount: 2,
    showFeedbackBot: true,
    viewMode: 'sender' as const,
    pinnedSendersCount: 1,
  };

  assert(
    shouldShowPinnedStripRail(base) === true,
    '常规主视图下有邮箱时应允许展示快捷栏'
  );
  assert(
    shouldShowPinnedStripRail({ ...base, viewingArchived: true }) === false,
    '归档视图下不应展示快捷栏与折叠按钮'
  );
  assert(
    shouldShowPinnedStripRail({ ...base, searchQuery: 'github' }) === false,
    '列表搜索过滤时不应展示快捷栏与折叠按钮'
  );
  assert(
    shouldShowPinnedStripRail({ ...base, searchQuery: '   ' }) === true,
    '纯空白搜索词不影响快捷栏展示'
  );
  assert(
    shouldShowPinnedStripRail({ ...base, activeFolderId: 3 }) === false,
    '自定义文件夹视图下不应展示快捷栏与折叠按钮'
  );
  assert(
    shouldShowPinnedStripRail({
      ...base,
      accountsCount: 0,
      otpTotalCount: 0,
      showFeedbackBot: false,
      pinnedSendersCount: 0,
    }) === false,
    '零邮箱且无任何槽位时不应展示快捷栏与折叠按钮'
  );
  assert(
    shouldShowPinnedStripRail({
      ...base,
      accountsCount: 0,
      otpTotalCount: 0,
      showFeedbackBot: false,
      viewMode: 'channel',
      pinnedSendersCount: 2,
    }) === false,
    '频道视图下仅凭 pinnedSendersCount 不应触发空快捷栏'
  );
}

// 3. 折叠与展开态提示文本（中英双语）
{
  const collapseZh = buildPinnedStripToggleTitle({
    collapsed: false,
    tr: zhTr,
  });
  assert(
    collapseZh.includes('折叠顶部快捷栏'),
    '展开态提示应说明点击可折叠顶部快捷栏'
  );

  const expandMinimalEn = buildPinnedStripToggleTitle({
    collapsed: true,
    tr: enTr,
  });
  assert(
    expandMinimalEn === 'Expand quick-access strip',
    '折叠态无附加摘要时应返回简洁英文提示'
  );

  const expandRichZh = buildPinnedStripToggleTitle({
    collapsed: true,
    lastOtpCode: '849201',
    otpUnreadCount: 1,
    feedbackUnreadCount: 2,
    pinnedSendersCount: 3,
    tr: zhTr,
  });
  assert(
    expandRichZh.includes('展开顶部快捷栏') &&
      expandRichZh.includes('最新码 849201') &&
      expandRichZh.includes('3 条未读') &&
      expandRichZh.includes('3 个置顶'),
    '折叠态悬停提示应汇总最新验证码、未读与置顶数量'
  );
}

// 4. 灵动岛验证码胶囊激活条件
{
  const now = Date.parse('2026-12-09T12:00:00Z');
  const freshAt = new Date(now - 2 * 60 * 1000).toISOString();
  const staleAt = new Date(now - TG_OTP_PILL_FRESH_WINDOW_MS - 60_000).toISOString();

  assert(
    TG_DISMISSED_OTP_PILL_ID_KEY === 'mh_tg_dismissed_otp_pill_id',
    '已消费验证码记录 key 应保持稳定'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: staleAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === true,
    '存在未读验证码且置顶栏收起时应变形为验证码灵动岛'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 0,
      lastReceivedAt: freshAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === true,
    '15 分钟内的新鲜验证码未消费时应激活灵动岛'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 0,
      lastReceivedAt: staleAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      isLiveArrival: true,
      nowMs: now,
    }) === true,
    '运行中实时新到达的验证码应立即激活灵动岛'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: freshAt,
      dismissedMessageId: 10,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === false,
    '已经点击复制或关闭过的旧验证码不应重复弹出'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: freshAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: false,
      nowMs: now,
    }) === false,
    '置顶栏已展开时不重复显示验证码灵动岛'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 0,
      lastReceivedAt: staleAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === false,
    '超过 15 分钟且已读的陈旧验证码不应主动打扰'
  );
}

console.log('tgPinnedStripState tests passed');
