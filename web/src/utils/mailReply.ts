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
