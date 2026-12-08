import {
  computeBubbleContextMenuPosition,
  normalizeContextMenuLinkHref,
  resolveBubbleCopyPayload,
  resolveVisibleBubbleMenuActions,
} from '../src/utils/tgBubbleContextMenu.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 常规视口中间右击：在指针右下方展开
{
  const pos = computeBubbleContextMenuPosition({
    anchorX: 320,
    anchorY: 240,
    menuWidth: 212,
    menuHeight: 280,
    viewportWidth: 1280,
    viewportHeight: 800,
  });
  assert(pos.x === 322 && pos.y === 242, `expected (322,242), got (${pos.x},${pos.y})`);
}

// 2. 靠近视口右下角右击：自动向左上方翻转且不超出视口安全边距
{
  const pos = computeBubbleContextMenuPosition({
    anchorX: 1200,
    anchorY: 720,
    menuWidth: 212,
    menuHeight: 280,
    viewportWidth: 1280,
    viewportHeight: 800,
    margin: 10,
  });
  assert(pos.x === 986, `expected flipped x=986, got ${pos.x}`);
  assert(pos.y === 438, `expected flipped y=438, got ${pos.y}`);
}

// 3. 极窄视口兜底：不小于最小安全边距
{
  const pos = computeBubbleContextMenuPosition({
    anchorX: 4,
    anchorY: 4,
    menuWidth: 212,
    menuHeight: 280,
    viewportWidth: 240,
    viewportHeight: 300,
    margin: 10,
  });
  assert(pos.x >= 10 && pos.y >= 10, `expected clamped >=10, got (${pos.x},${pos.y})`);
}

// 4. 复制载荷优先级：存在选中文本时优先复制选区，否则回退至正文或主题
{
  const sel = resolveBubbleCopyPayload({
    selectedText: '  hello world  ',
    rawBody: 'full email body',
    subject: 'Subject',
  });
  assert(sel.isSelection && sel.text === 'hello world', '应优先返回选区文本');

  const body = resolveBubbleCopyPayload({
    selectedText: '   ',
    rawBody: 'full email body',
    subject: 'Subject',
  });
  assert(!body.isSelection && body.text === 'full email body', '空选区应回退至正文');

  const subj = resolveBubbleCopyPayload({
    selectedText: '',
    rawBody: '',
    subject: 'Only Subject',
  });
  assert(!subj.isSelection && subj.text === 'Only Subject', '无正文时应回退至主题');
}

// 5. 安全链接过滤：放行 https/mailto，拦截 javascript: 与页内锚点
assert(
  normalizeContextMenuLinkHref('https://maillite.dev/docs') === 'https://maillite.dev/docs',
  '应保留 https 链接'
);
assert(
  normalizeContextMenuLinkHref('mailto:feedback@maillite.dev') === 'mailto:feedback@maillite.dev',
  '应保留 mailto 链接'
);
assert(
  normalizeContextMenuLinkHref('javascript:alert(1)') === '',
  '应拦截 javascript 伪协议'
);
assert(
  normalizeContextMenuLinkHref('#section-2') === '',
  '应忽略页内锚点'
);

// 6. Lite 纯收件版 vs Full 完整版动作可见性物理隔离
{
  const liteActions = resolveVisibleBubbleMenuActions({
    isLite: true,
    isOutbound: false,
    hasForwardHandler: true,
    hasHTML: true,
    hasOTPCode: true,
    hasSelectedText: false,
    hasCopyableBody: true,
    hasLinkHref: false,
  });
  assert(!liteActions.reply, 'Lite 版必须隐藏回复');
  assert(!liteActions.forward, 'Lite 版必须隐藏转发');
  assert(!liteActions.translate, 'Lite 版必须隐藏翻译');
  assert(liteActions.copyOTP && liteActions.copyText && liteActions.deleteMessage, 'Lite 版应保留收件核心操作');

  const fullOutbound = resolveVisibleBubbleMenuActions({
    isLite: false,
    isOutbound: true,
    hasForwardHandler: true,
    hasHTML: false,
    hasOTPCode: false,
    hasSelectedText: true,
    hasCopyableBody: true,
    hasLinkHref: true,
  });
  assert(!fullOutbound.reply, '已发送气泡不展示回复自己');
  assert(!fullOutbound.toggleRead, '已发送气泡不展示已读/未读切换');
  assert(fullOutbound.forward && fullOutbound.translate, 'Full 版发件气泡应支持转发与翻译');
  assert(fullOutbound.copySelection && !fullOutbound.copyText, '有选区时合并为复制选中内容避免重复');
}

console.log('tgBubbleContextMenu tests passed');
