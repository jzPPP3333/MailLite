/**
 * MailLite OnlyIn 悬浮接码扩展 · MV3 Service Worker
 * - 独占 botToken（仅存 chrome.storage.local，永不下发给 Content Script）
 * - 所有 fetch 仅允许回环 http 地址，且只通过 Authorization: Bearer 头鉴权（严禁 ?token=）
 * - 按需 'otp-radar' 长连接：基线去旧 + 25s 串行长轮询 + AbortController 即时中止 + 命中消费锁
 */
import { deriveTargetPool, evaluateMagicLinkSafety, isLoopbackHttpUrl, DEFAULT_BASE_URL } from '../shared/pairing.ts';
import { rankFreshOTPHits } from '../shared/ranking.ts';
import type { TabRadarSnapshot } from '../shared/ranking.ts';
import type {
  BotConnectionStatus,
  ExtensionConfig,
  OTPWaitHit,
  PublicPool,
  RadarErrorMessage,
  RadarPortMessage,
  RadarStartPayload,
  RadarStatusMessage,
  RadarHitMessage,
  RadarTimeoutMessage,
  RuntimeRequest,
  RuntimeResponse,
} from '../shared/types.ts';

declare const chrome: any;

const STORAGE_KEY = 'maillite_ext_config_v1';
const SESSION_RADARS_KEY = 'maillite_tab_radars_v1';
const TOKEN_RE = /^mhb_[A-Za-z0-9_-]+$/;
const DEFAULT_DURATION_SEC = 90;
const MAX_WAIT_SEC = 25;

const MENU_TOGGLE = 'ml-toggle-bar';
const MENU_ALIAS = 'ml-fill-alias';
const MENU_OTP = 'ml-fill-otp';

function defaultConfig(): ExtensionConfig {
  return {
    baseUrl: DEFAULT_BASE_URL,
    botToken: '',
    botName: '',
    botUsername: '',
    allowedTargets: '',
    autoFillOnCapture: false,
    inlineBadgeEnabled: true,
    defaultDurationSec: DEFAULT_DURATION_SEC,
  };
}

function clampDuration(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_DURATION_SEC;
  return Math.max(15, Math.min(300, Math.floor(n)));
}

function normalizeConfig(raw: Partial<ExtensionConfig> | null | undefined): ExtensionConfig {
  const base = defaultConfig();
  const src: any = raw && typeof raw === 'object' ? raw : {};
  let baseUrl = typeof src.baseUrl === 'string' ? src.baseUrl.trim().replace(/\/+$/, '') : base.baseUrl;
  if (!isLoopbackHttpUrl(baseUrl)) baseUrl = DEFAULT_BASE_URL;
  const botToken = typeof src.botToken === 'string' ? src.botToken.trim() : '';
  return {
    baseUrl,
    botToken,
    botName: typeof src.botName === 'string' ? src.botName : '',
    botUsername: typeof src.botUsername === 'string' ? src.botUsername : '',
    allowedTargets: typeof src.allowedTargets === 'string' ? src.allowedTargets : '',
    autoFillOnCapture: src.autoFillOnCapture === true,
    inlineBadgeEnabled: src.inlineBadgeEnabled !== false,
    defaultDurationSec: clampDuration(src.defaultDurationSec),
  };
}

function loadConfig(): Promise<ExtensionConfig> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.get([STORAGE_KEY], (res: any) => {
        try {
          resolve(normalizeConfig(res ? res[STORAGE_KEY] : null));
        } catch {
          resolve(defaultConfig());
        }
      });
    } catch {
      resolve(defaultConfig());
    }
  });
}

function storeConfig(cfg: ExtensionConfig): Promise<void> {
  return new Promise((resolve) => {
    try {
      chrome.storage.local.set({ [STORAGE_KEY]: cfg }, () => resolve());
    } catch {
      resolve();
    }
  });
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  if (!err) return false;
  const name = (err as any).name;
  return name === 'AbortError' || name === 'TimeoutError';
}

function formatHttpError(status: number, bodyText: string): string {
  let detail = '';
  const text = (bodyText || '').trim();
  if (text) {
    try {
      const parsed = JSON.parse(text);
      detail = String(parsed?.error || parsed?.message || text);
    } catch {
      detail = text;
    }
  }
  detail = detail.slice(0, 180);
  return detail ? `HTTP ${status} · ${detail}` : `HTTP ${status}`;
}

function buildBotHeaders(cfg: ExtensionConfig): Record<string, string> {
  return {
    Authorization: `Bearer ${cfg.botToken}`,
    Accept: 'application/json',
  };
}

