import { isPersonalMicrosoftEmail } from './mailProviderInfer.ts';

/**
 * Mozilla Thunderbird 公开的 Microsoft Entra ID 公共客户端 ID。
 * 供没有 Azure / Entra 目录的个人 Outlook / Hotmail 用户免注册快速接入（支持 PKCE 回环与设备码）。
 * 使用时须在界面透明告知用户授权确认页将显示 "Mozilla Thunderbird"。
 */
export const OUTLOOK_PUBLIC_COMPAT_CLIENT_ID =
  '9e5f94bc-e8a4-4e73-b8be-63364c29d753';

/**
 * Microsoft Entra 管理中心现行应用注册入口（已弃用的 portal.azure.com isMSAApp=true 直链不可再用）。
 */
export const OUTLOOK_ENTRA_REGISTER_URL =
  'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade';

export const OUTLOOK_TENANT_PRESETS = [
  'common',
  'consumers',
  'organizations',
] as const;

export type OutlookTenantPreset = (typeof OUTLOOK_TENANT_PRESETS)[number];

export function isOutlookTenantPreset(value: string): value is OutlookTenantPreset {
  return (OUTLOOK_TENANT_PRESETS as readonly string[]).includes(value);
}

/**
 * 判断指定 Client ID 是否为内置标注的 Mozilla Thunderbird 开源公共兼容客户端 ID。
 */
export function isPublicCompatOutlookClientId(clientId?: string | null): boolean {
  return (
    (clientId || '').trim().toLowerCase() ===
    OUTLOOK_PUBLIC_COMPAT_CLIENT_ID.toLowerCase()
  );
}

/**
 * 解析当前表单实际生效的 Microsoft OAuth2 Client ID：
 * - 优先使用用户显式输入 > 编辑账号已存 > 全局/编译注入默认值；
 * - 若均为空且处于浏览器/设备码交互登录模式、用户未主动切为「自建应用」，
 *   自动回落到透明标注的 Mozilla Thunderbird 公共兼容 Client ID，实现个人账号开箱零注册直登；
 * - 导入 Refresh Token 模式绝不隐式填充第三方 Client ID，避免与签发该令牌的 Client ID 不匹配。
 */
export function resolveEffectiveOutlookClientId(params: {
  inputClientId: string;
  editingAccountClientId?: string | null;
  globalClientId?: string | null;
  inputSource: 'browser' | 'token';
  preferCustomApp: boolean;
}): { clientId: string; isImplicitPublicCompat: boolean } {
  const input = (params.inputClientId || '').trim();
  const editing = (params.editingAccountClientId || '').trim();
  const global = (params.globalClientId || '').trim();
  const fallbackEditing =
    params.preferCustomApp && isPublicCompatOutlookClientId(editing)
      ? ''
      : editing;
  // 导入 Refresh Token 模式下，不将旧版曾误记入全局设置的 Thunderbird 公共兼容 ID 作为隐式默认，
  // 从而自动展开 Client ID 输入区提醒用户匹配签发该 Token 的真实应用 ID。
  const fallbackGlobal =
    (params.preferCustomApp || params.inputSource === 'token') &&
    isPublicCompatOutlookClientId(global)
      ? ''
      : global;
  const explicit = input || fallbackEditing || fallbackGlobal;
  if (explicit) {
    return { clientId: explicit, isImplicitPublicCompat: false };
  }
  if (params.inputSource === 'browser' && !params.preferCustomApp) {
    return {
      clientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
      isImplicitPublicCompat: true,
    };
  }
  return { clientId: '', isImplicitPublicCompat: false };
}

/**
 * 判断应用配置折叠面板是否应在首次异步拉取到全局默认 Client ID 时自动收起：
 * 仅当尚未自动收起、用户输入框为空且已存在有效的全局/已存账号 Client ID 时才收起，
 * 避免用户在空表单手动输入 Client ID 首字符时面板突然折叠打断输入。
 */
export function shouldAutoCollapseAppConfig(params: {
  alreadyAutoCollapsed: boolean;
  inputClientId: string;
  editingAccountClientId?: string | null;
  globalClientId?: string | null;
  inputSource?: 'browser' | 'token';
}): boolean {
  if (params.alreadyAutoCollapsed) {
    return false;
  }
  if ((params.inputClientId || '').trim() !== '') {
    return false;
  }
  const editing = (params.editingAccountClientId || '').trim();
  const global = (params.globalClientId || '').trim();
  if (editing) {
    return true;
  }
  if (!global) {
    return false;
  }
  if (params.inputSource === 'token' && isPublicCompatOutlookClientId(global)) {
    return false;
  }
  return true;
}

