/**
 * 多形态网页表单识别与 React/Vue 受控回填引擎。
 * 全程不依赖模块级 DOM/Chrome 全局（运行时按需探测 HTMLInputElement / Event / ClipboardEvent），
 * 可用轻量 mock Document 在 Node 中直接单元测试。
 *
 * 安全约定：fillOTPIntoTargets 绝不自动点击 Submit 按钮，也不调用 form.submit()。
 */

type AnyEl = any;

const EMAIL_HINT_RE = /email|e-mail|mail|邮箱|邮件/i;
const EMAIL_EXCLUDE_RE = /search|otp|code|password|phone|tel|captcha|验证码|校验码|动态码/i;
const OTP_HINT_RE = /otp|verification|verify|passcode|security.?code|2fa|mfa|验证码|校验码|动态码/i;
const OTP_TYPES = new Set(['', 'text', 'tel', 'number']);
const ATTR_PROP_MAP: Record<string, string> = {
  maxlength: 'maxLength',
  inputmode: 'inputMode',
  readonly: 'readOnly',
  'aria-label': 'ariaLabel',
};

function attr(el: AnyEl, name: string): string {
  if (!el) return '';
  try {
    if (typeof el.getAttribute === 'function') {
      const v = el.getAttribute(name);
      if (v !== null && v !== undefined) return String(v);
    }
  } catch {
    // 忽略 mock 差异
  }
  const camel = ATTR_PROP_MAP[name.toLowerCase()] || name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
  const val = el[camel] !== undefined ? el[camel] : el[name];
  return val === undefined || val === null ? '' : String(val);
}

function hasFlag(el: AnyEl, prop: string): boolean {
  if (!el) return false;
  if (el[prop] === true) return true;
  const camelProp = ATTR_PROP_MAP[prop.toLowerCase()];
  if (camelProp && el[camelProp] === true) return true;
  try {
    if (typeof el.hasAttribute === 'function' && el.hasAttribute(prop)) return true;
  } catch {
    // ignore
  }
  try {
    if (typeof el.getAttribute === 'function' && el.getAttribute(prop) !== null) return true;
  } catch {
    // ignore
  }
  return false;
}

function isInputTag(el: AnyEl): boolean {
  return String(el?.tagName || '').toUpperCase() === 'INPUT';
}

function inputType(el: AnyEl): string {
  const raw = attr(el, 'type').trim().toLowerCase();
  return raw || 'text';
}

function isVisible(el: AnyEl): boolean {
  if (!el) return false;
  if (el.hidden === true) return false;
  if (attr(el, 'aria-hidden').toLowerCase() === 'true') return false;
  const style = el.style;
  if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
  if (typeof el.getBoundingClientRect === 'function') {
    try {
      const rect = el.getBoundingClientRect();
      if (rect && (Number(rect.width) <= 0 || Number(rect.height) <= 0)) return false;
    } catch {
      // 无法测量时保留可见假设
    }
  }
  return true;
}

function isUsableOtpInput(el: AnyEl): boolean {
  if (!isInputTag(el)) return false;
  if (!OTP_TYPES.has(inputType(el))) return false;
  if (hasFlag(el, 'disabled') || hasFlag(el, 'readonly')) return false;
  if (isVisible(el) === false) return false;
  return true;
}

/**
 * 识别邮箱输入框：type=email，或 text/空 且 autocomplete|name|id|placeholder|aria-label
 * 命中 email|e-mail|mail|邮箱|邮件，同时排除 search|otp|code|password|phone|tel|captcha。
 */
export function isEmailInputCandidate(el: Element | HTMLInputElement): boolean {
  const target: AnyEl = el;
  if (!isInputTag(target)) return false;
  const type = inputType(target);
  if (type === 'email') return true;
  if (type !== 'text' && type !== '') return false;
  const hay = [
    attr(target, 'autocomplete'),
    attr(target, 'name'),
    attr(target, 'id'),
    attr(target, 'placeholder'),
    attr(target, 'aria-label'),
  ]
    .join(' ')
    .toLowerCase();
  if (!hay.trim()) return false;
  if (EMAIL_EXCLUDE_RE.test(hay)) return false;
  return EMAIL_HINT_RE.test(hay);
}

function isSingleCharCell(el: AnyEl): boolean {
  const maxLen = attr(el, 'maxlength').trim();
  if (maxLen === '1') return true;
  // 某些框架把 maxlength 写成属性数组
  if (Array.isArray(el?.maxLength) && el.maxLength.length === 1 && Number(el.maxLength[0]) === 1) return true;
  const inputMode = attr(el, 'inputmode').trim().toLowerCase();
  if (inputMode === 'numeric') {
    const autocomplete = attr(el, 'autocomplete').trim().toLowerCase();
    if (autocomplete.split(/\s+/).includes('one-time-code')) return true;
    const size = Number.parseInt(attr(el, 'size') || '0', 10);
    if (size > 0 && size <= 2) return true;
    const pattern = attr(el, 'pattern').trim();
    if (pattern === '\\d' || pattern === '[0-9]' || pattern === '[0-9]{1}') return true;
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && Number(rect.width) > 0 && Number(rect.width) <= 72) return true;
      } catch {
        // ignore
      }
    }
  }
  return false;
}

