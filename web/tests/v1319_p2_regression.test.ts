import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

// 发信弹窗重开必须复位定时发送选项，账号回退必须清空旧 identity/fromEmail
{
  const compose = src('tg/TelegramComposeModal.tsx');
  assert.ok((compose.match(/setScheduleChoice\('now'\)/g) || []).length >= 2, '重开弹窗需复位 scheduleChoice');
  assert.ok(compose.includes('setCustomSchedule(\'\')'), '重开弹窗需复位 customSchedule');
  assert.ok(compose.includes('setSelectedIdentityId(0);'), '账号回退需复位 selectedIdentityId');
  assert.ok(compose.includes('const fallbackAcc = accounts.find((a) => a.id === preferred);'), '账号回退需重算发件地址');
}

// 单账号表单切换服务商/自动识别时必须同步复位 oauthProvider
{
  const form = src('components/account/SingleAccountForm.tsx');
  assert.ok((form.match(/setOauthProvider\(/g) || []).length >= 4, '切换服务商应同步重置 oauthProvider');
}

// 批量导入按邮箱匹配验活结果并复用统一 copyText
{
  const batch = src('components/account/BatchImportPanel.tsx');
  assert.ok(batch.includes('copyText as copyTextShared'), '应复用 api/client 的 copyText');
  assert.ok(!batch.includes('navigator.clipboard.writeText'), '不应绕过宿主/HTTP 回退直接调用 clipboard');
  assert.ok(batch.includes('passedEmails.has(token)'), '仅保留通过行应按邮箱匹配而非旧索引');
}

// 分享弹窗 Esc 需 IME 合成守卫并登记模态栈标记
{
  const share = src('components/ShareLinksModal.tsx');
  assert.ok(share.includes('ev.isComposing || ev.keyCode === 229'), 'Esc 需 IME 合成守卫');
  assert.ok(share.includes('data-mh-modal-open="1"'), '需登记 data-mh-modal-open');
}

// 原信 iframe 模式无媒体统计回传时，不得显示“已加载 0 张外部图片”
{
  const detail = src('components/MessageDetail.tsx');
  assert.ok(detail.includes('mediaStats.externalLoaded > 0'), '计数文案需按 >0 分支');
  assert.ok(detail.includes('已通过该账号独立代理加载外部图片（零本机直连）'), '零计数时使用不带数字的文案');
  assert.ok(!detail.includes('`已通过该账号独立代理加载 ${mediaStats.externalLoaded} 张外部图片（零本机直连）`,\n                              `Loaded'), '不得无条件拼接 0 计数');
}