/** 所有后端请求的唯一出口：仅回环 http + Bearer 头 */
async function botRequest(cfg: ExtensionConfig, path: string, init?: { signal?: AbortSignal }): Promise<Response> {
  if (!cfg.botToken) throw new Error('尚未配对子 Bot 令牌（mhb_*）');
  if (!isLoopbackHttpUrl(cfg.baseUrl)) throw new Error('安全拦截：仅允许连接本机回环 MailLite 服务');
  if (!path.startsWith('/api/bot/v1/')) throw new Error('安全拦截：非法 API 路径');
  const url = `${cfg.baseUrl.replace(/\/+$/, '')}${path}`;
  return fetch(url, {
    method: 'GET',
    headers: buildBotHeaders(cfg),
    signal: init?.signal,
    cache: 'no-store',
    credentials: 'omit',
  });
}

interface BotMe {
  botName: string;
  botUsername: string;
  allowedTargets: string;
}

async function fetchGetMe(cfg: ExtensionConfig): Promise<BotMe> {
  const res = await botRequest(cfg, '/api/bot/v1/getMe');
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(formatHttpError(res.status, text));
  }
  const data: any = await res.json();
  const result = data?.result || {};
  return {
    botName: String(result.name || ''),
    botUsername: String(result.username || ''),
    allowedTargets: typeof result.allowed_targets === 'string' ? result.allowed_targets : '*',
  };
}

function makeStatus(cfg: ExtensionConfig): BotConnectionStatus {
  return {
    connected: Boolean(cfg.baseUrl && cfg.botToken && cfg.botUsername),
    baseUrl: cfg.baseUrl,
    botName: cfg.botName || '',
    botUsername: cfg.botUsername || '',
    allowedTargets: cfg.allowedTargets || '',
    derivedPool: deriveTargetPool(cfg.allowedTargets || ''),
  };
}

function toHit(data: any): OTPWaitHit {
  return {
    update_id: Number(data?.update_id) || 0,
    otp_code: String(data?.otp_code || ''),
    verify_url: String(data?.verify_url || ''),
    platform: String(data?.platform || ''),
    from_domain: String(data?.from_domain || ''),
    to_address: String(data?.to_address || ''),
    received_at: String(data?.received_at || ''),
    ttl_sec: Number(data?.ttl_sec) || 0,
    is_fresh: Boolean(data?.is_fresh),
    consumed: Boolean(data?.consumed),
  };
}

function broadcastPoolUpdated(): void {
  try {
    chrome.tabs.query({}, (tabs: any[]) => {
      for (const t of tabs || []) {
        if (t?.id == null) continue;
        try {
          chrome.tabs.sendMessage(t.id, { type: 'pool_updated' }, () => {
            void chrome.runtime.lastError;
          });
        } catch {
          // 标签页可能已关闭
        }
      }
    });
  } catch {
    // ignore
  }
}

async function syncAfterSave(cfg: ExtensionConfig): Promise<{ status: BotConnectionStatus; error?: string }> {
  if (!cfg.botToken) {
    return { status: makeStatus(cfg) };
  }
  try {
    const me = await fetchGetMe(cfg);
    cfg.botName = me.botName;
    cfg.botUsername = me.botUsername;
    cfg.allowedTargets = me.allowedTargets;
    await storeConfig(cfg);
    return { status: makeStatus(cfg) };
  } catch (err) {
    cfg.botName = '';
    cfg.botUsername = '';
    cfg.allowedTargets = '';
    await storeConfig(cfg);
    return { status: makeStatus(cfg), error: `已保存但连通测试失败：${errMsg(err)}` };
  }
}

