/**
 * MailLite OnlyIn 悬浮接码助手 · Content Script
 * - 唯一宿主 div 挂载 closed Shadow DOM，零污染页面 DOM/样式
 * - 邮箱输入框内嵌 20px 选号图标 + 紧凑别名卡片（Catch-All / Plus / 主邮箱）
 * - 右上角可拖拽「灵动接码胶囊」：待命倒计时、验证码一键回填/复制、Magic Link 同源/跨站确认
 * - 绝不直接 fetch 后端，绝不接触 botToken；所有网络能力均通过 Background 代理
 */
import { extractSiteTagFromHostname, generateSiteAlias } from '../shared/alias.ts';
import { evaluateMagicLinkSafety } from '../shared/pairing.ts';
import {
  fillOTPIntoTargets,
  findOTPTargets,
  isEmailInputCandidate,
  isOTPInputCandidate,
  resolveOTPGroupForInput,
  setControlledInputValue,
} from '../shared/formEngine.ts';
import { formatRelativeAge, isRadarSessionActive } from '../shared/ranking.ts';
import type { TabRadarSnapshot } from '../shared/ranking.ts';
import type {
  ContextActionMessage,
  FillOTPInFrameMessage,
  OTPWaitHit,
  PublicPool,
  RadarPortMessage,
  RuntimeResponse,
} from '../shared/types.ts';

declare const chrome: any;

const HOST_ID = 'maillite-onlyin-floating-host';
const RADAR_DURATION_SEC = 90;
const IS_TOP_FRAME = (() => {
  try {
    return window === window.top;
  } catch {
    return false;
  }
})();

const EMPTY_POOL: PublicPool = {
  connected: false,
  botUsername: '',
  derivedPool: { catchAllDomains: [], primaryEmails: [], allowAll: true },
  autoFillOnCapture: false,
  inlineBadgeEnabled: true,
};

let pool: PublicPool = { ...EMPTY_POOL, derivedPool: { ...EMPTY_POOL.derivedPool } };
let host: HTMLDivElement;
let shadow: ShadowRoot;
let badgeEl: HTMLButtonElement;
let pillEl: HTMLDivElement;
let panelEl: HTMLDivElement | null = null;
let cardEl: HTMLDivElement | null = null;
let activeEmailInput: HTMLInputElement | null = null;
let countdownEl: HTMLSpanElement | null = null;
let quickStatus = '';
let pillPos: { left: number; top: number } | null = null;

let suggestEl: HTMLDivElement | null = null;
let suggestInput: HTMLInputElement | null = null;
let suggestOpenTimer: number | null = null;
let suggestCloseTimer: number | null = null;
let suggestRequestSeq = 0;

interface RadarState {
  phase: 'idle' | 'listening' | 'hit' | 'timeout' | 'error';
  targetAddress: string;
  siteTag: string;
  deadline: number;
  startedAt: number;
  port: any | null;
  timer: number | null;
  hit: OTPWaitHit | null;
  error: string;
  notice: string;
  consumedSent: boolean;
}

let radar: RadarState = {
  phase: 'idle',
  targetAddress: '',
  siteTag: '',
  deadline: 0,
  startedAt: 0,
  port: null,
  timer: null,
  hit: null,
  error: '',
  notice: '',
  consumedSent: false,
};

// ------------------------- 基础 DOM 工具 -------------------------

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function makeButton(label: string, onClick: () => void, variant?: 'primary' | 'ghost' | 'danger'): HTMLButtonElement {
  const btn = h('button', `ml-btn${variant ? ` ml-btn-${variant}` : ''}`, label);
  btn.type = 'button';
  btn.addEventListener('mousedown', (e) => {
    // 避免抢走页面输入框焦点
    e.preventDefault();
  });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return btn;
}

async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 回退 execCommand
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
    document.documentElement.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

function sendRuntime<T>(message: unknown, cb: (resp: RuntimeResponse<T> | null, err: string | null) => void): void {
  try {
    chrome.runtime.sendMessage(message, (resp: RuntimeResponse<T> | undefined) => {
      const lastErr = chrome.runtime.lastError;
      if (lastErr) {
        cb(null, String(lastErr.message || '扩展后台未响应'));
        return;
      }
      cb(resp || null, null);
    });
  } catch (err) {
    cb(null, err instanceof Error ? err.message : String(err));
  }
}

function sendRuntimeAsync<T>(message: unknown): Promise<{ resp: RuntimeResponse<T> | null; err: string | null }> {
  return new Promise((resolve) => {
    sendRuntime<T>(message, (resp, err) => resolve({ resp, err }));
  });
}

// ------------------------- 样式（自包含） -------------------------

