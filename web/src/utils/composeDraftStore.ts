/**
 * 写信弹窗与快捷回复栏的草稿持久化仓库
 *
 * 设计要点：
 * 1. 文本元数据走 localStorage（附带 sessionStorage 可选镜像），体积恒定 < 2KB，绝不触发 5MB QuotaExceededError。
 * 2. 粘贴截图与上传附件（File[]）采用「L1 内存热缓存 + L2 IndexedDB 二进制（Blob / ArrayBuffer 自动回退）」双层持久化：
 *    - 同一页面内关闭再重开写信窗：L1 同步 0ms 原样返回 File[]，零闪烁且兼容禁用 IndexedDB 的隐私环境；
 *    - 刷新页面或重启客户端后重开：L2 IndexedDB 异步无损还原 File[]（保留文件名、MIME 类型与修改时间）。
 * 3. 内置容量护栏与 LRU 过期淘汰（默认最多保留 24 份持久化附件草稿、14 天自动过期、超 35MB 超大文件仅驻留 L1 防阻塞磁盘）。
 */

export interface SerializedDraftFileRecord {
  name: string;
  type: string;
  lastModified: number;
  data: Blob | ArrayBuffer;
}

export interface StoredDraftAttachmentsEntry {
  key: string;
  updatedAt: number;
  files: SerializedDraftFileRecord[];
}

export interface DraftBinaryBackend {
  get(key: string): Promise<StoredDraftAttachmentsEntry | null>;
  put(entry: StoredDraftAttachmentsEntry): Promise<void>;
  delete(key: string): Promise<void>;
  listKeysMeta?(): Promise<Array<{ key: string; updatedAt: number }>>;
}

const IDB_DB_NAME = 'mh_draft_files_v1';
const IDB_STORE_NAME = 'draft_attachments';
const IDB_VERSION = 1;

const MAX_MEMORY_DRAFT_ENTRIES = 16;
const MAX_PERSISTED_DRAFT_ENTRIES = 24;
const MAX_PERSISTED_TOTAL_BYTES = 35 * 1024 * 1024; // 35 MB
const DRAFT_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 天

/**
 * 若新增文件与现有附件列表同名，自动在扩展名前追加递增序号（如 screenshot-105230-2.png），
 * 避免同一秒连续粘贴多张截图时在收件端产生同名附件覆盖。
 */
export function deduplicateAttachmentFiles(
  existing: readonly File[],
  incoming: readonly File[]
): File[] {
  if (incoming.length === 0) return [...existing];
  const usedNames = new Set(existing.map((f) => f.name));
  const result = [...existing];

  for (const file of incoming) {
    let candidateName = file.name || 'attachment.bin';
    if (usedNames.has(candidateName)) {
      const dotIdx = candidateName.lastIndexOf('.');
      const stem = dotIdx > 0 ? candidateName.slice(0, dotIdx) : candidateName;
      const ext = dotIdx > 0 ? candidateName.slice(dotIdx) : '';
      let seq = 2;
      while (usedNames.has(`${stem}-${seq}${ext}`)) {
        seq += 1;
      }
      candidateName = `${stem}-${seq}${ext}`;
    }
    usedNames.add(candidateName);
    if (candidateName === file.name) {
      result.push(file);
    } else {
      result.push(
        new File([file], candidateName, {
          type: file.type || 'application/octet-stream',
          lastModified: file.lastModified || Date.now(),
        })
      );
    }
  }
  return result;
}

