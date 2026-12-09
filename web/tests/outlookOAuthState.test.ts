import {
  OUTLOOK_ENTRA_REGISTER_URL,
  OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
  hasNonCommonGlobalTenant,
  isOutlookAccountEndpoint,
  isPublicCompatOutlookClientId,
  isRemoteNonLoopbackWebOrigin,
  isTerminalOAuthPollError,
  resolveEffectiveOutlookClientId,
  resolveEffectiveTenantLabel,
  resolveOutlookPostAuthAction,
  resolveTenantForSubmit,
  resolveTenantSelectValue,
  shouldAcceptOAuthFlowPollResult,
  shouldAutoCollapseAppConfig,
  shouldAutoSwitchToOutlookOAuth,
  shouldCommitStartedOAuthFlow,
  shouldSubmitManualCallbackOnKeyDown,
} from '../src/utils/outlookOAuthState.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. Tenant <select> 选项与受控值匹配（确保 value="common" 存在且不失配）
{
  assert(
    hasNonCommonGlobalTenant('common') === false,
    'globalTenant=common should not render extra empty default option'
  );
  assert(
    hasNonCommonGlobalTenant('') === false,
    'empty globalTenant should not render extra empty default option'
  );
  assert(
    hasNonCommonGlobalTenant('contoso.onmicrosoft.com') === true,
    'custom globalTenant should keep value="" global default option'
  );

  assert(
    resolveTenantSelectValue('', 'common', false) === 'common',
    'empty tenant with global common must map to explicit "common"'
  );
  assert(
    resolveTenantSelectValue('common', 'common', false) === 'common',
    'explicit "common" must match value="common"'
  );
  assert(
    resolveTenantSelectValue('', 'contoso.onmicrosoft.com', false) === '',
    'empty tenant with custom globalTenant must select "" (follow global)'
  );
  assert(
    resolveTenantSelectValue('common', 'contoso.onmicrosoft.com', false) ===
      'common',
    'explicit "common" with custom globalTenant must still select "common"'
  );
  assert(
    resolveTenantSelectValue('organizations', 'common', false) ===
      'organizations',
    'organizations preset should select organizations'
  );
  assert(
    resolveTenantSelectValue('contoso.onmicrosoft.com', 'common', false) ===
      '__custom__',
    'non-preset tenant should select __custom__'
  );
  assert(
    resolveTenantSelectValue('common', 'common', true) === '__custom__',
    'customTenantMode=true should force __custom__'
  );
}

// 2. 提交给后端的 oauth_tenant 解析（确保 organizations/consumers 可切回 common）
{
  assert(
    resolveTenantForSubmit('common', 'common', 'organizations') === 'common',
    'editing organizations account switched back to common must send "common"'
  );
  assert(
    resolveTenantForSubmit('common', 'contoso.onmicrosoft.com', 'consumers') ===
      'common',
    'editing consumers account switched to common must send "common"'
  );
  assert(
    resolveTenantForSubmit('', 'contoso.onmicrosoft.com', 'organizations') ===
      'contoso.onmicrosoft.com',
    'editing organizations account switched to follow custom global tenant must send global tenant'
  );
  assert(
    resolveTenantForSubmit('', 'common', 'organizations') === 'common',
    'editing organizations account cleared with global common must send "common"'
  );
  assert(
    resolveTenantForSubmit('', 'common', undefined) === '',
    'creating new account with default tenant may omit oauth_tenant'
  );
  assert(
    resolveEffectiveTenantLabel('', 'contoso.onmicrosoft.com') ===
      'contoso.onmicrosoft.com',
    'effective label should reflect global tenant when account tenant is empty'
  );
  assert(
    resolveEffectiveTenantLabel('common', 'contoso.onmicrosoft.com') === 'common',
    'effective label should prefer explicit account tenant over global tenant'
  );
}

// 3. 手动回调 URL 输入框 Enter 拦截 + IME 守卫
{
  assert(
    shouldSubmitManualCallbackOnKeyDown({
      key: 'Enter',
      isComposing: false,
      keyCode: 13,
    }) === true,
    'plain Enter should trigger manual callback submit'
  );
  assert(
    shouldSubmitManualCallbackOnKeyDown({
      key: 'Enter',
      isComposing: true,
      keyCode: 13,
    }) === false,
    'Enter during IME composition must be ignored'
  );
  assert(
    shouldSubmitManualCallbackOnKeyDown({
      key: 'Enter',
      isComposing: false,
      keyCode: 229,
    }) === false,
    'Enter with keyCode=229 (legacy IME) must be ignored'
  );
  assert(
    shouldSubmitManualCallbackOnKeyDown({
      key: 'Escape',
      isComposing: false,
      keyCode: 27,
    }) === false,
    'non-Enter keys must not submit'
  );
}

