import {
  computeBubbleContextMenuPosition,
  extractBubbleSelectedText,
  isEditableContextMenuTarget,
  isEventTargetInsideMenu,
  normalizeContextMenuLinkHref,
  resolveBubbleCopyPayload,
  resolveVisibleBubbleMenuActions,
  shouldDismissBubbleMenuOnKeyDown,
  shouldDismissBubbleMenuOnScroll,
  shouldFetchFullDetailForForward,
  type BubbleRootElementLike,
  type SelectionDocumentLike,
  type SelectionWindowLike,
  type ShadowRootSelectionLike,
} from '../src/utils/tgBubbleContextMenu.ts';
import { buildComposePresetFromDetail } from '../src/utils/mailReply.ts';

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
  assert(!fullOutbound.jumpToReplyTarget, '未关联原邮件时不展示定位原邮件');
  assert(fullOutbound.forward && fullOutbound.translate, 'Full 版发件气泡应支持转发与翻译');
  assert(fullOutbound.copySelection && !fullOutbound.copyText, '有选区时合并为复制选中内容避免重复');

  const withReplyTarget = resolveVisibleBubbleMenuActions({
    isLite: true,
    isOutbound: false,
    hasForwardHandler: false,
    hasReplyTarget: true,
    hasHTML: false,
    hasOTPCode: false,
    hasSelectedText: false,
    hasCopyableBody: true,
    hasLinkHref: false,
  });
  assert(withReplyTarget.jumpToReplyTarget, '关联了被回复原邮件时双版本均应支持右键定位原邮件');
}

// 7. 菜单内部滚动放行 vs 外部滚动关闭（防止矮窗口 max-h-[82vh] 内部滚动关闭菜单）
{
  const menuItem = { id: 'menu-item' } as unknown as EventTarget;
  const externalList = { id: 'chat-scroll' } as unknown as EventTarget;
  const windowObj = { id: 'window' } as unknown as EventTarget;
  const menuEl = {
    contains: (node: Node | null) => {
      if (node === (windowObj as unknown as Node)) {
        throw new TypeError('not a Node');
      }
      return node === (menuItem as unknown as Node);
    },
  };

  assert(
    isEventTargetInsideMenu(menuEl as unknown as EventTarget, menuEl),
    '菜单自身滚动应识别为菜单内部'
  );
  assert(
    !shouldDismissBubbleMenuOnScroll(menuEl as unknown as EventTarget, menuEl),
    '菜单自身滚动不得关闭菜单'
  );
  assert(
    !shouldDismissBubbleMenuOnScroll(menuItem, menuEl),
    '菜单子元素滚动不得关闭菜单'
  );
  assert(
    shouldDismissBubbleMenuOnScroll(externalList, menuEl),
    '外部聊天流滚动应关闭菜单'
  );
  assert(
    shouldDismissBubbleMenuOnScroll(windowObj, menuEl),
    'window 级滚动应安全关闭菜单且不抛 TypeError'
  );
}

// 8. Escape 键关闭菜单的 IME 组合态守卫
{
  assert(
    shouldDismissBubbleMenuOnKeyDown({ key: 'Escape', isComposing: false, keyCode: 27 }),
    '普通 Escape 应关闭菜单'
  );
  assert(
    !shouldDismissBubbleMenuOnKeyDown({ key: 'Escape', isComposing: true, keyCode: 27 }),
    'IME isComposing 期间按 Escape 不得关闭菜单'
  );
  assert(
    !shouldDismissBubbleMenuOnKeyDown({ key: 'Escape', isComposing: false, keyCode: 229 }),
    'IME keyCode 229 期间按 Escape 不得关闭菜单'
  );
  assert(
    !shouldDismissBubbleMenuOnKeyDown({ key: 'Enter', isComposing: false, keyCode: 13 }),
    '非 Escape 按键不得关闭菜单'
  );
}

