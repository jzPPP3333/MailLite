// 纯 TypeScript 零依赖工具模块：子地址生成、站点标签记忆与 OTP 新鲜度计算
// （同时被浏览器组件与 Node 直跑的 .test.ts 引用，禁止引入 DOM/Node 专属依赖）

export type MailAliasMode = 'plus' | 'catchall' | 'dot';

const PUBLIC_MAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'qq.com',
  'foxmail.com',
  '163.com',
  '126.com',
  'yeah.net',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'fastmail.com',
  'yahoo.com',
  'zoho.com',
]);

const LAST_ALIAS_TAG_KEY = 'mh_last_alias_tag';
const RAND_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

function splitEmail(email: string): { local: string; domain: string } | null {
  const trimmed = (email || '').trim();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0 || at === trimmed.length - 1) return null;
  return {
    local: trimmed.slice(0, at),
    domain: trimmed.slice(at + 1).toLowerCase(),
  };
}

function safeRand(rand: () => number): number {
  let value = 0;
  try {
    value = rand();
  } catch {
    value = 0;
  }
  if (!Number.isFinite(value) || value < 0) return 0;
  if (value >= 1) return 0.999999;
  return value;
}

function randomSuffix(rand: () => number, length = 4): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    const idx = Math.floor(safeRand(rand) * RAND_ALPHABET.length);
    out += RAND_ALPHABET[Math.min(RAND_ALPHABET.length - 1, Math.max(0, idx))];
  }
  return out;
}

function sanitizeTag(tag?: string): string {
  return (tag || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '')
    .slice(0, 24);
}

export function isCatchAllLikelyDomain(email: string): boolean {
  const parsed = splitEmail(email);
  if (!parsed) return false;
  return !PUBLIC_MAIL_DOMAINS.has(parsed.domain);
}

export function supportsGmailDotVariant(email: string): boolean {
  const parsed = splitEmail(email);
  if (!parsed) return false;
  return parsed.domain === 'gmail.com' || parsed.domain === 'googlemail.com';
}

function insertRandomDots(local: string, rand: () => number): string {
  const chars = Array.from(local);
  const gaps = chars.length - 1;
  if (gaps <= 0) return local;
  const desired = 1 + Math.floor(safeRand(rand) * 2);
  const count = Math.min(desired, gaps);
  const positions = new Set<number>();
  let guard = 0;
  while (positions.size < count && guard < 32) {
    positions.add(1 + Math.floor(safeRand(rand) * gaps));
    guard++;
  }
  if (positions.size < count) {
    for (let gap = 1; gap <= gaps && positions.size < count; gap++) {
      positions.add(gap);
    }
  }
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    if (i > 0 && positions.has(i)) out += '.';
    out += chars[i];
  }
  return out;
}

export function generateMailAlias(
  email: string,
  options: {
    mode: MailAliasMode;
    tag?: string;
    rand?: () => number;
  }
): string {
  const trimmed = (email || '').trim();
  const parsed = splitEmail(trimmed);
  if (!parsed) return trimmed;
  const rand = options.rand || Math.random;
  const { local, domain } = parsed;
  const cleanTag = sanitizeTag(options.tag);
  const baseLocal = local.split('+')[0] || local;

  const catchAllSupported = isCatchAllLikelyDomain(trimmed);

  // Catch-All 仅对自有/企业域可用；公共邮箱域名即使误传 catchall 也降级为可投递的 +tag 子地址
  if (options.mode === 'plus' || (options.mode === 'catchall' && !catchAllSupported)) {
    const suffix = cleanTag || randomSuffix(rand, 4);
    return `${baseLocal}+${suffix}@${domain}`;
  }

  if (options.mode === 'catchall') {
    const prefix = cleanTag || 'reg';
    return `${prefix}-${randomSuffix(rand, 4)}@${domain}`;
  }

  // dot：仅 Gmail / Googlemail 支持点号变体，其他域名原样返回
  if (domain !== 'gmail.com' && domain !== 'googlemail.com') {
    return trimmed;
  }
  const noDots = baseLocal.replace(/\./g, '');
  if (!noDots) return trimmed;
  return `${insertRandomDots(noDots, rand)}@${domain}`;
}

export function loadLastAliasTag(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(LAST_ALIAS_TAG_KEY) || '';
  } catch {
    return '';
  }
}

export function saveLastAliasTag(tag: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(LAST_ALIAS_TAG_KEY, (tag || '').trim());
  } catch {
    // 忽略隐私模式/配额等存储异常
  }
}

export interface OTPFreshness {
  fresh: boolean;
  remainingSec: number;
  totalSec: number;
  labelZh: string;
  labelEn: string;
}

export function computeOTPFreshness(
  receivedAt?: string | null,
  otpTTLSec?: number | null,
  nowMs?: number
): OTPFreshness {
  const totalSec =
    typeof otpTTLSec === 'number' && Number.isFinite(otpTTLSec) && otpTTLSec > 0
      ? otpTTLSec
      : 600;
  const expired: OTPFreshness = {
    fresh: false,
    remainingSec: 0,
    totalSec,
    labelZh: '已过期',
    labelEn: 'Expired',
  };
  if (!receivedAt) return expired;
  const parsedMs = Date.parse(receivedAt);
  if (!Number.isFinite(parsedMs)) return expired;
  const now = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
  const elapsedSec = Math.max(0, (now - parsedMs) / 1000);
  const remainingRaw = totalSec - elapsedSec;
  if (remainingRaw <= 0) return expired;
  const remainingSec = Math.min(totalSec, Math.ceil(remainingRaw));
  const shortLabel = (suffix: string) =>
    remainingSec >= 60
      ? `${Math.ceil(remainingSec / 60)}m`
      : `${remainingSec}${suffix}`;
  return {
    fresh: true,
    remainingSec,
    totalSec,
    labelZh: `有效 · 约 ${shortLabel('s')}`,
    labelEn: `Valid · ~${shortLabel('s')}`,
  };
}