function buildStyle(): string {
  return `
:host { all: initial; }
.ml-badge, .ml-card, .ml-pill, .ml-panel, .ml-suggest {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --ml-bg: #ffffff;
  --ml-fg: #1d1d1f;
  --ml-muted: #6e6e73;
  --ml-border: rgba(0, 0, 0, 0.12);
  --ml-shadow: 0 10px 28px rgba(0, 0, 0, 0.18);
  --ml-accent: #059669;
  --ml-accent-soft: rgba(5, 150, 105, 0.12);
  --ml-card: #f6f6f8;
  --ml-amber: #b45309;
  --ml-amber-bg: rgba(245, 158, 11, 0.16);
  --ml-danger: #dc2626;
  --ml-danger-bg: rgba(220, 38, 38, 0.12);
  color: var(--ml-fg);
  box-sizing: border-box;
}
@media (prefers-color-scheme: dark) {
  .ml-badge, .ml-card, .ml-pill, .ml-panel, .ml-suggest {
    --ml-bg: #1c1c1e;
    --ml-fg: #f5f5f7;
    --ml-muted: #a1a1a6;
    --ml-border: rgba(255, 255, 255, 0.14);
    --ml-shadow: 0 10px 30px rgba(0, 0, 0, 0.55);
    --ml-accent: #34d399;
    --ml-accent-soft: rgba(52, 211, 153, 0.16);
    --ml-card: #2c2c2e;
    --ml-amber: #fbbf24;
    --ml-amber-bg: rgba(251, 191, 36, 0.16);
    --ml-danger: #f87171;
    --ml-danger-bg: rgba(248, 113, 113, 0.16);
  }
}
.ml-badge {
  position: fixed;
  width: 20px;
  height: 20px;
  padding: 0;
  margin: 0;
  border-radius: 6px;
  border: 1px solid var(--ml-border);
  background: var(--ml-bg);
  color: var(--ml-accent);
  font-size: 12px;
  line-height: 1;
  display: none;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  pointer-events: auto;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
  z-index: 2147483646;
}
.ml-badge:hover { transform: scale(1.06); }
.ml-card {
  position: fixed;
  width: 292px;
  max-width: calc(100vw - 16px);
  background: var(--ml-bg);
  border: 1px solid var(--ml-border);
  border-radius: 14px;
  box-shadow: var(--ml-shadow);
  padding: 12px;
  pointer-events: auto;
  z-index: 2147483646;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ml-card-title { font-size: 12.5px; font-weight: 700; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ml-card-sub { font-size: 10.5px; color: var(--ml-muted); word-break: break-all; }
.ml-tag-row { display: flex; align-items: center; gap: 6px; }
.ml-tag-label { font-size: 10.5px; color: var(--ml-muted); flex: none; }
.ml-tag-input {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  padding: 4px 7px;
  border-radius: 7px;
  border: 1px solid var(--ml-border);
  background: var(--ml-card);
  color: var(--ml-fg);
  outline: none;
  pointer-events: auto;
}
.ml-tag-input:focus { border-color: var(--ml-accent); }
.ml-options { display: flex; flex-direction: column; gap: 5px; max-height: 210px; overflow-y: auto; }
.ml-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  text-align: left;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid var(--ml-border);
  background: var(--ml-card);
  color: var(--ml-fg);
  cursor: pointer;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  pointer-events: auto;
}
.ml-option:hover { border-color: var(--ml-accent); background: var(--ml-accent-soft); }
.ml-option-kind {
  flex: none;
  font-family: inherit;
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--ml-accent-soft);
  color: var(--ml-accent);
}
.ml-option-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ml-hint { font-size: 11px; color: var(--ml-muted); line-height: 1.5; }
.ml-pill {
  position: fixed;
  top: 16px;
  right: 16px;
  min-width: 230px;
  max-width: 340px;
  background: var(--ml-bg);
  border: 1px solid var(--ml-border);
  border-radius: 15px;
  box-shadow: var(--ml-shadow);
  padding: 10px 12px;
  pointer-events: auto;
  z-index: 2147483647;
  display: none;
  flex-direction: column;
  gap: 8px;
  touch-action: none;
}
.ml-pill-head { display: flex; align-items: center; gap: 7px; font-size: 12px; font-weight: 600; cursor: grab; }
.ml-pill-head:active { cursor: grabbing; }
.ml-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ml-accent); flex: none; }
.ml-dot.pulse { animation: ml-pulse 1.4s ease-in-out infinite; }
@keyframes ml-pulse {
  0% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0.55); opacity: 1; }
  70% { box-shadow: 0 0 0 7px rgba(16, 185, 129, 0); opacity: 0.75; }
  100% { box-shadow: 0 0 0 0 rgba(16, 185, 129, 0); opacity: 1; }
}
.ml-pill-text { font-size: 11.5px; color: var(--ml-fg); line-height: 1.45; word-break: break-all; }
.ml-pill-muted { font-size: 10.5px; color: var(--ml-muted); word-break: break-all; }
.ml-countdown { font-variant-numeric: tabular-nums; font-weight: 700; color: var(--ml-accent); }
.ml-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 27px;
  font-weight: 800;
  letter-spacing: 0.16em;
  line-height: 1.15;
  color: var(--ml-fg);
  user-select: text;
}
.ml-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.ml-btn {
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 8px;
  border: 1px solid var(--ml-border);
  background: var(--ml-card);
  color: var(--ml-fg);
  cursor: pointer;
  pointer-events: auto;
  line-height: 1.4;
}
.ml-btn:hover { border-color: var(--ml-accent); }
.ml-btn-primary { background: var(--ml-accent); border-color: var(--ml-accent); color: #ffffff; }
.ml-btn-primary:hover { filter: brightness(1.06); }
.ml-btn-ghost { background: transparent; }
.ml-btn-danger { color: var(--ml-danger); border-color: var(--ml-danger-bg); background: var(--ml-danger-bg); }
.ml-badge-same {
  display: inline-block;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ml-accent-soft);
  color: var(--ml-accent);
}
.ml-badge-cross {
  display: inline-block;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--ml-amber-bg);
  color: var(--ml-amber);
}
.ml-notice { font-size: 10.5px; color: var(--ml-accent); font-weight: 600; }
.ml-error { font-size: 10.5px; color: var(--ml-danger); }
.ml-panel {
  position: fixed;
  top: 16px;
  right: 16px;
  width: 260px;
  background: var(--ml-bg);
  border: 1px solid var(--ml-border);
  border-radius: 15px;
  box-shadow: var(--ml-shadow);
  padding: 12px;
  pointer-events: auto;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.ml-panel-head { display: flex; align-items: center; gap: 7px; font-size: 12.5px; font-weight: 700; }
.ml-panel-status { font-size: 10.5px; color: var(--ml-muted); line-height: 1.45; word-break: break-all; }
.ml-suggest {
  position: fixed;
  display: none;
  align-items: center;
  gap: 6px;
  max-width: calc(100vw - 16px);
  padding: 6px 7px;
  border-radius: 11px;
  border: 1px solid var(--ml-border);
  background: var(--ml-bg);
  box-shadow: var(--ml-shadow);
  pointer-events: auto;
  z-index: 2147483647;
}
.ml-suggest-list { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ml-suggest-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: 8px;
  border: 1px solid var(--ml-border);
  background: var(--ml-card);
  color: var(--ml-fg);
  cursor: pointer;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: auto;
}
.ml-suggest-item:hover { border-color: var(--ml-accent); background: var(--ml-accent-soft); }
.ml-suggest-radar { flex: none; }
`;
}

// ------------------------- 邮箱输入框内嵌选号 -------------------------

function positionBadge(): void {
  if (!activeEmailInput || !badgeEl || !activeEmailInput.isConnected) {
    if (badgeEl) badgeEl.style.display = 'none';
    return;
  }
  let rect: DOMRect;
  try {
    rect = activeEmailInput.getBoundingClientRect();
  } catch {
    badgeEl.style.display = 'none';
    return;
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    badgeEl.style.display = 'none';
    return;
  }
  const top = Math.max(2, Math.min(window.innerHeight - 22, Math.round(rect.top + rect.height / 2 - 10)));
  const left = Math.max(2, Math.min(window.innerWidth - 22, Math.round(rect.right - 24)));
  badgeEl.style.top = `${top}px`;
  badgeEl.style.left = `${left}px`;
  badgeEl.style.display = 'flex';
}

function showBadgeIfEligible(): void {
  if (!pool.inlineBadgeEnabled || !activeEmailInput) {
    hideBadge();
    return;
  }
  positionBadge();
}

function hideBadge(): void {
  if (badgeEl) badgeEl.style.display = 'none';
}

function closeAliasCard(): void {
  if (cardEl) {
    cardEl.remove();
    cardEl = null;
  }
}

function currentSiteTag(): string {
  return extractSiteTagFromHostname(window.location.hostname) || 'reg';
}

