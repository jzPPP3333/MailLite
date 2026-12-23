export type GlobalMailShortcutAction =
  | 'toggle_immersive'
  | 'copy_otp'
  | 'open_shortcuts';

export interface ShortcutKeyEventLike {
  key: string;
  code?: string;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
}

export interface ShortcutOTPMessageLike {
  id?: number;
  otp_code?: string | null;
  received_at?: string | null;
}

/**
 * 是否处于可编辑元素或输入法合成中。
 * 全局单键 / Alt 快捷键在这些场景下必须让路，避免误触。
 */
export function isEditableEventTarget(
  target: EventTarget | null | undefined,
  isComposing = false
): boolean {
  if (isComposing) return true;
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    isComposing?: boolean;
    closest?: (selector: string) => unknown;
  };
  if (el.isComposing) return true;
  const tag = (el.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function' && el.closest('[contenteditable="true"]')) {
    return true;
  }
  return false;
}

function isExactAltCombo(ev: ShortcutKeyEventLike, codeKey: string): boolean {
  return Boolean(ev.altKey) && !ev.metaKey && !ev.ctrlKey && !ev.shiftKey &&
    (ev.code === codeKey || ev.key.toLowerCase() === codeKey.slice(-1).toLowerCase() ||
      (codeKey === 'KeyF' && ev.key === 'ƒ') ||
      (codeKey === 'KeyC' && ev.key === 'ç'));
}

/**
 * 匹配全局邮件快捷键（不受输入框焦点影响，调用方结合 isEditableEventTarget 判断）。
 * - Alt+F / Option+F：切换侧栏折叠（沉浸宽屏阅读）
 * - Alt+C / Option+C：一键复制当前或最新验证码
 * - ?：打开/关闭快捷键与搜索算子速查面板
 */
export function matchGlobalMailShortcut(
  ev: ShortcutKeyEventLike
): GlobalMailShortcutAction | null {
  if (isExactAltCombo(ev, 'KeyF')) return 'toggle_immersive';
  if (isExactAltCombo(ev, 'KeyC')) return 'copy_otp';
  if (!ev.altKey && !ev.metaKey && !ev.ctrlKey && ev.key === '?') {
    return 'open_shortcuts';
  }
  return null;
}

function hasUsableOTP(msg: ShortcutOTPMessageLike | null | undefined): boolean {
  return Boolean(msg && typeof msg.otp_code === 'string' && msg.otp_code.trim());
}

function messageTimestamp(msg: ShortcutOTPMessageLike): number | null {
  if (!msg.received_at) return null;
  const parsed = Date.parse(msg.received_at);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * 选取一键复制目标：
 * 1. 当前打开且含非空 otp_code 的 detail 优先；
 * 2. 否则取当前 messages 列表中最新一封含非空 otp_code 的邮件（未带时间时保持列表顺序）。
 */
export function pickBestOTPMessageForShortcut<T extends ShortcutOTPMessageLike>(
  detail: T | null | undefined,
  selectedId: number | null | undefined,
  messages: readonly T[] | null | undefined
): T | null {
  if (hasUsableOTP(detail)) {
    return detail as T;
  }
  const ordered = messages || [];
  let best: T | null = null;
  let bestTime: number | null = null;
  for (const msg of ordered) {
    if (!hasUsableOTP(msg)) continue;
    const ts = messageTimestamp(msg);
    if (!best) {
      best = msg;
      bestTime = ts;
      continue;
    }
    if (ts !== null && (bestTime === null || ts > bestTime)) {
      best = msg;
      bestTime = ts;
      continue;
    }
    // 同一时间戳时优先明确选中的邮件，其余情况保持列表原有“最新在前”顺序。
    if (
      ts !== null &&
      bestTime !== null &&
      ts === bestTime &&
      selectedId != null &&
      msg.id === selectedId
    ) {
      best = msg;
    }
  }
  return best;
}