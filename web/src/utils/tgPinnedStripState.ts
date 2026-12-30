export const TG_PINNED_STRIP_COLLAPSED_KEY = 'mh_tg_pinned_strip_collapsed';
export const TG_OTP_BOT_PINNED_KEY = 'mh_tg_otp_bot_pinned';
export const TG_OTP_BOT_VIRTUAL_KEY = '__tg_otp_bot__';
export const TG_ACTION_BOT_PINNED_KEY = 'mh_tg_action_bot_pinned';
export const TG_ACTION_BOT_VIRTUAL_KEY = '__tg_action_bot__';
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
  showActionBot?: boolean;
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
    params.showActionBot ||
    params.showFeedbackBot ||
    (params.viewMode === 'sender' && params.pinnedSendersCount > 0)
  );
}

export interface PinnedStripToggleHintParams {
  collapsed: boolean;
  lastOtpCode?: string;
  otpUnreadCount?: number;
  feedbackUnreadCount?: number;
  actionBadgeCount?: number;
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
    actionBadgeCount = 0,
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
  if (actionBadgeCount > 0) {
    extras.push(tr(`${actionBadgeCount} 项待办`, `${actionBadgeCount} actions`));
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
export const TG_PINNED_MORPH_SPAN_PX = 44;
export const TG_PINNED_MORPH_TAIL_INSET_PX = 16;
export const TG_PINNED_MORPH_IDLE_SETTLE_SPLIT = 0.45;

export interface PinnedScrollMorphRange {
  startPx: number;
  endPx: number;
}

export interface PinnedScrollMorphVisuals {
  /** 归一化交接进度 [0, 1]：0 = 完整置顶对话框，1 = 悬浮胶囊置顶栏完全接管 */
  progress: number;
  /** 流内置顶对话框卡片不透明度（前半程 0 -> 0.62 优先退净，消除叠字重影） */
  dialogsOpacity: number;
  /** 流内置顶对话框卡片柔和内收缩放 (1 -> 0.968) */
  dialogsScale: number;
  /** 流内置顶对话框卡片微上收位移 (0 -> -6px) */
  dialogsTranslateYPx: number;
  /** 悬浮毛玻璃胶囊置顶栏不透明度（后半程 0.28 -> 1 承接落座） */
  capsuleOpacity: number;
  /** 悬浮胶囊落座缩放 (0.962 -> 1) */
  capsuleScale: number;
  /** 悬浮胶囊落座位移 (-10px -> 0) */
  capsuleTranslateYPx: number;
  /** 顶部柔和羽化帷幕不透明度（与胶囊同步浮现，零 mask 纹理重建） */
  veilOpacity: number;
  /** 胶囊是否进入可点击交互态 */
  capsuleInteractive: boolean;
  /** 语义上是否已越过中线切为自动胶囊态（用于右上角灵动岛状态同步） */
  semanticCompact: boolean;
}

function clampUnit(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function smoothstepUnit(t: number): number {
  const x = clampUnit(t);
  return x * x * (3 - 2 * x);
}

function easeOutCubicUnit(t: number): number {
  const x = clampUnit(t);
  const inv = 1 - x;
  return 1 - inv * inv * inv;
}

/**
 * 计算单滚动流架构下「流内置顶对话框 → 顶置悬浮毛玻璃胶囊」的连续交接区间 [startPx, endPx]：
 * - 流内置顶对话框随列表 1:1 自然上滑，直到剩余底边滑入顶部约 60px -> 16px 区间时才平滑交接给胶囊；
 * - 自适应 1 个、2 个、3 个或展开多置顶高度，保证 scrollTop = 0 附近绝不误触发淡出。
 */
export function computePinnedScrollMorphRange(
  dialogsHeight: number,
  capsuleHeight = 52
): PinnedScrollMorphRange {
  const safeDialogsH = Number.isFinite(dialogsHeight) ? Math.max(0, dialogsHeight) : 0;
  const safeCapsuleH = Number.isFinite(capsuleHeight)
    ? Math.max(36, capsuleHeight)
    : 52;
  if (safeDialogsH <= 0) {
    return { startPx: 12, endPx: 52 };
  }
  const endPx = Math.max(
    Math.round(safeCapsuleH * 0.65),
    Math.round(safeDialogsH - TG_PINNED_MORPH_TAIL_INSET_PX)
  );
  const spanPx = Math.min(
    TG_PINNED_MORPH_SPAN_PX,
    Math.max(24, Math.round(safeDialogsH * 0.52))
  );
  const startPx = Math.max(10, endPx - spanPx);
  return {
    startPx,
    endPx: Math.max(startPx + 12, endPx),
  };
}

/**
 * 计算当前 scrollTop 对应的原始连续交接进度 [0, 1]（0 = 完整置顶对话框，1 = 胶囊接管）。
 */
export function computePinnedScrollMorphProgress(params: {
  hasPinnedDialogsDock: boolean;
  scrollTop: number;
  dialogsHeight: number;
  capsuleHeight?: number;
}): number {
  if (!params.hasPinnedDialogsDock || !Number.isFinite(params.scrollTop)) {
    return 0;
  }
  if (params.scrollTop <= 0) return 0;
  const { startPx, endPx } = computePinnedScrollMorphRange(
    params.dialogsHeight,
    params.capsuleHeight
  );
  if (params.scrollTop <= startPx) return 0;
  if (params.scrollTop >= endPx) return 1;
  return clampUnit((params.scrollTop - startPx) / (endPx - startPx));
}

/**
 * 将归一化进度 p ∈ [0, 1] 映射为相位错峰的置顶对话框 & 悬浮胶囊 GPU 合成层参数：
 * - 对话框在 [0, 0.62] 先柔和收束淡净；
 * - 胶囊在 [0.28, 1.0] 从顶部 -10px / scale(0.962) 轻盈落座；
 * - 中点交叉叠影极低，同时全程零空白空洞、零文档流高度变动。
 */
export function evaluatePinnedScrollMorphVisuals(
  rawProgress: number
): PinnedScrollMorphVisuals {
  const p = clampUnit(rawProgress);
  const dlgT = clampUnit(p / 0.62);
  const dlgEase = smoothstepUnit(dlgT);
  const dialogsOpacity = Math.round((1 - dlgEase) * 1000) / 1000;
  const dialogsScale = Math.round((1 - 0.032 * dlgEase) * 10000) / 10000;
  const dialogsTranslateYPx = Math.round(-6 * dlgEase * 100) / 100;

  const capT = clampUnit((p - 0.28) / 0.72);
  const capEase = easeOutCubicUnit(capT);
  const capsuleOpacity = Math.round(capEase * 1000) / 1000;
  const capsuleScale = Math.round((0.962 + 0.038 * capEase) * 10000) / 10000;
  const capsuleTranslateYPx = Math.round(-10 * (1 - capEase) * 100) / 100;

  return {
    progress: Math.round(p * 10000) / 10000,
    dialogsOpacity,
    dialogsScale,
    dialogsTranslateYPx,
    capsuleOpacity,
    capsuleScale,
    capsuleTranslateYPx,
    veilOpacity: capsuleOpacity,
    capsuleInteractive: capsuleOpacity >= 0.42,
    semanticCompact: p >= 0.5,
  };
}

/**
 * 帧率无关的临界阻尼进度追随器（60Hz / 120Hz / 240Hz 一致）：
 * - 慢速精细滑动时紧贴 targetProgress（近 1:1 零延迟跟手）；
 * - 高速猛甩单帧从 0 跳到 1 时自动延展为 ~130ms 顺滑落座，消除瞬闪突兀感。
 */
export function stepPinnedMorphFollower(params: {
  current: number;
  target: number;
  deltaMs: number;
  tauMs?: number;
}): { value: number; settled: boolean } {
  const target = clampUnit(params.target);
  const current = clampUnit(params.current);
  const diff = target - current;
  if (Math.abs(diff) <= 0.0025) {
    return { value: target, settled: true };
  }
  const dt = Math.min(64, Math.max(1, Number.isFinite(params.deltaMs) ? params.deltaMs : 16));
  const tau = Math.max(8, params.tauMs ?? 28);
  const alpha = 1 - Math.exp(-dt / tau);
  const next = current + diff * alpha;
  if (Math.abs(target - next) <= 0.0025) {
    return { value: target, settled: true };
  }
  return { value: clampUnit(next), settled: false };
}

/**
 * 停滚自愈端点判定：当用户恰好停在交接带半透明中间态 (0.04, 0.96) 时，
 * 不改动 scrollTop，仅将视觉层优雅落座到最近完整态 (0 或 1)，杜绝残留半透明重影。
 */
export function resolvePinnedMorphIdleSettleTarget(
  rawProgress: number,
  split = TG_PINNED_MORPH_IDLE_SETTLE_SPLIT
): number | null {
  const p = clampUnit(rawProgress);
  if (p <= 0.04 || p >= 0.96) return null;
  return p >= split ? 1 : 0;
}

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

export interface SelectionScrollSyncDecisionParams {
  selectionChanged: boolean;
  pinnedDialogsExpandedChanged: boolean;
  pinnedRailOpenChanged: boolean;
  host: ActivePinnedScrollHost;
}

export interface SelectionScrollSyncScope {
  allowStripScroll: boolean;
  allowPinnedDialogsScroll: boolean;
  allowMainListScroll: boolean;
}

/**
 * 裁决左栏选中项可见性对齐允许触碰哪些滚动容器：
 * - 仅当选中会话本身发生变化（如键盘 J/K、Alt+↑/↓、⌘K 跳转）时才允许滚动主列表（listScrollRef）；
 * - 当用户正常上下滚动左栏触发置顶胶囊自动交接（pinnedRailOpen / showPinnedDialogs 翻转）或展开折叠置顶区时，
 *   严禁篡改主列表 scrollTop，彻底消除滑到顶部时被强拽回下方选中会话的跳动 Bug。
 */
export function resolveSelectionScrollSyncScope(
  params: SelectionScrollSyncDecisionParams
): SelectionScrollSyncScope {
  if (params.selectionChanged) {
    return {
      allowStripScroll: params.host === 'strip',
      allowPinnedDialogsScroll: params.host === 'dialogs',
      allowMainListScroll: true,
    };
  }
  return {
    allowStripScroll: params.pinnedRailOpenChanged && params.host === 'strip',
    allowPinnedDialogsScroll:
      params.pinnedDialogsExpandedChanged && params.host === 'dialogs',
    allowMainListScroll: false,
  };
}

export interface ContainerNearestScrollParams {
  currentScroll: number;
  containerStart: number;
  containerSize: number;
  contentScrollSize: number;
  targetStart: number;
  targetSize: number;
  paddingPx?: number;
  /** 可选：头部/起始侧独立留白（如顶部悬浮毛玻璃胶囊高度），未传时回退 paddingPx */
  startPaddingPx?: number;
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
    startPaddingPx,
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

  const safeEndPad = Math.max(
    0,
    Math.min(paddingPx, Math.max(0, (containerSize - Math.max(0, targetSize)) / 2))
  );
  const rawStartPad = startPaddingPx ?? paddingPx;
  const maxAllowedStartPad = Math.max(
    0,
    containerSize - Math.max(0, targetSize) - safeEndPad
  );
  const safeStartPad = Math.max(0, Math.min(rawStartPad, maxAllowedStartPad));
  const visibleStart = containerStart + safeStartPad;
  const visibleEnd = containerStart + containerSize - safeEndPad;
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
  paddingPx = 4,
  startPaddingPx?: number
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
    startPaddingPx,
  });
  if (nextOffset === null) return false;
  if (axis === 'y') {
    container.scrollTop = nextOffset;
  } else {
    container.scrollLeft = nextOffset;
  }
  return true;
}

/**
 * 解析「验证码速递 Bot」在会话列表中的独立置顶偏好。
 * 默认置顶（true）：进入纵向置顶对话框，并在下滑自动缩略胶囊中持续保留快捷圆圈；
 * 用户显式取消置顶（"0" / "false"）后，作为普通联系人栏对话行按最新验证码接收时间自然混排。
 */
export function parseOTPBotPinned(raw: string | null): boolean {
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return true;
}

export function serializeOTPBotPinned(pinned: boolean): string {
  return pinned ? '1' : '0';
}

/**
 * 判断顶部横向快捷栏是否应展示「验证码速递 Bot」槽位。
 * 与官方反馈 Bot 不同，后端 GetOTPBotSummary 已完整支持单邮箱过滤，因此单邮箱范围与「验证码」筛选下同样保留入口。
 */
export function shouldShowOTPBotInPinnedStrip(params: {
  viewingArchived: boolean;
  activeFolderId: number;
  folder: 'all' | 'unread' | 'otp' | 'starred' | 'spam';
  otpUnreadCount: number;
}): boolean {
  if (params.viewingArchived || params.activeFolderId !== 0) return false;
  if (params.folder === 'all' || params.folder === 'otp') return true;
  if (params.folder === 'unread') return params.otpUnreadCount > 0;
  return false;
}

export interface OTPBotSearchMeta {
  last_otp_code?: string;
  last_sender_name?: string;
  last_subject?: string;
}

/**
 * 判断列表内联搜索关键词是否命中「验证码速递 Bot」。
 */
export function matchesOTPBotSearch(
  searchQuery: string,
  meta?: OTPBotSearchMeta
): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    '验证码速递 bot',
    '验证码',
    '接码',
    'otp express bot',
    '@otp_bot',
    'otp',
    'bot',
    meta?.last_otp_code || '',
    meta?.last_sender_name || '',
    meta?.last_subject || '',
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export interface OTPBotListPlacementParams {
  viewMode: 'sender' | 'channel';
  viewingArchived: boolean;
  activeFolderId: number;
  folder: 'all' | 'unread' | 'otp' | 'starred' | 'spam';
  groupSortMode: 'time' | 'scene' | 'unread_first' | 'volume';
  searchQuery: string;
  /** 横向置顶栏是否正处于手动展开且包含验证码 Bot 入口（此时列表内去重隐藏） */
  manualStripShowingOTPBot: boolean;
  /** 桌面端是否已收起为窄轨（窄轨顶部已有独立固定 @otp_bot 圆钮，列表内去重隐藏） */
  desktopCollapsed?: boolean;
  accountsCount: number;
  otpBotPinned: boolean;
  otpTotalCount: number;
  otpUnreadCount: number;
  otpLastReceivedAt?: string;
  otpLastCode?: string;
  otpLastSenderName?: string;
  otpLastSubject?: string;
  /** 当前常规时间流中用于比较插入位置的普通联系人时间戳（降序） */
  unpinnedTimestamps: readonly (string | undefined)[];
  /** 非置顶托盘混排（如搜索过滤态）下排在普通联系人之前的置顶联系人数量 */
  leadingPinnedCount?: number;
}

export interface OTPBotListPlacement {
  /** 是否进入纵向置顶对话框托盘（仅常规 time 模式且非搜索态且用户已置顶时） */
  showInPinnedDock: boolean;
  /** 是否渲染在主会话列表内（普通联系人栏 / scene 安全组 / unread_first 分层 / volume 列表） */
  showInMainList: boolean;
  /** 在 time 模式列表中的插入位置索引；非 time 模式或不显示时为 -1 */
  insertBeforeIndex: number;
}

/**
 * 裁决「验证码速递 Bot (@otp_bot)」在左侧会话列表中的落位：
 * - 手动展开横向快捷栏（且栏内展示 OTP Bot）或收起为窄轨时：列表内去重隐藏；
 * - 常规时间序下已置顶（且非搜索态）：进入纵向置顶对话框；
 * - 未置顶（或处于搜索态）：按最新验证码接收时间自然混排进普通联系人栏（新验证码到来自动顶到普通栏首位，无历史验证码时落至列表末尾不抢占真人来信首行）；
 * - 场景分组 / 未读优先 / 往来频次模式下：由主列表按对应维度归组渲染。
 */
export function resolveOTPBotListPlacement(
  params: OTPBotListPlacementParams
): OTPBotListPlacement {
  if (
    params.viewMode !== 'sender' ||
    params.viewingArchived ||
    params.activeFolderId !== 0 ||
    params.manualStripShowingOTPBot ||
    params.desktopCollapsed
  ) {
    return { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 };
  }
  if (params.accountsCount === 0 && params.otpTotalCount <= 0) {
    return { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 };
  }
  if (params.folder === 'starred' || params.folder === 'spam') {
    return { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 };
  }
  if (params.folder === 'unread' && params.otpUnreadCount <= 0) {
    return { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 };
  }

  const trimmedSearch = params.searchQuery.trim();
  if (
    trimmedSearch.length > 0 &&
    !matchesOTPBotSearch(trimmedSearch, {
      last_otp_code: params.otpLastCode,
      last_sender_name: params.otpLastSenderName,
      last_subject: params.otpLastSubject,
    })
  ) {
    return { showInPinnedDock: false, showInMainList: false, insertBeforeIndex: -1 };
  }

  if (params.groupSortMode !== 'time') {
    return { showInPinnedDock: false, showInMainList: true, insertBeforeIndex: -1 };
  }

  if (params.otpBotPinned && trimmedSearch.length === 0) {
    return { showInPinnedDock: true, showInMainList: false, insertBeforeIndex: -1 };
  }

  const leadingPinned =
    trimmedSearch.length > 0 ? Math.max(0, params.leadingPinnedCount || 0) : 0;
  if (params.otpBotPinned && trimmedSearch.length > 0) {
    return { showInPinnedDock: false, showInMainList: true, insertBeforeIndex: 0 };
  }

  const botTs = params.otpLastReceivedAt
    ? Date.parse(params.otpLastReceivedAt)
    : NaN;
  if (!Number.isFinite(botTs)) {
    const fallbackIdx =
      params.folder === 'otp' ||
      trimmedSearch.length > 0 ||
      params.unpinnedTimestamps.length === 0
        ? leadingPinned
        : leadingPinned + params.unpinnedTimestamps.length;
    return {
      showInPinnedDock: false,
      showInMainList: true,
      insertBeforeIndex: fallbackIdx,
    };
  }

  const relIdx = params.unpinnedTimestamps.findIndex((raw) => {
    const ts = raw ? Date.parse(raw) : NaN;
    return !Number.isFinite(ts) || ts <= botTs;
  });
  const insertRel = relIdx === -1 ? params.unpinnedTimestamps.length : relIdx;
  return {
    showInPinnedDock: false,
    showInMainList: true,
    insertBeforeIndex: leadingPinned + insertRel,
  };
}

/**
 * 计算 @otp_bot 在一组按时间降序排列的会话中的自然插入索引（供 scene / unread_first 等分组模式复用）。
 */
export function findOTPBotTimeInsertIndex(
  timestamps: readonly (string | undefined)[],
  otpLastReceivedAt?: string,
  pinned = false
): number {
  if (pinned) return 0;
  const botTs = otpLastReceivedAt ? Date.parse(otpLastReceivedAt) : NaN;
  if (!Number.isFinite(botTs)) return timestamps.length;
  const idx = timestamps.findIndex((raw) => {
    const ts = raw ? Date.parse(raw) : NaN;
    return !Number.isFinite(ts) || ts <= botTs;
  });
  return idx === -1 ? timestamps.length : idx;
}


/**
 * 解析「行动助手 Bot」在会话列表中的独立置顶偏好。
 * 默认置顶（true）：进入纵向置顶对话框与顶部胶囊置顶栏；
 * 用户显式取消置顶（"0" / "false"）后，回落到普通列表首位展示。
 */
export function parseActionBotPinned(raw: string | null): boolean {
  if (raw === '0' || raw === 'false') return false;
  if (raw === '1' || raw === 'true') return true;
  return true;
}

export function serializeActionBotPinned(pinned: boolean): string {
  return pinned ? '1' : '0';
}

/**
 * 判断顶部横向快捷栏是否应展示「行动助手 Bot」槽位。
 * 全部聊天视图始终展示；未读筛选下仅在存在待办/日程/稍后时展示；其余筛选与归档/自定义文件夹不展示。
 */
export function shouldShowActionBotInPinnedStrip(params: {
  viewingArchived: boolean;
  activeFolderId: number;
  folder: 'all' | 'unread' | 'otp' | 'starred' | 'spam';
  actionTotalCount: number;
  accountsCount?: number;
}): boolean {
  if (params.viewingArchived || params.activeFolderId !== 0) return false;
  if ((params.accountsCount ?? 1) <= 0 && params.actionTotalCount <= 0) {
    return false;
  }
  if (params.folder === 'all') return true;
  if (params.folder === 'unread') return params.actionTotalCount > 0;
  return false;
}

/**
 * 判断列表内联搜索关键词是否命中「行动助手 Bot」。
 */
export function matchesActionBotSearch(searchQuery: string): boolean {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    '行动助手',
    '行动',
    '行程',
    '日程',
    '待办',
    '会议',
    '稍后',
    '提醒',
    'action',
    'assistant',
    'task',
    'tasks',
    'calendar',
    'event',
    'events',
    'meeting',
    'snooze',
    'itinerary',
    'bot',
  ]
    .join(' ')
    .toLowerCase();
  return haystack.includes(q);
}