function positionCardNearInput(card: HTMLDivElement, input: HTMLInputElement): void {
  let rect: DOMRect;
  try {
    rect = input.getBoundingClientRect();
  } catch {
    return;
  }
  if (!rect || rect.width <= 0) return;
  const width = 292;
  const viewportW = window.innerWidth || 1024;
  const viewportH = window.innerHeight || 768;
  let left = Math.round(rect.left);
  if (left + width > viewportW - 8) left = Math.max(8, viewportW - width - 8);
  let top = Math.round(rect.bottom + 6);
  const estimated = 230;
  if (top + estimated > viewportH - 8) {
    top = Math.max(8, Math.round(rect.top - estimated - 6));
  }
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function chooseAliasValue(alias: string, input: HTMLInputElement, tag: string): void {
  setControlledInputValue(input, alias);
  void copyText(alias);
  closeAliasCard();
  hideBadge();
  startRadar(alias, tag);
}

function renderAliasOptionList(listEl: HTMLDivElement, input: HTMLInputElement, tag: string): void {
  listEl.replaceChildren();
  const options: Array<{ kind: string; value: string }> = [];
  const derived = pool.derivedPool || EMPTY_POOL.derivedPool;
  for (const domain of derived.catchAllDomains) {
    const alias = generateSiteAlias({ siteTag: tag, catchAllDomain: domain, mode: 'catchall' });
    if (alias) options.push({ kind: 'Catch-All', value: alias });
  }
  for (const primary of derived.primaryEmails) {
    const plus = generateSiteAlias({ siteTag: tag, primaryEmail: primary, mode: 'plus' });
    if (plus) options.push({ kind: 'Plus', value: plus });
  }
  for (const primary of derived.primaryEmails) {
    const raw = generateSiteAlias({ siteTag: tag, primaryEmail: primary, mode: 'primary' });
    if (raw) options.push({ kind: '主邮箱', value: raw });
  }
  if (options.length === 0) {
    listEl.appendChild(
      h(
        'div',
        'ml-hint',
        '当前子 Bot 白名单暂未配置 Catch-All 域名或主邮箱。请先到 MailLite /tg 新建子 Bot（如白名单填 *@your-domain.com, you@example.com）。'
      )
    );
    return;
  }
  for (const opt of options) {
    const btn = h('button', 'ml-option');
    btn.type = 'button';
    btn.title = opt.value;
    const kind = h('span', 'ml-option-kind', opt.kind);
    const text = h('span', 'ml-option-text', opt.value);
    btn.appendChild(kind);
    btn.appendChild(text);
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      chooseAliasValue(opt.value, input, tag);
    });
    listEl.appendChild(btn);
  }
}

function openAliasCard(input: HTMLInputElement): void {
  closeAliasCard();
  closeQuickPanel();
  const card = h('div', 'ml-card');
  cardEl = card;

  const normalizeTag = (raw: string): string => {
    const cleaned = (raw || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 18);
    return cleaned || 'reg';
  };

  const tagRow = h('div', 'ml-tag-row');
  tagRow.appendChild(h('span', 'ml-tag-label', '站点前缀'));
  const tagInput = h('input', 'ml-tag-input');
  tagInput.type = 'text';
  tagInput.value = currentSiteTag();
  tagInput.placeholder = 'github';
  tagInput.spellcheck = false;
  tagInput.setAttribute('aria-label', '自定义站点前缀');
  tagRow.appendChild(tagInput);
  card.appendChild(tagRow);

  const listEl = h('div', 'ml-options');
  card.appendChild(listEl);

  const titleRow = h('div', 'ml-card-title');
  titleRow.appendChild(h('span', '', '选择站点邮箱别名'));
  const refreshBtn = makeButton('换一个随机后缀', () => {
    renderAliasOptionList(listEl, input, normalizeTag(tagInput.value));
  }, 'ghost');
  titleRow.appendChild(refreshBtn);

  // 标题与域名副标题置顶
  card.insertBefore(titleRow, tagRow);
  card.insertBefore(h('div', 'ml-card-sub', window.location.hostname), tagRow);

  const rerender = () => renderAliasOptionList(listEl, input, normalizeTag(tagInput.value));
  tagInput.addEventListener('input', rerender);
  // 阻止卡片内输入框按键冒泡到页面快捷键
  tagInput.addEventListener('keydown', (e) => e.stopPropagation());
  rerender();

  card.addEventListener('mousedown', (e) => e.stopPropagation());
  shadow.appendChild(card);
  positionCardNearInput(card, input);
}

// ------------------------- OTP 聚焦内联验证码建议条 -------------------------

function clearSuggestTimers(): void {
  if (suggestOpenTimer !== null) {
    window.clearTimeout(suggestOpenTimer);
    suggestOpenTimer = null;
  }
  if (suggestCloseTimer !== null) {
    window.clearTimeout(suggestCloseTimer);
    suggestCloseTimer = null;
  }
}

function closeOTPSuggestBar(): void {
  clearSuggestTimers();
  suggestRequestSeq += 1;
  suggestInput = null;
  if (suggestEl) {
    suggestEl.remove();
    suggestEl = null;
  }
}

function getInputGroupRect(el: HTMLInputElement): DOMRect | null {
  const group = resolveOTPGroupForInput(el, document);
  const list = group.length > 0 ? group : [el];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  let any = false;
  for (const item of list) {
    try {
      const r = item.getBoundingClientRect();
      if (r && r.width > 0 && r.height > 0) {
        any = true;
        left = Math.min(left, r.left);
        top = Math.min(top, r.top);
        right = Math.max(right, r.right);
        bottom = Math.max(bottom, r.bottom);
      }
    } catch {
      // ignore
    }
  }
  if (any) {
    return {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
      x: left,
      y: top,
    } as unknown as DOMRect;
  }
  try {
    return el.getBoundingClientRect();
  } catch {
    return null;
  }
}

function positionSuggestBar(): void {
  if (!suggestEl || !suggestInput) return;
  if (!suggestInput.isConnected) {
    closeOTPSuggestBar();
    return;
  }
  const rect = getInputGroupRect(suggestInput);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    suggestEl.style.display = 'none';
    return;
  }
  suggestEl.style.display = 'flex';
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const barWidth = suggestEl.offsetWidth || 320;
  const barHeight = suggestEl.offsetHeight || 44;
  let left = Math.round(rect.left);
  if (left + barWidth > vw - 8) left = Math.max(8, vw - barWidth - 8);
  if (left < 8) left = 8;
  let top = Math.round(rect.bottom + 6);
  if (top + barHeight > vh - 8) top = Math.max(8, Math.round(rect.top - barHeight - 6));
  suggestEl.style.left = `${left}px`;
  suggestEl.style.top = `${top}px`;
}

function renderSuggestBarContent(el: HTMLInputElement, items: OTPWaitHit[], noticeText?: string): void {
  if (!suggestEl || suggestInput !== el) return;
  suggestEl.replaceChildren();
  const list = h('div', 'ml-suggest-list');
  if (noticeText) {
    list.appendChild(h('div', 'ml-notice', noticeText));
  } else if (items.length === 0) {
    list.appendChild(h('div', 'ml-hint', '暂无新鲜验证码'));
  } else {
    let added = 0;
    for (const hit of items) {
      if (hit.otp_code) {
        const label = `${hit.platform || hit.from_domain || '验证码'} · ${hit.otp_code} · ${formatRelativeAge(hit.received_at)} · 点击填充`;
        const btn = h('button', 'ml-suggest-item', label);
        btn.type = 'button';
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onPickSuggestedHit(hit, el);
        });
        list.appendChild(btn);
        added += 1;
      } else if (hit.verify_url) {
        const btn = h('button', 'ml-suggest-item', `打开验证链接 · ${hit.platform || hit.from_domain || '验证'}`);
        btn.type = 'button';
        btn.addEventListener('mousedown', (e) => e.preventDefault());
        btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenSuggestedVerifyUrl(hit, el);
        });
        list.appendChild(btn);
        added += 1;
      }
    }
    if (added === 0) list.appendChild(h('div', 'ml-hint', '暂无可用验证码'));
  }
  const radarBtn = makeButton('开始 90s 等码', () => onStartRadarFromSuggest(el), 'ghost');
  radarBtn.classList.add('ml-suggest-radar');
  suggestEl.appendChild(list);
  suggestEl.appendChild(radarBtn);
  positionSuggestBar();
}

