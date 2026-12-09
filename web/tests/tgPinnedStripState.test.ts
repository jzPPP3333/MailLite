import {
  TG_DISMISSED_OTP_PILL_ID_KEY,
  TG_MAX_VISIBLE_PINNED_DIALOGS,
  TG_OTP_PILL_FRESH_WINDOW_MS,
  TG_PINNED_SCROLL_SEAM_RAMP_PX,
  TG_PINNED_STRIP_COLLAPSED_KEY,
  buildPinnedStripToggleTitle,
  computeContainerNearestScrollOffset,
  computePinnedScrollSeamProgress,
  parsePinnedStripCollapsed,
  partitionPinnedDialogs,
  resolveActivePinnedScrollHost,
  resolvePinnedDialogsWheelForwardDelta,
  resolvePinnedStripWheelHandoff,
  scrollChildIntoContainerNearest,
  serializePinnedStripCollapsed,
  shouldPinDialogsDock,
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

// 6. 置顶对话框超过 6 个自动折叠与展开状态切片
{
  assert(
    TG_MAX_VISIBLE_PINNED_DIALOGS === 6,
    '置顶对话框直显上限应为 6 个'
  );

  const makeItems = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      sender_key: `p${i + 1}@example.com`,
      unread_count: i >= 6 ? i - 5 : 0, // p7: 1 未读, p8: 2 未读
    }));

  // <= 6 个：全部直显且不渲染折叠条
  const six = partitionPinnedDialogs(makeItems(6), false, 'p6@example.com');
  assert(six.shouldShowFoldToggle === false, '恰好 6 个置顶时不应出现折叠条');
  assert(six.isCollapsed === false, '恰好 6 个置顶时不应折叠');
  assert(six.visibleItems.length === 6, '恰好 6 个置顶时应全部直显');
  assert(six.hiddenCount === 0, '恰好 6 个置顶时隐藏数应为 0');

  // > 6 个（例如 8 个）且未展开：默认折叠为前 6 个，统计隐藏未读与选中命中
  const eightCollapsed = partitionPinnedDialogs(
    makeItems(8),
    false,
    'p8@example.com'
  );
  assert(
    eightCollapsed.shouldShowFoldToggle === true,
    '超过 6 个置顶时应显示折叠/展开切换条'
  );
  assert(eightCollapsed.isCollapsed === true, '超过 6 个置顶默认应处于折叠态');
  assert(
    eightCollapsed.visibleItems.length === 6 &&
      eightCollapsed.visibleItems[5].sender_key === 'p6@example.com',
    '折叠态应仅直显前 6 个置顶对话框'
  );
  assert(eightCollapsed.hiddenCount === 2, '8 个置顶折叠时隐藏数量应为 2');
  assert(
    eightCollapsed.hiddenUnreadCount === 3,
    '应准确汇总被折叠置顶会话的未读总数 (1 + 2 = 3)'
  );
  assert(
    eightCollapsed.hasHiddenActiveSelection === true,
    '当当前选中会话位于被折叠的第 7+ 项时应标记命中'
  );

  const eightActiveVisible = partitionPinnedDialogs(
    makeItems(8),
    false,
    'p2@example.com'
  );
  assert(
    eightActiveVisible.hasHiddenActiveSelection === false,
    '当前选中会话位于前 6 个直显项内时不应误报隐藏选中'
  );

  // > 6 个且用户点击展开：展示全部 8 个，保留收起入口
  const eightExpanded = partitionPinnedDialogs(
    makeItems(8),
    true,
    'p8@example.com'
  );
  assert(
    eightExpanded.shouldShowFoldToggle === true &&
      eightExpanded.isCollapsed === false,
    '展开态仍应保留收起切换条'
  );
  assert(
    eightExpanded.visibleItems.length === 8,
    '展开态应渲染全部 8 个置顶对话框'
  );
  assert(
    eightExpanded.hiddenUnreadCount === 0 &&
      eightExpanded.hasHiddenActiveSelection === false,
    '展开态无隐藏项，不应重复显示隐藏未读角标或隐藏选中点'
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
    '1~6 个置顶对话框无内部滚动条时应直接转发纵向滑动至下方普通会话列表'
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

  // 容器无溢出空间时直接返回 null（例如 2~6 个置顶行在未溢出容器内，绝不触发任何滚动）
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

  // 目标已在可视区间内时返回 null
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

  // 目标超出底部边界时仅向下滚动最小必要距离（含 padding）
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

  // 目标超出顶部边界时仅向上回滚最小必要距离并夹紧 [0, maxScroll]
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

  // 模拟 DOM 局部滚动：外层 62px 置顶裁切舞台 scrollTop 必须恒为 0，仅内层溢出滚动容器自身位移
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

console.log('tgPinnedStripState tests passed');