function createIndexedDBBackend(): DraftBinaryBackend | null {
  if (typeof indexedDB === 'undefined' || !indexedDB) {
    return null;
  }

  let dbPromise: Promise<IDBDatabase> | null = null;

  const openDB = (): Promise<IDBDatabase> => {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(IDB_DB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
            db.createObjectStore(IDB_STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error || new Error('Failed to open draft IndexedDB'));
        };
        req.onblocked = () => {
          dbPromise = null;
          reject(new Error('Draft IndexedDB open blocked'));
        };
      } catch (err) {
        dbPromise = null;
        reject(err);
      }
    });
    return dbPromise;
  };

  const putRaw = async (
    db: IDBDatabase,
    entry: StoredDraftAttachmentsEntry
  ): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const store = tx.objectStore(IDB_STORE_NAME);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () =>
        reject(tx.error || new Error('Draft IndexedDB put transaction failed'));
      tx.onabort = () =>
        reject(tx.error || new Error('Draft IndexedDB put transaction aborted'));
    });

  return {
    async get(key: string): Promise<StoredDraftAttachmentsEntry | null> {
      const db = await openDB();
      return new Promise<StoredDraftAttachmentsEntry | null>(
        (resolve, reject) => {
          const tx = db.transaction(IDB_STORE_NAME, 'readonly');
          const store = tx.objectStore(IDB_STORE_NAME);
          const req = store.get(key);
          req.onsuccess = () => {
            const val = req.result as StoredDraftAttachmentsEntry | undefined;
            resolve(val && Array.isArray(val.files) ? val : null);
          };
          req.onerror = () =>
            reject(req.error || new Error('Draft IndexedDB get failed'));
        }
      );
    },

    async put(entry: StoredDraftAttachmentsEntry): Promise<void> {
      const db = await openDB();
      try {
        await putRaw(db, entry);
      } catch {
        // 兼容极少数受限 WebView 对 Blob 结构化克隆报错：自动退化为 ArrayBuffer 重试
        const bufferFiles: SerializedDraftFileRecord[] = [];
        for (const item of entry.files) {
          if (item.data instanceof ArrayBuffer) {
            bufferFiles.push(item);
          } else {
            bufferFiles.push({
              name: item.name,
              type: item.type,
              lastModified: item.lastModified,
              data: await item.data.arrayBuffer(),
            });
          }
        }
        await putRaw(db, {
          key: entry.key,
          updatedAt: entry.updatedAt,
          files: bufferFiles,
        });
      }
    },

    async delete(key: string): Promise<void> {
      const db = await openDB();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
        const store = tx.objectStore(IDB_STORE_NAME);
        store.delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(tx.error || new Error('Draft IndexedDB delete failed'));
        tx.onabort = () =>
          reject(tx.error || new Error('Draft IndexedDB delete aborted'));
      });
    },

    async listKeysMeta(): Promise<Array<{ key: string; updatedAt: number }>> {
      const db = await openDB();
      return new Promise<Array<{ key: string; updatedAt: number }>>(
        (resolve, reject) => {
          const metas: Array<{ key: string; updatedAt: number }> = [];
          const tx = db.transaction(IDB_STORE_NAME, 'readonly');
          const store = tx.objectStore(IDB_STORE_NAME);
          const req = store.openCursor();
          req.onsuccess = () => {
            const cursor = req.result;
            if (cursor) {
              const val = cursor.value as Partial<StoredDraftAttachmentsEntry>;
              if (typeof val?.key === 'string') {
                metas.push({
                  key: val.key,
                  updatedAt:
                    typeof val.updatedAt === 'number' ? val.updatedAt : 0,
                });
              }
              cursor.continue();
            } else {
              resolve(metas);
            }
          };
          req.onerror = () =>
            reject(req.error || new Error('Draft IndexedDB cursor failed'));
        }
      );
    },
  };
}

export interface DraftAttachmentStoreOptions {
  backend?: DraftBinaryBackend | null;
  maxMemoryEntries?: number;
  maxPersistedEntries?: number;
  maxPersistedBytes?: number;
  ttlMs?: number;
  preferArrayBuffer?: boolean;
}

export interface DraftAttachmentStore {
  /** 同步读取 L1 内存热缓存（同一标签页会话关闭再重开时 0ms 命中；未命中返回 null） */
  getMemoryFiles(key: string): File[] | null;
  /** 异步读取草稿附件（优先 L1，未命中时从 L2 IndexedDB 水合并回填 L1） */
  loadFiles(key: string): Promise<File[]>;
  /** 保存草稿附件（同步写入 L1，异步落盘 L2 IndexedDB 并触发过期/超量淘汰；传空数组等效于删除） */
  saveFiles(key: string, files: readonly File[]): Promise<void>;
  /** 彻底移除指定草稿的 L1 + L2 附件 */
  removeFiles(key: string): Promise<void>;
  /** 仅清空当前实例的 L1 内存缓存（主要用于模拟刷新页面的单元测试） */
  clearMemoryCache(): void;
}

function reconstructFile(rec: SerializedDraftFileRecord): File {
  const mime = rec.type || 'application/octet-stream';
  const modified =
    typeof rec.lastModified === 'number' && rec.lastModified > 0
      ? rec.lastModified
      : Date.now();
  return new File([rec.data], rec.name || 'attachment.bin', {
    type: mime,
    lastModified: modified,
  });
}