async function handleRuntimeMessage(message: RuntimeRequest, sender?: any): Promise<unknown> {
  const type = message?.type;
  if (type === 'get_config') {
    const cfg = await loadConfig();
    return {
      config: cfg,
      status: makeStatus(cfg),
    };
  }

  if (type === 'save_config') {
    const current = await loadConfig();
    const patch: any = message.config && typeof message.config === 'object' ? message.config : {};
    const mergedRaw: any = { ...current, ...patch };
    if (patch.baseUrl !== undefined) {
      const rawBase = typeof patch.baseUrl === 'string' ? patch.baseUrl.trim().replace(/\/+$/, '') : '';
      if (!isLoopbackHttpUrl(rawBase)) {
        throw new Error('安全拦截：仅允许 http://127.0.0.1 / http://localhost / http://[::1]');
      }
      mergedRaw.baseUrl = rawBase;
    } else if (!isLoopbackHttpUrl(current.baseUrl)) {
      mergedRaw.baseUrl = DEFAULT_BASE_URL;
    }
    if (patch.botToken !== undefined) {
      const tok = typeof patch.botToken === 'string' ? patch.botToken.trim() : '';
      if (tok && !TOKEN_RE.test(tok)) {
        throw new Error('令牌格式无效：应为 mhb_ 开头的子 Bot 令牌');
      }
      mergedRaw.botToken = tok;
    }
    const next = normalizeConfig(mergedRaw);
    await storeConfig(next);
    const result = await syncAfterSave(next);
    broadcastPoolUpdated();
    return result;
  }

  if (type === 'test_connection') {
    const cfg = await loadConfig();
    const me = await fetchGetMe(cfg);
    cfg.botName = me.botName;
    cfg.botUsername = me.botUsername;
    cfg.allowedTargets = me.allowedTargets;
    await storeConfig(cfg);
    broadcastPoolUpdated();
    return { status: makeStatus(cfg) };
  }

  if (type === 'get_public_pool') {
    const cfg = await loadConfig();
    const pool: PublicPool = {
      connected: Boolean(cfg.botToken && cfg.botUsername),
      botUsername: cfg.botUsername || '',
      derivedPool: deriveTargetPool(cfg.allowedTargets || ''),
      autoFillOnCapture: cfg.autoFillOnCapture === true,
      inlineBadgeEnabled: cfg.inlineBadgeEnabled !== false,
    };
    return pool;
  }

  if (type === 'get_latest_otp') {
    const cfg = await loadConfig();
    const res = await botRequest(cfg, '/api/bot/v1/otp/wait?fresh_only=1&consume=0&wait=0');
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(formatHttpError(res.status, text));
    }
    const data: any = await res.json();
    if (data && data.found === true) {
      return { found: true, hit: toHit(data) };
    }
    return { found: false, hit: null };
  }

  if (type === 'open_verify_url') {
    const url = String((message as any).url || '').trim();
    const safety = evaluateMagicLinkSafety(url, '');
    if (!safety.allowed) throw new Error('安全拦截：仅允许打开 http/https 验证链接');
    const active = (message as any).active !== false;
    await chrome.tabs.create({ url, active });
    return { opened: true, url };
  }

  if (type === 'list_fresh_otps') {
    const cfg = await loadConfig();
    if (!cfg.botToken) return { items: [], connected: false };
    try {
      let items = await fetchOtpListItems(cfg, '/api/bot/v1/otp/list?limit=8&fresh_only=1&unconsumed=1');
      if (items.length === 0) {
        items = await fetchOtpListItems(cfg, '/api/bot/v1/otp/list?limit=5&fresh_only=1');
      }
      const ranked = rankFreshOTPHits(
        items.map(toHit),
        String((message as any).hostname || ''),
        String((message as any).siteTag || ''),
        (message as any).limit !== undefined ? Number((message as any).limit) : 3
      );
      return { items: ranked, connected: true };
    } catch {
      return { items: [], connected: false };
    }
  }

  if (type === 'consume_hit') {
    const target = String((message as any).targetAddress || '').trim();
    await consumeLatest(target);
    return { consumed: true };
  }

  if (type === 'get_tab_radar') {
    const tabId = tabIdOfSender(sender);
    if (tabId == null) return { snapshot: null };
    let rt = tabRadars.get(tabId) || null;
    if (!rt) rt = await hydrateRuntime(tabId, tabTopPorts.get(tabId) || null);
    if (!rt) return { snapshot: null };
    if (rt.status === 'listening') {
      if (rt.deadlineAt > Date.now()) {
        if (!rt.running) startRuntimeLoop(rt);
      } else {
        finishTerminalRuntime(rt, { type: 'radar_timeout' });
        return { snapshot: null };
      }
    }
    return { snapshot: snapshotOf(rt) };
  }

  if (type === 'start_tab_radar') {
    const tabId = tabIdOfSender(sender);
    if (tabId == null) throw new Error('缺少标签页标识');
    const payload: RadarStartPayload = (message as any).payload || {};
    const targetAddress = String(payload.targetAddress || '').trim();
    if (!targetAddress) throw new Error('缺少目标邮箱地址');
    const token = bumpStartToken(tabId);
    const cfg = await loadConfig();
    if (tabStartTokens.get(tabId) !== token) return { started: false };
    if (!cfg.botToken) throw new Error('尚未配对子 Bot，请先在扩展弹窗粘贴配对串');
    stopRuntime(tabId);
    const durationSec = clampDuration(payload.durationSec !== undefined ? payload.durationSec : cfg.defaultDurationSec);
    const startedAt = Date.now();
    const rt: TabRadarRuntime = {
      tabId,
      port: tabTopPorts.get(tabId) || null,
      cfg,
      targetAddress,
      siteTag: String(payload.siteTag || ''),
      durationSec,
      startedAt,
      deadlineAt: startedAt + durationSec * 1000,
      baselineID: 0,
      baselineReady: false,
      status: 'listening',
      hit: null,
      stopped: false,
      running: false,
      generation: 0,
    };
    tabRadars.set(tabId, rt);
    startRuntimeLoop(rt);
    persistRuntimeSnapshot(rt);
    return { started: true, snapshot: snapshotOf(rt) };
  }

  if (type === 'stop_tab_radar') {
    const tabId = tabIdOfSender(sender);
    if (tabId != null) stopRuntime(tabId);
    return { stopped: true };
  }

  if (type === 'broadcast_fill_otp') {
    const tabId = tabIdOfSender(sender);
    const code = String((message as any).code || '').trim();
    if (tabId == null || !code) return { filled: false };
    const targetAddress = String((message as any).targetAddress || '').trim();
    const filled = await broadcastFillOTPToTab(tabId, code, targetAddress);
    return { filled };
  }

  throw new Error(`未知消息类型: ${String(type)}`);
}

