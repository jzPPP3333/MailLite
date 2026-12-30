import type { Account, MailFilter, OverviewCounts } from '../api/client';

export type ClassicFilterChangeSource =
  | 'account'
  | 'smart_mailbox'
  | 'clear_account'
  | 'other';

const CONTACT_SCOPED_SMART_FILTERS = new Set<MailFilter>([
  'unread',
  'otp',
  'starred',
  'sent',
  'spam',
]);

const NON_CONTACT_SPECIAL_FILTERS = new Set<MailFilter>([
  'feedback',
  'tasks',
  'calendar',
  'meetings',
  'snoozed',
]);

export function resolveContactMessageListFilter(
  hasActiveContact: boolean,
  selectedFilter: MailFilter
): MailFilter {
  if (!hasActiveContact) return selectedFilter;
  if (CONTACT_SCOPED_SMART_FILTERS.has(selectedFilter)) {
    return selectedFilter;
  }
  return 'all';
}

export function mergeSenderAccountIds(params: {
  prevIds?: readonly number[] | null;
  incomingIds?: readonly number[] | null;
  fallbackAccountId?: number | null;
  replaceAuthoritative?: boolean;
}): number[] {
  const {
    prevIds,
    incomingIds,
    fallbackAccountId = 0,
    replaceAuthoritative = false,
  } = params;

  const normalize = (list?: readonly number[] | null): number[] => {
    const out: number[] = [];
    if (!Array.isArray(list)) return out;
    for (const raw of list) {
      const id = Number(raw);
      if (Number.isInteger(id) && id > 0 && !out.includes(id)) {
        out.push(id);
      }
    }
    return out;
  };

  const incomingClean = normalize(incomingIds);
  if (replaceAuthoritative && incomingClean.length > 0) {
    return incomingClean;
  }

  const merged = normalize(prevIds);
  for (const id of incomingClean) {
    if (!merged.includes(id)) merged.push(id);
  }
  const fb = Number(fallbackAccountId);
  if (Number.isInteger(fb) && fb > 0 && !merged.includes(fb)) {
    merged.push(fb);
  }
  return merged;
}

/**
 * 判断左栏切换邮箱或智能信箱时，是否应保留当前聚合联系人（activeContact）：
 * - 切回「全部邮箱」(nextAccountId === 0)：始终保留；
 * - 切换到目标单邮箱(nextAccountId > 0)：
 *   - 两个邮箱共同拥有该联系人（已知 account_ids 命中 nextAccountId）→ 不跳变，直接保留；
 *   - 已知权威全局 account_ids 且明确不包含 nextAccountId → 立即跳变，清除 activeContact；
 *   - 尚未掌握权威全局 account_ids（冷门联系人）→ 先乐观保留并标记 needsVerify，待轻量核验后决定保留或跳变；
 * - 点击「全部收件」或行动项/反馈视图 → 退出联系人聚合回归全局视图；
 * - 点击专项智能信箱（未读/验证码/星标/已发送/垃圾邮件）→ 在当前联系人内做二次过滤。
 */
export function resolveContactRetentionOnScopeChange(params: {
  source: ClassicFilterChangeSource;
  nextFilter: MailFilter;
  nextAccountId: number;
  hasActiveContact: boolean;
  contactAccountIds?: readonly number[] | null;
  contactAccountIdsAuthoritative?: boolean;
}): { keepContact: boolean; needsVerify: boolean } {
  const {
    source,
    nextFilter,
    nextAccountId,
    hasActiveContact,
    contactAccountIds,
    contactAccountIdsAuthoritative = false,
  } = params;

  if (!hasActiveContact) {
    return { keepContact: false, needsVerify: false };
  }
  if (NON_CONTACT_SPECIAL_FILTERS.has(nextFilter)) {
    return { keepContact: false, needsVerify: false };
  }
  if (source === 'other') {
    return { keepContact: false, needsVerify: false };
  }
  if (source === 'smart_mailbox') {
    if (nextFilter === 'all' || !CONTACT_SCOPED_SMART_FILTERS.has(nextFilter)) {
      return { keepContact: false, needsVerify: false };
    }
  }

  if (nextAccountId <= 0) {
    return { keepContact: true, needsVerify: false };
  }
  if (Array.isArray(contactAccountIds) && contactAccountIds.includes(nextAccountId)) {
    return { keepContact: true, needsVerify: false };
  }
  if (contactAccountIdsAuthoritative) {
    return { keepContact: false, needsVerify: false };
  }
  return { keepContact: true, needsVerify: true };
}

/**
 * 切换邮箱或退出联系人聚合时，判定是否必须清理当前已打开的单封邮件（selectedMessageId / detail），
 * 防止跨邮箱残影及右栏聚合流找不到旧邮箱邮件 ID 触发无意义的连续翻页。
 */
export function shouldClearSelectedMessageOnScopeChange(params: {
  prevAccountId: number;
  nextAccountId: number;
  currentMessageAccountId?: number | null;
  prevHasContact: boolean;
  nextHasContact: boolean;
}): boolean {
  const {
    prevAccountId,
    nextAccountId,
    currentMessageAccountId = 0,
    prevHasContact,
    nextHasContact,
  } = params;

  if (prevAccountId === nextAccountId) {
    return false;
  }
  if (prevHasContact && !nextHasContact) {
    return true;
  }
  if (nextAccountId > 0) {
    if (!currentMessageAccountId || currentMessageAccountId <= 0) {
      return true;
    }
    return currentMessageAccountId !== nextAccountId;
  }
  return false;
}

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
