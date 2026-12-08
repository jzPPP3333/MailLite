import type { Account } from '../api/client';

export const OFFICIAL_FEEDBACK_EMAIL = 'feedback@maillite.dev';
export const OFFICIAL_FEEDBACK_BOT_HANDLE = '@feedback_bot';

export function getOfficialFeedbackBotName(
  tr: (zh: string, en: string) => string
): string {
  return tr('MailLite 官方反馈 Bot', 'MailLite Feedback Bot');
}

export function resolveOfficialFeedbackDisplayName(
  rawName: string | undefined,
  rawAddr: string | undefined,
  tr: (zh: string, en: string) => string
): string {
  if (isOfficialFeedbackEmail(rawAddr) || isOfficialFeedbackEmail(rawName)) {
    return getOfficialFeedbackBotName(tr);
  }
  return rawName?.trim() || rawAddr?.trim() || '';
}

const OFFICIAL_FEEDBACK_ADDR_SET = new Set([
  'feedback@maillite.dev',
  'support@maillite.dev',
  'hi@maillite.dev',
]);

export function normalizeEmailAddr(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  const angle = trimmed.match(/<([^>]+)>/);
  const candidate = (angle ? angle[1] : trimmed).trim();
  return candidate.replace(/^[<"'\s]+|[>"'\s]+$/g, '');
}

export function isOfficialFeedbackEmail(raw?: string): boolean {
  const addr = normalizeEmailAddr(raw);
  return Boolean(addr && OFFICIAL_FEEDBACK_ADDR_SET.has(addr));
}

/**
 * 判断发件侧消息是否由 MailLite 官方反馈邮箱账号发出（用于发件气泡/卡片渲染官方 Logo 头像）。
 */
export function isOfficialFeedbackOutbound(
  accountEmail?: string,
  fromAddress?: string
): boolean {
  return (
    isOfficialFeedbackEmail(accountEmail) ||
    isOfficialFeedbackEmail(fromAddress)
  );
}

export function findBoundOfficialFeedbackAccount(
  accounts: Account[]
): Account | null {
  for (const acc of accounts) {
    if (isOfficialFeedbackEmail(acc.email)) {
      return acc;
    }
  }
  return null;
}

/**
 * 判断在当前账号视角下是否应隐藏「向官方提反馈」自聊入口：
 * - 当客户端仅绑定了官方邮箱本身，或当前显式筛选在官方邮箱账号下时，用户即为官方客服本人，自动隐藏自聊入口。
 */
export function shouldHideFeedbackBotForOfficialSelf(
  accounts: Account[],
  scopedAccountId = 0
): boolean {
  if (accounts.length === 0) return false;
  const officialAcc = findBoundOfficialFeedbackAccount(accounts);
  if (!officialAcc) return false;
  if (scopedAccountId > 0) {
    const scoped = accounts.find((a) => a.id === scopedAccountId);
    return Boolean(scoped && isOfficialFeedbackEmail(scoped.email));
  }
  return accounts.every((a) => isOfficialFeedbackEmail(a.email));
}

/**
 * 选择向官方发送反馈时的默认发件账号（自动排除官方邮箱自身防止自发自收）。
 */
export function pickFeedbackSenderAccountId(
  accounts: Account[],
  preferredAccountId?: number
): number | undefined {
  if (preferredAccountId && preferredAccountId > 0) {
    const pref = accounts.find((a) => a.id === preferredAccountId);
    if (pref && pref.enabled && !isOfficialFeedbackEmail(pref.email)) {
      return pref.id;
    }
  }
  const firstEnabledNonOfficial = accounts.find(
    (a) => a.enabled && !isOfficialFeedbackEmail(a.email)
  );
  if (firstEnabledNonOfficial) return firstEnabledNonOfficial.id;
  const firstNonOfficial = accounts.find((a) => !isOfficialFeedbackEmail(a.email));
  return firstNonOfficial?.id ?? accounts[0]?.id;
}

export function buildOfficialFeedbackMailto(subjectPrefix = ''): string {
  const params = new URLSearchParams();
  if (subjectPrefix.trim()) {
    params.set('subject', subjectPrefix.trim());
  }
  const qs = params.toString();
  return `mailto:${OFFICIAL_FEEDBACK_EMAIL}${qs ? `?${qs}` : ''}`;
}
