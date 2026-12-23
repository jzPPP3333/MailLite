/**
 * RFC 8058 一键退订与外链图片候选检测纯函数工具
 */

export interface MailUnsubscribeLike {
  list_unsubscribe?: string | null;
  list_unsubscribe_post?: string | null;
  dkim_status?: string | null;
}

export interface MailUnsubscribeState {
  endpoint: string | null;
  supported: boolean;
  dkimTrusted: boolean;
}

/**
 * 解析 RFC 8058 List-Unsubscribe + List-Unsubscribe-Post (One-Click) 的合法 HTTPS 退订端点。
 * 严格要求存在 List-Unsubscribe=One-Click，且 URL 必须为无凭据、默认 443 端口的 https:// 地址。
 */
export function resolveOneClickUnsubscribeEndpoint(
  listUnsubscribe?: string | null,
  listUnsubscribePost?: string | null
): string | null {
  if (!listUnsubscribe || !listUnsubscribePost) return null;
  const hasOneClick = listUnsubscribePost.split(';').some((seg) => {
    const eq = seg.indexOf('=');
    if (eq < 0) return false;
    const key = seg.slice(0, eq).trim().toLowerCase();
    const value = seg.slice(eq + 1).trim().toLowerCase();
    return key === 'list-unsubscribe' && value === 'one-click';
  });
  if (!hasOneClick) return null;
  const matches = listUnsubscribe.matchAll(/<([^<>]+)>/g);
  for (const match of matches) {
    const raw = (match[1] || '').trim();
    if (!/^https:\/\//i.test(raw)) continue;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
      if (parsed.username || parsed.password) return null;
      if (parsed.port && parsed.port !== '443') return null;
      return raw;
    } catch {
      return null;
    }
  }
  return null;
}

export function resolveMailUnsubscribeState(
  msg?: MailUnsubscribeLike | null
): MailUnsubscribeState {
  const endpoint = msg
    ? resolveOneClickUnsubscribeEndpoint(
        msg.list_unsubscribe,
        msg.list_unsubscribe_post
      )
    : null;
  return {
    endpoint,
    supported: Boolean(endpoint),
    dkimTrusted: Boolean(endpoint && msg?.dkim_status === 'pass'),
  };
}

const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const SRCSET_ATTR_RE = /\bsrcset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const CSS_URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi;

function isLocalInlineResourceUri(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return true;
  return (
    trimmed.startsWith('cid:') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('#')
  );
}

/**
 * 判断邮件 HTML 正文是否实际包含外链图片特征（如外链 <img 或 CSS url(...)）。
 * 纯内联 cid:/data: 图片不会误触外链代理按钮。
 */
export function hasExternalImageCandidateInHTML(
  html?: string | null,
  hasRemoteImagesFlag?: boolean
): boolean {
  if (hasRemoteImagesFlag) return true;
  if (!html) return false;

  const imgTags = html.match(IMG_TAG_RE);
  if (imgTags) {
    for (const tag of imgTags) {
      const srcMatch = SRC_ATTR_RE.exec(tag);
      const srcVal = srcMatch ? srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? '' : '';
      if (srcVal && !isLocalInlineResourceUri(srcVal)) {
        return true;
      }
      const srcsetMatch = SRCSET_ATTR_RE.exec(tag);
      const srcsetVal = srcsetMatch
        ? srcsetMatch[1] ?? srcsetMatch[2] ?? srcsetMatch[3] ?? ''
        : '';
      if (srcsetVal.trim()) {
        const candidates = srcsetVal
          .split(',')
          .map((part) => part.trim().split(/\s+/)[0] || '')
          .filter(Boolean);
        if (candidates.some((u) => !isLocalInlineResourceUri(u))) {
          return true;
        }
      }
    }
  }

  CSS_URL_RE.lastIndex = 0;
  let urlMatch: RegExpExecArray | null;
  while ((urlMatch = CSS_URL_RE.exec(html)) !== null) {
    const rawUrl = urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? '';
    if (rawUrl.trim() && !isLocalInlineResourceUri(rawUrl)) {
      return true;
    }
  }

  return false;
}
