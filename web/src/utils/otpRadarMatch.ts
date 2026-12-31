// 纯 TypeScript 零依赖：OTP 待命雷达的收件人精确匹配与消息水位判断（供浏览器组件与 Node 直跑测试共用）

export interface OTPRadarMatchState {
  accountId: number;
  targetAddress: string;
  accountEmail: string;
  baselineMessageId?: number;
}

export interface OTPRadarIncomingLike {
  id: number;
  account_id: number;
  to_address?: string | null;
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;

/** 从 to_address 展示串中提取全部收件地址并统一小写去重 */
export function extractRadarRecipientAddresses(raw?: string | null): string[] {
  const text = (raw || '').trim();
  if (!text) return [];
  const matches = text.match(EMAIL_RE) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of matches) {
    const addr = item.trim().toLowerCase();
    if (!addr || seen.has(addr)) continue;
    seen.add(addr);
    out.push(addr);
  }
  return out;
}

/**
 * 判断新到邮件是否命中当前雷达：
 * - 等待具体子地址（targetAddress 与 accountEmail 不同）时，只认 to_address 中独立收件项与目标地址大小写不敏感精确相等，
 *   绝不因为同账号/同域/子串包含而误捕获其它收件地址的验证码；
 * - 等待主邮箱（targetAddress 为空或等于 accountEmail）时，按 accountId 或独立收件项精确匹配主邮箱地址。
 */
export function matchOTPRadarMessage(
  state: OTPRadarMatchState,
  msg: OTPRadarIncomingLike
): boolean {
  const target = (state.targetAddress || '').trim().toLowerCase();
  const account = (state.accountEmail || '').trim().toLowerCase();
  const waitingSpecificAlias = Boolean(target) && target !== account;
  const recipients = extractRadarRecipientAddresses(msg.to_address);

  if (waitingSpecificAlias) {
    return recipients.includes(target);
  }
  if (state.accountId > 0 && msg.account_id === state.accountId) {
    return true;
  }
  if (!target) return false;
  return recipients.includes(target);
}

/** 仅接受雷达启动后新持久化（消息 ID 高于启动基线）的邮件，替代依赖发件方 Date 头的时钟判断 */
export function isNewRadarMessage(
  baselineMessageId: number | undefined,
  messageId: number
): boolean {
  if (!Number.isFinite(messageId) || messageId <= 0) return false;
  if (typeof baselineMessageId !== 'number' || baselineMessageId <= 0) return true;
  return messageId > baselineMessageId;
}
