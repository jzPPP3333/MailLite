import assert from 'node:assert/strict';
import {
  extractDistinctRecipientTarget,
  extractEmailAddresses,
  formatParticipantLabel,
  resolveMailRouteDisplay,
} from '../src/utils/mailRouteDisplay.ts';

const trZh = (zh: string) => zh;
const trEn = (_zh: string, en: string) => en;

// 1. formatParticipantLabel：去重 email <email> 与规范显示名
assert.equal(
  formatParticipantLabel('feedback@maillite.dev', 'feedback@maillite.dev'),
  'feedback@maillite.dev'
);
assert.equal(
  formatParticipantLabel('Feedback@MailLite.dev', 'feedback@maillite.dev'),
  'feedback@maillite.dev'
);
assert.equal(
  formatParticipantLabel('Alice', 'alice@example.com'),
  'Alice <alice@example.com>'
);
assert.equal(
  formatParticipantLabel('Alice <alice@example.com>', 'alice@example.com'),
  'Alice <alice@example.com>'
);
assert.equal(formatParticipantLabel('', 'bob@example.com'), 'bob@example.com');

// 2. extractDistinctRecipientTarget：忽略带显示名的同邮箱，保留别名与多人列表
assert.equal(
  extractDistinctRecipientTarget('me@gmail.com', '"Me" <me@gmail.com>'),
  ''
);
assert.equal(
  extractDistinctRecipientTarget('me@gmail.com', 'ME@GMAIL.COM'),
  ''
);
assert.equal(
  extractDistinctRecipientTarget('me@gmail.com', 'Shop <shop@mydomain.com>'),
  'shop@mydomain.com'
);
assert.equal(
  extractDistinctRecipientTarget(
    'me@gmail.com',
    'Alice <alice@x.com>, Me <me@gmail.com>'
  ),
  'alice@x.com'
);
assert.equal(
  extractDistinctRecipientTarget(
    'master@gmail.com',
    'reg01@shop.example, master@gmail.com'
  ),
  'reg01@shop.example'
);
assert.equal(
  extractDistinctRecipientTarget(
    'master@gmail.com',
    'reg01@shop.example, other@foo.com, master@gmail.com'
  ),
  'reg01@shop.example, other@foo.com'
);
assert.equal(
  extractDistinctRecipientTarget(
    'master@gmail.com',
    'master@gmail.com, MASTER@gmail.com'
  ),
  ''
);

// 3. 发件场景（复现用户截图现场：feedback@maillite.dev -> reader@example.com）
const outboundFeedback = resolveMailRouteDisplay(
  {
    direction: 'outbound',
    from_name: 'feedback@maillite.dev',
    from_address: 'feedback@maillite.dev',
    to_address: 'reader@example.com',
    account_email: 'feedback@maillite.dev',
  },
  trZh
);
assert.equal(outboundFeedback.isOutbound, true);
assert.equal(
  outboundFeedback.modalSubtitle,
  '发件号: feedback@maillite.dev · 收件人: reader@example.com'
);
assert.equal(outboundFeedback.modalSubtitle.includes('→'), false);
assert.equal(outboundFeedback.modalSubtitle.includes('收件号:'), false);
assert.equal(outboundFeedback.detail.recipientLabel, '收件人:');
assert.equal(outboundFeedback.detail.recipientPrimary, 'reader@example.com');
assert.equal(outboundFeedback.detail.originalToNote, undefined);
assert.equal(outboundFeedback.detail.outboundViaAccountNote, undefined);
assert.equal(
  outboundFeedback.badgeTooltip,
  '发件邮箱: feedback@maillite.dev · 收件人: reader@example.com（点击复制）'
);

// 4. 普通邮箱发件场景（中英文）
const outboundNormalZh = resolveMailRouteDisplay(
  {
    direction: 'outbound',
    from_name: 'me@qq.com',
    from_address: 'me@qq.com',
    to_address: 'friend@example.com',
    account_email: 'me@qq.com',
  },
  trZh
);
assert.equal(
  outboundNormalZh.modalSubtitle,
  '发件号: me@qq.com · 收件人: friend@example.com'
);
assert.equal(outboundNormalZh.detail.senderPrimary, 'me@qq.com');
assert.equal(outboundNormalZh.detail.senderEmail, undefined);
assert.equal(outboundNormalZh.detail.recipientPrimary, 'friend@example.com');

const outboundNormalEn = resolveMailRouteDisplay(
  {
    direction: 'outbound',
    from_name: 'Alice',
    from_address: 'alice@qq.com',
    to_address: 'bob@example.com',
    account_email: 'alice@qq.com',
  },
  trEn
);
assert.equal(
  outboundNormalEn.modalSubtitle,
  'From: Alice <alice@qq.com> · To: bob@example.com'
);
assert.equal(
  outboundNormalEn.badgeTooltip,
  'Sent from: alice@qq.com · To: bob@example.com (Click to copy)'
);

