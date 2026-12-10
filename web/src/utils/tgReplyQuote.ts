import type { Attachment, ChatBubbleMessage, ChatReplyPreview } from '../api/client';
import {
  getAttachmentPreviewKind,
  partitionMessageAttachments,
  type AttachmentPreviewMeta,
} from './attachmentPreview.ts';
import {
  isOfficialFeedbackEmail,
  resolveOfficialFeedbackDisplayName,
} from './officialFeedback.ts';
import {
  resolveAccountCompactLabel,
  type CompactAccountLike,
} from './accountCompactLabel.ts';

export interface QuotedMessagePreviewInput<
  T extends AttachmentPreviewMeta & { id: number },
> {
  direction?: string | null;
  from_name?: string | null;
  from_address?: string | null;
  account_name?: string | null;
  account_email?: string | null;
  subject?: string | null;
  snippet?: string | null;
  text_body?: string | null;
  attachments?: readonly T[] | null;
}

export interface QuotedMessagePreview<
  T extends AttachmentPreviewMeta & { id: number },
> {
  senderLabel: string;
  summaryText: string;
  inlineImages: T[];
  extraImageCount: number;
  inlineVideos: T[];
  inlineMedia: T[];
  extraMediaCount: number;
}

/**
 * 提取引用回复预览条所需的紧凑摘要与内联媒体附件列表：
 * - 优先展示正文摘要/snippet，无正文时回退主题；
 * - 按统一安全规则过滤可直显缩略图的图片与视频附件，避免 SVG/超大文件误当内联媒体渲染。
 */
export function extractQuotedMessagePreview<
  T extends AttachmentPreviewMeta & { id: number },
>(
  msg: QuotedMessagePreviewInput<T>,
  failedMediaIds?: Readonly<Record<number, boolean>>
): QuotedMessagePreview<T> {
  const isOutbound = msg.direction === 'outbound';
  const senderLabel = isOutbound
    ? (msg.account_name || msg.account_email || '').trim()
    : (msg.from_name || msg.from_address || '').trim();

  const collapseWhitespace = (raw?: string | null): string =>
    (raw || '').replace(/\s+/g, ' ').trim();

  const rawBody =
    collapseWhitespace(msg.snippet) ||
    collapseWhitespace(msg.text_body) ||
    collapseWhitespace(msg.subject);
  const summaryText =
    rawBody.length > 120 ? `${rawBody.slice(0, 120).trimEnd()}…` : rawBody;

  const { inlineImages, inlineVideos, inlineMedia } =
    partitionMessageAttachments(msg.attachments || [], failedMediaIds);

  return {
    senderLabel,
    summaryText,
    inlineImages,
    extraImageCount: Math.max(0, inlineImages.length - 1),
    inlineVideos,
    inlineMedia,
    extraMediaCount: Math.max(0, inlineMedia.length - 1),
  };
}

export type ReplyQuoteTranslateFn = (zh: string, en: string) => string;

export interface ResolvedReplyQuoteTarget {
  id: number;
  account_id?: number;
  direction?: string;
  from_name: string;
  from_address: string;
  account_name: string;
  account_email: string;
  subject: string;
  snippet: string;
  text_body?: string;
  attachments: Attachment[];
}

export interface BubbleReplyQuoteDisplay {
  targetId: number;
  senderLabel: string;
  summaryText: string;
  firstMedia: Attachment | null;
  isFirstMediaVideo: boolean;
  extraMediaCount: number;
}

/**
 * 去除 Message-ID 尖括号与首尾空白并转小写，供前后端一致比对。
 */
export function normalizeMessageIdToken(raw?: string | null): string {
  return (raw || '').trim().replace(/^[<\s]+|[>\s]+$/g, '').trim().toLowerCase();
}

/**
 * 兼容腾讯企业邮等服务端归档时在原 Message-ID 前拼接 `<HEX>+` 前缀的改写场景。
 */
export function stripMessageIdServerPrefix(cleanId: string): string {
  const idx = cleanId.indexOf('+');
  if (idx <= 0 || idx + 1 >= cleanId.length) return '';
  const suffix = cleanId.slice(idx + 1).trim();
  if (suffix.length < 8 || !suffix.includes('@')) return '';
  return suffix;
}

/**
 * 从 In-Reply-To 或 References 头中提取规范化 Message-ID 列表。
 */
