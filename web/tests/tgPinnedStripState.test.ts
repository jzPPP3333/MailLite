import {
  TG_ACTION_BOT_PINNED_KEY,
  TG_ACTION_BOT_VIRTUAL_KEY,
  TG_DISMISSED_OTP_PILL_ID_KEY,
  TG_MAX_VISIBLE_PINNED_DIALOGS,
  TG_OTP_BOT_PINNED_KEY,
  TG_OTP_BOT_VIRTUAL_KEY,
  TG_OTP_PILL_FRESH_WINDOW_MS,
  TG_PINNED_SCROLL_SEAM_RAMP_PX,
  TG_PINNED_STRIP_COLLAPSED_KEY,
  buildPinnedFoldToggleTitle,
  buildPinnedStripToggleTitle,
  computeContainerNearestScrollOffset,
  computeOTPPillExpireDelayMs,
  computePinnedScrollMorphProgress,
  computePinnedScrollMorphRange,
  computePinnedScrollSeamProgress,
  evaluatePinnedScrollMorphVisuals,
  findOTPBotTimeInsertIndex,
  isOTPTimestampFresh,
  matchesActionBotSearch,
  matchesOTPBotSearch,
  parseActionBotPinned,
  parseOTPBotPinned,
  parsePinnedStripCollapsed,
  partitionPinnedDialogs,
  resolveActionBotListPlacement,
  resolveActivePinnedScrollHost,
  resolveOTPBotListPlacement,
  resolvePinnedDialogsWheelForwardDelta,
  resolvePinnedMorphIdleSettleTarget,
  resolvePinnedScrollAutoCompact,
  resolvePinnedStripWheelHandoff,
  resolveSelectionScrollSyncScope,
  scrollChildIntoContainerNearest,
  serializeActionBotPinned,
  serializeOTPBotPinned,
  serializePinnedStripCollapsed,
  shouldDismissPinnedScrollPeek,
  shouldPinDialogsDock,
  shouldShowActionBotInPinnedStrip,
  shouldShowDynamicOTPPill,
  shouldShowOTPBotInPinnedStrip,
  shouldShowPinnedStripRail,
  stepPinnedMorphFollower,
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

// 4. 灵动岛验证码胶囊激活条件（严格限定 15 分钟内新验证码，超 15 分钟即使未读也不变验证码）
{
  const now = Date.parse('2026-12-09T12:00:00Z');
  const freshAt = new Date(now - 2 * 60 * 1000).toISOString();
  const exactBoundaryAt = new Date(now - TG_OTP_PILL_FRESH_WINDOW_MS).toISOString();
  const justExpiredAt = new Date(now - TG_OTP_PILL_FRESH_WINDOW_MS - 1).toISOString();
  const staleAt = new Date(now - TG_OTP_PILL_FRESH_WINDOW_MS - 60_000).toISOString();
  const slightClockAheadAt = new Date(now + 2 * 60 * 1000).toISOString();
  const farFutureAt = new Date(now + 10 * 60 * 1000).toISOString();

  assert(
    TG_DISMISSED_OTP_PILL_ID_KEY === 'mh_tg_dismissed_otp_pill_id',
    '已消费验证码记录 key 应保持稳定'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: freshAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === true,
    '15 分钟内的新鲜未读验证码且置顶栏收起时应变形为验证码灵动岛'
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
    '15 分钟内的新鲜验证码未点击复制/关闭时应激活灵动岛'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: exactBoundaryAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === true,
    '恰好满 15 分钟整点边界内仍应有效'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: justExpiredAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === false &&
      shouldShowDynamicOTPPill({
        lastMessageId: 10,
        lastOtpCode: '849206',
        unreadCount: 3,
        lastReceivedAt: staleAt,
        dismissedMessageId: 0,
        pinnedStripCollapsed: true,
        nowMs: now,
      }) === false,
    '未读但时间超过 15 分钟的验证码绝不能自动变成验证码胶囊'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: staleAt,
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      isLiveArrival: true,
      nowMs: now,
    }) === false,
    '切换邮箱或历史同步回填触发的旧验证码（超过 15 分钟）也不得变成验证码胶囊'
  );
  assert(
    shouldShowDynamicOTPPill({
      lastMessageId: 10,
      lastOtpCode: '849206',
      unreadCount: 1,
      lastReceivedAt: '',
      dismissedMessageId: 0,
      pinnedStripCollapsed: true,
      nowMs: now,
    }) === false,
    '缺少有效接收时间戳时不得凭历史未读数误变成验证码胶囊'
  );
  assert(
    isOTPTimestampFresh(slightClockAheadAt, now) === true &&
      isOTPTimestampFresh(farFutureAt, now) === false,
    '应容忍轻微发件端时钟快几分钟，但拒绝异常遥远未来时间戳'
  );
  assert(
    computeOTPPillExpireDelayMs(freshAt, now) === 13 * 60 * 1000 + 50 &&
      computeOTPPillExpireDelayMs(staleAt, now) === 0,
    '应准确计算距离 15 分钟过期的剩余自动退场延迟毫秒数'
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
    '已经点击复制或关闭过的验证码不应重复弹出'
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
}

// 5. 纵向置顶对话框顶部固定条件
{
  const dockBase = {
    viewMode: 'sender' as const,
    viewingArchived: false,
    searchQuery: '',
    groupSortMode: 'time' as const,
    pinnedRowsCount: 2,
    isInitialEmptyLoading: false,
  };

  assert(
    shouldPinDialogsDock(dockBase) === true,
    '常规联系人时间序且有置顶会话时应固定在顶部'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, pinnedRowsCount: 0 }) === false,
    '无置顶会话时不启用顶部固定区'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, viewMode: 'channel' }) === false,
    '频道视图不启用联系人置顶对话框固定区'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, viewingArchived: true }) === false,
    '归档视图不启用置顶对话框固定区'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, searchQuery: 'invoice' }) === false,
    '搜索过滤时不将置顶对话框固定吸顶'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, searchQuery: '   ' }) === true,
    '纯空白搜索词不影响置顶对话框固定'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, groupSortMode: 'scene' }) === false,
    '智能场景分组模式下置顶会话归入对应场景，不独立固定吸顶'
  );
  assert(
    shouldPinDialogsDock({ ...dockBase, isInitialEmptyLoading: true }) === false,
    '首屏空列表骨架加载中暂不激活固定置顶区'
  );
}

