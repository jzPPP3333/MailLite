import type {
  Account,
  MessageSummary,
  OverviewCounts,
  ProviderPreset,
  TGThreadsResponse,
} from '../api/client.ts';

/**
 * 跨工作台（经典三栏 `/` ⇄ TeleMail `/tg`）内存级热快照与开机首屏数据就绪协调器：
 * 1. 当用户在 `/` 与 `/tg` 之间切换时，新工作台在挂载第 0ms 直接同步读取内存热快照初始化 state，
 *    彻底消除“卸载旧树 -> 挂载空壳 -> 等接口返回再跳变”的二次闪烁，配合双层推拉动画实现原生级跟手；
 * 2. 提供全局一次性开机首屏数据就绪信号 `notifyBootDataReady()`，让 `<BootSplashStage>`
 *    在背后真实收件箱数据渲染上屏后再破幕消散，彻底缓冲冷启动空白。
 */

export const BOOT_DATA_READY_EVENT = 'mh:boot-data-ready';

interface WarmOverviewSnapshot {
  counts: OverviewCounts;
  accounts: Account[];
  updatedAt: number;
}

interface WarmMessagesSnapshot {
  items: MessageSummary[];
  total: number;
  updatedAt: number;
}

interface WarmTGThreadsSnapshot {
  response: TGThreadsResponse;
  updatedAt: number;
}

let warmOverview: WarmOverviewSnapshot | null = null;
let warmPresets: ProviderPreset[] | null = null;
let warmDefaultMessages: WarmMessagesSnapshot | null = null;
let warmDefaultTGThreads: WarmTGThreadsSnapshot | null = null;
let bootDataReady = false;

export function writeWarmOverview(data: {
  counts?: OverviewCounts;
  accounts?: Account[];
}): void {
  if (!data?.counts || !Array.isArray(data?.accounts)) return;
  warmOverview = {
    counts: data.counts,
    accounts: data.accounts,
    updatedAt: Date.now(),
  };
}

export function readWarmOverview(): WarmOverviewSnapshot | null {
  return warmOverview;
}

export function writeWarmPresets(list: ProviderPreset[]): void {
  if (!Array.isArray(list) || list.length === 0) return;
  warmPresets = list;
}

export function readWarmPresets(): ProviderPreset[] | null {
  return warmPresets;
}

export function writeWarmDefaultMessages(data: {
  items: MessageSummary[];
  total: number;
}): void {
  if (!Array.isArray(data?.items)) return;
  warmDefaultMessages = {
    items: data.items,
    total: data.total ?? data.items.length,
    updatedAt: Date.now(),
  };
}

export function readWarmDefaultMessages(): WarmMessagesSnapshot | null {
  return warmDefaultMessages;
}

export function writeWarmDefaultTGThreads(res: TGThreadsResponse): void {
  if (!res || res.mode !== 'sender') return;
  warmDefaultTGThreads = {
    response: res,
    updatedAt: Date.now(),
  };
}

export function readWarmDefaultTGThreads(): WarmTGThreadsSnapshot | null {
  return warmDefaultTGThreads;
}

export function invalidateWarmMessagesAndThreads(): void {
  warmDefaultMessages = null;
  warmDefaultTGThreads = null;
}

export function clearWarmWorkbenchCache(): void {
  warmOverview = null;
  warmDefaultMessages = null;
  warmDefaultTGThreads = null;
}

export function isBootDataReady(): boolean {
  return bootDataReady;
}

export function notifyBootDataReady(): void {
  if (bootDataReady) return;
  bootDataReady = true;
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event(BOOT_DATA_READY_EVENT));
  }
}

export function onBootDataReady(listener: () => void): () => void {
  if (bootDataReady) {
    listener();
    return () => undefined;
  }
  if (typeof window === 'undefined') {
    return () => undefined;
  }
  const handler = () => listener();
  window.addEventListener(BOOT_DATA_READY_EVENT, handler, { once: true });
  return () => window.removeEventListener(BOOT_DATA_READY_EVENT, handler);
}
