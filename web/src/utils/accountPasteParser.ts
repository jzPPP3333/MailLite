/**
 * 单框粘贴账号多元组自动拆列解析器（纯函数，无 DOM/框架依赖）。
 *
 * 支持以 `----`、`|`、`\t`、`,` 或双空格分隔的 2～5 元组单行文本：
 * - 邮箱列（含 `@`）
 * - Microsoft Entra Client ID（UUID）或 Google OAuth Client ID（`.apps.googleusercontent.com`）
 * - 客户端密钥列（`GOCSPX-` 前缀等）
 * - OAuth Refresh Token（`M.` / `0.A` / `1.A` / `1//` 前缀或长度 >= 45 的令牌串）
 * - 可选代理列（`http://`、`https://`、`socks5://`、`direct`、`host:port:user:pass` 等）
 *
 * OAuth2 模式判定：存在 Client ID 列且识别到 Refresh Token 列，或存在多列凭据且
 * 带典型 OAuth 前缀的 Refresh Token；否则 2 列判定为「邮箱 + 密码/授权码」。
 */

export type PastedTupleAuthType = 'password' | 'oauth2';
export type PastedTupleProxyMode = 'auto_proxy' | 'direct' | 'custom';
export type PastedTupleOAuthProvider = 'outlook' | 'google';

export interface ParsedPastedAccountTuple {
  email: string;
  authType: PastedTupleAuthType;
  password?: string;
  oauthClientId?: string;
  oauthRefreshToken?: string;
  oauthClientSecret?: string;
  oauthProvider?: PastedTupleOAuthProvider;
  proxyMode?: PastedTupleProxyMode;
  customProxy?: string;
  columns: string[];
}

const RE_MICROSOFT_CLIENT_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RE_GOOGLE_CLIENT_ID = /^[^\s@]+\.apps\.googleusercontent\.com$/i;
const RE_GOCSPX_SECRET = /^GOCSPX-[A-Za-z0-9._-]+$/;
const RE_REFRESH_PREFIX = /^(?:M\.|0\.A|1\.A|1\/\/)/;
const RE_REFRESH_STRONG_PREFIX = /^(?:M\.|0\.A|1\.A|1\/\/)/;
const RE_PROXY_URL = /^(?:https?|socks5h?|socks4a?):\/\/\S+$/i;
const RE_HOST_PORT_USER_PASS =
  /^[^\s:@/]+:\d{1,5}:[^\s:@/]+:[^\s:@/]+$/;
const RE_USER_PASS_HOST_PORT =
  /^[^\s:@/]+:[^\s:@/]+@[^\s:@/]+:\d{1,5}$/;
