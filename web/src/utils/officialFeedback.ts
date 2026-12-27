import type { Account, SystemVersionInfo } from '../api/client';
import type { HostState } from '../platform/bridge';

export const OFFICIAL_FEEDBACK_EMAIL = 'feedback@maillite.dev';
export const OFFICIAL_FEEDBACK_BOT_HANDLE = '@feedback_bot';

export type FeedbackEdition = 'full' | 'lite';
export type FeedbackPlatform =
  | 'macos_desktop'
  | 'windows_desktop'
  | 'linux_desktop'
  | 'web'
  | 'docker'
  | 'cli';

export interface FeedbackVersionSelection {
  enabled: boolean;
  version: string;
  edition: FeedbackEdition;
  platform: FeedbackPlatform;
  arch?: string;
  isCustomPlatform?: boolean;
}

export const FEEDBACK_FALLBACK_RELEASE_VERSIONS: readonly string[] = [
  'v1.3.7',
  'v1.3.6',
  'v1.3.5',
  'v1.3.4',
  'v1.3.3',
  'v1.3.2',
  'v1.3.1',
  'v1.3.0',
  'v1.2.3',
  'v1.2.2',
  'v1.2.1',
  'v1.2.0',
  'v1.1.0',
  'v1.0.1',
  'v1.0.0',
];

export const FEEDBACK_PLATFORM_ORDER: readonly FeedbackPlatform[] = [
  'macos_desktop',
  'windows_desktop',
  'linux_desktop',
  'web',
  'docker',
  'cli',
];

export function getBuildAppVersionFallback(): string {
  if (
    typeof __MAILLITE_APP_VERSION__ !== 'undefined' &&
    typeof __MAILLITE_APP_VERSION__ === 'string' &&
    __MAILLITE_APP_VERSION__.trim() &&
    __MAILLITE_APP_VERSION__.trim() !== 'v0.0.0'
  ) {
    return normalizeFeedbackVersionTag(__MAILLITE_APP_VERSION__);
  }
  return FEEDBACK_FALLBACK_RELEASE_VERSIONS[0];
}

export function getBuildReleaseVersionsFallback(): string[] {
  if (
    typeof __MAILLITE_RELEASE_VERSIONS__ !== 'undefined' &&
    Array.isArray(__MAILLITE_RELEASE_VERSIONS__) &&
    __MAILLITE_RELEASE_VERSIONS__.length > 0
  ) {
    return [...__MAILLITE_RELEASE_VERSIONS__];
  }
  return [...FEEDBACK_FALLBACK_RELEASE_VERSIONS];
}

/**
 * 规范化用户选择或手填的版本号标签：
 * - 纯语义版本号（如 1.3.2 或 1.3.2-rc.1）自动补齐前导 v；
 * - 去除控制字符并限制最大长度，防止误粘贴长文本污染邮件主题。
 */
export function normalizeFeedbackVersionTag(raw?: string): string {
  const cleaned = (raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  if (!cleaned) return '';
  if (/^[0-9]+\.[0-9]+(?:\.[0-9]+)?(?:-[0-9A-Za-z.-]+)?$/.test(cleaned)) {
    return `v${cleaned}`;
  }
  if (/^[V][0-9]/.test(cleaned)) {
    return `v${cleaned.slice(1)}`;
  }
  return cleaned;
}

/**
 * 构建官方反馈版本候选列表（当前检测版本置顶，其余按发布倒序去重）。
 */
export function buildFeedbackVersionOptions(
  detectedVersion?: string,
  releaseVersions?: readonly string[],
  maxCount = 6
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw?: string) => {
    if (out.length >= maxCount) return;
    const tag = normalizeFeedbackVersionTag(raw);
    if (!tag || tag === 'v0.0.0') return;
    const key = tag.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(tag);
  };

  push(detectedVersion);
  const sources =
    releaseVersions && releaseVersions.length > 0
      ? releaseVersions
      : getBuildReleaseVersionsFallback();
  for (const item of sources) {
    push(item);
  }
  for (const item of FEEDBACK_FALLBACK_RELEASE_VERSIONS) {
    push(item);
  }
  return out;
}

