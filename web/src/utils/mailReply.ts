import type {
  Attachment,
  MessageDetail,
  MessageSummary,
} from '../api/client';

export type ComposeMode = 'compose' | 'reply' | 'reply_all' | 'forward';

export interface ComposePresetState {
  mode: ComposeMode;
  defaultAccountId: number;
  defaultTo: string;
  initialCc: string;
  initialSubject: string;
  initialBody: string;
  replyToMsgId?: number;
  forwardFromMsgId?: number;
  forwardedAttachmentsHint?: Attachment[];
}

export type ReplyDockChatTarget =
  | { kind: 'channel'; accountId: number }
  | { kind: 'sender'; senderKey: string; senderAddress?: string }
  | { kind: 'otp_bot' };

// 提取逗号/分号分隔列表中的有效邮箱地址（兼容 "Name <addr@domain>" 并按小写保序去重）
export function extractEmailAddresses(raw?: string): string[] {
  if (!raw) return [];
  const parts = raw.split(/[,;]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const angleMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+)>/);
    const candidate = angleMatch
      ? angleMatch[1].trim()
      : trimmed.replace(/^["']+|["']+$/g, '').trim();
    if (candidate.includes('@')) {
      const lower = candidate.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        result.push(candidate);
      }
    }
  }
  return result;
}

// 解析入站邮件的实际回复目标地址：优先使用有效 Reply-To 头，无有效 Reply-To 时回退 From
export function resolveInboundReplyAddress(
  msg?: Pick<MessageSummary, 'direction' | 'reply_to' | 'from_address'> | null
): string {
  if (!msg || msg.direction === 'outbound') return '';
  const replyToList = extractEmailAddresses(msg.reply_to);
  if (replyToList.length > 0) {
    return replyToList.join(', ');
  }
  const fromList = extractEmailAddresses(msg.from_address);
  if (fromList.length > 0) {
    return fromList.join(', ');
  }
  return (msg.from_address || '').trim();
}

// 判断邮件是否具备除自身与主回复对象之外的额外收件人（用于决定是否展示“全部回复”）
export function canMessageReplyAll(
  detail: Pick<
    MessageSummary,
    | 'account_email'
    | 'from_address'
    | 'reply_to'
    | 'to_address'
    | 'cc_address'
    | 'direction'
  >
): boolean {
  if (Boolean(detail.cc_address && detail.cc_address.trim())) {
    return true;
  }
  const self = (detail.account_email || '').trim().toLowerCase();
  const toList = extractEmailAddresses(detail.to_address).filter(
    (addr) => addr.toLowerCase() !== self
  );
  if (detail.direction === 'outbound') {
    return toList.length > 1;
  }
  const replyToList = extractEmailAddresses(detail.reply_to);
  const primaryAddrs =
    replyToList.length > 0
      ? replyToList
      : extractEmailAddresses(detail.from_address);
  const primarySet = new Set(primaryAddrs.map((addr) => addr.toLowerCase()));
  if (primarySet.size === 0 && detail.from_address?.trim()) {
    primarySet.add(detail.from_address.trim().toLowerCase());
  }
  const extraRecipients = toList.filter(
    (addr) => !primarySet.has(addr.toLowerCase())
  );
  return extraRecipients.length > 0;
}