function onPickSuggestedHit(hit: OTPWaitHit, el: HTMLInputElement): void {
  const targets = resolveOTPGroupForInput(el, document);
  const ok = fillOTPIntoTargets(hit.otp_code, targets);
  sendRuntime({ type: 'consume_hit', targetAddress: hit.to_address, updateId: hit.update_id }, () => undefined);
  if (ok) {
    flashTargets(targets);
    renderSuggestBarContent(el, [], '已填充');
    if (suggestCloseTimer !== null) window.clearTimeout(suggestCloseTimer);
    suggestCloseTimer = window.setTimeout(() => {
      if (suggestInput === el) closeOTPSuggestBar();
    }, 900);
  } else {
    renderSuggestBarContent(el, [], '填充失败，请手动输入');
  }
}

function onOpenSuggestedVerifyUrl(hit: OTPWaitHit, el: HTMLInputElement): void {
  const safety = evaluateMagicLinkSafety(hit.verify_url, window.location.hostname);
  if (!safety.allowed) {
    renderSuggestBarContent(el, [], '该验证链接不受支持');
    return;
  }
  sendRuntime({ type: 'consume_hit', targetAddress: hit.to_address, updateId: hit.update_id }, () => undefined);
  sendRuntime({ type: 'open_verify_url', url: hit.verify_url, active: true }, () => undefined);
  closeOTPSuggestBar();
}

function resolveWaitTargetAddress(tag: string): string {
  if (radar.targetAddress && (radar.phase === 'listening' || radar.phase === 'hit')) return radar.targetAddress;
  const candidates: any[] = [activeEmailInput, document.activeElement];
  for (const c of candidates) {
    if (!c || typeof c.value !== 'string') continue;
    const v = String(c.value).trim();
    if (v.includes('@') && /^[^\s@]+@[^\s@]+$/.test(v)) return v;
  }
  const derived = pool.derivedPool || EMPTY_POOL.derivedPool;
  if (derived.catchAllDomains.length > 0) {
    const alias = generateSiteAlias({ siteTag: tag, catchAllDomain: derived.catchAllDomains[0], mode: 'catchall' });
    if (alias) return alias;
  }
  if (derived.primaryEmails.length > 0) {
    const plus = generateSiteAlias({ siteTag: tag, primaryEmail: derived.primaryEmails[0], mode: 'plus' });
    if (plus) return plus;
    return derived.primaryEmails[0];
  }
  return '';
}

function onStartRadarFromSuggest(el: HTMLInputElement): void {
  const tag = currentSiteTag();
  const target = resolveWaitTargetAddress(tag);
  if (!target) {
    renderSuggestBarContent(el, [], '请先配置白名单邮箱');
    return;
  }
  startRadar(target, tag);
  renderSuggestBarContent(el, [], IS_TOP_FRAME ? '已开始 90s 等码' : '已发起 90s 等码');
  if (suggestCloseTimer !== null) window.clearTimeout(suggestCloseTimer);
  suggestCloseTimer = window.setTimeout(() => {
    if (suggestInput === el) closeOTPSuggestBar();
  }, 1100);
}

async function refreshSuggestHits(el: HTMLInputElement, seq: number): Promise<void> {
  const { resp, err } = await sendRuntimeAsync<{ items: OTPWaitHit[]; connected?: boolean }>({
    type: 'list_fresh_otps',
    hostname: window.location.hostname,
    siteTag: currentSiteTag(),
    limit: 3,
  });
  if (seq !== suggestRequestSeq || suggestInput !== el || !el.isConnected) return;
  if (err || !resp || !resp.ok) {
    renderSuggestBarContent(el, [], '获取新鲜验证码失败');
    return;
  }
  const data = resp.data;
  if (data && data.connected === false) {
    renderSuggestBarContent(el, [], '扩展未配对，无法获取验证码');
    return;
  }
  const items = Array.isArray(data?.items) ? data.items : [];
  renderSuggestBarContent(el, items);
}

function showOTPSuggestBar(el: HTMLInputElement): void {
  if (!pool.connected) return;
  if (!el || !el.isConnected || !isOTPInputCandidate(el, document)) return;
  clearSuggestTimers();
  suggestInput = el;
  const seq = ++suggestRequestSeq;
  if (!suggestEl) {
    suggestEl = h('div', 'ml-suggest');
    suggestEl.addEventListener('mousedown', (e) => e.stopPropagation());
    shadow.appendChild(suggestEl);
  }
  renderSuggestBarContent(el, [], '正在查询新鲜验证码…');
  void refreshSuggestHits(el, seq);
}

function scheduleOTPSuggest(el: HTMLInputElement): void {
  if (suggestOpenTimer !== null) {
    window.clearTimeout(suggestOpenTimer);
    suggestOpenTimer = null;
  }
  suggestOpenTimer = window.setTimeout(() => {
    suggestOpenTimer = null;
    if (!pool.connected) return;
    if (!el || !el.isConnected) return;
    if (document.activeElement !== el && suggestInput !== el) return;
    showOTPSuggestBar(el);
  }, 150);
}

// ------------------------- 接码雷达胶囊 -------------------------

function clearRadarTimer(): void {
  if (radar.timer !== null) {
    window.clearInterval(radar.timer);
    radar.timer = null;
  }
}

function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

function updateCountdown(): void {
  if (!countdownEl || radar.phase !== 'listening') return;
  const remain = radar.deadline - Date.now();
  countdownEl.textContent = formatCountdown(remain);
}

function stopRadar(silent = false): void {
  clearRadarTimer();
  countdownEl = null;
  if (radar.port) {
    try {
      radar.port.postMessage({ type: 'stop_radar' });
    } catch {
      // ignore
    }
  }
  if (IS_TOP_FRAME) {
    sendRuntime({ type: 'stop_tab_radar' }, () => undefined);
  }
  if (!silent && radar.phase !== 'idle') {
    radar.phase = 'idle';
    radar.hit = null;
    renderPill();
  }
}

function consumeHit(hit: OTPWaitHit | null): void {
  if (!hit || radar.consumedSent) return;
  const target = hit.to_address || radar.targetAddress;
  if (!target) return;
  radar.consumedSent = true;
  sendRuntime({ type: 'consume_hit', targetAddress: target, updateId: hit.update_id }, () => undefined);
}

function flashTargets(targets: HTMLInputElement[]): void {
  for (const el of targets) {
    try {
      const prevOutline = el.style.outline;
      const prevOffset = el.style.outlineOffset;
      el.style.transition = 'outline-color 0.25s ease';
      el.style.outline = '2px solid #10b981';
      el.style.outlineOffset = '2px';
      window.setTimeout(() => {
        try {
          el.style.outline = prevOutline;
          el.style.outlineOffset = prevOffset;
        } catch {
          // ignore
        }
      }, 1200);
    } catch {
      // ignore
    }
  }
}

