import {
  applyIdentitySignatureToBody,
  buildComposePresetFromDetail,
  canMessageReplyAll,
  canSubmitReplyDock,
  extractCompactEmailLabel,
  extractEmailAddresses,
  formatReplySubject,
  normalizeMailSubjectTopic,
  resolveComposeSubjectDefaults,
  resolveComposeSubmitReplyToMsgId,
  resolveInboundReplyAddress,
  resolveReplyDockContinuationAnchor,
  resolveReplyDockEffectiveSubject,
  resolveReplyDockReplyToMsgId,
  resolveReplyDockRouteBadge,
  resolveReplyDockSenderOverride,
  resolveReplyDockTargetEmail,
  resolveReplyIdentitySelection,
} from '../src/utils/mailReply.ts';
import type { Account, MessageDetail } from '../src/api/client.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function makeDetail(overrides: Partial<MessageDetail> = {}): MessageDetail {
  return {
    id: 101,
    account_id: 7,
    account_email: 'me@company.com',
    account_name: 'Me',
    account_provider: 'gmail',
    uid: 88,
    mailbox: 'INBOX',
    message_id: 'msg-101@notify.example.com',
    subject: 'Ticket #4096: Contact Form Submission',
    from_name: 'Form Bot',
    from_address: 'noreply@notify.example.com',
    to_address: 'me@company.com',
    cc_address: '',
    reply_to: '',
    received_at: '2026-12-08T03:00:00Z',
    snippet: 'Hello support team',
    otp_code: '',
    direction: 'inbound',
    is_read: true,
    is_starred: false,
    has_attachments: false,
    raw_size: 1024,
    text_body: 'Hello support team,\nNeed invoice help.',
    html_body: '',
    translated_subject: '',
    translated_body: '',
    has_translated_html: false,
    attachments: [],
    ...overrides,
  };
}

// 1. 入站工单/表单邮件含 Reply-To 时，单人回复 (reply) 优先路由至 Reply-To 而非 noreply 的 From
{
  const ticketMail = makeDetail({
    from_address: 'noreply@github.com',
    reply_to: 'Customer Alice <alice@customer.org>',
  });

  const preset = buildComposePresetFromDetail(ticketMail, 'reply', false);
  assert(
    preset.defaultTo === 'alice@customer.org',
    `单人回复应优先使用 reply_to (alice@customer.org)，实际得到: ${preset.defaultTo}`
  );
  assert(preset.initialCc === '', '无抄送时 initialCc 应为空');
  assert(preset.replyToMsgId === 101, '应携带原邮件 ID 作为 replyToMsgId');
  assert(
    canMessageReplyAll(ticketMail) === false,
    '仅发给当前账号且无第三方收件人时 canMessageReplyAll 应为 false'
  );
}

// 2. 入站邮件含多个 Reply-To 且 To/Cc 中存在重叠与第三方收件人时，Reply All 正确优先 Reply-To 并去重
{
  const groupTicket = makeDetail({
    from_address: 'no-reply@helpdesk.io',
    reply_to: 'Alice <alice@client.io>, billing@client.io',
    to_address: 'me@company.com, ALICE@client.io, teammate@company.com',
    cc_address: 'manager@company.com, Me@company.com',
  });

  assert(
    canMessageReplyAll(groupTicket) === true,
    '存在第三方收件人及 Cc 时 canMessageReplyAll 应为 true'
  );

  const presetAll = buildComposePresetFromDetail(
    groupTicket,
    'reply_all',
    true
  );
  assert(
    presetAll.defaultTo === 'alice@client.io, billing@client.io',
    `Reply All 主收件人应使用全部有效 Reply-To 地址，实际: ${presetAll.defaultTo}`
  );
  assert(
    presetAll.initialCc === 'teammate@company.com, manager@company.com',
    `Reply All 的 Cc 应排除自身账号与已在 Reply-To 中的地址且不误加 noreply From，实际: ${presetAll.initialCc}`
  );
}

// 3. 当 To 中除了自身仅包含 Reply-To 地址时，canMessageReplyAll 应返回 false（避免空的全部回复）
{
  const dupToOnly = makeDetail({
    from_address: 'noreply@system.io',
    reply_to: 'requester@corp.io',
    to_address: 'me@company.com, Requester <requester@corp.io>',
    cc_address: '',
  });
  assert(
    canMessageReplyAll(dupToOnly) === false,
    'To 中除自己外只有主回复 Reply-To 地址时不应展示多余的全部回复按钮'
  );
}