// 9. ShadowDOM 选区提取：防 Chromium 跨气泡串扰 + 兼容 Safari 17 / WKWebView getComposedRanges
{
  const nodeInBubbleA = { textContent: '气泡 A 的选中文字' } as unknown as Node;
  const nodeInShadowB = { textContent: 'Hello Shadow DOM World' } as unknown as Node;

  // 9a. Chromium 跨气泡串扰拦截：srB.getSelection() 返回气泡 A 文本，但 anchorNode 不在 srB 内
  {
    const srB: ShadowRootSelectionLike = {
      contains: (n) => n === nodeInShadowB,
      getSelection: () => ({
        anchorNode: nodeInBubbleA,
        toString: () => '气泡 A 的选中文字',
      }),
    };
    const bubbleBRoot: BubbleRootElementLike = {
      contains: () => false,
      querySelectorAll: () => [{ shadowRoot: srB }],
    };
    const mockWin: SelectionWindowLike = {
      getSelection: () => ({
        anchorNode: nodeInBubbleA,
        toString: () => '气泡 A 的选中文字',
      }),
    };
    assert(
      extractBubbleSelectedText(bubbleBRoot, mockWin, null) === '',
      'Chromium 跨气泡选区不得串扰到含 ShadowDOM 的气泡 B'
    );
  }

  // 9b. Chromium 气泡 B 内部 ShadowDOM 选区：anchorNode 归属 srB 正常返回
  {
    const srB: ShadowRootSelectionLike = {
      contains: (n) => n === nodeInShadowB,
      getSelection: () => ({
        anchorNode: nodeInShadowB,
        toString: () => '  Shadow DOM  ',
      }),
    };
    const bubbleBRoot: BubbleRootElementLike = {
      contains: () => false,
      querySelectorAll: () => [{ shadowRoot: srB }],
    };
    assert(
      extractBubbleSelectedText(bubbleBRoot, { getSelection: () => null }, null) ===
        'Shadow DOM',
      'Chromium 当前气泡 ShadowDOM 内选区应正确提取'
    );
  }

  // 9c. WKWebView / Safari 17+：无 sr.getSelection，通过 getComposedRanges(sr) 提取选区
  {
    const srSafari: ShadowRootSelectionLike = {
      contains: (n) => n === nodeInShadowB,
    };
    const bubbleRoot: BubbleRootElementLike = {
      contains: () => false,
      querySelectorAll: () => [{ shadowRoot: srSafari }],
    };
    const mockWin: SelectionWindowLike = {
      getSelection: () => ({
        anchorNode: null,
        toString: () => '',
        getComposedRanges: (arg: unknown) => {
          if (arg === srSafari) {
            return [
              {
                collapsed: false,
                startContainer: nodeInShadowB,
                startOffset: 6,
                endContainer: nodeInShadowB,
                endOffset: 16,
              },
            ];
          }
          return [];
        },
      }),
    };
    const mockDoc: SelectionDocumentLike = {
      createRange: () => {
        let sNode: Node | null = null;
        let sOff = 0;
        let eOff = 0;
        return {
          setStart: (n, off) => {
            sNode = n;
            sOff = off;
          },
          setEnd: (_n, off) => {
            eOff = off;
          },
          toString: () => (sNode?.textContent || '').slice(sOff, eOff),
        };
      },
    };
    assert(
      extractBubbleSelectedText(bubbleRoot, mockWin, mockDoc) === 'Shadow DOM',
      'WKWebView / Safari 17+ 应通过 getComposedRanges(sr) 正确提取 ShadowDOM 选区'
    );
  }

  // 9d. WKWebView / Safari 17+ 跨气泡串扰拦截：StaticRange 不属于当前 sr 时必须忽略
  {
    const srSafari: ShadowRootSelectionLike = {
      contains: (n) => n === nodeInShadowB,
    };
    const bubbleRoot: BubbleRootElementLike = {
      contains: () => false,
      querySelectorAll: () => [{ shadowRoot: srSafari }],
    };
    const mockWin: SelectionWindowLike = {
      getSelection: () => ({
        anchorNode: nodeInBubbleA,
        toString: () => '气泡 A 的选中文字',
        getComposedRanges: () => [
          {
            collapsed: false,
            startContainer: nodeInBubbleA,
            startOffset: 0,
            endContainer: nodeInBubbleA,
            endOffset: 4,
          },
        ],
      }),
    };
    assert(
      extractBubbleSelectedText(bubbleRoot, mockWin, null) === '',
      'getComposedRanges 返回非本气泡 ShadowRoot 节点时必须忽略'
    );
  }

  // 9e. 新版规范对象参数 getComposedRanges({ shadowRoots: [sr] }) 兼容回退
  {
    const srModern: ShadowRootSelectionLike = {
      contains: (n) => n === nodeInShadowB,
    };
    const bubbleRoot: BubbleRootElementLike = {
      contains: () => false,
      querySelectorAll: () => [{ shadowRoot: srModern }],
    };
    const mockWin: SelectionWindowLike = {
      getSelection: () => ({
        anchorNode: null,
        toString: () => '',
        getComposedRanges: (arg: unknown) => {
          const opts = arg as { shadowRoots?: unknown[] } | null;
          if (opts && Array.isArray(opts.shadowRoots) && opts.shadowRoots[0] === srModern) {
            return [
              {
                collapsed: false,
                startContainer: nodeInShadowB,
                startOffset: 0,
                endContainer: nodeInShadowB,
                endOffset: 5,
              },
            ];
          }
          return [];
        },
      }),
    };
    assert(
      extractBubbleSelectedText(bubbleRoot, mockWin, null) === 'Hello',
      '应兼容 W3C 对象参数 getComposedRanges({ shadowRoots: [sr] })'
    );
  }

  // 9f. Light DOM 普通气泡选区校验
  {
    const lightTextNode = { textContent: 'plain bubble text' } as unknown as Node;
    const bubbleRoot: BubbleRootElementLike = {
      contains: (n) => n === lightTextNode,
      querySelectorAll: () => [],
    };
    const mockWin: SelectionWindowLike = {
      getSelection: () => ({
        anchorNode: lightTextNode,
        toString: () => 'bubble text',
      }),
    };
    assert(
      extractBubbleSelectedText(bubbleRoot, mockWin, null) === 'bubble text',
      'Light DOM 气泡内选区应正常提取'
    );
  }
}