export function parseMessageIdHeaderTokens(raw?: string | null): string[] {
  const s = (raw || '').trim();
  if (!s) return [];
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i += 1;
    if (i >= s.length) break;
    if (s[i] === '<') {
      const end = s.indexOf('>', i + 1);
      if (end >= 0) {
        const tok = normalizeMessageIdToken(s.slice(i + 1, end));
        if (tok) out.push(tok);
        i = end + 1;
        continue;
      }
    }
    const start = i;
    while (i < s.length && !/[\s,<>]/.test(s[i])) i += 1;
    const tok = normalizeMessageIdToken(s.slice(start, i));
    if (tok) out.push(tok);
    if (i < s.length && s[i] === '>') i += 1;
  }
  return out;
}

/**
 * 按优先级提取回复指向的父邮件规范 Message-ID（In-Reply-To 倒序 > References 倒序）。
 */
export function extractReplyParentMessageIds(
  inReplyTo?: string | null,
  references?: string | null
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (clean: string) => {
    if (!clean) return;
    if (!seen.has(clean)) {
      seen.add(clean);
      ordered.push(clean);
    }
    const stripped = stripMessageIdServerPrefix(clean);
    if (stripped && !seen.has(stripped)) {
      seen.add(stripped);
      ordered.push(stripped);
    }
  };

  const irtTokens = parseMessageIdHeaderTokens(inReplyTo);
  for (let i = irtTokens.length - 1; i >= 0; i -= 1) {
    push(irtTokens[i]);
  }
  const refTokens = parseMessageIdHeaderTokens(references);
  for (let i = refTokens.length - 1; i >= 0; i -= 1) {
    push(refTokens[i]);
  }
  return ordered;
}

export interface ReplyLookupIndex {
  byId: Map<number, ChatBubbleMessage>;
  byMessageId: Map<string, ChatBubbleMessage[]>;
}

/**
 * 为当前会话已加载的气泡列表构建 O(1) 查找索引（按 ID 与规范 Message-ID）。
 */
export function buildReplyLookupIndex(
  messages: ReadonlyArray<ChatBubbleMessage>
): ReplyLookupIndex {
  const byId = new Map<number, ChatBubbleMessage>();
  const byMessageId = new Map<string, ChatBubbleMessage[]>();
  const addKey = (key: string, msg: ChatBubbleMessage) => {
    if (!key) return;
    const list = byMessageId.get(key);
    if (!list) {
      byMessageId.set(key, [msg]);
      return;
    }
    if (!list.some((item) => item.id === msg.id)) {
      list.push(msg);
    }
  };

  for (const msg of messages) {
    byId.set(msg.id, msg);
    const clean = normalizeMessageIdToken(msg.message_id);
    if (!clean) continue;
    addKey(clean, msg);
    const stripped = stripMessageIdServerPrefix(clean);
    if (stripped) addKey(stripped, msg);
  }
  return { byId, byMessageId };
}

function toReplyTargetFromBubble(
  msg: ChatBubbleMessage
): ResolvedReplyQuoteTarget {
  return {
    id: msg.id,
    account_id: msg.account_id,
    direction: msg.direction,
    from_name: msg.from_name,
    from_address: msg.from_address,
    account_name: msg.account_name,
    account_email: msg.account_email,
    subject: msg.subject,
    snippet: msg.snippet,
    text_body: msg.text_body,
    attachments: msg.attachments || [],
  };
}

function toReplyTargetFromPreview(
  preview: ChatReplyPreview
): ResolvedReplyQuoteTarget {
  return {
    id: preview.id,
    direction: preview.direction,
    from_name: preview.from_name,
    from_address: preview.from_address,
    account_name: preview.account_name,
    account_email: preview.account_email,
    subject: preview.subject,
    snippet: preview.snippet,
    attachments: preview.attachments || [],
  };
}

/**
 * 解析单条气泡指向的被回复原消息：
 * - 优先消费后端批量解析的 `reply_to_preview`（支持跨分页历史原邮件与媒体附件）；
 * - 若该原消息也在当前已加载列表中，合并其更完整的本地字段（如 `text_body`）；
 * - 若后端未附带 `reply_to_preview`（例如单条聚焦插入或本地合成气泡），自动按 `in_reply_to` / `references` 在已加载列表中兜底匹配。
 */