// 4. 无 Reply-To 或 Reply-To 无有效邮箱（如 undisclosed-recipients:;）时安全回退 From
{
  const normalMail = makeDetail({
    from_address: 'bob@partner.dev',
    reply_to: 'undisclosed-recipients:;',
  });
  const preset = buildComposePresetFromDetail(normalMail, 'reply', false);
  assert(
    preset.defaultTo === 'bob@partner.dev',
    `无有效 Reply-To 时应回退 from_address，实际: ${preset.defaultTo}`
  );
  assert(
    resolveInboundReplyAddress(normalMail) === 'bob@partner.dev',
    'resolveInboundReplyAddress 应回退 from_address'
  );
}

// 5. TeleMail (/tg) 底部快捷回信船坞：sender 会话与 channel 频道均优先使用目标入站消息的 Reply-To
{
  const inboundOld = {
    direction: 'inbound',
    from_address: 'noreply@tally.so',
    reply_to: 'first-user@example.com',
    to_address: 'me@company.com',
  };
  const inboundLatest = {
    direction: 'inbound',
    from_address: 'noreply@tally.so',
    reply_to: 'latest-user@example.com',
    to_address: 'me@company.com',
  };
  const outboundMine = {
    direction: 'outbound',
    from_address: 'me@company.com',
    reply_to: '',
    to_address: 'latest-user@example.com',
  };

  // sender 模式下未点引用时，默认取会话最新入站消息的 reply_to，而非会话 senderAddress (noreply@tally.so)
  const autoSenderTo = resolveReplyDockTargetEmail({
    activeChat: {
      kind: 'sender',
      senderKey: 'noreply@tally.so',
      senderAddress: 'noreply@tally.so',
    },
    orderedMessages: [inboundOld, inboundLatest, outboundMine],
    quotedMsg: null,
  });
  assert(
    autoSenderTo === 'latest-user@example.com',
    `sender 会话默认回信应优先取最近入站邮件的 reply_to，实际: ${autoSenderTo}`
  );

  // sender 模式下点击引用旧消息时，优先使用被引用消息的 reply_to
  const quotedSenderTo = resolveReplyDockTargetEmail({
    activeChat: {
      kind: 'sender',
      senderKey: 'noreply@tally.so',
      senderAddress: 'noreply@tally.so',
    },
    orderedMessages: [inboundOld, inboundLatest, outboundMine],
    quotedMsg: inboundOld,
  });
  assert(
    quotedSenderTo === 'first-user@example.com',
    `引用特定入站气泡回复时应使用该气泡的 reply_to，实际: ${quotedSenderTo}`
  );

  // channel 模式下同样优先使用最新入站或被引用消息的 reply_to
  const autoChannelTo = resolveReplyDockTargetEmail({
    activeChat: { kind: 'channel', accountId: 7 },
    orderedMessages: [inboundOld, inboundLatest],
    quotedMsg: null,
  });
  assert(
    autoChannelTo === 'latest-user@example.com',
    `channel 频道默认回信应优先使用最近入站邮件的 reply_to，实际: ${autoChannelTo}`
  );

  // 无 reply_to 的普通联系人会话回退 senderAddress / from_address
  const plainSenderTo = resolveReplyDockTargetEmail({
    activeChat: {
      kind: 'sender',
      senderKey: 'friend@example.org',
      senderAddress: 'friend@example.org',
    },
    orderedMessages: [
      {
        direction: 'inbound',
        from_address: 'friend@example.org',
        reply_to: '',
        to_address: 'me@company.com',
      },
    ],
    quotedMsg: null,
  });
  assert(
    plainSenderTo === 'friend@example.org',
    `无 reply_to 的普通会话应回退 senderAddress，实际: ${plainSenderTo}`
  );

  assert(
    extractEmailAddresses('Support <a@x.com>; "Ops" <A@x.com>, b@y.com').join(
      ', '
    ) === 'a@x.com, b@y.com',
    'extractEmailAddresses 应支持分号/逗号混合并按小写去重'
  );
}