// 根据邮件详情生成回复 / 全部回复 / 转发写信预设（入站回复优先路由至 Reply-To 并同步去重 Cc）
export function buildComposePresetFromDetail(
  detail: MessageDetail,
  mode: 'reply' | 'reply_all' | 'forward',
  isEn: boolean
): ComposePresetState {
  const self = (detail.account_email || '').trim().toLowerCase();
  const rawSubject = (detail.subject || '').trim();
  const dateStr = new Date(detail.received_at).toLocaleString(
    isEn ? 'en-US' : 'zh-CN',
    { hour12: false }
  );
  const senderLine = detail.from_name
    ? `${detail.from_name} <${detail.from_address}>`
    : detail.from_address;
  const plainSrc = (detail.text_body || detail.snippet || '').trim();

  if (mode === 'forward') {
    const subject = /^\s*(fwd?|转发)\s*[:：]/i.test(rawSubject)
      ? rawSubject
      : rawSubject
      ? `Fwd: ${rawSubject}`
      : 'Fwd:';
    const fwdHeader = isEn
      ? '---------- Forwarded message ----------'
      : '---------- 转发的邮件 ----------';
    const metaLines = [
      fwdHeader,
      `${isEn ? 'From' : '发件人'}: ${senderLine}`,
      `${isEn ? 'Date' : '时间'}: ${dateStr}`,
      `${isEn ? 'Subject' : '主题'}: ${rawSubject}`,
      `${isEn ? 'To' : '收件人'}: ${detail.to_address || ''}`,
      ...(detail.cc_address?.trim()
        ? [`${isEn ? 'Cc' : '抄送'}: ${detail.cc_address.trim()}`]
        : []),
    ].join('\n');
    const nonInlineAtts = (detail.attachments || []).filter((a) => !a.is_inline);

    return {
      mode: 'forward',
      defaultAccountId: detail.account_id,
      defaultTo: '',
      initialCc: '',
      initialSubject: subject,
      initialBody: `\n\n${metaLines}\n\n${plainSrc}`,
      forwardFromMsgId: detail.id,
      forwardedAttachmentsHint: nonInlineAtts,
    };
  }

  const subject = /^\s*(re|回复|答复)\s*[:：]/i.test(rawSubject)
    ? rawSubject
    : rawSubject
    ? `Re: ${rawSubject}`
    : 'Re:';

  let defaultTo = '';
  let initialCc = '';
  if (detail.direction === 'outbound') {
    const outToList = extractEmailAddresses(detail.to_address);
    defaultTo = outToList.join(', ') || detail.to_address || '';
    if (mode === 'reply_all' && detail.cc_address?.trim()) {
      initialCc = extractEmailAddresses(detail.cc_address)
        .filter((a) => a.toLowerCase() !== self)
        .join(', ');
    }
  } else {
    const replyToList = extractEmailAddresses(detail.reply_to);
    const fromList = extractEmailAddresses(detail.from_address);
    const primaryAddrs = replyToList.length > 0 ? replyToList : fromList;
    defaultTo =
      primaryAddrs.length > 0
        ? primaryAddrs.join(', ')
        : (detail.from_address || '').trim();

    if (mode === 'reply_all') {
      const combined = [
        ...extractEmailAddresses(detail.to_address),
        ...extractEmailAddresses(detail.cc_address),
      ];
      const seen = new Set<string>([self]);
      for (const addr of primaryAddrs) {
        seen.add(addr.toLowerCase());
      }
      if (defaultTo) {
        seen.add(defaultTo.toLowerCase());
      }
      const ccList: string[] = [];
      for (const addr of combined) {
        const low = addr.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          ccList.push(addr);
        }
      }
      initialCc = ccList.join(', ');
    }
  }

  const quoteHeader = isEn
    ? `On ${dateStr}, ${senderLine} wrote:`
    : `在 ${dateStr}，${senderLine} 写道：`;
  const quotedBody = plainSrc
    ? plainSrc
        .split('\n')
        .slice(0, 120)
        .map((line) => `> ${line}`)
        .join('\n')
    : '';

  return {
    mode,
    defaultAccountId: detail.account_id,
    defaultTo,
    initialCc,
    initialSubject: subject,
    initialBody: quotedBody ? `\n\n${quoteHeader}\n${quotedBody}` : '',
    replyToMsgId: detail.id,
  };
}