// 6. 置顶对话框达到 4 个才自动折叠与展开状态切片
{
  assert(
    TG_MAX_VISIBLE_PINNED_DIALOGS === 3,
    '置顶对话框直显上限应为 3 个（达到 4 个才自动折叠）'
  );

  const makeItems = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      sender_key: `p${i + 1}@example.com`,
      sender_name: `Pinned ${i + 1}`,
      unread_count: i >= 3 ? i - 2 : 0, // p4: 1 未读, p5: 2 未读, p6: 3 未读
      is_muted: i === 3, // p4 设为静音，p5/p6 未静音
    }));

  // <= 3 个（1 个、2 个、3 个）：全部直显且不渲染折叠条
  const one = partitionPinnedDialogs(makeItems(1), false, 'p1@example.com');
  assert(
    one.shouldShowFoldToggle === false && one.isCollapsed === false,
    '1 个置顶时不应出现折叠条'
  );

  const two = partitionPinnedDialogs(makeItems(2), false, 'p2@example.com');
  assert(
    two.shouldShowFoldToggle === false && two.isCollapsed === false,
    '2 个置顶时不应出现折叠条'
  );

  const three = partitionPinnedDialogs(makeItems(3), false, 'p3@example.com');
  assert(three.shouldShowFoldToggle === false, '恰好 3 个置顶时不应出现折叠条');
  assert(three.isCollapsed === false, '恰好 3 个置顶时不应折叠');
  assert(three.visibleItems.length === 3, '恰好 3 个置顶时应全部直显');
  assert(three.hiddenCount === 0, '恰好 3 个置顶时隐藏数应为 0');

  // 恰好 4 个（达到 4 个折叠阈值）且隐藏项为静音：默认折叠为前 3 个，隐藏 1 个静音未读
  const fourCollapsed = partitionPinnedDialogs(
    makeItems(4),
    false,
    'p4@example.com'
  );
  assert(
    fourCollapsed.shouldShowFoldToggle === true &&
      fourCollapsed.isCollapsed === true &&
      fourCollapsed.visibleItems.length === 3 &&
      fourCollapsed.hiddenCount === 1,
    '达到 4 个置顶时应自动折叠为前 3 个 + 其余 1 个'
  );
  assert(
    fourCollapsed.hiddenUnreadCount === 1 &&
      fourCollapsed.hiddenUnmutedUnreadCount === 0,
    '仅静音置顶有未读时，总未读为 1 且未静音未读应为 0'
  );

  // >= 4 个（例如 6 个）且未展开：默认折叠为前 3 个，统计隐藏未读与选中命中
  const sixCollapsed = partitionPinnedDialogs(
    makeItems(6),
    false,
    'p6@example.com'
  );
  assert(
    sixCollapsed.shouldShowFoldToggle === true,
    '达到 4 个及以上置顶时应显示折叠/展开切换条'
  );
  assert(
    sixCollapsed.isCollapsed === true,
    '达到 4 个及以上置顶默认应处于折叠态'
  );
  assert(
    sixCollapsed.visibleItems.length === 3 &&
      sixCollapsed.visibleItems[2].sender_key === 'p3@example.com',
    '折叠态应直显前 3 个置顶对话框'
  );
  assert(sixCollapsed.hiddenCount === 3, '6 个置顶折叠时隐藏数量应为 3');
  assert(
    sixCollapsed.hiddenUnreadCount === 6 &&
      sixCollapsed.hiddenUnmutedUnreadCount === 5,
    '应准确汇总被折叠置顶会话的总未读数 (1+2+3=6) 与未静音未读数 (2+3=5)'
  );
  assert(
    sixCollapsed.hasHiddenActiveSelection === true,
    '当当前选中会话位于被折叠的第 4+ 项时应标记命中'
  );

  const sixActiveVisible = partitionPinnedDialogs(
    makeItems(6),
    false,
    'p3@example.com'
  );
  assert(
    sixActiveVisible.hasHiddenActiveSelection === false,
    '当前选中会话位于前 3 个直显项内时不应误报隐藏选中'
  );

  // >= 4 个且用户点击展开：展示全部 6 个，保留收起入口
  const sixExpanded = partitionPinnedDialogs(
    makeItems(6),
    true,
    'p6@example.com'
  );
  assert(
    sixExpanded.shouldShowFoldToggle === true &&
      sixExpanded.isCollapsed === false,
    '展开态仍应保留收起切换条'
  );
  assert(
    sixExpanded.visibleItems.length === 6,
    '展开态应渲染全部 6 个置顶对话框'
  );
  assert(
    sixExpanded.hiddenUnreadCount === 0 &&
      sixExpanded.hiddenUnmutedUnreadCount === 0 &&
      sixExpanded.hasHiddenActiveSelection === false,
    '展开态无隐藏项，不应重复显示隐藏未读角标或隐藏选中点'
  );

  // 折叠/展开条悬停名单摘要（中英双语 + 超 4 项截断）
  const foldTitleZh = buildPinnedFoldToggleTitle({
    isCollapsed: true,
    hiddenItems: sixCollapsed.hiddenItems,
    hiddenCount: sixCollapsed.hiddenCount,
    tr: zhTr,
  });
  assert(
    foldTitleZh.includes('展开其余 3 个置顶会话：') &&
      foldTitleZh.includes('Pinned 4 (1 未读)') &&
      foldTitleZh.includes('Pinned 6 (3 未读)'),
    '折叠态中文悬停提示应列出被隐藏的置顶联系人名称与未读数'
  );

  const manyCollapsed = partitionPinnedDialogs(makeItems(9), false);
  const foldTitleEnTrunc = buildPinnedFoldToggleTitle({
    isCollapsed: true,
    hiddenItems: manyCollapsed.hiddenItems,
    hiddenCount: manyCollapsed.hiddenCount,
    tr: enTr,
  });
  assert(
    foldTitleEnTrunc.includes('Show 6 more pinned chats: ') &&
      foldTitleEnTrunc.includes('+2 more'),
    '隐藏项超过 4 个时英文悬停提示应优雅截断并提示剩余数量'
  );

  const collapseTitleZh = buildPinnedFoldToggleTitle({
    isCollapsed: false,
    hiddenItems: [],
    hiddenCount: 3,
    tr: zhTr,
  });
  assert(
    collapseTitleZh.includes('仅保留前 3 个常驻'),
    '展开态悬停提示应说明收起后仅保留前 3 个置顶常驻'
  );
}