// 5. 发件场景：别名代发（account_email 与 from_address 不同）
const outboundAlias = resolveMailRouteDisplay(
  {
    direction: 'outbound',
    from_name: 'Sales',
    from_address: 'sales@company.com',
    to_address: 'client@example.com',
    account_email: 'smtp-relay@company.com',
  },
  trZh
);
assert.equal(
  outboundAlias.modalSubtitle,
  '发件号: Sales <sales@company.com>（经由 smtp-relay@company.com） · 收件人: client@example.com'
);
assert.equal(
  outboundAlias.detail.outboundViaAccountNote,
  '发件号: smtp-relay@company.com'
);

// 6. 普通收件场景（To 与 account_email 一致，含带显示名格式）
const inboundNormal = resolveMailRouteDisplay(
  {
    direction: 'inbound',
    from_name: 'GitHub',
    from_address: 'noreply@github.com',
    to_address: 'Me <me@gmail.com>',
    account_email: 'me@gmail.com',
  },
  trZh
);
assert.equal(inboundNormal.isOutbound, false);
assert.equal(
  inboundNormal.modalSubtitle,
  'GitHub <noreply@github.com> · 收件号: me@gmail.com'
);
assert.equal(inboundNormal.detail.recipientPrimary, 'me@gmail.com');
assert.equal(inboundNormal.detail.originalToNote, undefined);
assert.equal(
  inboundNormal.badgeTooltip,
  '收件邮箱: me@gmail.com（点击复制）'
);

// 7. 收件场景：域名转发 / 别名（To 与 account_email 不同，不使用容易混淆的 → 箭头）
const inboundForwardedZh = resolveMailRouteDisplay(
  {
    direction: 'inbound',
    from_name: 'Stripe',
    from_address: 'billing@stripe.com',
    to_address: 'shop@mydomain.com',
    account_email: 'me@gmail.com',
  },
  trZh
);
assert.equal(
  inboundForwardedZh.modalSubtitle,
  'Stripe <billing@stripe.com> · 收件号: me@gmail.com（原收件: shop@mydomain.com）'
);
assert.equal(inboundForwardedZh.modalSubtitle.includes('→'), false);
assert.equal(inboundForwardedZh.detail.recipientPrimary, 'me@gmail.com');
assert.equal(
  inboundForwardedZh.detail.originalToNote,
  '原收件: shop@mydomain.com'
);
assert.equal(
  inboundForwardedZh.badgeTooltip,
  '收件邮箱: me@gmail.com（原收件: shop@mydomain.com，点击复制）'
);

const inboundForwardedEn = resolveMailRouteDisplay(
  {
    direction: 'inbound',
    from_name: 'Stripe',
    from_address: 'billing@stripe.com',
    to_address: 'shop@mydomain.com',
    account_email: 'me@gmail.com',
  },
  trEn
);
assert.equal(
  inboundForwardedEn.modalSubtitle,
  'Stripe <billing@stripe.com> · Mailbox: me@gmail.com (To: shop@mydomain.com)'
);
assert.equal(
  inboundForwardedEn.detail.originalToNote,
  'Original To: shop@mydomain.com'
);

// 8. 发件给官方反馈机器人
const outboundToBot = resolveMailRouteDisplay(
  {
    direction: 'outbound',
    from_name: '',
    from_address: 'user@example.com',
    to_address: 'feedback@maillite.dev',
    account_email: 'user@example.com',
  },
  trZh
);
assert.equal(
  outboundToBot.modalSubtitle,
  '发件号: user@example.com · 收件人: MailLite 官方反馈 Bot <feedback@maillite.dev>'
);
assert.equal(outboundToBot.detail.recipientIsFeedbackBot, true);
assert.equal(
  outboundToBot.detail.recipientPrimary,
  'MailLite 官方反馈 Bot <feedback@maillite.dev>'
);

// 9. 收件来自官方反馈机器人
const inboundFromBot = resolveMailRouteDisplay(
  {
    direction: 'inbound',
    from_name: 'MailLite Team',
    from_address: 'feedback@maillite.dev',
    to_address: 'user@example.com',
    account_email: 'user@example.com',
  },
  trZh
);
assert.equal(inboundFromBot.detail.senderIsFeedbackBot, true);
assert.equal(
  inboundFromBot.modalSubtitle,
  'MailLite 官方反馈 Bot <feedback@maillite.dev> · 收件号: user@example.com'
);

// 10. extractEmailAddresses：基于 addressparser 处理引号内逗号/分号、Group、空 Group 与保序去重
assert.deepEqual(
  extractEmailAddresses(
    '"Doe, John" <john@x.com>; Team: a@x.com, b@y.com;, "Ops; Team" <ops@z.com>, undisclosed-recipients:;'
  ),
  ['john@x.com', 'a@x.com', 'b@y.com', 'ops@z.com']
);
assert.deepEqual(
  extractEmailAddresses(
    'Support <A@X.com>, "a, b" <b@y.com>, a@x.com; Empty Group:;'
  ),
  ['A@X.com', 'b@y.com']
);
assert.deepEqual(extractEmailAddresses(''), []);
assert.deepEqual(extractEmailAddresses('not-an-email'), []);

console.log('mailRouteDisplay.test.ts: all assertions passed');