async function fetchOtpListItems(cfg: ExtensionConfig, path: string): Promise<any[]> {
  const res = await botRequest(cfg, path);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(formatHttpError(res.status, text));
  }
  const data: any = await res.json().catch(() => ({}));
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.result?.items)) return data.result.items;
  if (Array.isArray(data?.result)) return data.result;
  if (Array.isArray(data?.data?.items)) return data.data.items;
  return [];
}

// ------------------------- 按 TabId 持久化的接码雷达 -------------------------

interface TabRadarRuntime {
  tabId: number;
  port: any | null;
  cfg: ExtensionConfig | null;
  targetAddress: string;
  siteTag: string;
  durationSec: number;
  startedAt: number;
  deadlineAt: number;
  baselineID: number;
  baselineReady: boolean;
  status: 'listening' | 'hit' | 'timeout' | 'error';
  hit: OTPWaitHit | null;
  errorMessage?: string;
  stopped: boolean;
  running: boolean;
  abort?: AbortController;
  abortTimer?: ReturnType<typeof setTimeout>;
  generation: number;
}

const tabRadars = new Map<number, TabRadarRuntime>();
const tabTopPorts = new Map<number, any>();
const tabStartTokens = new Map<number, number>();

function tabIdOfSender(sender: any): number | null {
  const raw = sender?.tab?.id;
  if (raw === null || raw === undefined) return null;
  const id = Number(raw);
  return Number.isFinite(id) ? id : null;
}

function bumpStartToken(tabId: number): number {
  const next = (tabStartTokens.get(tabId) || 0) + 1;
  tabStartTokens.set(tabId, next);
  return next;
}

function snapshotOf(rt: TabRadarRuntime): TabRadarSnapshot {
  return {
    tabId: rt.tabId,
    status: rt.status,
    targetAddress: rt.targetAddress,
    siteTag: rt.siteTag,
    startedAt: rt.startedAt,
    deadlineAt: rt.deadlineAt,
    durationSec: rt.durationSec,
    baselineID: rt.baselineID,
    hit: rt.hit,
    errorMessage: rt.errorMessage,
  };
}

function sessionStorageAvailable(): boolean {
  try {
    return Boolean(
      chrome?.storage?.session &&
        typeof chrome.storage.session.get === 'function' &&
        typeof chrome.storage.session.set === 'function'
    );
  } catch {
    return false;
  }
}

function readTabRadarSnapshots(): Promise<Record<string, TabRadarSnapshot>> {
  return new Promise((resolve) => {
    if (!sessionStorageAvailable()) {
      resolve({});
      return;
    }
    try {
      chrome.storage.session.get([SESSION_RADARS_KEY], (res: any) => {
        const map = res ? res[SESSION_RADARS_KEY] : null;
        resolve(map && typeof map === 'object' ? map : {});
      });
    } catch {
      resolve({});
    }
  });
}

function writeTabRadarSnapshots(map: Record<string, TabRadarSnapshot>): Promise<void> {
  return new Promise((resolve) => {
    if (!sessionStorageAvailable()) {
      resolve();
      return;
    }
    try {
      chrome.storage.session.set({ [SESSION_RADARS_KEY]: map }, () => resolve());
    } catch {
      resolve();
    }
  });
}

let snapshotWriteChain: Promise<void> = Promise.resolve();

function persistRuntimeSnapshot(rt: TabRadarRuntime): void {
  const snap = snapshotOf(rt);
  snapshotWriteChain = snapshotWriteChain
    .then(async () => {
      const all = await readTabRadarSnapshots();
      all[String(rt.tabId)] = snap;
      await writeTabRadarSnapshots(all);
    })
    .catch(() => undefined);
}

