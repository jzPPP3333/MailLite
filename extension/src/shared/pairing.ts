/**
 * 配对串解析、回环安全校验、白名单目标池派生与 Magic Link 安全评估。
 * 安全硬红线：任何情况下只允许回环主机（127.0.0.1 / localhost / [::1]）与 http: 协议，
 * 防止钓鱼配对串把 Bot Token 外发到第三方服务器。
 */
import type { DerivedTargetPool } from './types.ts';

const TOKEN_RE = /^mhb_[A-Za-z0-9_-]+$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
export const DEFAULT_BASE_URL = 'http://127.0.0.1:18888';

export interface ParsedPairing {
  baseUrl: string;
  botToken: string;
}

export interface MagicLinkSafety {
  allowed: boolean;
  sameSite: boolean;
  targetHost: string;
  reason?: string;
}

/** 判断裸主机名（不含端口）是否为允许的回环地址 */
export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTS.has(host.trim().toLowerCase());
}

/** 校验完整 URL 是否为合法的 http 回环地址（无凭据、无查询串） */
export function isLoopbackHttpUrl(raw: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:') return false;
  if (u.username || u.password) return false;
  if (u.search) return false;
  if (u.pathname && u.pathname !== '/') return false;
  return isLoopbackHost(u.hostname);
}

/**
 * 解析扩展配对串：
 * - mlbot://127.0.0.1:18888#mhb_xxx
 * - mlbot://localhost:18888#mhb_xxx
 * - mlbot://http://127.0.0.1:18888#mhb_xxx
 * - 裸 mhb_xxx（baseUrl 返回空串，由调用方沿用默认回环地址）
 * 任何公网远程域名 / https / 非 http 协议一律返回 null。
 */
export function parsePairingString(raw: string): ParsedPairing | null {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  // 裸令牌
  if (TOKEN_RE.test(trimmed)) {
    return { baseUrl: '', botToken: trimmed };
  }

  let rest: string;
  if (/^mlbot:\/\//i.test(trimmed)) {
    rest = trimmed.slice('mlbot://'.length);
  } else if (/^http:\/\//i.test(trimmed)) {
    // 兼容直接粘贴 http 回环地址 + #令牌
    rest = trimmed;
  } else {
    // https://、javascript:、公网链接等一律拒绝
    return null;
  }

  const hashIdx = rest.indexOf('#');
  if (hashIdx < 0) return null;
  const beforeHash = rest.slice(0, hashIdx).trim();
  const token = rest.slice(hashIdx + 1).trim();
  if (!beforeHash || !TOKEN_RE.test(token)) return null;

  let httpUrl: string;
  if (/^http:\/\//i.test(beforeHash)) {
    httpUrl = beforeHash;
  } else if (/^https:\/\//i.test(beforeHash)) {
    return null;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(beforeHash)) {
    // 仅放行 localhost:port 这种 host:port 形态；其它 scheme 一律拒绝
    if (!/^localhost(?::\d+)?$/i.test(beforeHash)) return null;
    httpUrl = `http://${beforeHash}`;
  } else {
    httpUrl = `http://${beforeHash}`;
  }

  let u: URL;
  try {
    u = new URL(httpUrl);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  if (u.search) return null;
  if (u.pathname && u.pathname !== '/') return null;
  const host = u.hostname.toLowerCase();
  if (!isLoopbackHost(host)) return null;
  if (u.port) {
    const portNum = Number(u.port);
    if (!Number.isInteger(portNum) || portNum <= 0 || portNum > 65535) return null;
  }
  const port = u.port || '18888';
  return { baseUrl: `http://${host}:${port}`, botToken: token };
}

/** 将 getMe().allowed_targets 解析为脱敏目标池 */
export function deriveTargetPool(allowedTargets: string): DerivedTargetPool {
  const catchAll: string[] = [];
  const primaries: string[] = [];
  let allowAll = false;
  const raw = (allowedTargets || '').trim();
  if (!raw) {
    return { catchAllDomains: [], primaryEmails: [], allowAll: true };
  }
  const parts = raw.split(/[,\s]+/);
  for (const part of parts) {
    const item = part.trim();
    if (!item) continue;
    if (item === '*') {
      allowAll = true;
      continue;
    }
    if (item.startsWith('*@')) {
      const domain = item.slice(2).trim().toLowerCase();
      if (domain && !domain.includes('*') && !catchAll.includes(domain)) {
        catchAll.push(domain);
      }
      continue;
    }
    if (item.includes('@') && !item.includes('*')) {
      if (!primaries.includes(item)) primaries.push(item);
    }
  }
  return { catchAllDomains: catchAll, primaryEmails: primaries, allowAll };
}

// 常见的二级公共后缀（粗略 eTLD+1 判断已足够覆盖主流站点）
const TWO_LEVEL_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
  'co.jp', 'ne.jp', 'or.jp', 'ac.jp', 'go.jp',
  'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.au', 'net.au', 'org.au', 'edu.au',
  'com.br', 'com.tw', 'com.hk', 'com.sg', 'com.my',
  'co.kr', 'co.in', 'co.nz', 'co.za', 'com.mx',
]);

function stripHostPort(host: string): string {
  let h = (host || '').trim().toLowerCase();
  // URL.hostname 对 IPv6 会带方括号；手填 host 可能带端口
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    return end > 0 ? h.slice(0, end + 1) : h;
  }
  const colon = h.indexOf(':');
  if (colon >= 0 && h.indexOf(':', colon + 1) < 0) {
    h = h.slice(0, colon);
  }
  return h.replace(/\.$/, '');
}

function isIpHost(host: string): boolean {
  if (host.startsWith('[') && host.endsWith(']')) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

function registrableDomain(host: string): string {
  const h = stripHostPort(host).replace(/\.$/, '');
  if (!h || isIpHost(h) || !h.includes('.')) return h;
  const labels = h.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  if (TWO_LEVEL_SUFFIXES.has(lastTwo)) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

/**
 * 评估验证链接安全性：仅允许 http/https；并粗略比较 eTLD+1 得到 sameSite，
 * 供悬浮胶囊显示「同源站点」或「跨站确认链接，请核对域名」。
 */
export function evaluateMagicLinkSafety(verifyUrl: string, currentPageHost: string): MagicLinkSafety {
  const raw = (verifyUrl || '').trim();
  if (!raw) {
    return { allowed: false, sameSite: false, targetHost: '', reason: 'empty_url' };
  }
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { allowed: false, sameSite: false, targetHost: '', reason: 'invalid_url' };
  }
  const protocol = u.protocol.toLowerCase();
  const targetHost = u.hostname.toLowerCase();
  if (protocol !== 'https:' && protocol !== 'http:') {
    return { allowed: false, sameSite: false, targetHost, reason: 'unsupported_protocol' };
  }
  if (!targetHost) {
    return { allowed: false, sameSite: false, targetHost, reason: 'missing_host' };
  }
  const current = stripHostPort(currentPageHost);
  let sameSite = false;
  if (current) {
    if (isIpHost(stripHostPort(targetHost)) || isIpHost(current)) {
      sameSite = stripHostPort(targetHost) === current;
    } else {
      const a = registrableDomain(targetHost);
      const b = registrableDomain(current);
      sameSite = Boolean(a) && a === b;
    }
  }
  return { allowed: true, sameSite, targetHost };
}