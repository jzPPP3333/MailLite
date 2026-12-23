import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hasExternalImageCandidateInHTML,
  resolveMailUnsubscribeState,
  resolveOneClickUnsubscribeEndpoint,
} from '../src/utils/mailUnsubscribe.ts';

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (relPath: string) =>
  fs.readFileSync(path.resolve(testsDir, relPath), 'utf8');

// 1. RFC 8058 一键退订端点与 DKIM 可信校验
{
  const validEndpoint = resolveOneClickUnsubscribeEndpoint(
    '<mailto:unsub@example.com>, <https://unsub.example.com/rfc8058?token=abc>',
    'List-Unsubscribe=One-Click'
  );
  assert.equal(validEndpoint, 'https://unsub.example.com/rfc8058?token=abc');

  const passState = resolveMailUnsubscribeState({
    list_unsubscribe: '<https://unsub.example.com/rfc8058>',
    list_unsubscribe_post: 'List-Unsubscribe=One-Click',
    dkim_status: 'pass',
  });
  assert.equal(passState.supported, true);
  assert.equal(passState.dkimTrusted, true);

  const unverifiedState = resolveMailUnsubscribeState({
    list_unsubscribe: '<https://unsub.example.com/rfc8058>',
    list_unsubscribe_post: 'List-Unsubscribe=One-Click',
    dkim_status: 'fail',
  });
  assert.equal(unverifiedState.supported, true);
  assert.equal(unverifiedState.dkimTrusted, false);

  assert.equal(
    resolveOneClickUnsubscribeEndpoint(
      '<http://insecure.example.com/unsub>',
      'List-Unsubscribe=One-Click'
    ),
    null,
    '非 HTTPS 退订链接必须拒绝'
  );
  assert.equal(
    resolveOneClickUnsubscribeEndpoint(
      '<https://user:pass@unsub.example.com/unsub>',
      'List-Unsubscribe=One-Click'
    ),
    null,
    '携带 URL 凭据的退订链接必须拒绝'
  );
  assert.equal(
    resolveOneClickUnsubscribeEndpoint(
      '<https://unsub.example.com:8443/unsub>',
      'List-Unsubscribe=One-Click'
    ),
    null,
    '非 443 端口退订链接必须拒绝'
  );
  assert.equal(
    resolveOneClickUnsubscribeEndpoint(
      '<https://unsub.example.com/unsub>',
      'List-Unsubscribe=Manual'
    ),
    null,
    '未声明 List-Unsubscribe=One-Click 时不应启用一键退订'
  );
}

// 2. 独立代理账号外链图片特征识别（排除纯 cid: / data: 内联图片误报）
{
  assert.equal(
    hasExternalImageCandidateInHTML('<p>Hello <img src="https://cdn.example.com/a.png" /></p>'),
    true
  );
  assert.equal(
    hasExternalImageCandidateInHTML(
      '<div style="background-image: url(\'https://cdn.example.com/bg.webp\')">Hi</div>'
    ),
    true
  );
  assert.equal(
    hasExternalImageCandidateInHTML(
      '<img src="data:image/gif;base64,AAA" srcset="https://cdn.example.com/2x.png 2x" />'
    ),
    true
  );
  assert.equal(
    hasExternalImageCandidateInHTML(
      '<p><img src="cid:inline-1" /><img src="data:image/png;base64,iVBOR" /></p>'
    ),
    false
  );
  assert.equal(hasExternalImageCandidateInHTML('<p>Plain HTML</p>', true), true);
  assert.equal(hasExternalImageCandidateInHTML('<p>Plain HTML</p>', false), false);
}

