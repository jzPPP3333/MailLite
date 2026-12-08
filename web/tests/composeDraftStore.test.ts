import {
  createDraftAttachmentStore,
  deduplicateAttachmentFiles,
  type DraftBinaryBackend,
  type StoredDraftAttachmentsEntry,
} from '../src/utils/composeDraftStore.ts';

function assert(cond: unknown, msg: string): void {
  if (!cond) {
    throw new Error(`Assertion failed: ${msg}`);
  }
}

function createFakeBackend(delayMs = 0): {
  backend: DraftBinaryBackend;
  rawMap: Map<string, StoredDraftAttachmentsEntry>;
} {
  const rawMap = new Map<string, StoredDraftAttachmentsEntry>();
  const wait = () =>
    delayMs > 0 ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve();

  const backend: DraftBinaryBackend = {
    async get(key: string) {
      await wait();
      const hit = rawMap.get(key);
      return hit ? { ...hit, files: [...hit.files] } : null;
    },
    async put(entry: StoredDraftAttachmentsEntry) {
      await wait();
      rawMap.set(entry.key, {
        key: entry.key,
        updatedAt: entry.updatedAt,
        files: [...entry.files],
      });
    },
    async delete(key: string) {
      await wait();
      rawMap.delete(key);
    },
    async listKeysMeta() {
      await wait();
      return Array.from(rawMap.values()).map((v) => ({
        key: v.key,
        updatedAt: v.updatedAt,
      }));
    },
  };

  return { backend, rawMap };
}

// 1. 同名粘贴截图自动递增防覆盖重命名
{
  const existing = [
    new File([new Uint8Array([1, 2, 3])], 'screenshot-105230.png', {
      type: 'image/png',
      lastModified: 1700000001000,
    }),
  ];
  const incoming = [
    new File([new Uint8Array([4, 5, 6, 7])], 'screenshot-105230.png', {
      type: 'image/png',
      lastModified: 1700000002000,
    }),
    new File([new Uint8Array([8, 9])], 'screenshot-105230.png', {
      type: 'image/png',
      lastModified: 1700000003000,
    }),
  ];

  const merged = deduplicateAttachmentFiles(existing, incoming);
  assert(merged.length === 3, '合并后应保留全部 3 张截图附件');
  assert(
    merged[0].name === 'screenshot-105230.png' &&
      merged[1].name === 'screenshot-105230-2.png' &&
      merged[2].name === 'screenshot-105230-3.png',
    '同一秒连续粘贴同名截图时应自动追加 -2 / -3 序号防止收件端同名覆盖'
  );
  assert(
    merged[1].size === 4 && merged[2].size === 2,
    '重命名后的 File 字节大小与内容必须完整无损'
  );
}