/** 优先填充本帧聚焦的 OTP 输入框组，其次本帧 findOTPTargets(document) */
function fillInThisFrameFocusedOrDocument(code: string): { filled: boolean; targets: HTMLInputElement[] } {
  const rawCode = String(code || '').trim();
  if (!rawCode) return { filled: false, targets: [] };
  let targets: HTMLInputElement[] = [];
  const ae = document.activeElement as Element | null;
  if (ae && isOTPInputCandidate(ae, document)) {
    targets = resolveOTPGroupForInput(ae as HTMLInputElement, document);
  }
  if (targets.length === 0) targets = findOTPTargets(document);
  if (targets.length === 0) return { filled: false, targets: [] };
  const ok = fillOTPIntoTargets(rawCode, targets);
  if (ok) flashTargets(targets);
  return { filled: ok, targets };
}

function broadcastFillOTP(code: string, targetAddress?: string): Promise<boolean> {
  return new Promise((resolve) => {
    sendRuntime<{ filled?: boolean }>(
      { type: 'broadcast_fill_otp', code, targetAddress },
      (resp, err) => {
        if (err || !resp || !resp.ok) {
          resolve(false);
          return;
        }
        resolve(Boolean((resp.data as any)?.filled));
      }
    );
  });
}

/** 顶层胶囊命中回填：先填本帧；本帧找不到（OTP 在跨域 iframe）则广播全部帧；手动回填仍失败则复制到剪贴板 */
function fillHitAcrossFrames(hit: OTPWaitHit, opts: { auto?: boolean } = {}): void {
  const code = String(hit.otp_code || '').trim();
  if (!code) return;
  const local = fillInThisFrameFocusedOrDocument(code);
  if (local.filled) {
    radar.notice = opts.auto ? '已自动填入页面' : '已填入页面';
    consumeHit(hit);
    renderPill();
    return;
  }
  void (async () => {
    const filled = await broadcastFillOTP(code, hit.to_address || radar.targetAddress);
    if (filled) {
      radar.notice = opts.auto ? '已自动填入页面' : '已跨帧填入页面';
      consumeHit(hit);
      renderPill();
      return;
    }
    if (opts.auto) return;
    const ok = await copyText(code);
    radar.notice = ok ? '未找到验证码输入框，已复制验证码到剪贴板' : '未找到验证码输入框，请手动复制';
    renderPill();
  })();
}

function autoFillIfPossible(hit: OTPWaitHit): void {
  if (!IS_TOP_FRAME) return;
  if (!pool.autoFillOnCapture || !hit.otp_code) return;
  fillHitAcrossFrames(hit, { auto: true });
}

function ensureRadarPort(): any | null {
  if (!IS_TOP_FRAME) return null;
  if (radar.port) return radar.port;
  if (!chrome?.runtime?.connect) return null;
  let port: any;
  try {
    port = chrome.runtime.connect({ name: 'otp-radar' });
  } catch {
    return null;
  }
  radar.port = port;
  port.onMessage.addListener((msg: RadarPortMessage) => {
    if (radar.port !== port) return;
    onRadarMessage(msg);
  });
  port.onDisconnect.addListener(() => {
    if (radar.port !== port) return;
    radar.port = null;
    if (pool.connected) {
      window.setTimeout(() => {
        if (pool.connected && !radar.port && IS_TOP_FRAME) {
          ensureRadarPort();
          restoreTabRadar();
        }
      }, 500);
    }
  });
  return port;
}

function applyListeningState(
  targetAddress: string,
  siteTag: string,
  deadlineAt: number,
  startedAt?: number
): void {
  clearRadarTimer();
  radar.phase = 'listening';
  radar.targetAddress = targetAddress || radar.targetAddress;
  radar.siteTag = siteTag || radar.siteTag || currentSiteTag();
  radar.startedAt = startedAt && startedAt > 0 ? startedAt : Date.now();
  radar.deadline = deadlineAt > 0 ? deadlineAt : radar.startedAt + RADAR_DURATION_SEC * 1000;
  radar.hit = null;
  radar.error = '';
  radar.notice = '';
  radar.consumedSent = false;
  radar.timer = window.setInterval(() => updateCountdown(), 500);
}

function applyTabRadarSnapshot(snap: TabRadarSnapshot | null | undefined): void {
  if (!IS_TOP_FRAME || !snap) return;
  if (snap.status === 'listening') {
    if (!isRadarSessionActive(snap, Date.now())) return;
    applyListeningState(snap.targetAddress, snap.siteTag || currentSiteTag(), snap.deadlineAt, snap.startedAt);
    renderPill();
    return;
  }
  if (snap.status === 'hit' && snap.hit) {
    clearRadarTimer();
    countdownEl = null;
    radar.phase = 'hit';
    radar.targetAddress = snap.targetAddress || '';
    radar.siteTag = snap.siteTag || currentSiteTag();
    radar.hit = snap.hit;
    radar.deadline = 0;
    radar.startedAt = snap.startedAt || radar.startedAt;
    radar.error = '';
    radar.notice = '';
    radar.consumedSent = false;
    renderPill();
    autoFillIfPossible(snap.hit);
    renderPill();
    return;
  }
  if (snap.status === 'timeout') {
    clearRadarTimer();
    countdownEl = null;
    radar.phase = 'timeout';
    radar.targetAddress = snap.targetAddress || radar.targetAddress;
    radar.siteTag = snap.siteTag || radar.siteTag;
    renderPill();
    return;
  }
  if (snap.status === 'error') {
    clearRadarTimer();
    countdownEl = null;
    radar.phase = 'error';
    radar.error = snap.errorMessage || '接码雷达出错';
    renderPill();
  }
}

function restoreTabRadar(): void {
  if (!IS_TOP_FRAME || !pool.connected) return;
  ensureRadarPort();
  sendRuntime<{ snapshot: TabRadarSnapshot | null }>({ type: 'get_tab_radar' }, (resp, err) => {
    if (err || !resp || !resp.ok) return;
    const snap = resp.data?.snapshot || null;
    if (snap) applyTabRadarSnapshot(snap);
  });
}

function onRadarMessage(msg: RadarPortMessage): void {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'radar_status') {
    if (msg.status === 'listening') {
      const durationSec = Number(msg.durationSec) > 0 ? Number(msg.durationSec) : RADAR_DURATION_SEC;
      const startedAt = Number(msg.startedAt) > 0 ? Number(msg.startedAt) : Date.now();
      const deadlineAt = Number(msg.deadlineAt) > 0 ? Number(msg.deadlineAt) : startedAt + durationSec * 1000;
      applyListeningState(
        String(msg.targetAddress || radar.targetAddress || ''),
        String(msg.siteTag || radar.siteTag || currentSiteTag()),
        deadlineAt,
        startedAt
      );
      renderPill();
    } else if (msg.status === 'stopped') {
      clearRadarTimer();
      countdownEl = null;
      radar.phase = 'idle';
      radar.hit = null;
      renderPill();
    }
    return;
  }
  if (msg.type === 'radar_hit') {
    clearRadarTimer();
    countdownEl = null;
    radar.phase = 'hit';
    radar.hit = msg.hit;
    radar.notice = '';
    radar.consumedSent = false;
    renderPill();
    autoFillIfPossible(msg.hit);
    renderPill();
    return;
  }
  if (msg.type === 'radar_timeout') {
    if (radar.phase === 'listening') {
      radar.phase = 'timeout';
      countdownEl = null;
      clearRadarTimer();
      renderPill();
    }
    return;
  }
  if (msg.type === 'radar_error') {
    radar.phase = 'error';
    radar.error = msg.message || '接码雷达出错';
    countdownEl = null;
    clearRadarTimer();
    renderPill();
    return;
  }
}