function removeRuntimeSnapshot(tabId: number): void {
  snapshotWriteChain = snapshotWriteChain
    .then(async () => {
      const all = await readTabRadarSnapshots();
      if (Object.prototype.hasOwnProperty.call(all, String(tabId))) {
        delete all[String(tabId)];
        await writeTabRadarSnapshots(all);
      }
    })
    .catch(() => undefined);
}

function clearRuntimeTimers(rt: TabRadarRuntime): void {
  if (rt.abortTimer) {
    clearTimeout(rt.abortTimer);
    rt.abortTimer = undefined;
  }
}

function postToRuntime(rt: TabRadarRuntime, msg: RadarPortMessage): void {
  const port = rt.port;
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch {
    // 新页面跳转导致旧 Port 断开：仅解绑，严禁中止轮询
    if (rt.port === port) rt.port = null;
  }
}

function sleepAbortable(rt: TabRadarRuntime, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const end = Date.now() + ms;
    const tick = () => {
      if (rt.stopped || Date.now() >= end) {
        resolve();
        return;
      }
      setTimeout(tick, Math.min(120, Math.max(10, end - Date.now())));
    };
    if (rt.stopped) resolve();
    else setTimeout(tick, Math.min(120, ms));
  });
}

function stopRuntime(tabId: number): void {
  const rt = tabRadars.get(tabId);
  if (rt) {
    rt.stopped = true;
    rt.generation += 1;
    clearRuntimeTimers(rt);
    try {
      rt.abort?.abort();
    } catch {
      // ignore
    }
    postToRuntime(rt, { type: 'radar_status', status: 'stopped' });
    tabRadars.delete(tabId);
  }
  removeRuntimeSnapshot(tabId);
}

function finishTerminalRuntime(rt: TabRadarRuntime, msg: RadarTimeoutMessage | RadarErrorMessage): void {
  clearRuntimeTimers(rt);
  rt.stopped = true;
  try {
    rt.abort?.abort();
  } catch {
    // ignore
  }
  if (msg.type === 'radar_timeout') {
    rt.status = 'timeout';
    rt.hit = null;
  } else {
    rt.status = 'error';
    rt.errorMessage = msg.message;
  }
  postToRuntime(rt, msg);
  if (tabRadars.get(rt.tabId) === rt) tabRadars.delete(rt.tabId);
  removeRuntimeSnapshot(rt.tabId);
}