export function resolveBubbleReplyTarget(
  msg: ChatBubbleMessage,
  index: ReplyLookupIndex
): ResolvedReplyQuoteTarget | null {
  const serverPreview = msg.reply_to_preview;
  if (serverPreview && serverPreview.id > 0 && serverPreview.id !== msg.id) {
    const loaded = index.byId.get(serverPreview.id);
    if (loaded) {
      return toReplyTargetFromBubble(loaded);
    }
    return toReplyTargetFromPreview(serverPreview);
  }

  const parentKeys = extractReplyParentMessageIds(msg.in_reply_to, msg.references);
  if (parentKeys.length === 0) return null;

  const selfCleanId = normalizeMessageIdToken(msg.message_id);
  const childTime = new Date(msg.received_at).getTime() || 0;
  for (const key of parentKeys) {
    const cands = index.byMessageId.get(key);
    if (!cands || cands.length === 0) continue;
    let best: ChatBubbleMessage | null = null;
    let bestScore = -1e9;
    for (const cand of cands) {
      if (cand.id === msg.id) continue;
      const candCleanId = normalizeMessageIdToken(cand.message_id);
      if (selfCleanId && candCleanId === selfCleanId) continue;
      let score = 0;
      if (cand.sender_key && cand.sender_key === msg.sender_key) score += 100;
      if (cand.account_id === msg.account_id) score += 40;
      const candTime = new Date(cand.received_at).getTime() || 0;
      if (!childTime || candTime <= childTime + 5 * 60 * 1000) score += 20;
      if (
        !best ||
        score > bestScore ||
        (score === bestScore && candTime > (new Date(best.received_at).getTime() || 0))
      ) {
        best = cand;
        bestScore = score;
      }
    }
    if (best) {
      return toReplyTargetFromBubble(best);
    }
  }
  return null;
}

/**
 * 格式化引用条里的原消息发送者名称：
 * - 被引用的是我方发出的邮件：显示「你」（多账号且有账号名/邮箱时附注括号身份）；
 * - 被引用的是对方发来的邮件：官方反馈走统一品牌名，其余优先显示发件人名称再回退邮箱地址。
 */
export function formatReplyQuoteSenderLabel(
  target: Pick<
    ResolvedReplyQuoteTarget,
    | 'direction'
    | 'from_name'
    | 'from_address'
    | 'account_name'
    | 'account_email'
  > & { account_id?: number | null },
  options: {
    showAccountTag?: boolean;
    accounts?: readonly CompactAccountLike[];
    tr: ReplyQuoteTranslateFn;
  }
): string {
  const { showAccountTag = false, accounts = [], tr } = options;
  if (target.direction === 'outbound') {
    const accountLabel = resolveAccountCompactLabel(
      {
        accountId: target.account_id,
        accountEmail: target.account_email,
        accountName: target.account_name,
      },
      accounts
    );
    if (showAccountTag && accountLabel) {
      return tr(`你（${accountLabel}）`, `You (${accountLabel})`);
    }
    return tr('你', 'You');
  }
  if (
    isOfficialFeedbackEmail(target.from_address) ||
    isOfficialFeedbackEmail(target.from_name)
  ) {
    return resolveOfficialFeedbackDisplayName(
      target.from_name,
      target.from_address,
      tr
    );
  }
  return (
    (target.from_name || '').trim() ||
    (target.from_address || '').trim() ||
    tr('原邮件', 'Original message')
  );
}

/**
 * 构建气泡内嵌引用条展示模型（发送者、紧凑摘要与首张图片/视频缩略图）。
 */
export function buildBubbleReplyQuoteDisplay(
  target: ResolvedReplyQuoteTarget,
  options: {
    showAccountTag?: boolean;
    accounts?: readonly CompactAccountLike[];
    failedMediaIds?: Readonly<Record<number, boolean>>;
    tr: ReplyQuoteTranslateFn;
  }
): BubbleReplyQuoteDisplay {
  const { showAccountTag = false, accounts, failedMediaIds, tr } = options;
  const preview = extractQuotedMessagePreview(target, failedMediaIds);
  const firstMedia = preview.inlineMedia[0] || null;
  const isFirstMediaVideo = firstMedia
    ? getAttachmentPreviewKind(firstMedia) === 'video'
    : false;
  const imgCount = preview.inlineImages.length;
  const vidCount = preview.inlineVideos.length;
  const summaryText =
    preview.summaryText ||
    (imgCount > 0 && vidCount > 0
      ? tr(
          `[${imgCount} 张图片 · ${vidCount} 个视频]`,
          `[${imgCount} images · ${vidCount} videos]`
        )
      : imgCount > 1
      ? tr(`[${imgCount} 张图片]`, `[${imgCount} images]`)
      : imgCount === 1
      ? tr('[图片]', '[Image]')
      : vidCount > 1
      ? tr(`[${vidCount} 个视频]`, `[${vidCount} videos]`)
      : vidCount === 1
      ? tr('[视频]', '[Video]')
      : tr('（无内容）', '(No content)'));

  return {
    targetId: target.id,
    senderLabel: formatReplyQuoteSenderLabel(target, {
      showAccountTag,
      accounts,
      tr,
    }),
    summaryText,
    firstMedia,
    isFirstMediaVideo,
    extraMediaCount: preview.extraMediaCount,
  };
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const QUOTED_REPLY_DRAFT_KEY_PREFIX = 'mh_tg_reply_quote:';
const QUOTED_TEXT_SNAPSHOT_MAX_LEN = 600;

export function getQuotedReplyDraftKey(identity: string): string {
  return `${QUOTED_REPLY_DRAFT_KEY_PREFIX}${identity}`;
}

function resolveDefaultDraftStorages(): StorageLike[] {
  const list: StorageLike[] = [];
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage) {
      list.push(sessionStorage);
    }
  } catch {
    // ignore
  }
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      list.push(localStorage);
    }
  } catch {
    // ignore
  }
  return list;
}