// 5. TeleMail (/tg) 默认自动续接最新邮件会话 + 一键切新话题 + 手改主题自动断链
{
  const msg1 = { id: 501, subject: 'Q4 合作协议终稿确认' };
  const msg2Outbound = { id: 502, subject: 'Re: Q4 合作协议终稿确认' };

  assert(
    formatReplySubject('Q4 合作协议终稿确认') === 'Re: Q4 合作协议终稿确认',
    '无 Re 前缀主题应自动补齐 Re: '
  );
  assert(
    formatReplySubject('回复：Q4 合作协议终稿确认') ===
      '回复：Q4 合作协议终稿确认',
    '已有中文回复前缀时不应重复叠加 Re:'
  );
  assert(
    normalizeMailSubjectTopic('Re: 回复: [2] Q4 合作协议终稿确认') ===
      'q4 合作协议终稿确认',
    '多层回复前缀应归一化到同一核心话题'
  );

  // sender 单聊默认续接最新一封往来邮件（包括我方刚发出的 outbound 消息，确保连发不断链）
  const defaultAnchor = resolveReplyDockContinuationAnchor({
    activeChat: {
      kind: 'sender',
      senderKey: 'chenmo@partner.io',
      senderAddress: 'chenmo@partner.io',
    },
    orderedMessages: [msg1, msg2Outbound],
    quotedMsg: null,
    isNewTopicMode: false,
  });
  assert(
    defaultAnchor?.id === 502,
    `sender 模式应默认续接最新一封邮件 (502)，实际: ${defaultAnchor?.id}`
  );

  // 续接同话题发送时应携带最新锚点 id
  assert(
    resolveReplyDockReplyToMsgId({
      cleanSubject: 'Re: Q4 合作协议终稿确认',
      anchorMsg: defaultAnchor,
      isNewTopicMode: false,
    }) === 502,
    '默认续接同主题发送时应传入最新锚点 reply_to_msg_id=502'
  );

  // 点击圆形“新话题”按钮开启 isNewTopicMode 后应彻底断开会话锚点
  const newTopicAnchor = resolveReplyDockContinuationAnchor({
    activeChat: {
      kind: 'sender',
      senderKey: 'chenmo@partner.io',
      senderAddress: 'chenmo@partner.io',
    },
    orderedMessages: [msg1, msg2Outbound],
    quotedMsg: null,
    isNewTopicMode: true,
  });
  assert(newTopicAnchor === null, '新话题模式下不应绑定旧会话锚点');
  assert(
    resolveReplyDockReplyToMsgId({
      cleanSubject: '12 月账单核对',
      anchorMsg: defaultAnchor,
      isNewTopicMode: true,
    }) === 0,
    '新话题模式发送时 reply_to_msg_id 必须为 0'
  );

  // 即便未点新话题按钮，只要用户手动把主题改成了不同话题，也应自动断开旧会话链
  assert(
    resolveReplyDockReplyToMsgId({
      cleanSubject: '全新独立项目沟通',
      anchorMsg: defaultAnchor,
      isNewTopicMode: false,
    }) === 0,
    '手动改写为全新主题时应自动返回 reply_to_msg_id=0 避免误串入旧邮件树'
  );

  // channel 频道聚合流在未显式引用时不盲目续接
  const channelAnchor = resolveReplyDockContinuationAnchor({
    activeChat: { kind: 'channel', accountId: 7 },
    orderedMessages: [msg1, msg2Outbound],
    quotedMsg: null,
    isNewTopicMode: false,
  });
  assert(channelAnchor === null, 'channel 模式未点引用时不应自动绑定锚点');
}

