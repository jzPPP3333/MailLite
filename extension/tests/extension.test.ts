/**
 * MailLite OnlyIn 悬浮接码扩展 · 单元测试
 * 使用 Node 内置 node:test + node:assert/strict（零新依赖）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveTargetPool, evaluateMagicLinkSafety, isLoopbackHttpUrl, parsePairingString } from '../src/shared/pairing.ts';
import { extractSiteTagFromHostname, generateSiteAlias } from '../src/shared/alias.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  fillOTPIntoTargets,
  findOTPTargets,
  isEmailInputCandidate,
  isOTPInputCandidate,
  resolveOTPGroupForInput,
  setControlledInputValue,
} from '../src/shared/formEngine.ts';
import { formatRelativeAge, isRadarSessionActive, rankFreshOTPHits } from '../src/shared/ranking.ts';
import type { TabRadarSnapshot } from '../src/shared/ranking.ts';
import type { OTPWaitHit } from '../src/shared/types.ts';

class MockInput {
  constructor(opts = {}) {
    this.tagName = 'INPUT';
    this.type = opts.type ?? 'text';
    this.value = '';
    this.disabled = opts.disabled ?? false;
    this.readOnly = opts.readOnly ?? false;
    this.hidden = opts.hidden ?? false;
    this.style = {};
    this.attrs = opts.attrs || {};
    this.parentNode = opts.parentNode ?? null;
    this.events = [];
    this.dispatched = [];
    this.focused = 0;
    this.rect = opts.rect || { width: 200, height: 32 };
    if (opts.maxLength !== undefined) this.maxLength = opts.maxLength;
    if (opts.inputMode !== undefined) this.inputMode = opts.inputMode;
    if (opts.name !== undefined) this.name = opts.name;
    if (opts.id !== undefined) this.id = opts.id;
    if (opts.placeholder !== undefined) this.placeholder = opts.placeholder;
    if (opts.autocomplete !== undefined) this.autocomplete = opts.autocomplete;
    if (opts.onPaste) this.onPaste = opts.onPaste;
    if (opts.form) this.form = opts.form;
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null;
  }
  hasAttribute(name) {
    return this.attrs[name] !== undefined && this.attrs[name] !== false;
  }
  getBoundingClientRect() {
    return this.rect;
  }
  focus() {
    this.focused += 1;
  }
  dispatchEvent(ev) {
    this.events.push(ev.type);
    this.dispatched.push(ev);
    if (ev.type === 'paste' && typeof this.onPaste === 'function') {
      this.onPaste(ev, this);
    }
    return true;
  }
  click() {
    this.events.push('click');
  }
  submit() {
    this.events.push('submit');
  }
}

function makeRoot(inputs) {
  return {
    querySelectorAll(selector) {
      assert.equal(selector, 'input');
      return inputs;
    },
  };
}

function withGlobal(name, value, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, name);
  const prev = globalThis[name];
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
  try {
    return fn();
  } finally {
    if (had) globalThis[name] = prev;
    else delete globalThis[name];
  }
}

// ------------------------- 1. 配对串解析 -------------------------

test('parsePairingString accepts loopback mlbot strings and bare tokens', () => {
  assert.deepEqual(parsePairingString('mlbot://127.0.0.1:18888#mhb_abc'), {
    baseUrl: 'http://127.0.0.1:18888',
    botToken: 'mhb_abc',
  });
  assert.deepEqual(parsePairingString('mlbot://localhost:18888#mhb_abc'), {
    baseUrl: 'http://localhost:18888',
    botToken: 'mhb_abc',
  });
  assert.deepEqual(parsePairingString('mlbot://[::1]:18888#mhb_abc'), {
    baseUrl: 'http://[::1]:18888',
    botToken: 'mhb_abc',
  });
  assert.deepEqual(parsePairingString('mlbot://http://127.0.0.1:18888#mhb_abc'), {
    baseUrl: 'http://127.0.0.1:18888',
    botToken: 'mhb_abc',
  });
  assert.deepEqual(parsePairingString('mlbot://http://localhost:19999#mhb_rotated-1'), {
    baseUrl: 'http://localhost:19999',
    botToken: 'mhb_rotated-1',
  });
  assert.deepEqual(parsePairingString('mlbot://localhost#mhb_abc'), {
    baseUrl: 'http://localhost:18888',
    botToken: 'mhb_abc',
  });
  assert.deepEqual(parsePairingString('  mhb_abc123  '), {
    baseUrl: '',
    botToken: 'mhb_abc123',
  });
  assert.deepEqual(parsePairingString('http://127.0.0.1:18888#mhb_abc'), {
    baseUrl: 'http://127.0.0.1:18888',
    botToken: 'mhb_abc',
  });
});

test('parsePairingString rejects public / https / malformed pairing strings', () => {
  const rejected = [
    '',
    '   ',
    'mlbot://evil.com#mhb_abc',
    'https://evil.com#mhb_abc',
    'mlbot://https://127.0.0.1:18888#mhb_abc',
    'mlbot://https://evil.com#mhb_abc',
    'mlbot://http://evil.com#mhb_abc',
    'mlbot://127.0.0.1.evil.com:18888#mhb_abc',
    'mlbot://user:pass@127.0.0.1:18888#mhb_abc',
    'mlbot://127.0.0.1:18888?token=mhb_abc#mhb_abc',
    'mlbot://127.0.0.1:18888/path#mhb_abc',
    'mlbot://127.0.0.1:18888#bad_token',
    'mlbot://127.0.0.1:18888#',
    'mlbot://127.0.0.1:18888',
    'javascript:alert(1)#mhb_abc',
    'ftp://127.0.0.1:18888#mhb_abc',
    'mht_global_token',
  ];
  for (const raw of rejected) {
    assert.equal(parsePairingString(raw), null, `should reject: ${raw}`);
  }
});

test('isLoopbackHttpUrl only allows http loopback origins', () => {
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:18888'), true);
  assert.equal(isLoopbackHttpUrl('http://localhost:18888'), true);
  assert.equal(isLoopbackHttpUrl('http://[::1]:18888'), true);
  assert.equal(isLoopbackHttpUrl('https://127.0.0.1:18888'), false);
  assert.equal(isLoopbackHttpUrl('http://evil.com:18888'), false);
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:18888?token=abc'), false);
  assert.equal(isLoopbackHttpUrl('http://127.0.0.1:18888/api'), false);
  assert.equal(isLoopbackHttpUrl(''), false);
});

// ------------------------- 2. 目标池派生 -------------------------

test('deriveTargetPool splits catch-all domains and primary emails', () => {
  const pool = deriveTargetPool('*@shop.example, dev@gmail.com, *@sub.dev');
  assert.deepEqual(pool.catchAllDomains, ['shop.example', 'sub.dev']);
  assert.deepEqual(pool.primaryEmails, ['dev@gmail.com']);
  assert.equal(pool.allowAll, false);
});

test('deriveTargetPool dedupes, lowercases domains and handles wildcard/empty', () => {
  const pool = deriveTargetPool('*@Shop.Example, *@shop.example, Dev@Gmail.com, dev@gmail.com, dev2@gmail.com');
  assert.deepEqual(pool.catchAllDomains, ['shop.example']);
  assert.deepEqual(pool.primaryEmails, ['Dev@Gmail.com', 'dev@gmail.com', 'dev2@gmail.com']);
  assert.equal(pool.allowAll, false);

  assert.deepEqual(deriveTargetPool('*'), { catchAllDomains: [], primaryEmails: [], allowAll: true });
  assert.deepEqual(deriveTargetPool(''), { catchAllDomains: [], primaryEmails: [], allowAll: true });
  assert.deepEqual(deriveTargetPool('   '), { catchAllDomains: [], primaryEmails: [], allowAll: true });

  const mixed = deriveTargetPool('*, *@shop.example, dev@gmail.com');
  assert.equal(mixed.allowAll, true);
  assert.deepEqual(mixed.catchAllDomains, ['shop.example']);
  assert.deepEqual(mixed.primaryEmails, ['dev@gmail.com']);
});

// ------------------------- 3. 站点标签与别名 -------------------------

test('extractSiteTagFromHostname strips common prefixes and TLDs', () => {
  assert.equal(extractSiteTagFromHostname('accounts.github.com'), 'github');
  assert.equal(extractSiteTagFromHostname('auth.cursor.sh'), 'cursor');
  assert.equal(extractSiteTagFromHostname('login.notion.so'), 'notion');
  assert.equal(extractSiteTagFromHostname('login.auth.github.com'), 'github');
  assert.equal(extractSiteTagFromHostname('app.my.stripe.com'), 'stripe');
  assert.equal(extractSiteTagFromHostname('www.example.com'), 'example');
  assert.equal(extractSiteTagFromHostname('Accounts.GitHub.com:443'), 'github');
  assert.equal(extractSiteTagFromHostname('127.0.0.1'), '');
  assert.equal(extractSiteTagFromHostname('localhost'), '');
  assert.equal(extractSiteTagFromHostname('[::1]'), '');
  assert.equal(extractSiteTagFromHostname('  '), '');
  assert.equal(extractSiteTagFromHostname(`${'A'.repeat(30)}.com`), 'a'.repeat(18));
  assert.equal(extractSiteTagFromHostname('bad_tag!@example.com'), 'badtagexample');
});

test('generateSiteAlias produces catchall, plus and primary variants', () => {
  const zero = () => 0;
  assert.equal(
    generateSiteAlias({ siteTag: 'github', catchAllDomain: 'shop.example', mode: 'catchall', rand: zero }),
    'github-aaaa@shop.example'
  );
  const catchall = generateSiteAlias({
    siteTag: extractSiteTagFromHostname('accounts.github.com'),
    catchAllDomain: 'shop.example',
    mode: 'catchall',
  });
  assert.match(catchall, /^github-[a-z0-9]{4}@shop\.example$/);

  assert.equal(
    generateSiteAlias({ siteTag: 'reg', catchAllDomain: 'shop.example', mode: 'catchall', rand: zero }),
    'reg-aaaa@shop.example'
  );
  assert.equal(
    generateSiteAlias({ siteTag: 'github', primaryEmail: 'dev@gmail.com', mode: 'plus' }),
    'dev+github@gmail.com'
  );
  assert.equal(
    generateSiteAlias({ siteTag: '', primaryEmail: 'dev@gmail.com', mode: 'plus', rand: zero }),
    'dev+aaaa@gmail.com'
  );
  assert.equal(
    generateSiteAlias({ siteTag: 'github', primaryEmail: 'dev@gmail.com', mode: 'primary' }),
    'dev@gmail.com'
  );
  assert.equal(generateSiteAlias({ siteTag: 'github', mode: 'catchall' }), '');
  assert.equal(generateSiteAlias({ siteTag: 'github', mode: 'plus' }), '');
  assert.equal(
    generateSiteAlias({ siteTag: 'github', catchAllDomain: '@Shop.Example', mode: 'catchall', rand: zero }),
    'github-aaaa@shop.example'
  );
});

// ------------------------- 4. Magic Link 安全评估 -------------------------

test('evaluateMagicLinkSafety rejects dangerous protocols', () => {
  for (const url of ['javascript:alert(1)', 'mailto:test@example.com', 'data:text/html,<h1>x</h1>', 'ftp://github.com/x', '', 'not a url']) {
    const res = evaluateMagicLinkSafety(url, 'github.com');
    assert.equal(res.allowed, false, `should reject ${url}`);
    assert.equal(res.sameSite, false);
  }
});

test('evaluateMagicLinkSafety distinguishes same-site and cross-site links', () => {
  const same = evaluateMagicLinkSafety('https://github.com/verify', 'accounts.github.com');
  assert.equal(same.allowed, true);
  assert.equal(same.sameSite, true);
  assert.equal(same.targetHost, 'github.com');

  const same2 = evaluateMagicLinkSafety('https://login.github.com/verify?t=1', 'github.com');
  assert.equal(same2.allowed, true);
  assert.equal(same2.sameSite, true);

  const httpOk = evaluateMagicLinkSafety('http://github.com/verify', 'github.com');
  assert.equal(httpOk.allowed, true);
  assert.equal(httpOk.sameSite, true);

  const cross = evaluateMagicLinkSafety('https://evil.example/phish', 'github.com');
  assert.equal(cross.allowed, true);
  assert.equal(cross.sameSite, false);
  assert.equal(cross.targetHost, 'evil.example');

  const suffixTrick = evaluateMagicLinkSafety('https://github.com.evil.com/x', 'github.com');
  assert.equal(suffixTrick.allowed, true);
  assert.equal(suffixTrick.sameSite, false);

  const other = evaluateMagicLinkSafety('https://notgithub.com/x', 'github.com');
  assert.equal(other.sameSite, false);
});

// ------------------------- 5. 表单引擎 -------------------------

test('isEmailInputCandidate recognizes email inputs and excludes OTP/search/password', () => {
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'email' })), true);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', name: 'login_email' })), true);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', attrs: { placeholder: '工作邮箱' } })), true);
  assert.equal(isEmailInputCandidate(new MockInput({ type: '', id: 'user-mail' })), true);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', autocomplete: 'email' })), true);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', name: 'otp_code' })), false);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'password', name: 'email' })), false);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'search', placeholder: 'mail' })), false);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', name: 'phone_mail' })), false);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', attrs: { 'aria-label': '邮箱验证码' } })), false);
  assert.equal(isEmailInputCandidate(new MockInput({ type: 'text', name: 'username' })), false);
});

test('findOTPTargets prioritizes 6-cell split inputs and fillOTPIntoTargets writes each cell with events', () => {
  const parent = { id: 'otp-box' };
  let submitCalls = 0;
  const form = {
    submit() {
      submitCalls += 1;
    },
  };
  const cells = Array.from(
    { length: 6 },
    () => new MockInput({ maxLength: 1, parentNode: parent, rect: { width: 28, height: 36 }, form })
  );
  const root = makeRoot([...cells]);

  const targets = findOTPTargets(root);
  assert.equal(targets.length, 6);
  assert.ok(targets.every((el, i) => el === cells[i]));

  const ok = withGlobal('ClipboardEvent', undefined, () => fillOTPIntoTargets('482910', targets));
  assert.equal(ok, true);
  assert.deepEqual(cells.map((c) => c.value), ['4', '8', '2', '9', '1', '0']);
  for (const cell of cells) {
    assert.ok(cell.events.includes('input'), 'each cell dispatches input event');
    assert.ok(cell.events.includes('change'), 'each cell dispatches change event');
    assert.ok(cell.events.includes('keyup'), 'each cell dispatches keyup event');
    assert.ok(!cell.events.includes('click'), 'never clicks buttons');
    assert.ok(!cell.events.includes('submit'), 'never submits');
    assert.equal(cell.focused, 1);
  }
  assert.equal(submitCalls, 0, 'never triggers form submit');
});

test('fillOTPIntoTargets prefers ClipboardEvent paste on split inputs when framework fills them', () => {
  class MockClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.clipboardData = init.clipboardData;
      this.bubbles = Boolean(init.bubbles);
    }
  }
  withGlobal('ClipboardEvent', MockClipboardEvent, () => {
    const parent = { id: 'otp-paste' };
    const cells = Array.from({ length: 6 }, () => new MockInput({ maxLength: 1, parentNode: parent, rect: { width: 28, height: 36 } }));
    for (const cell of cells) {
      cell.onPaste = (ev) => {
        const data = ev.clipboardData.getData('text/plain');
        [...data].forEach((ch, i) => {
          if (cells[i]) cells[i].value = ch;
        });
      };
    }
    const ok = fillOTPIntoTargets('123456', cells);
    assert.equal(ok, true);
    assert.deepEqual(cells.map((c) => c.value), ['1', '2', '3', '4', '5', '6']);
    assert.deepEqual(cells[0].events, ['paste']);
    for (const cell of cells) {
      assert.ok(!cell.events.includes('input'), 'no per-cell fallback needed when paste fills all cells');
      assert.ok(!cell.events.includes('change'));
    }
  });
});

test('fillOTPIntoTargets falls back to per-cell writes when paste does not fill split inputs', () => {
  class MockClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.clipboardData = init.clipboardData;
    }
  }
  withGlobal('ClipboardEvent', MockClipboardEvent, () => {
    const parent = { id: 'otp-paste-noop' };
    const cells = Array.from({ length: 4 }, () => new MockInput({ maxLength: 1, parentNode: parent, rect: { width: 30, height: 36 } }));
    const ok = fillOTPIntoTargets('4829', cells);
    assert.equal(ok, true);
    assert.deepEqual(cells.map((c) => c.value), ['4', '8', '2', '9']);
    assert.equal(cells[0].events[0], 'paste');
    for (const cell of cells) {
      assert.ok(cell.events.includes('input'));
      assert.ok(cell.events.includes('change'));
    }
  });
});

test('findOTPTargets finds autocomplete=one-time-code and generic OTP fallback', () => {
  const single = new MockInput({ autocomplete: 'one-time-code' });
  const password = new MockInput({ type: 'password', name: 'verification_code' });
  assert.deepEqual(findOTPTargets(makeRoot([password, single])), [single]);

  const fallback = new MockInput({ name: 'verification_code' });
  assert.deepEqual(findOTPTargets(makeRoot([password, fallback])), [fallback]);

  const hintedPlaceholder = new MockInput({ attrs: { placeholder: '请输入6位验证码' } });
  assert.deepEqual(findOTPTargets(makeRoot([hintedPlaceholder])), [hintedPlaceholder]);

  const hidden = new MockInput({ name: 'verification_code', rect: { width: 0, height: 0 } });
  assert.deepEqual(findOTPTargets(makeRoot([hidden])), []);
});

test('single input: ClipboardEvent paste success skips fallback; paste no-op falls back to native setter', () => {
  class MockClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.clipboardData = init.clipboardData;
    }
  }

  withGlobal('ClipboardEvent', MockClipboardEvent, () => {
    const pasted = new MockInput({ autocomplete: 'one-time-code' });
    let pasteCount = 0;
    pasted.onPaste = (ev) => {
      pasteCount += 1;
      pasted.value = ev.clipboardData.getData('text/plain');
    };
    assert.equal(fillOTPIntoTargets('778899', [pasted]), true);
    assert.equal(pasted.value, '778899');
    assert.equal(pasteCount, 1);
    assert.deepEqual(pasted.events, ['paste']);

    const noop = new MockInput({ autocomplete: 'one-time-code' });
    assert.equal(fillOTPIntoTargets('135790', [noop]), true);
    assert.equal(noop.value, '135790');
    assert.deepEqual(noop.events, ['paste', 'input', 'change', 'keyup']);
  });
});

test('setControlledInputValue prefers HTMLInputElement native setter and dispatches InputEvent/change/keyup', () => {
  class MockInputEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  class MockKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }
  class FakeHTMLInputElement {}
  Object.defineProperty(FakeHTMLInputElement.prototype, 'value', {
    configurable: true,
    get() {
      return this._nativeValue ?? '';
    },
    set(v) {
      this._nativeValue = String(v);
    },
  });

  withGlobal('HTMLInputElement', FakeHTMLInputElement, () => {
    withGlobal('InputEvent', MockInputEvent, () => {
      withGlobal('KeyboardEvent', MockKeyboardEvent, () => {
        const el = new FakeHTMLInputElement();
        el.tagName = 'INPUT';
        el.type = 'text';
        el.events = [];
        el.dispatched = [];
        el.focused = 0;
        el.focus = () => {
          el.focused += 1;
        };
        el.dispatchEvent = (ev) => {
          el.events.push(ev.type);
          el.dispatched.push(ev);
          return true;
        };
        // 覆盖实例自有属性：若引擎错误回退到 el.value = ... 会改这个自有属性
        Object.defineProperty(el, 'value', { value: 'old', writable: true, configurable: true });

        setControlledInputValue(el, '482910');
        assert.equal(el._nativeValue, '482910', 'native prototype setter must be used');
        assert.equal(el.value, 'old', 'direct own-property assignment must not be used');
        assert.deepEqual(el.events, ['input', 'change', 'keyup']);
        assert.equal(el.focused, 1);
        const inputEv = el.dispatched[0];
        assert.equal(inputEv.bubbles, true);
        assert.equal(inputEv.composed, true);
        assert.equal(inputEv.inputType, 'insertText');
        assert.equal(inputEv.data, '482910');
        const keyEv = el.dispatched[2];
        assert.equal(keyEv.key, '482910');
      });
    });
  });
});

test('setControlledInputValue falls back to el.value when HTMLInputElement is unavailable', () => {
  withGlobal('HTMLInputElement', undefined, () => {
    const el = new MockInput({ type: 'text' });
    setControlledInputValue(el, 'abc');
    assert.equal(el.value, 'abc');
    assert.deepEqual(el.events, ['input', 'change', 'keyup']);
  });
});

test('split detection requires near sibling containers and 4..8 cells', () => {
  const grandParent = { id: 'gp' };
  const parentA = { parentNode: grandParent };
  const parentB = { parentNode: grandParent };
  const cells = [
    new MockInput({ maxLength: 1, parentNode: parentA }),
    new MockInput({ maxLength: 1, parentNode: parentA }),
    new MockInput({ maxLength: 1, parentNode: parentB }),
    new MockInput({ maxLength: 1, parentNode: parentB }),
  ];
  assert.equal(findOTPTargets(makeRoot(cells)).length, 4);

  const unrelated = { id: 'lonely' };
  const nine = Array.from({ length: 9 }, () => new MockInput({ maxLength: 1, parentNode: unrelated }));
  assert.deepEqual(findOTPTargets(makeRoot(nine)), []);

  const groupA = { id: 'a' };
  const groupB = { id: 'b' };
  const twoGroups = [
    ...Array.from({ length: 6 }, () => new MockInput({ maxLength: 1, parentNode: groupA })),
    ...Array.from({ length: 6 }, () => new MockInput({ maxLength: 1, parentNode: groupB })),
  ];
  const foundGroups = findOTPTargets(makeRoot(twoGroups));
  assert.equal(foundGroups.length, 6);
  assert.ok(foundGroups.every((el) => twoGroups.slice(0, 6).includes(el)));
});

// ------------------------- 6. OTP 输入框识别与分组 -------------------------

test('isOTPInputCandidate recognizes single OTP inputs and excludes plain/hidden/readonly/disabled inputs', () => {
  assert.equal(isOTPInputCandidate(new MockInput({ autocomplete: 'one-time-code' })), true);
  assert.equal(isOTPInputCandidate(new MockInput({ name: 'verification_code' })), true);
  assert.equal(isOTPInputCandidate(new MockInput({ attrs: { placeholder: '请输入6位验证码' } })), true);

  assert.equal(isOTPInputCandidate(new MockInput({ type: 'text', name: 'username' })), false);
  assert.equal(isOTPInputCandidate(new MockInput({ type: 'password', name: 'verification_code' })), false);
  assert.equal(isOTPInputCandidate(new MockInput({ name: 'verification_code', hidden: true })), false);
  assert.equal(isOTPInputCandidate(new MockInput({ name: 'verification_code', rect: { width: 0, height: 0 } })), false);
  assert.equal(isOTPInputCandidate(new MockInput({ name: 'verification_code', readOnly: true })), false);
  assert.equal(isOTPInputCandidate(new MockInput({ name: 'verification_code', disabled: true })), false);
  assert.equal(isOTPInputCandidate(null as any), false);
});

test('isOTPInputCandidate and resolveOTPGroupForInput handle split 6-cell OTP groups', () => {
  const parent = { id: 'otp-split' };
  const cells = Array.from(
    { length: 6 },
    () => new MockInput({ maxLength: 1, parentNode: parent, rect: { width: 28, height: 36 } })
  );
  const plain = new MockInput({ type: 'text', name: 'nickname', parentNode: { id: 'other' } });
  const root = makeRoot([...cells, plain]);

  for (const cell of cells) {
    assert.equal(isOTPInputCandidate(cell, root), true);
    const group = resolveOTPGroupForInput(cell, root);
    assert.equal(group.length, 6);
    assert.ok(group.every((el, i) => el === cells[i]));
  }
  assert.equal(isOTPInputCandidate(plain, root), false);
  assert.deepEqual(resolveOTPGroupForInput(plain, root), [plain]);

  const single = new MockInput({ autocomplete: 'one-time-code' });
  const singleRoot = makeRoot([single]);
  assert.equal(isOTPInputCandidate(single, singleRoot), true);
  assert.deepEqual(resolveOTPGroupForInput(single, singleRoot), [single]);
});

// ------------------------- 7. 新鲜 OTP 排序与相对时间 -------------------------

function makeHit(overrides: Partial<OTPWaitHit> = {}): OTPWaitHit {
  return {
    update_id: 1,
    otp_code: '123456',
    verify_url: '',
    platform: '',
    from_domain: '',
    to_address: 'user@example.com',
    received_at: '2026-12-30T00:00:00.000Z',
    ttl_sec: 300,
    is_fresh: false,
    consumed: false,
    ...overrides,
  };
}

test('rankFreshOTPHits filters empty records and ranks site match > fresh > update_id desc', () => {
  const items: OTPWaitHit[] = [
    makeHit({ update_id: 1, otp_code: '', verify_url: '' }), // 空记录应被过滤
    makeHit({ update_id: 5, otp_code: '111111', from_domain: 'gitlab.com', is_fresh: true }),
    makeHit({ update_id: 3, otp_code: '222222', from_domain: 'github.com', is_fresh: false }),
    makeHit({ update_id: 8, otp_code: '333333', platform: 'GitHub', is_fresh: false }),
    makeHit({ update_id: 4, otp_code: '444444', from_domain: 'noreply@github.com', is_fresh: true }),
    makeHit({ update_id: 9, verify_url: 'https://gitlab.com/verify', from_domain: 'gitlab.com', is_fresh: true }),
  ];
  const ranked = rankFreshOTPHits(items, 'accounts.github.com', 'github');
  assert.equal(ranked.length, 3, 'default limit is 3');
  // 站点命中优先，再按 is_fresh，再按 update_id 降序
  assert.deepEqual(
    ranked.map((h) => h.update_id),
    [4, 8, 3]
  );
  assert.ok(ranked.every((h) => h.otp_code || h.verify_url));

  const limit5 = rankFreshOTPHits(items, 'accounts.github.com', 'github', 5);
  assert.deepEqual(
    limit5.map((h) => h.update_id),
    [4, 8, 3, 9, 5]
  );

  // 无站点匹配时：fresh 优先，其后 update_id 降序
  const noSite = rankFreshOTPHits(items, 'unknown.example', '', 10);
  assert.deepEqual(
    noSite.map((h) => h.update_id),
    [9, 5, 4, 8, 3]
  );
});

test('rankFreshOTPHits matches email-style from_domain and siteTag platform', () => {
  const items: OTPWaitHit[] = [
    makeHit({ update_id: 2, from_domain: 'noreply@github.com' }),
    makeHit({ update_id: 3, platform: 'github' }),
    makeHit({ update_id: 4, platform: 'gitlab' }),
  ];
  const ranked = rankFreshOTPHits(items, 'github.com', '', 2);
  assert.deepEqual(ranked.map((h) => h.update_id), [3, 2]);
});

test('formatRelativeAge formats 刚刚 / seconds / minutes / hours / days', () => {
  const now = Date.parse('2026-12-30T12:00:00.000Z');
  assert.equal(formatRelativeAge('2026-12-30T11:59:58.000Z', now), '刚刚');
  assert.equal(formatRelativeAge('2026-12-30T11:59:45.000Z', now), '15s前');
  assert.equal(formatRelativeAge('2026-12-30T11:58:00.000Z', now), '2m前');
  assert.equal(formatRelativeAge('2026-12-30T09:00:00.000Z', now), '3h前');
  assert.equal(formatRelativeAge('2026-12-28T12:00:00.000Z', now), '2d前');
  assert.equal(formatRelativeAge('2026-12-30T12:00:05.000Z', now), '刚刚', 'future timestamps degrade to 刚刚');
  assert.equal(formatRelativeAge('not-a-date', now), '');
});

// ------------------------- 8. Tab 级雷达会话跨页续接边界 -------------------------

test('isRadarSessionActive enforces listening status and deadline boundary', () => {
  const base: TabRadarSnapshot = {
    tabId: 7,
    status: 'listening',
    targetAddress: 'user@example.com',
    siteTag: 'github',
    startedAt: 1000,
    deadlineAt: 2000,
    durationSec: 1,
    baselineID: 42,
  };
  assert.equal(isRadarSessionActive(base, 1999), true);
  assert.equal(isRadarSessionActive(base, 2000), false, 'deadline is exclusive');
  assert.equal(isRadarSessionActive(base, 2500), false);
  assert.equal(isRadarSessionActive({ ...base, status: 'hit' }, 1500), false);
  assert.equal(isRadarSessionActive({ ...base, status: 'timeout' }, 1500), false);
  assert.equal(isRadarSessionActive({ ...base, deadlineAt: 0 }, 0), false);
  assert.equal(isRadarSessionActive(null, 1500), false);
  assert.equal(isRadarSessionActive(undefined, 1500), false);
});

// ------------------------- 9. 扩展清单版本与跨帧权限 -------------------------

test('manifest declares v0.2.0, all_frames content script and loopback-only host permissions', () => {
  const manifestPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const pkgPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

  assert.equal(manifest.version, '0.2.0');
  assert.equal(pkg.version, '0.2.0');
  assert.equal(manifest.manifest_version, 3);
  assert.equal(Array.isArray(manifest.content_scripts), true);
  assert.equal(manifest.content_scripts[0].all_frames, true);
  assert.ok(Array.isArray(manifest.host_permissions));
  assert.equal(manifest.host_permissions.length > 0, true);
  for (const pattern of manifest.host_permissions) {
    assert.match(String(pattern), /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:[0-9*]+)?\/\*$/, `loopback only: ${pattern}`);
  }
});