async function runRadar(rt: TabRadarRuntime): Promise<void> {
  if (rt.stopped || rt.running) return;
  rt.running = true;
  const myGen = rt.generation;
  const alive = () => !rt.stopped && myGen === rt.generation && tabRadars.get(rt.tabId) === rt;
  try {
    let cfg = rt.cfg;
    if (!cfg) {
      cfg = await loadConfig();
      rt.cfg = cfg;
    }
    if (!alive()) return;
    if (!cfg.botToken) {
      finishTerminalRuntime(rt, {
        type: 'radar_error',
        message: '尚未配对子 Bot，请先在扩展弹窗粘贴配对串',
        code: 'not_paired',
      });
      return;
    }
    if (!rt.startedAt) rt.startedAt = Date.now();
    if (!rt.deadlineAt) rt.deadlineAt = rt.startedAt + rt.durationSec * 1000;

    // 1) 基线：先取当前最新 update_id，杜绝误匹配填表前旧码
    if (!rt.baselineReady) {
      try {
        const ctrl = new AbortController();
        rt.abort = ctrl;
        const res = await botRequest(cfg, '/api/bot/v1/otp/list?limit=1', { signal: ctrl.signal });
        if (!alive()) return;
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          finishTerminalRuntime(rt, {
            type: 'radar_error',
            message: `基线查询失败：${formatHttpError(res.status, text)}`,
            code: String(res.status),
          });
          return;
        }
        const data: any = await res.json().catch(() => ({}));
        const items = Array.isArray(data?.items) ? data.items : [];
        if (items.length > 0) rt.baselineID = Number(items[0]?.update_id) || 0;
        rt.baselineReady = true;
      } catch (err) {
        if (rt.stopped) return;
        finishTerminalRuntime(rt, {
          type: 'radar_error',
          message: `连接本机 MailLite 失败：${errMsg(err)}`,
          code: 'network',
        });
        return;
      }
      if (!alive()) return;
    }

    rt.status = 'listening';
    const listening: RadarStatusMessage = {
      type: 'radar_status',
      status: 'listening',
      targetAddress: rt.targetAddress,
      durationSec: rt.durationSec,
      baselineID: rt.baselineID,
      startedAt: rt.startedAt,
      deadlineAt: rt.deadlineAt,
      siteTag: rt.siteTag,
    };
    postToRuntime(rt, listening);
    persistRuntimeSnapshot(rt);

    // 2) 串行长轮询：每轮最多 25s，总预算 durationSec
    while (alive()) {
      const remainingMs = rt.deadlineAt - Date.now();
      if (remainingMs <= 400) break;
      const waitSec = Math.max(1, Math.min(MAX_WAIT_SEC, Math.floor(remainingMs / 1000) || 1));
      const path =
        `/api/bot/v1/otp/wait?fresh_only=1&consume=0&wait=${waitSec}s&within=180s` +
        `&after_id=${encodeURIComponent(String(rt.baselineID))}&to=${encodeURIComponent(rt.targetAddress)}`;

      const ctrl = new AbortController();
      rt.abort = ctrl;
      clearRuntimeTimers(rt);
      rt.abortTimer = setTimeout(() => {
        try {
          ctrl.abort();
        } catch {
          // ignore
        }
      }, (waitSec + 15) * 1000);

      let res: Response;
      try {
        res = await botRequest(cfg, path, { signal: ctrl.signal });
      } catch (err) {
        clearRuntimeTimers(rt);
        if (!alive()) return;
        if (isAbortError(err)) continue; // 本轮看门狗超时，继续下一轮
        finishTerminalRuntime(rt, {
          type: 'radar_error',
          message: `接码轮询网络错误：${errMsg(err)}`,
          code: 'network',
        });
        return;
      }
      clearRuntimeTimers(rt);
      if (!alive()) return;

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        if (res.status === 429) {
          await sleepAbortable(rt, 1500);
          continue;
        }
        if (res.status >= 500) {
          await sleepAbortable(rt, 800);
          continue;
        }
        finishTerminalRuntime(rt, { type: 'radar_error', message: formatHttpError(res.status, text), code: String(res.status) });
        return;
      }

      let data: any;
      try {
        data = await res.json();
      } catch {
        await sleepAbortable(rt, 300);
        continue;
      }
      if (!alive()) return;
      if (data && data.found === true) {
        const hit = toHit(data);
        if (hit.update_id > rt.baselineID) rt.baselineID = hit.update_id;
        rt.status = 'hit';
        rt.hit = hit;
        const hitMsg: RadarHitMessage = { type: 'radar_hit', hit };
        postToRuntime(rt, hitMsg);
        persistRuntimeSnapshot(rt);
        return;
      }
      // found=false：短间隔续查，避免边缘抖动造成空转
      await sleepAbortable(rt, 200);
    }

    if (!alive()) return;
    finishTerminalRuntime(rt, { type: 'radar_timeout' });
  } finally {
    if (myGen === rt.generation) rt.running = false;
  }
}

function startRuntimeLoop(rt: TabRadarRuntime): void {
  void runRadar(rt).catch((err) => {
    finishTerminalRuntime(rt, { type: 'radar_error', message: `接码雷达异常：${errMsg(err)}`, code: 'internal' });
  });
}

async function hydrateRuntime(tabId: number, port: any | null): Promise<TabRadarRuntime | null> {
  const existing = tabRadars.get(tabId);
  if (existing) return existing;
  const all = await readTabRadarSnapshots();
  const snap = all[String(tabId)];
  if (!snap) return null;
  const rt: TabRadarRuntime = {
    tabId,
    port: port || tabTopPorts.get(tabId) || null,
    cfg: null,
    targetAddress: String(snap.targetAddress || ''),
    siteTag: String(snap.siteTag || ''),
    durationSec: Number(snap.durationSec) || DEFAULT_DURATION_SEC,
    startedAt: Number(snap.startedAt) || 0,
    deadlineAt: Number(snap.deadlineAt) || 0,
    baselineID: Number(snap.baselineID) || 0,
    baselineReady: true,
    status: snap.status,
    hit: snap.hit || null,
    errorMessage: snap.errorMessage,
    stopped: false,
    running: false,
    generation: 0,
  };
  if (rt.status === 'listening') {
    if (!rt.targetAddress || !(rt.deadlineAt > Date.now())) {
      removeRuntimeSnapshot(tabId);
      if (rt.port) postToRuntime(rt, { type: 'radar_timeout' });
      return null;
    }
    tabRadars.set(tabId, rt);
    return rt;
  }
  if (rt.status === 'hit' && rt.hit) {
    tabRadars.set(tabId, rt);
    return rt;
  }
  removeRuntimeSnapshot(tabId);
  return null;
}