// 6. 主题框默认留空、提交自动回退 Re: 主题与防空发校验
{
  // 未输入主题且非新话题模式时，自动回退默认 Re: 主题
  assert(
    resolveReplyDockEffectiveSubject({
      manualSubject: '',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      isNewTopicMode: false,
    }) === 'Re: 反馈：主题默认留空',
    '留空主题时应自动使用默认 Re: 主题'
  );

  // 手动输入新主题时直接覆盖，无需先删除 Re:
  assert(
    resolveReplyDockEffectiveSubject({
      manualSubject: '  下周版本计划  ',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      isNewTopicMode: false,
    }) === '下周版本计划',
    '手动输入主题应优先于默认 Re: 主题'
  );

  // 新话题模式下不自动回退 Re: 主题
  assert(
    resolveReplyDockEffectiveSubject({
      manualSubject: '',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      isNewTopicMode: true,
    }) === '',
    '新话题模式下留空主题不应回退旧 Re: 主题'
  );

  // 防空白误发：留空主题 + 留空正文 + 无附件，即便有默认 Re: 也不允许发送
  assert(
    canSubmitReplyDock({
      manualSubject: '',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      replyText: '   ',
      attachmentCount: 0,
      isNewTopicMode: false,
      sending: false,
    }) === false,
    '留空主题且正文与附件全空时不应激活发送按钮'
  );

  // 留空主题 + 有正文时允许自动使用 Re: 发送
  assert(
    canSubmitReplyDock({
      manualSubject: '',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      replyText: '收到，已安排优化',
      attachmentCount: 0,
      isNewTopicMode: false,
      sending: false,
    }) === true,
    '留空主题但有回复正文时应允许自动补全 Re: 发送'
  );

  // 留空主题 + 仅有附件（如粘贴截图）时也允许发送
  assert(
    canSubmitReplyDock({
      manualSubject: '',
      defaultContinuedSubject: 'Re: 反馈：主题默认留空',
      replyText: '',
      attachmentCount: 1,
      isNewTopicMode: false,
      sending: false,
    }) === true,
    '留空主题但有附件时应允许自动补全 Re: 发送'
  );

  // 手填主题时保留“正文可选”发送能力
  assert(
    canSubmitReplyDock({
      manualSubject: '请查收',
      defaultContinuedSubject: '',
      replyText: '',
      attachmentCount: 0,
      isNewTopicMode: true,
      sending: false,
    }) === true,
    '手动填写主题时应允许无正文直接发送'
  );

  // 独立写信弹窗：reply / reply_all 默认输入框留空并把 Re: 转为 fallbackSubject
  const replyDefaults = resolveComposeSubjectDefaults({
    mode: 'reply',
    initialSubject: 'Re: 原邮件主题',
  });
  assert(
    replyDefaults.initialInputSubject === '' &&
      replyDefaults.fallbackSubject === 'Re: 原邮件主题',
    '回复弹窗默认主题输入框应为空，Re: 主题仅作留空回退'
  );

  // 独立写信弹窗：forward 保持原有 Fwd: 预填
  const fwdDefaults = resolveComposeSubjectDefaults({
    mode: 'forward',
    initialSubject: 'Fwd: 原邮件主题',
  });
  assert(
    fwdDefaults.initialInputSubject === 'Fwd: 原邮件主题' &&
      fwdDefaults.fallbackSubject === '',
    '转发弹窗应保持 Fwd: 主题预填'
  );

  // 从回复栏展开的 compose 弹窗：留空延续旧话题保留 replyToMsgId，手改新话题自动断链
  assert(
    resolveComposeSubmitReplyToMsgId({
      mode: 'compose',
      effectiveSubject: 'Re: 原邮件主题',
      fallbackSubject: 'Re: 原邮件主题',
      replyToMsgId: 88,
    }) === 88,
    '展开写信窗未改话题时应保留 replyToMsgId'
  );
  assert(
    resolveComposeSubmitReplyToMsgId({
      mode: 'compose',
      effectiveSubject: '另一个全新话题',
      fallbackSubject: 'Re: 原邮件主题',
      replyToMsgId: 88,
    }) === undefined,
    '展开写信窗改写为全新话题时应自动断开旧 replyToMsgId'
  );
  assert(
    resolveComposeSubmitReplyToMsgId({
      mode: 'reply',
      effectiveSubject: '改写后的回复主题',
      fallbackSubject: 'Re: 原邮件主题',
      replyToMsgId: 88,
    }) === 88,
    '显式回复弹窗模式应保留原 replyToMsgId'
  );
}

