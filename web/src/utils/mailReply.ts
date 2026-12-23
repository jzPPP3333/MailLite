import type {
  Account,
  Attachment,
  MessageDetail,
  MessageSummary,
} from '../api/client';
import { extractEmailAddresses } from './mailRouteDisplay.ts';

export { extractEmailAddresses };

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
  defaultIdentityId?: number;
  defaultFromEmail?: string;
  defaultFromName?: string;
  defaultReplyTo?: string;
}

export interface ReplyComposeContextOptions {
  accounts?: ReadonlyArray<Account>;
}

export interface ReplyIdentitySelection {
  accountId: number;
  identityId?: number;
  fromEmail: string;
  fromName: string;
  replyTo: string;
  signature: string;
  isCatchallDynamic: boolean;
}

function buildOwnedAddressMatcher(
  accounts: ReadonlyArray<Account>,
  fallbackSelf?: string | null
): (address: string) => boolean {
  const emails = new Set<string>();
  const domains = new Set<string>();
  const addEmail = (raw?: string | null) => {
    const s = (raw || '').trim().toLowerCase();
    if (s) emails.add(s);
  };
  const addDomain = (raw?: string | null) => {
    const d = (raw || '').trim().toLowerCase().replace(/^@+/, '');
    if (d) domains.add(d);
  };
  for (const acc of accounts) {
    addEmail(acc.email);
    addDomain(acc.catchall_domain);
    for (const ident of acc.identities || []) {
      addEmail(ident.email);
    }
  }
  addEmail(fallbackSelf);
  return (address: string): boolean => {
    const low = (address || '').trim().toLowerCase();
    if (!low) return false;
    if (emails.has(low)) return true;
    const at = low.lastIndexOf('@');
    return at >= 0 && domains.has(low.slice(at + 1));
  };
}

// 根据入站原邮件的实际收件别名自动锁定原路发件身份（含 Catch-All 域名动态还原子地址）
export function resolveReplyIdentitySelection(
  detail: Pick<
    MessageSummary,
    | 'account_id'
    | 'delivered_to'
    | 'to_address'
    | 'cc_address'
  >,
  accounts?: ReadonlyArray<Account>
): ReplyIdentitySelection | null {
  if (!accounts || accounts.length === 0) return null;
  const candidates: string[] = [];
  const seenCandidates = new Set<string>();
  for (const raw of [detail.delivered_to, detail.to_address, detail.cc_address]) {
    for (const addr of extractEmailAddresses(raw || '')) {
      const low = addr.trim().toLowerCase();
      if (!low || !low.includes('@') || seenCandidates.has(low)) continue;
      seenCandidates.add(low);
      candidates.push(low);
    }
  }
  if (candidates.length === 0) return null;

  const orderedAccounts = [...accounts].sort((a, b) => {
    const aOwn = a.id === detail.account_id ? 0 : 1;
    const bOwn = b.id === detail.account_id ? 0 : 1;
    return aOwn - bOwn;
  });

  for (const candidate of candidates) {
    for (const acc of orderedAccounts) {
      for (const ident of acc.identities || []) {
        if ((ident.email || '').trim().toLowerCase() === candidate) {
          return {
            accountId: acc.id,
            identityId: ident.id,
            fromEmail: candidate,
            fromName: (ident.display_name || acc.display_name || acc.email || '').trim(),
            replyTo: (ident.reply_to || '').trim(),
            signature: ident.signature || '',
            isCatchallDynamic: false,
          };
        }
      }
      if ((acc.email || '').trim().toLowerCase() === candidate) {
        return {
          accountId: acc.id,
          fromEmail: candidate,
          fromName: (acc.display_name || acc.email || '').trim(),
          replyTo: '',
          signature: acc.default_signature || '',
          isCatchallDynamic: false,
        };
      }
    }
  }

  for (const candidate of candidates) {
    const at = candidate.lastIndexOf('@');
    if (at < 0 || at + 1 >= candidate.length) continue;
    const domain = candidate.slice(at + 1);
    for (const acc of orderedAccounts) {
      const catchall = (acc.catchall_domain || '')
        .trim()
        .toLowerCase()
        .replace(/^@+/, '');
      if (catchall && catchall === domain) {
        return {
          accountId: acc.id,
          fromEmail: candidate,
          fromName: (acc.display_name || candidate).trim(),
          replyTo: '',
          signature: acc.default_signature || '',
          isCatchallDynamic: true,
        };
      }
    }
  }
  return null;
}

function normalizeSignatureText(raw?: string | null): string {
  return (raw || '').replace(/\r\n/g, '\n').trim();
}

