import {
  detectMailTargetLang,
  isStaleSameLangTranslation,
} from '../src/utils/mailLanguage.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 中文为主的邮件（含夹杂英文品牌名、用户名或长 URL）应自动识别为中译英 ('en')
assert(
  detectMailTargetLang('您的家人群组已更改', '您已成功更新家庭共享设置。') === 'en',
  '纯中文邮件应译为英文'
);
assert(
  detectMailTargetLang(
    '别忘了分享您的 Spaceship 使用体验',
    '简单几句 Spaceship 使用分享，就能让其他用户安心做选择 https://www.trustpilot.com/evaluate/spaceship.com?utm_source=campaign'
  ) === 'en',
  '中夹英文品牌词与长 URL 的中文邮件应译为英文'
);
assert(
  detectMailTargetLang('kkmap已不再是您的家人群组成员', '') === 'en',
  '带英文账号前缀的中文通知邮件应译为英文'
);
assert(
  detectMailTargetLang(
    '[私信]回复：[开源自荐] vibe了个带类 TG 对话界面的多邮箱聚合收件箱 │ MailLite',
    ''
  ) === 'en',
  '带多个英文术语的中文社区通知应译为英文'
);

// 2. 英文及其他外文邮件（含开头带中文收件人称呼）应自动识别为外译中 ('zh-CN')
assert(
  detectMailTargetLang(
    '太阳, it’s been a while. Check out what’s new with Gemini',
    'Let’s get back together. Since you’ve been gone, we’ve launched Gemini Live.'
  ) === 'zh-CN',
  '开头带中文昵称的英文邮件应译为简体中文'
);
assert(
  detectMailTargetLang(
    '🟢 Introducing the Privatemode Management API',
    'Hi 伞, The Privatemode Management API is now available for Enterprise tier customers.'
  ) === 'zh-CN',
  '含单字中文问候语的英文产品更新邮件应译为简体中文'
);
assert(
  detectMailTargetLang(
    'ご注文の確認',
    'Amazon.co.jp をご利用いただきありがとうございます。発送が完了しました。'
  ) === 'zh-CN',
  '含大量汉字与假名的日文邮件应译为简体中文'
);

// 3. 旧版固定 tl=zh-CN 留下的“中译中”同语种脏缓存检测
assert(
  isStaleSameLangTranslation({
    origSubject: '您的家人群组已更改',
    origText: '您的家人群组设置已更新。',
    transSubject: '您的家人群组已更改',
    transBody: '您的家人群组设置已更新。',
  }) === true,
  '旧版中文译回中文的缓存应标记为失效需重译'
);
assert(
  isStaleSameLangTranslation({
    origSubject: '您的家人群组已更改',
    origText: '您的家人群组设置已更新。',
    transSubject: 'Your family group has changed',
    transBody: 'Your family group settings have been updated.',
  }) === false,
  '正常中译英缓存不应误判失效'
);
assert(
  isStaleSameLangTranslation({
    origSubject: 'Welcome to MailLite',
    origText: 'Your unified inbox is ready.',
    transSubject: '欢迎使用 MailLite',
    transBody: '您的聚合收件箱已就绪。',
  }) === false,
  '正常英译中缓存不应误判失效'
);

console.log('mailLanguage tests passed.');
