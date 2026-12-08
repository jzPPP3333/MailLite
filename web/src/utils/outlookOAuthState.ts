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
  basicAuthDisabled?: boolean;
  oauthReauthNeeded?: boolean;
}): boolean {
  if (params.authType === 'oauth2' || params.oauthReauthNeeded) {
    return true;
  }
  if (params.basicAuthDisabled) {
    return isOutlookAccountEndpoint(params.provider, params.imapHost);
  }
  return false;
}
