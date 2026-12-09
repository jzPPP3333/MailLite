export const TG_PINNED_STRIP_COLLAPSED_KEY = 'mh_tg_pinned_strip_collapsed';
export const TG_DISMISSED_OTP_PILL_ID_KEY = 'mh_tg_dismissed_otp_pill_id';
export const TG_OTP_PILL_FRESH_WINDOW_MS = 15 * 60 * 1000;
export const TG_OTP_PILL_CLOCK_SKEW_TOLERANCE_MS = 5 * 60 * 1000;
export const TG_MAX_VISIBLE_PINNED_DIALOGS = 3;

export interface DynamicOTPPillParams {
  lastMessageId: number;
  lastOtpCode?: string;
  unreadCount?: number;
  lastReceivedAt?: string;
  dismissedMessageId: number;
  pinnedStripCollapsed: boolean;
  isLiveArrival?: boolean;
  nowMs?: number;
}

/**
 * 判断验证码接收时间是否严格处于 15 分钟新鲜有效期内（容忍最多 5 分钟发件端时钟超前）。
 */
export function isOTPTimestampFresh(
  lastReceivedAt?: string,
  nowMs: number = Date.now()
): boolean {
  if (!lastReceivedAt) return false;
  const ts = Date.parse(lastReceivedAt);
  if (!Number.isFinite(ts)) return false;
  const elapsed = nowMs - ts;
  return (
    elapsed >= -TG_OTP_PILL_CLOCK_SKEW_TOLERANCE_MS &&
    elapsed <= TG_OTP_PILL_FRESH_WINDOW_MS
  );
}

/**
 * 计算当前新鲜验证码距离满 15 分钟自动退场的剩余定时器延迟（毫秒）。
 * 若已超过 15 分钟或时间无效则返回 0。
 */
export function computeOTPPillExpireDelayMs(
  lastReceivedAt?: string,
  nowMs: number = Date.now()
): number {
  if (!isOTPTimestampFresh(lastReceivedAt, nowMs)) return 0;
  const ts = Date.parse(lastReceivedAt!);
  return Math.max(50, ts + TG_OTP_PILL_FRESH_WINDOW_MS - nowMs + 50);
}

/**
 * 判断右上角灵动岛切换按钮是否应变形为「验证码一键复制胶囊」。
 * 仅在置顶栏收起态、未被手动复制/关闭，且最新验证码接收时间严格处于 15 分钟新鲜窗口内时激活；
 * 超过 15 分钟的旧验证码（即使仍处于未读态或刚同步回填）绝不自动变成验证码。
 */
export function shouldShowDynamicOTPPill(params: DynamicOTPPillParams): boolean {
  const {
    lastMessageId,
    lastOtpCode = '',
    lastReceivedAt = '',
    dismissedMessageId,
    pinnedStripCollapsed,
    nowMs = Date.now(),
  } = params;

  if (!pinnedStripCollapsed) return false;
  if (!lastOtpCode.trim() || lastMessageId <= 0) return false;
  if (lastMessageId === dismissedMessageId) return false;

  return isOTPTimestampFresh(lastReceivedAt, nowMs);
}

/**
 * 解析顶部快捷聚合栏折叠偏好。
 * 默认保持 0 高度收起（true），仅当用户显式展开过（"0" / "false"）时恢复展开态。
 */
export function parsePinnedStripCollapsed(raw: string | null): boolean {
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return true;
}

export function serializePinnedStripCollapsed(collapsed: boolean): string {
  return collapsed ? '1' : '0';
}

export interface PinnedStripVisibilityParams {
  viewingArchived: boolean;
  searchQuery: string;
  activeFolderId: number;
  accountsCount: number;
  otpTotalCount: number;
  showFeedbackBot: boolean;
  viewMode: 'sender' | 'channel';
  pinnedSendersCount: number;
}

/**
 * 判断 TeleMail 顶部快捷聚合栏（验证码 Bot / 官方反馈 Bot / 置顶头像）在当前上下文中是否具备展示条件。
 * 与用户手动折叠状态分离，确保空态、归档视图、搜索过滤或自定义文件夹内不出现无效的折叠/展开按钮。
 */
