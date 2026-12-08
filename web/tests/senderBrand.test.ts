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

console.log('senderBrand tests passed');
