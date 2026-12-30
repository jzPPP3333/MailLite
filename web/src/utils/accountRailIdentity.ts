import {
  formatAccountCompactLabel,
  type CompactAccountLike,
} from './accountCompactLabel.ts';

export interface RailAccountLike extends CompactAccountLike {
  provider?: string | null;
  accent_color?: string | null;
  group_name?: string | null;
}

export interface AccountRailTone {
  /** 用户自定义的合法 HEX 强调色（未配置时为空字符串） */
  customHex: string;
  /** 未配置自定义强调色时分配的稳定柔和色板样式类 */
  surfaceClass: string;
  /** 未配置自定义强调色时的高对比边框类 */
  borderClass: string;
  /** 未配置自定义强调色时的前景色板索引（0-7） */
  paletteIndex: number;
}

export interface AccountRailIdentity {
  /** 方章中央 1~2 字符清晰缩写（中文取 1 字，英文/数字智能取 1~2 字符） */
  monogram: string;
  /** 卡片下方紧凑短标签（优先备注名，其次消歧邮箱短名） */
  shortLabel: string;
  /** 完整可读名称（用于 aria-label / 悬停标题） */
  fullLabel: string;
  /** 配色信息（优先自定义 accent_color，否则稳定哈希柔和色板） */
  tone: AccountRailTone;
}

const ACCENT_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const RAIL_TONE_PALETTE: ReadonlyArray<{
  surfaceClass: string;
  borderClass: string;
}> = [
  {
    surfaceClass:
      'bg-rose-500/[0.13] text-rose-700 dark:bg-rose-500/[0.20] dark:text-rose-200',
    borderClass: 'border-rose-500/35 dark:border-rose-400/45',
  },
  {
    surfaceClass:
      'bg-emerald-500/[0.13] text-emerald-700 dark:bg-emerald-500/[0.20] dark:text-emerald-200',
    borderClass: 'border-emerald-500/35 dark:border-emerald-400/45',
  },
  {
    surfaceClass:
      'bg-amber-500/[0.15] text-amber-800 dark:bg-amber-500/[0.20] dark:text-amber-200',
    borderClass: 'border-amber-500/40 dark:border-amber-400/45',
  },
  {
    surfaceClass:
      'bg-blue-500/[0.13] text-blue-700 dark:bg-blue-500/[0.22] dark:text-blue-200',
    borderClass: 'border-blue-500/35 dark:border-blue-400/45',
  },
  {
    surfaceClass:
      'bg-violet-500/[0.13] text-violet-700 dark:bg-violet-500/[0.22] dark:text-violet-200',
    borderClass: 'border-violet-500/35 dark:border-violet-400/45',
  },
  {
    surfaceClass:
      'bg-cyan-500/[0.13] text-cyan-800 dark:bg-cyan-500/[0.20] dark:text-cyan-200',
    borderClass: 'border-cyan-500/35 dark:border-cyan-400/45',
  },
  {
    surfaceClass:
      'bg-orange-500/[0.14] text-orange-800 dark:bg-orange-500/[0.20] dark:text-orange-200',
    borderClass: 'border-orange-500/35 dark:border-orange-400/45',
  },
  {
    surfaceClass:
      'bg-indigo-500/[0.13] text-indigo-700 dark:bg-indigo-500/[0.22] dark:text-indigo-200',
    borderClass: 'border-indigo-500/35 dark:border-indigo-400/45',
  },
];

const CJK_CHAR_RE = /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function normalizeAccentHex(raw?: string | null): string {
  const value = (raw || '').trim();
  if (!ACCENT_HEX_RE.test(value)) return '';
  if (value.length === 4) {
    return `#${value[1]}${value[1]}${value[2]}${value[2]}${value[3]}${value[3]}`;
  }
  return value;
}

function extractDomainLead(domain: string): string {
  const clean = domain.trim().toLowerCase();
  if (!clean) return '';
  const first = clean.split('.')[0] || clean;
  return first;
}

