import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildClassicResumeRoute,
  buildTGResumeRoute,
  nextTelegramResumeURL,
} from '../src/utils/resumeRoute.ts';

test('buildTGResumeRoute 按会话类型生成可恢复的 URL 参数', () => {
  assert.equal(buildTGResumeRoute(null), '/tg');
  assert.equal(
    buildTGResumeRoute({ kind: 'sender', senderKey: 'No-Reply@Accounts.Google.com' }),
    '/tg?sender=no-reply%40accounts.google.com'
  );
  assert.equal(buildTGResumeRoute({ kind: 'channel', accountId: 42 }), '/tg?channel=42');
  assert.equal(buildTGResumeRoute({ kind: 'otp_bot' }), '/tg?chat=otp');
  assert.equal(buildTGResumeRoute({ kind: 'sender', senderKey: '   ' }), '/tg');
});

test('buildTGResumeRoute 对带 + 号的邮箱地址做 URL 编码，防止 + 被解析成空格', () => {
  assert.equal(
    buildTGResumeRoute({ kind: 'sender', senderKey: 'user+tag@example.com' }),
    '/tg?sender=user%2Btag%40example.com'
  );
});

test('buildClassicResumeRoute 仅在有效选中邮件 id 时附带参数', () => {
  assert.equal(buildClassicResumeRoute(123), '/?ui=classic&message_id=123');
  assert.equal(buildClassicResumeRoute(null), '/');
  assert.equal(buildClassicResumeRoute(0), '/');
  assert.equal(buildClassicResumeRoute(1.5), '/');
});

// 地址栏随当前会话同步：切换会话后用 Cmd+R 重新加载不会回跳到初始 URL 里的旧会话
test('nextTelegramResumeURL 仅在 /tg 路径上返回需要替换的当前会话路由', () => {
  assert.equal(
    nextTelegramResumeURL('/tg', '?sender=linnea.chen%40studio-nord.io', '/tg?sender=marcus%40acme-infra.dev'),
    '/tg?sender=marcus%40acme-infra.dev'
  );
  assert.equal(
    nextTelegramResumeURL('/tg', '?sender=linnea.chen%40studio-nord.io', '/tg?sender=linnea.chen%40studio-nord.io'),
    null
  );
  assert.equal(nextTelegramResumeURL('/tg', '', '/tg'), null);
  assert.equal(nextTelegramResumeURL('/tg', '?chat=otp&message_id=9', '/tg?chat=otp'), '/tg?chat=otp');
  assert.equal(nextTelegramResumeURL('/', '?ui=classic&message_id=8', '/tg?sender=a%40b.com'), null);
  assert.equal(nextTelegramResumeURL('/other/tg', '', '/tg'), null);
  assert.equal(nextTelegramResumeURL('/TG', '?chat=otp', '/tg'), '/tg');
});

// 回归防线：TeleMail 消费初始 URL 后需同步地址栏，并在替换前捕获一次性 message_id；
// 经典视图恢复失效邮件需清掉选中态，避免宿主路由滞留失效 message_id。
test('TelegramApp / App 的恢复路由同步与失效清理回归断言', () => {
  const tg = readFileSync(new URL('../src/tg/TelegramApp.tsx', import.meta.url), 'utf8');
  assert.ok(tg.includes('nextTelegramResumeURL'), 'TeleMail 应使用 nextTelegramResumeURL 同步地址栏');
  assert.ok(
    /const initialFocusTarget = useMemo\(\(\) => peekFocusMessageFromLocation\(\), \[\]\)/.test(tg),
    '需在渲染期捕获一次性 message_id，避免地址栏替换后丢失定位'
  );
  assert.ok(
    /focusMessageByIdRef\.current\(initialFocusTarget\)/.test(tg),
    '初始定位应消费渲染期捕获的目标'
  );
  assert.ok(
    /window\.history\.replaceState\(window\.history\.state, '', nextURL\)/.test(tg),
    '会话变化后应 replaceState 为当前会话路由'
  );

  const classic = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(
    /clearFocusMessageFromLocation\(\);\s*\n\s*\/\/[^\n]*\n\s*if \(seq === detailReqSeqRef\.current\) \{\s*\n\s*setSelectedMessageId\(null\);/.test(classic),
    '定位失效邮件失败后需清理 selectedMessageId，避免上报失效 message_id'
  );
});
