import React from 'react';
import {
  formatBytes,
  type ChatBubbleMessage,
  type TGSceneKey,
  type TGSenderCategory,
} from '../api/client';
import { getCurrentLocale, trStatic } from '../i18n';
import { extractDistinctRecipientTarget } from '../utils/mailRouteDisplay';
import { splitHighlightSegments } from '../utils/searchQuery';
import {
  formatBubbleDateTime,
  formatCompactChatTime,
  formatFullBubbleDateTime,
} from '../utils/time';

// Telegram 官方风格的 7 组标志性渐变头像色盘
const TG_AVATAR_GRADIENTS = [
  'from-[#ff845e] to-[#d45246]', // 珊瑚红
  'from-[#febb5b] to-[#f68136]', // 琥珀橙
  'from-[#b694f9] to-[#6c61df]', // 紫罗兰
  'from-[#9ad164] to-[#46ba43]', // 翡翠绿
  'from-[#53edd6] to-[#28c9b7]', // 青松石
  'from-[#5bcbe3] to-[#359ad4]', // 天空蓝
  'from-[#ff8aac] to-[#d95574]', // 玫瑰粉
];

export type TGTimeBucket = 'today' | 'yesterday' | 'this_week' | 'earlier';

export function extractPrimaryEmail(raw?: string): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const parts = s.split(/[,;；]+/);
  for (const part of parts) {
    const p = part.trim();
    if (!p) continue;
    const lt = p.lastIndexOf('<');
    if (lt >= 0) {
      const gt = p.indexOf('>', lt + 1);
      if (gt >= 0) {
        const candidate = p.slice(lt + 1, gt).trim().toLowerCase();
        if (candidate.includes('@')) return candidate;
      }
    }
    const cleaned = p.replace(/^[\s"'<>]+|[\s"'<>]+$/g, '').toLowerCase();
    if (cleaned.includes('@') && !/\s/.test(cleaned)) {
      return cleaned;
    }
  }
  return '';
}

export function computeConversationKey(
  direction?: string,
  fromAddress?: string,
  fromName?: string,
  toAddress?: string
): string {
  if ((direction || '').trim().toLowerCase() === 'outbound') {
    const primaryTo = extractPrimaryEmail(toAddress);
    if (primaryTo) return primaryTo;
    const to = (toAddress || '').trim().toLowerCase();
    if (to) return to;
  }
  const primaryFrom = extractPrimaryEmail(fromAddress);
  if (primaryFrom) return primaryFrom;
  const addr = (fromAddress || '').trim().toLowerCase();
  if (addr) return addr;
  const name = (fromName || '').trim().toLowerCase();
  if (name) return `name:${name}`;
  return 'unknown';
}

export function getAvatarGradient(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % TG_AVATAR_GRADIENTS.length;
  return TG_AVATAR_GRADIENTS[idx];
}

export function getAvatarInitials(label: string, fallbackEmail = ''): string {
  const clean = (label || fallbackEmail || '?')
    .replace(/["'<>()[\]]/g, '')
    .trim();
  if (!clean) return '?';

  // 若首字符是中文/日韩字符，取第 1 个字
  const firstCode = clean.codePointAt(0) || 0;
  if (firstCode > 0x2e80) {
    return Array.from(clean)[0];
  }

  // 英文单词取前两个词首字母（如 GitHub Security -> GS），单个词或邮箱取前 2 个字母
  const words = clean.split(/[\s._@-]+/).filter(Boolean);
  if (words.length >= 2 && words[0][0] && words[1][0]) {
    const a = words[0][0].toUpperCase();
    const b = words[1][0].toUpperCase();
    if (/[A-Z0-9]/.test(a) && /[A-Z0-9]/.test(b)) {
      return `${a}${b}`;
    }
  }
  return clean.slice(0, 2).toUpperCase();
}

// 剥离多层 Re: / Fwd: / 回复: / 转发: 前缀，识别连续消息是否属于同一邮件话题
export function normalizeSubjectTopic(subject?: string): string {
  if (!subject) return '';
  let s = stripEmailNoise(subject).replace(/\s+/g, ' ').trim();
  const prefixRe = /^(?:(?:re|fw|fwd|答复|回复|转发)\s*(?:\[\d+\])?\s*[:：]\s*(?:\[\d+\]\s*)?)+/i;
  while (prefixRe.test(s)) {
    s = s.replace(prefixRe, '').trim();
  }
  return s.toLowerCase();
}

// 本地零外联推断联系人属于「人物 (people)」还是「通知与订阅 (feeds)」，与后端 SQL/Go 规则一致
const FEED_LOCAL_KEYWORDS = [
  'noreply',
  'no-reply',
  'no_reply',
  'donotreply',
  'do-not-reply',
  'notification',
  'notifications',
  'notify',
  'alert',
  'alerts',
  'billing',
  'invoice',
  'receipt',
  'receipts',
  'newsletter',
  'digest',
  'updates',
  'update',
  'security',
  'verify',
  'verification',
  'account',
  'accounts',
  'mailer-daemon',
  'postmaster',
  'automated',
  'system',
  'daemon',
  'bounce',
  'robot',
];

const FEED_TOKEN_EXACT = new Set([
  'info',
  'service',
  'support',
  'team',
  'hello',
  'auto',
  'news',
  'auth',
  'bot',
  'admin',
  'marketing',
  'promo',
]);

export function inferLocalSenderCategory(
  senderAddress?: string,
  senderKey?: string,
  categoryOverride?: '' | TGSenderCategory,
  otpCount = 0,
  hasVerify = false,
  outboundCount = 0
): TGSenderCategory {
  if (categoryOverride === 'people' || categoryOverride === 'feeds') {
    return categoryOverride;
  }
  const raw = (senderAddress || senderKey || '').trim().toLowerCase();
  const atIdx = raw.lastIndexOf('@');
  const localPart =
    atIdx >= 0 ? raw.slice(0, atIdx) : raw.replace(/^name:/, '');
  const domain = atIdx >= 0 ? raw.slice(atIdx + 1) : '';

  const isHardNoReply =
    localPart.includes('noreply') ||
    localPart.includes('no-reply') ||
    localPart.includes('no_reply') ||
    localPart.includes('donotreply') ||
    localPart.includes('do-not-reply') ||
    localPart.includes('do_not_reply') ||
    localPart.includes('mailer-daemon') ||
    localPart.includes('postmaster');

  if (outboundCount > 0 && !isHardNoReply) {
    return 'people';
  }

  if (otpCount > 0 || hasVerify || isHardNoReply) {
    return 'feeds';
  }

  const plusIdx = localPart.indexOf('+');
  const baseLocal = plusIdx > 0 ? localPart.slice(0, plusIdx) : localPart;
  const baseNoDigits = baseLocal.replace(/\d+$/, '');

  if (FEED_TOKEN_EXACT.has(baseLocal) || FEED_TOKEN_EXACT.has(baseNoDigits)) {
    return 'feeds';
  }

  const tokens = localPart.split(/[.\-_+\s]+/).filter(Boolean);
  if (tokens.some((t) => FEED_TOKEN_EXACT.has(t.replace(/\d+$/, '')))) {
    return 'feeds';
  }

  for (const kw of FEED_LOCAL_KEYWORDS) {
    if (localPart.includes(kw)) {
      return 'feeds';
    }
  }

  for (const kw of ['news', 'auth', 'auto']) {
    if (baseNoDigits.startsWith(kw) || baseNoDigits.endsWith(kw)) {
      return 'feeds';
    }
  }
  if (baseNoDigits.startsWith('bot') && baseNoDigits !== 'both') {
    return 'feeds';
  }
  if (
    baseNoDigits.endsWith('bot') &&
    !baseNoDigits.endsWith('abbot') &&
    !baseNoDigits.endsWith('talbot')
  ) {
    return 'feeds';
  }

  if (
    domain.startsWith('notifications.') ||
    domain.startsWith('mail.') ||
    domain.startsWith('em.') ||
    domain.includes('.notifications.') ||
    domain.includes('.mail.') ||
    domain.includes('.em.') ||
    domain === 'amazonses.com' ||
    domain.endsWith('.amazonses.com') ||
    domain === 'sendgrid.net' ||
    domain.endsWith('.sendgrid.net') ||
    domain === 'mailgun.org' ||
    domain.endsWith('.mailgun.org')
  ) {
    return 'feeds';
  }

  return 'people';
}

export const TG_SCENE_ORDER: TGSceneKey[] = [
  'security',
  'people',
  'billing',
  'dev',
  'promo',
];

const SCENE_SECURITY_KW = [
  'verify',
  'verification',
  'security',
  '2fa',
  'passcode',
  'login code',
  'launch code',
  'setup code',
  '验证码',
  '驗證碼',
  '设置代码',
  '設置代碼',
  '設定代碼',
  '安全中心',
  '安全提醒',
  '安全团队',
  '安全團隊',
  '登录验证',
  '登入驗證',
  '登錄驗證',
  '身份验证',
  '身份驗證',
  '密保',
];

const SCENE_BILLING_KW = [
  'billing',
  'invoice',
  'receipt',
  'payment',
  'stripe',
  'paypal',
  'paddle',
  'subscription',
  'statement',
  '发票',
  '账单',
  '收据',
  '订单',
  '支付',
  '扣款',
  '续费',
  '报销',
  '财务',
];

const SCENE_DEV_KW = [
  'github',
  'gitlab',
  'bitbucket',
  'cloudflare',
  'vercel',
  'netlify',
  'heroku',
  'amazonaws',
  'aliyun',
  'qcloud',
  'tencentcloud',
  '腾讯云',
  '阿里云',
  'sentry',
  'datadog',
  'grafana',
  'docker',
  'ci/cd',
  'pipeline',
  'deploy',
  'buildbot',
  'webhook',
  'ssl',
  '告警',
  '监控',
  '部署',
  '流水线',
  '证书',
];

export function inferLocalSenderScene(
  senderAddress?: string,
  senderKey?: string,
  senderName?: string,
  lastSubject?: string,
  category?: TGSenderCategory,
  sceneOverride?: '' | TGSceneKey,
  otpCount = 0,
  hasVerify = false
): TGSceneKey {
  if (
    sceneOverride === 'security' ||
    sceneOverride === 'people' ||
    sceneOverride === 'billing' ||
    sceneOverride === 'dev' ||
    sceneOverride === 'promo'
  ) {
    return sceneOverride;
  }
  if (category === 'people') {
    return 'people';
  }
  if (otpCount > 0 || hasVerify) {
    return 'security';
  }
  const haystack = `${senderAddress || ''} ${senderName || ''} ${
    lastSubject || ''
  } ${senderKey || ''}`.toLowerCase();
  if (SCENE_SECURITY_KW.some((kw) => haystack.includes(kw))) {
    return 'security';
  }
  if (SCENE_BILLING_KW.some((kw) => haystack.includes(kw))) {
    return 'billing';
  }
  if (SCENE_DEV_KW.some((kw) => haystack.includes(kw))) {
    return 'dev';
  }
  return 'promo';
}

export function formatSceneLabel(
  scene: TGSceneKey,
  tr: (zh: string, en: string) => string
): string {
  switch (scene) {
    case 'security':
      return tr('验证码与安全', 'Security & OTP');
    case 'people':
      return tr('真人往来', 'People & Direct');
    case 'billing':
      return tr('账单与财务', 'Billing & Receipts');
    case 'dev':
      return tr('开发与运维', 'Dev & Cloud');
    default:
      return tr('订阅与推广', 'Newsletters & Promo');
  }
}

export function formatSceneShortLabel(
  scene: TGSceneKey,
  tr: (zh: string, en: string) => string
): string {
  switch (scene) {
    case 'security':
      return tr('安全接码', 'Security');
    case 'people':
      return tr('真人往来', 'People');
    case 'billing':
      return tr('账单财务', 'Billing');
    case 'dev':
      return tr('开发运维', 'Dev');
    default:
      return tr('订阅推广', 'Promo');
  }
}

export function getFolderColorStyles(color?: string): {
  activePill: string;
  idleIcon: string;
  miniTag: string;
} {
  switch (color) {
    case 'emerald':
      return {
        activePill: 'bg-emerald-600 text-white shadow-2xs',
        idleIcon: 'text-emerald-600 dark:text-emerald-400',
        miniTag:
          'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
      };
    case 'amber':
      return {
        activePill: 'bg-amber-500 text-white shadow-2xs',
        idleIcon: 'text-amber-600 dark:text-amber-400',
        miniTag:
          'bg-amber-500/12 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300',
      };
    case 'violet':
      return {
        activePill: 'bg-violet-600 text-white shadow-2xs',
        idleIcon: 'text-violet-600 dark:text-violet-400',
        miniTag:
          'bg-violet-500/12 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
      };
    case 'rose':
      return {
        activePill: 'bg-rose-600 text-white shadow-2xs',
        idleIcon: 'text-rose-600 dark:text-rose-400',
        miniTag:
          'bg-rose-500/12 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
      };
    case 'cyan':
      return {
        activePill: 'bg-cyan-600 text-white shadow-2xs',
        idleIcon: 'text-cyan-600 dark:text-cyan-400',
        miniTag:
          'bg-cyan-500/12 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300',
      };
    default:
      return {
        activePill: 'bg-tg-accent text-white shadow-2xs',
        idleIcon: 'text-tg-accent-ink dark:text-tg-accent-soft',
        miniTag:
          'bg-tg-accent/12 text-tg-accent-ink dark:bg-tg-elevated dark:text-tg-accent-bright',
      };
  }
}

// 规范化自定义文件夹的发件域名后缀/通配规则（与后端 Go NormalizeFolderPattern 保持 100% 同构）
export function normalizeFolderPattern(raw: string): string {
  let p = (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^["'<> ]+|["'<> ]+$/g, '');
  if (!p || /[\s,;]/.test(p)) return '';
  if (!p.replace(/[*@.]/g, '')) return '';

  if (p.startsWith('@')) {
    p = `*${p}`;
  } else if (!p.includes('@')) {
    if (p.startsWith('*.')) {
      p = `*@${p}`;
    } else if (p.startsWith('.')) {
      p = `*@*${p}`;
    } else if (!p.includes('*') && p.includes('.')) {
      p = `*@${p}`;
    }
  }
  p = p.replace(/\*+/g, '*');
  return p.slice(0, 120);
}

function wildcardLinearMatch(pattern: string, target: string): boolean {
  let pi = 0;
  let ti = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < target.length) {
    if (pi < pattern.length && pattern[pi] === target[ti]) {
      pi += 1;
      ti += 1;
    } else if (pi < pattern.length && pattern[pi] === '*') {
      starIdx = pi;
      matchIdx = ti;
      pi += 1;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx += 1;
      ti = matchIdx;
    } else {
      return false;
    }
  }
  while (pi < pattern.length && pattern[pi] === '*') {
    pi += 1;
  }
  return pi === pattern.length;
}

export function matchFolderPattern(
  rawPattern: string,
  senderEmailOrKey?: string
): boolean {
  const pat = normalizeFolderPattern(rawPattern);
  if (!pat) return false;
  let target = (senderEmailOrKey || '').trim().toLowerCase();
  if (!target) return false;

  if (target.startsWith('name:')) {
    if (pat.includes('@')) return false;
    target = target.slice(5);
  }

  if (pat.startsWith('*@')) {
    const at = target.lastIndexOf('@');
    if (at <= 0 || at >= target.length - 1) return false;
    const domain = target.slice(at + 1);
    const domPat = pat.slice(2);
    if (domPat.startsWith('*.') && !domPat.slice(2).includes('*')) {
      const suffix = domPat.slice(2);
      return domain === suffix || domain.endsWith(`.${suffix}`);
    }
    if (!domPat.includes('*')) {
      return domain === domPat || domain.endsWith(`.${domPat}`);
    }
  }

  if (!pat.includes('*')) {
    return target === pat;
  }
  return wildcardLinearMatch(pat, target);
}

export function matchAnyFolderPattern(
  patterns?: string[],
  senderKey?: string,
  senderAddress?: string
): boolean {
  if (!patterns || patterns.length === 0) return false;
  for (const p of patterns) {
    if (senderKey && matchFolderPattern(p, senderKey)) return true;
    if (
      senderAddress &&
      senderAddress !== senderKey &&
      matchFolderPattern(p, senderAddress)
    ) {
      return true;
    }
  }
  return false;
}

const MULTI_PART_TLDS = new Set([
  'edu.cn',
  'com.cn',
  'org.cn',
  'gov.cn',
  'net.cn',
  'ac.cn',
  'co.uk',
  'ac.uk',
  'co.jp',
  'com.hk',
  'edu.hk',
  'com.tw',
  'edu.tw',
]);

// 从发件邮箱提取适合一键添加的根域名通配建议（如 noreply@notify.cloudflare.com -> *@cloudflare.com）
export function extractRootDomainPattern(emailOrKey?: string): string {
  const clean = (emailOrKey || '').trim().toLowerCase();
  const at = clean.lastIndexOf('@');
  if (at <= 0 || at >= clean.length - 1) return '';
  const domain = clean.slice(at + 1);
  const parts = domain.split('.').filter(Boolean);
  if (parts.length < 2) return '';

  const tail2 = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(tail2) && parts.length >= 3) {
    return `*@${parts.slice(-3).join('.')}`;
  }
  return `*@${tail2}`;
}

// 左侧会话列表时间分组桶（今天 / 昨天 / 本周 / 更早）
export function getThreadTimeBucket(iso?: string): TGTimeBucket {
  if (!iso) return 'earlier';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'earlier';

  const now = new Date();
  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return 'today';
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return 'yesterday';
  }

  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
  if (diffDays >= 0 && diffDays < 7) {
    return 'this_week';
  }
  return 'earlier';
}

export function formatTimeBucketLabel(
  bucket: TGTimeBucket,
  tr: (zh: string, en: string) => string
): string {
  switch (bucket) {
    case 'today':
      return tr('今天', 'Today');
    case 'yesterday':
      return tr('昨天', 'Yesterday');
    case 'this_week':
      return tr('本周', 'This Week');
    default:
      return tr('更早', 'Earlier');
  }
}

// 附件文件后缀徽标着色与短标签（供气泡与右侧联系人透视栏文件网格使用）
export function getAttachmentKindBadge(
  filename: string,
  contentType = ''
): { ext: string; cls: string } {
  const lower = (filename || '').toLowerCase();
  const ct = (contentType || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  const rawExt = dot >= 0 ? lower.slice(dot + 1).slice(0, 4).toUpperCase() : '';

  if (rawExt === 'PDF' || ct.includes('pdf')) {
    return {
      ext: 'PDF',
      cls: 'bg-rose-500/15 text-rose-600 dark:bg-rose-500/25 dark:text-rose-300',
    };
  }
  if (
    ['PNG', 'JPG', 'JPEG', 'WEBP', 'GIF', 'SVG'].includes(rawExt) ||
    ct.startsWith('image/')
  ) {
    return {
      ext: rawExt || 'IMG',
      cls: 'bg-sky-500/15 text-sky-600 dark:bg-sky-500/25 dark:text-sky-300',
    };
  }
  if (['XLS', 'XLSX', 'CSV'].includes(rawExt) || ct.includes('spreadsheet')) {
    return {
      ext: rawExt || 'XLS',
      cls: 'bg-emerald-500/15 text-emerald-600 dark:bg-emerald-500/25 dark:text-emerald-300',
    };
  }
  if (['ZIP', 'TAR', 'GZ', '7Z', 'RAR'].includes(rawExt)) {
    return {
      ext: rawExt || 'ZIP',
      cls: 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/25 dark:text-amber-300',
    };
  }
  return {
    ext: rawExt || 'FILE',
    cls: 'bg-tg-accent/14 text-tg-accent-ink dark:bg-tg-accent/25 dark:text-tg-accent-bright',
  };
}

// Telegram 左侧会话列表紧凑时间格式（今天显示刚刚/HH:mm，昨天，本周显示周几，更早显示日期）
export function formatTGChatListTime(iso?: string): string {
  return formatCompactChatTime(iso, getCurrentLocale() === 'en');
}

// 气泡时间戳：日期 + 精确时分（如 12月27日 14:28，跨年显示年份）
export function formatTGBubbleDateTime(iso: string): string {
  return formatBubbleDateTime(iso, getCurrentLocale() === 'en');
}

// 气泡点击展开的完整具体日期时间（始终包含年份，如 2026年12月27日 14:28）
export function formatTGBubbleFullDateTime(iso: string): string {
  return formatFullBubbleDateTime(iso, getCurrentLocale() === 'en');
}

// 气泡右下角精确时分（如 14:28）
export function formatTGBubbleTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const localeTag = getCurrentLocale() === 'en' ? 'en-US' : 'zh-CN';
  return date.toLocaleTimeString(localeTag, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

// 聊天流居中的跨天日期胶囊（今天 / 昨天 / X月X日 / XXXX年X月X日）
export function formatTGDatePill(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const isEn = getCurrentLocale() === 'en';
  const now = new Date();

  if (
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  ) {
    return trStatic('今天', 'Today');
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return trStatic('昨天', 'Yesterday');
  }

  if (date.getFullYear() === now.getFullYear()) {
    if (isEn) {
      return date.toLocaleDateString('en-US', {
        month: 'long',
        day: 'numeric',
      });
    }
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  if (isEn) {
    return date.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatTGBytes(bytes: number): string {
  if (!bytes || bytes <= 0) {
    return trStatic('未知大小', 'Unknown size');
  }
  return formatBytes(bytes);
}

export function getDayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

// 剥离营销邮件常见的隐形填充字符（U+034F / 零宽字符 / MSO 条件注释残留 / 前导裸 CSS 规则块）
export function stripEmailNoise(raw?: string): string {
  if (!raw) return '';
  let s = raw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[endif\]-->/gi, '')
    .replace(/[\u034f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    .replace(/\u2007{2,}/g, ' ')
    .replace(/(?:\s*\u2007\s*)+/g, ' ');

  if (
    /^\s*(?:body\s*\{|-webkit-text-size-adjust|\.ExternalClass)/i.test(s) ||
    /\{[^{}]{3,240}:[^{}]{1,240}\}\s*[#.a-zA-Z0-9_*]+\s*\{/.test(s)
  ) {
    s = s
      .replace(
        /(?:@media\s+[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}|[a-zA-Z0-9_.\-#*,:\s>\[\]="'()]+\{[^{}]*\})/g,
        ' '
      )
      .trim();
  }
  return s;
}

export function cleanPreviewText(raw?: string): string {
  return stripEmailNoise(raw).replace(/\s+/g, ' ').trim();
}

// 清理邮件纯文本中连续空白空行及纯文本回退常见的 [image: xxx] 占位噪音，使其适合聊天气泡阅读
export function normalizeBubbleText(text: string, fallbackSnippet = ''): string {
  const cleanedText = stripEmailNoise(text).replace(/\r\n/g, '\n');
  const src = cleanedText.trim()
    ? cleanedText
    : stripEmailNoise(fallbackSnippet).replace(/\r\n/g, '\n');
  if (!src.trim()) return '';
  const normalized = src
    .replace(/<<((?:https?:\/\/)[^>\s]+)>>/gi, '$1')
    .replace(/<((?:https?:\/\/)[^>\s]+)>/gi, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const withoutImagePlaceholders = normalized
    .replace(/^\s*\[(?:image|cid)\s*:[^\n\]]{1,120}\]\s*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return withoutImagePlaceholders || normalized;
}

const URL_REGEX = /(https?:\/\/[^\s<>"')\]}]+)/gi;

// 折算长链接后的纯文本视觉有效字符数，避免仅带一两条长确认链接的短通知邮件被误判折叠
export function estimateBubbleVisualLength(text: string): number {
  if (!text) return 0;
  return text.replace(URL_REGEX, (url) =>
    url.length > 64 ? 'x'.repeat(64) : url
  ).length;
}

const SEARCH_MARK_CLS =
  'mh-search-mark bg-amber-300/60 dark:bg-amber-400/30 text-inherit rounded-[3px] px-[1.5px]';

function renderHighlightedChunk(
  chunk: string,
  highlightTerms: readonly string[] | undefined,
  keyPrefix: string
): React.ReactNode {
  if (!highlightTerms || highlightTerms.length === 0) return chunk;
  const segs = splitHighlightSegments(chunk, highlightTerms);
  if (segs.length === 1 && !segs[0].match) return chunk;
  return segs.map((seg, i) =>
    seg.match
      ? React.createElement(
          'mark',
          { key: `${keyPrefix}-m-${i}`, className: SEARCH_MARK_CLS },
          seg.text
        )
      : React.createElement(React.Fragment, { key: `${keyPrefix}-t-${i}` }, seg.text)
  );
}

// 将纯文本安全拆分为普通文本与可点击外链节点（搜索态下在普通文本与链接文本内部组合高亮，不破坏超链接点击）
export function renderLinkedText(
  text: string,
  highlightTerms?: readonly string[]
): React.ReactNode {
  if (!text) return null;
  const parts = text.split(URL_REGEX);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      return React.createElement(
        'a',
        {
          key: idx,
          href: part,
          target: '_blank',
          rel: 'noopener noreferrer',
          onClick: (e: React.MouseEvent) => e.stopPropagation(),
          className:
            'text-tg-accent-ink dark:text-tg-accent-soft hover:underline break-all',
        },
        renderHighlightedChunk(part, highlightTerms, `u-${idx}`)
      );
    }
    return React.createElement(
      React.Fragment,
      { key: idx },
      renderHighlightedChunk(part, highlightTerms, `p-${idx}`)
    );
  });
}

export function isSafeHttpUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

export function extractDistinctToAddress(
  accountEmail?: string,
  toAddress?: string
): string {
  return extractDistinctRecipientTarget(accountEmail, toAddress);
}

// 剥离邮件历史引用块与常见签名尾注，仅保留当前发言正文（100% 本地零外联确定性提取）
function stripQuotedHistoryAndSignature(rawText: string): string {
  if (!rawText) return '';
  const lines = rawText.replace(/\r\n/g, '\n').split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('>')) continue;
    if (
      /^on\s+.+wrote:\s*$/i.test(trimmed) ||
      /^在\s*.+写道[:：]\s*$/i.test(trimmed) ||
      /^-{2,}\s*(?:original message|原始邮件|forwarded message)/i.test(trimmed) ||
      /^发件人[:：]\s*/i.test(trimmed)
    ) {
      break;
    }
    if (trimmed === '--' || trimmed === '—' || trimmed === '___') {
      break;
    }
    kept.push(trimmed);
  }
  return kept.join('\n');
}

export interface WaitingQuestionItem {
  id: string;
  messageId: number;
  question: string;
  receivedAt: string;
}

// 本地确定性提取某个邮件正文中的自然语言提问句（自动剔除 URL 查询参数中的 ?）
function extractQuestionsFromText(text: string, maxPerMsg = 3): string[] {
  const clean = stripQuotedHistoryAndSignature(text)
    .replace(/https?:\/\/[^\s<>"')\]}]+/gi, ' ')
    .replace(/<[^>]+>/g, ' ');
  if (!clean || (!clean.includes('?') && !clean.includes('？'))) return [];

  const out: string[] = [];
  const seen = new Set<string>();
  const lines = clean.split('\n');

  for (const rawLine of lines) {
    // 去掉开头的编号前缀如 "1. " / "- " / "• "
    const line = rawLine.replace(/^\s*(?:[\d①-⑨]+[.)、]|[-*•·])\s*/, '').trim();
    if (!line || (!line.includes('?') && !line.includes('？'))) continue;

    const segments = line.split(/(?<=[?？。!！；;])\s*/);
    for (const seg of segments) {
      const s = seg.replace(/^\s*(?:[\d①-⑨]+[.)、]|[-*•·])\s*/, '').replace(/\s+/g, ' ').trim();
      if (!s || (!s.endsWith('?') && !s.endsWith('？'))) continue;
      if (s.length < 4 || s.length > 115) continue;
      // 过滤引导语（例如“我有三个问题：”不带问号，或者纯寒暄反问）
      const normKey = s.toLowerCase();
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      out.push(s);
      if (out.length >= maxPerMsg) return out;
    }
  }
  return out;
}

// 对标 ChatInbox 底部「✦ 等你回复」智能待办卡：仅针对我方尚未回复的最新对方来信提取最多 3 个待答问题
export function extractWaitingOnYouQuestions(
  orderedMessages: ChatBubbleMessage[],
  maxTotal = 3
): { latestInboundId: number; items: WaitingQuestionItem[] } {
  if (!orderedMessages.length) return { latestInboundId: 0, items: [] };
  const lastMsg = orderedMessages[orderedMessages.length - 1];
  // 若最后一封已是我方发出的回信，说明当前并不处于“等我回复”阻塞态
  if (lastMsg.direction === 'outbound') {
    return { latestInboundId: 0, items: [] };
  }

  let lastOutboundIdx = -1;
  for (let i = orderedMessages.length - 1; i >= 0; i--) {
    if (orderedMessages[i].direction === 'outbound') {
      lastOutboundIdx = i;
      break;
    }
  }

  const trailingInbounds = orderedMessages
    .slice(Math.max(lastOutboundIdx + 1, orderedMessages.length - 3))
    .filter((m) => m.direction !== 'outbound');

  const items: WaitingQuestionItem[] = [];
  const seenQ = new Set<string>();
  let latestInboundId = 0;

  for (let i = trailingInbounds.length - 1; i >= 0; i--) {
    const m = trailingInbounds[i];
    if (m.id > latestInboundId) latestInboundId = m.id;
    const bodySrc = normalizeBubbleText(m.text_body, m.snippet);
    const qs = extractQuestionsFromText(bodySrc, maxTotal);
    for (const q of qs) {
      const k = q.toLowerCase();
      if (seenQ.has(k)) continue;
      seenQ.add(k);
      items.push({
        id: `${m.id}:${items.length}`,
        messageId: m.id,
        question: q,
        receivedAt: m.received_at,
      });
      if (items.length >= maxTotal) break;
    }
    if (items.length >= maxTotal) break;
  }

  return { latestInboundId, items };
}

export interface WaitingInspectorEntry {
  id: string;
  actor: 'peer' | 'self';
  text: string;
  messageId: number;
  receivedAt: string;
}

const SELF_FOLLOWUP_PROMISE_RE =
  /(?:稍后|晚点|过会|确认后再|核实后再|再回复|跟进|发给你|发您|整理后|check with|get back to|follow up|let you know|send (?:it|over) later)/i;

// 对标 ChatInbox 右侧联系人抽屉「等待中」摘要组：汇总近期对方未决提问与我方承诺跟进事项
export function extractWaitingInspectorItems(
  messagesDesc: ChatBubbleMessage[],
  maxItems = 4
): WaitingInspectorEntry[] {
  if (!messagesDesc.length) return [];
  const recent = messagesDesc.slice(0, 8);
  const entries: WaitingInspectorEntry[] = [];
  const seen = new Set<string>();

  for (const m of recent) {
    const isOut = m.direction === 'outbound';
    const bodySrc = normalizeBubbleText(m.text_body, m.snippet);
    if (!bodySrc) continue;

    if (!isOut) {
      const qs = extractQuestionsFromText(bodySrc, 3);
      for (const q of qs) {
        const key = `p:${q.toLowerCase()}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          id: `${m.id}-p-${entries.length}`,
          actor: 'peer',
          text: q,
          messageId: m.id,
          receivedAt: m.received_at,
        });
        if (entries.length >= maxItems) return entries;
      }
    } else {
      const clean = stripQuotedHistoryAndSignature(bodySrc);
      const sentences = clean
        .split(/(?<=[。!！?？\n])\s*/)
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter((s) => s.length >= 5 && s.length <= 96);
      for (const s of sentences) {
        if (SELF_FOLLOWUP_PROMISE_RE.test(s)) {
          const key = `s:${s.toLowerCase()}`;
          if (seen.has(key)) continue;
          seen.add(key);
          entries.push({
            id: `${m.id}-s-${entries.length}`,
            actor: 'self',
            text: s,
            messageId: m.id,
            receivedAt: m.received_at,
          });
          break;
        }
      }
      if (entries.length >= maxItems) return entries;
    }
  }
  return entries;
}

// 本地统计 HTML 邮件中外链远程图片/追踪像素数量（零网络请求）
export function countRemoteImagesInHTML(html?: string): number {
  if (!html || !html.includes('<img')) return 0;
  const matches = html.match(/<img\b[^>]*\bsrc\s*=\s*["']?https?:\/\//gi);
  return matches ? matches.length : 0;
}
