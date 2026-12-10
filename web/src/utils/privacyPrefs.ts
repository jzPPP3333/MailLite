/**
 * 截屏与录屏隐私屏蔽偏好管理（零明文泄露、首帧即生效、跨标签实时同步）：
 * - scope:
 *   - 'full'     全部内容（邮箱账号、发件人/收件人、验证码、主题、摘要、正文、沙箱 HTML、附件与写信）
 *   - 'identity' 仅身份与验证码（遮蔽邮箱账号、发件人/收件人、验证码与代理地址，保留邮件排版供展示）
 * - style:
 *   - 'blur'     柔雾模糊（保留色彩层次，适合拍视频与 UI 分享）
 *   - 'redact'   安全涂抹（文本透明化 + 脱敏色块条，防止去模糊还原，适合高敏感静态截图）
 * - hoverPeek:   默认 false，防录屏鼠标滑过误泄密；按需开启后悬停单项可临时清晰
 * - hideIndicator: 开启后隐藏底部悬浮状态胶囊，便于拍摄 100% 无水印纯净画面（随时按 Alt+P 开关）
 */

export type PrivacyMaskScope = 'full' | 'identity';
export type PrivacyMaskStyle = 'blur' | 'redact';

export interface PrivacyMaskPrefs {
  enabled: boolean;
  scope: PrivacyMaskScope;
  style: PrivacyMaskStyle;
  hoverPeek: boolean;
  hideIndicator: boolean;
}

export const PRIVACY_MASK_STORAGE_KEY = 'mh_privacy_mask_v1';
export const PRIVACY_MASK_CHANGE_EVENT = 'mh:privacy-mask-change';

export const DEFAULT_PRIVACY_MASK_PREFS: PrivacyMaskPrefs = {
  enabled: false,
  scope: 'full',
  style: 'blur',
  hoverPeek: false,
  hideIndicator: false,
};

export function normalizePrivacyMaskPrefs(raw: unknown): PrivacyMaskPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PRIVACY_MASK_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  const scope: PrivacyMaskScope =
    obj.scope === 'identity' || obj.scope === 'full'
      ? obj.scope
      : DEFAULT_PRIVACY_MASK_PREFS.scope;
  const style: PrivacyMaskStyle =
    obj.style === 'redact' || obj.style === 'blur'
      ? obj.style
      : DEFAULT_PRIVACY_MASK_PREFS.style;
  return {
    enabled: Boolean(obj.enabled),
    scope,
    style,
    hoverPeek: Boolean(obj.hoverPeek),
    hideIndicator: Boolean(obj.hideIndicator),
  };
}

export function readPrivacyMaskPrefs(): PrivacyMaskPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_PRIVACY_MASK_PREFS };
  }
  try {
    const raw = localStorage.getItem(PRIVACY_MASK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PRIVACY_MASK_PREFS };
    return normalizePrivacyMaskPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_PRIVACY_MASK_PREFS };
  }
}

export function applyPrivacyMaskDomAttrs(
  prefs: PrivacyMaskPrefs,
  rootEl?: HTMLElement | null
): void {
  const target =
    rootEl ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;
  if (prefs.enabled) {
    target.setAttribute('data-mh-privacy', 'on');
    target.setAttribute('data-mh-privacy-scope', prefs.scope);
    target.setAttribute('data-mh-privacy-style', prefs.style);
    target.setAttribute('data-mh-privacy-peek', prefs.hoverPeek ? '1' : '0');
  } else {
    target.removeAttribute('data-mh-privacy');
    target.removeAttribute('data-mh-privacy-scope');
    target.removeAttribute('data-mh-privacy-style');
    target.removeAttribute('data-mh-privacy-peek');
  }
}

export function writePrivacyMaskPrefs(
  patch: Partial<PrivacyMaskPrefs>
): PrivacyMaskPrefs {
  const cur = readPrivacyMaskPrefs();
  const next = normalizePrivacyMaskPrefs({ ...cur, ...patch });
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PRIVACY_MASK_STORAGE_KEY, JSON.stringify(next));
    }
  } catch {
    // 忽略隐私浏览或存储配额异常
  }
  applyPrivacyMaskDomAttrs(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<PrivacyMaskPrefs>(PRIVACY_MASK_CHANGE_EVENT, {
        detail: next,
      })
    );
  }
  return next;
}

export function togglePrivacyMaskEnabled(): PrivacyMaskPrefs {
  const cur = readPrivacyMaskPrefs();
  return writePrivacyMaskPrefs({ enabled: !cur.enabled });
}

export function cyclePrivacyMaskScope(): PrivacyMaskPrefs {
  const cur = readPrivacyMaskPrefs();
  const nextScope: PrivacyMaskScope =
    cur.scope === 'full' ? 'identity' : 'full';
  return writePrivacyMaskPrefs({ enabled: true, scope: nextScope });
}

export function togglePrivacyMaskStyle(): PrivacyMaskPrefs {
  const cur = readPrivacyMaskPrefs();
  const nextStyle: PrivacyMaskStyle =
    cur.style === 'blur' ? 'redact' : 'blur';
  return writePrivacyMaskPrefs({ enabled: true, style: nextStyle });
}

export type PrivacyShortcutAction = 'toggle' | 'cycle_scope' | null;

export interface PrivacyKeyEventLike {
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  key: string;
  code?: string;
  isComposing?: boolean;
  keyCode?: number;
}

/**
 * 解析隐私屏蔽全局快捷键：
 * - Alt+P：一键开关隐私屏蔽（使用 code === 'KeyP' 兼容 macOS Option+P 输出 π）
 * - Alt+Shift+P：切换屏蔽范围（全部内容 / 仅身份与验证码）
 */
export function resolvePrivacyShortcutAction(
  ev: PrivacyKeyEventLike
): PrivacyShortcutAction {
  if (ev.isComposing || ev.keyCode === 229) return null;
  if (!ev.altKey || ev.metaKey || ev.ctrlKey) return null;
  const isP = ev.code === 'KeyP' || ev.key.toLowerCase() === 'p';
  if (!isP) return null;
  return ev.shiftKey ? 'cycle_scope' : 'toggle';
}
