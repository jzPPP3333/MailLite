export function extractSenderDomain(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  const angle = trimmed.match(/<([^>]+)>/);
  const email = angle ? angle[1] : trimmed;
  const atIdx = email.lastIndexOf('@');
  if (atIdx < 0) {
    // 兼容仅传域名或 sender_key 的场景
    if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) return email;
    return '';
  }
  return email.slice(atIdx + 1).replace(/[>\s]+$/g, '');
}

function extractSenderLocalPart(raw?: string): string {
  if (!raw) return '';
  const trimmed = raw.trim().toLowerCase();
  const angle = trimmed.match(/<([^>]+)>/);
  const email = angle ? angle[1] : trimmed;
  const atIdx = email.lastIndexOf('@');
  if (atIdx <= 0) return '';
  return email.slice(0, atIdx).trim();
}

export function domainEndsWith(domain: string, targets: string[]): boolean {
  if (!domain) return false;
  for (const t of targets) {
    if (domain === t || domain.endsWith(`.${t}`)) return true;
  }
  return false;
}

const PURE_RELAY_DOMAINS = [
  'privaterelay.appleid.com',
  'private.icloud.com',
  'duck.com',
  'mozmail.com',
  'simplelogin.co',
  'simplelogin.com',
  'addy.io',
  'anonaddy.com',
];

const ICLOUD_SHARED_DOMAINS = ['icloud.com', 'me.com'];

const RE_APPLE_OFFICIAL_NAME =
  /^(?:apple|icloud|app\s*store|itunes|testflight|find\s*my)\b|(?:apple\s*(?:id|account|support|developer|music|tv|pay|card|care|store|账户|帳戶|帳號|团队|團隊|支持)|icloud)/i;

const RE_SRS_FORWARD = /^srs[01]=.*=([a-z0-9-]+(?:\.[a-z0-9-]+)+)=[^=@]+$/i;
const RE_VALID_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;

const RELAY_KNOWN_TLDS = new Set([
  'com', 'org', 'net', 'io', 'dev', 'ai', 'app', 'co', 'cn', 'me', 'sh', 'so',
  'us', 'gg', 'uk', 'jp', 'hk', 'tw', 'sg', 'au', 'de', 'fr', 'eu', 'ca', 'kr',
  'in', 'nl', 'ch', 'se', 'no', 'fi', 'es', 'it', 'br', 'pl', 'cz', 'at', 'be',
  'nz', 'za', 'il', 'ae', 'id', 'my', 'ph', 'th', 'vn', 'edu', 'gov', 'info',
  'biz', 'xyz', 'tech', 'cloud', 'online', 'site', 'store', 'shop', 'pro', 'cc',
  'tv', 'fm', 'ly', 'to', 'ac', 'vc', 'club', 'top', 'icu', 'work', 'link',
  'live', 'email', 'mail', 'team', 'chat', 'zone', 'plus', 'one', 'run', 'page',
  'tools', 'codes', 'world', 'global', 'group', 'studio', 'design', 'media',
  'games', 'news', 'social', 'community', 'foundation',
]);

// 解包 iCloud Hide My Email / DuckDuckGo (_at_) 与 SRS 转发地址中的真实第三方发件域名（防钓鱼：绝不还原为 maillite.dev）
export function unwrapRelaySenderDomain(raw?: string): string {
  const domain = extractSenderDomain(raw);
  const local = extractSenderLocalPart(raw);
  if (
    !domain ||
    !local ||
    (!domainEndsWith(domain, PURE_RELAY_DOMAINS) &&
      !domainEndsWith(domain, ICLOUD_SHARED_DOMAINS))
  ) {
    return '';
  }

  const srsMatch = local.match(RE_SRS_FORWARD);
  if (srsMatch?.[1]) {
    const cand = srsMatch[1].toLowerCase();
    if (RE_VALID_HOST.test(cand) && !domainEndsWith(cand, ['maillite.dev'])) {
      return cand;
    }
  }

  const atPos = local.lastIndexOf('_at_');
  if (atPos < 0) return '';
  const rest = local.slice(atPos + 4);
  if (!rest) return '';

  if (rest.includes('.')) {
    const uIdx = rest.indexOf('_');
    const cand = uIdx > 0 ? rest.slice(0, uIdx) : rest;
    if (RE_VALID_HOST.test(cand) && !domainEndsWith(cand, ['maillite.dev'])) {
      return cand;
    }
  }

  const tokens = rest.split('_').filter(Boolean);
  while (tokens.length > 2) {
    const tail = tokens[tokens.length - 1];
    if (/\d/.test(tail) || !RELAY_KNOWN_TLDS.has(tail)) {
      tokens.pop();
      continue;
    }
    break;
  }
  if (tokens.length >= 2 && RELAY_KNOWN_TLDS.has(tokens[tokens.length - 1])) {
    const cand = tokens.join('.');
    if (RE_VALID_HOST.test(cand) && !domainEndsWith(cand, ['maillite.dev'])) {
      return cand;
    }
  }
  return '';
}