// 4. 轮询/启动/切账号/卸载异步竞态守卫
{
  assert(
    shouldAcceptOAuthFlowPollResult({
      disposed: false,
      mounted: true,
      activeFlowId: 'flow-1',
      flowId: 'flow-1',
    }) === true,
    'matching active flow should accept poll result'
  );
  assert(
    shouldAcceptOAuthFlowPollResult({
      disposed: true,
      mounted: true,
      activeFlowId: 'flow-1',
      flowId: 'flow-1',
    }) === false,
    'disposed effect must reject late poll result'
  );
  assert(
    shouldAcceptOAuthFlowPollResult({
      disposed: false,
      mounted: false,
      activeFlowId: 'flow-1',
      flowId: 'flow-1',
    }) === false,
    'unmounted panel must reject late poll result'
  );
  assert(
    shouldAcceptOAuthFlowPollResult({
      disposed: false,
      mounted: true,
      activeFlowId: null,
      flowId: 'flow-1',
    }) === false,
    'cancelled flow must not be revived by late poll result'
  );
  assert(
    shouldAcceptOAuthFlowPollResult({
      disposed: false,
      mounted: true,
      activeFlowId: 'flow-2',
      flowId: 'flow-1',
    }) === false,
    'old flow poll result must not overwrite new flow'
  );

  assert(
    shouldCommitStartedOAuthFlow({
      mounted: true,
      currentAccountId: 10,
      startAccountId: 10,
      currentSeq: 3,
      startSeq: 3,
    }) === true,
    'matching mounted account and start sequence should commit started flow'
  );
  assert(
    shouldCommitStartedOAuthFlow({
      mounted: false,
      currentAccountId: 10,
      startAccountId: 10,
      currentSeq: 3,
      startSeq: 3,
    }) === false,
    'unmounted component must cancel leaked started flow instead of committing'
  );
  assert(
    shouldCommitStartedOAuthFlow({
      mounted: true,
      currentAccountId: 11,
      startAccountId: 10,
      currentSeq: 3,
      startSeq: 3,
    }) === false,
    'switched account must cancel leaked started flow instead of committing'
  );
  assert(
    shouldCommitStartedOAuthFlow({
      mounted: true,
      currentAccountId: 10,
      startAccountId: 10,
      currentSeq: 4,
      startSeq: 3,
    }) === false,
    'superseded start request must cancel leaked started flow'
  );
}

// 5. 非 Outlook 邮局 basicAuthDisabled 不应误切微软 OAuth2
{
  assert(
    isOutlookAccountEndpoint('outlook', 'outlook.office365.com') === true,
    'outlook provider should be recognized as Outlook endpoint'
  );
  assert(
    isOutlookAccountEndpoint('custom', 'outlook.office365.com') === true,
    'custom M365 host should be recognized as Outlook endpoint'
  );
  assert(
    isOutlookAccountEndpoint('gmail', 'imap.gmail.com') === false,
    'gmail should not be treated as Outlook endpoint'
  );
  assert(
    shouldAutoSwitchToOutlookOAuth({
      authType: 'password',
      provider: 'outlook',
      imapHost: 'outlook.office365.com',
      basicAuthDisabled: true,
    }) === true,
    'outlook account with basicAuthDisabled should auto-switch to oauth2'
  );
  assert(
    shouldAutoSwitchToOutlookOAuth({
      authType: 'password',
      provider: 'gmail',
      imapHost: 'imap.gmail.com',
      basicAuthDisabled: true,
    }) === false,
    'non-outlook account with basicAuthDisabled must not auto-switch to Microsoft OAuth2'
  );
  assert(
    shouldAutoSwitchToOutlookOAuth({
      authType: 'password',
      provider: 'custom',
      imapHost: 'imap.corp.example.com',
      basicAuthDisabled: true,
    }) === false,
    'custom non-M365 IMAP server with basicAuthDisabled must not auto-switch to Microsoft OAuth2'
  );
}

