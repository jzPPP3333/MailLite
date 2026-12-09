import {
  formatSmartActionButtonLabel,
  resolveSmartMailActionLink,
  splitPlainTextWithLinks,
} from '../src/utils/mailActionLink.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 1. 复现真实用户反馈现场：Simular "Your box has been deleted" React Email 表格荧光绿按钮提取
const simularDeletedBoxHtml = `<!DOCTYPE html><html><body>
  <div style="display:none;max-height:0;opacity:0" data-skip-in-text="true">Your account is still active.</div>
  <table role="presentation" width="100%"><tbody><tr><td>
    <img alt="box by Simular" src="https://resend-attachments.s3.amazonaws.com/logo.png" width="153" height="24" />
    <p>Hi 太阳,</p>
    <p>Your box “main” was deleted today because it had been asleep for 14 days in a row.</p>
    <p>Your account is still active. You can create a new box any time.</p>
    <table role="presentation"><tbody><tr>
      <td data-id="__react-email-column" style="margin:0;padding:0;background:#c6ff00;border-radius:8px">
        <p style="margin:0;padding:0">
          <a href="https://box.simular.ai/box?utm_source=resend&amp;utm_medium=email&amp;utm_campaign=box-deleted&amp;utm_content=button"
             rel="noopener noreferrer nofollow"
             style="color:#0b0d0a;text-decoration:none;display:inline-block;padding:12px 22px;font-weight:700;font-size:15px;border-radius:8px"
             target="_blank">Create a new box</a>
        </p>
      </td>
    </tr></tbody></table>
    <p>Simular Team</p>
    <hr />
    <p style="font-size:12px;color:#6b6b6b">
      <a href="https://box.simular.ai/docs"><u>Docs</u></a> ·
      <a href="https://box.simular.ai/terms"><u>Terms</u></a> ·
      <a href="https://box.simular.ai/privacy"><u>Privacy</u></a>
    </p>
  </td></tr></tbody></table>
</body></html>`;

const simularRes = resolveSmartMailActionLink({
  verifyUrl: '',
  subject: 'Your box has been deleted',
  htmlBody: simularDeletedBoxHtml,
});
assert(simularRes !== null, '应从 Simular 邮件中提取出 Create a new box 按钮链接');
assert(
  simularRes?.url ===
    'https://box.simular.ai/box?utm_source=resend&utm_medium=email&utm_campaign=box-deleted&utm_content=button',
  '提取出的 URL 应准确解码 &amp; 实体'
);
assert(simularRes?.label === 'Create a new box', '提取出的按钮文案应为 Create a new box');
assert(simularRes?.isVerify === false, '业务 CTA 链接应标记 isVerify=false');
assert(
  formatSmartActionButtonLabel(simularRes!, false) === '打开 · Create a new box',
  '中文界面应格式化为「打开 · Create a new box」'
);
assert(
  formatSmartActionButtonLabel(simularRes!, true) === 'Create a new box',
  '英文界面应直接显示按钮原文「Create a new box」'
);

// 2. 已有后端 verify_url 时优先保留认证确认链接
const githubVerifyRes = resolveSmartMailActionLink({
  verifyUrl: 'https://github.com/users/alex/emails/confirm_verification/123',
  subject: '[GitHub] Please verify your device',
  htmlBody: simularDeletedBoxHtml,
});
assert(githubVerifyRes?.isVerify === true, '有 verify_url 时应优先返回 isVerify=true');
assert(
  formatSmartActionButtonLabel(githubVerifyRes!, false) === '打开确认链接',
  '认证链接在中文界面保持「打开确认链接」'
);

// 3. Google MSO 条件注释嵌套表格按钮与 Discourse <div class="footer highlight"> 按钮兼容测试
const googleSetupRes = resolveSmartMailActionLink({
  subject: 'Finish setting up your new Google Account',
  htmlBody: `<div>
    <!--[if mso]><v:roundrect><a href="https://c.gle/mso-only">Get started</a></v:roundrect><![endif]-->
    <!--[if !mso]><!-->
    <a href="https://c.gle/modern-setup?sAs=1" style="display:inline-block;mso-hide:all;text-decoration:none">
      <table role="presentation"><tr><td bgcolor="#1a73e8" style="padding:10px 24px;color:#ffffff">Get started</td></tr></table>
    </a>
    <!--<![endif]-->
    <p>This email was sent to <a href="mailto:test@gmail.com">test@gmail.com</a> · <a href="https://c.gle/unsub">unsubscribe</a></p>
  </div>`,
});
assert(
  googleSetupRes?.url === 'https://c.gle/modern-setup?sAs=1' &&
    googleSetupRes?.label === 'Get started',
  '应保留 mso-hide:all 现代客户端分支并识别嵌套表格胶囊按钮'
);

