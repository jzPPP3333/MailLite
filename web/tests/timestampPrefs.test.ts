import {
  SHOW_FULL_TIMESTAMP_STORAGE_KEY,
  getShowFullTimestamp,
  resetShowFullTimestampStateForTest,
  setShowFullTimestamp,
  subscribeShowFullTimestamp,
  toggleShowFullTimestamp,
} from '../src/utils/timestampPrefs.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

// 模拟浏览器 localStorage 与 window storage 事件
const store = new Map<string, string>();
const storageListeners = new Set<(event: StorageEvent) => void>();

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  },
});

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    addEventListener(type: string, fn: (event: StorageEvent) => void) {
      if (type === 'storage') storageListeners.add(fn);
    },
    removeEventListener(type: string, fn: (event: StorageEvent) => void) {
      if (type === 'storage') storageListeners.delete(fn);
    },
  },
});

// 1. 默认关闭，点击一个后所有订阅者同步切换
resetShowFullTimestampStateForTest();
assert(getShowFullTimestamp() === false, 'default state should be false');

let subACalls = 0;
let subBCalls = 0;
let subAVal = getShowFullTimestamp();
let subBVal = getShowFullTimestamp();

const unsubA = subscribeShowFullTimestamp(() => {
  subACalls += 1;
  subAVal = getShowFullTimestamp();
});
const unsubB = subscribeShowFullTimestamp(() => {
  subBCalls += 1;
  subBVal = getShowFullTimestamp();
});

assert(storageListeners.size === 1, 'should attach one shared storage listener');

const nextOn = toggleShowFullTimestamp();
assert(nextOn === true, 'toggle should switch to true');
assert(subACalls === 1 && subBCalls === 1, 'all subscribers should be notified once');
assert(subAVal === true && subBVal === true, 'all subscribers should see true');
assert(
  store.get(SHOW_FULL_TIMESTAMP_STORAGE_KEY) === '1',
  'preference should persist to localStorage'
);

// 2. 相同值写入幂等，不触发多余重渲染
setShowFullTimestamp(true);
assert(subACalls === 1 && subBCalls === 1, 'setting same value should not re-notify');

// 3. 再次点击任意一个，全部同步收起
const nextOff = toggleShowFullTimestamp();
assert(nextOff === false, 'second toggle should switch back to false');
assert(subACalls === 2 && subBCalls === 2, 'all subscribers should be notified on collapse');
assert(subAVal === false && subBVal === false, 'all subscribers should see false');
assert(
  store.get(SHOW_FULL_TIMESTAMP_STORAGE_KEY) === '0',
  'collapsed state should persist to localStorage'
);

// 4. 跨标签页 storage 事件同步
storageListeners.forEach((fn) =>
  fn({
    key: SHOW_FULL_TIMESTAMP_STORAGE_KEY,
    newValue: '1',
  } as StorageEvent)
);
assert(getShowFullTimestamp() === true, 'storage event should update snapshot to true');
assert(subACalls === 3 && subBCalls === 3, 'storage event should notify all subscribers');

// 5. storage.clear()（key === null）重置为 false
storageListeners.forEach((fn) =>
  fn({
    key: null,
    newValue: null,
  } as StorageEvent)
);
assert(getShowFullTimestamp() === false, 'storage clear should reset snapshot to false');
assert(subACalls === 4 && subBCalls === 4, 'storage clear should notify all subscribers');

// 6. 取消全部订阅后清理 window storage 监听
unsubA();
assert(storageListeners.size === 1, 'listener stays active while one subscriber remains');
unsubB();
assert(storageListeners.size === 0, 'listener should be cleaned up when no subscribers remain');

// 7. 刷新页面后从 localStorage 恢复上次偏好
store.set(SHOW_FULL_TIMESTAMP_STORAGE_KEY, '1');
resetShowFullTimestampStateForTest();
assert(
  getShowFullTimestamp() === true,
  'fresh initialization should restore persisted full-date preference'
);

console.log('timestampPrefs.test.ts passed');