export function shouldShowPinnedStripRail(
  params: PinnedStripVisibilityParams
): boolean {
  if (params.viewingArchived) return false;
  if (params.searchQuery.trim().length > 0) return false;
  if (params.activeFolderId !== 0) return false;
  return (
    params.accountsCount > 0 ||
    params.otpTotalCount > 0 ||
    params.showFeedbackBot ||
    (params.viewMode === 'sender' && params.pinnedSendersCount > 0)
  );
}

export interface PinnedStripToggleHintParams {
  collapsed: boolean;
  lastOtpCode?: string;
  otpUnreadCount?: number;
  feedbackUnreadCount?: number;
  pinnedSendersCount?: number;
  tr: (zh: string, en: string) => string;
}

/**
 * 生成顶部快捷聚合栏折叠/展开按钮的悬停提示文本（中英双语）。
 * 折叠态下 0 高度隐藏快捷栏且不常驻红点打扰视野，仅在悬停提示中温和汇总最新验证码、未读或置顶数。
 */
export function buildPinnedStripToggleTitle(
  params: PinnedStripToggleHintParams
): string {
  const {
    collapsed,
    lastOtpCode = '',
    otpUnreadCount = 0,
    feedbackUnreadCount = 0,
    pinnedSendersCount = 0,
    tr,
  } = params;

  if (!collapsed) {
    return tr(
      '折叠顶部快捷栏（验证码 Bot / 官方反馈 / 置顶头像）',
      'Collapse quick-access strip (OTP Bot / Feedback / Pinned)'
    );
  }

  const extras: string[] = [];
  const trimmedCode = lastOtpCode.trim();
  if (trimmedCode) {
    extras.push(tr(`最新码 ${trimmedCode}`, `Latest OTP ${trimmedCode}`));
  }
  const botUnread = Math.max(0, otpUnreadCount) + Math.max(0, feedbackUnreadCount);
  if (botUnread > 0) {
    extras.push(tr(`${botUnread} 条未读`, `${botUnread} unread`));
  }
  if (pinnedSendersCount > 0) {
    extras.push(
      tr(`${pinnedSendersCount} 个置顶`, `${pinnedSendersCount} pinned`)
    );
  }

  const base = tr('展开顶部快捷栏', 'Expand quick-access strip');
  return extras.length > 0 ? `${base} · ${extras.join(' · ')}` : base;
}

export interface PinnedDialogsDockParams {
  viewMode: 'sender' | 'channel';
  viewingArchived: boolean;
  searchQuery: string;
  groupSortMode: 'time' | 'scene' | 'unread_first' | 'volume';
  pinnedRowsCount: number;
  isInitialEmptyLoading?: boolean;
}

/**
 * 判断纵向「置顶对话框」是否应像横向置顶栏一样固定在会话列表顶部（不随下方普通会话滚动而滚走）。
 * 在常规联系人时间序列表（含全部/未读/验证码/星标筛选及自定义文件夹）下均固定吸顶；
 * 搜索过滤、归档夹或按场景/未读分层/封数重排时保持混排流，避免挤压检索视野。
 */
export function shouldPinDialogsDock(params: PinnedDialogsDockParams): boolean {
  if (params.viewMode !== 'sender') return false;
  if (params.viewingArchived) return false;
  if (params.searchQuery.trim().length > 0) return false;
  if (params.groupSortMode !== 'time') return false;
  if (params.isInitialEmptyLoading) return false;
  return params.pinnedRowsCount > 0;
}

export interface PinnedDialogsPartition<T> {
  visibleItems: T[];
  hiddenItems: T[];
  totalCount: number;
  hiddenCount: number;
  hiddenUnreadCount: number;
  hiddenUnmutedUnreadCount: number;
  hasHiddenActiveSelection: boolean;
  shouldShowFoldToggle: boolean;
  isCollapsed: boolean;
}

/**
 * 置顶对话框达到 4 个及以上（超过 3 个）时自动折叠超出项（默认直显前 3 个），并统计被折叠项的未读数（含未静音未读数）与当前选中命中态。
 */