function startRadar(targetAddress: string, siteTag: string): void {
  const tag = siteTag || currentSiteTag();
  if (!IS_TOP_FRAME) {
    // 子 iframe 触发：通知 Background 启动该 tabId 的雷达，由顶层帧展示统一胶囊
    sendRuntime(
      { type: 'start_tab_radar', payload: { targetAddress, siteTag: tag, durationSec: RADAR_DURATION_SEC } },
      () => undefined
    );
    return;
  }
  if (!chrome?.runtime?.connect) {
    radar.phase = 'error';
    radar.error = '无法连接扩展后台';
    radar.targetAddress = targetAddress;
    renderPill();
    return;
  }
  const port = ensureRadarPort();
  if (!port) {
    radar.phase = 'error';
    radar.error = '无法连接扩展后台';
    radar.targetAddress = targetAddress;
    renderPill();
    return;
  }
  applyListeningState(targetAddress, tag, Date.now() + RADAR_DURATION_SEC * 1000);
  renderPill();
  try {
    port.postMessage({
      type: 'start_radar',
      payload: { targetAddress, siteTag: tag, durationSec: RADAR_DURATION_SEC },
    });
  } catch {
    clearRadarTimer();
    radar.phase = 'error';
    radar.error = '启动接码雷达失败';
    renderPill();
    return;
  }
}

function requestLatestOtp(): Promise<{ found: boolean; hit: OTPWaitHit | null; error: string | null }> {
  return new Promise((resolve) => {
    sendRuntime<{ found: boolean; hit: OTPWaitHit | null }>(
      { type: 'get_latest_otp' },
      (resp, err) => {
        if (err) {
          resolve({ found: false, hit: null, error: err });
          return;
        }
        if (!resp || !resp.ok) {
          resolve({ found: false, hit: null, error: resp?.error || '获取失败' });
          return;
        }
        const data = resp.data;
        resolve({ found: Boolean(data?.found), hit: data?.hit || null, error: null });
      }
    );
  });
}

function showManualHit(hit: OTPWaitHit): void {
  if (radar.phase === 'listening') {
    stopRadar(true);
  } else {
    clearRadarTimer();
    countdownEl = null;
  }
  radar.phase = 'hit';
  radar.targetAddress = hit.to_address || radar.targetAddress || '';
  radar.siteTag = radar.siteTag || currentSiteTag();
  radar.deadline = 0;
  radar.startedAt = 0;
  radar.hit = hit;
  radar.error = '';
  radar.notice = '';
  radar.consumedSent = false;
  renderPill();
  autoFillIfPossible(hit);
  renderPill();
}

function applyPillPosition(): void {
  if (!pillEl) return;
  if (pillPos) {
    pillEl.style.left = `${pillPos.left}px`;
    pillEl.style.top = `${pillPos.top}px`;
    pillEl.style.right = 'auto';
  } else {
    pillEl.style.left = 'auto';
    pillEl.style.top = '16px';
    pillEl.style.right = panelVisible() ? '290px' : '16px';
  }
}

function renderPill(): void {
  if (!pillEl) return;
  applyPillPosition();
  countdownEl = null;
  if (radar.phase === 'idle') {
    pillEl.style.display = 'none';
    pillEl.replaceChildren();
    return;
  }
  pillEl.style.display = 'flex';
  const nodes: HTMLElement[] = [];

  const head = h('div', 'ml-pill-head');
  nodes.push(head);

  if (radar.phase === 'listening') {
    const dot = h('span', 'ml-dot pulse');
    head.appendChild(dot);
    const text = h('span', 'ml-pill-text');
    text.appendChild(document.createTextNode(`等待 ${radar.targetAddress} 验证码 · `));
    const cd = h('span', 'ml-countdown', formatCountdown(radar.deadline - Date.now()));
    countdownEl = cd;
    text.appendChild(cd);
    head.appendChild(text);

    const actions = h('div', 'ml-actions');
    actions.appendChild(
      makeButton('手动取最新', () => {
        void (async () => {
          const res = await requestLatestOtp();
          if (res.found && res.hit) {
            showManualHit(res.hit);
          } else if (res.error) {
            radar.notice = res.error;
            renderPill();
          } else {
            radar.notice = '暂未发现新鲜验证码';
            renderPill();
          }
        })();
      })
    );
    actions.appendChild(
      makeButton('收起', () => {
        stopRadar();
        radar.phase = 'idle';
        radar.hit = null;
        renderPill();
      }, 'ghost')
    );
    nodes.push(actions);
    if (radar.notice) nodes.push(h('div', 'ml-notice', radar.notice));
  } else if (radar.phase === 'hit' && radar.hit) {
    const hit = radar.hit;
    if (hit.otp_code) {
      head.appendChild(h('span', 'ml-dot'));
      head.appendChild(h('span', 'ml-pill-text', hit.platform || hit.from_domain || '验证码'));
      nodes.push(h('div', 'ml-code', hit.otp_code));
      if (hit.to_address) nodes.push(h('div', 'ml-pill-muted', hit.to_address));
      if (radar.notice) nodes.push(h('div', 'ml-notice', radar.notice));
      const actions = h('div', 'ml-actions');
      actions.appendChild(
        makeButton('一键回填', () => {
          fillHitAcrossFrames(hit);
        }, 'primary')
      );
      actions.appendChild(
        makeButton('复制', () => {
          void copyText(hit.otp_code).then((ok) => {
            radar.notice = ok ? '已复制验证码' : '复制失败，请手动选择';
            consumeHit(hit);
            renderPill();
          });
        })
      );
      actions.appendChild(
        makeButton('关闭', () => {
          stopRadar();
          radar.phase = 'idle';
          radar.hit = null;
          renderPill();
        }, 'ghost')
      );
      nodes.push(actions);
    } else if (hit.verify_url) {
      const safety = evaluateMagicLinkSafety(hit.verify_url, window.location.hostname);
      head.appendChild(h('span', 'ml-dot'));
      head.appendChild(h('span', 'ml-pill-text', `Magic Link · ${hit.platform || hit.from_domain || '验证链接'}`));
      const hostText = safety.targetHost || '未知域名';
      nodes.push(h('div', 'ml-pill-text', hostText));
      if (!safety.allowed) {
        nodes.push(h('span', 'ml-badge-cross', '不支持的链接'));
      } else if (safety.sameSite) {
        nodes.push(h('span', 'ml-badge-same', '同源站点'));
      } else {
        nodes.push(h('span', 'ml-badge-cross', '跨站确认链接，请核对域名'));
      }
      if (radar.notice) nodes.push(h('div', 'ml-notice', radar.notice));
      const actions = h('div', 'ml-actions');
      if (safety.allowed) {
        actions.appendChild(
          makeButton('当前页打开', () => {
            consumeHit(hit);
            try {
              window.location.href = hit.verify_url;
            } catch {
              // ignore
            }
          }, 'primary')
        );
        actions.appendChild(
          makeButton('新标签打开', () => {
            consumeHit(hit);
            sendRuntime({ type: 'open_verify_url', url: hit.verify_url, active: true }, () => undefined);
          })
        );
        actions.appendChild(
          makeButton('复制链接', () => {
            void copyText(hit.verify_url).then((ok) => {
              radar.notice = ok ? '已复制链接' : '复制失败，请手动选择';
              consumeHit(hit);
              renderPill();
            });
          })
        );
      }
      actions.appendChild(
        makeButton('关闭', () => {
          stopRadar();
          radar.phase = 'idle';
          radar.hit = null;
          renderPill();
        }, 'ghost')
      );
      nodes.push(actions);
    } else {
      head.appendChild(h('span', 'ml-dot'));
      head.appendChild(h('span', 'ml-pill-text', '命中邮件未包含验证码或验证链接'));
      const actions = h('div', 'ml-actions');
      actions.appendChild(
        makeButton('关闭', () => {
          stopRadar();
          radar.phase = 'idle';
          radar.hit = null;
          renderPill();
        }, 'ghost')
      );
      nodes.push(actions);
    }
  } else if (radar.phase === 'timeout') {
    head.appendChild(h('span', 'ml-dot'));
    head.appendChild(h('span', 'ml-pill-text', `等待 ${radar.targetAddress} 超时，未收到新验证码`));
    const actions = h('div', 'ml-actions');
    actions.appendChild(
      makeButton('再等 90s', () => {
        startRadar(radar.targetAddress, radar.siteTag || currentSiteTag());
      }, 'primary')
    );
    actions.appendChild(
      makeButton('关闭', () => {
        stopRadar();
        radar.phase = 'idle';
        renderPill();
      }, 'ghost')
    );
    nodes.push(actions);
  } else if (radar.phase === 'error') {
    head.appendChild(h('span', 'ml-dot'));
    head.appendChild(h('span', 'ml-pill-text', '接码雷达异常'));
    nodes.push(h('div', 'ml-error', radar.error || '未知错误'));
    const actions = h('div', 'ml-actions');
    if (radar.targetAddress) {
      actions.appendChild(
        makeButton('重试', () => {
          startRadar(radar.targetAddress, radar.siteTag || currentSiteTag());
        }, 'primary')
      );
    }
    actions.appendChild(
      makeButton('关闭', () => {
        stopRadar();
        radar.phase = 'idle';
        renderPill();
      }, 'ghost')
    );
    nodes.push(actions);
  }

  pillEl.replaceChildren(...nodes);
}