/**
 * 为窄轨底部短标生成简洁且不失辨识度的短名：
 * - 有自定义备注时直接保留备注（若撞名则由 compactLabel 自动带出域名）
 * - 未设备注时优先取 @ 前用户名；若不同服务商撞了前缀，右下角已展示服务商小角标，
 *   因此仅当同服务商（或自定义域名）存在同前缀碰撞时才补齐域名首段消歧。
 */
export function resolveAccountRailShortLabel(
  account: RailAccountLike,
  allAccounts: readonly RailAccountLike[] = []
): string {
  const compact = formatAccountCompactLabel(account, allAccounts).trim();
  const dn = (account.display_name || '').trim();
  if (dn) {
    return compact || dn;
  }

  const email = (account.email || '').trim();
  const at = email.indexOf('@');
  if (at <= 0) {
    return compact || email || `#${account.id}`;
  }

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  const localLower = local.toLowerCase();
  const providerLower = (account.provider || '').trim().toLowerCase();

  const domainLower = domain.trim().toLowerCase();
  const sameProviderPrefixPeers = allAccounts.filter((other) => {
    if (other.id === account.id) return false;
    const otherProvider = (other.provider || '').trim().toLowerCase();
    if (providerLower && otherProvider && otherProvider !== providerLower) {
      return false;
    }
    const otherEmail = (other.email || '').trim();
    const oAt = otherEmail.indexOf('@');
    if (oAt <= 0) return false;
    return otherEmail.slice(0, oAt).toLowerCase() === localLower;
  });

  if (sameProviderPrefixPeers.length > 0) {
    const domainLead = extractDomainLead(domainLower);
    const hasSameDomainLeadCollision =
      Boolean(domainLead) &&
      sameProviderPrefixPeers.some((other) => {
        const otherEmail = (other.email || '').trim();
        const oAt = otherEmail.indexOf('@');
        if (oAt <= 0) return false;
        const otherDomain = otherEmail.slice(oAt + 1).trim().toLowerCase();
        return (
          otherDomain !== domainLower &&
          extractDomainLead(otherDomain) === domainLead
        );
      });
    if (hasSameDomainLeadCollision && domainLower) {
      return `${local}·${domainLower}`;
    }
    return domainLead ? `${local}·${domainLead}` : email;
  }

  return local;
}

/**
 * 从短标签提炼窄轨方章中央 1~2 字符缩写：
 * - 含中文/日韩文字开头：取首字（如「工作主号」→「工」、「alex个人」→ 英文前缀取「AL」）
 * - 多段英文/驼峰（如 dev-ops / work.alex / JohnDoe）：取前两段首字母（DO / WA / JD）
 * - 纯数字账号（如 QQ 10248866）：取前 2 位数字（若与列表中其他纯数字账号前 2 位碰撞，改取末 2 位）
 */