/**
 * 根据本地运行探测结果与桌面宿主状态自动推断默认客户端运行形态。
 */
export function detectDefaultFeedbackPlatform(
  sysInfo?: Partial<SystemVersionInfo> | null,
  hostState?: Partial<HostState> | null
): FeedbackPlatform {
  if (hostState?.is_host) {
    if (hostState.platform === 'macos') return 'macos_desktop';
    if (hostState.platform === 'windows') return 'windows_desktop';
    if (hostState.platform === 'linux') return 'linux_desktop';
  }
  if (sysInfo?.install_method === 'desktop') {
    if (sysInfo.os === 'darwin') return 'macos_desktop';
    if (sysInfo.os === 'windows') return 'windows_desktop';
    return 'linux_desktop';
  }
  if (sysInfo?.install_method === 'docker') {
    return 'docker';
  }
  return 'web';
}

/**
 * 生成默认自动探测的官方反馈版本信息。
 */
export function buildDefaultFeedbackVersionSelection(
  sysInfo?: Partial<SystemVersionInfo> | null,
  hostState?: Partial<HostState> | null,
  fallbackIsLite = false
): FeedbackVersionSelection {
  const rawVer =
    (hostState?.is_host && hostState.version?.trim()) ||
    sysInfo?.current_version?.trim() ||
    getBuildAppVersionFallback();
  const version =
    normalizeFeedbackVersionTag(rawVer) || getBuildAppVersionFallback();
  const rawEdition = (
    (hostState?.is_host && hostState.edition?.trim()) ||
    sysInfo?.edition?.trim() ||
    (fallbackIsLite ? 'lite' : 'full')
  ).toLowerCase();
  const edition: FeedbackEdition = rawEdition === 'lite' ? 'lite' : 'full';
  const platform = detectDefaultFeedbackPlatform(sysInfo, hostState);
  const arch =
    !hostState?.is_host || hostState.mode !== 'remote'
      ? sysInfo?.arch?.trim() || undefined
      : undefined;

  return {
    enabled: true,
    version,
    edition,
    platform,
    arch,
    isCustomPlatform: false,
  };
}

export function formatFeedbackPlatformLabel(
  platform: FeedbackPlatform,
  tr: (zh: string, en: string) => string
): string {
  switch (platform) {
    case 'macos_desktop':
      return tr('macOS 桌面', 'macOS Desktop');
    case 'windows_desktop':
      return tr('Windows 桌面', 'Windows Desktop');
    case 'linux_desktop':
      return tr('Linux 桌面', 'Linux Desktop');
    case 'docker':
      return 'Docker';
    case 'cli':
      return tr('CLI / 自托管', 'CLI / Binary');
    default:
      return tr('Web 浏览器', 'Web');
  }
}

export function formatFeedbackPlatformShortLabel(
  platform: FeedbackPlatform
): string {
  switch (platform) {
    case 'macos_desktop':
      return 'macOS';
    case 'windows_desktop':
      return 'Win';
    case 'linux_desktop':
      return 'Linux';
    case 'docker':
      return 'Docker';
    case 'cli':
      return 'CLI';
    default:
      return 'Web';
  }
}

export function formatFeedbackEditionLabel(
  edition: FeedbackEdition,
  tr: (zh: string, en: string) => string
): string {
  return edition === 'lite'
    ? tr('Lite 纯收件版', 'Lite')
    : tr('Full 完整版', 'Full');
}

export function formatFeedbackEditionShort(edition: FeedbackEdition): string {
  return edition === 'lite' ? 'Lite' : 'Full';
}