// 计算 TeleMail 底部快捷回信船坞的自动回信目标邮箱（优先匹配 quotedMsg 或最近入站消息的 Reply-To）
export function resolveReplyDockTargetEmail(params: {
  activeChat: ReplyDockChatTarget;
  orderedMessages: ReadonlyArray<
    Pick<MessageSummary, 'direction' | 'reply_to' | 'from_address' | 'to_address'>
  >;
  quotedMsg?: Pick<
    MessageSummary,
    'direction' | 'reply_to' | 'from_address' | 'to_address'
  > | null;
}): string {
  const { activeChat, orderedMessages, quotedMsg } = params;
  if (activeChat.kind === 'otp_bot') return '';

  if (quotedMsg) {
    if (quotedMsg.direction !== 'outbound') {
      const quotedInboundTarget = resolveInboundReplyAddress(quotedMsg);
      if (quotedInboundTarget) return quotedInboundTarget;
    } else if (activeChat.kind === 'channel') {
      const quotedOutboundTo = extractEmailAddresses(quotedMsg.to_address);
      if (quotedOutboundTo.length > 0) {
        return quotedOutboundTo.join(', ');
      }
    }
  }

  let latestInbound: Pick<
    MessageSummary,
    'direction' | 'reply_to' | 'from_address'
  > | null = null;
  for (let i = orderedMessages.length - 1; i >= 0; i--) {
    const m = orderedMessages[i];
    if (
      m.direction !== 'outbound' &&
      Boolean(
        extractEmailAddresses(m.reply_to).length > 0 ||
          (m.from_address && m.from_address.trim())
      )
    ) {
      latestInbound = m;
      break;
    }
  }

  if (activeChat.kind === 'channel') {
    return resolveInboundReplyAddress(latestInbound);
  }

  if (latestInbound) {
    const replyToList = extractEmailAddresses(latestInbound.reply_to);
    if (replyToList.length > 0) {
      return replyToList.join(', ');
    }
  }

  const fallbackSender = (activeChat.senderAddress || '').trim();
  if (fallbackSender) {
    return fallbackSender;
  }
  if (latestInbound) {
    const fromTarget = resolveInboundReplyAddress(latestInbound);
    if (fromTarget) return fromTarget;
  }
  return activeChat.senderKey.includes('@') ? activeChat.senderKey.trim() : '';
}

const ZERO_WIDTH_NOISE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
const REPLY_PREFIX_RE = /^\s*(re|回复|答复)\s*[:：]/i;
const TOPIC_PREFIX_LOOP_RE =
  /^(?:(?:re|fw|fwd|答复|回复|转发)\s*(?:\[\d+\])?\s*[:：]\s*(?:\[\d+\]\s*)?)+/i;