/**
 * 判断全局默认 Tenant 是否为非 common 的自定义/限定值。
 * 仅在此情况下下拉框才需要保留 value=""（跟随全局默认），否则直接展示显式 value="common"。
 */
export function hasNonCommonGlobalTenant(globalTenant?: string | null): boolean {
  const clean = (globalTenant || '').trim();
  return Boolean(clean && clean !== 'common');
}

/**
 * 计算 Tenant <select> 当前受控值，保证始终命中已有 <option>，避免默认值失配。
 */
export function resolveTenantSelectValue(
  tenant: string,
  globalTenant: string,
  customTenantMode: boolean
): string {
  if (customTenantMode) {
    return '__custom__';
  }
  const clean = (tenant || '').trim();
  if (!clean) {
    return hasNonCommonGlobalTenant(globalTenant) ? '' : 'common';
  }
  if (isOutlookTenantPreset(clean)) {
    return clean;
  }
  return '__custom__';
}

/**
 * 计算提交给后端（创建/更新账号或启动 OAuth Flow）的 oauth_tenant 值：
 * - 用户显式选择了 common / consumers / organizations / 自定义值时直接传递该值；
 * - 编辑已有账号且原先设置了非空 tenant、但当前清空回到全局默认时，显式传递全局默认（或 common），
 *   避免后端因字段留空而继续保留账号旧 tenant。
 */
export function resolveTenantForSubmit(
  tenant: string,
  globalTenant: string,
  editingAccountTenant?: string | null
): string {
  const clean = (tenant || '').trim();
  if (clean) {
    return clean;
  }
  const existing = (editingAccountTenant || '').trim();
  if (existing) {
    return (globalTenant || '').trim() || 'common';
  }
  return '';
}

/**
 * 计算界面摘要展示的有效 Tenant 文本。
 */
export function resolveEffectiveTenantLabel(
  tenant: string,
  globalTenant: string
): string {
  return (tenant || '').trim() || (globalTenant || '').trim() || 'common';
}

/**
 * 校验手动回调 URL 输入框按下 Enter 时是否应拦截并触发提交（含中文/日文 IME 组合输入守卫）。
 */
