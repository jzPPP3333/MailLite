/**
 * 新鲜验证码排序、相对时间格式化与 Tab 级等码会话状态纯函数。
 * 零 DOM / Chrome 依赖，可在 Node 中直接单测。
 */
import type { OTPWaitHit } from './types.ts';

export interface TabRadarSnapshot {
  tabId: number;
  status: 'listening' | 'hit' | 'timeout' | 'error';
  targetAddress: string;
  siteTag: string;
  startedAt: number;
  deadlineAt: number;
  durationSec: number;
  baselineID: number;
  hit?: OTPWaitHit | null;
  errorMessage?: string;
}

function normalizeHostname(raw: string): string {
  let h = String(raw || '').trim().toLowerCase();
  if (!h) return '';
  if (h.includes('://')) {
    try {
      h = new URL(h).hostname.toLowerCase();
    } catch {
      // 保留原始字符串继续清洗
    }
  }
  const at = h.lastIndexOf('@');
  if (at >= 0) h = h.slice(at + 1);
  const slash = h.indexOf('/');
  if (slash >= 0) h = h.slice(0, slash);
  const colon = h.indexOf(':');
  if (colon >= 0 && !h.startsWith('[')) h = h.slice(0, colon);
  return h.replace(/\.$/, '');
}

function registrableDomain(host: string): string {
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  return labels.slice(-2).join('.');
}

/** 从主机名 / 邮箱域名 / 平台标识中提取可比较的站点键（注册域、二级标签等） */
function collectKeys(raw: string): Set<string> {
  const keys = new Set<string>();
  const host = normalizeHostname(raw);
  if (!host) return keys;
  keys.add(host);
  const base = registrableDomain(host);
  if (base) {
    keys.add(base);
    const parts = base.split('.');
    if (parts.length >= 2) keys.add(parts[parts.length - 2]);
  }
  return keys;
}

function hitMatchesSite(hit: OTPWaitHit, keys: Set<string>): boolean {
  if (keys.size === 0) return false;
  for (const raw of [hit.from_domain, hit.platform]) {
    const hitKeys = collectKeys(String(raw || ''));
    for (const token of hitKeys) {
      if (keys.has(token)) return true;
    }
  }
  return false;
}

/**
 * 过滤并排序新鲜验证码命中：
 * 1) 仅保留含 otp_code 或 verify_url 的记录；
 * 2) 当前站点域 / siteTag / 平台匹配优先；
 * 3) is_fresh === true 优先；
 * 4) update_id 降序；
 * 5) 截断至 limit（默认 3）。
 */
export function rankFreshOTPHits(
  items: OTPWaitHit[],
  pageHostname: string,
  siteTag?: string,
  limit?: number
): OTPWaitHit[] {
  const rawLimit = Number(limit);
  const max = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 3;
  const keys = new Set<string>();
  for (const raw of [pageHostname, siteTag || '']) {
    for (const token of collectKeys(raw)) keys.add(token);
  }
  const list = (Array.isArray(items) ? items : []).filter(
    (hit): hit is OTPWaitHit => Boolean(hit && (hit.otp_code || hit.verify_url))
  );
  const scored = list.map((hit, index) => ({
    hit,
    index,
    site: hitMatchesSite(hit, keys) ? 1 : 0,
    fresh: hit.is_fresh === true ? 1 : 0,
    id: Number(hit.update_id) || 0,
  }));
  scored.sort((a, b) => {
    if (a.site !== b.site) return b.site - a.site;
    if (a.fresh !== b.fresh) return b.fresh - a.fresh;
    if (a.id !== b.id) return b.id - a.id;
    return a.index - b.index;
  });
  return scored.slice(0, max).map((entry) => entry.hit);
}

/** 将 ISO 时间格式化为「刚刚 / 15s前 / 2m前 / 3h前 / 1d前」 */
export function formatRelativeAge(isoTime: string, nowMs: number = Date.now()): string {
  const ts = Date.parse(String(isoTime || ''));
  if (!Number.isFinite(ts)) return '';
  const diff = nowMs - ts;
  if (!Number.isFinite(diff) || diff <= 0) return '刚刚';
  const sec = Math.floor(diff / 1000);
  if (sec < 5) return '刚刚';
  if (sec < 60) return `${sec}s前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour}h前`;
  return `${Math.floor(hour / 24)}d前`;
}

/** Tab 级等码会话是否仍在有效等待期内（跨页续接超时边界） */
export function isRadarSessionActive(
  snap: TabRadarSnapshot | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!snap) return false;
  if (snap.status !== 'listening') return false;
  const deadline = Number(snap.deadlineAt);
  if (!Number.isFinite(deadline) || deadline <= 0) return false;
  return nowMs < deadline;
}