// 7. 置顶区与普通对话框滑动衔接羽化进度 & 跨区域滚轮贯通转递
{
  assert(
    TG_PINNED_SCROLL_SEAM_RAMP_PX === 20,
    '默认顶部滑动羽化渐变行程应为 20px'
  );
  assert(
    computePinnedScrollSeamProgress(0) === 0 &&
      computePinnedScrollSeamProgress(-4) === 0,
    '列表位于顶部或回弹负位移时羽化进度应为 0'
  );
  assert(
    computePinnedScrollSeamProgress(10, 20) === 0.5,
    '半程滑动应返回无级线性过渡系数 0.5'
  );
  assert(
    computePinnedScrollSeamProgress(120, 20) === 1,
    '超过渐入行程后羽化进度应饱和锁定在 1'
  );

  // 横向置顶栏未溢出时：纵向滚轮直接贯通驱动下方普通会话列表
  const stripNoOverflow = resolvePinnedStripWheelHandoff({
    deltaX: 0,
    deltaY: 48,
    scrollLeft: 0,
    scrollWidth: 320,
    clientWidth: 320,
  });
  assert(
    stripNoOverflow.horizontalDelta === 0 &&
      stripNoOverflow.verticalForwardDelta === 48,
    '置顶栏横向未溢出时纵向滚轮应无缝转发给下方普通会话列表'
  );

  // 横向置顶栏溢出且未到右边界：优先横向滚头像，到右边界后接力滚下方列表
  const stripMidOverflow = resolvePinnedStripWheelHandoff({
    deltaX: 0,
    deltaY: 40,
    scrollLeft: 10,
    scrollWidth: 500,
    clientWidth: 320,
  });
  assert(
    stripMidOverflow.horizontalDelta === 40 &&
      stripMidOverflow.verticalForwardDelta === 0,
    '置顶栏横向溢出且未到尽头时应优先横向滚动头像条'
  );

  const stripEndOverflow = resolvePinnedStripWheelHandoff({
    deltaX: 0,
    deltaY: 40,
    scrollLeft: 180,
    scrollWidth: 500,
    clientWidth: 320,
  });
  assert(
    stripEndOverflow.horizontalDelta === 0 &&
      stripEndOverflow.verticalForwardDelta === 40,
    '置顶栏横向滚至右尽头后继续下滑应自然接力滚动下方列表'
  );

  // 纵向置顶对话框固定区：无内部溢出直接转发，有内部溢出到边界后接力转发
  assert(
    resolvePinnedDialogsWheelForwardDelta({
      deltaY: 60,
      pinnedScrollTop: 0,
      pinnedScrollHeight: 240,
      pinnedClientHeight: 240,
    }) === 60,
    '折叠态或无内部滚动条时应直接转发纵向滑动至下方普通会话列表'
  );
  assert(
    resolvePinnedDialogsWheelForwardDelta({
      deltaY: 60,
      pinnedScrollTop: 20,
      pinnedScrollHeight: 600,
      pinnedClientHeight: 400,
    }) === 0,
    '展开态多置顶内部尚未到底时应先滚动置顶区内部'
  );
  assert(
    resolvePinnedDialogsWheelForwardDelta({
      deltaY: 60,
      pinnedScrollTop: 200,
      pinnedScrollHeight: 600,
      pinnedClientHeight: 400,
    }) === 60,
    '展开态多置顶内部滚到底后继续下滑应接力滚动下方普通会话列表'
  );
}