/**
 * 裁剪被引用气泡的持久化快照，去除 html_body 等大体积字段，避免占用本地存储配额。
 */
export function compactQuotedMessageSnapshot(
  msg: ChatBubbleMessage
): ChatBubbleMessage {
  const rawText = typeof msg.text_body === 'string' ? msg.text_body : '';
  const compactText =
    rawText.length > QUOTED_TEXT_SNAPSHOT_MAX_LEN
      ? rawText.slice(0, QUOTED_TEXT_SNAPSHOT_MAX_LEN)
      : rawText;
  return {
    ...msg,
    text_body: compactText,
    html_body: '',
    translated_body: '',
    translated_html: '',
    attachments: Array.isArray(msg.attachments) ? msg.attachments : [],
  };
}

export function readQuotedReplyDraft(
  identity: string,
  storages?: readonly StorageLike[]
): ChatBubbleMessage | null {
  if (!identity) return null;
  const key = getQuotedReplyDraftKey(identity);
  const targets = storages ?? resolveDefaultDraftStorages();
  for (const store of targets) {
    try {
      const raw = store.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Partial<ChatBubbleMessage> | null;
      if (parsed && typeof parsed.id === 'number' && parsed.id > 0) {
        return parsed as ChatBubbleMessage;
      }
    } catch {
      // ignore corrupted storage entry
    }
  }
  return null;
}

export function writeQuotedReplyDraft(
  identity: string,
  msg: ChatBubbleMessage,
  storages?: readonly StorageLike[]
): void {
  if (!identity || !msg || !(msg.id > 0)) return;
  const key = getQuotedReplyDraftKey(identity);
  const serialized = JSON.stringify(compactQuotedMessageSnapshot(msg));
  const targets = storages ?? resolveDefaultDraftStorages();
  for (const store of targets) {
    try {
      store.setItem(key, serialized);
    } catch {
      // ignore storage quota errors
    }
  }
}

export function clearQuotedReplyDraft(
  identity: string,
  storages?: readonly StorageLike[]
): void {
  if (!identity) return;
  const key = getQuotedReplyDraftKey(identity);
  const targets = storages ?? resolveDefaultDraftStorages();
  for (const store of targets) {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
  }
}

/**
 * 解析当前会话生效的引用目标：
 * - 内存表显式记为 null 表示已主动清除，直接返回 null；
 * - 内存表未命中时按会话标识从持久化草稿恢复；
 * - 若当前已加载消息流中存在同 id 气泡，优先返回最新实时对象。
 */
export function resolveEffectiveQuotedMessage(
  chatIdentity: string,
  memoryMap: Readonly<Record<string, ChatBubbleMessage | null | undefined>>,
  orderedMessages: readonly ChatBubbleMessage[],
  storages?: readonly StorageLike[]
): ChatBubbleMessage | null {
  if (!chatIdentity) return null;
  let candidate: ChatBubbleMessage | null = null;
  if (Object.prototype.hasOwnProperty.call(memoryMap, chatIdentity)) {
    candidate = memoryMap[chatIdentity] ?? null;
  } else {
    candidate = readQuotedReplyDraft(chatIdentity, storages);
  }
  if (!candidate || !(candidate.id > 0)) return null;
  const live = orderedMessages.find((m) => m.id === candidate!.id);
  return live ?? candidate;
}