function bindPillDrag(): void {
  let dragging = false;
  let offsetX = 0;
  let offsetY = 0;

  const onMove = (e: PointerEvent) => {
    if (!dragging) return;
    const rect = pillEl.getBoundingClientRect();
    const maxLeft = Math.max(4, window.innerWidth - rect.width - 4);
    const maxTop = Math.max(4, window.innerHeight - rect.height - 4);
    const left = Math.max(4, Math.min(maxLeft, e.clientX - offsetX));
    const top = Math.max(4, Math.min(maxTop, e.clientY - offsetY));
    pillPos = { left: Math.round(left), top: Math.round(top) };
    pillEl.style.left = `${pillPos.left}px`;
    pillEl.style.top = `${pillPos.top}px`;
    pillEl.style.right = 'auto';
  };
  const onUp = () => {
    dragging = false;
    window.removeEventListener('pointermove', onMove, true);
    window.removeEventListener('pointerup', onUp, true);
  };

  pillEl.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target && typeof target.closest === 'function' && target.closest('button, input, a, .ml-code')) {
      return;
    }
    const rect = pillEl.getBoundingClientRect();
    dragging = true;
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;
    e.preventDefault();
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
  });
}

// ------------------------- 迷你快捷面板 -------------------------

function panelVisible(): boolean {
  return Boolean(panelEl && panelEl.isConnected);
}

function closeQuickPanel(): void {
  if (panelEl) {
    panelEl.remove();
    panelEl = null;
  }
  applyPillPosition();
}

function quickFillAlias(): void {
  const derived = pool.derivedPool || EMPTY_POOL.derivedPool;
  const tag = currentSiteTag();
  let alias = '';
  if (derived.catchAllDomains.length > 0) {
    alias = generateSiteAlias({ siteTag: tag, catchAllDomain: derived.catchAllDomains[0], mode: 'catchall' });
  } else if (derived.primaryEmails.length > 0) {
    alias = generateSiteAlias({ siteTag: tag, primaryEmail: derived.primaryEmails[0], mode: 'plus' });
  }
  if (!alias) {
    quickStatus = '当前子 Bot 白名单未配置 Catch-All 域名或主邮箱，无法生成别名。';
    renderQuickPanel();
    return;
  }
  let input: HTMLInputElement | null = null;
  if (activeEmailInput && activeEmailInput.isConnected) {
    input = activeEmailInput;
  } else {
    const ae = document.activeElement;
    if (ae && isEmailInputCandidate(ae as Element)) input = ae as HTMLInputElement;
  }
  if (input) {
    setControlledInputValue(input, alias);
    void copyText(alias);
    hideBadge();
    closeQuickPanel();
    startRadar(alias, tag);
  } else {
    void copyText(alias);
    quickStatus = `已复制别名：${alias}（请先聚焦邮箱输入框以自动填入）`;
    renderQuickPanel();
  }
}

function quickFillLatestOtp(): void {
  void (async () => {
    const res = await requestLatestOtp();
    if (res.error) {
      quickStatus = `获取失败：${res.error}`;
      renderQuickPanel();
      return;
    }
    if (!res.found || !res.hit) {
      quickStatus = '暂未发现新鲜验证码，请稍后再试。';
      renderQuickPanel();
      return;
    }
    const hit = res.hit;
    if (hit.otp_code) {
      const local = fillInThisFrameFocusedOrDocument(hit.otp_code);
      if (!local.filled && IS_TOP_FRAME) {
        await broadcastFillOTP(hit.otp_code, hit.to_address);
      }
    }
    if (IS_TOP_FRAME) showManualHit(hit);
  })();
}

function renderQuickPanel(): void {
  if (!panelEl) return;
  panelEl.replaceChildren();
  const head = h('div', 'ml-panel-head');
  head.appendChild(h('span', 'ml-dot'));
  head.appendChild(h('span', '', 'MailLite 接码助手'));
  panelEl.appendChild(head);

  const statusText = pool.connected
    ? `已连接 @${pool.botUsername || 'bot'}`
    : '未配对：点击工具栏扩展图标粘贴 mlbot:// 配对串';
  panelEl.appendChild(h('div', 'ml-panel-status', statusText));

  const actions = h('div', 'ml-actions');
  actions.appendChild(makeButton('立即取最新鲜码', () => quickFillLatestOtp(), 'primary'));
  actions.appendChild(makeButton('填入站点别名', () => quickFillAlias()));
  actions.appendChild(
    makeButton('隐藏', () => {
      quickStatus = '';
      closeQuickPanel();
    }, 'ghost')
  );
  panelEl.appendChild(actions);

  if (quickStatus) {
    panelEl.appendChild(h('div', 'ml-panel-status', quickStatus));
  }
}

function openQuickPanel(): void {
  closeAliasCard();
  if (!panelEl) {
    panelEl = h('div', 'ml-panel');
    panelEl.addEventListener('mousedown', (e) => e.stopPropagation());
    shadow.appendChild(panelEl);
  }
  renderQuickPanel();
  applyPillPosition();
}

function toggleQuickPanel(): void {
  if (panelVisible()) {
    quickStatus = '';
    closeQuickPanel();
  } else {
    openQuickPanel();
  }
}