// 8. 置顶舞台可见滚动宿主隔离 & 零冒泡局部容器滚动（防止横向置顶栏展开时点击第 2+ 个置顶滚偏裁切舞台）
{
  assert(
    resolveActivePinnedScrollHost({
      pinnedRailOpen: true,
      showPinnedDialogs: false,
    }) === 'strip',
    '横向置顶栏展开时应锁定为 strip 宿主，禁止对底层隐藏纵向置顶列表触发滚动'
  );
  assert(
    resolveActivePinnedScrollHost({
      pinnedRailOpen: false,
      showPinnedDialogs: true,
    }) === 'dialogs',
    '纵向置顶对话框可见时应路由至 dialogs 宿主'
  );
  assert(
    resolveActivePinnedScrollHost({
      pinnedRailOpen: false,
      showPinnedDialogs: false,
    }) === 'main',
    '无置顶固定舞台时应路由至 main 主滚动列表'
  );

  assert(
    computeContainerNearestScrollOffset({
      currentScroll: 0,
      containerStart: 100,
      containerSize: 120,
      contentScrollSize: 120,
      targetStart: 160,
      targetSize: 58,
      paddingPx: 4,
    }) === null,
    '无溢出容器应返回 null，不产生任何滚动偏移'
  );

  assert(
    computeContainerNearestScrollOffset({
      currentScroll: 40,
      containerStart: 100,
      containerSize: 200,
      contentScrollSize: 600,
      targetStart: 130,
      targetSize: 56,
      paddingPx: 4,
    }) === null,
    '目标完全处于可视区间内时不应改动滚动位置'
  );

  assert(
    computeContainerNearestScrollOffset({
      currentScroll: 20,
      containerStart: 100,
      containerSize: 200,
      contentScrollSize: 600,
      targetStart: 270,
      targetSize: 60,
      paddingPx: 4,
    }) === 54,
    '超出容器底边时应仅局部下滚至恰好完整露出底边 + padding (20 + (330 - 296) = 54)'
  );

  assert(
    computeContainerNearestScrollOffset({
      currentScroll: 80,
      containerStart: 100,
      containerSize: 200,
      contentScrollSize: 600,
      targetStart: 76,
      targetSize: 56,
      paddingPx: 4,
    }) === 52,
    '超出容器顶边时应仅局部上滚至恰好露出顶边 + padding (80 - (104 - 76) = 52)'
  );

  const outerPinnedDockStage = { scrollTop: 0 };
  const innerListContainer = {
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 500,
    scrollWidth: 320,
    clientHeight: 200,
    clientWidth: 320,
    getBoundingClientRect: () => ({ top: 110, left: 0, width: 320, height: 200 }),
  };
  const belowFoldTarget = {
    getBoundingClientRect: () => ({ top: 280, left: 0, width: 304, height: 58 }),
  };
  const didScroll = scrollChildIntoContainerNearest(
    innerListContainer,
    belowFoldTarget,
    'y',
    6
  );
  assert(
    didScroll === true &&
      innerListContainer.scrollTop === 34 &&
      outerPinnedDockStage.scrollTop === 0,
    'scrollChildIntoContainerNearest 应仅更新目标滚动容器 scrollTop，绝不污染外层舞台'
  );
}

// 9. 下滑自动缩略为「胶囊底微缩圆圈头像坞」的双阈值迟滞、短列表防震荡保护与半途临时展开窥视
{
  // 位于列表顶部时保持完整置顶对话框
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 0,
      scrollHeight: 1600,
      clientHeight: 520,
      currentlyCompact: false,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === false,
    'scrollTop = 0 时应保持完整置顶对话框展开态'
  );

  // 轻微滑动未达 36px 进入阈值时不误触发缩略
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 22,
      scrollHeight: 1600,
      clientHeight: 520,
      currentlyCompact: false,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === false,
    '未达到 36px 迟滞上限前不触发缩略'
  );

  // 下滑达到/超过 36px 且剩余可滚余量充足时，自动缩略为胶囊底圆圈头像坞
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 42,
      scrollHeight: 1600,
      clientHeight: 520,
      currentlyCompact: false,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === true,
    '下滑超过 36px 且可滚余量充足时应自动缩略为圆圈胶囊坞'
  );

  // 已处于缩略态时，上滑至迟滞区间 (8px < scrollTop < 36px) 保持稳定不翻转，滑回 <= 8px 才还原完整对话框
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 18,
      scrollHeight: 1600,
      clientHeight: 616,
      currentlyCompact: true,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === true,
    '已缩略态在迟滞带内 (18px) 应保持稳定不回弹'
  );
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 6,
      scrollHeight: 1600,
      clientHeight: 616,
      currentlyCompact: true,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === false,
    '上滑回到顶部 <= 8px 时应自动还原完整置顶对话框'
  );

  // 临界短列表保护：展开态仅超出 70px，若缩高 96px 会使列表不足一屏导致 scrollTop 被钳制归零，必须拦截不缩略
  assert(
    resolvePinnedScrollAutoCompact({
      hasPinnedDialogsDock: true,
      scrollTop: 48,
      scrollHeight: 590,
      clientHeight: 520,
      currentlyCompact: false,
      expandedDockHeight: 146,
      compactDockHeight: 50,
    }) === false,
    '短列表缩略后可滚余量不足时应保持完整置顶对话框，杜绝高度收缩回弹震荡'
  );

  // 半途点击展开临时窥视置顶卡片后：小幅抖动不关闭，继续下滑 >= 28px 或回顶自动恢复圆圈胶囊坞
  assert(
    shouldDismissPinnedScrollPeek({
      scrollTop: 128,
      peekAnchorScrollTop: 120,
    }) === false,
    '临时展开窥视后微幅滑动 8px 不应立即关闭'
  );
  assert(
    shouldDismissPinnedScrollPeek({
      scrollTop: 152,
      peekAnchorScrollTop: 120,
    }) === true,
    '临时展开窥视后继续下滑超过 28px 应自动重新收拢回圆圈胶囊坞'
  );
  assert(
    shouldDismissPinnedScrollPeek({
      scrollTop: 4,
      peekAnchorScrollTop: 120,
    }) === true,
    '滚回列表顶部时应清除临时窥视锚点'
  );
}

