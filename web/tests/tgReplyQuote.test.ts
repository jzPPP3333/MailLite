import type { Attachment, ChatBubbleMessage } from '../src/api/client';
import {
  buildBubbleReplyQuoteDisplay,
  buildReplyLookupIndex,
  clearQuotedReplyDraft,
  compactQuotedMessageSnapshot,
  extractReplyParentMessageIds,
  formatReplyQuoteSenderLabel,
  getQuotedReplyDraftKey,
  readQuotedReplyDraft,
  resolveBubbleReplyTarget,
  resolveEffectiveQuotedMessage,
  writeQuotedReplyDraft,
  type StorageLike,
} from '../src/utils/tgReplyQuote.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

const tr = (zh: string, _en: string) => zh;

function makeAttachment(overrides: Partial<Attachment> = {}): Attachment {
  return {
    id: 10,
    message_id: 1,
    part_id: '2',
    filename: 'screenshot.png',
    content_type: 'image/png',
    is_inline: false,
    size: 27200,
    cached: true,
    ...overrides,
  };
}

function makeBubble(overrides: Partial<ChatBubbleMessage> = {}): ChatBubbleMessage {
  return {
    id: 1,
    account_id: 1,
    account_email: 'me@example.com',
    account_name: '工作邮箱',
    account_provider: 'custom',
    uid: 100,
    message_id: '<msg-1@partner.test>',
    subject: '[v1.3.3] 图片直接把气泡撑得很高',
    from_name: 'HF',
    from_address: 'hf@partner.test',
    to_address: 'me@example.com',
    received_at: '2026-12-09T08:16:00Z',
    snippet: '左边是现在的版本，图片直接把气泡撑得很高',
    otp_code: '',
    direction: 'inbound',
    is_read: true,
    is_starred: false,
    has_attachments: false,
    raw_size: 2048,
    sender_key: 'hf@partner.test',
    text_body: '左边是现在的版本，图片直接把气泡撑得很高',
    text_truncated: false,
    has_html: false,
    translated_subject: '',
    translated_body: '',
    has_translated_html: false,
    attachments: [],
    ...overrides,
  };
}

// 1. 提取父邮件 Message-ID 顺序：In-Reply-To 倒序 > References 倒序，并兼容 <HEX>+ 前缀剥离
{
  const keys = extractReplyParentMessageIds(
    '<9a8b7c6d+reply-2@example.com>',
    '<root-1@partner.test> <mid-1@partner.test>'
  );
  assert(keys[0] === '9a8b7c6d+reply-2@example.com', `首候选应为规范 In-Reply-To: got ${keys[0]}`);
  assert(keys[1] === 'reply-2@example.com', `次候选应剥离 <HEX>+ 前缀: got ${keys[1]}`);
  assert(keys[2] === 'mid-1@partner.test', `References 应倒序优先最近父邮件: got ${keys[2]}`);
  assert(keys[3] === 'root-1@partner.test', `References 根邮件应排在最后: got ${keys[3]}`);
}

// 2. 服务端 reply_to_preview 命中：在当前页内时优先合并本地完整对象，跨分页时直接使用服务端摘要与附件
{
  const rootMsg = makeBubble({
    id: 101,
    message_id: 'root-1@partner.test',
    attachments: [makeAttachment({ id: 501, message_id: 101 })],
    has_attachments: true,
  });
  const replyOut = makeBubble({
    id: 102,
    direction: 'outbound',
    message_id: '9a8b7c6d+reply-2@example.com',
    from_name: '工作邮箱',
    from_address: 'me@example.com',
    to_address: 'hf@partner.test',
    in_reply_to: '<root-1@partner.test>',
    received_at: '2026-12-09T08:24:00Z',
    snippet: '第二个是哪个没改到嘛？',
    text_body: '第二个是哪个没改到嘛？',
    reply_to_preview: {
      id: 101,
      direction: 'inbound',
      from_name: 'HF',
      from_address: 'hf@partner.test',
      account_name: '工作邮箱',
      account_email: 'me@example.com',
      subject: '[v1.3.3] 图片直接把气泡撑得很高',
      snippet: '服务端摘要',
      received_at: '2026-12-09T08:16:00Z',
      attachments: [makeAttachment({ id: 501, message_id: 101 })],
    },
  });

  const samePageIndex = buildReplyLookupIndex([rootMsg, replyOut]);
  const samePageTarget = resolveBubbleReplyTarget(replyOut, samePageIndex);
  assert(samePageTarget?.id === 101, '同页应命中原消息 101');
  assert(samePageTarget?.text_body === rootMsg.text_body, '同页应复用更完整的本地消息字段');

  const crossPageIndex = buildReplyLookupIndex([replyOut]);
  const crossPageTarget = resolveBubbleReplyTarget(replyOut, crossPageIndex);
  assert(crossPageTarget?.id === 101, '跨分页时应直接使用服务端 reply_to_preview');
  assert(crossPageTarget?.attachments.length === 1, '跨分页应保留服务端附带的媒体附件');
}