// 7. TeleMail (/tg) 顶行零增高折叠路由胶囊提取与显隐判定
{
  assert(
    extractCompactEmailLabel('feedback@maillite.dev') === 'feedback',
    '普通邮箱应提取 @ 前缀作为紧凑短标'
  );
  assert(
    extractCompactEmailLabel('Support <ops.team@example.org>') === 'ops.team',
    '带显示名的邮箱应先解析纯地址再提取前缀'
  );
  assert(
    extractCompactEmailLabel('') === '',
    '空邮箱应返回空字符串'
  );

  // 单账号单聊且收件人正常、非官方反馈时隐藏路由胶囊，释放全部宽度给主题
  const hiddenBadge = resolveReplyDockRouteBadge({
    senderEmail: 'me@example.com',
    recipientEmail: 'friend@example.org',
    accountCount: 1,
    isChannelChat: false,
    isOfficialFeedback: false,
  });
  assert(
    !hiddenBadge.visible && !hiddenBadge.needsAttention,
    '单账号普通单聊且收件人有效时应隐藏路由胶囊'
  );

  // 多账号在频道模式回复时折叠为发件前缀短标
  const multiAccBadge = resolveReplyDockRouteBadge({
    senderEmail: 'feedback@maillite.dev',
    recipientEmail: 'reader@example.com',
    accountCount: 3,
    isChannelChat: true,
    isOfficialFeedback: false,
  });
  assert(
    multiAccBadge.visible &&
      !multiAccBadge.needsAttention &&
      multiAccBadge.compactLabel === 'feedback',
    `多账号回复应折叠显示发件前缀 feedback，实际: ${JSON.stringify(multiAccBadge)}`
  );

  // 频道模式未填收件人时触发警示态（引导补填）
  const missingToBadge = resolveReplyDockRouteBadge({
    senderEmail: 'feedback@maillite.dev',
    recipientEmail: '',
    accountCount: 2,
    isChannelChat: true,
    isOfficialFeedback: false,
  });
  assert(
    missingToBadge.visible &&
      missingToBadge.needsAttention &&
      missingToBadge.compactLabel === '',
    '缺少有效收件人时应进入警示态并交由 UI 显示填收件人提示'
  );

  // 单账号官方反馈目标展示反馈版本短标并标记自定义态
  const feedbackBadge = resolveReplyDockRouteBadge({
    senderEmail: 'user@gmail.com',
    recipientEmail: 'feedback@maillite.dev',
    accountCount: 1,
    isChannelChat: false,
    isOfficialFeedback: true,
    isFeedbackCustomized: true,
    feedbackVersionLabel: 'v1.3.4',
  });
  assert(
    feedbackBadge.visible &&
      feedbackBadge.compactLabel === 'v1.3.4' &&
      feedbackBadge.hasCustomIndicator,
    `单账号官方反馈目标应展示版本短标，实际: ${JSON.stringify(feedbackBadge)}`
  );

  // 单账号频道模式且已有收件人时展示收件人前缀
  const singleAccChannelBadge = resolveReplyDockRouteBadge({
    senderEmail: 'me@example.com',
    recipientEmail: 'reader@example.com',
    accountCount: 1,
    isChannelChat: true,
    isOfficialFeedback: false,
  });
  assert(
    singleAccChannelBadge.visible &&
      singleAccChannelBadge.compactLabel === 'reader',
    `单账号频道模式应展示收件人前缀 reader，实际: ${JSON.stringify(singleAccChannelBadge)}`
  );

  // 同用户名多邮箱场景：传入消歧后的 senderCompactLabel 时应保留 @后缀
  const sameLocalSenderBadge = resolveReplyDockRouteBadge({
    senderEmail: 'hadeweix@outlook.com',
    senderCompactLabel: 'hadeweix@outlook.com',
    recipientEmail: 'peer@example.com',
    accountCount: 2,
    isChannelChat: false,
    isOfficialFeedback: false,
  });
  assert(
    sameLocalSenderBadge.visible &&
      sameLocalSenderBadge.compactLabel === 'hadeweix@outlook.com',
    `同用户名多邮箱发信胶囊应展示完整消歧邮箱，实际: ${JSON.stringify(sameLocalSenderBadge)}`
  );
}