// 10. 单滚动流连续物理交接进度、相位错峰无重影曲线、帧率无关阻尼追随与停滚自愈
{
  // 1 个置顶（~72px）与 3 个置顶+折叠条（~221px）的自适应交接区间
  const oneRange = computePinnedScrollMorphRange(72, 52);
  assert(
    oneRange.startPx >= 10 && oneRange.endPx > oneRange.startPx && oneRange.endPx <= 60,
    '1 个置顶时应在 scrollTop > 10 后才开始交接，并在滚过尾端前完成切换'
  );
  const threeRange = computePinnedScrollMorphRange(221, 52);
  assert(
    threeRange.startPx === 161 && threeRange.endPx === 205,
    '3 个置顶（221px）时应在底边滑入顶部 60px -> 16px 区间 [161, 205] 连续交接'
  );

  assert(
    computePinnedScrollMorphProgress({
      hasPinnedDialogsDock: true,
      scrollTop: 0,
      dialogsHeight: 221,
      capsuleHeight: 52,
    }) === 0 &&
      computePinnedScrollMorphProgress({
        hasPinnedDialogsDock: true,
        scrollTop: 120,
        dialogsHeight: 221,
        capsuleHeight: 52,
      }) === 0,
    '尚未滑入交接带时交接进度必须恒为 0（完整清晰置顶对话框）'
  );

  const midP = computePinnedScrollMorphProgress({
    hasPinnedDialogsDock: true,
    scrollTop: 183,
    dialogsHeight: 221,
    capsuleHeight: 52,
  });
  assert(
    Math.abs(midP - 0.5) < 0.01,
    '滑至交接带正中 (183px) 时连续进度应平滑接近 0.5'
  );

  assert(
    computePinnedScrollMorphProgress({
      hasPinnedDialogsDock: true,
      scrollTop: 260,
      dialogsHeight: 221,
      capsuleHeight: 52,
    }) === 1,
    '滑出交接带后交接进度应饱和为 1（悬浮胶囊完全接管）'
  );

  // 相位错峰无重影验证
  const atStart = evaluatePinnedScrollMorphVisuals(0);
  assert(
    atStart.dialogsOpacity === 1 &&
      atStart.capsuleOpacity === 0 &&
      atStart.capsuleInteractive === false &&
      atStart.semanticCompact === false,
    'p=0 时应纯显示置顶对话框且胶囊完全不可交互'
  );

  const atQuarter = evaluatePinnedScrollMorphVisuals(0.25);
  assert(
    atQuarter.dialogsOpacity < 1 && atQuarter.capsuleOpacity === 0,
    'p=0.25 时置顶对话框先柔和淡出，胶囊尚未介入（零重影）'
  );

  const atTwoThirds = evaluatePinnedScrollMorphVisuals(0.65);
  assert(
    atTwoThirds.dialogsOpacity === 0 &&
      atTwoThirds.capsuleOpacity > 0.7 &&
      atTwoThirds.capsuleInteractive === true,
    'p=0.65 时置顶对话框已退净，胶囊平滑接管并恢复可点击交互'
  );

  const atEnd = evaluatePinnedScrollMorphVisuals(1);
  assert(
    atEnd.dialogsOpacity === 0 &&
      atEnd.capsuleOpacity === 1 &&
      atEnd.capsuleTranslateYPx === 0 &&
      atEnd.capsuleScale === 1 &&
      atEnd.semanticCompact === true,
    'p=1 时悬浮胶囊应 100% 落位且语义切换为紧凑态'
  );

  // 帧率无关追随器：120Hz (2×8ms) 与 60Hz (1×16ms) 推进幅度应严格一致
  const step60 = stepPinnedMorphFollower({ current: 0, target: 1, deltaMs: 16 });
  const half120 = stepPinnedMorphFollower({ current: 0, target: 1, deltaMs: 8 });
  const step120 = stepPinnedMorphFollower({
    current: half120.value,
    target: 1,
    deltaMs: 8,
  });
  assert(
    Math.abs(step60.value - step120.value) < 0.001 && !step60.settled,
    '帧率无关追随器在 60Hz 与 120Hz 下推进曲线应严格一致，且高速跳变时不单帧瞬闪'
  );

  // 停滚自愈端点判定
  assert(
    resolvePinnedMorphIdleSettleTarget(0) === null &&
      resolvePinnedMorphIdleSettleTarget(1) === null &&
      resolvePinnedMorphIdleSettleTarget(0.32) === 0 &&
      resolvePinnedMorphIdleSettleTarget(0.55) === 1,
    '停滚卡在交接带中间时应向最近端点 (0/1) 自愈，端点态返回 null'
  );

  // 顶部悬浮胶囊避让留白（startPaddingPx）
  assert(
    computeContainerNearestScrollOffset({
      currentScroll: 240,
      containerStart: 100,
      containerSize: 400,
      contentScrollSize: 1200,
      targetStart: 120,
      targetSize: 56,
      paddingPx: 6,
      startPaddingPx: 56,
    }) === 204,
    '键盘向上选中被悬浮胶囊遮住半截的普通行时，应按 startPaddingPx=56 露出完整行 (240 - (156 - 120) = 204)'
  );
}