// 3. 客户端兜底解析（无 reply_to_preview 时通过 References + 前缀剥离命中，并防自引用）
{
  const outMsg = makeBubble({
    id: 201,
    direction: 'outbound',
    message_id: 'ff00aa11+reply-2@example.com',
    from_name: '工作邮箱',
    from_address: 'me@example.com',
    to_address: 'hf@partner.test',
    received_at: '2026-12-09T08:24:00Z',
    snippet: '第二个是哪个没改到嘛？',
    text_body: '第二个是哪个没改到嘛？',
  });
  const inFollowup = makeBubble({
    id: 202,
    direction: 'inbound',
    message_id: 'reply-3@partner.test',
    references: '<root-1@partner.test> <reply-2@example.com>',
    received_at: '2026-12-09T08:27:00Z',
    snippet: '就是设置页那个多图网格预览',
  });
  const selfLoop = makeBubble({
    id: 203,
    direction: 'inbound',
    message_id: 'self-loop@partner.test',
    in_reply_to: '<self-loop@partner.test>',
    received_at: '2026-12-09T08:30:00Z',
  });

  const index = buildReplyLookupIndex([outMsg, inFollowup, selfLoop]);
  const resolved = resolveBubbleReplyTarget(inFollowup, index);
  assert(resolved?.id === 201, '客户端兜底应通过 References 倒序兼容 <HEX>+ 前缀命中 201');
  assert(resolveBubbleReplyTarget(selfLoop, index) === null, '自引用消息严禁生成引用条');
}

// 4. 发送者标签与纯媒体摘要格式化
{
  const outTarget = {
    id: 301,
    direction: 'outbound',
    from_name: '工作邮箱',
    from_address: 'me@example.com',
    account_name: 'MailLite 官方反馈',
    account_email: 'me@example.com',
    subject: 'Re: 测试',
    snippet: '',
    attachments: [
      makeAttachment({ id: 701, message_id: 301, filename: 'a.png', content_type: 'image/png' }),
      makeAttachment({ id: 702, message_id: 301, filename: 'b.mp4', content_type: 'video/mp4' }),
    ],
  };

  assert(
    formatReplyQuoteSenderLabel(outTarget, { showAccountTag: false, tr }) === '你',
    '单账号下被引用出站消息应显示「你」'
  );
  assert(
    formatReplyQuoteSenderLabel(outTarget, { showAccountTag: true, tr }) === '你（MailLite 官方反馈）',
    '多账号下被引用出站消息应附带括号账号名'
  );

  const officialTarget = {
    ...outTarget,
    direction: 'inbound',
    from_name: 'MailLite Feedback',
    from_address: 'feedback@maillite.dev',
  };
  assert(
    formatReplyQuoteSenderLabel(officialTarget, { tr }) === 'MailLite 官方反馈 Bot',
    '官方反馈发件人应统一显示中文品牌名'
  );

  const display = buildBubbleReplyQuoteDisplay(outTarget, {
    showAccountTag: true,
    tr,
  });
  assert(display.targetId === 301, '展示模型应保留 targetId');
  assert(display.firstMedia?.id === 701 && !display.isFirstMediaVideo, '应提取首张图片缩略图');
  assert(display.extraMediaCount === 1, '多于 1 个媒体时应统计 +1 角标');
  assert(display.summaryText === 'Re: 测试', '无正文时应回退主题');

  const mediaOnlyDisplay = buildBubbleReplyQuoteDisplay(
    { ...outTarget, subject: '', snippet: '' },
    { tr }
  );
  assert(
    mediaOnlyDisplay.summaryText === '[1 张图片 · 1 个视频]',
    `纯媒体消息应生成友好媒体占位摘要，got ${mediaOnlyDisplay.summaryText}`
  );

  // 同用户名多邮箱场景：引用我方出站消息时应自动带 @后缀 消歧，不同用户名时仅显示短名
  const sameLocalAccounts = [
    { id: 1, email: 'hadeweix@outlook.com', display_name: '' },
    { id: 2, email: 'hadeweix@foxmail.com', display_name: '' },
    { id: 3, email: 'otheruser@gmail.com', display_name: '' },
  ];
  assert(
    formatReplyQuoteSenderLabel(
      {
        direction: 'outbound',
        from_name: '',
        from_address: 'hadeweix@outlook.com',
        account_id: 1,
        account_name: '',
        account_email: 'hadeweix@outlook.com',
      },
      { showAccountTag: true, accounts: sameLocalAccounts, tr }
    ) === '你（hadeweix@outlook.com）',
    '引用同用户名不同后缀邮箱发出的消息时应展示完整邮箱消歧'
  );
  assert(
    formatReplyQuoteSenderLabel(
      {
        direction: 'outbound',
        from_name: '',
        from_address: 'otheruser@gmail.com',
        account_id: 3,
        account_name: '',
        account_email: 'otheruser@gmail.com',
      },
      { showAccountTag: true, accounts: sameLocalAccounts, tr }
    ) === '你（otheruser）',
    '引用用户名唯一的邮箱发出的消息时仅展示极简用户名'
  );
}