// 6. 公共兼容配置（Thunderbird）识别、废弃注册链接防回归与面板防误折叠
{
  assert(
    !OUTLOOK_ENTRA_REGISTER_URL.toLowerCase().includes('ismsaapp'),
    'Entra registration URL must never use deprecated isMSAApp=true deep link'
  );
  assert(
    OUTLOOK_ENTRA_REGISTER_URL.startsWith('https://entra.microsoft.com/'),
    'Entra registration URL should point to Microsoft Entra admin center'
  );
  assert(
    isPublicCompatOutlookClientId(OUTLOOK_PUBLIC_COMPAT_CLIENT_ID) === true,
    'exact public compat client id should be recognized'
  );
  assert(
    isPublicCompatOutlookClientId(`  ${OUTLOOK_PUBLIC_COMPAT_CLIENT_ID.toUpperCase()}  `) === true,
    'public compat client id matching should be case- and whitespace-insensitive'
  );
  assert(
    isPublicCompatOutlookClientId('11111111-2222-3333-4444-555555555555') === false,
    'custom Entra client id must not be treated as public compat id'
  );

  // 空表单手动打字输入首字符时，不能把应用配置面板突然折叠掉
  assert(
    shouldAutoCollapseAppConfig({
      alreadyAutoCollapsed: false,
      inputClientId: 'a',
      editingAccountClientId: '',
      globalClientId: '',
    }) === false,
    'typing into empty form must not auto-collapse app config panel'
  );
  // 异步拉取到全局 Client ID 且用户未开始手动输入时，应自动折叠面板保持简洁
  assert(
    shouldAutoCollapseAppConfig({
      alreadyAutoCollapsed: false,
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
    }) === true,
    'loading global default client id should auto-collapse panel once'
  );
  // 已经自动折叠过后，不再重复强行折叠
  assert(
    shouldAutoCollapseAppConfig({
      alreadyAutoCollapsed: true,
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
    }) === false,
    'already auto-collapsed panel must not be re-collapsed'
  );

  // 开箱零注册默认解析：浏览器模式未配置时自动回落 Thunderbird 公共兼容 ID；导入 Token 模式不隐式填充
  {
    const freshBrowser = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: '',
      inputSource: 'browser',
      preferCustomApp: false,
    });
    assert(
      freshBrowser.clientId === OUTLOOK_PUBLIC_COMPAT_CLIENT_ID &&
        freshBrowser.isImplicitPublicCompat === true,
      'fresh browser flow without clientId should default to public compat profile'
    );

    const customOptIn = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: '',
      inputSource: 'browser',
      preferCustomApp: true,
    });
    assert(
      customOptIn.clientId === '' && customOptIn.isImplicitPublicCompat === false,
      'preferCustomApp=true must allow entering custom Entra client id without implicit fallback'
    );

    const tokenMode = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: '',
      inputSource: 'token',
      preferCustomApp: false,
    });
    assert(
      tokenMode.clientId === '' && tokenMode.isImplicitPublicCompat === false,
      'import refresh token mode must never implicitly inject third-party client id'
    );

    const withGlobal = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: '11111111-2222-3333-4444-555555555555',
      inputSource: 'browser',
      preferCustomApp: false,
    });
    assert(
      withGlobal.clientId === '11111111-2222-3333-4444-555555555555' &&
        withGlobal.isImplicitPublicCompat === false,
      'configured global/official clientId must always take precedence over public compat fallback'
    );

    const switchFromGlobalCompat = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
      inputSource: 'browser',
      preferCustomApp: true,
    });
    assert(
      switchFromGlobalCompat.clientId === '' &&
        switchFromGlobalCompat.isImplicitPublicCompat === false,
      'preferCustomApp=true must escape saved global Thunderbird compat clientId'
    );

    const switchFromEditingCompat = resolveEffectiveOutlookClientId({
      inputClientId: '',
      editingAccountClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
      globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
      inputSource: 'browser',
      preferCustomApp: true,
    });
    assert(
      switchFromEditingCompat.clientId === '' &&
        switchFromEditingCompat.isImplicitPublicCompat === false,
      'preferCustomApp=true must escape editing account Thunderbird compat clientId'
    );
  }
}

