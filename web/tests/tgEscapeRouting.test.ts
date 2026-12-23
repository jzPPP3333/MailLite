import assert from 'node:assert/strict';
import { resolveTelegramEscapeRoute } from '../src/utils/tgEscapeRouting.ts';

// 分享弹窗打开时按 Esc 只关闭分享弹窗，绝不继续清空当前会话/搜索/检查器
assert.equal(resolveTelegramEscapeRoute({ shareLinksOpen: true }), 'close_share_links');
assert.equal(resolveTelegramEscapeRoute({ shareLinksOpen: false }), 'continue');

console.log('tgEscapeRouting tests passed');
