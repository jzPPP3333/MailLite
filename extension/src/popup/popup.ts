/**
 * MailLite OnlyIn 悬浮接码助手 · 弹窗配对与设置
 * 320px 紧凑原生弹窗：连接状态 / 一键配对串 / 两个开关 / 获取最新鲜码预览并复制。
 */
import { DEFAULT_BASE_URL, deriveTargetPool, parsePairingString } from '../shared/pairing.ts';
import type {
  BotConnectionStatus,
  ExtensionConfig,
  OTPWaitHit,
  RuntimeResponse,
} from '../shared/types.ts';

declare const chrome: any;

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`popup missing #${id}`);
  return node as T;
}

const statusPill = byId<HTMLDivElement>('statusPill');
const statusText = byId<HTMLSpanElement>('statusText');
const scopeRow = byId<HTMLDivElement>('scopeRow');
const scopeLabel = byId<HTMLSpanElement>('scopeLabel');
const pairingInput = byId<HTMLInputElement>('pairingInput');
const baseUrlInput = byId<HTMLInputElement>('baseUrlInput');
const tokenInput = byId<HTMLInputElement>('tokenInput');
const pairBtn = byId<HTMLButtonElement>('pairBtn');
const pairMsg = byId<HTMLDivElement>('pairMsg');
const inlineBadgeToggle = byId<HTMLInputElement>('inlineBadgeToggle');
const autoFillToggle = byId<HTMLInputElement>('autoFillToggle');
const latestBtn = byId<HTMLButtonElement>('latestBtn');
const latestMsg = byId<HTMLDivElement>('latestMsg');
const latestPreview = byId<HTMLDivElement>('latestPreview');
const latestCode = byId<HTMLDivElement>('latestCode');
const latestMeta = byId<HTMLDivElement>('latestMeta');
const copyLatestBtn = byId<HTMLButtonElement>('copyLatestBtn');

let currentConfig: ExtensionConfig | null = null;
let latestCopyValue = '';
let latestCopyKind: 'otp' | 'link' | '' = '';

function sendRuntime<T>(message: unknown): Promise<{ resp: RuntimeResponse<T> | null; err: string | null }> {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (resp: RuntimeResponse<T> | undefined) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr) {
          resolve({ resp: null, err: String(lastErr.message || '扩展后台未响应') });
          return;
        }
        resolve({ resp: resp || null, err: null });
      });
    } catch (err) {
      resolve({ resp: null, err: err instanceof Error ? err.message : String(err) });
    }
  });
}

function setMsg(el: HTMLElement, text: string, kind: '' | 'ok' | 'err' | 'warn' = ''): void {
  el.textContent = text;
  el.className = `msg${kind ? ` ${kind}` : ''}`;
}

function renderStatus(status: BotConnectionStatus | null): void {
  const connected = Boolean(status?.connected);
  statusPill.className = `status-pill ${connected ? 'on' : 'off'}`;
  if (connected && status) {
    statusText.textContent = `@${status.botUsername || 'bot'}`;
    statusPill.title = `已连接 ${status.baseUrl}`;
    const pool = status.derivedPool || deriveTargetPool(status.allowedTargets || '');
    const parts: string[] = [];
    if (pool.allowAll) parts.push('全部邮箱 (*)');
    if (pool.catchAllDomains.length > 0) parts.push(`Catch-All: ${pool.catchAllDomains.join(', ')}`);
    if (pool.primaryEmails.length > 0) parts.push(`主邮箱: ${pool.primaryEmails.join(', ')}`);
    scopeLabel.textContent = `允许接码范围：${parts.length > 0 ? parts.join(' · ') : status.allowedTargets || '*'}`;
    scopeRow.hidden = false;
  } else {
    statusText.textContent = currentConfig?.botToken ? '未连接' : '未配对';
    statusPill.title = '';
    scopeRow.hidden = true;
    scopeLabel.textContent = '';
  }
}

function fillFormFromConfig(cfg: ExtensionConfig): void {
  currentConfig = cfg;
  baseUrlInput.value = cfg.baseUrl || DEFAULT_BASE_URL;
  tokenInput.value = cfg.botToken || '';
  inlineBadgeToggle.checked = cfg.inlineBadgeEnabled !== false;
  autoFillToggle.checked = cfg.autoFillOnCapture === true;
}

async function loadState(): Promise<void> {
  const { resp, err } = await sendRuntime<{ config: ExtensionConfig; status: BotConnectionStatus }>({
    type: 'get_config',
  });
  if (err || !resp || !resp.ok || !resp.data) {
    setMsg(pairMsg, err || resp?.error || '读取本地配置失败', 'err');
    renderStatus(null);
    return;
  }
  fillFormFromConfig(resp.data.config);
  renderStatus(resp.data.status);
  if (resp.data.status?.connected) {
    setMsg(pairMsg, `已连接 @${resp.data.status.botUsername}`, 'ok');
  }
}