const RE_SIMPLE_HOST_PORT = /^[^\s:@/]+:\d{1,5}$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function splitTupleColumns(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let parts: string[];
  if (trimmed.includes('----')) {
    parts = trimmed.split(/----+/);
  } else if (trimmed.includes('\t')) {
    parts = trimmed.split(/\t+/);
  } else if (trimmed.includes('|')) {
    parts = trimmed.split(/\|+/);
  } else if (trimmed.includes(',')) {
    parts = trimmed.split(/,+/);
  } else if (/\s{2,}/.test(trimmed)) {
    parts = trimmed.split(/\s{2,}/);
  } else {
    return [];
  }
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function isEmailColumn(col: string): boolean {
  if (!col.includes('@') || col.includes('://')) return false;
  return RE_EMAIL.test(col);
}

function isProxyColumn(col: string): boolean {
  const lower = col.trim().toLowerCase();
  if (!lower) return false;
  if (lower === 'direct' || lower === 'auto' || lower === 'auto_proxy') {
    return true;
  }
  if (RE_PROXY_URL.test(col)) return true;
  return (
    RE_HOST_PORT_USER_PASS.test(col) ||
    RE_USER_PASS_HOST_PORT.test(col) ||
    RE_SIMPLE_HOST_PORT.test(col)
  );
}

function parseProxyColumn(col: string): {
  proxyMode: PastedTupleProxyMode;
  customProxy?: string;
} | null {
  if (!isProxyColumn(col)) return null;
  const lower = col.trim().toLowerCase();
  if (lower === 'direct') {
    return { proxyMode: 'direct' };
  }
  if (lower === 'auto' || lower === 'auto_proxy') {
    return { proxyMode: 'auto_proxy' };
  }
  // 兼容前端 customProxy 输入：URL、host:port:user:pass、user:pass@host:port、host:port
  const normalized =
    RE_SIMPLE_HOST_PORT.test(col) && !RE_PROXY_URL.test(col)
      ? `http://${col}`
      : col;
  return { proxyMode: 'custom', customProxy: normalized };
}

function isMicrosoftClientId(col: string): boolean {
  return RE_MICROSOFT_CLIENT_ID.test(col.trim());
}

function isGoogleClientId(col: string): boolean {
  return RE_GOOGLE_CLIENT_ID.test(col.trim());
}

function isClientIdColumn(col: string): boolean {
  return isMicrosoftClientId(col) || isGoogleClientId(col);
}

function isClientSecretColumn(col: string): boolean {
  const t = col.trim();
  if (RE_GOCSPX_SECRET.test(t)) return true;
  // 微软 Web 应用客户端密钥常见形态：长随机串且含 `~`（排除 Refresh Token 与 UUID/ClientID）
  if (
    t.length >= 20 &&
    /^[A-Za-z0-9._~-]+$/.test(t) &&
    t.includes('~') &&
    !isClientIdColumn(t) &&
    !RE_REFRESH_PREFIX.test(t)
  ) {
    return true;
  }
  return false;
}

function isRefreshTokenColumn(col: string): boolean {
  const t = col.trim();
  if (!t) return false;
  if (/\s/.test(t)) return false;
  if (t.includes('@') || t.includes('://')) return false;
  if (isClientIdColumn(t) || isClientSecretColumn(t)) return false;
  if (RE_REFRESH_PREFIX.test(t)) {
    return t.length >= 8;
  }
  if (t.includes('/')) return false;
  return t.length >= 45;
}

/**
 * 解析单行粘贴的 2～5 元组；无法识别为有效账号元组时返回 null。
 */
export function parsePastedAccountTuple(
  raw: string
): ParsedPastedAccountTuple | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed)) return null;

  const cols = splitTupleColumns(trimmed);
  if (cols.length < 2 || cols.length > 5) return null;

  const emailIdx = cols.findIndex((c) => isEmailColumn(c));
  if (emailIdx < 0) return null;
  const email = cols[emailIdx].trim();

  const rest = cols.filter((_, i) => i !== emailIdx);
  let proxy: { proxyMode: PastedTupleProxyMode; customProxy?: string } | null =
    null;
  const credCols: string[] = [];
  for (const col of rest) {
    if (!proxy && isProxyColumn(col)) {
      proxy = parseProxyColumn(col);
      continue;
    }
    credCols.push(col.trim());
  }
  if (credCols.length === 0) return null;

  let clientIdCol = '';
  let google = false;
  for (const col of credCols) {
    if (isMicrosoftClientId(col)) {
      clientIdCol = col;
      google = false;
      break;
    }
    if (isGoogleClientId(col)) {
      clientIdCol = col;
      google = true;
      break;
    }
  }

  let secretCol = '';
  for (const col of credCols) {
    if (col === clientIdCol) continue;
    if (isClientSecretColumn(col)) {
      secretCol = col;
      break;
    }
  }

  let refreshCol = '';
  for (const col of credCols) {
    if (col === clientIdCol || col === secretCol) continue;
    if (isRefreshTokenColumn(col)) {
      if (!refreshCol) {
        refreshCol = col;
      } else {
        // 优先选择典型 OAuth 前缀或更长的令牌串
        const prevPrefix = RE_REFRESH_STRONG_PREFIX.test(refreshCol);
        const curPrefix = RE_REFRESH_STRONG_PREFIX.test(col);
        if ((curPrefix && !prevPrefix) || col.length > refreshCol.length) {
          refreshCol = col;
        }
      }
    }
  }

  const leftovers = credCols.filter(
    (c) => c !== clientIdCol && c !== secretCol && c !== refreshCol
  );

  const hasClientId = Boolean(clientIdCol);
  const strongStandaloneRefresh =
    !hasClientId &&
    Boolean(refreshCol) &&
    RE_REFRESH_STRONG_PREFIX.test(refreshCol) &&
    credCols.length >= 2 &&
    credCols.some((c) => c !== refreshCol);
  const isOAuth2 = (hasClientId && Boolean(refreshCol)) || strongStandaloneRefresh;

  if (isOAuth2) {
    // 即使元组省略了 Client ID（如 Google 3 元组：邮箱 + Refresh Token + GOCSPX- 密钥，或 1// 前缀令牌），
    // 也要依据凭据特征判定服务商，避免把 Google 凭据误判成 outlook。
    const looksGoogle =
      google ||
      (Boolean(secretCol) && RE_GOCSPX_SECRET.test(secretCol.trim())) ||
      (Boolean(refreshCol) && /^1\/\//.test(refreshCol.trim()));
    const result: ParsedPastedAccountTuple = {
      email,
      authType: 'oauth2',
      oauthProvider: looksGoogle ? 'google' : 'outlook',
      columns: cols,
    };
    if (clientIdCol) {
      result.oauthClientId = clientIdCol;
    }
    if (refreshCol) result.oauthRefreshToken = refreshCol;
    if (secretCol) result.oauthClientSecret = secretCol;
    if (leftovers.length > 0) result.password = leftovers[0];
    if (proxy) {
      result.proxyMode = proxy.proxyMode;
      if (proxy.customProxy) result.customProxy = proxy.customProxy;
    }
    return result;
  }

  // 非 OAuth2：按「邮箱 + 密码/授权码（+ 可选代理）」处理。
  // clientId / secret 列在无 Refresh Token 时无效，优先取剩余凭据列；2 列场景取第 2 列。
  let password = leftovers[0] || refreshCol || secretCol || '';
  if (!password) {
    // 仅剩 Client ID 列等无法构成有效密码
    return null;
  }
  const result: ParsedPastedAccountTuple = {
    email,
    authType: 'password',
    password,
    columns: cols,
  };
  if (proxy) {
    result.proxyMode = proxy.proxyMode;
    if (proxy.customProxy) result.customProxy = proxy.customProxy;
  }
  return result;
}