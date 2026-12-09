import {
  localizeParsedErrorSummary,
  parseAccountConnectionError,
} from '../src/utils/accountError.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 原始英文 Basic Auth 禁用报错（如旧版本后端直出或底层协议原文）
{
  const parsed = parseAccountConnectionError(
    'imap: NO Basic authentication is disabled.'
  );
  assert(parsed.kind === 'auth', 'raw basic auth disabled should be auth kind');
  assert(
    parsed.basicAuthDisabled === true,
    'raw basic auth disabled should flag basicAuthDisabled=true'
  );
  assert(
    parsed.summary === 'imap: NO Basic authentication is disabled.',
    'raw message should stay intact in summary'
  );
}

// 2. 后端 HumanizeError + 熔断后缀完整格式
{
  const parsed = parseAccountConnectionError(
    'Outlook / Microsoft 邮箱已停用基本认证（应用密码不可用）：微软已对个人 Outlook / Hotmail 邮箱强制要求 OAuth2（原始信息: imap: NO Basic authentication is disabled.） 【已触发鉴权熔断：暂停后台自动重试防锁号，修改密码或手动点刷新后恢复】'
  );
  assert(parsed.kind === 'auth', 'humanized outlook error should be auth kind');
  assert(parsed.authFused === true, 'should detect authFused marker');
  assert(
    parsed.basicAuthDisabled === true,
    'should flag basicAuthDisabled=true for humanized outlook message'
  );
  assert(
    parsed.rawDetail === 'imap: NO Basic authentication is disabled.',
    `unexpected rawDetail: ${parsed.rawDetail}`
  );
  assert(
    !parsed.summary.includes('已触发鉴权熔断') &&
      !parsed.summary.includes('Basic authentication is disabled'),
    `summary should strip fused suffix and raw detail: ${parsed.summary}`
  );
}

// 3. 普通认证失败不应误判为 basicAuthDisabled
{
  const parsed = parseAccountConnectionError(
    'Gmail 认证失败：请确认账号已开启两步验证，并填写 16 位「应用专用密码」而非普通登录密码（LOGIN failed: [AUTHENTICATIONFAILED] Invalid credentials）'
  );
  assert(parsed.kind === 'auth', 'gmail invalid credentials should be auth');
  assert(
    parsed.basicAuthDisabled === false,
    'gmail invalid credentials must not set basicAuthDisabled'
  );
  assert(
    parsed.rawDetail ===
      'LOGIN failed: [AUTHENTICATIONFAILED] Invalid credentials',
    `unexpected gmail rawDetail: ${parsed.rawDetail}`
  );
}

// 4. 代理/超时错误分类回归
{
  const parsed = parseAccountConnectionError(
    '直连 imap.gmail.com 超时：请点击左上角「设置」一键检测并配置本地代理端口'
  );
  assert(parsed.kind === 'proxy', 'direct gmail timeout should be proxy kind');
  assert(
    parsed.basicAuthDisabled === false,
    'proxy timeout must not set basicAuthDisabled'
  );
  assert(
    parsed.oauthReauthNeeded === false,
    'proxy timeout must not set oauthReauthNeeded'
  );
}

// 5. Outlook OAuth2 令牌过期 / 撤销识别回归
{
  const parsed = parseAccountConnectionError(
    'Outlook OAuth2 授权已过期或被撤销，请点击账号「重新授权」（原始信息: invalid_grant: AADSTS70008: The provided authorization code or refresh token has expired）'
  );
  assert(parsed.kind === 'auth', 'oauth invalid_grant should be auth kind');
  assert(
    parsed.oauthReauthNeeded === true,
    'oauth invalid_grant should flag oauthReauthNeeded=true'
  );
  assert(
    parsed.basicAuthDisabled === false,
    'oauth expired error should not set basicAuthDisabled'
  );
}

{
  const parsed = parseAccountConnectionError(
    'Microsoft 要求该客户端配置有效的 Client Secret 或允许公共客户端流（AADSTS7000218）'
  );
  assert(parsed.kind === 'auth', 'AADSTS7000218 should be auth kind');
  assert(
    parsed.oauthReauthNeeded === true,
    'AADSTS7000218 should flag oauthReauthNeeded=true'
  );
}

