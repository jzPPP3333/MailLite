export const TG_PINNED_STRIP_COLLAPSED_KEY = 'mh_tg_pinned_strip_collapsed';

export function parsePinnedStripCollapsed(raw: string | null): boolean {
  return raw === '1' || raw === 'true';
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
 * 判断 TeleMail 顶部圆形快捷聚合栏（验证码 Bot / 官方反馈 Bot / 置顶联系人）在当前上下文中是否具备展示条件。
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
 * 折叠态下不在界面上展示常驻红点打扰极简视野，仅在悬停提示中温和汇总最新验证码或置顶数。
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
      tr(
        `${pinnedSendersCount} 个置顶`,
        `${pinnedSendersCount} pinned`
      )
    );
  }

  const base = tr('展开顶部快捷栏', 'Expand quick-access strip');
  return extras.length > 0 ? `${base} · ${extras.join(' · ')}` : base;
}