function areNearSiblings(a: AnyEl, b: AnyEl): boolean {
  const pa = a?.parentNode;
  const pb = b?.parentNode;
  if (pa && pa === pb) return true;
  const ga = pa?.parentNode;
  const gb = pb?.parentNode;
  if (ga && ga === gb) return true;
  return false;
}

function isAutocompleteOneTimeCode(el: AnyEl): boolean {
  return attr(el, 'autocomplete').trim().toLowerCase().split(/\s+/).includes('one-time-code');
}

function matchesOtpHint(el: AnyEl): boolean {
  const hay = [
    attr(el, 'name'),
    attr(el, 'id'),
    attr(el, 'placeholder'),
    attr(el, 'aria-label'),
  ]
    .join(' ')
    .toLowerCase();
  return Boolean(hay.trim()) && OTP_HINT_RE.test(hay);
}

/**
 * 在 root 下查找验证码输入目标，返回输入框数组：
 * 1) 连续 4~8 个单字符输入框组（同父级或近邻容器）；
 * 2) autocomplete="one-time-code"；
 * 3) 兜底匹配 otp|verification|verify|passcode|security code|2fa|mfa|验证码 等提示的可见输入框。
 */
export function findOTPTargets(root: Document | Element | Record<string, any>): HTMLInputElement[] {
  const rootEl: AnyEl = root;
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return [];
  let all: AnyEl[] = [];
  try {
    all = Array.from(rootEl.querySelectorAll('input') as ArrayLike<unknown>);
  } catch {
    return [];
  }
  const usable = all.filter((el) => isUsableOtpInput(el));

  // 1) 连续 4~8 个单字符输入框组
  let current: AnyEl[] = [];
  let splitFound: AnyEl[] = [];
  const finalize = () => {
    if (current.length >= 4 && current.length <= 8 && splitFound.length === 0) {
      let ok = true;
      for (let i = 1; i < current.length; i += 1) {
        if (!areNearSiblings(current[i - 1], current[i])) {
          ok = false;
          break;
        }
      }
      if (ok) splitFound = current.slice();
    }
    current = [];
  };
  for (const el of usable) {
    if (isSingleCharCell(el)) {
      if (current.length > 0 && !areNearSiblings(current[current.length - 1], el)) {
        finalize();
      }
      current.push(el);
    } else {
      finalize();
    }
  }
  finalize();
  if (splitFound.length >= 4) {
    return splitFound as HTMLInputElement[];
  }

  // 2) autocomplete="one-time-code"
  const autoTarget = usable.find((el) => isAutocompleteOneTimeCode(el));
  if (autoTarget) return [autoTarget as HTMLInputElement];

  // 3) 属性兜底
  const hinted = usable.find((el) => matchesOtpHint(el));
  if (hinted) return [hinted as HTMLInputElement];

  return [];
}

function makeEventCtor(pName: string, type: string, init: Record<string, unknown>): Event {
  const ctor = (globalThis as any)[pName];
  if (typeof ctor === 'function') {
    try {
      return new ctor(type, init);
    } catch {
      // 回退到通用 Event
    }
  }
  const EventCtor = (globalThis as any).Event;
  if (typeof EventCtor === 'function') {
    try {
      return new EventCtor(type, init);
    } catch {
      // 回退到普通对象
    }
  }
  return { type, ...init } as unknown as Event;
}

function dispatchTo(target: AnyEl, ev: Event): boolean {
  if (!target || typeof target.dispatchEvent !== 'function') return false;
  try {
    target.dispatchEvent(ev);
    return true;
  } catch {
    return false;
  }
}

function writeNativeValue(el: AnyEl, value: string): void {
  let desc: PropertyDescriptor | undefined;
  try {
    const ctor = (globalThis as any).HTMLInputElement;
    if (typeof ctor === 'function' && ctor.prototype) {
      desc = Object.getOwnPropertyDescriptor(ctor.prototype, 'value');
    }
  } catch {
    desc = undefined;
  }
  if (desc && typeof desc.set === 'function') {
    try {
      desc.set.call(el, value);
      return;
    } catch {
      // 回退到直接赋值
    }
  }
  try {
    el.value = value;
  } catch {
    // ignore
  }
}

/**
 * 受控写入输入框并派发完整事件链：
 * 原生 setter -> focus -> InputEvent('input') -> Event('change') -> KeyboardEvent('keyup')。
 */