// 8. 多账号 / 别名 / Catch-All 全域所有权判定、回复身份自动锁定与签名块原地替换
{
  const makeAccount = (
    id: number,
    email: string,
    overrides: Partial<Account> = {}
  ): Account =>
    ({
      id,
      email,
      display_name: '',
      provider: 'custom',
      imap_host: 'imap.example.com',
      imap_port: 993,
      proxy_mode: 'direct',
      custom_proxy: '',
      initial_fetch_limit: 50,
      sort_order: id,
      enabled: true,
      uid_validity: 1,
      last_synced_uid: 0,
      status: 'idle',
      last_error: '',
      created_at: '2026-01-01T00:00:00Z',
      unread_count: 0,
      total_count: 0,
      has_password: true,
      ...overrides,
    } as Account);

  const accounts: Account[] = [
    makeAccount(7, 'me@company.com', {
      display_name: 'Me',
      catchall_domain: 'company.com',
      default_signature: 'Main Sig\nFounder',
      identities: [
        {
          id: 11,
          account_id: 7,
          email: 'sales@company.com',
          display_name: 'Sales Team',
          reply_to: 'support@company.com',
          signature: 'Sales Sig',
          is_default: false,
          sort_order: 1,
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 12,
          account_id: 7,
          email: 'alias@company.com',
          display_name: '',
          reply_to: '',
          signature: 'Alias Sig',
          is_default: false,
          sort_order: 2,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    }),
    makeAccount(8, 'other@second.io', {
      display_name: 'Second',
      catchall_domain: 'second.io',
      identities: [
        {
          id: 21,
          account_id: 8,
          email: 'team@second.io',
          display_name: 'Second Team',
          reply_to: 'reply@second.io',
          signature: 'Second Sig',
          is_default: true,
          sort_order: 1,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    }),
  ];

  // 8.1 多账号主邮箱、别名与 Catch-All 域名地址均视为自有地址，不触发多余的“全部回复”
  const ownedOnlyDetail = makeDetail({
    account_id: 7,
    account_email: 'me@company.com',
    from_address: 'bob@client.io',
    reply_to: 'bob@client.io',
    to_address:
      'bob@client.io, me@company.com, sales@company.com, other@second.io',
    cc_address: 'alias@company.com, alias2@company.com, x@second.io',
  });
  assert(
    canMessageReplyAll(ownedOnlyDetail, { accounts }) === false,
    '传入 accounts 时 Cc/To 中的别名、Catch-All 子地址与多账号主邮箱都应被剔除'
  );
  assert(
    canMessageReplyAll(ownedOnlyDetail) === true,
    '未传 accounts 时仅按 account_email 过滤，Cc 中的自有别名会被误判为额外收件人'
  );
  const externalDetail = makeDetail({
    ...ownedOnlyDetail,
    cc_address: 'alias@company.com, carol@partner.org',
  });
  assert(
    canMessageReplyAll(externalDetail, { accounts }) === true,
    '存在外部抄送人时仍应展示全部回复'
  );

  // 8.2 outbound reply_all：主收件人与 Cc 全域剔除自有地址
  const outboundDetail = makeDetail({
    id: 202,
    direction: 'outbound',
    account_id: 7,
    account_email: 'me@company.com',
    from_address: 'sales@company.com',
    to_address:
      'client@x.io, me@company.com, other@second.io, alias@company.com, team@second.io',
    cc_address:
      'client2@y.io, alias2@company.com, sales@company.com, other@second.io, me@company.com',
  });
  const outboundPreset = buildComposePresetFromDetail(
    outboundDetail,
    'reply_all',
    false,
    { accounts }
  );
  assert(
    outboundPreset.defaultTo === 'client@x.io',
    `outbound reply_all 应剔除所有自有地址，实际: ${outboundPreset.defaultTo}`
  );
  assert(
    outboundPreset.initialCc === 'client2@y.io',
    `outbound reply_all Cc 应剔除所有自有地址，实际: ${outboundPreset.initialCc}`
  );

  // 8.3 入站投递到已登记别名时锁定对应身份（含跨账号别名）
  const aliasSelection = resolveReplyIdentitySelection(
    {
      account_id: 7,
      delivered_to: 'sales@company.com',
      to_address: 'me@company.com',
      cc_address: '',
    },
    accounts
  );
  assert(
    aliasSelection?.accountId === 7 &&
      aliasSelection?.identityId === 11 &&
      aliasSelection?.fromEmail === 'sales@company.com' &&
      aliasSelection?.fromName === 'Sales Team' &&
      aliasSelection?.replyTo === 'support@company.com' &&
      aliasSelection?.signature === 'Sales Sig' &&
      aliasSelection?.isCatchallDynamic === false,
    `别名身份解析结果不符: ${JSON.stringify(aliasSelection)}`
  );
  const crossAccountSelection = resolveReplyIdentitySelection(
    {
      account_id: 7,
      delivered_to: 'team@second.io',
      to_address: '',
      cc_address: '',
    },
    accounts
  );
  assert(
    crossAccountSelection?.accountId === 8 &&
      crossAccountSelection?.identityId === 21,
    '投递地址属于另一账号的别名时应路由到该账号'
  );

  // 8.4 投递到主邮箱时按主身份 + 账号默认签名
  const mainSelection = resolveReplyIdentitySelection(
    {
      account_id: 7,
      delivered_to: 'me@company.com',
      to_address: '',
      cc_address: '',
    },
    accounts
  );
  assert(
    mainSelection?.accountId === 7 &&
      mainSelection?.identityId === undefined &&
      mainSelection?.fromEmail === 'me@company.com' &&
      mainSelection?.fromName === 'Me' &&
      mainSelection?.signature === 'Main Sig\nFounder' &&
      mainSelection?.isCatchallDynamic === false,
    `主邮箱身份解析结果不符: ${JSON.stringify(mainSelection)}`
  );

  // 8.5 投递到 Catch-All 域名动态子地址时还原子地址并标记动态身份
  const catchallDetail = makeDetail({
    id: 303,
    account_id: 7,
    account_email: 'me@company.com',
    delivered_to: 'billing@company.com',
    from_address: 'vendor@stripe.com',
    to_address: 'billing@company.com',
    cc_address: '',
  });
  const catchallSelection = resolveReplyIdentitySelection(
    catchallDetail,
    accounts
  );
  assert(
    catchallSelection?.accountId === 7 &&
      catchallSelection?.identityId === undefined &&
      catchallSelection?.fromEmail === 'billing@company.com' &&
      catchallSelection?.fromName === 'Me' &&
      catchallSelection?.signature === 'Main Sig\nFounder' &&
      catchallSelection?.isCatchallDynamic === true,
    `Catch-All 动态身份解析结果不符: ${JSON.stringify(catchallSelection)}`
  );
  const catchallPreset = buildComposePresetFromDetail(
    catchallDetail,
    'reply',
    false,
    { accounts }
  );
  assert(
    catchallPreset.defaultAccountId === 7 &&
      catchallPreset.defaultIdentityId === undefined &&
      catchallPreset.defaultFromEmail === 'billing@company.com' &&
      catchallPreset.defaultFromName === 'Me' &&
      catchallPreset.defaultReplyTo === undefined,
    `Catch-All 回复预设不符: ${JSON.stringify(catchallPreset)}`
  );

  // 8.6 别名回复预设透传 identity 与 ReplyTo，并剔除 Cc 中自有别名
  const aliasReplyDetail = makeDetail({
    id: 304,
    account_id: 7,
    account_email: 'me@company.com',
    delivered_to: 'sales@company.com',
    from_address: 'bob@client.io',
    to_address: 'me@company.com',
    cc_address: 'alias@company.com, carol@client.io',
  });
  const aliasReplyPreset = buildComposePresetFromDetail(
    aliasReplyDetail,
    'reply_all',
    false,
    { accounts }
  );
  assert(
    aliasReplyPreset.defaultAccountId === 7 &&
      aliasReplyPreset.defaultIdentityId === 11 &&
      aliasReplyPreset.defaultFromEmail === 'sales@company.com' &&
      aliasReplyPreset.defaultFromName === 'Sales Team' &&
      aliasReplyPreset.defaultReplyTo === 'support@company.com',
    `别名回复预设不符: ${JSON.stringify(aliasReplyPreset)}`
  );
  assert(
    aliasReplyPreset.initialCc === 'carol@client.io',
    `reply_all 应剔除 Cc 中的自有别名，实际: ${aliasReplyPreset.initialCc}`
  );

  // 8.7 无匹配返回 null；accounts 为空时同样返回 null
  assert(
    resolveReplyIdentitySelection(
      {
        account_id: 7,
        delivered_to: 'nobody@unknown.org',
        to_address: '',
        cc_address: '',
      },
      accounts
    ) === null,
    '无匹配投递地址时应返回 null'
  );
  assert(
    resolveReplyIdentitySelection(
      {
        account_id: 7,
        delivered_to: 'me@company.com',
        to_address: '',
        cc_address: '',
      },
      undefined
    ) === null,
    '未传 accounts 时应返回 null'
  );

  // 8.8 签名块：插入、原地替换、移除，且不破坏手写正文与引用原文
  const quoteBody =
    '\n\n在 2026-12-08 11:00:00，Alice <alice@x.com> 写道：\n> 原始内容';
  const withSig = applyIdentitySignatureToBody(quoteBody, 'Best,\nAlice', '');
  assert(
    withSig ===
      '-- \nBest,\nAlice\n\n在 2026-12-08 11:00:00，Alice <alice@x.com> 写道：\n> 原始内容',
    `初始签名应插入引用块之前，实际: ${JSON.stringify(withSig)}`
  );
  const replacedSig = applyIdentitySignatureToBody(
    withSig,
    'Cheers,\nBob',
    'Best,\nAlice'
  );
  assert(
    replacedSig ===
      '-- \nCheers,\nBob\n\n在 2026-12-08 11:00:00，Alice <alice@x.com> 写道：\n> 原始内容',
    `匹配旧签名时应原地替换，实际: ${JSON.stringify(replacedSig)}`
  );
  const removedSig = applyIdentitySignatureToBody(
    replacedSig,
    '',
    'Cheers,\nBob'
  );
  assert(
    removedSig === '在 2026-12-08 11:00:00，Alice <alice@x.com> 写道：\n> 原始内容' &&
      !removedSig.includes('-- '),
    `清空签名时应移除自动签名块并保留引用，实际: ${JSON.stringify(removedSig)}`
  );

  const manualBody = '你好，\n\n-- \n手写签名\n\nOn Mon, Bob wrote:\n> quote';
  const manualResult = applyIdentitySignatureToBody(
    manualBody,
    '自动签名',
    'Best,\nAlice'
  );
  assert(
    manualResult.includes('手写签名') &&
      manualResult.includes('-- \n自动签名') &&
      manualResult.includes('On Mon, Bob wrote:\n> quote'),
    `手写签名与旧签名不匹配时应保留手写内容并追加新签名，实际: ${JSON.stringify(manualResult)}`
  );
  const idempotent = applyIdentitySignatureToBody(
    withSig,
    'Best,\nAlice',
    'Best,\nAlice'
  );
  assert(
    idempotent === withSig,
    `重复应用相同签名应保持幂等，实际: ${JSON.stringify(idempotent)}`
  );

  // 8.9 TeleMail 底部回信栏 delivered_to 子地址与已存别名发件身份对齐
  const plusSubAddrOverride = resolveReplyDockSenderOverride({
    replyFromAccountId: 7,
    userEditedReplyFrom: false,
    isNewTopicMode: false,
    orderedMessages: [
      {
        id: 401,
        account_id: 7,
        direction: 'inbound',
        delivered_to: 'me+github@gmail.com',
        to_address: 'me+github@gmail.com',
      },
    ],
    accounts,
  });
  assert(
    plusSubAddrOverride.accountId === 7 &&
      plusSubAddrOverride.fromEmail === 'me+github@gmail.com',
    `存在 delivered_to 子地址时应自动透传 fromEmail，实际: ${JSON.stringify(plusSubAddrOverride)}`
  );

  const identityOverride = resolveReplyDockSenderOverride({
    replyFromAccountId: 7,
    userEditedReplyFrom: false,
    isNewTopicMode: false,
    quotedMsg: {
      id: 402,
      account_id: 7,
      direction: 'inbound',
      delivered_to: 'sales@company.com',
      to_address: 'sales@company.com',
    },
    orderedMessages: [],
    accounts,
  });
  assert(
    identityOverride.accountId === 7 &&
      identityOverride.identityId === 11 &&
      identityOverride.fromEmail === 'sales@company.com' &&
      identityOverride.fromName === 'Sales Team' &&
      identityOverride.replyTo === 'support@company.com',
    `匹配已配置别名时应一并恢复 identityId/fromName/replyTo，实际: ${JSON.stringify(identityOverride)}`
  );

  const newTopicNoInherit = resolveReplyDockSenderOverride({
    replyFromAccountId: 7,
    userEditedReplyFrom: false,
    isNewTopicMode: true,
    orderedMessages: [
      {
        id: 403,
        account_id: 7,
        direction: 'inbound',
        delivered_to: 'me+old@gmail.com',
        to_address: 'me+old@gmail.com',
      },
    ],
    accounts,
  });
  assert(
    newTopicNoInherit.fromEmail === undefined &&
      newTopicNoInherit.identityId === undefined,
    '新话题模式下不应继承历史入站邮件的 delivered_to 子地址'
  );

  const manualSwitchAccountNoLeak = resolveReplyDockSenderOverride({
    replyFromAccountId: 9,
    userEditedReplyFrom: true,
    isNewTopicMode: false,
    orderedMessages: [
      {
        id: 404,
        account_id: 7,
        direction: 'inbound',
        delivered_to: 'sales@company.com',
        to_address: 'sales@company.com',
      },
    ],
    accounts,
  });
  assert(
    manualSwitchAccountNoLeak.accountId === 9 &&
      manualSwitchAccountNoLeak.fromEmail === undefined,
    '用户手动切换至其他发件账号时不得串用原入站账号的 delivered_to'
  );
}

console.log('mailReply tests passed.');