export interface ActionBotListPlacementParams {
  viewMode: 'sender' | 'channel';
  viewingArchived: boolean;
  activeFolderId: number;
  folder: 'all' | 'unread' | 'otp' | 'starred' | 'spam';
  groupSortMode: 'time' | 'scene' | 'unread_first' | 'volume';
  searchQuery: string;
  /** 手动展开横向置顶栏且栏内展示行动助手入口（此时列表内去重隐藏） */
  manualStripShowingActionBot: boolean;
  /** 桌面端窄轨收起态：顶部无行动助手独立槽位，列表/置顶托盘保留展示 */
  desktopCollapsed?: boolean;
  accountsCount: number;
  actionBotPinned: boolean;
  actionTotalCount: number;
}

export interface ActionBotListPlacement {
  showInPinnedDock: boolean;
  showInMainList: boolean;
  insertBeforeIndex: number;
}

/**
 * 裁决「行动助手 Bot」在左侧会话列表中的落位。
 */
export function resolveActionBotListPlacement(
  params: ActionBotListPlacementParams
): ActionBotListPlacement {
  const hidden: ActionBotListPlacement = {
    showInPinnedDock: false,
    showInMainList: false,
    insertBeforeIndex: -1,
  };
  if (
    params.viewMode !== 'sender' ||
    params.viewingArchived ||
    params.activeFolderId !== 0
  ) {
    return hidden;
  }
  if (params.manualStripShowingActionBot && !params.desktopCollapsed) {
    return hidden;
  }
  if (params.accountsCount === 0 && params.actionTotalCount <= 0) {
    return hidden;
  }
  if (
    params.folder === 'starred' ||
    params.folder === 'spam' ||
    params.folder === 'otp'
  ) {
    return hidden;
  }
  if (params.folder === 'unread' && params.actionTotalCount <= 0) {
    return hidden;
  }
  const trimmedSearch = params.searchQuery.trim();
  if (trimmedSearch.length > 0 && !matchesActionBotSearch(params.searchQuery)) {
    return hidden;
  }
  if (params.groupSortMode !== 'time') {
    return { showInPinnedDock: false, showInMainList: true, insertBeforeIndex: 0 };
  }
  if (params.actionBotPinned && trimmedSearch.length === 0) {
    return { showInPinnedDock: true, showInMainList: false, insertBeforeIndex: -1 };
  }
  return { showInPinnedDock: false, showInMainList: true, insertBeforeIndex: 0 };
}
