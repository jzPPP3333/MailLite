export interface ParsedSearchToken {
  raw: string;
  value: string;
  quoted: boolean;
  start: number;
  end: number;
}

export interface ActiveSearchChip {
  rawToken: string;
  labelZh: string;
  labelEn: string;
  kind: 'filter' | 'exclude' | 'scope' | 'date';
}

export interface SearchSuggestionItem {
  id: string;
  insertText: string;
  label: string;
  hintZh: string;
  hintEn: string;
  appendSpace: boolean;
}

export interface SearchSuggestionContext {
  senders?: Array<{
    address: string;
    name?: string;
    customName?: string;
  }>;
  accounts?: Array<{
    email: string;
    displayName?: string;
  }>;
}

export interface QuickSearchChipDef {
  id: string;
  token: string;
  labelZh: string;
  labelEn: string;
  group?: 'date';
}

export const QUICK_SEARCH_CHIPS: QuickSearchChipDef[] = [
  { id: 'att', token: 'has:attachment', labelZh: '含附件', labelEn: 'Attachments' },
  { id: 'unread', token: 'is:unread', labelZh: '未读', labelEn: 'Unread' },
  { id: 'otp', token: 'has:otp', labelZh: '验证码', labelEn: 'OTP' },
  { id: 'starred', token: 'is:starred', labelZh: '星标', labelEn: 'Starred' },
  { id: '7d', token: 'newer_than:7d', labelZh: '近 7 天', labelEn: 'Last 7d', group: 'date' },
  { id: '30d', token: 'newer_than:30d', labelZh: '近 30 天', labelEn: 'Last 30d', group: 'date' },
  { id: 'sent', token: 'in:sent', labelZh: '已发送', labelEn: 'Sent' },
];

const KNOWN_OPERATORS = new Set([
  'from',
  'to',
  'subject',
  'subj',
  'body',
  'text',
  'account',
  'acc',
  'in',
  'folder',
  'has',
  'is',
  'after',
  'since',
  'before',
  'until',
  'newer_than',
  'older_than',
  'filename',
  'att',
  're',
  'regex',
]);

const TEXT_VALUE_OPERATORS = new Set([
  'from',
  'to',
  'subject',
  'subj',
  'body',
  'text',
  'filename',
  'att',
  'account',
  'acc',
]);

const RECENT_SEARCHES_KEY = 'maillite:recent_searches:v1';
const MAX_RECENT_SEARCHES = 8;

function isQuoteOpen(ch: string): string | null {
  if (ch === '"') return '"';
  if (ch === "'") return "'";
  if (ch === '“') return '”';
  if (ch === '‘') return '’';
  return null;
}

function canOpenQuote(prefix: string): boolean {
  if (!prefix || prefix === '-') return true;
  const last = prefix[prefix.length - 1];
  return last === ':' || last === '：';
}

function isSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\u3000';
}

/**
 * 与后端保持一致的引号感知分词（支持中文全角引号与冒号，且不误伤 O'Brien / don't）。
 */
export function tokenizeSearchQuery(raw: string): ParsedSearchToken[] {
  const input = raw || '';
  const tokens: ParsedSearchToken[] = [];
  let i = 0;
  const n = input.length;

  while (i < n) {
    while (i < n && isSpace(input[i])) i++;
    if (i >= n) break;

    const start = i;
    let value = '';
    let quoted = false;
    let closeQuote: string | null = null;

    while (i < n) {
      const ch = input[i];
      if (closeQuote) {
        if (
          ch === closeQuote ||
          (closeQuote === '”' && ch === '"') ||
          (closeQuote === '’' && ch === "'")
        ) {
          closeQuote = null;
        } else {
          value += ch;
        }
        i++;
        continue;
      }

      const cq = isQuoteOpen(ch);
      if (cq && canOpenQuote(value)) {
        closeQuote = cq;
        if (value.length === 0) quoted = true;
        i++;
        continue;
      }

      if (isSpace(ch)) {
        break;
      }
      value += ch;
      i++;
    }

    const rawSlice = input.slice(start, i);
    if (value.trim() !== '') {
      tokens.push({
        raw: rawSlice,
        value: value.trim(),
        quoted,
        start,
        end: i,
      });
    }
  }
  return tokens;
}