export function shouldSubmitManualCallbackOnKeyDown(ev: {
  key: string;
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229;
}

/**
 * 轮询结果回写守卫：仅当未释放、组件已挂载且仍为当前活跃 flowId 时才允许更新状态与触发 onAuthorized。
 */
export function shouldAcceptOAuthFlowPollResult(ctx: {
  disposed: boolean;
  mounted: boolean;
  activeFlowId: string | null;
  flowId: string;
}): boolean {
  return (
    !ctx.disposed &&
    ctx.mounted &&
    Boolean(ctx.flowId) &&
    ctx.activeFlowId === ctx.flowId
  );
}

/**
 * 启动授权流结果提交守卫：若等待期间组件已卸载、切换了编辑账号或被更新的启动/取消操作取代，
 * 必须丢弃结果并通知后端取消刚创建的 flow 以释放临时监听端口。
 */
export function shouldCommitStartedOAuthFlow(ctx: {
  mounted: boolean;
  currentAccountId?: number;
  startAccountId?: number;
  currentSeq: number;
  startSeq: number;
}): boolean {
  return (
    ctx.mounted &&
    ctx.currentAccountId === ctx.startAccountId &&
    ctx.currentSeq === ctx.startSeq
  );
}

/**
 * 判断账号是否属于 Outlook / Microsoft 365 端点（含自定义域名托管在 Office 365 的情形）。
 */
export function isOutlookAccountEndpoint(
  provider?: string | null,
  imapHost?: string | null
): boolean {
  const p = (provider || '').trim().toLowerCase();
  const h = (imapHost || '').trim().toLowerCase();
  return (
    p === 'outlook' ||
    h.includes('outlook.') ||
    h.includes('office365.') ||
    h.includes('hotmail.') ||
    h.includes('live.com')
  );
}

/**
 * 判断编辑账号进入表单时是否应自动展示 Microsoft OAuth2 面板：
 * 仅对本就是 OAuth2、OAuth 需重新授权，或微软/M365 端点触发 basicAuthDisabled 时自动切换，
 * 防止非 Outlook 邮局报 basicAuthDisabled 时被误切到微软 OAuth2 面板。
 */
export function shouldAutoSwitchToOutlookOAuth(params: {
  authType?: string | null;
  provider?: string | null;
  imapHost?: string | null;
  email?: string | null;
  basicAuthDisabled?: boolean;
  oauthReauthNeeded?: boolean;
  hasAuthError?: boolean;
}): boolean {
  if (params.authType === 'oauth2' || params.oauthReauthNeeded) {
    return true;
  }
  if (params.basicAuthDisabled) {
    return (
      isOutlookAccountEndpoint(params.provider, params.imapHost) ||
      isPersonalMicrosoftEmail(params.email)
    );
  }
  // 历史误存为密码模式的个人 Outlook/Hotmail/Live/MSN 账号一旦报认证失败（如 NO LOGIN failed.），立即自动切至 OAuth2
  if (params.hasAuthError && isPersonalMicrosoftEmail(params.email)) {
    return true;
  }
  return false;
}

export type OutlookPostAuthAction =
  | 'auto_save'
  | 'email_mismatch'
  | 'need_email'
  | 'manual_save';

/**
 * 计算 Microsoft OAuth2 浏览器/设备码授权回调完成后的表单后续动作：
 * - 新建账号且有明确无冲突邮箱（且无代理缺失等阻断）时，自动落库完成添加，避免用户回到 App 看不见邮箱；
 * - 若表单手填邮箱与微软实际登录账号不一致，阻止盲目错配落库并提示用户一键采用实际授权账号；
 * - 若未解析出邮箱且表单留空，聚焦邮箱框提醒补全；
 * - 编辑已有账号时保留手动「验证并重新连接 / 保存」确认节奏。
 */
export function resolveOutlookPostAuthAction(params: {
  isEditing: boolean;
  currentEmail?: string | null;
  editingAccountEmail?: string | null;
  resolvedEmail?: string | null;
  hasBlockingFormError?: boolean;
}): {
  action: OutlookPostAuthAction;
  effectiveEmail: string;
  mismatch: boolean;
} {
  const typed = (params.currentEmail || '').trim();
  const resolved = (params.resolvedEmail || '').trim();
  const editingEmail = (params.editingAccountEmail || '').trim();

  if (params.isEditing) {
    const target = typed || editingEmail;
    const mismatch = Boolean(
      target && resolved && target.toLowerCase() !== resolved.toLowerCase()
    );
    if (mismatch || params.hasBlockingFormError || !(target || resolved)) {
      return {
        action: 'manual_save',
        effectiveEmail: target || resolved,
        mismatch,
      };
    }
    return {
      action: 'auto_save',
      effectiveEmail: target || resolved,
      mismatch: false,
    };
  }

  if (typed && resolved && typed.toLowerCase() !== resolved.toLowerCase()) {
    return {
      action: 'email_mismatch',
      effectiveEmail: typed,
      mismatch: true,
    };
  }

  const effectiveEmail = typed || resolved;
  if (!effectiveEmail) {
    return {
      action: 'need_email',
      effectiveEmail: '',
      mismatch: false,
    };
  }
  if (params.hasBlockingFormError) {
    return {
      action: 'manual_save',
      effectiveEmail,
      mismatch: false,
    };
  }
  return {
    action: 'auto_save',
    effectiveEmail,
    mismatch: false,
  };
}

/**
 * 判断当前前端是否运行于非本机回环的远程 Web 环境（如 Docker / NAS / 局域网 IP 浏览器访问），
 * 此时 PKCE 回调 http://localhost:<port> 位于服务端本机而非用户浏览器所在机器，应自动展开手动粘贴回调框或提示设备码登录。
 */
export function isRemoteNonLoopbackWebOrigin(
  hostname?: string | null,
  isHostDesktop = false
): boolean {
  if (isHostDesktop) return false;
  const h = (hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return false;
  return h !== 'localhost' && h !== '127.0.0.1' && h !== '::1';
}

/**
 * 判断 OAuth 轮询接口抛出的异常是否属于明确不可恢复的终态错误（如会话已过期/不存在），
 * 命中后应立即停止静默转圈并引导用户重新发起授权。
 */
export function isTerminalOAuthPollError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('授权会话不存在') ||
    msg.includes('已过期') ||
    msg.includes('404') ||
    msg.includes('not found')
  );
}
