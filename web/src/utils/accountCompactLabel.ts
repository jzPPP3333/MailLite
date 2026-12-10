export interface CompactAccountLike {
  id: number;
  email: string;
  display_name?: string | null;
}

export interface AccountRefInput {
  accountId?: number | null;
  accountEmail?: string | null;
  accountName?: string | null;
}

export interface CompactLabelParts {
  head: string;
  domainSuffix: string;
}

function isSameAccountIdentity(
  a: CompactAccountLike,
  b: CompactAccountLike
): boolean {
  if (a.id > 0 && b.id > 0) {
    return a.id === b.id;
  }
  const emailA = (a.email || '').trim().toLowerCase();
  const emailB = (b.email || '').trim().toLowerCase();
  return Boolean(emailA && emailB && emailA === emailB);
}

/**
 * 生成紧凑且无重名歧义的邮箱账号短标签：
 * - 优先使用用户配置的 display_name（若多个不同邮箱配置了大小写无关相同的 display_name，自动补齐域名消歧）；
 * - 未配置 display_name 时默认仅取 @ 前用户名（极简不展示 @xxx.com）；
 * - 若存在多个账号共享同一用户名（或某无备注账号用户名与另一账号 display_name 撞名），自动带出 @xxx.com 完整邮箱消歧。
 */
export function formatAccountCompactLabel(
  account: CompactAccountLike | undefined | null,
  allAccounts: readonly CompactAccountLike[] = []
): string {
  if (!account) return '';
  const dn = (account.display_name || '').trim();
  const email = (account.email || '').trim();
  const at = email.indexOf('@');
  const local = at > 0 ? email.slice(0, at) : email;
  const domain = at > 0 ? email.slice(at + 1) : '';

  if (dn) {
    const dnLower = dn.toLowerCase();
    const hasDuplicateDisplayName = allAccounts.some((other) => {
      if (isSameAccountIdentity(account, other)) return false;
      const otherDn = (other.display_name || '').trim();
      return Boolean(otherDn && otherDn.toLowerCase() === dnLower);
    });
    if (!hasDuplicateDisplayName) {
      return dn;
    }
    if (email && local && dnLower === local.toLowerCase()) {
      return email;
    }
    return domain ? `${dn} (${domain})` : email || dn;
  }

  if (!email) return '';
  if (at <= 0) return email;

  const localLower = local.toLowerCase();
  const hasPrefixCollision = allAccounts.some((other) => {
    if (isSameAccountIdentity(account, other)) return false;
    const otherDisplayName = (other.display_name || '').trim();
    if (otherDisplayName) {
      return otherDisplayName.toLowerCase() === localLower;
    }
    const otherEmail = (other.email || '').trim();
    const oAt = otherEmail.indexOf('@');
    if (oAt <= 0) return false;
    return otherEmail.slice(0, oAt).toLowerCase() === localLower;
  });

  return hasPrefixCollision ? email : local;
}

/**
 * 根据消息或会话摘要上的账号引用（account_id / account_email / account_name）与全局账号列表，
 * 解析统一的消歧短标签（优先对齐全局账号表最新 display_name，缺失时优雅回退消息快照）。
 */
export function resolveAccountCompactLabel(
  ref: AccountRefInput | undefined | null,
  allAccounts: readonly CompactAccountLike[] = []
): string {
  if (!ref) return '';
  const id = typeof ref.accountId === 'number' ? ref.accountId : 0;
  const email = (ref.accountEmail || '').trim();
  const fallbackName = (ref.accountName || '').trim();

  if (id > 0 && allAccounts.length > 0) {
    const matchedById = allAccounts.find((a) => a.id === id);
    if (matchedById) {
      return formatAccountCompactLabel(matchedById, allAccounts);
    }
  }

  if (email && allAccounts.length > 0) {
    const emailLower = email.toLowerCase();
    const matchedByEmail = allAccounts.find(
      (a) => (a.email || '').trim().toLowerCase() === emailLower
    );
    if (matchedByEmail) {
      return formatAccountCompactLabel(matchedByEmail, allAccounts);
    }
  }

  return formatAccountCompactLabel(
    {
      id,
      email,
      display_name: fallbackName,
    },
    allAccounts
  );
}

/**
 * 将紧凑标签拆分为可弹性截断的前缀与保底不丢失的 @域名 后缀：
 * - 普通短名或自定义备注（不含 @ 或含空格）：{ head: label, domainSuffix: '' }
 * - 含 @域名 的完整邮箱消歧标签：{ head: 'hadeweix', domainSuffix: '@outlook.com' }
 *   在窄徽标超宽时仅在前缀末尾打省略号，始终完整保留右侧 @outlook.com 后缀。
 */
export function splitCompactLabelParts(rawLabel: string): CompactLabelParts {
  const label = (rawLabel || '').trim();
  if (!label) {
    return { head: '', domainSuffix: '' };
  }
  const at = label.lastIndexOf('@');
  if (at <= 0 || at >= label.length - 1 || label.includes(' ')) {
    return { head: label, domainSuffix: '' };
  }
  return {
    head: label.slice(0, at),
    domainSuffix: label.slice(at),
  };
}
