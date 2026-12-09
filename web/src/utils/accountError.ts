export type AccountErrorKind = 'auth' | 'proxy' | 'network';

export interface ParsedAccountError {
  kind: AccountErrorKind;
  /** 核心可读排障说明（已剥离尾部熔断提示与括号内底层协议原文） */
  summary: string;
  /** 提取出的底层 IMAP / 网络协议原始报错（可折叠或等宽展示） */
  rawDetail: string;
  /** 是否已触发后台鉴权熔断（暂停自动重试防锁号） */
  authFused: boolean;
  /** 是否命中邮局停用基本认证（Basic Auth / 应用密码不可用，强制 OAuth2） */
  basicAuthDisabled: boolean;
  /** 是否属于 OAuth2 令牌失效/过期/被撤销或应用配置不匹配需重新授权 */
  oauthReauthNeeded?: boolean;
  /** 是否属于 OAuth2 Client ID / Tenant / Redirect URI 应用凭据配置不匹配（应自动展开应用配置区） */
  oauthClientConfigMismatch?: boolean;
  /** 是否属于微软/邮局端关闭了 IMAP 访问或邮箱尚未初始化（如 User is authenticated but not connected） */
  imapDisabledOnProvider?: boolean;
}

const FUSED_MARKER_RE = /\s*【已触发鉴权熔断[^】]*】\s*$/;

/**
 * 将后端记录的账号 last_error 拆解为结构化的错误类型、核心人类可读原因与底层原始报错，
 * 避免长串文本在侧边栏被截断后看不清失败原因，并驱动精准的「重新认证 / 代理修复」引导。
 */
export function parseAccountConnectionError(lastError?: string | null): ParsedAccountError {
  const raw = (lastError || '').trim();
  if (!raw) {
    return {
      kind: 'network',
      summary: '',
      rawDetail: '',
      authFused: false,
      basicAuthDisabled: false,
      oauthReauthNeeded: false,
      oauthClientConfigMismatch: false,
      imapDisabledOnProvider: false,
    };
  }

  const authFused = FUSED_MARKER_RE.test(raw);
  let cleaned = raw.replace(FUSED_MARKER_RE, '').trim();
  let rawDetail = '';

  // 提取末尾全角括号包裹的底层原始协议报错，例如：
  // Gmail 认证失败：请确认...（LOGIN failed: [AUTHENTICATIONFAILED] Invalid credentials (Failure)）
  // 或 网易安全拦截...（原始信息: ...）
  if (cleaned.endsWith('）')) {
    let depth = 0;
    let openIdx = -1;
    for (let i = cleaned.length - 1; i >= 0; i--) {
      const ch = cleaned[i];
      if (ch === '）') {
        depth++;
      } else if (ch === '（') {
        depth--;
        if (depth === 0) {
          openIdx = i;
          break;
        }
      }
    }
    if (openIdx > 6) {
      const candidate = cleaned.slice(openIdx + 1, -1).trim();
      // 仅当括号内确实像底层英文报错或显式标注了“原始信息”时才拆出，避免误拆普通中文括号说明
      if (
        /^原始信息[:：]/.test(candidate) ||
        /[a-zA-Z]{3,}/.test(candidate)
      ) {
        rawDetail = candidate.replace(/^原始信息[:：]\s*/, '').trim();
        cleaned = cleaned.slice(0, openIdx).trim();
      }
    }
  }

  const lower = raw.toLowerCase();
  const basicAuthDisabled =
    lower.includes('basic authentication is disabled') ||
    lower.includes('basic auth is disabled') ||
    lower.includes('basicauthdisabled') ||
    lower.includes('smtpclientauthentication is disabled') ||
    lower.includes('modern authentication is required') ||
    lower.includes('requires modern authentication') ||
    lower.includes('must use modern authentication') ||
    lower.includes('modern authentication required') ||
    raw.includes('已停用基本认证') ||
    raw.includes('应用密码不可用');

  const oauthClientConfigMismatch =
    lower.includes('missing_client_id') ||
    lower.includes('unauthorized_client') ||
    lower.includes('invalid_client') ||
    lower.includes('aadsts700016') ||
    lower.includes('aadsts7000218') ||
    lower.includes('aadsts50011') ||
    lower.includes('aadsts50020') ||
    raw.includes('OAuth2 缺少') ||
    raw.includes('客户端应用不匹配');

  const oauthReauthNeeded =
    oauthClientConfigMismatch ||
    lower.includes('oauth_reauth_required') ||
    lower.includes('invalid_grant') ||
    lower.includes('interaction_required') ||
    lower.includes('consent_required') ||
    lower.includes('aadsts70008') ||
    lower.includes('aadsts65001') ||
    lower.includes('aadsts50076') ||
    lower.includes('aadsts50079') ||
    lower.includes('aadsts50173') ||
    lower.includes('aadsts70000') ||
    lower.includes('aadsts53003') ||
    raw.includes('OAuth2 授权已过期') ||
    raw.includes('Refresh Token 已失效');

  const imapDisabledOnProvider =
    lower.includes('user is authenticated but not connected') ||
    raw.includes('允许设备和应用使用 IMAP') ||
    raw.includes('拒绝连接邮箱');

  let kind: AccountErrorKind = 'network';
  if (
    basicAuthDisabled ||
    oauthReauthNeeded ||
    imapDisabledOnProvider ||
    authFused ||
    raw.includes('认证失败') ||
    raw.includes('安全拦截') ||
    raw.includes('授权码') ||
    raw.includes('应用专用密码') ||
    lower.includes('authenticationfailed') ||
    lower.includes('invalid credentials') ||
    lower.includes('application-specific password') ||
    lower.includes('unsafe login') ||
    lower.includes('imap service is closed') ||
    lower.includes('using authorized code') ||
    lower.includes('username and password not accepted') ||
    lower.includes('login fail') ||
    lower.includes('auth fail') ||
    lower.includes('authenticate fail')
  ) {
    kind = 'auth';
  } else if (
    raw.includes('代理') ||
    (raw.includes('直连') && (raw.includes('超时') || raw.includes('被网络中断'))) ||
    lower.includes('proxy') ||
    lower.includes('socks5') ||
    (lower.includes('connection refused') &&
      (lower.includes('127.0.0.1') || lower.includes('localhost')))
  ) {
    kind = 'proxy';
  }

  return {
    kind,
    summary: cleaned || raw,
    rawDetail,
    authFused,
    basicAuthDisabled,
    oauthReauthNeeded,
    oauthClientConfigMismatch,
    imapDisabledOnProvider,
  };
}