// 2. L1 内存同步直出（关窗重开 0ms 恢复）+ L2 持久化跨刷新恢复（Blob 与 ArrayBuffer 双模式）
await (async () => {
  for (const preferArrayBuffer of [false, true]) {
    const { backend, rawMap } = createFakeBackend(5);
    const store = createDraftAttachmentStore({
      backend,
      preferArrayBuffer,
    });

    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 99, 100]);
    const pdfBytes = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]);
    const shot = new File([pngBytes], 'screenshot-110500.png', {
      type: 'image/png',
      lastModified: 1733627100000,
    });
    const doc = new File([pdfBytes], 'quote.pdf', {
      type: 'application/pdf',
      lastModified: 1733627200000,
    });

    // 发起 saveFiles 后不等 Promise 完成，L1 内存热缓存也必须已经同步可读（对应粘贴后即刻关窗重开）
    const savePromise = store.saveFiles('mh_compose_draft_new', [shot, doc]);
    const syncHit = store.getMemoryFiles('mh_compose_draft_new');
    assert(
      syncHit !== null &&
        syncHit.length === 2 &&
        syncHit[0].name === 'screenshot-110500.png' &&
        syncHit[1].name === 'quote.pdf',
      'saveFiles 调用当帧必须同步写入 L1 内存缓存，确保即刻关窗重开零延迟命中'
    );

    await savePromise;
    assert(rawMap.has('mh_compose_draft_new'), 'L2 持久化后端应成功写入草稿附件记录');

    // 模拟浏览器刷新页面（清空 L1 内存缓存），验证从 L2 无损还原 File[]
    store.clearMemoryCache();
    assert(
      store.getMemoryFiles('mh_compose_draft_new') === null,
      '清空 L1 后同步缓存应为空'
    );

    const restored = await store.loadFiles('mh_compose_draft_new');
    assert(
      restored.length === 2,
      `跨刷新恢复应还原 2 个附件 (preferArrayBuffer=${String(preferArrayBuffer)})`
    );
    assert(
      restored[0].name === 'screenshot-110500.png' &&
        restored[0].type === 'image/png' &&
        restored[0].lastModified === 1733627100000,
      '还原截图的文件名、MIME 类型与时间戳应与原文件严格一致'
    );
    const restoredPngBytes = new Uint8Array(await restored[0].arrayBuffer());
    assert(
      restoredPngBytes.length === pngBytes.length &&
        restoredPngBytes.every((b, idx) => b === pngBytes[idx]),
      '还原截图的二进制字节流必须 100% 无损一致'
    );

    // L2 加载成功后应自动回填 L1 内存缓存
    const warmHit = store.getMemoryFiles('mh_compose_draft_new');
    assert(
      warmHit !== null && warmHit.length === 2,
      'L2 异步水合完成后应回填 L1 内存缓存'
    );

    // 清空草稿或发送成功后应同时清理 L1 与 L2
    await store.removeFiles('mh_compose_draft_new');
    assert(
      store.getMemoryFiles('mh_compose_draft_new') === null &&
        !rawMap.has('mh_compose_draft_new'),
      'removeFiles 后 L1 与 L2 草稿附件必须同步清空'
    );
  }
})();

// 3. 竞态防护：在途慢速加载期间用户点击「清空草稿」，旧异步读取绝不能把已清空的附件回填进 L1
await (async () => {
  const { backend } = createFakeBackend(25);
  const store = createDraftAttachmentStore({ backend });

  const shot = new File([new Uint8Array([1, 2, 3, 4])], 'race.png', {
    type: 'image/png',
  });
  await store.saveFiles('mh_compose_draft_race', [shot]);
  store.clearMemoryCache();

  const inflightLoad = store.loadFiles('mh_compose_draft_race');
  // 加载尚未完成时用户立即点击了「清空草稿」
  const removePromise = store.removeFiles('mh_compose_draft_race');
  await Promise.all([inflightLoad, removePromise]);

  assert(
    store.getMemoryFiles('mh_compose_draft_race') === null,
    '加载期间发生 removeFiles 时，过期的加载结果不得回填污染 L1 缓存'
  );
  const afterClear = await store.loadFiles('mh_compose_draft_race');
  assert(afterClear.length === 0, 'removeFiles 后再次读取必须为空');
})();

// 4. 容量护栏与 LRU 条数淘汰
await (async () => {
  const { backend, rawMap } = createFakeBackend(0);
  const store = createDraftAttachmentStore({
    backend,
    maxPersistedEntries: 2,
    maxPersistedBytes: 16,
  });

  // 超过 maxPersistedBytes (16B) 的超大附件：保留在 L1 供当次会话恢复，但不刷入 L2 磁盘
  const huge = new File([new Uint8Array(32)], 'huge.zip', {
    type: 'application/zip',
  });
  await store.saveFiles('mh_draft_huge', [huge]);
  assert(
    store.getMemoryFiles('mh_draft_huge')?.length === 1,
    '超阈值附件仍应在 L1 内存中保留供当前会话关窗恢复'
  );
  assert(!rawMap.has('mh_draft_huge'), '超阈值附件不应刷入 L2 持久化存储');

  // LRU 持久化条数上限淘汰（保留最新 2 条）
  for (let i = 1; i <= 3; i++) {
    const small = new File([new Uint8Array([i])], `s-${i}.png`, {
      type: 'image/png',
    });
    await store.saveFiles(`mh_draft_${i}`, [small]);
    await new Promise((r) => setTimeout(r, 4));
  }
  assert(
    !rawMap.has('mh_draft_1') &&
      rawMap.has('mh_draft_2') &&
      rawMap.has('mh_draft_3'),
    '超出 maxPersistedEntries 时应自动淘汰最旧的草稿附件记录'
  );
})();

console.log('composeDraftStore tests passed.');
