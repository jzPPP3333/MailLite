import { useSyncExternalStore } from 'react';
import {
  api,
  type ReleaseCheckInfo,
  type StagedUpdateInfo,
  type SystemVersionInfo,
  type UpdateConfigInfo,
  type UpdateProgressInfo,
} from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import { getAppVisible, subscribeAppVisibility } from './useAppVisibility';
import { getCurrentLocale } from '../i18n';
import {
  deriveUpdateAvailability,
  deriveUpdateAvailabilityFromCache,
  deriveUpdateAvailabilityFromCheck,
  EMPTY_UPDATE_AVAILABILITY,
  normalizeUpdateAvailabilityCache,
  shouldRunBackgroundUpdateCheck,
  UPDATE_AVAILABILITY_STORAGE_KEY,
  UPDATE_CHECK_TTL_MS,
  UPDATE_PROGRESS_EVENT,
  UPDATE_STAGED_EVENT,
  type UpdateAvailabilityCacheRecord,
  type UpdateAvailabilitySnapshot,
} from '../utils/updateAvailability';

const AUTO_CHECK_KEY = 'mh_auto_check_updates';
const INITIAL_CHECK_DELAY_MS = 3_500;
const PERIODIC_POLL_INTERVAL_MS = 15 * 60 * 1000;

type Listener = () => void;

const listeners = new Set<Listener>();
const progressListeners = new Set<Listener>();

let updateProgress: UpdateProgressInfo | null = null;
let runtimeInfo: SystemVersionInfo | null = null;
let stagedInfo: StagedUpdateInfo | null = null;
let cacheRecord: UpdateAvailabilityCacheRecord | null = readCacheFromStorage();
let currentSnapshot: UpdateAvailabilitySnapshot =
  deriveUpdateAvailabilityFromCache(cacheRecord, runtimeInfo, stagedInfo);

let autoCheckEnabled = readAutoCheckUpdates();
let stopAutomaticChecks: (() => void) | null = null;
let inFlightCheck: Promise<void> | null = null;

function readAutoCheckUpdates(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const value = window.localStorage.getItem(AUTO_CHECK_KEY);
    return value !== '0' && value !== 'false';
  } catch {
    return true;
  }
}

function readCacheFromStorage(): UpdateAvailabilityCacheRecord | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(UPDATE_AVAILABILITY_STORAGE_KEY);
    if (!raw) return null;
    return normalizeUpdateAvailabilityCache(JSON.parse(raw));
  } catch {
    return null;
  }
}

function writeCacheToStorage(next: UpdateAvailabilityCacheRecord | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!next) {
      window.localStorage.removeItem(UPDATE_AVAILABILITY_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(
      UPDATE_AVAILABILITY_STORAGE_KEY,
      JSON.stringify(next)
    );
  } catch {
    // 存储空间受限时降级为纯内存态
  }
}

function isSameSnapshot(
  a: UpdateAvailabilitySnapshot,
  b: UpdateAvailabilitySnapshot
): boolean {
  return (
    a.hasUpdate === b.hasUpdate &&
    a.currentVersion === b.currentVersion &&
    a.edition === b.edition &&
    a.latestVersion === b.latestVersion &&
    a.releaseUrl === b.releaseUrl &&
    a.stagedReady === b.stagedReady &&
    a.stagedVersion === b.stagedVersion &&
    a.checkedAt === b.checkedAt
  );
}

function commitSnapshot(next: UpdateAvailabilitySnapshot): void {
  if (isSameSnapshot(currentSnapshot, next)) return;
  currentSnapshot = next;
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // 忽略单个监听异常，保障其余订阅者正常刷新
    }
  });
}

function recomputeFromCurrentState(): void {
  commitSnapshot(
    deriveUpdateAvailabilityFromCache(cacheRecord, runtimeInfo, stagedInfo)
  );
}

function isSameProgressInfo(
  a: UpdateProgressInfo,
  b: UpdateProgressInfo
): boolean {
  return (
    a.active === b.active &&
    a.cancellable === b.cancellable &&
    a.mode === b.mode &&
    a.phase === b.phase &&
    a.version === b.version &&
    a.asset_name === b.asset_name &&
    a.downloaded_bytes === b.downloaded_bytes &&
    a.total_bytes === b.total_bytes &&
    a.percent === b.percent &&
    a.speed_bytes_per_sec === b.speed_bytes_per_sec &&
    a.eta_seconds === b.eta_seconds &&
    a.message === b.message &&
    a.error === b.error &&
    a.updated_at === b.updated_at
  );
}

function notifyProgressListeners(): void {
  progressListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // 忽略单个监听异常，保障其余订阅者正常刷新
    }
  });
}