// 14. 回归测试：左栏上下滑动触发置顶胶囊交接（pinnedRailOpen / showPinnedDialogs 翻转）时严禁篡改主列表 scrollTop
{
  // 场景 A：选中下方普通会话后向上滑动到顶部，置顶条从胶囊切回展开对话框（selectionChanged=false, pinnedRailOpenChanged=true, host='dialogs'）
  const scrollUpToTop = resolveSelectionScrollSyncScope({
    selectionChanged: false,
    pinnedDialogsExpandedChanged: false,
    pinnedRailOpenChanged: true,
    host: 'dialogs',
  });
  assert(
    scrollUpToTop.allowMainListScroll === false &&
      scrollUpToTop.allowPinnedDialogsScroll === false &&
      scrollUpToTop.allowStripScroll === false,
    '向上滑动到顶部触发置顶条切回展开态时，不得滚动主列表将用户强拽回下方选中会话'
  );

  // 场景 B：选中上方普通会话后向下滑动切入胶囊态（selectionChanged=false, pinnedRailOpenChanged=true, host='strip'）
  const scrollDownIntoCapsule = resolveSelectionScrollSyncScope({
    selectionChanged: false,
    pinnedDialogsExpandedChanged: false,
    pinnedRailOpenChanged: true,
    host: 'strip',
  });
  assert(
    scrollDownIntoCapsule.allowMainListScroll === false &&
      scrollDownIntoCapsule.allowStripScroll === true,
    '向下滑入胶囊态时只允许水平对齐胶囊内选中头像，严禁滚动主列表回顶'
  );

  // 场景 C：点击展开其余置顶会话（selectionChanged=false, pinnedDialogsExpandedChanged=true, host='dialogs'）
  const expandPinnedFold = resolveSelectionScrollSyncScope({
    selectionChanged: false,
    pinnedDialogsExpandedChanged: true,
    pinnedRailOpenChanged: false,
    host: 'dialogs',
  });
  assert(
    expandPinnedFold.allowMainListScroll === false &&
      expandPinnedFold.allowPinnedDialogsScroll === true,
    '展开置顶折叠区时仅允许置顶托盘内部对齐，不得拉动主列表'
  );

  // 场景 D：键盘/搜索真正切换选中会话（selectionChanged=true）
  const keyboardSwitch = resolveSelectionScrollSyncScope({
    selectionChanged: true,
    pinnedDialogsExpandedChanged: false,
    pinnedRailOpenChanged: false,
    host: 'strip',
  });
  assert(
    keyboardSwitch.allowMainListScroll === true &&
      keyboardSwitch.allowStripScroll === true,
    '真正切换选中会话时应正常滚入主列表或置顶胶囊可视区'
  );
}

// 15. 验证码速递 Bot (@otp_bot) 列表虚拟对话行：自然时间混排、独立置顶/取消置顶、横向栏/窄轨去重与搜索筛选
{
  assert(
    TG_OTP_BOT_PINNED_KEY === 'mh_tg_otp_bot_pinned' &&
      TG_OTP_BOT_VIRTUAL_KEY === '__tg_otp_bot__',
    '@otp_bot 置顶存储键与虚拟会话键应保持稳定'
  );
  assert(parseOTPBotPinned(null) === true, '默认置顶（进入置顶对话框托盘）');
  assert(parseOTPBotPinned('0') === false && parseOTPBotPinned('false') === false, '0/false 应解析为未置顶');
  assert(parseOTPBotPinned('1') === true && parseOTPBotPinned('true') === true, '1/true 应解析为已置顶');
  assert(serializeOTPBotPinned(true) === '1' && serializeOTPBotPinned(false) === '0', '置顶偏好序列化正确');

  // 顶部横向栏单邮箱 / 验证码筛选下保留 @otp_bot 入口
  assert(
    shouldShowOTPBotInPinnedStrip({
      viewingArchived: false,
      activeFolderId: 0,
      folder: 'all',
      otpUnreadCount: 0,
    }) === true &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'otp',
        otpUnreadCount: 0,
      }) === true &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'unread',
        otpUnreadCount: 2,
      }) === true &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'unread',
        otpUnreadCount: 0,
      }) === false &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'spam',
        otpUnreadCount: 2,
      }) === false &&
      shouldShowOTPBotInPinnedStrip({
        viewingArchived: true,
        activeFolderId: 0,
        folder: 'all',
        otpUnreadCount: 2,
      }) === false,
    '横向栏 @otp_bot 可见性应覆盖 all/otp/有未读的 unread，并排除归档/垃圾箱/自定义文件夹'
  );

  // 搜索匹配
  assert(
    matchesOTPBotSearch('验证码') === true &&
      matchesOTPBotSearch('@otp_bot') === true &&
      matchesOTPBotSearch('849206', { last_otp_code: '849206' }) === true &&
      matchesOTPBotSearch('github', { last_sender_name: 'GitHub' }) === true &&
      matchesOTPBotSearch('invoice-xyz', { last_sender_name: 'Stripe' }) === false,
    '列表内联搜索应支持命中中文名、@otp_bot、最新验证码及发件人，并过滤无关词'
  );

  const t1 = '2026-12-19T10:00:00Z';
  const t2 = '2026-12-19T08:00:00Z';
  const t3 = '2026-12-19T06:00:00Z';
  const basePlacement = {
    viewMode: 'sender' as const,
    viewingArchived: false,
    activeFolderId: 0,
    folder: 'all' as const,
    groupSortMode: 'time' as const,
    searchQuery: '',
    manualStripShowingOTPBot: false,
    desktopCollapsed: false,
    accountsCount: 1,
    otpBotPinned: false,
    otpTotalCount: 3,
    otpUnreadCount: 1,
    otpLastReceivedAt: '2026-12-19T09:00:00Z',
    otpLastCode: '849206',
    otpLastSenderName: 'GitHub',
    otpLastSubject: 'Your verification code',
    unpinnedTimestamps: [t1, t2, t3],
    leadingPinnedCount: 2,
  };

  // 未置顶 + 置顶对话框模式：按最新验证码时间 (09:00) 插入在 10:00 之后、08:00 之前 (index = 1)
  const midMix = resolveOTPBotListPlacement(basePlacement);
  assert(
    midMix.showInPinnedDock === false &&
      midMix.showInMainList === true &&
      midMix.insertBeforeIndex === 1,
    '未置顶时 @otp_bot 应按最新收码时间自然混排在普通联系人栏对应位置 (index=1)'
  );

  // 最新验证码比全部普通联系人更新：自动顶到普通联系人栏首位 (index = 0)
  const topMix = resolveOTPBotListPlacement({
    ...basePlacement,
    otpLastReceivedAt: '2026-12-19T11:30:00Z',
  });
  assert(
    topMix.showInMainList === true && topMix.insertBeforeIndex === 0,
    '收到最新验证码时应自动浮到普通联系人栏首位 (index=0)'
  );

  // 从未收到过验证码且处于全部聊天：落至普通列表末尾，不抢占真人来信首行；切到验证码筛选时排首位
  const zeroOtpAll = resolveOTPBotListPlacement({
    ...basePlacement,
    otpTotalCount: 0,
    otpUnreadCount: 0,
    otpLastReceivedAt: '',
  });
  assert(
    zeroOtpAll.showInMainList === true && zeroOtpAll.insertBeforeIndex === 3,
    '0 封验证码在全部视图下应落至列表末尾不抢占真人首行'
  );
  const zeroOtpFilter = resolveOTPBotListPlacement({
    ...basePlacement,
    folder: 'otp',
    otpTotalCount: 0,
    otpUnreadCount: 0,
    otpLastReceivedAt: '',
  });
  assert(
    zeroOtpFilter.showInMainList === true && zeroOtpFilter.insertBeforeIndex === 0,
    '切到验证码筛选时即使 0 封码也应在首位展示 @otp_bot'
  );

  // 用户主动置顶 @otp_bot：进入纵向置顶对话框，不再出现在普通联系人栏
  const pinnedDock = resolveOTPBotListPlacement({
    ...basePlacement,
    otpBotPinned: true,
  });
  assert(
    pinnedDock.showInPinnedDock === true && pinnedDock.showInMainList === false,
    '用户置顶 @otp_bot 后应进入置顶对话框托盘'
  );

  // 手动展开横向置顶栏（且栏内展示 OTP Bot）或收起为窄轨：列表内自动去重隐藏
  const stripOpenDedup = resolveOTPBotListPlacement({
    ...basePlacement,
    manualStripShowingOTPBot: true,
  });
  assert(
    stripOpenDedup.showInPinnedDock === false && stripOpenDedup.showInMainList === false,
    '手动展开横向快捷栏时列表内应自动去重隐藏 @otp_bot'
  );
  const railDedup = resolveOTPBotListPlacement({
    ...basePlacement,
    otpBotPinned: true,
    desktopCollapsed: true,
  });
  assert(
    railDedup.showInPinnedDock === false && railDedup.showInMainList === false,
    '收起为窄轨时顶部已有独立 @otp_bot 圆钮，列表内应去重隐藏'
  );

  // 搜索命中时：未置顶排在 leadingPinnedCount 之后的对应时间位，已置顶排在搜索结果首位 (0)
  const searchUnpinned = resolveOTPBotListPlacement({
    ...basePlacement,
    searchQuery: '验证码',
    otpBotPinned: false,
    leadingPinnedCount: 2,
  });
  assert(
    searchUnpinned.showInPinnedDock === false &&
      searchUnpinned.showInMainList === true &&
      searchUnpinned.insertBeforeIndex === 3,
    '搜索命中且未置顶时应避开前置置顶行按时间插入 (2 + 1 = 3)'
  );
  const searchPinned = resolveOTPBotListPlacement({
    ...basePlacement,
    searchQuery: 'otp',
    otpBotPinned: true,
    leadingPinnedCount: 2,
  });
  assert(
    searchPinned.showInPinnedDock === false &&
      searchPinned.showInMainList === true &&
      searchPinned.insertBeforeIndex === 0,
    '搜索命中且已置顶时应排在搜索结果首位'
  );

  // 场景 / 未读优先 / 频次排序模式：交由主列表归组展示，不进置顶托盘
  const sceneMode = resolveOTPBotListPlacement({
    ...basePlacement,
    groupSortMode: 'scene',
    otpBotPinned: true,
  });
  assert(
    sceneMode.showInPinnedDock === false && sceneMode.showInMainList === true,
    '智能场景模式下应交由安全分组主列表渲染'
  );

  // 时间插入辅助函数
  assert(
    findOTPBotTimeInsertIndex([t1, t2, t3], '2026-12-19T09:00:00Z', false) === 1 &&
      findOTPBotTimeInsertIndex([t1, t2, t3], '2026-12-19T09:00:00Z', true) === 0 &&
      findOTPBotTimeInsertIndex([t1, t2, t3], '', false) === 3,
    'findOTPBotTimeInsertIndex 应准确处理置顶、按时间插入与空时间戳兜底'
  );
}