export function splitOperatorToken(
  token: string
): { op: string; val: string } | null {
  let sepIdx = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === ':' || ch === '：') {
      sepIdx = i;
      break;
    }
  }
  if (sepIdx <= 0) return null;
  const op = token.slice(0, sepIdx).trim().toLowerCase();
  if (!KNOWN_OPERATORS.has(op)) return null;
  return { op, val: token.slice(sepIdx + 1).trim() };
}

/**
 * 提取用于前端高亮的关键词列表（去重、忽略排除项/OR/非文本算子、按长度降序）。
 */
export function extractSearchHighlightTerms(rawQuery: string): string[] {
  const trimmed = (rawQuery || '').trim();
  if (!trimmed) return [];
  const tokens = tokenizeSearchQuery(trimmed);
  const terms: string[] = [];
  const seen = new Set<string>();

  const push = (val: string) => {
    const clean = val.trim();
    if (!clean) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    terms.push(clean);
  };

  for (const tk of tokens) {
    if (!tk.quoted && tk.value === 'OR') continue;
    if (!tk.quoted && tk.value.startsWith('-') && tk.value.length > 1) {
      continue;
    }
    if (!tk.quoted) {
      const opInfo = splitOperatorToken(tk.value);
      if (opInfo) {
        if (TEXT_VALUE_OPERATORS.has(opInfo.op) && opInfo.val) {
          push(opInfo.val);
        }
        continue;
      }
    }
    push(tk.value);
  }

  terms.sort((a, b) => b.length - a.length);
  return terms.slice(0, 8);
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function formatRelativeDurationLabel(rawVal: string): { zh: string; en: string } {
  const v = rawVal.trim().toLowerCase();
  if (v === 'today' || v === '今天') return { zh: '今天', en: 'today' };
  if (v === 'yesterday' || v === '昨天') return { zh: '昨天', en: 'yesterday' };
  const m = /^(\d+)([hdwmy])$/.exec(v);
  if (!m) return { zh: rawVal, en: rawVal };
  const n = m[1];
  switch (m[2]) {
    case 'h':
      return { zh: `${n} 小时`, en: `${n}h` };
    case 'd':
      return { zh: `${n} 天`, en: `${n}d` };
    case 'w':
      return { zh: `${n} 周`, en: `${n}w` };
    case 'm':
      return { zh: `${n} 个月`, en: `${n}m` };
    case 'y':
      return { zh: `${n} 年`, en: `${n}y` };
    default:
      return { zh: rawVal, en: rawVal };
  }
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const MAX_HIGHLIGHT_MATCHES = 160;

/**
 * 将纯文本按命中词安全切分为普通段与高亮段，零 HTML 拼接；
 * 设置单段最大高亮次数上限，防止超长纯文本搜索单字时生成数千个 <mark> 节点。
 */
export function splitHighlightSegments(
  text: string,
  terms: readonly string[]
): HighlightSegment[] {
  if (!text) return [];
  if (!terms || terms.length === 0) {
    return [{ text, match: false }];
  }
  const cleanTerms = terms
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);
  if (cleanTerms.length === 0) {
    return [{ text, match: false }];
  }

  const pattern = cleanTerms.map(escapeRegExp).join('|');
  const re = new RegExp(`(${pattern})`, 'gi');
  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  let matchCount = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex++;
      continue;
    }
    if (m.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, m.index), match: false });
    }
    segments.push({ text: m[0], match: true });
    lastIndex = m.index + m[0].length;
    matchCount++;
    if (matchCount >= MAX_HIGHLIGHT_MATCHES) {
      break;
    }
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), match: false });
  }
  return segments;
}

/**
 * 将当前查询中的算子和排除词解析为可读标签芯片，供状态栏展示与一键移除。
 */
