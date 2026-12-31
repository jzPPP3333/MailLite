/**
 * 站点标签提取与邮箱别名生成（Catch-All / Plus / 主邮箱）。
 * 纯函数，零 DOM / Chrome 依赖。
 */

const SUBDOMAIN_PREFIXES = new Set([
  'www', 'auth', 'login', 'signin', 'accounts', 'account',
  'id', 'sso', 'app', 'my', 'mail',
]);

const ALNUM_LOWER = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SITE_TAG_RE = /[^a-z0-9-]/g;

function sanitizeSiteTag(raw: string): string {
  return (raw || '')
    .toLowerCase()
    .replace(SITE_TAG_RE, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 18)
    .replace(/-+$/g, '');
}

/** 4 位随机小写字母数字后缀（可注入 rand 以便测试确定性） */
export function randomAliasSuffix(rand: () => number = Math.random): string {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    let r = Number(rand());
    if (!Number.isFinite(r) || r < 0) r = 0;
    if (r >= 1) r = 0.999999;
    out += ALNUM_LOWER[Math.floor(r * ALNUM_LOWER.length)];
  }
  return out;
}

/**
 * 从主机名剥离常见子域前缀与 TLD，得到干净站点标签。
 * 例：accounts.github.com -> github；auth.cursor.sh -> cursor；login.notion.so -> notion。
 */
export function extractSiteTagFromHostname(hostname: string): string {
  let h = (hostname || '').trim().toLowerCase();
  if (!h) return '';
  if (h.startsWith('[')) return ''; // IPv6
  const colon = h.indexOf(':');
  if (colon >= 0) h = h.slice(0, colon);
  h = h.replace(/\.$/, '');
  if (!h) return '';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return ''; // IPv4
  if (!h.includes('.')) {
    // 无 TLD（如 localhost）不当作站点标签
    return '';
  }
  const labels = h.split('.').filter(Boolean);
  while (labels.length > 2 && SUBDOMAIN_PREFIXES.has(labels[0])) {
    labels.shift();
  }
  // 剩余至少两级，取倒数第二级作为站点主标签
  const candidate = labels.length >= 2 ? labels[labels.length - 2] : labels[0];
  return sanitizeSiteTag(candidate);
}

export interface GenerateSiteAliasParams {
  siteTag: string;
  catchAllDomain?: string;
  primaryEmail?: string;
  mode: 'catchall' | 'plus' | 'primary';
  rand?: () => number;
}

/**
 * 生成站点别名：
 * - catchall: <siteTag||reg>-<4位随机>@<catchAllDomain>
 * - plus:     <baseLocal>+<siteTag||4位随机>@<domain>
 * - primary:  直接返回 primaryEmail
 */
export function generateSiteAlias(params: GenerateSiteAliasParams): string {
  const tag = sanitizeSiteTag(params.siteTag || '');
  const rand = params.rand || Math.random;

  if (params.mode === 'primary') {
    return (params.primaryEmail || '').trim();
  }

  if (params.mode === 'catchall') {
    let domain = (params.catchAllDomain || '').trim().toLowerCase();
    domain = domain.replace(/^@+/, '').replace(/^\*\./, '');
    if (!domain && params.primaryEmail && params.primaryEmail.includes('@')) {
      domain = params.primaryEmail.split('@')[1].trim().toLowerCase();
    }
    if (!domain) return '';
    return `${tag || 'reg'}-${randomAliasSuffix(rand)}@${domain}`;
  }

  // plus
  const primary = (params.primaryEmail || '').trim();
  const at = primary.lastIndexOf('@');
  if (at <= 0 || at === primary.length - 1) return '';
  const local = primary.slice(0, at);
  const domain = primary.slice(at + 1);
  const suffix = tag || randomAliasSuffix(rand);
  return `${local}+${suffix}@${domain}`;
}