// 16. 行动助手 Bot (action_bot) 置顶偏好、顶栏可见性、搜索命中与列表落位
{
  assert(
    TG_ACTION_BOT_PINNED_KEY === 'mh_tg_action_bot_pinned' &&
      TG_ACTION_BOT_VIRTUAL_KEY === '__tg_action_bot__',
    '行动助手置顶存储键与虚拟会话键应保持稳定'
  );
  assert(parseActionBotPinned(null) === true, '行动助手默认置顶');
  assert(
    parseActionBotPinned('0') === false && parseActionBotPinned('false') === false,
    '0/false 应解析为未置顶'
  );
  assert(
    parseActionBotPinned('1') === true && parseActionBotPinned('true') === true,
    '1/true 应解析为已置顶'
  );
  assert(
    serializeActionBotPinned(true) === '1' &&
      serializeActionBotPinned(false) === '0',
    '行动助手置顶偏好序列化正确'
  );

  assert(
    shouldShowActionBotInPinnedStrip({
      viewingArchived: false,
      activeFolderId: 0,
      folder: 'all',
      actionTotalCount: 0,
      accountsCount: 1,
    }) === true &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'all',
        actionTotalCount: 0,
        accountsCount: 0,
      }) === false &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'all',
        actionTotalCount: 2,
        accountsCount: 0,
      }) === true,
    '有账号或有行动项时全部视图展示行动助手顶栏入口，0账号0行动项空态不显示'
  );
  assert(
    shouldShowActionBotInPinnedStrip({
      viewingArchived: false,
      activeFolderId: 0,
      folder: 'unread',
      actionTotalCount: 2,
    }) === true &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'unread',
        actionTotalCount: 0,
      }) === false,
    '未读视图下仅当有行动项时展示'
  );
  assert(
    shouldShowActionBotInPinnedStrip({
      viewingArchived: false,
      activeFolderId: 0,
      folder: 'otp',
      actionTotalCount: 2,
    }) === false &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'starred',
        actionTotalCount: 2,
      }) === false &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 0,
        folder: 'spam',
        actionTotalCount: 2,
      }) === false &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: true,
        activeFolderId: 0,
        folder: 'all',
        actionTotalCount: 2,
      }) === false &&
      shouldShowActionBotInPinnedStrip({
        viewingArchived: false,
        activeFolderId: 3,
        folder: 'all',
        actionTotalCount: 2,
      }) === false,
    'otp/starred/spam 筛选、归档与自定义文件夹不展示行动助手顶栏入口'
  );

  assert(
    matchesActionBotSearch('') === true &&
      matchesActionBotSearch('   ') === true &&
      matchesActionBotSearch('行动助手') === true &&
      matchesActionBotSearch('待办') === true &&
      matchesActionBotSearch('calendar') === true &&
      matchesActionBotSearch('snooze') === true &&
      matchesActionBotSearch('invoice-xyz') === false,
    '行动助手搜索应支持中英文关键词并过滤无关词'
  );

  const baseActionPlacement = {
    viewMode: 'sender' as const,
    viewingArchived: false,
    activeFolderId: 0,
    folder: 'all' as const,
    groupSortMode: 'time' as const,
    searchQuery: '',
    manualStripShowingActionBot: false,
    desktopCollapsed: false,
    accountsCount: 1,
    actionBotPinned: true,
    actionTotalCount: 3,
  };

  const defaultPinned = resolveActionBotListPlacement(baseActionPlacement);
  assert(
    defaultPinned.showInPinnedDock === true &&
      defaultPinned.showInMainList === false &&
      defaultPinned.insertBeforeIndex === -1,
    '默认置顶时行动助手进入纵向置顶对话框托盘'
  );

  const unpinned = resolveActionBotListPlacement({
    ...baseActionPlacement,
    actionBotPinned: false,
  });
  assert(
    unpinned.showInPinnedDock === false &&
      unpinned.showInMainList === true &&
      unpinned.insertBeforeIndex === 0,
    '取消置顶后行动助手回到普通列表首位'
  );

  const manualStrip = resolveActionBotListPlacement({
    ...baseActionPlacement,
    manualStripShowingActionBot: true,
  });
  assert(
    manualStrip.showInPinnedDock === false &&
      manualStrip.showInMainList === false &&
      manualStrip.insertBeforeIndex === -1,
    '手动展开顶栏时列表内自动去重隐藏行动助手'
  );

  const railCollapsed = resolveActionBotListPlacement({
    ...baseActionPlacement,
    manualStripShowingActionBot: true,
    desktopCollapsed: true,
  });
  assert(
    railCollapsed.showInPinnedDock === true &&
      railCollapsed.showInMainList === false,
    '窄轨收起态顶部无独立槽位，应保留置顶托盘中的行动助手'
  );

  const searchHit = resolveActionBotListPlacement({
    ...baseActionPlacement,
    searchQuery: '待办',
  });
  assert(
    searchHit.showInPinnedDock === false &&
      searchHit.showInMainList === true &&
      searchHit.insertBeforeIndex === 0,
    '搜索命中且已置顶时行动助手排在搜索结果首位'
  );

  const searchMiss = resolveActionBotListPlacement({
    ...baseActionPlacement,
    searchQuery: 'invoice-xyz',
  });
  assert(
    searchMiss.showInPinnedDock === false &&
      searchMiss.showInMainList === false &&
      searchMiss.insertBeforeIndex === -1,
    '搜索未命中时应隐藏行动助手'
  );

  assert(
    resolveActionBotListPlacement({ ...baseActionPlacement, viewingArchived: true })
      .showInMainList === false &&
      resolveActionBotListPlacement({ ...baseActionPlacement, activeFolderId: 2 })
        .showInMainList === false &&
      resolveActionBotListPlacement({ ...baseActionPlacement, folder: 'otp' })
        .showInMainList === false &&
      resolveActionBotListPlacement({
        ...baseActionPlacement,
        folder: 'unread',
        actionTotalCount: 0,
      }).showInMainList === false &&
      resolveActionBotListPlacement({
        ...baseActionPlacement,
        folder: 'unread',
        actionTotalCount: 1,
      }).showInPinnedDock === true &&
      resolveActionBotListPlacement({
        ...baseActionPlacement,
        folder: 'unread',
        actionTotalCount: 1,
        actionBotPinned: false,
      }).showInMainList === true &&
      resolveActionBotListPlacement({
        ...baseActionPlacement,
        accountsCount: 0,
        actionTotalCount: 0,
      }).showInMainList === false,
    '归档/文件夹/otp/空未读/零账号零行动项边界均应隐藏行动助手'
  );

  const scenePlacement = resolveActionBotListPlacement({
    ...baseActionPlacement,
    groupSortMode: 'scene',
  });
  assert(
    scenePlacement.showInPinnedDock === false &&
      scenePlacement.showInMainList === true &&
      scenePlacement.insertBeforeIndex === 0,
    '场景分组模式下行动助手由主列表顶部展示'
  );

  assert(
    shouldShowPinnedStripRail({
      viewingArchived: false,
      searchQuery: '',
      activeFolderId: 0,
      accountsCount: 0,
      otpTotalCount: 0,
      showFeedbackBot: false,
      viewMode: 'sender',
      pinnedSendersCount: 0,
      showActionBot: true,
    }) === true,
    '即使无邮箱、无验证码、无反馈 Bot，showActionBot 也应使顶栏可用'
  );
}

console.log('tgPinnedStripState tests passed');