export function partitionPinnedDialogs<
  T extends {
    sender_key?: string;
    unread_count?: number;
    is_muted?: boolean;
  }
>(
  items: readonly T[],
  expanded: boolean,
  activeSenderKey = '',
  maxVisible = TG_MAX_VISIBLE_PINNED_DIALOGS
): PinnedDialogsPartition<T> {
  const safeCap = Math.max(1, Math.floor(maxVisible));
  const totalCount = items.length;
  const shouldShowFoldToggle = totalCount > safeCap;
  const isCollapsed = shouldShowFoldToggle && !expanded;
  const visibleItems = isCollapsed ? items.slice(0, safeCap) : [...items];
  const hiddenItems = isCollapsed ? items.slice(safeCap) : [];
  const hiddenCount = shouldShowFoldToggle ? totalCount - safeCap : 0;
  const hiddenUnreadCount = hiddenItems.reduce(
    (sum, item) => sum + Math.max(0, item.unread_count || 0),
    0
  );
  const hiddenUnmutedUnreadCount = hiddenItems.reduce(
    (sum, item) =>
      item.is_muted ? sum : sum + Math.max(0, item.unread_count || 0),
    0
  );
  const hasHiddenActiveSelection = Boolean(
    activeSenderKey &&
      hiddenItems.some((item) => item.sender_key === activeSenderKey)
  );

  return {
    visibleItems,
    hiddenItems,
    totalCount,
    hiddenCount,
    hiddenUnreadCount,
    hiddenUnmutedUnreadCount,
    hasHiddenActiveSelection,
    shouldShowFoldToggle,
    isCollapsed,
  };
}

export interface PinnedFoldToggleTitleItem {
  sender_name?: string;
  sender_address?: string;
  sender_key?: string;
  unread_count?: number;
}

/**
 * 生成纵向置顶对话框折叠/展开切换条的悬停提示（折叠态直接预览被收纳的置顶联系人名单与未读数）。
 */
export function buildPinnedFoldToggleTitle(params: {
  isCollapsed: boolean;
  hiddenItems: readonly PinnedFoldToggleTitleItem[];
  hiddenCount: number;
  maxVisible?: number;
  tr: (zh: string, en: string) => string;
}): string {
  const {
    isCollapsed,
    hiddenItems,
    hiddenCount,
    maxVisible = TG_MAX_VISIBLE_PINNED_DIALOGS,
    tr,
  } = params;

  if (!isCollapsed) {
    return tr(
      `收起其余 ${hiddenCount} 个置顶会话（仅保留前 ${maxVisible} 个常驻）`,
      `Collapse ${hiddenCount} extra pinned ${
        hiddenCount === 1 ? 'chat' : 'chats'
      } (keep top ${maxVisible})`
    );
  }

  const labels = hiddenItems
    .map((item) => {
      const name =
        (item.sender_name || '').trim() ||
        (item.sender_address || '').trim() ||
        (item.sender_key || '').trim();
      if (!name) return '';
      const unread = Math.max(0, item.unread_count || 0);
      return unread > 0
        ? `${name} (${tr(`${unread} 未读`, `${unread} unread`)})`
        : name;
    })
    .filter(Boolean);

  const base = tr(
    `展开其余 ${hiddenCount} 个置顶会话`,
    `Show ${hiddenCount} more pinned ${hiddenCount === 1 ? 'chat' : 'chats'}`
  );
  if (labels.length === 0) return base;

  const previewCap = 4;
  const shown = labels.slice(0, previewCap);
  const rest = labels.length - shown.length;
  const joiner = tr('、', ', ');
  const summary =
    rest > 0
      ? `${shown.join(joiner)}${tr(` 等 ${labels.length} 个`, ` +${rest} more`)}`
      : shown.join(joiner);

  return `${base}${tr('：', ': ')}${summary}`;
}

export const TG_PINNED_SCROLL_SEAM_RAMP_PX = 20;
export const TG_PINNED_AUTO_COMPACT_ENTER_PX = 36;
export const TG_PINNED_AUTO_COMPACT_EXIT_PX = 8;
export const TG_PINNED_AUTO_COMPACT_MIN_SLACK_PX = 48;
export const TG_PINNED_PEEK_DISMISS_DELTA_PX = 28;

