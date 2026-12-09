export const TG_PINNED_STRIP_COLLAPSED_KEY = 'mh_tg_pinned_strip_collapsed';
export const TG_DISMISSED_OTP_PILL_ID_KEY = 'mh_tg_dismissed_otp_pill_id';
export const TG_OTP_PILL_FRESH_WINDOW_MS = 15 * 60 * 1000;
export const TG_MAX_VISIBLE_PINNED_DIALOGS = 6;

export interface DynamicOTPPillParams {
  lastMessageId: number;
  lastOtpCode?: string;
  unreadCount: number;
  lastReceivedAt?: string;
  dismissedMessageId: number;
  pinnedStripCollapsed: boolean;
  isLiveArrival?: boolean;
  nowMs?: number;
}

/**
 * 判断右上角灵动岛切换按钮是否应变形为「验证码一键复制胶囊」。
 * 仅在置顶栏收起态（避免与展开态置顶栏内的大验证码胶囊重复）、且存在未消费的新到达/未读/15 分钟内新鲜验证码时激活。
 */
export function shouldShowDynamicOTPPill(params: DynamicOTPPillParams): boolean {
  const {
    lastMessageId,
    lastOtpCode = '',
    unreadCount,
    lastReceivedAt = '',
    dismissedMessageId,
    pinnedStripCollapsed,
    isLiveArrival = false,
    nowMs = Date.now(),
  } = params;

  if (!pinnedStripCollapsed) return false;
  if (!lastOtpCode.trim() || lastMessageId <= 0) return false;
  if (lastMessageId === dismissedMessageId) return false;
  if (isLiveArrival || unreadCount > 0) return true;

  if (lastReceivedAt) {
    const ts = Date.parse(lastReceivedAt);
    if (Number.isFinite(ts) && nowMs - ts >= -60_000 && nowMs - ts <= TG_OTP_PILL_FRESH_WINDOW_MS) {
      return true;
    }
  }
  return false;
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
  hasHiddenActiveSelection: boolean;
  shouldShowFoldToggle: boolean;
  isCollapsed: boolean;
}

/**
 * 置顶对话框超过 6 个时自动折叠超出项（默认直显前 6 个），并统计被折叠项的未读数与当前选中命中态。
 */
export function partitionPinnedDialogs<
  T extends { sender_key?: string; unread_count?: number }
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
    hasHiddenActiveSelection,
    shouldShowFoldToggle,
    isCollapsed,
  };
}