// 6. basicAuthDisabled 判定收紧回归：明确拒绝短语命中，普通密码错提示不误判
{
  const required = parseAccountConnectionError(
    'imap: NO LOGIN failed: Modern authentication is required for this mailbox.'
  );
  assert(required.kind === 'auth', 'modern auth required should be auth kind');
  assert(
    required.basicAuthDisabled === true,
    'modern authentication is required should set basicAuthDisabled=true'
  );

  const requiresPhrase = parseAccountConnectionError(
    '535 5.7.139 Authentication unsuccessful, tenant requires modern authentication.'
  );
  assert(
    requiresPhrase.basicAuthDisabled === true,
    'requires modern authentication should set basicAuthDisabled=true'
  );

  const genericMention = parseAccountConnectionError(
    'LOGIN failed: Invalid credentials. Learn more about modern authentication at https://example.com'
  );
  assert(genericMention.kind === 'auth', 'invalid credentials should stay auth kind');
  assert(
    genericMention.basicAuthDisabled === false,
    'generic mention of modern authentication must not set basicAuthDisabled'
  );

  const zhWrongPasswordHint = parseAccountConnectionError(
    '邮箱认证失败：请确认密码正确或检查是否手动停用应用密码后重新生成（LOGIN failed: Invalid credentials）'
  );
  assert(
    zhWrongPasswordHint.kind === 'auth',
    'wrong password hint should be auth kind'
  );
  assert(
    zhWrongPasswordHint.basicAuthDisabled === false,
    'ordinary hint mentioning 停用应用密码 must not set basicAuthDisabled'
  );

  const genericServerDisabled = parseAccountConnectionError(
    '邮件服务器已停用基本认证（Basic Auth / 应用密码不可用）：该邮箱当前强制要求 OAuth2（原始信息: NO Basic auth is disabled）'
  );
  assert(
    genericServerDisabled.kind === 'auth' &&
      genericServerDisabled.basicAuthDisabled === true,
    'humanized non-outlook basic auth disabled message should set basicAuthDisabled=true'
  );
}

// 7. 微软 Exchange "User is authenticated but not connected" 诊断识别
{
  const raw = parseAccountConnectionError(
    'imap: NO User is authenticated but not connected.'
  );
  assert(
    raw.kind === 'auth' && raw.imapDisabledOnProvider === true,
    'raw User is authenticated but not connected should set imapDisabledOnProvider=true'
  );

  const humanized = parseAccountConnectionError(
    'Outlook OAuth2 身份验证已通过，但微软服务器拒绝连接邮箱：请登录网页版 Outlook 开启「允许设备和应用使用 IMAP」开关（原始信息: imap: NO User is authenticated but not connected.）'
  );
  assert(
    humanized.kind === 'auth' &&
      humanized.imapDisabledOnProvider === true &&
      humanized.rawDetail === 'imap: NO User is authenticated but not connected.',
    'humanized outlook mailbox not connected should extract rawDetail and flag imapDisabledOnProvider'
  );
  const enSummary = localizeParsedErrorSummary(humanized, true);
  assert(
    enSummary.includes('Let devices and apps use IMAP'),
    `expected English localization for imapDisabledOnProvider, got: ${enSummary}`
  );
}

// 8. OAuth2 Client ID / 应用凭据错配与海外直连被网络中断识别
{
  const mismatch = parseAccountConnectionError(
    'Outlook OAuth2 客户端应用不匹配：签发该 Refresh Token 的 Client ID 与当前配置不一致（原始信息: unauthorized_client: AADSTS700016）'
  );
  assert(
    mismatch.kind === 'auth' &&
      mismatch.oauthClientConfigMismatch === true &&
      mismatch.oauthReauthNeeded === true,
    'unauthorized_client should flag both oauthClientConfigMismatch and oauthReauthNeeded'
  );
  assert(
    localizeParsedErrorSummary(mismatch, true).includes('Client ID / Tenant configuration mismatch'),
    'English localization for oauthClientConfigMismatch'
  );

  const directReset = parseAccountConnectionError(
    '直连 imap.fastmail.com 被网络中断 (EOF / Reset)：海外邮箱直连受阻，请在「设置」配置本地代理并将邮箱设为「自动使用代理」（原始信息: EOF）'
  );
  assert(
    directReset.kind === 'proxy',
    `overseas direct reset should be classified as proxy kind, got: ${directReset.kind}`
  );
}

console.log('accountError tests passed');