export interface PinnedScrollAutoCompactParams {
  hasPinnedDialogsDock: boolean;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  currentlyCompact: boolean;
  expandedDockHeight: number;
  compactDockHeight: number;
  enterPx?: number;
  exitPx?: number;
  minSlackPx?: number;
}

/**
 * 计算普通会话向下滑动时，纵向「置顶对话框」是否应自动缩略为顶部「胶囊底微缩圆圈头像坞」：
 * - 双阈值迟滞（Hysteresis）：下滑 >= enterPx (36px) 触发缩略为圆圈胶囊坞；回顶 <= exitPx (8px) 自动舒展回完整置顶卡片；
 * - 滚动余量保护（Slack Guard）：预演缩略后主列表增高带来的 maxScroll 变化，仅当缩略后仍保有 >= minSlackPx (48px) 可滚空间时才进入缩略态，
 *   从源头杜绝临界长度列表因置顶区缩高导致浏览器将 scrollTop 反向钳制归零而引发的“缩略-展开”死循环抖动。
 */
export function resolvePinnedScrollAutoCompact(
  params: PinnedScrollAutoCompactParams
): boolean {
  const {
    hasPinnedDialogsDock,
    scrollTop,
    scrollHeight,
    clientHeight,
    currentlyCompact,
    expandedDockHeight,
    compactDockHeight,
    enterPx = TG_PINNED_AUTO_COMPACT_ENTER_PX,
    exitPx = TG_PINNED_AUTO_COMPACT_EXIT_PX,
    minSlackPx = TG_PINNED_AUTO_COMPACT_MIN_SLACK_PX,
  } = params;

  if (!hasPinnedDialogsDock || !Number.isFinite(scrollTop)) {
    return false;
  }
  const safeExit = Math.max(0, exitPx);
  const safeEnter = Math.max(safeExit + 4, enterPx);
  if (scrollTop <= safeExit) {
    return false;
  }

  const heightDelta = currentlyCompact
    ? 0
    : Math.max(0, expandedDockHeight - compactDockHeight);
  const projectedCompactMaxScroll =
    scrollHeight - (Math.max(0, clientHeight) + heightDelta);

  if (!currentlyCompact) {
    if (projectedCompactMaxScroll < Math.max(safeEnter + 4, minSlackPx)) {
      return false;
    }
    return scrollTop >= safeEnter;
  }

  if (projectedCompactMaxScroll <= safeExit + 2) {
    return false;
  }
  return true;
}

/**
 * 判断用户在下滑半途手动点击胶囊坞展开「临时窥视置顶卡片」后，继续滚动列表时是否应自动解除窥视并重新收拢回圆圈胶囊坞。
 */
export function shouldDismissPinnedScrollPeek(params: {
  scrollTop: number;
  peekAnchorScrollTop: number | null;
  exitPx?: number;
  dismissDeltaPx?: number;
}): boolean {
  const {
    scrollTop,
    peekAnchorScrollTop,
    exitPx = TG_PINNED_AUTO_COMPACT_EXIT_PX,
    dismissDeltaPx = TG_PINNED_PEEK_DISMISS_DELTA_PX,
  } = params;

  if (peekAnchorScrollTop === null || !Number.isFinite(scrollTop)) {
    return false;
  }
  if (scrollTop <= Math.max(0, exitPx)) {
    return true;
  }
  const safeDelta = Math.max(8, dismissDeltaPx);
  if (scrollTop - peekAnchorScrollTop >= safeDelta) {
    return true;
  }
  if (peekAnchorScrollTop - scrollTop >= safeDelta * 1.5) {
    return true;
  }
  return false;
}

/**
 * 计算普通会话列表向置顶区底部滑入时的衔接过渡进度（0 ~ 1 连续无级插值）。
 * scrollTop <= 0 时为 0（无羽化遮罩、清淡静态微边）；滑动至 rampPx (20px) 时平滑满值 1（激活余弦羽化帷幕与悬浮柔影）。
 */