export const SENDER_DOMAIN_RULES: Array<{ brand: string; domains: string[] }> = [
  { brand: 'maillite', domains: ['maillite.dev'] },
  { brand: 'github', domains: ['github.com', 'githubusercontent.com', 'githubmail.com'] },
  { brand: 'openai', domains: ['openai.com', 'chatgpt.com'] },
  { brand: 'anthropic', domains: ['anthropic.com', 'claude.ai'] },
  { brand: 'cloudflare', domains: ['cloudflare.com'] },
  { brand: 'stripe', domains: ['stripe.com'] },
  { brand: 'vercel', domains: ['vercel.com', 'zeit.co'] },
  { brand: 'linear', domains: ['linear.app'] },
  { brand: 'google', domains: ['google.com', 'gmail.com', 'youtube.com', 'googlemail.com', 'accounts.google.com'] },
  { brand: 'apple', domains: ['apple.com', 'icloud.com', 'me.com'] },
  { brand: 'microsoft', domains: ['microsoft.com', 'outlook.com', 'hotmail.com', 'live.com', 'office.com', 'azure.com'] },
  { brand: 'feishu', domains: ['feishu.cn', 'larksuite.com', 'larkoffice.com'] },
  { brand: 'notion', domains: ['notion.so', 'makenotion.com'] },
  { brand: 'discord', domains: ['discord.com', 'discordapp.com'] },
  { brand: 'telegram', domains: ['telegram.org', 't.me'] },
  { brand: 'slack', domains: ['slack.com'] },
  { brand: 'aws', domains: ['amazonaws.com', 'amazon.com', 'aws.amazon.com'] },
  { brand: 'aliyun', domains: ['aliyun.com', 'alibaba.com', 'alibabacloud.com', 'alipay.com', 'taobao.com'] },
  { brand: 'tencent', domains: ['qq.com', 'tencent.com', 'weixin.qq.com', 'wechat.com', 'qcloud.com', 'tencentcloud.com'] },
  { brand: 'netease', domains: ['163.com', '126.com', 'yeah.net', 'netease.com'] },
  { brand: 'x', domains: ['x.com', 'twitter.com'] },
  { brand: 'paypal', domains: ['paypal.com'] },
  { brand: 'supabase', domains: ['supabase.io', 'supabase.com'] },
  { brand: 'figma', domains: ['figma.com'] },
  { brand: 'docker', domains: ['docker.com', 'docker.io'] },
  { brand: 'gitlab', domains: ['gitlab.com'] },
  { brand: 'steam', domains: ['steampowered.com', 'steamcommunity.com', 'valvesoftware.com'] },
];

// 注意：严禁将 maillite 放入 NAME_KEYWORDS，防止外部发件人通过伪造显示名冒充 MailLite 官方 Logo 钓鱼；
// 官方品牌仅允许经由 SENDER_DOMAIN_RULES 的 maillite.dev 精确域名规则命中。
export const SENDER_NAME_KEYWORDS: Array<{ brand: string; pattern: RegExp }> = [
  { brand: 'github', pattern: /\bgithub\b/i },
  { brand: 'openai', pattern: /\b(openai|chatgpt)\b/i },
  { brand: 'anthropic', pattern: /\b(anthropic|claude)\b/i },
  { brand: 'cloudflare', pattern: /\bcloudflare\b/i },
  { brand: 'stripe', pattern: /\bstripe\b/i },
  { brand: 'vercel', pattern: /\bvercel\b/i },
  { brand: 'linear', pattern: /\blinear\b/i },
  { brand: 'feishu', pattern: /(飞书|feishu|lark)/i },
  { brand: 'aliyun', pattern: /(阿里云|支付宝|alibaba|aliyun|alipay)/i },
  { brand: 'tencent', pattern: /(腾讯云|微信团队|tencent|wechat)/i },
  { brand: 'netease', pattern: /(网易|netease)/i },
];

export function matchSenderBrandId(address?: string, name?: string): string | null {
  const domain = extractSenderDomain(address);
  const label = (name || '').trim();
  const unwrappedRelayDomain = unwrapRelaySenderDomain(address);

  if (unwrappedRelayDomain) {
    for (const rule of SENDER_DOMAIN_RULES) {
      if (rule.brand === 'maillite') continue;
      if (domainEndsWith(unwrappedRelayDomain, rule.domains)) {
        return rule.brand;
      }
    }
    return null;
  } else if (domain && !domainEndsWith(domain, PURE_RELAY_DOMAINS)) {
    const isSharedICloud = domainEndsWith(domain, ICLOUD_SHARED_DOMAINS);
    if (!isSharedICloud || !label || RE_APPLE_OFFICIAL_NAME.test(label)) {
      for (const rule of SENDER_DOMAIN_RULES) {
        if (domainEndsWith(domain, rule.domains)) {
          return rule.brand;
        }
      }
    }
  }

  if (label) {
    for (const kw of SENDER_NAME_KEYWORDS) {
      if (kw.pattern.test(label)) {
        return kw.brand;
      }
    }
  }
  return null;
}