/**
 * 在英文界面 (isEn=true) 下为后端生成的常见中文排障摘要提供地道英文翻译（底层协议原文仍由 rawDetail 原样展示）。
 */
export function localizeParsedErrorSummary(
  parsed: ParsedAccountError | null,
  isEn: boolean
): string {
  if (!parsed) return '';
  if (!isEn || !/[\u4e00-\u9fff]/.test(parsed.summary)) {
    return parsed.summary;
  }
  const s = parsed.summary;
  if (parsed.imapDisabledOnProvider) {
    return 'Microsoft OAuth2 sign-in succeeded, but Microsoft rejected the IMAP mailbox session. Open Outlook on the web → Settings → Mail → Forwarding and IMAP, enable "Let devices and apps use IMAP", save, and initialize inbox if this is a brand-new account.';
  }
  if (parsed.basicAuthDisabled) {
    return 'Basic Authentication (app passwords) is disabled by this mail server. Please switch to Microsoft OAuth2 (XOAUTH2) sign-in or import a Refresh Token.';
  }
  if (parsed.oauthClientConfigMismatch) {
    return 'Microsoft OAuth2 Client ID / Tenant configuration mismatch. Verify that the Client ID matches the application that issued this Refresh Token, or sign in directly via Browser / Device Code.';
  }
  if (parsed.oauthReauthNeeded) {
    return 'Microsoft OAuth2 authorization has expired or was revoked. Re-authenticate via Browser / Device Code or update your Refresh Token.';
  }
  if (s.includes('网易安全拦截')) {
    return 'NetEase security block (Unsafe Login): enable IMAP/SMTP in NetEase Webmail settings and use a Client Authorization Password instead of your login password.';
  }
  if (s.includes('Gmail 认证失败')) {
    return 'Gmail authentication failed: enable 2-Step Verification on your Google Account and enter a 16-character App Password instead of your regular password.';
  }
  if (s.includes('QQ 邮箱尚未开启 IMAP') || s.includes('QQ / 腾讯邮箱认证失败')) {
    return 'QQ Mail authentication failed: enable POP3/IMAP service in QQ Mail Security Settings and enter your 16-character authorization code.';
  }
  if (s.includes('iCloud 邮箱认证失败')) {
    return 'iCloud Mail authentication failed: generate an App-Specific Password (xxxx-xxxx-xxxx-xxxx) at account.apple.com → Sign-In and Security.';
  }
  if (s.includes('Yahoo! JAPAN')) {
    return 'Yahoo! JAPAN Mail authentication failed: ensure IMAP/POP access is enabled in your Yahoo! JAPAN Mail settings.';
  }
  if (s.includes('Yahoo / AOL')) {
    return 'Yahoo / AOL authentication failed: generate an App Password in Account Security settings instead of using your regular password.';
  }
  if (s.includes('Outlook / Microsoft 认证失败')) {
    return 'Outlook / Microsoft authentication failed: personal Outlook/Hotmail/Live accounts require Microsoft OAuth2 (XOAUTH2) with IMAP enabled in web settings; ensure the email matches your primary login alias.';
  }
  if (s.includes('无法解析邮件服务器域名')) {
    return 'Cannot resolve IMAP server hostname: verify the email domain spelling, or expand Advanced Options to enter your hosting provider’s official IMAP host (e.g. Google Workspace, Microsoft 365, Tencent/Alibaba Enterprise Mail).';
  }
  if (s.includes('端口加密协议不匹配') || s.includes('TLS 握手协议异常')) {
    return 'TLS / port protocol mismatch: the server returned plaintext instead of SSL/TLS. Use port 143 (or 1143 for Proton Bridge) for STARTTLS, or port 993 for implicit SSL/TLS.';
  }
  if (s.includes('TLS 证书校验失败')) {
    return 'Server TLS certificate verification failed: for custom domain mailboxes hosted on third-party providers, enter the provider’s official IMAP hostname under Advanced Options.';
  }
  if (s.includes('无法连接到本地代理')) {
    return 'Cannot connect to local proxy (connection refused): confirm your proxy client is running and the port matches.';
  }
  if (s.includes('直连') && (s.includes('超时') || s.includes('被网络中断'))) {
    return 'Direct connection to overseas mail server timed out or was reset: open Settings to detect and configure a local proxy.';
  }
  if (s.includes('通过代理') && s.includes('超时')) {
    return 'Connection via proxy timed out: check that your proxy node is active and allows TCP port 993.';
  }
  if (s.includes('认证失败')) {
    return 'Mailbox authentication failed: ensure IMAP access is enabled in webmail settings and use an App Password / Client Auth Code instead of your login password.';
  }
  return s;
}