function findQuoteBoundaryIndex(body: string): number {
  const patterns = [
    /\n{2,}On [^\n]*wrote:\s*\n/i,
    /\n{2,}在 [^\n]*写道：\s*\n/,
    /\n{2,}-{10,}/,
  ];
  let best = -1;
  for (const re of patterns) {
    const m = re.exec(body);
    if (m && (best === -1 || m.index < best)) {
      best = m.index;
    }
  }
  return best;
}

function findSignatureSeparatorIndex(userPart: string): number {
  if (userPart.startsWith('-- \n') || userPart === '-- ') return 0;
  const idx = userPart.lastIndexOf('\n-- \n');
  return idx >= 0 ? idx + 1 : -1;
}

function joinSignatureParts(prefix: string, signatureBlock: string, tail: string): string {
  const cleanPrefix = prefix.replace(/\n+$/, '');
  const cleanTail = tail.replace(/^\n+/, '');
  let out = cleanPrefix;
  if (signatureBlock) {
    out = out ? `${out}\n\n${signatureBlock}` : signatureBlock;
  }
  if (cleanTail) {
    out = out ? `${out}\n\n${cleanTail}` : cleanTail;
  }
  return out;
}

// 切换发件身份时原地替换/插入/移除 `-- \n` 自动签名块，绝不破坏用户手写正文与引用原文
export function applyIdentitySignatureToBody(
  currentBody: string,
  nextSignature?: string | null,
  prevSignature?: string | null
): string {
  const body = currentBody || '';
  const next = normalizeSignatureText(nextSignature);
  const prev = normalizeSignatureText(prevSignature);
  const boundary = findQuoteBoundaryIndex(body);
  const userEnd = boundary >= 0 ? boundary : body.length;
  const userPart = body.slice(0, userEnd);
  const tail = body.slice(userEnd);
  const separatorIdx = findSignatureSeparatorIndex(userPart);
  const nextBlock = next ? `-- \n${next}` : '';

  if (separatorIdx >= 0) {
    const before = userPart.slice(0, separatorIdx);
    const existingSig = userPart.slice(separatorIdx + 4).replace(/\n+$/, '');
    const matchesPrev = prev ? existingSig === prev : true;
    if (matchesPrev) {
      return joinSignatureParts(before, nextBlock, tail);
    }
    if (!next) {
      return body;
    }
    return joinSignatureParts(userPart, nextBlock, tail);
  }
  if (!next) return body;
  return joinSignatureParts(userPart, nextBlock, tail);
}