// 9. 授权回调完成后的自动落库与邮箱冲突守卫 + 轮询终态错误识别
{
  // 9.1 新建账号未手填邮箱但微软返回了 resolvedEmail -> 自动回填并自动保存
  const autoFillSave = resolveOutlookPostAuthAction({
    isEditing: false,
    currentEmail: '',
    resolvedEmail: 'alice@outlook.com',
  });
  assert(
    autoFillSave.action === 'auto_save' &&
      autoFillSave.effectiveEmail === 'alice@outlook.com' &&
      autoFillSave.mismatch === false,
    'new account with resolvedEmail should auto-save with resolved email'
  );

  // 9.2 新建账号手填邮箱与授权邮箱一致（忽略大小写）-> 自动保存
  const matchingSave = resolveOutlookPostAuthAction({
    isEditing: false,
    currentEmail: 'Alice@Outlook.com ',
    resolvedEmail: 'alice@outlook.com',
  });
  assert(
    matchingSave.action === 'auto_save' &&
      matchingSave.effectiveEmail === 'Alice@Outlook.com' &&
      matchingSave.mismatch === false,
    'new account with case-insensitive matching email should auto-save'
  );

  // 9.3 新建账号手填邮箱与授权账号不一致 -> 阻止错配保存并提示冲突
  const mismatch = resolveOutlookPostAuthAction({
    isEditing: false,
    currentEmail: 'wrong@outlook.com',
    resolvedEmail: 'real@outlook.com',
  });
  assert(
    mismatch.action === 'email_mismatch' && mismatch.mismatch === true,
    'new account with mismatched typed vs authorized email must not auto-save blindly'
  );

  // 9.4 新建账号未手填且未返回邮箱 -> 提示补填邮箱
  const needEmail = resolveOutlookPostAuthAction({
    isEditing: false,
    currentEmail: '',
    resolvedEmail: '',
  });
  assert(
    needEmail.action === 'need_email' && needEmail.effectiveEmail === '',
    'missing both typed and resolved email should request email input'
  );

  // 9.5 新建账号存在表单阻断错误（如自定义代理留空）-> 保留手动保存
  const blocked = resolveOutlookPostAuthAction({
    isEditing: false,
    currentEmail: 'alice@outlook.com',
    resolvedEmail: 'alice@outlook.com',
    hasBlockingFormError: true,
  });
  assert(
    blocked.action === 'manual_save',
    'blocking form error must defer to manual save'
  );

  // 9.6 编辑模式不自动提交，但仍检测授权账号不一致
  const editingMismatch = resolveOutlookPostAuthAction({
    isEditing: true,
    currentEmail: 'a@outlook.com',
    editingAccountEmail: 'a@outlook.com',
    resolvedEmail: 'b@outlook.com',
  });
  assert(
    editingMismatch.action === 'manual_save' && editingMismatch.mismatch === true,
    'editing mode should stay manual_save and flag email mismatch'
  );

  // 9.7 轮询终态错误识别
  assert(
    isTerminalOAuthPollError(new Error('授权会话不存在或已过期')) === true,
    'expired flow error should be treated as terminal'
  );
  assert(
    isTerminalOAuthPollError(new Error('HTTP 404 Not Found')) === true,
    '404 error should be treated as terminal'
  );
  assert(
    isTerminalOAuthPollError(new Error('Failed to fetch')) === false,
    'transient network error should not immediately abort polling'
  );

  // 9.8 导入 Refresh Token 模式下屏蔽旧版误存的全局 Thunderbird 公共 ID，且不自动折叠配置面板
  const tokenWithLegacyGlobalCompat = resolveEffectiveOutlookClientId({
    inputClientId: '',
    editingAccountClientId: '',
    globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
    inputSource: 'token',
    preferCustomApp: false,
  });
  assert(
    tokenWithLegacyGlobalCompat.clientId === '' &&
      tokenWithLegacyGlobalCompat.isImplicitPublicCompat === false,
    'token mode must ignore legacy global Thunderbird compat client id so user sees Client ID prompt'
  );
  assert(
    shouldAutoCollapseAppConfig({
      alreadyAutoCollapsed: false,
      inputClientId: '',
      editingAccountClientId: '',
      globalClientId: OUTLOOK_PUBLIC_COMPAT_CLIENT_ID,
      inputSource: 'token',
    }) === false,
    'token mode must keep app config expanded when global client id is only Thunderbird public compat'
  );

  // 9.9 历史误存为密码模式的个人微软邮箱报认证失败时，打开编辑立即自动切至 OAuth2
  assert(
    shouldAutoSwitchToOutlookOAuth({
      authType: 'password',
      provider: 'custom',
      imapHost: 'imap.outlook.jp',
      email: 'ken@outlook.jp',
      hasAuthError: true,
    }) === true,
    'personal Microsoft regional domain with auth error must auto-switch to OAuth2'
  );

  // 9.10 编辑已有 OAuth2 账号且重新授权同一邮箱无冲突时，自动保存恢复连接
  const editingSameEmail = resolveOutlookPostAuthAction({
    isEditing: true,
    currentEmail: 'a@outlook.com',
    editingAccountEmail: 'a@outlook.com',
    resolvedEmail: 'A@outlook.com',
  });
  assert(
    editingSameEmail.action === 'auto_save' && editingSameEmail.mismatch === false,
    'editing account re-authorized with matching email should auto_save'
  );

  // 9.11 远程非本机回环 Web 访问检测
  assert(
    isRemoteNonLoopbackWebOrigin('192.168.1.50', false) === true &&
      isRemoteNonLoopbackWebOrigin('mail.my-nas.lan', false) === true &&
      isRemoteNonLoopbackWebOrigin('localhost', false) === false &&
      isRemoteNonLoopbackWebOrigin('127.0.0.1', false) === false &&
      isRemoteNonLoopbackWebOrigin('[::1]', false) === false &&
      isRemoteNonLoopbackWebOrigin('192.168.1.50', true) === false,
    'remote non-loopback web origin detection'
  );
}

console.log('outlookOAuthState tests passed');
