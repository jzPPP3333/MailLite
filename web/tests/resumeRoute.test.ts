import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClassicResumeRoute, buildTGResumeRoute } from '../src/utils/resumeRoute.ts';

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