export function publishUpdateProgress(
  progress: UpdateProgressInfo | null | undefined
): void {
  if (progress === undefined) return;
  if (progress === null) {
    if (updateProgress === null) return;
    updateProgress = null;
    notifyProgressListeners();
    return;
  }
  if (updateProgress && isSameProgressInfo(updateProgress, progress)) return;
  updateProgress = progress;
  notifyProgressListeners();
}

function handleProgressEvent(ev: Event): void {
  const detail = (ev as CustomEvent<UpdateProgressInfo>).detail;
  if (detail && typeof detail === 'object') {
    publishUpdateProgress(detail);
  }
}

export function publishUpdateConfig(cfg: UpdateConfigInfo | null | undefined): void {
  if (!cfg) return;
  if (cfg.runtime) {
    runtimeInfo = cfg.runtime;
  }
  stagedInfo = cfg.staged_update || null;
  if (
    cfg.progress &&
    (cfg.progress.active ||
      (cfg.progress.phase && cfg.progress.phase !== 'idle'))
  ) {
    if (cfg.progress.active || !updateProgress?.active) {
      publishUpdateProgress(cfg.progress);
    }
  }
  recomputeFromCurrentState();
}

export function publishStagedUpdate(staged: StagedUpdateInfo | null | undefined): void {
  if (!staged) return;
  stagedInfo = staged;
  if (
    staged.ready &&
    updateProgress &&
    updateProgress.active &&
    (updateProgress.mode === 'stage' || updateProgress.mode === 'auto')
  ) {
    publishUpdateProgress({
      ...updateProgress,
      active: false,
      phase: 'done',
      version: staged.version || updateProgress.version,
      downloaded_bytes:
        updateProgress.total_bytes > 0
          ? updateProgress.total_bytes
          : updateProgress.downloaded_bytes,
      percent: 100,
      speed_bytes_per_sec: 0,
      eta_seconds: 0,
    });
  }
  recomputeFromCurrentState();
}

export function publishUpdateCheckResult(res: ReleaseCheckInfo | null | undefined): void {
  if (!res) return;
  const now = Date.now();
  runtimeInfo = res;
  if (res.staged_update !== undefined) {
    stagedInfo = res.staged_update || null;
  }
  const snap = deriveUpdateAvailabilityFromCheck(res, now);
  cacheRecord = {
    currentVersion: snap.currentVersion,
    edition: snap.edition,
    latestVersion: res.latest_version || snap.latestVersion,
    releaseUrl: snap.releaseUrl,
    checkedAt: now,
  };
  writeCacheToStorage(cacheRecord);
  commitSnapshot(snap);
}

function notifyListeners(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  });
}

async function runSilentUpdateCheck(signal: AbortSignal): Promise<void> {
  if (typeof window === 'undefined' || signal.aborted || !autoCheckEnabled) return;
  if (inFlightCheck) return inFlightCheck;

  inFlightCheck = (async () => {
    try {
      const cfg = await api.getUpdateConfig(signal);
      if (signal.aborted) return;
      publishUpdateConfig(cfg);

      const now = Date.now();
      cacheRecord = readCacheFromStorage() || cacheRecord;
      const curVer = cfg.runtime?.current_version || '';
      const curEdition = cfg.runtime?.edition || (IS_LITE_EDITION ? 'lite' : 'full');

      if (
        !shouldRunBackgroundUpdateCheck({
          cache: cacheRecord,
          currentVersion: curVer,
          edition: curEdition,
          now,
          ttlMs: UPDATE_CHECK_TTL_MS,
        })
      ) {
        recomputeFromCurrentState();
        return;
      }

      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return;
      }

      const locale = getCurrentLocale() === 'en' ? 'en' : 'zh';
      const res = await api.checkSystemUpdate('github', {
        locale,
        runtime: cfg.runtime,
        signal,
      });
      if (!signal.aborted) publishUpdateCheckResult(res);
    } catch {
      if (signal.aborted) return;
      const now = Date.now();
      cacheRecord = {
        currentVersion: runtimeInfo?.current_version || cacheRecord?.currentVersion || '',
        edition:
          runtimeInfo?.edition ||
          cacheRecord?.edition ||
          (IS_LITE_EDITION ? 'lite' : 'full'),
        latestVersion: cacheRecord?.latestVersion || '',
        releaseUrl: cacheRecord?.releaseUrl || EMPTY_UPDATE_AVAILABILITY.releaseUrl,
        checkedAt: cacheRecord?.checkedAt || 0,
        lastErrorAt: now,
      };
      writeCacheToStorage(cacheRecord);
      recomputeFromCurrentState();
    } finally {
      if (!signal.aborted) inFlightCheck = null;
    }
  })();

  return inFlightCheck;
}

function handleStagedEvent(ev: Event): void {
  const detail = (ev as CustomEvent<StagedUpdateInfo>).detail;
  if (detail && typeof detail === 'object') {
    publishStagedUpdate(detail);
  }
}