// 10. 转发前全文补拉条件（同时覆盖 text_truncated 与 html_truncated）与附件元数据透传
{
  assert(
    shouldFetchFullDetailForForward(
      { id: 101, text_truncated: true, html_truncated: false },
      {},
      {}
    ),
    'text_truncated 且未缓存时必须补拉详情'
  );
  assert(
    !shouldFetchFullDetailForForward(
      { id: 101, text_truncated: true, html_truncated: false },
      { 101: 'full text' },
      {}
    ),
    'text_truncated 已缓存且 html 未截断时无需重复拉取'
  );
  assert(
    shouldFetchFullDetailForForward(
      { id: 102, text_truncated: false, html_truncated: true },
      {},
      {}
    ),
    'html_truncated 且未缓存时必须补拉详情'
  );
  assert(
    !shouldFetchFullDetailForForward(
      { id: 102, text_truncated: false, html_truncated: true },
      {},
      { 102: '<p>full html</p>' }
    ),
    'html_truncated 已缓存且 text 未截断时无需重复拉取'
  );

  const forwardPreset = buildComposePresetFromDetail(
    {
      id: 42,
      account_id: 7,
      account_email: 'me@example.com',
      account_name: 'Me',
      folder: 'INBOX',
      uid: 1,
      message_id: '<m42@example.com>',
      direction: 'inbound',
      subject: 'Invoice Q4',
      from_name: 'Billing',
      from_address: 'billing@example.com',
      to_address: 'me@example.com',
      cc_address: '',
      snippet: 'Attached invoice',
      received_at: '2026-12-08T10:00:00Z',
      is_read: true,
      is_starred: false,
      has_attachments: true,
      text_body: 'Attached invoice full text',
      html_body: '<p>Attached invoice full text</p>',
      translated_subject: '',
      translated_body: '',
      has_translated_html: false,
      attachments: [
        {
          id: 901,
          filename: 'invoice.pdf',
          content_type: 'application/pdf',
          size: 4096,
          is_inline: false,
        },
        {
          id: 902,
          filename: 'logo.png',
          content_type: 'image/png',
          size: 1024,
          is_inline: true,
        },
      ],
    },
    'forward',
    false
  );
  assert(forwardPreset.mode === 'forward', '转发预设 mode 必须为 forward');
  assert(forwardPreset.forwardFromMsgId === 42, '转发预设必须保留 forwardFromMsgId');
  assert(
    forwardPreset.forwardedAttachmentsHint?.length === 1 &&
      forwardPreset.forwardedAttachmentsHint[0].filename === 'invoice.pdf',
    '转发预设必须保留非内联原附件提示列表'
  );
}

// 11. 表单与可编辑元素放行（含 ShadowDOM composedPath）
{
  const inputNode = { tagName: 'INPUT' } as unknown as EventTarget;
  const textareaNode = { tagName: 'TEXTAREA' } as unknown as EventTarget;
  const ceNode = {
    tagName: 'DIV',
    getAttribute: (name: string) => (name === 'contenteditable' ? 'true' : null),
  } as unknown as EventTarget;
  const ceChildNode = {
    tagName: 'SPAN',
    closest: (sel: string) => (sel.includes('contenteditable') ? ceNode : null),
  } as unknown as EventTarget;
  const plainSpan = {
    tagName: 'SPAN',
    getAttribute: () => null,
    closest: () => null,
  } as unknown as EventTarget;
  const shadowHost = {
    tagName: 'DIV',
    getAttribute: () => null,
    closest: () => null,
  } as unknown as EventTarget;

  assert(isEditableContextMenuTarget(inputNode), '应放行 input 元素');
  assert(isEditableContextMenuTarget(textareaNode), '应放行 textarea 元素');
  assert(isEditableContextMenuTarget(ceNode), '应放行 contenteditable="true" 元素');
  assert(isEditableContextMenuTarget(ceChildNode), '应放行可编辑元素内部子节点');
  assert(
    isEditableContextMenuTarget(shadowHost, [inputNode, shadowHost]),
    'ShadowDOM 内 input 应通过 composedPath 放行'
  );
  assert(!isEditableContextMenuTarget(plainSpan, [plainSpan]), '普通气泡文本不应被误放行');
}

console.log('tgBubbleContextMenu tests passed');