// 归一化邮件主题核心词（剥离前导重复的 Re:/Fwd:/回复:/转发: 与零宽噪声，用于判断是否属于同一会话话题）
export function normalizeMailSubjectTopic(rawSubject?: string): string {
  if (!rawSubject) return '';
  let s = rawSubject
    .replace(ZERO_WIDTH_NOISE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  while (TOPIC_PREFIX_LOOP_RE.test(s)) {
    s = s.replace(TOPIC_PREFIX_LOOP_RE, '').trim();
  }
  return s.toLowerCase();
}

// 将原邮件主题规范化为回复主题（已含 Re:/回复:/答复: 前缀时不重复叠加）
export function formatReplySubject(rawSubject?: string): string {
  const trimmed = (rawSubject || '').trim();
  if (!trimmed) return '';
  return REPLY_PREFIX_RE.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

// 解析 TeleMail 回复栏当前续接的目标邮件锚点：
// - 新话题模式或验证码聚合视图下返回 null（断开会话链）；
// - 显式点击引用某条气泡（quotedMsg）时优先锚定该气泡；
// - 联系人单聊模式（sender）默认自动续接该会话最新一封往来邮件（含入站或刚发出的出站消息，保障多轮连发不断链）；
// - 频道模式（channel）混杂不同发件人，未显式引用时不自动绑定。
export function resolveReplyDockContinuationAnchor<
  T extends Pick<MessageSummary, 'id' | 'subject'>
>(params: {
  activeChat: ReplyDockChatTarget;
  orderedMessages: ReadonlyArray<T>;
  quotedMsg?: T | null;
  isNewTopicMode?: boolean;
}): T | null {
  const { activeChat, orderedMessages, quotedMsg, isNewTopicMode } = params;
  if (activeChat.kind === 'otp_bot' || isNewTopicMode) {
    return null;
  }
  if (quotedMsg && quotedMsg.id > 0) {
    return quotedMsg;
  }
  if (activeChat.kind !== 'sender' || orderedMessages.length === 0) {
    return null;
  }
  for (let i = orderedMessages.length - 1; i >= 0; i--) {
    const msg = orderedMessages[i];
    if (msg.id > 0 && Boolean(msg.subject && msg.subject.trim())) {
      return msg;
    }
  }
  const latest = orderedMessages[orderedMessages.length - 1];
  return latest && latest.id > 0 ? latest : null;
}

// 计算提交发送时应携带的 reply_to_msg_id：
// - 处于新话题模式或无锚点邮件时返回 0（发出独立新邮件，不写 In-Reply-To / References）；
// - 当用户输入主题与锚点邮件核心主题一致时返回 anchorMsg.id，自动串起多轮 In-Reply-To 与 References；
// - 若用户手动将主题改写为全新话题，则自动返回 0 断开旧会话链。
export function resolveReplyDockReplyToMsgId(params: {
  cleanSubject: string;
  anchorMsg?: Pick<MessageSummary, 'id' | 'subject'> | null;
  isNewTopicMode?: boolean;
}): number {
  const { cleanSubject, anchorMsg, isNewTopicMode } = params;
  const trimmedSubject = cleanSubject.trim();
  if (isNewTopicMode || !anchorMsg || anchorMsg.id <= 0 || !trimmedSubject) {
    return 0;
  }
  const anchorTopic = normalizeMailSubjectTopic(anchorMsg.subject);
  if (!anchorTopic) {
    return 0;
  }
  return normalizeMailSubjectTopic(trimmedSubject) === anchorTopic
    ? anchorMsg.id
    : 0;
}

// 解析 TeleMail 回复栏提交时最终使用的邮件主题：
// - 用户手动输入了主题时优先使用手填主题；
// - 用户未输入且未处于新话题模式时，自动回退至默认续接主题（如 Re: 原主题）。
export function resolveReplyDockEffectiveSubject(params: {
  manualSubject: string;
  defaultContinuedSubject?: string;
  isNewTopicMode?: boolean;
}): string {
  const manual = (params.manualSubject || '').trim();
  if (manual) return manual;
  if (params.isNewTopicMode) return '';
  return (params.defaultContinuedSubject || '').trim();
}

// 判断 TeleMail 回复栏当前是否满足可发送条件：
// - 用户手填了主题：正文可选，直接允许发送；
// - 用户留空主题但存在默认续接 Re: 主题：需具备正文或附件，避免空白误发；
// - 无手填主题且无默认续接主题：不允许发送。
export function canSubmitReplyDock(params: {
  manualSubject: string;
  defaultContinuedSubject?: string;
  replyText: string;
  attachmentCount: number;
  isNewTopicMode?: boolean;
  sending?: boolean;
}): boolean {
  if (params.sending) return false;
  if ((params.manualSubject || '').trim()) return true;
  if (params.isNewTopicMode) return false;
  const fallback = (params.defaultContinuedSubject || '').trim();
  if (!fallback) return false;
  return Boolean((params.replyText || '').trim() || params.attachmentCount > 0);
}

// 解析写信/回复弹窗的初始输入框主题与留空回退主题：
// - 回复 / 全部回复模式下默认不把 Re: 预填进输入框，避免用户改主题时全选删除，留空发送自动使用默认 Re: 主题；
// - 独立写信模式若透传了 fallbackSubject（例如从底部回复栏展开），同样保持留空自动回退；
// - 转发与普通新邮件保持原有 initialSubject 行为。
export function resolveComposeSubjectDefaults(params: {
  mode: ComposeMode;
  initialSubject?: string;
  fallbackSubject?: string;
}): { initialInputSubject: string; fallbackSubject: string } {
  const rawInitial = params.initialSubject || '';
  const rawFallback = (params.fallbackSubject || '').trim();
  if (params.mode === 'reply' || params.mode === 'reply_all') {
    return {
      initialInputSubject: '',
      fallbackSubject: rawFallback || rawInitial.trim(),
    };
  }
  if (rawFallback) {
    return {
      initialInputSubject: rawInitial,
      fallbackSubject: rawFallback,
    };
  }
  return {
    initialInputSubject: rawInitial,
    fallbackSubject: '',
  };
}

// 计算独立写信弹窗提交时应携带的 reply_to_msg_id：
// - 显式回复 / 全部回复模式直接保留 replyToMsgId；
// - 从底部回复栏展开为 compose 且带入默认续接主题时，仅在最终主题仍属同一话题时保留关联，改写为新话题则自动断链。
export function resolveComposeSubmitReplyToMsgId(params: {
  mode: ComposeMode;
  effectiveSubject: string;
  fallbackSubject?: string;
  replyToMsgId?: number;
}): number | undefined {
  const { mode, effectiveSubject, fallbackSubject, replyToMsgId } = params;
  if (!replyToMsgId || replyToMsgId <= 0) return undefined;
  if (mode === 'reply' || mode === 'reply_all') {
    return replyToMsgId;
  }
  const fallbackTopic = normalizeMailSubjectTopic(fallbackSubject);
  const effectiveTopic = normalizeMailSubjectTopic(effectiveSubject);
  if (fallbackTopic && effectiveTopic && fallbackTopic === effectiveTopic) {
    return replyToMsgId;
  }
  return undefined;
}

// 从邮箱地址提取紧凑前缀用于空间受限胶囊（如 "feedback@maillite.dev" -> "feedback"）
export function extractCompactEmailLabel(rawEmail?: string): string {
  const cleaned = (rawEmail || '').trim();
  if (!cleaned) return '';
  const parsed = extractEmailAddresses(cleaned)[0] || cleaned;
  const atIdx = parsed.indexOf('@');
  if (atIdx > 0) {
    return parsed.slice(0, atIdx);
  }
  return parsed;
}

export interface ReplyDockRouteBadgeState {
  visible: boolean;
  needsAttention: boolean;
  compactLabel: string;
  hasCustomIndicator: boolean;
}

// 解析 TeleMail 回复栏顶行折叠路由胶囊的显隐、警示态与精简文案：
// - 始终单行零增高，将发件号/收件人/反馈版本收纳进一枚精简胶囊与弹出浮层；
// - 单账号普通联系人对话且收件人正常、非官方反馈时完全隐藏，释放 100% 宽度给主题。
export function resolveReplyDockRouteBadge(params: {
  senderEmail?: string;
  recipientEmail?: string;
  accountCount: number;
  isChannelChat: boolean;
  isOfficialFeedback: boolean;
  isFeedbackCustomized?: boolean;
  feedbackVersionLabel?: string;
  showRecipientEdit?: boolean;
  hasCustomRecipient?: boolean;
}): ReplyDockRouteBadgeState {
  const {
    senderEmail,
    recipientEmail,
    accountCount,
    isChannelChat,
    isOfficialFeedback,
    isFeedbackCustomized = false,
    feedbackVersionLabel = '',
    showRecipientEdit = false,
    hasCustomRecipient = false,
  } = params;

  const hasValidRecipient = extractEmailAddresses(recipientEmail).length > 0;
  const needsAttention = !hasValidRecipient || Boolean(showRecipientEdit && !hasValidRecipient);
  const visible =
    accountCount > 1 ||
    isOfficialFeedback ||
    isChannelChat ||
    !hasValidRecipient ||
    showRecipientEdit ||
    hasCustomRecipient;

  if (!visible) {
    return {
      visible: false,
      needsAttention: false,
      compactLabel: '',
      hasCustomIndicator: false,
    };
  }

  if (!hasValidRecipient) {
    return {
      visible: true,
      needsAttention: true,
      compactLabel: '',
      hasCustomIndicator: false,
    };
  }

  const senderShort = extractCompactEmailLabel(senderEmail);
  const recipientShort = extractCompactEmailLabel(recipientEmail);
  let compactLabel = '';
  if (accountCount > 1 && senderShort) {
    compactLabel = senderShort;
  } else if (isOfficialFeedback && feedbackVersionLabel.trim()) {
    compactLabel = feedbackVersionLabel.trim();
  } else if (recipientShort) {
    compactLabel = recipientShort;
  } else {
    compactLabel = senderShort;
  }

  return {
    visible: true,
    needsAttention,
    compactLabel,
    hasCustomIndicator: Boolean(hasCustomRecipient || isFeedbackCustomized),
  };
}