export function formatFeedbackVersionSummary(
  selection: FeedbackVersionSelection,
  tr: (zh: string, en: string) => string
): string {
  const ver = normalizeFeedbackVersionTag(selection.version);
  if (!selection.enabled || !ver) return '';
  const editionStr = formatFeedbackEditionShort(selection.edition);
  const platformStr = formatFeedbackPlatformLabel(selection.platform, tr);
  const archSuffix =
    !selection.isCustomPlatform && selection.arch?.trim()
      ? ` (${selection.arch.trim()})`
      : '';
  return `${ver} · ${editionStr} · ${platformStr}${archSuffix}`;
}

export function formatFeedbackVersionCompactLabel(
  selection: FeedbackVersionSelection,
  tr: (zh: string, en: string) => string
): string {
  const ver = normalizeFeedbackVersionTag(selection.version);
  if (!selection.enabled || !ver) {
    return tr('不带版本', 'No version');
  }
  return `${ver} · ${formatFeedbackEditionShort(selection.edition)}`;
}

export function isFeedbackVersionCustomized(
  selection: FeedbackVersionSelection,
  detected: FeedbackVersionSelection
): boolean {
  return (
    selection.enabled !== detected.enabled ||
    normalizeFeedbackVersionTag(selection.version).toLowerCase() !==
      normalizeFeedbackVersionTag(detected.version).toLowerCase() ||
    selection.edition !== detected.edition ||
    selection.platform !== detected.platform
  );
}

const FEEDBACK_SUBJECT_CATEGORY_RE =
  /^(\[(?:Bug|建议|咨询|改进|许愿|Idea|Help|Question|Wish|MailLite\s*反馈|MailLite\s*Feedback)\])(?:\s+|$)/i;

const REPLY_OR_FORWARD_SUBJECT_RE = /^(?:re|fwd|fw|回复|转发)\s*[:：]/i;

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 将用户选定的反馈版本信息无损合并到发出的主题与正文中：
 * - 新话题且主题未包含该版本号时，把 `[vX.Y.Z]` 嵌入主题分类标签后（或主题开头），便于按版本筛选；
 * - 续接回复/转发（`Re:` / `Fwd:` 或传入 `isReply: true`）严禁改动主题，避免邮件拆线；
 * - 正文末尾附带精简结构化版本行（正文为空时直接作为正文；已存在相同摘要时自动去重）。
 */
export function applyFeedbackVersionToOutgoing(
  subject: string,
  body: string,
  selection: FeedbackVersionSelection | null | undefined,
  options: {
    isReply?: boolean;
    tr: (zh: string, en: string) => string;
  }
): { subject: string; body: string } {
  const cleanSubject = subject.trim();
  const ver = selection ? normalizeFeedbackVersionTag(selection.version) : '';
  if (!selection || !selection.enabled || !ver) {
    return { subject: cleanSubject, body };
  }

  let nextSubject = cleanSubject;
  const isReplyOrForward =
    Boolean(options.isReply) || REPLY_OR_FORWARD_SUBJECT_RE.test(cleanSubject);

  if (cleanSubject && !isReplyOrForward) {
    const versionInSubjectRe = new RegExp(
      `(?:^|[\\s\\[\\(\\/])${escapeRegexLiteral(ver)}(?:$|[\\s\\]\\)\\/,，。])`,
      'i'
    );
    if (!versionInSubjectRe.test(cleanSubject)) {
      const catMatch = cleanSubject.match(FEEDBACK_SUBJECT_CATEGORY_RE);
      if (catMatch) {
        const rest = cleanSubject.slice(catMatch[0].length).trimStart();
        nextSubject = rest
          ? `${catMatch[1]} [${ver}] ${rest}`
          : `${catMatch[1]} [${ver}]`;
      } else {
        nextSubject = `[${ver}] ${cleanSubject}`;
      }
    }
  }

  const summary = formatFeedbackVersionSummary(selection, options.tr);
  if (!summary) {
    return { subject: nextSubject, body };
  }

  const metaLine = options.tr(
    `MailLite 版本：${summary}`,
    `MailLite Version: ${summary}`
  );
  const normalizedBody = body.replace(/\r\n/g, '\n');
  if (normalizedBody.includes(summary)) {
    return { subject: nextSubject, body };
  }

  const trimmedEnd = normalizedBody.trimEnd();
  const nextBody = trimmedEnd ? `${trimmedEnd}\n\n---\n${metaLine}` : metaLine;

  return {
    subject: nextSubject,
    body: nextBody,
  };
}

