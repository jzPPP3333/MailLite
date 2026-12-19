import type { Account, MailFilter, OverviewCounts } from '../api/client';

/**
 * 点击左栏「智能信箱」按钮时解析目标筛选作用域：
 * - 点击「全部收件」(filter === 'all')：始终退出单个邮箱限定，回到全局「全部邮箱」(accountId = 0)；
 * - 点击其他专项智能信箱（未读/验证码/星标/已发送/垃圾邮件）：
 *   - 若当前已选中某邮箱账号且尚未处于该信箱（或正处于自定义文件夹），则保留该账号查看对应信箱；
 *   - 若再次点击当前已激活的同一智能信箱，则退出单账号限定回到全部邮箱；
 *   - 若当前未选中账号（selectedAccountId === 0），则按全部邮箱查看对应信箱。
 */
export function resolveSmartMailboxClick(
  filter: MailFilter,
  selectedAccountId: number,
  currentFilter?: MailFilter,
  activeFolderId = 0
): { filter: MailFilter; accountId: number } {
  if (filter === 'all') {
    return { filter: 'all', accountId: 0 };
  }
  if (
    selectedAccountId > 0 &&
    currentFilter === filter &&
    activeFolderId === 0
  ) {
    return { filter, accountId: 0 };
  }
  return {
    filter,
    accountId: selectedAccountId > 0 ? selectedAccountId : 0,
  };
}

/**
 * 点击左栏「邮箱账号」项时解析目标作用域：
 * - 点击已选中的同一账号：取消选中，回到「全部邮箱」(accountId = 0)，保留当前智能信箱过滤条件（若当前在 feedback 则归位 all）；
 * - 点击其他账号：切换至该账号，保留当前智能信箱过滤条件（若当前在 feedback 则归位 all），方便跨账号连续查看验证码/未读/星标。
 */
export function resolveAccountToggleClick(
  clickedAccountId: number,
  selectedAccountId: number,
  selectedFilter: MailFilter
): { filter: MailFilter; accountId: number } {
  const nextFilter: MailFilter =
    selectedFilter === 'feedback' ? 'all' : selectedFilter;
  if (selectedAccountId === clickedAccountId) {
    return { filter: nextFilter, accountId: 0 };
  }
  return { filter: nextFilter, accountId: clickedAccountId };
}

/**
 * 解析左栏「智能信箱」应展示的统计计数：
 * - 未选中账号时展示全局 counts；
 * - 已选中账号且已拿到该账号的 scopedCounts 时展示精确的单账号统计；
 * - 切换瞬间 scopedCounts 尚未返回时，使用 activeAccount 的 total_count / unread_count 平滑兜底避免闪现其他账号总数。
 */
export function resolveSidebarDisplayCounts(params: {
  globalCounts: OverviewCounts;
  scopedCounts?: OverviewCounts | null;
  scopedAccountId?: number;
  selectedAccountId: number;
  activeAccount?: Account | null;
}): OverviewCounts {
  const {
    globalCounts,
    scopedCounts,
    scopedAccountId = 0,
    selectedAccountId,
    activeAccount,
  } = params;

  if (selectedAccountId <= 0) {
    return globalCounts;
  }

  if (scopedCounts && scopedAccountId === selectedAccountId) {
    return scopedCounts;
  }

  return {
    total: activeAccount?.total_count ?? 0,
    unread: activeAccount?.unread_count ?? 0,
    otp: 0,
    starred: 0,
    sent: 0,
    spam: 0,
    spam_unread: 0,
    feedback: globalCounts.feedback,
    feedback_unread: globalCounts.feedback_unread,
  };
}

/**
 * 格式化新鲜验证码数字以提升肉眼扫描可读性（仅用于视觉展示，复制动作仍输出原始连续数字）。
 * 6 位纯数字如 "849206" 格式化为 "849 206"，其余保持原样。
 */
export function formatOtpDisplayCode(code: string): string {
  const trimmed = (code || '').trim();
  if (/^\d{6}$/.test(trimmed)) {
    return `${trimmed.slice(0, 3)} ${trimmed.slice(3)}`;
  }
  return trimmed;
}