export type ReplyDockChatTarget =
  | { kind: 'channel'; accountId: number }
  | { kind: 'sender'; senderKey: string; senderAddress?: string }
  | { kind: 'otp_bot' };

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
  >,
  options?: ReplyComposeContextOptions
): boolean {
  const accounts = options?.accounts;
  if (!accounts || accounts.length === 0) {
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

  const isOwned = buildOwnedAddressMatcher(accounts, detail.account_email);
  const ccList = extractEmailAddresses(detail.cc_address).filter(
    (addr) => !isOwned(addr)
  );
  if (ccList.length > 0) return true;
  const toList = extractEmailAddresses(detail.to_address).filter(
    (addr) => !isOwned(addr)
  );
  if (detail.direction === 'outbound') {
    return toList.length > 1;
  }
  const replyToList = extractEmailAddresses(detail.reply_to).filter(
    (addr) => !isOwned(addr)
  );
  const fromList = extractEmailAddresses(detail.from_address).filter(
    (addr) => !isOwned(addr)
  );
  const primaryAddrs = replyToList.length > 0 ? replyToList : fromList;
  const primarySet = new Set(primaryAddrs.map((addr) => addr.toLowerCase()));
  if (primarySet.size === 0 && detail.from_address?.trim() && !isOwned(detail.from_address)) {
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
  isEn: boolean,
  options?: ReplyComposeContextOptions
): ComposePresetState {
  const accounts = options?.accounts;
  const hasAccounts = Boolean(accounts && accounts.length > 0);
  const self = (detail.account_email || '').trim().toLowerCase();
  const isOwnedOrSelf = hasAccounts
    ? buildOwnedAddressMatcher(accounts || [], detail.account_email)
    : (addr: string) => (addr || '').trim().toLowerCase() === self;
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
    let outToList = extractEmailAddresses(detail.to_address);
    if (mode === 'reply_all' && hasAccounts) {
      const filtered = outToList.filter((a) => !isOwnedOrSelf(a));
      if (filtered.length > 0) {
        outToList = filtered;
      }
    }
    defaultTo = outToList.join(', ') || detail.to_address || '';
    if (mode === 'reply_all' && detail.cc_address?.trim()) {
      initialCc = extractEmailAddresses(detail.cc_address)
        .filter((a) => !isOwnedOrSelf(a))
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
        if (isOwnedOrSelf(low) || seen.has(low)) continue;
        seen.add(low);
        ccList.push(addr);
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

  const preset: ComposePresetState = {
    mode,
    defaultAccountId: detail.account_id,
    defaultTo,
    initialCc,
    initialSubject: subject,
    initialBody: quotedBody ? `\n\n${quoteHeader}\n${quotedBody}` : '',
    replyToMsgId: detail.id,
  };

  if (hasAccounts && (mode === 'reply' || mode === 'reply_all')) {
    const selection = resolveReplyIdentitySelection(detail, accounts);
    if (selection) {
      preset.defaultAccountId = selection.accountId;
      if (selection.identityId && selection.identityId > 0) {
        preset.defaultIdentityId = selection.identityId;
      }
      preset.defaultFromEmail = selection.fromEmail;
      preset.defaultFromName = selection.fromName;
      if (selection.replyTo) {
        preset.defaultReplyTo = selection.replyTo;
      }
    }
  }
  return preset;
}

export interface ReplyDockSenderOverride {
  accountId: number;
  identityId?: number;
  fromEmail?: string;
  fromName?: string;
  replyTo?: string;
}

/**
 * 解析 TeleMail 底部回信栏提交或展开完整写信弹窗时的发件身份与子地址（delivered_to）对齐：
 * - 新话题模式下不继承旧邮件投递子地址；
 * - 优先定位当前回复关联的入站消息（quotedMsg 或最近入站邮件）；
 * - 若匹配已配置别名或 Catch-All 域名，返回对应 identityId / fromEmail / fromName / replyTo；
 * - 若原邮件携带有效 delivered_to（如 plus 子地址或独立投递别名），即使未显式建身份也透传 from_email 保持回信子地址一致。
 */
export function resolveReplyDockSenderOverride(params: {
  replyFromAccountId: number;
  userEditedReplyFrom?: boolean;
  isNewTopicMode?: boolean;
  quotedMsg?: Pick<
    MessageSummary,
    'id' | 'account_id' | 'direction' | 'delivered_to' | 'to_address' | 'cc_address'
  > | null;
  orderedMessages: ReadonlyArray<
    Pick<
      MessageSummary,
      'id' | 'account_id' | 'direction' | 'delivered_to' | 'to_address' | 'cc_address'
    >
  >;
  accounts?: ReadonlyArray<Account>;
}): ReplyDockSenderOverride {
  const {
    replyFromAccountId,
    userEditedReplyFrom = false,
    isNewTopicMode = false,
    quotedMsg,
    orderedMessages,
    accounts = [],
  } = params;

  if (isNewTopicMode || replyFromAccountId <= 0) {
    return { accountId: replyFromAccountId };
  }

  let refInbound: Pick<
    MessageSummary,
    'id' | 'account_id' | 'direction' | 'delivered_to' | 'to_address' | 'cc_address'
  > | null = null;

  if (quotedMsg && quotedMsg.direction !== 'outbound') {
    if (!userEditedReplyFrom || quotedMsg.account_id === replyFromAccountId) {
      refInbound = quotedMsg;
    }
  }

  if (!refInbound) {
    for (let i = orderedMessages.length - 1; i >= 0; i--) {
      const m = orderedMessages[i];
      if (m.direction === 'outbound') continue;
      if (m.account_id === replyFromAccountId) {
        refInbound = m;
        break;
      }
      if (!userEditedReplyFrom && !refInbound) {
        refInbound = m;
      }
    }
  }

  if (!refInbound) {
    return { accountId: replyFromAccountId };
  }

  if (userEditedReplyFrom && refInbound.account_id !== replyFromAccountId) {
    return { accountId: replyFromAccountId };
  }

  const candidateAccounts = userEditedReplyFrom
    ? accounts.filter((a) => a.id === replyFromAccountId)
    : accounts;

  const selection = resolveReplyIdentitySelection(refInbound, candidateAccounts);
  const deliveredEmail = extractEmailAddresses(refInbound.delivered_to || '')[0]
    ?.trim()
    .toLowerCase();

  if (selection && (!userEditedReplyFrom || selection.accountId === replyFromAccountId)) {
    return {
      accountId: selection.accountId,
      identityId: selection.identityId && selection.identityId > 0 ? selection.identityId : undefined,
      fromEmail: selection.fromEmail || deliveredEmail || undefined,
      fromName: selection.fromName || undefined,
      replyTo: selection.replyTo || undefined,
    };
  }

  if (deliveredEmail && deliveredEmail.includes('@')) {
    return {
      accountId: replyFromAccountId,
      fromEmail: deliveredEmail,
    };
  }

  return { accountId: replyFromAccountId };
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
  senderCompactLabel?: string;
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
    senderCompactLabel,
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

  const senderShort =
    (senderCompactLabel || '').trim() || extractCompactEmailLabel(senderEmail);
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

