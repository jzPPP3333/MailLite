// 全局时间戳完整日期展开偏好：任一 ToggleableTimestamp 点击切换后，全视图所有时间戳同步联动并持久化
export const SHOW_FULL_TIMESTAMP_STORAGE_KEY = 'mh_show_full_timestamp_v1';

const listeners = new Set<() => void>();

let initialized = false;
let cachedShowFull = false;
let storageListenerAttached = false;

function readFromStorage(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(SHOW_FULL_TIMESTAMP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function writeToStorage(value: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SHOW_FULL_TIMESTAMP_STORAGE_KEY, value ? '1' : '0');
  } catch {
    // 忽略隐私浏览或存储配额异常
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  cachedShowFull = readFromStorage();
}

function notifyListeners(): void {
  listeners.forEach((listener) => {
    listener();
  });
}

function handleWindowStorage(event: StorageEvent): void {
  if (
    event.key !== null &&
    event.key !== SHOW_FULL_TIMESTAMP_STORAGE_KEY
  ) {
    return;
  }
  const next =
    event.key === null
      ? false
      : event.newValue === '1';
  if (next === cachedShowFull && initialized) return;
  initialized = true;
  cachedShowFull = next;
  notifyListeners();
}

export function getShowFullTimestamp(): boolean {
  ensureInitialized();
  return cachedShowFull;
}

export function setShowFullTimestamp(next: boolean): boolean {
  ensureInitialized();
  const normalized = Boolean(next);
  writeToStorage(normalized);
  if (cachedShowFull === normalized) {
    return cachedShowFull;
  }
  cachedShowFull = normalized;
  notifyListeners();
  return cachedShowFull;
}

export function toggleShowFullTimestamp(): boolean {
  return setShowFullTimestamp(!getShowFullTimestamp());
}

export function subscribeShowFullTimestamp(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  if (
    !storageListenerAttached &&
    typeof window !== 'undefined' &&
    typeof window.addEventListener === 'function'
  ) {
    window.addEventListener('storage', handleWindowStorage);
    storageListenerAttached = true;
  }

  return () => {
    listeners.delete(listener);
    if (
      listeners.size === 0 &&
      storageListenerAttached &&
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('storage', handleWindowStorage);
      storageListenerAttached = false;
    }
  };
}

export function resetShowFullTimestampStateForTest(initial = false): void {
  initialized = false;
  cachedShowFull = Boolean(initial);
  listeners.clear();
  if (
    storageListenerAttached &&
    typeof window !== 'undefined' &&
    typeof window.removeEventListener === 'function'
  ) {
    window.removeEventListener('storage', handleWindowStorage);
    storageListenerAttached = false;
  }
}
