import type { AccountShare } from '../api/client.ts';

export type ShareStatus = 'active' | 'expired' | 'revoked';

/** 拼出临时分享 URL（服务端只返回 `/s#<token>`，明文令牌仅出现一次） */
export function buildShareLink(origin: string, sharePathOrToken: string): string {
  const trimmed = (sharePathOrToken || '').trim();
  const path = trimmed.startsWith('/s#') ? trimmed : `/s#${trimmed}`;
  const base = (origin || '').replace(/\/+$/, '');
  return `${base}${path}`;
}

/** 计算分享实际状态（优先信任明确状态字段，否则根据 revoked_at / expires_at 派生） */
export function resolveShareStatus(
  share: Pick<AccountShare, 'status' | 'revoked_at' | 'expires_at'>,
  now: number = Date.now()
): ShareStatus {
  if (share.revoked_at || share.status === 'revoked') return 'revoked';
  const expires = new Date(share.expires_at).getTime();
  if (share.status === 'expired' || (Number.isFinite(expires) && expires <= now)) {
    return 'expired';
  }
  return 'active';
}

/** 复制分享链接（writer 可注入，便于单测验证调用参数） */
export async function copyShareLink(
  url: string,
  writer: (text: string) => Promise<boolean>
): Promise<boolean> {
  try {
    return await writer(url);
  } catch {
    return false;
  }
}

/** 吊销成功后的不可变状态更新 */
export function applyShareRevoked(
  shares: AccountShare[],
  id: number,
  revokedAt: number = Date.now()
): AccountShare[] {
  const iso = new Date(revokedAt).toISOString();
  return shares.map((item) =>
    item.id === id
      ? { ...item, status: 'revoked', revoked_at: item.revoked_at || iso }
      : item
  );
}
