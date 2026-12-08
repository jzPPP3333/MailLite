import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  buildOfficialFeedbackMailto,
  findBoundOfficialFeedbackAccount,
  getOfficialFeedbackBotName,
  isOfficialFeedbackEmail,
  isOfficialFeedbackOutbound,
  normalizeEmailAddr,
  pickFeedbackSenderAccountId,
  resolveOfficialFeedbackDisplayName,
  shouldHideFeedbackBotForOfficialSelf,
} from '../src/utils/officialFeedback.ts';
import type { Account } from '../src/api/client.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function makeAccount(overrides: Partial<Account> = {}): Account {
  return {
    id: 1,
    email: 'user@gmail.com',
    display_name: 'User',
    provider: 'gmail',
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    tls_mode: 'tls',
    proxy_mode: 'auto',
    custom_proxy: '',
    mailbox: 'INBOX',
    sync_limit: 50,
    enabled: true,
    status: 'listening',
    last_error: '',
    last_sync_at: null,
    total_count: 10,
    unread_count: 0,
    created_at: '2026-12-08T00:00:00Z',
    ...overrides,
  };
}

// 1. 地址标准化与官方邮箱识别
assert(
  normalizeEmailAddr('MailLite 官方反馈 <FEEDBACK@maillite.dev>') ===
    OFFICIAL_FEEDBACK_EMAIL,
  'should normalize angle-bracket address'
);
assert(
  isOfficialFeedbackEmail('MailLite <feedback@maillite.dev>'),
  'should match feedback@maillite.dev'
);
assert(
  isOfficialFeedbackEmail('support@maillite.dev'),
  'should match support alias'
);
assert(
  !isOfficialFeedbackEmail('someone@gmail.com'),
  'should reject unrelated addresses'
);

// 2. 官方客服本人视角自动避让
const userAcc = makeAccount({ id: 1, email: 'alice@gmail.com' });
const officialAcc = makeAccount({ id: 11, email: 'feedback@maillite.dev' });

assert(
  findBoundOfficialFeedbackAccount([userAcc, officialAcc])?.id === 11,
  'should locate bound official mailbox'
);
assert(
  !shouldHideFeedbackBotForOfficialSelf([userAcc], 0),
  'normal users should always see feedback bot'
);
assert(
  shouldHideFeedbackBotForOfficialSelf([officialAcc], 0),
  'official-only workbench should hide self-chat bot'
);
assert(
  !shouldHideFeedbackBotForOfficialSelf([officialAcc, userAcc], 0),
  'mixed workbench in global scope still allows testing via personal account'
);
assert(
  shouldHideFeedbackBotForOfficialSelf([officialAcc, userAcc], 11),
  'scoping directly to official account hides self-chat bot'
);

// 3. 默认发件人自动排除官方邮箱防止自发自收
assert(
  pickFeedbackSenderAccountId([officialAcc, userAcc], 11) === 1,
  'should skip official mailbox and pick enabled personal mailbox'
);
assert(
  pickFeedbackSenderAccountId([officialAcc, userAcc], 1) === 1,
  'should preserve preferred non-official mailbox'
);

// 4. Lite 版 mailto 生成与官方反馈 Bot 规范命名
assert(
  buildOfficialFeedbackMailto('[Bug] ') ===
    'mailto:feedback@maillite.dev?subject=%5BBug%5D',
  'should build encoded mailto URI'
);
assert(
  OFFICIAL_FEEDBACK_BOT_HANDLE === '@feedback_bot',
  'should expose @feedback_bot handle'
);
assert(
  getOfficialFeedbackBotName((zh) => zh) === 'MailLite 官方反馈 Bot' &&
    getOfficialFeedbackBotName((_zh, en) => en) === 'MailLite Feedback Bot',
  'should return bilingual Bot name'
);
assert(
  resolveOfficialFeedbackDisplayName(
    'feedback@maillite.dev',
    'feedback@maillite.dev',
    (zh) => zh
  ) === 'MailLite 官方反馈 Bot',
  'should normalize bare email display name to MailLite 官方反馈 Bot'
);

// 5. 发件侧官方反馈账号头像判定（区分官方账号 Logo 与普通个人账号头像）
assert(
  isOfficialFeedbackOutbound('feedback@maillite.dev', 'user@gmail.com'),
  'should detect official outbound by account_email'
);
assert(
  isOfficialFeedbackOutbound(undefined, 'MailLite 官方反馈 <feedback@maillite.dev>'),
  'should detect official outbound by from_address'
);
assert(
  isOfficialFeedbackOutbound('support@maillite.dev', ''),
  'should detect official outbound by alias account_email'
);
assert(
  !isOfficialFeedbackOutbound('alice@gmail.com', 'alice@gmail.com'),
  'should keep personal outbound accounts on personal avatar'
);

console.log('officialFeedback.test.ts: all assertions passed');
