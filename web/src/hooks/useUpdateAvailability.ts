import { useEffect, useSyncExternalStore } from 'react';
import {
  api,
  type ReleaseCheckInfo,
  type StagedUpdateInfo,
  type SystemVersionInfo,
  type UpdateConfigInfo,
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
  UPDATE_STAGED_EVENT,
  type UpdateAvailabilityCacheRecord,
  type UpdateAvailabilitySnapshot,
} from '../utils/updateAvailability';

const INITIAL_CHECK_DELAY_MS = 3_500;
const PERIODIC_POLL_INTERVAL_MS = 15 * 60 * 1000;

type Listener = () => void;

const listeners = new Set<Listener>();

let runtimeInfo: SystemVersionInfo | null = null;
let stagedInfo: StagedUpdateInfo | null = null;
let cacheRecord: UpdateAvailabilityCacheRecord | null = readCacheFromStorage();
let currentSnapshot: UpdateAvailabilitySnapshot =
  deriveUpdateAvailabilityFromCache(cacheRecord, runtimeInfo, stagedInfo);

let lifecycleActive = false;
let inFlightCheck: Promise<void> | null = null;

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

export function publishUpdateConfig(cfg: UpdateConfigInfo | null | undefined): void {
  if (!cfg) return;
  if (cfg.runtime) {
    runtimeInfo = cfg.runtime;
  }
  stagedInfo = cfg.staged_update || null;
  recomputeFromCurrentState();
}

export function publishStagedUpdate(staged: StagedUpdateInfo | null | undefined): void {
  if (!staged) return;
  stagedInfo = staged;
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

async function runSilentUpdateCheck(force = false): Promise<void> {
  if (typeof window === 'undefined') return;
  if (inFlightCheck) return inFlightCheck;

  inFlightCheck = (async () => {
    try {
      const cfg = await api.getUpdateConfig();
      publishUpdateConfig(cfg);

      const now = Date.now();
      cacheRecord = readCacheFromStorage() || cacheRecord;
      const curVer = cfg.runtime?.current_version || '';
      const curEdition = cfg.runtime?.edition || (IS_LITE_EDITION ? 'lite' : 'full');

      if (
        !force &&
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

      if (
        typeof navigator !== 'undefined' &&
        navigator.onLine === false &&
        !force
      ) {
        return;
      }

      const locale = getCurrentLocale() === 'en' ? 'en' : 'zh';
      const res = await api.checkSystemUpdate('github', { locale });
      publishUpdateCheckResult(res);
    } catch {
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
      inFlightCheck = null;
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
  if (ev.key !== UPDATE_AVAILABILITY_STORAGE_KEY) return;
  cacheRecord = readCacheFromStorage();
  recomputeFromCurrentState();
}

function isWakeRecheckVisible(): boolean {
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
    return false;
  }
  return getAppVisible();
}

function handleVisibilityChange(): void {
  if (!isWakeRecheckVisible()) return;
  handleWakeRecheck();
}

function handleWakeRecheck(): void {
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
    void runSilentUpdateCheck(false);
  }
}

function ensureLifecycleStarted(): void {
  if (lifecycleActive || typeof window === 'undefined') return;
  lifecycleActive = true;

  window.addEventListener(UPDATE_STAGED_EVENT, handleStagedEvent as EventListener);
  window.addEventListener('storage', handleStorageEvent);
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('focus', handleWakeRecheck);
  window.addEventListener('online', handleWakeRecheck);
  subscribeAppVisibility((visible) => {
    if (visible) handleWakeRecheck();
  });

  window.setTimeout(() => {
    void runSilentUpdateCheck(false);
  }, INITIAL_CHECK_DELAY_MS);

  window.setInterval(() => {
    if (!isWakeRecheckVisible()) return;
    handleWakeRecheck();
  }, PERIODIC_POLL_INTERVAL_MS);
}

function subscribe(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): UpdateAvailabilitySnapshot {
  return currentSnapshot;
}

function getServerSnapshot(): UpdateAvailabilitySnapshot {
  return EMPTY_UPDATE_AVAILABILITY;
}

export function useUpdateAvailability(): UpdateAvailabilitySnapshot {
  useEffect(() => {
    ensureLifecycleStarted();
  }, []);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export { deriveUpdateAvailability };