function handleStorageEvent(ev: StorageEvent): void {
  if (ev.key === AUTO_CHECK_KEY || ev.key === null) {
    applyAutoCheckUpdates(readAutoCheckUpdates());
  }
  if (ev.key !== UPDATE_AVAILABILITY_STORAGE_KEY && ev.key !== null) return;
  cacheRecord = readCacheFromStorage();
  recomputeFromCurrentState();
}

function isWakeRecheckVisible(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false;
  }
  return getAppVisible();
}

function handleWakeRecheck(signal: AbortSignal): void {
  if (!isWakeRecheckVisible()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return;
  }
  const now = Date.now();
  cacheRecord = readCacheFromStorage() || cacheRecord;
  if (
    shouldRunBackgroundUpdateCheck({
      cache: cacheRecord,
      currentVersion: runtimeInfo?.current_version || cacheRecord?.currentVersion || '',
      edition:
        runtimeInfo?.edition ||
        cacheRecord?.edition ||
        (IS_LITE_EDITION ? 'lite' : 'full'),
      now,
      ttlMs: UPDATE_CHECK_TTL_MS,
    })
  ) {
    void runSilentUpdateCheck(signal);
  }
}

function syncAutomaticChecks(): void {
  if (!autoCheckEnabled || !listeners.size) {
    stopAutomaticChecks?.();
    stopAutomaticChecks = null;
    return;
  }
  if (stopAutomaticChecks || typeof window === 'undefined') return;

  const controller = new AbortController();
  const wake = () => handleWakeRecheck(controller.signal);
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  const unsubVis = subscribeAppVisibility((visible) => {
    if (visible) wake();
  });
  const initial = window.setTimeout(() => {
    void runSilentUpdateCheck(controller.signal);
  }, INITIAL_CHECK_DELAY_MS);
  const interval = window.setInterval(wake, PERIODIC_POLL_INTERVAL_MS);

  stopAutomaticChecks = () => {
    window.clearTimeout(initial);
    window.clearInterval(interval);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('focus', wake);
    window.removeEventListener('online', wake);
    unsubVis();
    controller.abort();
    inFlightCheck = null;
  };
}

function applyAutoCheckUpdates(enabled: boolean): void {
  if (autoCheckEnabled === enabled) return;
  autoCheckEnabled = enabled;
  syncAutomaticChecks();
  notifyListeners();
}

export function setAutoCheckUpdates(enabled: boolean): void {
  try {
    window.localStorage.setItem(AUTO_CHECK_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
  applyAutoCheckUpdates(enabled);
}

export function subscribeUpdateAvailability(listener: Listener): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== 'undefined') {
    window.addEventListener(UPDATE_STAGED_EVENT, handleStagedEvent as EventListener);
    window.addEventListener('storage', handleStorageEvent);
    syncAutomaticChecks();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size && typeof window !== 'undefined') {
      window.removeEventListener(UPDATE_STAGED_EVENT, handleStagedEvent as EventListener);
      window.removeEventListener('storage', handleStorageEvent);
      syncAutomaticChecks();
    }
  };
}

export function useAutoCheckUpdates(): boolean {
  return useSyncExternalStore(
    subscribeUpdateAvailability,
    () => autoCheckEnabled,
    () => true
  );
}

function getSnapshot(): UpdateAvailabilitySnapshot {
  return autoCheckEnabled ? currentSnapshot : EMPTY_UPDATE_AVAILABILITY;
}

function getServerSnapshot(): UpdateAvailabilitySnapshot {
  return EMPTY_UPDATE_AVAILABILITY;
}

export function useUpdateAvailability(): UpdateAvailabilitySnapshot {
  return useSyncExternalStore(subscribeUpdateAvailability, getSnapshot, getServerSnapshot);
}

function subscribeProgress(listener: Listener): () => void {
  progressListeners.add(listener);
  if (progressListeners.size === 1 && typeof window !== 'undefined') {
    window.addEventListener(UPDATE_PROGRESS_EVENT, handleProgressEvent as EventListener);
  }
  return () => {
    progressListeners.delete(listener);
    if (!progressListeners.size && typeof window !== 'undefined') {
      window.removeEventListener(
        UPDATE_PROGRESS_EVENT,
        handleProgressEvent as EventListener
      );
    }
  };
}

function getProgressSnapshot(): UpdateProgressInfo | null {
  return updateProgress;
}

function getProgressServerSnapshot(): UpdateProgressInfo | null {
  return null;
}

export function useUpdateProgress(): UpdateProgressInfo | null {
  return useSyncExternalStore(
    subscribeProgress,
    getProgressSnapshot,
    getProgressServerSnapshot
  );
}

export { deriveUpdateAvailability };