// ------------------------- 事件绑定与生命周期 -------------------------

function pathInsideHost(e: Event): boolean {
  try {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    return path.includes(host);
  } catch {
    return false;
  }
}

function onFocusIn(e: FocusEvent): void {
  if (pathInsideHost(e)) return;
  const target = e.target as Element | null;
  if (target && isEmailInputCandidate(target)) {
    activeEmailInput = target as HTMLInputElement;
    showBadgeIfEligible();
    return;
  }
  activeEmailInput = null;
  hideBadge();
  closeAliasCard();
  if (target && pool.connected && isOTPInputCandidate(target, document)) {
    scheduleOTPSuggest(target as HTMLInputElement);
  } else {
    closeOTPSuggestBar();
  }
}

function onFocusOut(e: FocusEvent): void {
  if (pathInsideHost(e)) return;
  window.setTimeout(() => {
    if (activeEmailInput) {
      const ae = document.activeElement;
      if (ae !== activeEmailInput && ae !== host) {
        activeEmailInput = null;
        hideBadge();
        closeAliasCard();
      }
    }
  }, 0);
  window.setTimeout(() => {
    if (!suggestInput) return;
    const ae = document.activeElement;
    if (ae === host) return;
    if (ae !== suggestInput) {
      closeOTPSuggestBar();
    } else if (!isOTPInputCandidate(suggestInput, document)) {
      closeOTPSuggestBar();
    }
  }, 180);
}

function onDocumentMouseDown(e: MouseEvent): void {
  if (pathInsideHost(e)) return;
  closeAliasCard();
  closeOTPSuggestBar();
  if (panelVisible()) {
    quickStatus = '';
    closeQuickPanel();
  }
  if (activeEmailInput && e.target !== activeEmailInput) {
    activeEmailInput = null;
    hideBadge();
  }
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.key === 'Escape') closeOTPSuggestBar();
}

function onViewportChange(): void {
  if (badgeEl && badgeEl.style.display !== 'none') positionBadge();
  if (cardEl && activeEmailInput) positionCardNearInput(cardEl, activeEmailInput);
  if (suggestEl && suggestEl.style.display !== 'none' && suggestInput) positionSuggestBar();
}

function applyPool(next: PublicPool): void {
  const derived = next && next.derivedPool ? next.derivedPool : EMPTY_POOL.derivedPool;
  pool = {
    connected: Boolean(next?.connected),
    botUsername: String(next?.botUsername || ''),
    derivedPool: {
      catchAllDomains: Array.isArray(derived.catchAllDomains) ? derived.catchAllDomains : [],
      primaryEmails: Array.isArray(derived.primaryEmails) ? derived.primaryEmails : [],
      allowAll: Boolean(derived.allowAll),
    },
    autoFillOnCapture: Boolean(next?.autoFillOnCapture),
    inlineBadgeEnabled: next?.inlineBadgeEnabled !== false,
  };
  if (panelVisible()) renderQuickPanel();
  if (!pool.inlineBadgeEnabled) {
    hideBadge();
    closeAliasCard();
  } else if (activeEmailInput && activeEmailInput.isConnected) {
    showBadgeIfEligible();
    if (cardEl) {
      // 白名单变化时刷新别名列表
      openAliasCard(activeEmailInput);
    }
  }
  if (!pool.connected) {
    closeOTPSuggestBar();
    clearRadarTimer();
    countdownEl = null;
    radar.phase = 'idle';
    radar.hit = null;
    renderPill();
  } else if (IS_TOP_FRAME && radar.phase === 'idle') {
    restoreTabRadar();
  }
}

function refreshPool(): void {
  sendRuntime<PublicPool>({ type: 'get_public_pool' }, (resp, err) => {
    if (err || !resp || !resp.ok || !resp.data) return;
    applyPool(resp.data);
  });
}

function handleRuntimeMessage(msg: any, _sender?: any, sendResponse?: (resp: any) => void): void {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'pool_updated') {
    refreshPool();
    return;
  }
  if (msg.type === 'fill_otp_code') {
    const frameMsg = msg as FillOTPInFrameMessage;
    const code = String(frameMsg.code || '').trim();
    if (!code) return;
    const res = fillInThisFrameFocusedOrDocument(code);
    if (res.filled) {
      if (frameMsg.targetAddress) {
        sendRuntime({ type: 'consume_hit', targetAddress: frameMsg.targetAddress }, () => undefined);
      }
      if (IS_TOP_FRAME && radar.phase === 'hit') {
        radar.notice = '已填入页面';
        renderPill();
      }
      if (typeof sendResponse === 'function') sendResponse({ filled: true });
    }
    return;
  }
  if (msg.type === 'context_action') {
    const action = String((msg as ContextActionMessage).action || '');
    if (action === 'toggle_floating_bar') {
      if (IS_TOP_FRAME) toggleQuickPanel();
    } else if (action === 'fill_alias') {
      if (IS_TOP_FRAME || document.hasFocus()) quickFillAlias();
    } else if (action === 'fill_otp') {
      if (IS_TOP_FRAME) quickFillLatestOtp();
    }
  }
}

function boot(): void {
  if (document.getElementById(HOST_ID)) return;

  host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText =
    'all: initial; position: fixed; top: 0; left: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;';
  (document.documentElement || document.body).appendChild(host);
  shadow = host.attachShadow({ mode: 'closed' });

  const styleEl = document.createElement('style');
  styleEl.textContent = buildStyle();
  shadow.appendChild(styleEl);

  badgeEl = h('button', 'ml-badge', '✉');
  badgeEl.type = 'button';
  badgeEl.title = 'MailLite OnlyIn：选择站点邮箱别名';
  badgeEl.setAttribute('aria-label', 'MailLite OnlyIn 邮箱别名');
  badgeEl.style.display = 'none';
  badgeEl.addEventListener('mousedown', (e) => e.preventDefault());
  badgeEl.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (activeEmailInput && activeEmailInput.isConnected) {
      openAliasCard(activeEmailInput);
    }
  });
  shadow.appendChild(badgeEl);

  if (IS_TOP_FRAME) {
    pillEl = h('div', 'ml-pill');
    pillEl.style.display = 'none';
    shadow.appendChild(pillEl);
    bindPillDrag();
  }

  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  document.addEventListener('mousedown', onDocumentMouseDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('scroll', onViewportChange, true);
  window.addEventListener('resize', onViewportChange, true);

  try {
    const observer = new MutationObserver(() => {
      if (!activeEmailInput && !cardEl && !suggestInput && !pillEl?.isConnected) return;
      if (activeEmailInput && !activeEmailInput.isConnected) {
        activeEmailInput = null;
        hideBadge();
        closeAliasCard();
        return;
      }
      if (suggestInput && !suggestInput.isConnected) {
        closeOTPSuggestBar();
        return;
      }
      if (badgeEl && badgeEl.style.display !== 'none') positionBadge();
      if (suggestEl && suggestEl.style.display !== 'none' && suggestInput) positionSuggestBar();
    });
    if (document.documentElement) {
      observer.observe(document.documentElement, { childList: true, subtree: true });
    }
  } catch {
    // 某些受限文档不支持 MutationObserver 时静默降级
  }

  try {
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  } catch {
    // ignore
  }

  refreshPool();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}