export function getOfficialFeedbackBotName(
  tr: (zh: string, en: string) => string
): string {
  return tr('MailLite 官方反馈 Bot', 'MailLite Feedback Bot');
}

export function resolveOfficialFeedbackDisplayName(
  rawName: string | undefined,
  rawAddr: string | undefined,
  tr: (zh: string, en: string) => string
): string {
  if (isOfficialFeedbackEmail(rawAddr) || isOfficialFeedbackEmail(rawName)) {
    return getOfficialFeedbackBotName(tr);
  }
  return rawName?.trim() || rawAddr?.trim() || '';
}

const OFFICIAL_FEEDBACK_ADDR_SET = new Set([
  'feedback@maillite.dev',
  'support@maillite.dev',
  'hi@maillite.dev',
]);

export function normalizeEmailAddr(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  const angle = trimmed.match(/<([^>]+)>/);
  const candidate = (angle ? angle[1] : trimmed).trim();
  return candidate.replace(/^[<"'\s]+|[>"'\s]+$/g, '');
}

export function isOfficialFeedbackEmail(raw?: string): boolean {
  const addr = normalizeEmailAddr(raw);
  return Boolean(addr && OFFICIAL_FEEDBACK_ADDR_SET.has(addr));
}

/**
 * 判断发件侧消息是否由 MailLite 官方反馈邮箱账号发出（用于发件气泡/卡片渲染官方 Logo 头像）。
 */
export function isOfficialFeedbackOutbound(
  accountEmail?: string,
  fromAddress?: string
): boolean {
  return (
    isOfficialFeedbackEmail(accountEmail) ||
    isOfficialFeedbackEmail(fromAddress)
  );
}

export function findBoundOfficialFeedbackAccount(
  accounts: Account[]
): Account | null {
  for (const acc of accounts) {
    if (isOfficialFeedbackEmail(acc.email)) {
      return acc;
    }
  }
  return null;
}

/**
 * 判断在当前账号视角下是否应隐藏「向官方提反馈」自聊入口：
 * - 当客户端仅绑定了官方邮箱本身，或当前显式筛选在官方邮箱账号下时，用户即为官方客服本人，自动隐藏自聊入口。
 */
export function shouldHideFeedbackBotForOfficialSelf(
  accounts: Account[],
  scopedAccountId = 0
): boolean {
  if (accounts.length === 0) return false;
  const officialAcc = findBoundOfficialFeedbackAccount(accounts);
  if (!officialAcc) return false;
  if (scopedAccountId > 0) {
    const scoped = accounts.find((a) => a.id === scopedAccountId);
    return Boolean(scoped && isOfficialFeedbackEmail(scoped.email));
  }
  return accounts.every((a) => isOfficialFeedbackEmail(a.email));
}

/**
 * 选择向官方发送反馈时的默认发件账号（自动排除官方邮箱自身防止自发自收）。
 */
export function pickFeedbackSenderAccountId(
  accounts: Account[],
  preferredAccountId?: number
): number | undefined {
  if (preferredAccountId && preferredAccountId > 0) {
    const pref = accounts.find((a) => a.id === preferredAccountId);
    if (pref && pref.enabled && !isOfficialFeedbackEmail(pref.email)) {
      return pref.id;
    }
  }
  const firstEnabledNonOfficial = accounts.find(
    (a) => a.enabled && !isOfficialFeedbackEmail(a.email)
  );
  if (firstEnabledNonOfficial) return firstEnabledNonOfficial.id;
  const firstNonOfficial = accounts.find((a) => !isOfficialFeedbackEmail(a.email));
  return firstNonOfficial?.id ?? accounts[0]?.id;
}

export function buildOfficialFeedbackMailto(
  subjectPrefix = '',
  versionSelection?: FeedbackVersionSelection | null,
  tr: (zh: string, en: string) => string = (zh) => zh
): string {
  const params = new URLSearchParams();
  let subjectVal = subjectPrefix.trim();
  let bodyVal = '';

  if (
    versionSelection &&
    versionSelection.enabled &&
    normalizeFeedbackVersionTag(versionSelection.version)
  ) {
    const applied = applyFeedbackVersionToOutgoing(
      subjectVal || tr('[MailLite 反馈]', '[MailLite Feedback]'),
      '',
      versionSelection,
      { tr }
    );
    subjectVal = applied.subject;
    if (applied.body) {
      bodyVal = `\n\n---\n${applied.body}`;
    }
  }

  if (subjectVal) {
    params.set('subject', subjectVal);
  }
  if (bodyVal) {
    params.set('body', bodyVal);
  }
  const qs = params.toString();
  return `mailto:${OFFICIAL_FEEDBACK_EMAIL}${qs ? `?${qs}` : ''}`;
}

export type FeedbackQuickTopicKey = 'wish' | 'bug' | 'idea' | 'help';

export interface OfficialFeedbackQuickTopic {
  key: FeedbackQuickTopicKey;
  label: string;
  prefix: string;
}

const FEEDBACK_QUICK_TOPIC_PREFIX_PATTERNS: ReadonlyArray<{
  key: FeedbackQuickTopicKey;
  pattern: RegExp;
}> = [
  { key: 'wish', pattern: /^\s*\[(?:许愿|wish)\]\s*/i },
  { key: 'bug', pattern: /^\s*\[bug\]\s*/i },
  { key: 'idea', pattern: /^\s*\[(?:建议|改进|idea)\]\s*/i },
  { key: 'help', pattern: /^\s*\[(?:咨询|question|help)\]\s*/i },
];

export function getOfficialFeedbackQuickTopics(
  tr: (zh: string, en: string) => string
): OfficialFeedbackQuickTopic[] {
  return [
    {
      key: 'wish',
      label: tr('许愿新功能', 'Make a Wish'),
      prefix: tr('[许愿] ', '[Wish] '),
    },
    {
      key: 'bug',
      label: tr('报个 Bug', 'Report Bug'),
      prefix: '[Bug] ',
    },
    {
      key: 'idea',
      label: tr('改进建议', 'Improve'),
      prefix: tr('[建议] ', '[Idea] '),
    },
    {
      key: 'help',
      label: tr('配号 / 使用咨询', 'Setup / Help'),
      prefix: tr('[咨询] ', '[Question] '),
    },
  ];
}

export function detectOfficialFeedbackQuickTopicKey(
  subject?: string | null
): FeedbackQuickTopicKey | null {
  const raw = subject || '';
  for (const item of FEEDBACK_QUICK_TOPIC_PREFIX_PATTERNS) {
    if (item.pattern.test(raw)) {
      return item.key;
    }
  }
  return null;
}

/**
 * 为反馈主题智能切换快捷分类前缀：
 * - 若当前主题已带任一快捷前缀，替换前缀并保留后半段已输入内容；
 * - 否则在当前主题前插入新前缀（空主题直接返回前缀）。
 */
export function applyOfficialFeedbackQuickTopicPrefix(
  currentSubject: string,
  nextPrefix: string
): string {
  const raw = currentSubject || '';
  for (const item of FEEDBACK_QUICK_TOPIC_PREFIX_PATTERNS) {
    if (item.pattern.test(raw)) {
      const rest = raw.replace(item.pattern, '');
      return `${nextPrefix}${rest}`;
    }
  }
  const trimmedStart = raw.trimStart();
  return trimmedStart ? `${nextPrefix}${trimmedStart}` : nextPrefix;
}