// 6. 会话级引用草稿持久化：切换会话再切回自动恢复，显式清除后不再复活，且裁剪大正文
(() => {
  const createMemoryStorage = (): StorageLike & { map: Map<string, string> } => {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      removeItem: (k: string) => {
        map.delete(k);
      },
    };
  };

  const sessionMem = createMemoryStorage();
  const localMem = createMemoryStorage();
  const storages = [sessionMem, localMem];

  const longText = 'A'.repeat(1200);
  const quoted = makeBubble({
    id: 501,
    subject: '项目进度确认',
    text_body: longText,
    snippet: '请确认下周排期',
    attachments: [makeAttachment({ id: 88, message_id: 501 })],
  });

  const compact = compactQuotedMessageSnapshot(quoted);
  assert(compact.text_body.length === 600, '持久化快照应裁剪过长正文避免占用存储配额');
  assert(compact.attachments?.length === 1, '持久化快照应保留媒体附件元数据');

  writeQuotedReplyDraft('sender:alice@example.com', quoted, storages);
  assert(
    sessionMem.map.has(getQuotedReplyDraftKey('sender:alice@example.com')),
    '引用草稿应写入 sessionStorage'
  );
  assert(
    localMem.map.has(getQuotedReplyDraftKey('sender:alice@example.com')),
    '引用草稿应同步写入 localStorage'
  );

  // 切到会话 B 后再切回会话 A（内存为空时从持久化恢复，且优先命中实时消息对象）
  const restoredFromStorage = resolveEffectiveQuotedMessage(
    'sender:alice@example.com',
    {},
    [],
    storages
  );
  assert(restoredFromStorage?.id === 501, '切回原会话且消息尚未加载完时应立即恢复引用快照');
  assert(
    resolveEffectiveQuotedMessage('sender:bob@example.com', {}, [], storages) === null,
    '其他未引用的会话不得串用引用状态'
  );

  const liveMsg = makeBubble({
    id: 501,
    subject: '项目进度确认（最新）',
    snippet: '最新同步摘要',
  });
  const preferredLive = resolveEffectiveQuotedMessage(
    'sender:alice@example.com',
    {},
    [liveMsg],
    storages
  );
  assert(
    preferredLive?.subject === '项目进度确认（最新）',
    '已加载气泡流包含同 ID 消息时应优先返回最新实时对象'
  );

  // 显式清除后（无论内存或存储），切回会话不再残留引用
  clearQuotedReplyDraft('sender:alice@example.com', storages);
  assert(
    readQuotedReplyDraft('sender:alice@example.com', storages) === null,
    '清理后持久化存储中不应残留引用记录'
  );
  assert(
    resolveEffectiveQuotedMessage(
      'sender:alice@example.com',
      { 'sender:alice@example.com': null },
      [liveMsg],
      storages
    ) === null,
    '内存标记为 null 时应返回 null'
  );
})();

console.log('✓ tgReplyQuote.test.ts passed');