async function handlePair(): Promise<void> {
  const rawPair = pairingInput.value.trim();
  let baseUrl = baseUrlInput.value.trim() || DEFAULT_BASE_URL;
  let token = tokenInput.value.trim();

  if (rawPair) {
    const parsed = parsePairingString(rawPair);
    if (!parsed) {
      setMsg(
        pairMsg,
        '配对串无效：仅支持 mlbot://127.0.0.1、mlbot://localhost、mlbot://[::1] 等本机回环 http 地址，严禁公网或 https 链接。',
        'err'
      );
      return;
    }
    if (parsed.baseUrl) baseUrl = parsed.baseUrl;
    token = parsed.botToken;
    baseUrlInput.value = baseUrl;
    tokenInput.value = token;
  }

  if (!token) {
    setMsg(pairMsg, '请粘贴 mlbot:// 配对串，或填写 mhb_* 子 Bot 令牌。', 'err');
    return;
  }

  pairBtn.disabled = true;
  setMsg(pairMsg, '正在保存并测试连通…', '');
  try {
    const payload = {
      baseUrl,
      botToken: token,
      inlineBadgeEnabled: inlineBadgeToggle.checked,
      autoFillOnCapture: autoFillToggle.checked,
    };
    const { resp, err } = await sendRuntime<{ status: BotConnectionStatus; error?: string }>({
      type: 'save_config',
      config: payload,
    });
    if (err || !resp || !resp.ok || !resp.data) {
      setMsg(pairMsg, err || resp?.error || '保存失败', 'err');
      return;
    }
    const st = resp.data.status;
    if (currentConfig) {
      currentConfig = {
        ...currentConfig,
        baseUrl: st.baseUrl || baseUrl,
        botToken: token,
        botName: st.botName,
        botUsername: st.botUsername,
        allowedTargets: st.allowedTargets,
        inlineBadgeEnabled: inlineBadgeToggle.checked,
        autoFillOnCapture: autoFillToggle.checked,
      };
    }
    renderStatus(st);
    if (resp.data.error) {
      setMsg(pairMsg, resp.data.error, 'warn');
    } else if (st.connected) {
      pairingInput.value = '';
      setMsg(pairMsg, `配对成功，已连接 @${st.botUsername}`, 'ok');
    } else {
      setMsg(pairMsg, '已保存配置，但尚未连通，请检查本机 MailLite 是否运行。', 'warn');
    }
  } finally {
    pairBtn.disabled = false;
  }
}

async function saveFlagToggle(): Promise<void> {
  const patch = {
    inlineBadgeEnabled: inlineBadgeToggle.checked,
    autoFillOnCapture: autoFillToggle.checked,
  };
  const { resp, err } = await sendRuntime<{ status: BotConnectionStatus; error?: string }>({
    type: 'save_config',
    config: patch,
  });
  if (err || !resp || !resp.ok || !resp.data) {
    setMsg(pairMsg, err || resp?.error || '保存开关失败', 'err');
    return;
  }
  if (currentConfig) {
    currentConfig = { ...currentConfig, ...patch };
  }
  renderStatus(resp.data.status);
  if (resp.data.error) {
    setMsg(pairMsg, resp.data.error, 'warn');
  }
}

function formatHitMeta(hit: OTPWaitHit): string {
  const platform = hit.platform || hit.from_domain || 'OTP';
  const parts = [platform];
  if (hit.to_address) parts.push(hit.to_address);
  if (hit.ttl_sec > 0) parts.push(`TTL ${hit.ttl_sec}s`);
  if (hit.is_fresh) parts.push('新鲜');
  return parts.join(' · ');
}

async function handleLatest(): Promise<void> {
  latestBtn.disabled = true;
  setMsg(latestMsg, '正在获取最新鲜码…', '');
  latestPreview.hidden = true;
  try {
    const { resp, err } = await sendRuntime<{ found: boolean; hit: OTPWaitHit | null }>({
      type: 'get_latest_otp',
    });
    if (err || !resp || !resp.ok) {
      setMsg(latestMsg, err || resp?.error || '获取失败', 'err');
      return;
    }
    const data = resp.data;
    if (!data || !data.found || !data.hit) {
      setMsg(latestMsg, '暂未发现新鲜验证码（请等待新邮件到达后再试）', '');
      return;
    }
    const hit = data.hit;
    if (hit.otp_code) {
      latestCopyValue = hit.otp_code;
      latestCopyKind = 'otp';
      latestCode.textContent = hit.otp_code;
      latestCode.style.fontSize = '20px';
    } else if (hit.verify_url) {
      latestCopyValue = hit.verify_url;
      latestCopyKind = 'link';
      latestCode.textContent = hit.verify_url;
      latestCode.style.fontSize = '11px';
    } else {
      latestCopyValue = '';
      latestCopyKind = '';
      latestCode.textContent = '(无验证码或链接)';
      latestCode.style.fontSize = '12px';
    }
    latestMeta.textContent = formatHitMeta(hit);
    copyLatestBtn.textContent = latestCopyKind === 'link' ? '复制链接' : '一键复制';
    copyLatestBtn.disabled = !latestCopyValue;
    latestPreview.hidden = false;
    setMsg(latestMsg, '已获取最新鲜码', 'ok');
  } finally {
    latestBtn.disabled = false;
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

async function handleCopyLatest(): Promise<void> {
  if (!latestCopyValue) return;
  const ok = await copyToClipboard(latestCopyValue);
  const original = latestCopyKind === 'link' ? '复制链接' : '一键复制';
  copyLatestBtn.textContent = ok ? '已复制 ✓' : '复制失败';
  window.setTimeout(() => {
    copyLatestBtn.textContent = original;
  }, 1500);
}

pairBtn.addEventListener('click', () => {
  void handlePair();
});

inlineBadgeToggle.addEventListener('change', () => {
  void saveFlagToggle();
});

autoFillToggle.addEventListener('change', () => {
  void saveFlagToggle();
});

latestBtn.addEventListener('click', () => {
  void handleLatest();
});

copyLatestBtn.addEventListener('click', () => {
  void handleCopyLatest();
});

void loadState();