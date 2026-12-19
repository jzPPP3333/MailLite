import { matchSenderBrandId } from '../src/utils/senderBrand.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 合法官方域名必须命中 maillite Logo
{
  assert(
    matchSenderBrandId('feedback@maillite.dev', 'MailLite 官方反馈') ===
      'maillite',
    'feedback@maillite.dev should match maillite brand'
  );
  assert(
    matchSenderBrandId('MailLite <SUPPORT@maillite.dev>', '') === 'maillite',
    'angle-bracket maillite.dev address should match maillite brand'
  );
  assert(
    matchSenderBrandId('noreply@notify.maillite.dev', 'Notify') === 'maillite',
    'subdomain of maillite.dev should match maillite brand'
  );
}

// 2. 防钓鱼回归：外部发件人仅在显示名中冒充 MailLite 绝不能命中官方 Logo
{
  assert(
    matchSenderBrandId('attacker@evil.com', 'MailLite') === null,
    'external sender named MailLite must not spoof official logo'
  );
  assert(
    matchSenderBrandId('phish@gmail.com', 'MailLite 官方团队') === 'google',
    'gmail sender claiming MailLite name should match gmail domain, never maillite'
  );
  assert(
    matchSenderBrandId('support@fake-maillite.dev', 'MailLite Support') === null,
    'lookalike domain fake-maillite.dev must not match maillite'
  );
  assert(
    matchSenderBrandId('admin@maillite.dev.evil.com', 'MailLite Security') ===
      null,
    'prefix-spoofed domain maillite.dev.evil.com must not match maillite'
  );
  assert(
    matchSenderBrandId('', 'MailLite Official') === null,
    'display name alone without maillite.dev address must not match maillite'
  );
}

// 3. 其他第三方品牌规则保持正常
{
  assert(
    matchSenderBrandId('notifications@github.com', 'GitHub') === 'github',
    'github domain should still match github'
  );
  assert(
    matchSenderBrandId('noreply@openai.com', 'OpenAI') === 'openai',
    'openai domain should still match openai'
  );
}

// 4. iCloud Hide My Email / 隐私邮件中继转发还原真实品牌，不将第三方服务误标为 Apple 图标
{
  assert(
    matchSenderBrandId(
      'GitHub <noreply_at_github_com_a1b2c3d4_5678@icloud.com>',
      'GitHub'
    ) === 'github',
    'iCloud Hide My Email _at_github_com_ should match github instead of apple'
  );
  assert(
    matchSenderBrandId('opaque_relay_token@private.icloud.com', 'GitHub') ===
      'github',
    'private.icloud.com relay with GitHub display name should match github'
  );
  assert(
    matchSenderBrandId(
      'HeroSMS <noreply_at_herosms_com_99887766@icloud.com>',
      'HeroSMS'
    ) === null,
    'iCloud Hide My Email for unknown brand HeroSMS must fallback to initials instead of apple'
  );
  assert(
    matchSenderBrandId('relay_token@icloud.com', 'HeroSMS') === null,
    'icloud.com address with external service display name HeroSMS must not show apple logo'
  );
  assert(
    matchSenderBrandId('appleid@id.apple.com', 'Apple') === 'apple',
    'official apple.com sender should match apple'
  );
  assert(
    matchSenderBrandId('noreply@icloud.com', 'Apple 账户') === 'apple',
    'icloud.com sender with Apple official name should still match apple'
  );
  assert(
    matchSenderBrandId(
      'feedback_at_maillite_dev_1234@icloud.com',
      'MailLite'
    ) === null,
    'spoofed _at_maillite_dev_ on icloud relay must never match official maillite logo'
  );
}

console.log('senderBrand tests passed');