function replayRuntime(rt: TabRadarRuntime, port: any): void {
  if (!port) return;
  try {
    if (rt.status === 'listening') {
      if (!(rt.deadlineAt > Date.now())) return;
      const msg: RadarStatusMessage = {
        type: 'radar_status',
        status: 'listening',
        targetAddress: rt.targetAddress,
        durationSec: rt.durationSec,
        baselineID: rt.baselineID,
        startedAt: rt.startedAt,
        deadlineAt: rt.deadlineAt,
        siteTag: rt.siteTag,
      };
      port.postMessage(msg);
    } else if (rt.status === 'hit' && rt.hit) {
      const msg: RadarHitMessage = { type: 'radar_hit', hit: rt.hit };
      port.postMessage(msg);
    }
  } catch {
    if (rt.port === port) rt.port = null;
  }
}

/** 用户点击回填/复制时补发 consume=1 消费锁，防止其他 Agent 重复取码 */
async function consumeLatest(targetAddress: string): Promise<void> {
  try {
    const cfg = await loadConfig();
    if (!cfg.botToken) return;
    const to = encodeURIComponent(targetAddress || '');
    const path = `/api/bot/v1/otp/wait?fresh_only=1&consume=1&wait=0${to ? `&to=${to}` : ''}`;
    const res = await botRequest(cfg, path);
    if (res.ok) {
      await res.text().catch(() => '');
    }
  } catch {
    // 消费锁失败不阻断本地回填体验
  }
}

/** 向指定 tabId 的全部帧广播回填消息（不传 frameId 即覆盖所有帧） */
function broadcastFillOTPToTab(tabId: number, code: string, targetAddress?: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { type: 'fill_otp_code', code, targetAddress }, (response: any) => {
        void chrome.runtime.lastError;
        resolve(Boolean(response && response.filled === true));
      });
    } catch {
      resolve(false);
    }
  });
}

async function fillLatestOtpByBroadcast(tabId: number): Promise<void> {
  try {
    const cfg = await loadConfig();
    const res = await botRequest(cfg, '/api/bot/v1/otp/wait?fresh_only=1&consume=0&wait=0');
    if (!res.ok) return;
    const data: any = await res.json().catch(() => null);
    if (!data || data.found !== true) return;
    const hit = toHit(data);
    if (!hit.otp_code) return;
    await broadcastFillOTPToTab(tabId, hit.otp_code, hit.to_address);
  } catch {
    // 忽略右键快捷取码失败
  }
}

chrome.runtime.onConnect.addListener((port: any) => {
  if (!port || port.name !== 'otp-radar') return;
  const tabId = tabIdOfSender(port.sender);
  if (tabId == null) return;
  if (port.sender?.frameId !== undefined && port.sender.frameId !== 0) return;

  tabTopPorts.set(tabId, port);

  port.onMessage.addListener((message: RadarPortMessage) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'start_radar') {
      stopRuntime(tabId);
      const token = bumpStartToken(tabId);
      const payload: RadarStartPayload = (message as any).payload || {};
      const targetAddress = String(payload.targetAddress || '').trim();
      if (!targetAddress) {
        try {
          port.postMessage({
            type: 'radar_error',
            message: '缺少目标邮箱地址',
            code: 'missing_target',
          } satisfies RadarErrorMessage);
        } catch {
          // ignore
        }
        return;
      }
      loadConfig()
        .then((cfg) => {
          if (tabStartTokens.get(tabId) !== token) return;
          if (tabTopPorts.get(tabId) !== port) return;
          const durationSec = clampDuration(
            payload.durationSec !== undefined ? payload.durationSec : cfg.defaultDurationSec
          );
          const startedAt = Date.now();
          const rt: TabRadarRuntime = {
            tabId,
            port,
            cfg,
            targetAddress,
            siteTag: String(payload.siteTag || ''),
            durationSec,
            startedAt,
            deadlineAt: startedAt + durationSec * 1000,
            baselineID: 0,
            baselineReady: false,
            status: 'listening',
            hit: null,
            stopped: false,
            running: false,
            generation: 0,
          };
          tabRadars.set(tabId, rt);
          startRuntimeLoop(rt);
          persistRuntimeSnapshot(rt);
        })
        .catch((err) => {
          if (tabStartTokens.get(tabId) !== token) return;
          try {
            port.postMessage({
              type: 'radar_error',
              message: errMsg(err),
              code: 'internal',
            } satisfies RadarErrorMessage);
          } catch {
            // ignore
          }
        });
      return;
    }
    if (message.type === 'stop_radar') {
      bumpStartToken(tabId);
      stopRuntime(tabId);
      return;
    }
    if (message.type === 'consume_hit') {
      const target = String((message as any).targetAddress || '').trim();
      void consumeLatest(target);
    }
  });

  port.onDisconnect.addListener(() => {
    if (tabTopPorts.get(tabId) === port) tabTopPorts.delete(tabId);
    const rt = tabRadars.get(tabId);
    if (rt && rt.port === port) {
      // 页面整页跳转：仅解绑 Port，严禁中止正在进行的 runRadar 轮询
      rt.port = null;
    }
  });

  // 挂载该 tabId 已有会话（内存或 chrome.storage.session 恢复）并重放
  void (async () => {
    let rt = tabRadars.get(tabId) || null;
    if (!rt) rt = await hydrateRuntime(tabId, port);
    if (!rt) return;
    if (tabTopPorts.get(tabId) !== port) return;
    rt.port = port;
    if (rt.status === 'listening') {
      if (rt.deadlineAt > Date.now()) {
        replayRuntime(rt, port);
        if (!rt.running) startRuntimeLoop(rt);
      } else {
        finishTerminalRuntime(rt, { type: 'radar_timeout' });
      }
    } else if (rt.status === 'hit' && rt.hit) {
      replayRuntime(rt, port);
    }
  })();
});