export function parseActiveSearchChips(rawQuery: string): ActiveSearchChip[] {
  const tokens = tokenizeSearchQuery(rawQuery);
  const chips: ActiveSearchChip[] = [];

  for (const tk of tokens) {
    if (tk.quoted || tk.value === 'OR') continue;
    let negated = false;
    let body = tk.value;
    if (body.startsWith('-') && body.length > 1 && !/^-+$/.test(body)) {
      negated = true;
      body = body.slice(1);
    }
    const opInfo = splitOperatorToken(body);
    if (!opInfo) {
      if (negated) {
        chips.push({
          rawToken: tk.raw,
          labelZh: `排除: ${body}`,
          labelEn: `Exclude: ${body}`,
          kind: 'exclude',
        });
      }
      continue;
    }

    const { op, val } = opInfo;
    if (!val) continue;
    const prefixZh = negated ? '非 ' : '';
    const prefixEn = negated ? 'Not ' : '';
    const lowVal = val.toLowerCase();

    if (op === 'has') {
      if (lowVal === 'attachment' || lowVal === 'att' || lowVal === '附件') {
        chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}含附件`, labelEn: `${prefixEn}Attachment`, kind: 'filter' });
      } else if (lowVal === 'otp' || lowVal === 'code' || lowVal === '验证码') {
        chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}验证码`, labelEn: `${prefixEn}OTP`, kind: 'filter' });
      } else if (lowVal === 'verify' || lowVal === 'link' || lowVal === '链接') {
        chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}验证链接`, labelEn: `${prefixEn}Verify link`, kind: 'filter' });
      }
    } else if (op === 'is') {
      const map: Record<string, [string, string]> = {
        unread: ['未读', 'Unread'],
        未读: ['未读', 'Unread'],
        read: ['已读', 'Read'],
        已读: ['已读', 'Read'],
        starred: ['星标', 'Starred'],
        star: ['星标', 'Starred'],
        星标: ['星标', 'Starred'],
        sent: ['已发送', 'Sent'],
        已发送: ['已发送', 'Sent'],
        spam: ['垃圾箱', 'Spam'],
        junk: ['垃圾箱', 'Spam'],
        垃圾: ['垃圾箱', 'Spam'],
        snoozed: ['稍后处理', 'Snoozed'],
        稍后: ['稍后处理', 'Snoozed'],
      };
      const pair = Object.hasOwn(map, lowVal) ? map[lowVal] : undefined;
      if (pair) {
        chips.push({
          rawToken: tk.raw,
          labelZh: `${prefixZh}${pair[0]}`,
          labelEn: `${prefixEn}${pair[1]}`,
          kind: negated ? 'exclude' : 'filter',
        });
      }
    } else if (op === 'in' || op === 'folder') {
      const map: Record<string, [string, string]> = {
        inbox: ['收件箱', 'Inbox'],
        收件箱: ['收件箱', 'Inbox'],
        sent: ['已发送', 'Sent'],
        已发送: ['已发送', 'Sent'],
        spam: ['垃圾箱', 'Spam'],
        junk: ['垃圾箱', 'Spam'],
        垃圾: ['垃圾箱', 'Spam'],
        垃圾箱: ['垃圾箱', 'Spam'],
        snoozed: ['稍后处理', 'Snoozed'],
        all: ['全部邮件', 'All mail'],
      };
      const pair = Object.hasOwn(map, lowVal) ? map[lowVal] : undefined;
      if (pair) {
        chips.push({
          rawToken: tk.raw,
          labelZh: `${prefixZh}位置: ${pair[0]}`,
          labelEn: `${prefixEn}In: ${pair[1]}`,
          kind: 'scope',
        });
      }
    } else if (op === 'newer_than' || op === 'after' || op === 'since') {
      const prettyDate = formatRelativeDurationLabel(val);
      chips.push({
        rawToken: tk.raw,
        labelZh:
          op === 'newer_than'
            ? `近 ${prettyDate.zh}`
            : `晚于 ${prettyDate.zh}`,
        labelEn:
          op === 'newer_than'
            ? `Last ${prettyDate.en}`
            : `After ${prettyDate.en}`,
        kind: 'date',
      });
    } else if (op === 'older_than' || op === 'before' || op === 'until') {
      const prettyDate = formatRelativeDurationLabel(val);
      chips.push({
        rawToken: tk.raw,
        labelZh:
          op === 'older_than'
            ? `${prettyDate.zh}以前`
            : `早于 ${prettyDate.zh}`,
        labelEn:
          op === 'older_than'
            ? `Older ${prettyDate.en}`
            : `Before ${prettyDate.en}`,
        kind: 'date',
      });
    } else if (op === 'from') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}发件人: ${val}`, labelEn: `${prefixEn}From: ${val}`, kind: negated ? 'exclude' : 'scope' });
    } else if (op === 'to') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}收件人: ${val}`, labelEn: `${prefixEn}To: ${val}`, kind: negated ? 'exclude' : 'scope' });
    } else if (op === 'subject' || op === 'subj') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}主题: ${val}`, labelEn: `${prefixEn}Subject: ${val}`, kind: negated ? 'exclude' : 'filter' });
    } else if (op === 'filename' || op === 'att') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}附件: ${val}`, labelEn: `${prefixEn}File: ${val}`, kind: negated ? 'exclude' : 'filter' });
    } else if (op === 'account' || op === 'acc') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}邮箱: ${val}`, labelEn: `${prefixEn}Account: ${val}`, kind: negated ? 'exclude' : 'scope' });
    } else if (op === 'body' || op === 'text') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}正文: ${val}`, labelEn: `${prefixEn}Body: ${val}`, kind: negated ? 'exclude' : 'filter' });
    } else if (op === 're' || op === 'regex') {
      chips.push({ rawToken: tk.raw, labelZh: `${prefixZh}正则: ${val}`, labelEn: `${prefixEn}Regex: ${val}`, kind: 'filter' });
    }
  }

  return chips;
}

export function hasSearchOperatorToken(rawQuery: string, targetToken: string): boolean {
  const target = targetToken.trim().toLowerCase();
  return tokenizeSearchQuery(rawQuery).some(
    (tk) => !tk.quoted && tk.raw.trim().toLowerCase() === target
  );
}

export function removeSearchToken(rawQuery: string, targetRawToken: string): string {
  const tokens = tokenizeSearchQuery(rawQuery);
  const targetLower = targetRawToken.trim().toLowerCase();
  let removed = false;
  const kept: string[] = [];
  for (const tk of tokens) {
    if (!removed && tk.raw.trim().toLowerCase() === targetLower) {
      removed = true;
      continue;
    }
    kept.push(tk.raw);
  }
  return kept.join(' ').trim();
}

export function toggleSearchOperatorToken(
  rawQuery: string,
  targetToken: string,
  mutuallyExclusiveTokens?: readonly string[]
): string {
  const target = targetToken.trim();
  const targetLower = target.toLowerCase();
  const tokens = tokenizeSearchQuery(rawQuery);
  const exists = tokens.some(
    (tk) => !tk.quoted && tk.raw.trim().toLowerCase() === targetLower
  );
  if (exists) {
    return removeSearchToken(rawQuery, target);
  }

  const exclusiveSet = new Set(
    (mutuallyExclusiveTokens || []).map((t) => t.trim().toLowerCase())
  );
  const kept = tokens
    .filter((tk) => tk.quoted || !exclusiveSet.has(tk.raw.trim().toLowerCase()))
    .map((tk) => tk.raw);
  kept.push(target);
  return kept.join(' ').trim();
}

/**
 * 根据末尾正在输入的词生成上下文自动补全建议。
 */
export function buildSearchSuggestions(
  rawQuery: string,
  context: SearchSuggestionContext = {}
): SearchSuggestionItem[] {
  const raw = rawQuery || '';
  if (!raw || /\s$/.test(raw)) return [];

  const tokens = tokenizeSearchQuery(raw);
  if (tokens.length === 0) return [];
  const last = tokens[tokens.length - 1];
  if (last.quoted) return [];

  const current = last.value;
  const negPrefix = current.startsWith('-') ? '-' : '';
  const body = negPrefix ? current.slice(1) : current;
  const opMatch = splitOperatorToken(body);

  if (opMatch) {
    const { op, val } = opMatch;
    const lowVal = val.toLowerCase();
    if (op === 'has') {
      return [
        { v: 'attachment', zh: '包含非内联附件', en: 'Has non-inline attachment' },
        { v: 'otp', zh: '包含验证码', en: 'Has verification code' },
        { v: 'verify', zh: '包含确认/验证链接', en: 'Has verification link' },
      ]
        .filter((item) => !lowVal || item.v.startsWith(lowVal))
        .map((item) => ({
          id: `has:${item.v}`,
          insertText: `${negPrefix}has:${item.v}`,
          label: `${negPrefix}has:${item.v}`,
          hintZh: item.zh,
          hintEn: item.en,
          appendSpace: true,
        }));
    }
    if (op === 'is') {
      return [
        { v: 'unread', zh: '仅未读邮件', en: 'Unread emails only' },
        { v: 'read', zh: '仅已读邮件', en: 'Read emails only' },
        { v: 'starred', zh: '仅星标邮件', en: 'Starred emails only' },
        { v: 'sent', zh: '仅已发送邮件', en: 'Sent emails only' },
        { v: 'spam', zh: '仅垃圾箱邮件', en: 'Spam emails only' },
        { v: 'snoozed', zh: '仅稍后处理邮件', en: 'Snoozed emails only' },
      ]
        .filter((item) => !lowVal || item.v.startsWith(lowVal))
        .map((item) => ({
          id: `is:${item.v}`,
          insertText: `${negPrefix}is:${item.v}`,
          label: `${negPrefix}is:${item.v}`,
          hintZh: item.zh,
          hintEn: item.en,
          appendSpace: true,
        }));
    }
    if (op === 'in' || op === 'folder') {
      return [
        { v: 'inbox', zh: '主收件箱', en: 'Main inbox' },
        { v: 'sent', zh: '已发送', en: 'Sent folder' },
        { v: 'spam', zh: '垃圾邮件', en: 'Spam / Junk' },
        { v: 'snoozed', zh: '稍后处理', en: 'Snoozed' },
        { v: 'all', zh: '跨全部文件夹', en: 'All folders' },
      ]
        .filter((item) => !lowVal || item.v.startsWith(lowVal))
        .map((item) => ({
          id: `in:${item.v}`,
          insertText: `${negPrefix}in:${item.v}`,
          label: `${negPrefix}in:${item.v}`,
          hintZh: item.zh,
          hintEn: item.en,
          appendSpace: true,
        }));
    }
    if (op === 'newer_than' || op === 'older_than' || op === 'after' || op === 'before' || op === 'since' || op === 'until') {
      const presets =
        op === 'newer_than' || op === 'older_than'
          ? [
              { v: '1d', zh: '24 小时内/前', en: '1 day' },
              { v: '7d', zh: '7 天内/前', en: '7 days' },
              { v: '30d', zh: '30 天内/前', en: '30 days' },
              { v: '3m', zh: '3 个月内/前', en: '3 months' },
              { v: '1y', zh: '1 年内/前', en: '1 year' },
            ]
          : [
              { v: 'today', zh: '今天起/前', en: 'Today' },
              { v: 'yesterday', zh: '昨天起/前', en: 'Yesterday' },
              { v: '7d', zh: '近 7 天', en: '7 days ago' },
              { v: '30d', zh: '近 30 天', en: '30 days ago' },
            ];
      return presets
        .filter((item) => !lowVal || item.v.startsWith(lowVal))
        .map((item) => ({
          id: `${op}:${item.v}`,
          insertText: `${negPrefix}${op}:${item.v}`,
          label: `${negPrefix}${op}:${item.v}`,
          hintZh: item.zh,
          hintEn: item.en,
          appendSpace: true,
        }));
    }
    if (op === 'from' && context.senders && context.senders.length > 0) {
      const seen = new Set<string>();
      const out: SearchSuggestionItem[] = [];
      for (const s of context.senders) {
        const addr = (s.address || '').trim();
        if (!addr) continue;
        const addrLow = addr.toLowerCase();
        if (seen.has(addrLow)) continue;
        const name = (s.customName || s.name || '').trim();
        const hit =
          !lowVal ||
          addrLow.includes(lowVal) ||
          name.toLowerCase().includes(lowVal);
        if (!hit) continue;
        seen.add(addrLow);
        out.push({
          id: `from:${addrLow}`,
          insertText: `${negPrefix}from:${addr}`,
          label: `${negPrefix}from:${addr}`,
          hintZh: name && name.toLowerCase() !== addrLow ? name : '发件人',
          hintEn: name && name.toLowerCase() !== addrLow ? name : 'Sender',
          appendSpace: true,
        });
        if (out.length >= 6) break;
      }
      return out;
    }
    if ((op === 'account' || op === 'acc') && context.accounts && context.accounts.length > 0) {
      return context.accounts
        .filter((a) => {
          if (!lowVal) return true;
          return (
            a.email.toLowerCase().includes(lowVal) ||
            (a.displayName || '').toLowerCase().includes(lowVal)
          );
        })
        .slice(0, 6)
        .map((a) => ({
          id: `account:${a.email.toLowerCase()}`,
          insertText: `${negPrefix}account:${a.email}`,
          label: `${negPrefix}account:${a.email}`,
          hintZh: a.displayName || '邮箱账号',
          hintEn: a.displayName || 'Account',
          appendSpace: true,
        }));
    }
    return [];
  }

  // 未包含冒号时，仅在输入 2~10 位纯英文前缀匹配知名算子名时轻提示，不干扰普通中文/长词搜索
  if (/^[a-z_]{2,10}$/i.test(body)) {
    const low = body.toLowerCase();
    const operatorCatalog = [
      { op: 'from:', zh: '按发件人/备注名筛选', en: 'Filter by sender or alias' },
      { op: 'to:', zh: '按收件人/抄送筛选', en: 'Filter by recipient / Cc' },
      { op: 'subject:', zh: '按主题/译文主题筛选', en: 'Filter by subject' },
      { op: 'body:', zh: '按正文/译文筛选', en: 'Filter by body text' },
      { op: 'has:', zh: '筛选附件/验证码/链接', en: 'attachment / otp / verify' },
      { op: 'is:', zh: '筛选未读/星标/已发/垃圾', en: 'unread / starred / sent' },
      { op: 'in:', zh: '按文件夹筛选', en: 'inbox / sent / spam' },
      { op: 'newer_than:', zh: '按相对时间（如 7d / 30d）', en: 'Relative time (e.g. 7d)' },
      { op: 'older_than:', zh: '早于相对时间（如 30d）', en: 'Older than (e.g. 30d)' },
      { op: 'after:', zh: '晚于指定日期', en: 'After date (YYYY-MM-DD)' },
      { op: 'before:', zh: '早于指定日期', en: 'Before date (YYYY-MM-DD)' },
      { op: 'filename:', zh: '按附件文件名筛选', en: 'Attachment filename' },
      { op: 'account:', zh: '按所属邮箱筛选', en: 'Filter by mailbox account' },
      { op: 're:', zh: 'RE2 安全正则匹配', en: 'RE2 safe regular expression' },
    ];
    return operatorCatalog
      .filter((item) => item.op.startsWith(low) && item.op !== `${low}:`)
      .slice(0, 5)
      .map((item) => ({
        id: `op:${item.op}`,
        insertText: `${negPrefix}${item.op}`,
        label: `${negPrefix}${item.op}`,
        hintZh: item.zh,
        hintEn: item.en,
        appendSpace: false,
      }));
  }

  return [];
}

/**
 * 将选中的建议替换掉当前查询末尾正在输入的 token。
 */
export function applySearchSuggestion(
  rawQuery: string,
  suggestion: Pick<SearchSuggestionItem, 'insertText' | 'appendSpace'>
): string {
  const tokens = tokenizeSearchQuery(rawQuery);
  if (tokens.length === 0) {
    return suggestion.insertText + (suggestion.appendSpace ? ' ' : '');
  }
  const last = tokens[tokens.length - 1];
  const prefix = rawQuery.slice(0, last.start);
  return prefix + suggestion.insertText + (suggestion.appendSpace ? ' ' : '');
}

export function readRecentSearches(): string[] {
  if (typeof window === 'undefined' || !window.localStorage) return [];
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .slice(0, MAX_RECENT_SEARCHES);
  } catch {
    return [];
  }
}

const MAX_RECENT_SEARCH_LENGTH = 256;

export function pushRecentSearch(query: string): string[] {
  const clean = query.trim().slice(0, MAX_RECENT_SEARCH_LENGTH);
  if (!clean) return readRecentSearches();
  // 隐私屏蔽激活时不向 localStorage 落盘搜索历史，避免敏感词留痕
  if (
    typeof document !== 'undefined' &&
    document.documentElement?.dataset?.mhPrivacy === 'on'
  ) {
    return readRecentSearches();
  }
  const existing = readRecentSearches();
  const next = [
    clean,
    ...existing.filter((item) => item.toLowerCase() !== clean.toLowerCase()),
  ].slice(0, MAX_RECENT_SEARCHES);
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // ignore quota error
    }
  }
  return next;
}

export function removeRecentSearch(query: string): string[] {
  const clean = query.trim().toLowerCase();
  const next = readRecentSearches().filter(
    (item) => item.toLowerCase() !== clean
  );
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function clearRecentSearches(): string[] {
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      // ignore
    }
  }
  return [];
}

export function formatSearchMatchBadge(
  matchField: string,
  tr: (zh: string, en: string) => string
): string {
  switch (matchField) {
    case 'attachment':
      return tr('命中附件', 'Attachment');
    case 'translated':
      return tr('命中译文', 'Translation');
    case 'alias':
      return tr('命中备注', 'Alias');
    case 'body':
      return tr('命中正文', 'Body');
    case 'otp':
      return tr('验证码', 'OTP');
    default:
      return '';
  }
}