export function buildAccountRailMonogram(
  shortLabel: string,
  account?: RailAccountLike,
  allAccounts: readonly RailAccountLike[] = []
): string {
  const cleaned = (shortLabel || '')
    .trim()
    .replace(/^[^0-9A-Za-z\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]+/, '');
  if (!cleaned) return '@';

  const firstChar = Array.from(cleaned)[0] || '';
  if (CJK_CHAR_RE.test(firstChar)) {
    return firstChar;
  }

  // 纯数字（如 QQ 邮箱）：若多个数字账号前两位相同，优先用末两位消歧
  if (/^\d+$/.test(cleaned)) {
    if (cleaned.length <= 2) return cleaned;
    const head2 = cleaned.slice(0, 2);
    const tail2 = cleaned.slice(-2);
    const headCollides =
      Boolean(account) &&
      allAccounts.some((other) => {
        if (!account || other.id === account.id) return false;
        const otherLabel = resolveAccountRailShortLabel(other, allAccounts);
        return /^\d+$/.test(otherLabel) && otherLabel.slice(0, 2) === head2;
      });
    return headCollides ? tail2 : head2;
  }

  // 优先按常见分隔符拆分取首字母（work.alex / dev-ops / ops_prod）
  const tokens = cleaned
    .split(/[\s._\-·/]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (tokens.length >= 2) {
    const a = Array.from(tokens[0])[0] || '';
    const b = Array.from(tokens[1])[0] || '';
    if (a && b && !CJK_CHAR_RE.test(a) && !CJK_CHAR_RE.test(b)) {
      return `${a}${b}`.toUpperCase();
    }
    if (CJK_CHAR_RE.test(b) && !CJK_CHAR_RE.test(a)) {
      const latinChars = Array.from(tokens[0]).filter((ch) => /[0-9A-Za-z]/.test(ch));
      if (latinChars.length >= 2) {
        return `${latinChars[0]}${latinChars[1]}`.toUpperCase();
      }
      return `${a.toUpperCase()}${b}`;
    }
  }

  // 识别驼峰（JohnDoe / MailOps -> JD / MO）
  const camelMatch = cleaned.match(/^([A-Za-z])[a-z0-9]+([A-Z])/);
  if (camelMatch) {
    return `${camelMatch[1]}${camelMatch[2]}`.toUpperCase();
  }

  // 英文字母 + 后续汉字（如 alex个人 -> A个？或取前两字母 AL，保持清晰易读）
  const chars = Array.from(cleaned).filter((ch) => /[0-9A-Za-z]/.test(ch));
  if (chars.length >= 2) {
    return `${chars[0]}${chars[1]}`.toUpperCase();
  }
  return (chars[0] || firstChar).toUpperCase();
}

/**
 * 为邮箱解析稳定且同服务商尽量错开的专属柔和配色：
 * - 用户配置了合法 accent_color 时直接沿用
 * - 否则按 email 哈希选色，若同列表相邻/同服务商前序账号已占用该色，顺序错开避免连片撞色
 */
export function resolveAccountRailTone(
  account: RailAccountLike,
  allAccounts: readonly RailAccountLike[] = []
): AccountRailTone {
  const customHex = normalizeAccentHex(account.accent_color);
  if (customHex) {
    return {
      customHex,
      surfaceClass: '',
      borderClass: '',
      paletteIndex: -1,
    };
  }

  const paletteLen = RAIL_TONE_PALETTE.length;
  const usedBefore = new Set<number>();

  for (const other of allAccounts) {
    if (other.id === account.id) break;
    if (normalizeAccentHex(other.accent_color)) continue;
    const otherKey = `${(other.email || '').trim().toLowerCase()}#${other.id}`;
    let idx = fnv1aHash(otherKey) % paletteLen;
    while (usedBefore.has(idx) && usedBefore.size < paletteLen) {
      idx = (idx + 1) % paletteLen;
    }
    usedBefore.add(idx);
  }

  const selfKey = `${(account.email || '').trim().toLowerCase()}#${account.id}`;
  let idx = fnv1aHash(selfKey) % paletteLen;
  while (usedBefore.has(idx) && usedBefore.size < paletteLen) {
    idx = (idx + 1) % paletteLen;
  }

  const chosen = RAIL_TONE_PALETTE[idx];
  return {
    customHex: '',
    surfaceClass: chosen.surfaceClass,
    borderClass: chosen.borderClass,
    paletteIndex: idx,
  };
}

export function resolveAccountRailIdentity(
  account: RailAccountLike,
  allAccounts: readonly RailAccountLike[] = []
): AccountRailIdentity {
  const shortLabel = resolveAccountRailShortLabel(account, allAccounts);
  const fullLabel =
    (account.display_name || '').trim() ||
    (account.email || '').trim() ||
    shortLabel;
  const monogram = buildAccountRailMonogram(shortLabel, account, allAccounts);
  const tone = resolveAccountRailTone(account, allAccounts);

  return {
    monogram,
    shortLabel,
    fullLabel,
    tone,
  };
}