if (chrome.tabs && chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId: number) => {
    const id = Number(tabId);
    if (!Number.isFinite(id)) return;
    bumpStartToken(id);
    stopRuntime(id);
    tabTopPorts.delete(id);
    tabStartTokens.delete(id);
  });
}

// ------------------------- 右键菜单与快捷键 -------------------------

function sendActionToTab(tabId: number, action: string): void {
  if (tabId == null) return;
  try {
    chrome.tabs.sendMessage(tabId, { type: 'context_action', action }, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    // 当前页无法注入（如 chrome:// 页面）
  }
}

function sendActionToActiveTab(action: string): void {
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs: any[]) => {
      const tab = tabs && tabs[0];
      if (tab && tab.id != null) sendActionToTab(tab.id, action);
    });
  } catch {
    // ignore
  }
}

function setupContextMenus(): void {
  if (!chrome.contextMenus) return;
  try {
    chrome.contextMenus.removeAll(() => {
      try {
        chrome.contextMenus.create({
          id: MENU_TOGGLE,
          title: 'MailLite 接码助手：唤出/隐藏快捷面板',
          contexts: ['page', 'editable'],
        });
        chrome.contextMenus.create({
          id: MENU_ALIAS,
          title: 'MailLite 接码助手：填入站点别名',
          contexts: ['editable'],
        });
        chrome.contextMenus.create({
          id: MENU_OTP,
          title: 'MailLite 接码助手：填入最新验证码',
          contexts: ['editable'],
        });
      } catch {
        // ignore duplicate creation
      }
    });
  } catch {
    // ignore
  }
}

chrome.runtime.onInstalled.addListener(() => {
  setupContextMenus();
});

if (chrome.runtime.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
  chrome.runtime.onStartup.addListener(() => {
    setupContextMenus();
  });
}

if (chrome.contextMenus && chrome.contextMenus.onClicked) {
  chrome.contextMenus.onClicked.addListener((info: any, tab: any) => {
    if (info?.menuItemId === MENU_OTP) {
      if (tab && tab.id != null) {
        void fillLatestOtpByBroadcast(Number(tab.id));
      } else {
        try {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs: any[]) => {
            const active = tabs && tabs[0];
            if (active && active.id != null) void fillLatestOtpByBroadcast(Number(active.id));
          });
        } catch {
          // ignore
        }
      }
      return;
    }
    const map: Record<string, string> = {
      [MENU_TOGGLE]: 'toggle_floating_bar',
      [MENU_ALIAS]: 'fill_alias',
    };
    const action = map[info?.menuItemId];
    if (!action) return;
    if (tab && tab.id != null) {
      sendActionToTab(tab.id, action);
    } else {
      sendActionToActiveTab(action);
    }
  });
}

if (chrome.commands && chrome.commands.onCommand) {
  chrome.commands.onCommand.addListener((command: string) => {
    if (command === 'toggle-floating-bar') {
      sendActionToActiveTab('toggle_floating_bar');
    }
  });
}

// ------------------------- 运行时消息入口 -------------------------

chrome.runtime.onMessage.addListener((message: RuntimeRequest, sender: any, sendResponse: (resp: RuntimeResponse) => void) => {
  handleRuntimeMessage(message, sender).then(
    (data) => {
      sendResponse({ ok: true, data });
    },
    (err) => {
      sendResponse({ ok: false, error: errMsg(err) });
    }
  );
  return true;
});