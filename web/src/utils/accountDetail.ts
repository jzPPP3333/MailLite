import type { Account } from '../api/client';
import { isPublicCompatOutlookClientId } from './outlookOAuthState.ts';

export type AccountStatusTone = 'emerald' | 'blue' | 'rose' | 'slate';

export interface AccountStatusBadgeInfo {
  label: string;
  tone: AccountStatusTone;
}

export interface AccountAuthSummary {
  title: string;
  detail: string;
}

const REDACTED_PROXY_PLACEHOLDER = '[redacted proxy]';

function isValidProxyPort(portStr: string): boolean {
  if (!/^\d{1,5}$/.test(portStr)) return false;
  const port = Number(portStr);
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function extractSafeHostPort(authority: string): string | null {
  const hostPart = authority.split(/[/?#]/, 1)[0].trim();
  if (!hostPart) return null;

  if (hostPart.startsWith('[')) {
    const match = hostPart.match(/^(\[[0-9a-fA-F:]+\])(?::(\d{1,5}))?$/);
    if (!match) return null;
    if (match[2] !== undefined && !isValidProxyPort(match[2])) return null;
    return match[2] !== undefined ? `${match[1]}:${match[2]}` : match[1];
  }

  // 非 IPv6 禁止多个冒号，防止把残留凭据片段原样返回
  const colonCount = (hostPart.match(/:/g) || []).length;
  if (colonCount > 1) return null;

  const [host, port] = hostPart.split(':');
  if (!host || !/^[A-Za-z0-9.-]+$/.test(host)) return null;
  if (port !== undefined && !isValidProxyPort(port)) return null;
  return port !== undefined ? `${host}:${port}` : host;
}

/**
 * 脱敏展示代理端点（fail-closed）：隐藏凭据（user:pass@ 或 [scheme]ip:port:user:pass），仅保留协议与主机端口。
 */
export function maskProxyEndpoint(raw?: string): string {
  const s = (raw || '').trim();
  if (!s) return '';

  const schemeMatch = s.match(/^([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)(.*)$/);
  const scheme = schemeMatch ? schemeMatch[1] : '';
  const rest = schemeMatch ? schemeMatch[2] : s;

  // 兼容带可选协议前缀及密码含冒号的静态代理四段+导出格式 [scheme]host:port:user:pass...
  if (!rest.includes('@') && !rest.startsWith('[')) {
    const cleanedRest = rest.replace(/\/+$/, '');
    const parts = cleanedRest.split(':');
    if (
      parts.length >= 4 &&
      parts[0] &&
      /^[A-Za-z0-9.-]+$/.test(parts[0]) &&
      isValidProxyPort(parts[1])
    ) {
      return `${scheme}${parts[0]}:${parts[1]}`;
    }
  }

  try {
    const withScheme = scheme ? s : `http://${s}`;
    const u = new URL(withScheme);
    // 密码中若含斜杠导致 URL 解析错位（@ 落入路径/查询/锚点），转入 fail-closed 兜底剥离
    if (
      !u.host ||
      u.pathname.includes('@') ||
      u.search.includes('@') ||
      u.hash.includes('@')
    ) {
      throw new Error('ambiguous proxy url');
    }
    if (!scheme) {
      return u.host;
    }
    return `${u.protocol}//${u.host}`;
  } catch {
    const lastAt = rest.lastIndexOf('@');
    if (lastAt >= 0) {
      const stripped = rest.slice(lastAt + 1);
      const safeHostPort = extractSafeHostPort(stripped);
      if (safeHostPort) {
        return `${scheme}${safeHostPort}`;
      }
    }
    return REDACTED_PROXY_PLACEHOLDER;
  }
}

/**
 * 脱敏展示 OAuth2 Client ID（保留前 8 位与后 4 位）。
 */
export function maskOAuthClientId(raw?: string): string {
  const clean = (raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 14) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-4)}`;
}

/**
 * 生成 AccountModal 顶部的多邮箱切换列表：
 * - 单账号且无外部列表时返回空数组；
 * - 多账号时异常邮箱置顶靠前，其余保持用户自定义排序。
 */
export function buildAccountSwitcherList(accounts: Account[]): Account[] {
  if (!Array.isArray(accounts) || accounts.length <= 1) {
    return [];
  }
  const errored: Account[] = [];
  const normal: Account[] = [];
  for (const acc of accounts) {
    if (acc.status === 'error' && Boolean(acc.last_error)) {
      errored.push(acc);
    } else {
      normal.push(acc);
    }
  }
  return [...errored, ...normal];
}

export function resolveAccountStatusBadge(
  acc: Pick<Account, 'status' | 'enabled' | 'last_error'>,
  tr: (zh: string, en: string) => string
): AccountStatusBadgeInfo {
  if (!acc.enabled || acc.status === 'disabled') {
    return {
      label: tr('已停用监听', 'Paused'),
      tone: 'slate',
    };
  }
  switch (acc.status) {
    case 'listening':
      return {
        label: tr('IMAP IDLE 实时监听中', 'Live IDLE Listening'),
        tone: 'emerald',
      };
    case 'syncing':
      return {
        label: tr('正在同步邮件', 'Syncing Mail'),
        tone: 'blue',
      };
    case 'connecting':
      return {
        label: tr('正在建立连接', 'Connecting'),
        tone: 'blue',
      };
    case 'error':
      return {
        label: tr('连接异常', 'Connection Error'),
        tone: 'rose',
      };
    default:
      return {
        label: tr('空闲就绪', 'Idle Ready'),
        tone: 'slate',
      };
  }
}

export function resolveAccountAuthSummary(
  acc: Pick<
    Account,
    | 'auth_type'
    | 'has_oauth_token'
    | 'has_password'
    | 'oauth_client_id'
    | 'oauth_tenant'
    | 'oauth_expires_at'
  >,
  tr: (zh: string, en: string) => string,
  nowMs = Date.now()
): AccountAuthSummary {
  if ((acc.auth_type || '').toLowerCase() === 'oauth2') {
    const clientId = (acc.oauth_client_id || '').trim();
    const tenant = (acc.oauth_tenant || 'common').trim() || 'common';
    const appPart = !clientId
      ? tr('默认应用', 'Default App')
      : isPublicCompatOutlookClientId(clientId)
      ? tr('Thunderbird 公共兼容', 'Thunderbird Compat')
      : `Client ${maskOAuthClientId(clientId)}`;

    let tokenPart = acc.has_oauth_token
      ? tr('已授权', 'Authorized')
      : tr('未授权', 'Not Authorized');
    if (acc.has_oauth_token && acc.oauth_expires_at) {
      const ts = Date.parse(acc.oauth_expires_at);
      if (!Number.isNaN(ts)) {
        const diffMin = Math.round((ts - nowMs) / 60000);
        if (diffMin <= 0) {
          tokenPart = tr('令牌到期将自动续期', 'Auto-refreshing token');
        } else {
          tokenPart = tr(`令牌有效约 ${diffMin} 分钟`, `Token valid ~${diffMin}m`);
        }
      }
    }

    return {
      title: tr('Microsoft OAuth2', 'Microsoft OAuth2'),
      detail: `${appPart} · ${tenant} · ${tokenPart}`,
    };
  }

  return {
    title: tr('密码 / 应用授权码', 'Password / App Code'),
    detail: acc.has_password
      ? tr('凭证已本地加密保存', 'Credential encrypted locally')
      : tr('未配置密码凭证', 'No credential saved'),
  };
}

export function resolveAccountProxySummary(
  acc: Pick<Account, 'proxy_mode' | 'custom_proxy'>,
  tr: (zh: string, en: string) => string
): string {
  const mode = (acc.proxy_mode || '').toLowerCase();
  if (mode === 'direct') {
    return tr('强制直连', 'Direct');
  }
  if (mode === 'custom') {
    const masked = maskProxyEndpoint(acc.custom_proxy);
    return masked
      ? `${tr('独立代理', 'Custom')} (${masked})`
      : tr('独立代理（未填写）', 'Custom Proxy (Unset)');
  }
  return tr('自动走全局代理', 'Auto Global Proxy');
}

export function resolveAccountSyncPolicySummary(
  acc: Pick<
    Account,
    | 'initial_fetch_limit'
    | 'full_sync_done'
    | 'syncing_full'
    | 'sync_queued'
    | 'sync_synced'
    | 'sync_total'
  >,
  tr: (zh: string, en: string) => string
): string {
  if (acc.syncing_full) {
    return tr(
      `全量回填中 ${acc.sync_synced || 0}/${acc.sync_total || '?'}`,
      `Backfilling ${acc.sync_synced || 0}/${acc.sync_total || '?'}`
    );
  }
  if (acc.sync_queued) {
    return tr('排队等待全量回填', 'Queued for full backfill');
  }
  if (acc.full_sync_done) {
    return tr('历史全量回填已完成', 'Full history synced');
  }
  if (acc.initial_fetch_limit === -1) {
    return tr('全量历史同步模式', 'Full history sync');
  }
  const limit = acc.initial_fetch_limit > 0 ? acc.initial_fetch_limit : 50;
  return tr(`首次同步最新 ${limit} 封`, `Initial sync: latest ${limit}`);
}

export function formatAccountExactDateTime(
  iso?: string,
  isEn = false
): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(isEn ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}
