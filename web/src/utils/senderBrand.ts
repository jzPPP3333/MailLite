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

export function domainEndsWith(domain: string, targets: string[]): boolean {
  if (!domain) return false;
  for (const t of targets) {
    if (domain === t || domain.endsWith(`.${t}`)) return true;
  }
  return false;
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
  if (domain) {
    for (const rule of SENDER_DOMAIN_RULES) {
      if (domainEndsWith(domain, rule.domains)) {
        return rule.brand;
      }
    }
  }
  const label = (name || '').trim();
  if (label) {
    for (const kw of SENDER_NAME_KEYWORDS) {
      if (kw.pattern.test(label)) {
        return kw.brand;
      }
    }
  }
  return null;
}
