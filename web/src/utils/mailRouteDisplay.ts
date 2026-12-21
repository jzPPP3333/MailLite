import addressparser from 'addressparser';
import {
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
} from './officialFeedback.ts';

export interface MailRouteMessageLike {
  direction?: string | null;
  from_name?: string | null;
  from_address?: string | null;
  to_address?: string | null;
  account_email?: string | null;
}

export interface MailRouteDetailDisplay {
  senderPrimary: string;
  senderEmail?: string;
  senderIsFeedbackBot: boolean;
  recipientLabel: string;
  recipientPrimary: string;
  recipientIsFeedbackBot: boolean;
  /** 收件场景下当原始 To 与本地收件账号不同（如域名转发/别名/群发）时的补充说明 */
  originalToNote?: string;
  /** 发件场景下当本地发件账号与邮件 From 不同（如别名代发）时的补充说明 */
  outboundViaAccountNote?: string;
}

export interface MailRouteDisplay {
  isOutbound: boolean;
  /** TeleMail 原信弹窗顶栏副标题 */
  modalSubtitle: string;
  /** TeleMail 气泡流账号角标悬停提示 */
  badgeTooltip: string;
  /** 经典三栏阅读器表头结构化字段 */
  detail: MailRouteDetailDisplay;
}

type TranslateFn = (zh: string, en: string) => string;

const EMAIL_ADDR_RE = /[^<>@\s,;]+@[^<>@\s,;]+/g;

interface ParsedMailboxEntry {
  address?: string;
  name?: string;
  group?: ParsedMailboxEntry[];
}

function collectParsedMailboxAddresses(
  entries: ParsedMailboxEntry[],
  result: string[],
  seen: Set<string>
): void {
  for (const entry of entries) {
    if (!entry) continue;
    if (Array.isArray(entry.group)) {
      collectParsedMailboxAddresses(entry.group, result, seen);
      continue;
    }
    const candidate = (entry.address || '').trim();
    if (!candidate || !candidate.includes('@') || /\s/.test(candidate)) continue;
    const lower = candidate.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      result.push(candidate);
    }
  }
}

// 使用 addressparser 解析 RFC 5322 地址列表（兼容引号内逗号/分号、Group 与空 Group），按小写保序去重
export function extractEmailAddresses(raw?: string): string[] {
  if (!raw) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  let parsed: ParsedMailboxEntry[] = [];
  try {
    parsed = addressparser(raw) as ParsedMailboxEntry[];
  } catch {
    return [];
  }
  collectParsedMailboxAddresses(parsed, result, seen);
  return result;
}

function normalizeEmail(raw?: string | null): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const angleMatch = s.match(/<([^<>@\s]+@[^<>@\s]+)>/);
  return (angleMatch ? angleMatch[1] : s).trim().toLowerCase();
}