// 3. 全局键盘与交互 closest 安全守卫回归断言
{
  const tgShortcutsSrc = readSrc('../src/tg/useTelegramShortcuts.ts');
  const tgBubbleStreamSrc = readSrc('../src/tg/TelegramBubbleStream.tsx');
  const tgChatListSrc = readSrc('../src/tg/TelegramChatList.tsx');
  const privacyHookSrc = readSrc('../src/hooks/usePrivacyMask.ts');

  assert.ok(
    tgShortcutsSrc.includes("typeof target.closest === 'function'"),
    'useTelegramShortcuts 必须守卫 target.closest'
  );
  assert.ok(
    tgBubbleStreamSrc.includes("typeof target.closest === 'function'"),
    'TelegramBubbleStream 必须守卫 target.closest'
  );
  assert.ok(
    tgChatListSrc.includes("typeof target.closest === 'function'"),
    'TelegramChatList 必须守卫 target.closest'
  );
  assert.ok(
    privacyHookSrc.includes("typeof el.closest === 'function'"),
    'usePrivacyMask 必须守卫 el.closest'
  );
}

// 4. 双视图功能补齐与关键契约回归校验
{
  const tgAppSrc = readSrc('../src/tg/TelegramApp.tsx');
  const tgPaletteSrc = readSrc('../src/tg/TelegramCommandPalette.tsx');
  const replyDockSrc = readSrc('../src/tg/stream/TelegramReplyDock.tsx');
  const tgMsgBodySrc = readSrc('../src/tg/stream/TelegramMessageBody.tsx');
  const mobileNotifySrc = readSrc('../src/components/settings/MobileAndNotifySection.tsx');
  const settingsModalSrc = readSrc('../src/components/SettingsModal.tsx');
  const singleAccSrc = readSrc('../src/components/account/SingleAccountForm.tsx');
  const batchImportSrc = readSrc('../src/components/account/BatchImportPanel.tsx');
  const msgListSrc = readSrc('../src/components/MessageList.tsx');

  assert.ok(
    tgAppSrc.includes('<ShortcutsModal') && tgAppSrc.includes('<ShareLinksModal'),
    'TelegramApp 必须挂载 ShortcutsModal 与 ShareLinksModal'
  );
  assert.ok(
    tgAppSrc.includes('listSavedSearches') &&
      tgPaletteSrc.includes('onSaveSearch') &&
      tgPaletteSrc.includes('onDeleteSavedSearch'),
    '/tg 必须接入已保存搜索加载、创建与删除'
  );
  assert.ok(
    tgPaletteSrc.includes('listOutbox') &&
      tgPaletteSrc.includes('cancelOutbox') &&
      tgPaletteSrc.includes('batchTestAccounts'),
    'TelegramCommandPalette 必须支持待发队列查看/取消与批量验活账号'
  );
  assert.ok(
    replyDockSrc.includes('api.enqueueOutbox') &&
      replyDockSrc.includes('resolveReplyDockSenderOverride'),
    'TelegramReplyDock 必须通过 enqueueOutbox 入队并对齐 delivered_to 发件身份'
  );
  assert.ok(
    tgMsgBodySrc.includes('经账号代理加载图片') &&
      tgMsgBodySrc.includes('Load images via account proxy'),
    'TelegramMessageBody 必须为独立代理账号提供按需代拉图片胶囊按钮'
  );
  assert.ok(
    mobileNotifySrc.includes('api.testNtfy') &&
      mobileNotifySrc.includes('api.testWebhook') &&
      mobileNotifySrc.includes("dnd_start: settings.dnd_start || '22:00'") &&
      settingsModalSrc.includes("dnd_start: raw.dnd_start || '22:00'"),
    '设置面板必须补齐免打扰默认时段兜底以及 NTFY / Webhook 测试推送按钮'
  );
  assert.ok(
    singleAccSrc.includes('smtp_password') &&
      singleAccSrc.includes('has_smtp_password'),
    'SingleAccountForm 必须支持独立外部 SMTP 密码透传与 CLEAR 清空提示'
  );
  assert.ok(
    batchImportSrc.includes('无痕快查单次最多预览前 10 个账号，其余行已忽略') &&
      batchImportSrc.includes(
        'Ephemeral preview checks up to 10 accounts at once; remaining lines were skipped'
      ),
    'BatchImportPanel 必须在超 10 行无痕快查时展示明确截断提示'
  );
  assert.ok(
    msgListSrc.includes('data-classic-save-search-btn="1"'),
    'MessageList 搜索框右侧必须提供紧凑书签快捷保存/取消保存按钮'
  );
}

console.log('mailUnsubscribeAndParity tests passed');
