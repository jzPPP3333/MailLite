import assert from 'node:assert/strict';
import {
  DEFAULT_PRIVACY_MASK_PREFS,
  applyPrivacyMaskDomAttrs,
  normalizePrivacyMaskPrefs,
  resolvePrivacyShortcutAction,
} from '../src/utils/privacyPrefs.ts';

// 1. 默认偏好：关闭隐私屏蔽，开启时默认全量遮蔽 + 柔雾模糊 + 禁悬停清晰（防录屏误泄密）
assert.deepEqual(DEFAULT_PRIVACY_MASK_PREFS, {
  enabled: false,
  scope: 'full',
  style: 'blur',
  hoverPeek: false,
  hideIndicator: false,
});

// 2. 非法输入与缺失字段安全归一化
assert.deepEqual(normalizePrivacyMaskPrefs(null), DEFAULT_PRIVACY_MASK_PREFS);
assert.deepEqual(normalizePrivacyMaskPrefs('invalid'), DEFAULT_PRIVACY_MASK_PREFS);
assert.deepEqual(
  normalizePrivacyMaskPrefs({
    enabled: 1,
    scope: 'identity',
    style: 'redact',
    hoverPeek: true,
    hideIndicator: true,
  }),
  {
    enabled: true,
    scope: 'identity',
    style: 'redact',
    hoverPeek: true,
    hideIndicator: true,
  }
);
assert.deepEqual(
  normalizePrivacyMaskPrefs({
    enabled: true,
    scope: 'unknown',
    style: 'mosaic',
  }),
  {
    enabled: true,
    scope: 'full',
    style: 'blur',
    hoverPeek: false,
    hideIndicator: false,
  }
);

// 3. DOM 属性原子写入与退出清理
const attrs = new Map<string, string>();
const mockRoot = {
  setAttribute(name: string, value: string) {
    attrs.set(name, value);
  },
  removeAttribute(name: string) {
    attrs.delete(name);
  },
} as unknown as HTMLElement;

applyPrivacyMaskDomAttrs(
  {
    enabled: true,
    scope: 'full',
    style: 'blur',
    hoverPeek: false,
    hideIndicator: false,
  },
  mockRoot
);
assert.equal(attrs.get('data-mh-privacy'), 'on');
assert.equal(attrs.get('data-mh-privacy-scope'), 'full');
assert.equal(attrs.get('data-mh-privacy-style'), 'blur');
assert.equal(attrs.get('data-mh-privacy-peek'), '0');

applyPrivacyMaskDomAttrs(
  {
    enabled: true,
    scope: 'identity',
    style: 'redact',
    hoverPeek: true,
    hideIndicator: true,
  },
  mockRoot
);
assert.equal(attrs.get('data-mh-privacy'), 'on');
assert.equal(attrs.get('data-mh-privacy-scope'), 'identity');
assert.equal(attrs.get('data-mh-privacy-style'), 'redact');
assert.equal(attrs.get('data-mh-privacy-peek'), '1');

applyPrivacyMaskDomAttrs(
  {
    enabled: false,
    scope: 'full',
    style: 'blur',
    hoverPeek: false,
    hideIndicator: false,
  },
  mockRoot
);
assert.equal(attrs.size, 0);

// 4. 快捷键解析：支持 Alt+P 开关与 Alt+Shift+P 切换范围，兼容 macOS Option+P 输出 π
assert.equal(
  resolvePrivacyShortcutAction({
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    key: 'π',
    code: 'KeyP',
  }),
  'toggle'
);
assert.equal(
  resolvePrivacyShortcutAction({
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: true,
    key: '∏',
    code: 'KeyP',
  }),
  'cycle_scope'
);
assert.equal(
  resolvePrivacyShortcutAction({
    altKey: false,
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    key: 'p',
    code: 'KeyP',
  }),
  null
);
assert.equal(
  resolvePrivacyShortcutAction({
    altKey: true,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    key: 'p',
    code: 'KeyP',
    isComposing: true,
  }),
  null
);

console.log('privacyPrefs.test.ts passed');
