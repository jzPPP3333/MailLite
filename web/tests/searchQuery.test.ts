import assert from 'node:assert/strict';
import {
  applySearchSuggestion,
  buildSearchSuggestions,
  extractSearchHighlightTerms,
  hasSearchOperatorToken,
  parseActiveSearchChips,
  removeSearchToken,
  splitHighlightSegments,
  toggleSearchOperatorToken,
  tokenizeSearchQuery,
} from '../src/utils/searchQuery.ts';

// 1. 引号与全角标点分词，且不误伤英文撇号
const tokens = tokenizeSearchQuery(`from：alice@example.org "monthly invoice" O'Brien -spam`);
assert.equal(tokens.length, 4);
assert.equal(tokens[0].value, 'from：alice@example.org');
assert.equal(tokens[1].value, 'monthly invoice');
assert.equal(tokens[1].quoted, true);
assert.equal(tokens[2].value, "O'Brien");
assert.equal(tokens[3].value, '-spam');

// 2. 高亮词提取：过滤排除项、OR、非文本算子，保留短语与文本算子值，按长度降序
const terms = extractSearchHighlightTerms(
  `from:stripe "monthly invoice" has:attachment is:unread newer_than:7d OR paypal -广告`
);
assert.deepEqual(terms, ['monthly invoice', 'stripe', 'paypal']);

// 3. 高亮切片大小写不敏感且不漏字符
const segs = splitHighlightSegments('Your Monthly Invoice from Stripe', terms);
assert.equal(
  segs.map((s) => (s.match ? `[${s.text}]` : s.text)).join(''),
  'Your [Monthly Invoice] from [Stripe]'
);

// 4. 活跃条件芯片解析与精准移除
const chips = parseActiveSearchChips(`has:attachment -is:read newer_than:7d -广告 invoice`);
assert.equal(chips.length, 4);
assert.equal(chips[0].labelZh, '含附件');
assert.equal(chips[1].labelZh, '非 已读');
assert.equal(chips[2].labelZh, '近 7 天');
assert.equal(chips[3].labelZh, '排除: 广告');
assert.equal(
  removeSearchToken(`has:attachment newer_than:7d invoice`, 'has:attachment'),
  'newer_than:7d invoice'
);

// 5. 快捷芯片切换与互斥日期替换
assert.equal(hasSearchOperatorToken('has:attachment invoice', 'has:attachment'), true);
assert.equal(
  toggleSearchOperatorToken('newer_than:7d invoice', 'newer_than:30d', [
    'newer_than:7d',
    'newer_than:30d',
  ]),
  'invoice newer_than:30d'
);
assert.equal(
  toggleSearchOperatorToken('invoice has:otp', 'has:otp'),
  'invoice'
);

// 6. 自动补全建议与插入替换
const senderSugs = buildSearchSuggestions('invoice from:ali', {
  senders: [
    { address: 'alice@example.org', name: 'Alice Dev', customName: '大房东' },
    { address: 'bob@example.org', name: 'Bob' },
  ],
});
assert.equal(senderSugs.length, 1);
assert.equal(senderSugs[0].insertText, 'from:alice@example.org');
assert.equal(
  applySearchSuggestion('invoice from:ali', senderSugs[0]),
  'invoice from:alice@example.org '
);

const opSugs = buildSearchSuggestions('new');
assert.ok(opSugs.some((s) => s.insertText === 'newer_than:'));

console.log('searchQuery tests passed');