export function setControlledInputValue(el: HTMLInputElement, value: string): void {
  const target: AnyEl = el;
  if (!target) return;
  writeNativeValue(target, value);
  // 兼容 React Fiber 内部 value tracker：重置以强制 onChange 触发
  try {
    if (target._valueTracker && typeof target._valueTracker.setValue === 'function') {
      target._valueTracker.setValue('');
    }
  } catch {
    // ignore
  }
  try {
    if (typeof target.focus === 'function') target.focus();
  } catch {
    // ignore
  }
  dispatchTo(
    target,
    makeEventCtor('InputEvent', 'input', {
      bubbles: true,
      composed: true,
      inputType: 'insertText',
      data: value,
    })
  );
  dispatchTo(target, makeEventCtor('Event', 'change', { bubbles: true }));
  dispatchTo(target, makeEventCtor('KeyboardEvent', 'keyup', { bubbles: true, key: value }));
}

function buildClipboardData(code: string): any {
  const DT = (globalThis as any).DataTransfer;
  if (typeof DT === 'function') {
    try {
      const dt = new DT();
      if (typeof dt.setData === 'function') {
        dt.setData('text/plain', code);
        return dt;
      }
    } catch {
      // use plain fallback
    }
  }
  return {
    types: ['text/plain'],
    getData: (t: string) => (!t || t === 'text/plain' || t === 'text' ? code : ''),
  };
}

function tryDispatchPaste(target: AnyEl, code: string): boolean {
  const CE = (globalThis as any).ClipboardEvent;
  if (typeof CE !== 'function') return false;
  const clipboardData = buildClipboardData(code);
  let ev: any;
  try {
    ev = new CE('paste', { bubbles: true, cancelable: true, clipboardData });
  } catch {
    try {
      ev = new CE('paste', { clipboardData });
    } catch {
      return false;
    }
  }
  if (!ev.clipboardData) {
    try {
      Object.defineProperty(ev, 'clipboardData', { value: clipboardData, configurable: true });
    } catch {
      // ignore
    }
  }
  return dispatchTo(target, ev);
}

/**
 * 将验证码填入目标输入框：
 * - 拆分多格（inputs.length >= 4）：先派发 ClipboardEvent('paste')，未填满则逐格 setControlledInputValue；
 * - 单框：先派发 paste，值仍不等于 code 则 setControlledInputValue。
 * 绝不自动点击 Submit。
 */
export function fillOTPIntoTargets(code: string, targets: HTMLInputElement[]): boolean {
  const rawCode = String(code || '').trim();
  const inputs = Array.isArray(targets) ? targets.filter(Boolean) : [];
  if (!rawCode || inputs.length === 0) return false;

  if (inputs.length >= 4) {
    const first: AnyEl = inputs[0];
    const pasted = tryDispatchPaste(first, rawCode);
    const maxFill = Math.min(inputs.length, rawCode.length);
    const allFilled = () =>
      inputs
        .slice(0, maxFill)
        .every((inp, i) => String((inp as AnyEl).value ?? '') === rawCode[i]);
    if (!(pasted && allFilled())) {
      for (let i = 0; i < maxFill; i += 1) {
        setControlledInputValue(inputs[i], rawCode[i]);
      }
    }
    return allFilled();
  }

  const single: AnyEl = inputs[0];
  const pasted = tryDispatchPaste(single, rawCode);
  if (pasted && String(single.value ?? '') === rawCode) return true;
  setControlledInputValue(inputs[0], rawCode);
  return String(single.value ?? '') === rawCode;
}

/**
 * 判断元素是否为 OTP 输入候选：
 * - 不可用/不可见/disabled/readonly 或非 input 直接 false；
 * - 单个 OTP 输入框（autocomplete="one-time-code" 或匹配 OTP_HINT_RE）；
 * - 或属于 findOTPTargets 识别出的拆分 4~8 格 OTP 组中的任意一格。
 */
export function isOTPInputCandidate(el: Element | HTMLInputElement, root?: Document | Element): boolean {
  const target: AnyEl = el;
  if (!isUsableOtpInput(target)) return false;
  if (isAutocompleteOneTimeCode(target) || matchesOtpHint(target)) return true;
  const scope = root || target.ownerDocument;
  if (!scope) return false;
  const targets = findOTPTargets(scope as any);
  return targets.length >= 4 && targets.length <= 8 && targets.includes(target);
}

/**
 * 返回聚焦 OTP 输入框所属的整组输入框：
 * 若在拆分 4~8 格组内返回整组，否则仅返回 [el]。
 */
export function resolveOTPGroupForInput(el: HTMLInputElement, root?: Document | Element): HTMLInputElement[] {
  const target: AnyEl = el;
  if (!target) return [];
  const scope = root || target.ownerDocument;
  if (scope) {
    const targets = findOTPTargets(scope as any);
    if (targets.length >= 4 && targets.length <= 8 && targets.includes(target)) return targets;
  }
  return [el];
}
