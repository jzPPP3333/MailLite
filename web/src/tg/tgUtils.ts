import React from 'react';
import { formatBytes, type TGSenderCategory } from '../api/client';
import { getCurrentLocale, trStatic } from '../i18n';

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

export function computeSenderKey(fromAddress?: string, fromName?: string): string {
  return computeConversationKey('inbound', fromAddress, fromName, '');
}

export function computeConversationKey(
  direction?: string,
  fromAddress?: string,
  fromName?: string,
  toAddress?: string
): string {
  if ((direction || '').trim().toLowerCase() === 'outbound') {
    const to = (toAddress || '').trim().toLowerCase();
    if (to) return to;
  }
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
  const prefixRe = /^(?:(?:re|fw|fwd|答复|回复|转发)\s*(?:\[\d+\])?\s*[:：]\s*)+/i;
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
    cls: 'bg-[#3390ec]/15 text-[#2481cc] dark:bg-[#3390ec]/25 dark:text-[#7cc4ff]',
  };
}

// Telegram 左侧会话列表紧凑时间格式（今天显示刚刚/HH:mm，昨天，本周显示周几，更早显示日期）
export function formatTGChatListTime(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const isEn = getCurrentLocale() === 'en';
  const localeTag = isEn ? 'en-US' : 'zh-CN';
  const now = new Date();
  const diffSec = Math.floor((now.getTime() - date.getTime()) / 1000);
  if (diffSec >= 0 && diffSec < 45) {
    return trStatic('刚刚', 'Just now');
  }

  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(localeTag, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  }

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return trStatic('昨天', 'Yesterday');

  const diffDays = Math.floor((now.getTime() - date.getTime()) / 86400000);
  if (diffDays >= 0 && diffDays < 6) {
    const weekdays = isEn
      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return weekdays[date.getDay()];
  }

  if (date.getFullYear() === now.getFullYear()) {
    if (isEn) {
      return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      });
    }
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }
  if (isEn) {
    return `${date.getMonth() + 1}/${date.getDate()}/${String(date.getFullYear()).slice(2)}`;
  }
  return `${String(date.getFullYear()).slice(2)}/${date.getMonth() + 1}/${date.getDate()}`;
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

// 清理邮件纯文本中连续空白空行，使其适合聊天气泡阅读
export function normalizeBubbleText(text: string, fallbackSnippet = ''): string {
  const cleanedText = stripEmailNoise(text).replace(/\r\n/g, '\n');
  const src = cleanedText.trim()
    ? cleanedText
    : stripEmailNoise(fallbackSnippet).replace(/\r\n/g, '\n');
  if (!src.trim()) return '';
  return src
    .replace(/<<((?:https?:\/\/)[^>\s]+)>>/gi, '$1')
    .replace(/<((?:https?:\/\/)[^>\s]+)>/gi, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const URL_REGEX = /(https?:\/\/[^\s<>"')\]}]+)/gi;

// 将纯文本安全拆分为普通文本与可点击外链节点
export function renderLinkedText(text: string): React.ReactNode {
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
            'text-[#2481cc] dark:text-[#6ab2f2] hover:underline break-all',
        },
        part
      );
    }
    return React.createElement(React.Fragment, { key: idx }, part);
  });
}

export function isSafeHttpUrl(url?: string | null): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()));
}

export function extractDistinctToAddress(
  accountEmail?: string,
  toAddress?: string
): string {
  const rawTo = (toAddress || '').trim();
  if (!rawTo) return '';
  const acct = (accountEmail || '').trim().toLowerCase();
  const angleMatch = rawTo.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  const cleanTo = (angleMatch ? angleMatch[1] : rawTo).trim();
  if (!cleanTo || cleanTo.toLowerCase() === acct) {
    return '';
  }
  return cleanTo;
}