export function computePinnedScrollSeamProgress(
  scrollTop: number,
  rampPx = TG_PINNED_SCROLL_SEAM_RAMP_PX
): number {
  if (!Number.isFinite(scrollTop) || scrollTop <= 0) return 0;
  const safeRamp = Math.max(1, rampPx);
  if (scrollTop >= safeRamp) return 1;
  return Math.round((scrollTop / safeRamp) * 1000) / 1000;
}

export interface StripWheelHandoffParams {
  deltaX: number;
  deltaY: number;
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}

/**
 * 横向置顶栏上的滚轮/触控板手势分流：
 * - 横向未溢出时：纵向滑动直接 100% 转递给下方普通会话列表，消除鼠标停在置顶栏上滚不动列表的断层；
 * - 横向已溢出时：垂直滚轮优先驱动头像条横向滚动，到达左右尽头后自然接力转递给下方普通会话列表。
 */
export function resolvePinnedStripWheelHandoff(
  params: StripWheelHandoffParams
): { horizontalDelta: number; verticalForwardDelta: number } {
  const { deltaX, deltaY, scrollLeft, scrollWidth, clientWidth } = params;
  if (!Number.isFinite(deltaY) || deltaY === 0) {
    return { horizontalDelta: 0, verticalForwardDelta: 0 };
  }
  // 明显横向触控板滑动由浏览器原生横向滚动处理，不误触发纵向列表滚动
  if (Math.abs(deltaX) >= Math.abs(deltaY)) {
    return { horizontalDelta: 0, verticalForwardDelta: 0 };
  }

  const maxScrollLeft = Math.max(0, scrollWidth - clientWidth);
  if (maxScrollLeft <= 1) {
    return { horizontalDelta: 0, verticalForwardDelta: deltaY };
  }

  const canScrollRight = deltaY > 0 && scrollLeft < maxScrollLeft - 1;
  const canScrollLeft = deltaY < 0 && scrollLeft > 1;
  if (canScrollRight || canScrollLeft) {
    return { horizontalDelta: deltaY, verticalForwardDelta: 0 };
  }

  return { horizontalDelta: 0, verticalForwardDelta: deltaY };
}

export interface PinnedDialogsWheelForwardParams {
  deltaY: number;
  pinnedScrollTop: number;
  pinnedScrollHeight: number;
  pinnedClientHeight: number;
}

/**
 * 纵向置顶对话框固定区上的滚轮/触控板贯通转递：
 * - 常规折叠态或无内部溢出时直接转递给下方普通会话列表；
 * - 展开多置顶出现内部滚动时，内部未达边界先滚置顶区，抵达顶/底边界后顺滑接力滚下方普通会话列表。
 */
export function resolvePinnedDialogsWheelForwardDelta(
  params: PinnedDialogsWheelForwardParams
): number {
  const {
    deltaY,
    pinnedScrollTop,
    pinnedScrollHeight,
    pinnedClientHeight,
  } = params;
  if (!Number.isFinite(deltaY) || deltaY === 0) return 0;

  const maxInnerScroll = Math.max(0, pinnedScrollHeight - pinnedClientHeight);
  if (maxInnerScroll <= 1) {
    return deltaY;
  }

  if (deltaY > 0 && pinnedScrollTop < maxInnerScroll - 1) {
    return 0;
  }
  if (deltaY < 0 && pinnedScrollTop > 1) {
    return 0;
  }
  return deltaY;
}
export type ActivePinnedScrollHost = 'strip' | 'dialogs' | 'main';

/**
 * 解析当前置顶舞台可见的滚动宿主：
 * - 横向置顶栏展开时仅允许在横向头像轨 ('strip') 内水平对齐选中项，绝不触碰底层隐藏的纵向置顶列表；
 * - 纵向置顶对话框可见时优先在纵向置顶列表 ('dialogs') 内局部对齐；
 * - 其余状态仅在下方主会话列表 ('main') 内局部对齐。
 */
export function resolveActivePinnedScrollHost(params: {
  pinnedRailOpen: boolean;
  showPinnedDialogs: boolean;
}): ActivePinnedScrollHost {
  if (params.pinnedRailOpen) return 'strip';
  if (params.showPinnedDialogs) return 'dialogs';
  return 'main';
}

