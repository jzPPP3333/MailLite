import {
  OFFICIAL_FEEDBACK_BOT_HANDLE,
  OFFICIAL_FEEDBACK_EMAIL,
  applyFeedbackVersionToOutgoing,
  applyOfficialFeedbackQuickTopicPrefix,
  buildDefaultFeedbackVersionSelection,
  buildFeedbackVersionOptions,
  buildOfficialFeedbackMailto,
  detectDefaultFeedbackPlatform,
  detectOfficialFeedbackQuickTopicKey,
  findBoundOfficialFeedbackAccount,
  formatFeedbackVersionCompactLabel,
  formatFeedbackVersionSummary,
  getOfficialFeedbackBotName,
  getOfficialFeedbackQuickTopics,
  isFeedbackVersionCustomized,
  isOfficialFeedbackEmail,
  isOfficialFeedbackOutbound,
  normalizeEmailAddr,
  normalizeFeedbackVersionTag,
  pickFeedbackSenderAccountId,
  resolveOfficialFeedbackDisplayName,
  shouldHideFeedbackBotForOfficialSelf,
  type FeedbackVersionSelection,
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

// 6. 官方反馈版本规范化、候选列表去重与环境自动探测
assert(
  normalizeFeedbackVersionTag('1.3.2') === 'v1.3.2',
  'should auto-prefix bare semver with v'
);
assert(
  normalizeFeedbackVersionTag('V1.3.1-rc.1') === 'v1.3.1-rc.1',
  'should normalize uppercase V prefix'
);
assert(
  normalizeFeedbackVersionTag('  dev\nbranch  ') === 'dev branch',
  'should strip control characters from custom version input'
);

const verOpts = buildFeedbackVersionOptions('v1.3.3-beta.1', [
  'v1.3.2',
  'V1.3.2',
  'v1.3.1',
]);
assert(
  verOpts[0] === 'v1.3.3-beta.1' &&
    verOpts[1] === 'v1.3.2' &&
    verOpts[2] === 'v1.3.1' &&
    verOpts.filter((v) => v.toLowerCase() === 'v1.3.2').length === 1,
  'should pin detected version first and deduplicate case-insensitively'
);

assert(
  detectDefaultFeedbackPlatform(
    { install_method: 'standalone', os: 'linux' },
    { is_host: true, platform: 'macos' }
  ) === 'macos_desktop',
  'desktop host platform should take precedence over backend install_method'
);
assert(
  detectDefaultFeedbackPlatform(
    { install_method: 'docker', os: 'linux' },
    { is_host: false, platform: 'web' }
  ) === 'docker',
  'should detect docker when running inside container'
);
assert(
  detectDefaultFeedbackPlatform(
    { install_method: 'standalone', os: 'darwin' },
    { is_host: false, platform: 'web' }
  ) === 'web',
  'browser session against standalone binary should default to web'
);

const detectedMac = buildDefaultFeedbackVersionSelection(
  {
    current_version: 'v1.3.2',
    edition: 'full',
    os: 'darwin',
    arch: 'arm64',
    install_method: 'desktop',
  },
  { is_host: true, platform: 'macos', mode: 'local', version: 'v1.3.2' },
  false
);
assert(
  detectedMac.enabled &&
    detectedMac.version === 'v1.3.2' &&
    detectedMac.edition === 'full' &&
    detectedMac.platform === 'macos_desktop' &&
    detectedMac.arch === 'arm64',
  'should build accurate default selection for macOS desktop'
);

const detectedRemote = buildDefaultFeedbackVersionSelection(
  {
    current_version: 'v1.3.1',
    edition: 'full',
    os: 'linux',
    arch: 'amd64',
    install_method: 'docker',
  },
  { is_host: true, platform: 'macos', mode: 'remote', version: 'v1.3.2' },
  false
);
assert(
  detectedRemote.version === 'v1.3.2' &&
    detectedRemote.platform === 'macos_desktop' &&
    detectedRemote.arch === undefined,
  'remote desktop mode should prefer host version and omit mismatched server arch'
);

// 7. 版本摘要、自定义对比与发信主题/正文注入
const trZh = (zh: string) => zh;
const trEn = (_zh: string, en: string) => en;

assert(
  formatFeedbackVersionSummary(detectedMac, trZh) ===
    'v1.3.2 · Full · macOS 桌面 (arm64)',
  'should format Chinese version summary with arch'
);
assert(
  formatFeedbackVersionCompactLabel(detectedMac, trZh) === 'v1.3.2 · Full',
  'should format compact pill label'
);

const customDockerLite: FeedbackVersionSelection = {
  enabled: true,
  version: 'v1.3.1',
  edition: 'lite',
  platform: 'docker',
  arch: 'arm64',
  isCustomPlatform: true,
};
assert(
  isFeedbackVersionCustomized(customDockerLite, detectedMac),
  'should detect customized version selection'
);
assert(
  formatFeedbackVersionSummary(customDockerLite, trEn) ===
    'v1.3.1 · Lite · Docker',
  'should omit host arch when user switched to another platform'
);

const bugOutgoing = applyFeedbackVersionToOutgoing(
  '[Bug] 搜索框无法输入',
  '点击搜索框无反应',
  detectedMac,
  { tr: trZh }
);
assert(
  bugOutgoing.subject === '[Bug] [v1.3.2] 搜索框无法输入' &&
    bugOutgoing.body ===
      '点击搜索框无反应\n\n---\nMailLite 版本：v1.3.2 · Full · macOS 桌面 (arm64)',
  'should insert version tag after category prefix and append footer to body'
);

// 许愿 / Wish 标签同样视为反馈分类，版本号应嵌入标签之后
const wishOutgoing = applyFeedbackVersionToOutgoing(
  '[许愿] 希望支持批量导出邮件',
  '场景：年终归档需要一次导出全部会话',
  detectedMac,
  { tr: trZh }
);
assert(
  wishOutgoing.subject === '[许愿] [v1.3.2] 希望支持批量导出邮件',
  'should insert version tag after wish category prefix'
);
const wishEnOutgoing = applyFeedbackVersionToOutgoing(
  '[Wish] Batch export',
  '',
  detectedMac,
  { tr: trEn }
);
assert(
  wishEnOutgoing.subject === '[Wish] [v1.3.2] Batch export',
  'should treat English Wish tag as a category prefix'
);

const plainOutgoing = applyFeedbackVersionToOutgoing(
  '希望支持快捷键',
  '',
  detectedMac,
  { tr: trZh }
);
assert(
  plainOutgoing.subject === '[v1.3.2] 希望支持快捷键' &&
    plainOutgoing.body === 'MailLite 版本：v1.3.2 · Full · macOS 桌面 (arm64)',
  'should prepend version tag for uncategorized subject and use clean line for empty body'
);

const alreadyTaggedOutgoing = applyFeedbackVersionToOutgoing(
  '[Bug] v1.3.2 闪退',
  '复现步骤\n\n---\nMailLite 版本：v1.3.2 · Full · macOS 桌面 (arm64)',
  detectedMac,
  { tr: trZh }
);
assert(
  alreadyTaggedOutgoing.subject === '[Bug] v1.3.2 闪退' &&
    alreadyTaggedOutgoing.body ===
      '复现步骤\n\n---\nMailLite 版本：v1.3.2 · Full · macOS 桌面 (arm64)',
  'should not duplicate version tag in subject or summary in body'
);

const replyOutgoing = applyFeedbackVersionToOutgoing(
  'Re: [Bug] 搜索框无法输入',
  '我刚刚升级重测了一下',
  detectedMac,
  { isReply: true, tr: trZh }
);
assert(
  replyOutgoing.subject === 'Re: [Bug] 搜索框无法输入' &&
    replyOutgoing.body.includes('MailLite 版本：v1.3.2 · Full · macOS 桌面 (arm64)'),
  'should preserve reply subject intact to avoid breaking email threads'
);

const disabledOutgoing = applyFeedbackVersionToOutgoing(
  '[Bug] 隐私测试',
  '正文',
  { ...detectedMac, enabled: false },
  { tr: trZh }
);
assert(
  disabledOutgoing.subject === '[Bug] 隐私测试' &&
    disabledOutgoing.body === '正文',
  'should leave subject and body untouched when version attachment is disabled'
);

const mailtoWithVer = buildOfficialFeedbackMailto(
  '[MailLite 反馈]',
  customDockerLite,
  trZh
);
assert(
  mailtoWithVer.startsWith('mailto:feedback@maillite.dev?') &&
    mailtoWithVer.includes(encodeURIComponent('[v1.3.1]')) &&
    mailtoWithVer.includes('body='),
  'should include version tag and footer in Lite mailto URI when selection is provided'
);

// 8. 快捷主题列表、前缀检测与智能切换
const quickTopicsZh = getOfficialFeedbackQuickTopics(trZh);
assert(
  quickTopicsZh.map((t) => t.key).join(',') === 'wish,bug,idea,help' &&
    quickTopicsZh[1].prefix === '[Bug] ',
  'should return 4 quick topics in canonical order'
);
assert(
  detectOfficialFeedbackQuickTopicKey('[Bug] 窗口关闭失败') === 'bug' &&
    detectOfficialFeedbackQuickTopicKey('  [bug] crash') === 'bug' &&
    detectOfficialFeedbackQuickTopicKey('[许愿] 希望支持定时归档') === 'wish' &&
    detectOfficialFeedbackQuickTopicKey('[Wish] Add vim mode') === 'wish' &&
    detectOfficialFeedbackQuickTopicKey('[建议] 调整字体大小') === 'idea' &&
    detectOfficialFeedbackQuickTopicKey('[Idea] Better spacing') === 'idea' &&
    detectOfficialFeedbackQuickTopicKey('[咨询] 怎么配 QQ 邮箱') === 'help' &&
    detectOfficialFeedbackQuickTopicKey('[Question] IMAP setup') === 'help' &&
    detectOfficialFeedbackQuickTopicKey('普通主题') === null,
  'should detect quick topic keys across Chinese and English prefixes'
);
assert(
  applyOfficialFeedbackQuickTopicPrefix('', '[Bug] ') === '[Bug] ' &&
    applyOfficialFeedbackQuickTopicPrefix('[许愿] 支持自定义快捷键', '[Bug] ') ===
      '[Bug] 支持自定义快捷键' &&
    applyOfficialFeedbackQuickTopicPrefix('右上角按钮偶尔无响应', '[Bug] ') ===
      '[Bug] 右上角按钮偶尔无响应' &&
    applyOfficialFeedbackQuickTopicPrefix('  [Idea] Compact card', '[咨询] ') ===
      '[咨询] Compact card',
  'should smartly replace or prepend quick topic prefix while preserving typed title'
);

console.log('officialFeedback.test.ts: all assertions passed');