function extractAddressList(raw?: string | null): string[] {
  const s = (raw || '').trim();
  if (!s) return [];
  const matches = s.match(EMAIL_ADDR_RE) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of matches) {
    const cleaned = m.trim().replace(/^["'<]+|["'>]+$/g, '');
    const key = cleaned.toLowerCase();
    if (!cleaned || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
  }
  return out;
}

/**
 * 格式化单个参与方显示文本，避免出现 "a@b.com <a@b.com>" 或重复尖括号的冗余拼接。
 */
export function formatParticipantLabel(
  name?: string | null,
  address?: string | null
): string {
  const cleanName = (name || '').trim();
  const cleanAddr = (address || '').trim();
  if (!cleanName) return cleanAddr;
  if (!cleanAddr) return cleanName;
  const normAddr = normalizeEmail(cleanAddr);
  const normName = normalizeEmail(cleanName);
  if (
    cleanName.toLowerCase() === cleanAddr.toLowerCase() ||
    (normAddr && normName === normAddr) ||
    cleanName.toLowerCase().includes(`<${normAddr}>`)
  ) {
    return cleanName.includes('<') ? cleanName : cleanAddr;
  }
  return `${cleanName} <${cleanAddr}>`;
}

/**
 * 对比收件场景下的本地收件账号与邮件头 To：
 * - 若 To 仅包含本账号（即便带显示名，如 `"Me" <me@x.com>`），返回空字符串；
 * - 若 To 为转发别名、Catch-all 地址或多人收件列表，返回简洁可展示的目标收件人文本。
 */
export function extractDistinctRecipientTarget(
  accountEmail?: string | null,
  toAddress?: string | null
): string {
  const rawTo = (toAddress || '').trim();
  if (!rawTo) return '';
  const acct = normalizeEmail(accountEmail);
  const addrs = extractAddressList(rawTo);
  if (addrs.length === 1) {
    const single = addrs[0];
    if (acct && single.toLowerCase() === acct) {
      return '';
    }
    return single;
  }
  if (addrs.length > 1) {
    return addrs.join(', ');
  }
  if (acct && rawTo.toLowerCase() === acct) {
    return '';
  }
  return rawTo;
}

/**
 * 统一解析一封邮件的收发路由展示文案（兼容 inbound / outbound、官方反馈 BOT、转发别名与多人收件）。
 */
export function resolveMailRouteDisplay(
  msg: MailRouteMessageLike,
  tr: TranslateFn
): MailRouteDisplay {
  const isOutbound = (msg.direction || '').trim().toLowerCase() === 'outbound';
  const fromName = (msg.from_name || '').trim();
  const fromAddr = (msg.from_address || '').trim();
  const toAddr = (msg.to_address || '').trim();
  const accountEmail = (msg.account_email || '').trim();

  const feedbackBotName = getOfficialFeedbackBotName(tr);
  // 仅当发件方不是自己本机发件账号时，才将其识别为外部官方反馈 Bot（避免管理员用官方号发信时在顶栏冗长自称 Bot）
  const senderIsFeedbackBot = !isOutbound && isOfficialFeedbackEmail(fromAddr);
  const recipientIsFeedbackBot = isOfficialFeedbackEmail(toAddr);

  const senderPrimary = senderIsFeedbackBot
    ? feedbackBotName
    : fromName || fromAddr || accountEmail;

  const senderNorm = normalizeEmail(fromAddr);
  const senderPrimaryNorm = normalizeEmail(senderPrimary);
  const showSenderEmail = Boolean(
    fromAddr &&
      (senderIsFeedbackBot ||
        (senderPrimary &&
          senderPrimary.toLowerCase() !== fromAddr.toLowerCase() &&
          senderPrimaryNorm !== senderNorm &&
          !senderPrimary.toLowerCase().includes(`<${senderNorm}>`)))
  );
  const senderEmail = showSenderEmail ? fromAddr : undefined;

  const formattedSender = senderIsFeedbackBot
    ? fromAddr
      ? `${feedbackBotName} <${fromAddr}>`
      : feedbackBotName
    : formatParticipantLabel(fromName, fromAddr || (isOutbound ? accountEmail : ''));

  const formattedRecipient = recipientIsFeedbackBot
    ? toAddr
      ? `${feedbackBotName} <${toAddr}>`
      : feedbackBotName
    : toAddr;

  if (isOutbound) {
    const effectiveFromAddr = fromAddr || accountEmail;
    const fromNorm = normalizeEmail(effectiveFromAddr);
    const acctNorm = normalizeEmail(accountEmail);
    const hasDistinctAccount = Boolean(accountEmail && fromNorm && acctNorm !== fromNorm);

    const senderDisplayForModal = formattedSender || accountEmail;
    const viaSuffix = hasDistinctAccount
      ? tr(`（经由 ${accountEmail}）`, ` (via ${accountEmail})`)
      : '';

    const modalParts: string[] = [];
    if (senderDisplayForModal) {
      modalParts.push(
        `${tr('发件号:', 'From:')} ${senderDisplayForModal}${viaSuffix}`
      );
    }
    if (formattedRecipient) {
      modalParts.push(`${tr('收件人:', 'To:')} ${formattedRecipient}`);
    }

    const badgeRecipient = extractAddressList(toAddr).join(', ') || toAddr;
    const badgeTooltip = badgeRecipient
      ? tr(
          `发件邮箱: ${accountEmail || effectiveFromAddr} · 收件人: ${badgeRecipient}（点击复制）`,
          `Sent from: ${accountEmail || effectiveFromAddr} · To: ${badgeRecipient} (Click to copy)`
        )
      : tr(
          `发件邮箱: ${accountEmail || effectiveFromAddr}（点击复制）`,
          `Sent from: ${accountEmail || effectiveFromAddr} (Click to copy)`
        );

    return {
      isOutbound: true,
      modalSubtitle: modalParts.join(' · '),
      badgeTooltip,
      detail: {
        senderPrimary: senderPrimary || accountEmail,
        senderEmail,
        senderIsFeedbackBot,
        recipientLabel: tr('收件人:', 'To:'),
        recipientPrimary:
          formattedRecipient || tr('未知收件人', 'Unknown recipient'),
        recipientIsFeedbackBot,
        outboundViaAccountNote: hasDistinctAccount
          ? tr(`发件号: ${accountEmail}`, `Via: ${accountEmail}`)
          : undefined,
      },
    };
  }

  // 收件（inbound）场景
  const distinctTo = extractDistinctRecipientTarget(accountEmail, toAddr);
  const distinctToDisplay =
    distinctTo && isOfficialFeedbackEmail(distinctTo)
      ? `${feedbackBotName} <${distinctTo}>`
      : distinctTo;

  const modalParts: string[] = [];
  if (formattedSender) {
    modalParts.push(formattedSender);
  }
  if (accountEmail) {
    const receiverSegment = distinctToDisplay
      ? tr(
          `收件号: ${accountEmail}（原收件: ${distinctToDisplay}）`,
          `Mailbox: ${accountEmail} (To: ${distinctToDisplay})`
        )
      : `${tr('收件号:', 'To:')} ${accountEmail}`;
    modalParts.push(receiverSegment);
  } else if (formattedRecipient) {
    modalParts.push(`${tr('收件号:', 'To:')} ${formattedRecipient}`);
  }

  const badgeTooltip = distinctTo
    ? tr(
        `收件邮箱: ${accountEmail}（原收件: ${distinctTo}，点击复制）`,
        `Recipient mailbox: ${accountEmail} (To: ${distinctTo}, Click to copy)`
      )
    : tr(
        `收件邮箱: ${accountEmail}（点击复制）`,
        `Recipient mailbox: ${accountEmail} (Click to copy)`
      );

  return {
    isOutbound: false,
    modalSubtitle: modalParts.join(' · '),
    badgeTooltip,
    detail: {
      senderPrimary: senderPrimary || tr('未知发件人', 'Unknown Sender'),
      senderEmail,
      senderIsFeedbackBot,
      recipientLabel: tr('收件人:', 'To:'),
      recipientPrimary: accountEmail || formattedRecipient,
      recipientIsFeedbackBot: Boolean(
        (!accountEmail && recipientIsFeedbackBot) ||
          (distinctTo && isOfficialFeedbackEmail(distinctTo))
      ),
      originalToNote: distinctToDisplay
        ? tr(`原收件: ${distinctToDisplay}`, `Original To: ${distinctToDisplay}`)
        : undefined,
    },
  };
}
