import {
  isEditableEventTarget,
  matchGlobalMailShortcut,
  pickBestOTPMessageForShortcut,
} from '../src/utils/mailShortcuts.ts';
import { isEditablePrivacyTarget } from '../src/hooks/usePrivacyMask.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

// 1. Alt/Command 组合键与 ? 的匹配规则。
assert(
  matchGlobalMailShortcut({ key: 'f', code: 'KeyF', altKey: true }) ===
    'toggle_immersive',
  'Alt+F 应触发沉浸式阅读切换'
);
assert(
  matchGlobalMailShortcut({ key: 'ƒ', code: 'KeyF', altKey: true }) ===
    'toggle_immersive',
  'macOS Option+F 产生 ƒ 时仍应按 KeyF 命中'
);
assert(
  matchGlobalMailShortcut({ key: 'c', code: 'KeyC', altKey: true }) ===
    'copy_otp',
  'Alt+C 应触发一键复制验证码'
);
assert(
  matchGlobalMailShortcut({ key: 'ç', code: 'KeyC', altKey: true }) ===
    'copy_otp',
  'macOS Option+C 产生 ç 时仍应按 KeyC 命中'
);
assert(
  matchGlobalMailShortcut({ key: '?', shiftKey: true }) === 'open_shortcuts',
  '? 应打开快捷键面板'
);
assert(
  matchGlobalMailShortcut({ key: 'f', code: 'KeyF', altKey: true, ctrlKey: true }) ===
    null,
  'Alt+F 带额外 Ctrl 修饰键时不应误触'
);
assert(
  matchGlobalMailShortcut({ key: 'c', code: 'KeyC', altKey: true, shiftKey: true }) ===
    null,
  'Alt+Shift+C 不应触发复制验证码'
);
assert(
  matchGlobalMailShortcut({ key: '?', ctrlKey: true }) === null,
  '带 Ctrl 修饰键的 ? 不应触发面板'
);

// 2. 输入框、文本域、下拉框、contenteditable 以及输入法合成中均不得误触。
const inputLike = { tagName: 'INPUT' } as unknown as EventTarget;
assert(isEditableEventTarget(inputLike), 'INPUT 应识别为可编辑目标');
assert(
  isEditableEventTarget({ tagName: 'textarea' } as unknown as EventTarget),
  'textarea 应识别为可编辑目标'
);
assert(
  isEditableEventTarget({ tagName: 'select' } as unknown as EventTarget),
  'SELECT 应识别为可编辑目标'
);
assert(
  isEditableEventTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
  'isContentEditable 应识别为可编辑目标'
);
assert(
  isEditableEventTarget(
    {
      tagName: 'SPAN',
      closest: (selector: string) => (selector.includes('contenteditable') ? {} : null),
    } as unknown as EventTarget
  ),
  'contenteditable 祖先内的元素应识别为可编辑目标'
);
assert(
  isEditableEventTarget({ tagName: 'DIV' } as unknown as EventTarget, true),
  'isComposing 输入法合成期间必须视为不可触发'
);
assert(
  !isEditableEventTarget({ tagName: 'BUTTON' } as unknown as EventTarget),
  '普通按钮不应被误判为可编辑目标'
);
assert(
  !isEditableEventTarget({ addEventListener: () => {} } as unknown as EventTarget),
  'window / document 等无 closest 方法的目标不得抛异常且应返回 false'
);
assert(
  !isEditablePrivacyTarget({ addEventListener: () => {} } as unknown as EventTarget),
  'usePrivacyMask 在 window / document 等无 closest 方法目标上不得抛 TypeError'
);
assert(
  isEditablePrivacyTarget({
    tagName: 'SPAN',
    closest: (selector: string) => (selector.includes('contenteditable') ? {} : null),
  } as unknown as EventTarget),
  'usePrivacyMask 应正确识别 contenteditable 祖先内的节点'
);

// 3. 一键复制目标优先级：detail 非空验证码 > 列表最新含验证码 > 无。
const detailWithOTP = { id: 1, otp_code: ' 111111 ' };
const list = [
  { id: 2, otp_code: '', received_at: '2026-02-03T10:00:00Z' },
  { id: 3, otp_code: '333333', received_at: '2026-02-02T10:00:00Z' },
  { id: 4, otp_code: '444444', received_at: '2026-02-01T10:00:00Z' },
];
const pickedDetail = pickBestOTPMessageForShortcut(detailWithOTP, 1, list);
assert(
  pickedDetail === detailWithOTP,
  '当前 detail 含非空 otp_code 时应优先返回 detail'
);

const listWithoutDetail = [
  { id: 10, otp_code: '   ', received_at: '2026-02-05T10:00:00Z' },
  { id: 11, otp_code: '111111', received_at: '2026-02-03T10:00:00Z' },
  { id: 12, otp_code: '222222', received_at: '2026-02-04T10:00:00Z' },
];
const pickedLatest = pickBestOTPMessageForShortcut(null, 11, listWithoutDetail);
assert(
  pickedLatest?.id === 12,
  'detail 无验证码时应返回当前 messages 列表中最新一封含非空 otp_code 的邮件'
);

const orderedWithoutTime = [
  { id: 20, otp_code: 'first' },
  { id: 21, otp_code: 'second' },
];
assert(
  pickBestOTPMessageForShortcut({ id: 1, otp_code: '' }, null, orderedWithoutTime)?.id === 20,
  '列表未提供 received_at 时应保持列表原有最新在前顺序'
);
assert(
  pickBestOTPMessageForShortcut(null, null, [{ id: 30, otp_code: '' }]) === null,
  '全部邮件均无验证码时应返回 null'
);
assert(
  pickBestOTPMessageForShortcut(null, null, []) === null,
  '空列表应返回 null'
);

console.log('mailShortcuts tests passed');