const discourseRes = resolveSmartMailActionLink({
  subject: '[私信]回复：多邮箱聚合收件箱',
  htmlBody: `<div>
    <a href="https://linux.do/u/user1">user1</a>
    <div class="footer undecorated-link-footer highlight">
      <a href="https://linux.do/t/topic/123/2" style="background-color:#006699;color:#ffffff;padding:10px 16px;display:inline-block;border-radius:6px">访问消息</a>
    </div>
    <div class="footer"><p>若要退订请<a href="https://linux.do/email/unsubscribe/xyz">点击此处</a></p></div>
  </div>`,
});
assert(discourseRes?.url === 'https://linux.do/t/topic/123/2', '应准确命中 Discourse 访问消息按钮而不被外层 highlight footer 类名误伤');
assert(
  formatSmartActionButtonLabel(discourseRes!, false) === '访问消息',
  '已带中文动作词的按钮文案不重复添加「打开 ·」前缀'
);

// 4. 严格防噪：仅含页脚协议/退订/订单号的收据或显式 <广告> 邮件绝不乱挂链接
const promoRes = resolveSmartMailActionLink({
  subject: '<广告> 佳节送惊喜，让亲友倍感特别',
  htmlBody: `<div><a href="https://www.apple.com.cn/shop/gifts" style="background:#0071e3;padding:12px 20px;display:inline-block">选购好礼</a></div>`,
});
assert(promoRes === null, '显式 <广告> 邮件不应提取顶部操作链接');

const receiptRes = resolveSmartMailActionLink({
  subject: 'Apple 提供的收据',
  htmlBody: `<div>
    <a href="https://finance-app.itunes.apple.com/account/order/MLYBHSMVH2">MLYBHSMVH2</a>
    <a href="https://getsupport.apple.com/">报告问题</a>
    <a href="https://www.apple.com/legal/privacy/">隐私政策</a>
    <a href="https://www.apple.com/legal/internet-services/itunes/">销售条款</a>
  </div>`,
});
assert(receiptRes === null, '仅含订单号与支持/隐私条款的收据邮件不应误提顶部操作链接');

// 5. 纯文本邮件 fallback 提取与纯文本裸 URL 自动链接化测试
const plainOnlyRes = resolveSmartMailActionLink({
  subject: 'Your box has been deleted',
  htmlBody: '',
  textBody:
    'Your account is still active.\n\nCreate a new box https://box.simular.ai/box?utm_source=resend&utm_content=button\n\nSimular Team',
});
assert(
  plainOnlyRes?.url === 'https://box.simular.ai/box?utm_source=resend&utm_content=button' &&
    plainOnlyRes?.label === 'Create a new box',
  '纯文本通知邮件也应支持提取引导操作链接'
);

const msPrivacyPlainRes = resolveSmartMailActionLink({
  subject: '您的一次性驗證碼',
  htmlBody: '',
  textBody:
    '您的一次性驗證碼為:555318\n\n謝謝您!\nMicrosoft 帳戶小組\n隱私權聲明: https://go.microsoft.com/fwlink/?LinkId=521839',
});
assert(
  msPrivacyPlainRes === null,
  '繁体中文隱私權聲明与微软 fwlink 不应误提为顶部操作链接'
);

const segments = splitPlainTextWithLinks(
  '请访问 https://box.simular.ai/box?id=1。详情参见 (https://en.wikipedia.org/wiki/Box_(software))！'
);
const linkSegs = segments.filter((s) => s.type === 'link');
assert(linkSegs.length === 2, '纯文本应识别出 2 个合法链接片段');
assert(
  linkSegs[0].href === 'https://box.simular.ai/box?id=1',
  '应自动剥离中文句号而不吞入 URL'
);
assert(
  linkSegs[1].href === 'https://en.wikipedia.org/wiki/Box_(software)',
  '应保留 URL 内部配对括号并剥离外层右括号与感叹号'
);

console.log('mailActionLink tests passed.');