export interface ContainerNearestScrollParams {
  currentScroll: number;
  containerStart: number;
  containerSize: number;
  contentScrollSize: number;
  targetStart: number;
  targetSize: number;
  paddingPx?: number;
}

/**
 * 计算仅在指定滚动容器内部将目标子元素滚入可视范围（nearest 策略）的目标 scrollTop / scrollLeft。
 * 当容器无溢出空间或目标已在可视区间内时返回 null，从源头杜绝原生 scrollIntoView 向上冒泡改写 overflow:hidden 祖先容器的 scrollTop。
 */
export function computeContainerNearestScrollOffset(
  params: ContainerNearestScrollParams
): number | null {
  const {
    currentScroll,
    containerStart,
    containerSize,
    contentScrollSize,
    targetStart,
    targetSize,
    paddingPx = 0,
  } = params;

  if (
    !Number.isFinite(containerSize) ||
    containerSize <= 0 ||
    !Number.isFinite(contentScrollSize)
  ) {
    return null;
  }

  const maxScroll = Math.max(0, contentScrollSize - containerSize);
  if (maxScroll <= 1) {
    return null;
  }

  const safePad = Math.max(
    0,
    Math.min(paddingPx, Math.max(0, (containerSize - Math.max(0, targetSize)) / 2))
  );
  const visibleStart = containerStart + safePad;
  const visibleEnd = containerStart + containerSize - safePad;
  const targetEnd = targetStart + Math.max(0, targetSize);

  let nextScroll: number | null = null;
  if (targetStart < visibleStart - 0.5) {
    nextScroll = currentScroll - (visibleStart - targetStart);
  } else if (targetEnd > visibleEnd + 0.5) {
    if (targetSize > visibleEnd - visibleStart) {
      nextScroll = currentScroll - (visibleStart - targetStart);
    } else {
      nextScroll = currentScroll + (targetEnd - visibleEnd);
    }
  }

  if (nextScroll === null || !Number.isFinite(nextScroll)) {
    return null;
  }
  const clamped = Math.max(
    0,
    Math.min(maxScroll, Math.round(nextScroll * 2) / 2)
  );
  return Math.abs(clamped - currentScroll) > 0.5 ? clamped : null;
}

export interface ScrollContainerBoxLike {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  scrollWidth: number;
  clientHeight: number;
  clientWidth: number;
  getBoundingClientRect: () => {
    top: number;
    left: number;
    width: number;
    height: number;
  };
}

export interface ScrollTargetBoxLike {
  getBoundingClientRect: () => {
    top: number;
    left: number;
    width: number;
    height: number;
  };
}

/**
 * 仅在指定滚动容器自身内部滚动使目标子元素可见，绝不跨层级冒泡改写任何外层裁切舞台的 scrollTop / scrollLeft。
 */
export function scrollChildIntoContainerNearest(
  container: ScrollContainerBoxLike | null | undefined,
  target: ScrollTargetBoxLike | null | undefined,
  axis: 'y' | 'x' = 'y',
  paddingPx = 4
): boolean {
  if (!container || !target) return false;
  const containerSize =
    axis === 'y' ? container.clientHeight : container.clientWidth;
  const contentScrollSize =
    axis === 'y' ? container.scrollHeight : container.scrollWidth;
  if (containerSize <= 0 || contentScrollSize <= containerSize + 1) {
    return false;
  }
  const cRect = container.getBoundingClientRect();
  const tRect = target.getBoundingClientRect();
  const nextOffset = computeContainerNearestScrollOffset({
    currentScroll: axis === 'y' ? container.scrollTop : container.scrollLeft,
    containerStart: axis === 'y' ? cRect.top : cRect.left,
    containerSize,
    contentScrollSize,
    targetStart: axis === 'y' ? tRect.top : tRect.left,
    targetSize: axis === 'y' ? tRect.height : tRect.width,
    paddingPx,
  });
  if (nextOffset === null) return false;
  if (axis === 'y') {
    container.scrollTop = nextOffset;
  } else {
    container.scrollLeft = nextOffset;
  }
  return true;
}