export function createDraftAttachmentStore(
  options: DraftAttachmentStoreOptions = {}
): DraftAttachmentStore {
  const backend =
    options.backend !== undefined ? options.backend : createIndexedDBBackend();
  const maxMemoryEntries = options.maxMemoryEntries ?? MAX_MEMORY_DRAFT_ENTRIES;
  const maxPersistedEntries =
    options.maxPersistedEntries ?? MAX_PERSISTED_DRAFT_ENTRIES;
  const maxPersistedBytes =
    options.maxPersistedBytes ?? MAX_PERSISTED_TOTAL_BYTES;
  const ttlMs = options.ttlMs ?? DRAFT_TTL_MS;
  const preferArrayBuffer = Boolean(options.preferArrayBuffer);

  const memoryCache = new Map<string, File[]>();
  // 每个 key 维护单调递增写世代号，防止旧的异步 put/load 晚于新的 remove/save 完成而造成脏回写
  const writeVersionMap = new Map<string, number>();

  const bumpVersion = (key: string): number => {
    const next = (writeVersionMap.get(key) ?? 0) + 1;
    writeVersionMap.set(key, next);
    return next;
  };

  const setMemory = (key: string, files: File[]) => {
    if (memoryCache.has(key)) {
      memoryCache.delete(key);
    }
    if (files.length === 0) {
      return;
    }
    memoryCache.set(key, [...files]);
    while (memoryCache.size > maxMemoryEntries) {
      const oldestKey = memoryCache.keys().next().value;
      if (oldestKey !== undefined) {
        memoryCache.delete(oldestKey);
      } else {
        break;
      }
    }
  };

  const pruneBackendIfNeeded = async (activeKey: string, now: number) => {
    if (!backend?.listKeysMeta) return;
    try {
      const metas = await backend.listKeysMeta();
      const expired = metas.filter(
        (m) => m.key !== activeKey && now - m.updatedAt > ttlMs
      );
      for (const item of expired) {
        await backend.delete(item.key).catch(() => undefined);
      }
      const remaining = metas
        .filter((m) => m.key === activeKey || now - m.updatedAt <= ttlMs)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      if (remaining.length > maxPersistedEntries) {
        for (const extra of remaining.slice(maxPersistedEntries)) {
          if (extra.key !== activeKey) {
            await backend.delete(extra.key).catch(() => undefined);
          }
        }
      }
    } catch {
      // 淘汰清理异常不影响主路径
    }
  };

  return {
    getMemoryFiles(key: string): File[] | null {
      if (!key) return null;
      const hit = memoryCache.get(key);
      if (!hit) return null;
      // 刷新 LRU 顺序
      memoryCache.delete(key);
      memoryCache.set(key, hit);
      return [...hit];
    },

    async loadFiles(key: string): Promise<File[]> {
      if (!key) return [];
      const memHit = this.getMemoryFiles(key);
      if (memHit && memHit.length > 0) {
        return memHit;
      }
      if (!backend) return [];

      const versionBeforeLoad = writeVersionMap.get(key) ?? 0;
      try {
        const entry = await backend.get(key);
        if (!entry || !Array.isArray(entry.files) || entry.files.length === 0) {
          return [];
        }
        if (Date.now() - entry.updatedAt > ttlMs) {
          await backend.delete(key).catch(() => undefined);
          return [];
        }
        const restored = entry.files.map(reconstructFile);
        // 仅在加载期间该 key 未发生过新的 save/remove 时才回填 L1 内存缓存
        if ((writeVersionMap.get(key) ?? 0) === versionBeforeLoad) {
          setMemory(key, restored);
        }
        return restored;
      } catch {
        return [];
      }
    },

    async saveFiles(key: string, files: readonly File[]): Promise<void> {
      if (!key) return;
      if (!files || files.length === 0) {
        await this.removeFiles(key);
        return;
      }

      const snapshot = [...files];
      const myVersion = bumpVersion(key);
      // 1. 同步更新 L1 内存缓存，确保即刻关闭重开 0ms 命中
      setMemory(key, snapshot);

      if (!backend) return;

      const totalBytes = snapshot.reduce((sum, f) => sum + (f.size || 0), 0);
      if (totalBytes > maxPersistedBytes) {
        // 超出单草稿磁盘持久化阈值时仅保留在 L1 内存中，清理旧的磁盘残留避免前后不一致
        await backend.delete(key).catch(() => undefined);
        return;
      }

      try {
        const serialized: SerializedDraftFileRecord[] = [];
        for (const f of snapshot) {
          const mime = f.type || 'application/octet-stream';
          const data: Blob | ArrayBuffer = preferArrayBuffer
            ? await f.arrayBuffer()
            : new Blob([f], { type: mime });
          serialized.push({
            name: f.name || 'attachment.bin',
            type: mime,
            lastModified: f.lastModified || Date.now(),
            data,
          });
        }

        // 若异步序列化期间已有更新版本的写入或删除，放弃本次过时落盘
        if ((writeVersionMap.get(key) ?? 0) !== myVersion) {
          return;
        }

        const now = Date.now();
        await backend.put({
          key,
          updatedAt: now,
          files: serialized,
        });
        void pruneBackendIfNeeded(key, now);
      } catch {
        // IndexedDB 不可用（如极端隐私沙盒）时已由 L1 内存缓存兜底
      }
    },

    async removeFiles(key: string): Promise<void> {
      if (!key) return;
      bumpVersion(key);
      memoryCache.delete(key);
      if (!backend) return;
      try {
        await backend.delete(key);
      } catch {
        // ignore
      }
    },

    clearMemoryCache(): void {
      memoryCache.clear();
    },
  };
}

export const defaultDraftAttachmentStore = createDraftAttachmentStore();
