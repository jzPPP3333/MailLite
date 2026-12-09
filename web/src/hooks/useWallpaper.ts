import { useCallback, useEffect, useState } from 'react';
import {
  BUILTIN_WALLPAPER_PRESETS,
  WALLPAPER_CHANGE_EVENT,
  computeWallpaperOpacityTokens,
  cycleWallpaperSelection,
  deleteCustomWallpaperById,
  getCustomWallpaperById,
  isWallpaperActive,
  listCustomWallpapers,
  readCachedActiveThumb,
  readWallpaperPrefs,
  resolveBuiltinPreset,
  saveCustomWallpaperFile,
  writeCachedActiveThumb,
  writeWallpaperPrefs,
  type CustomWallpaperItem,
  type WallpaperPrefs,
} from '../utils/wallpaperPrefs';

const LIBRARY_CHANGE_EVENT = 'mh:wallpaper-library-change';

// 全局单例 ObjectURL 缓存，避免多个组件订阅时重复创建或提前 revoke
let cachedCustomObjectId = '';
let cachedCustomObjectUrl = '';
let resolvingCustomPromise: Promise<string> | null = null;
let resolvingCustomTargetId = '';
let customResolveSeq = 0;

function invalidateCustomResolution(nextTargetId = ''): number {
  resolvingCustomTargetId = nextTargetId;
  resolvingCustomPromise = null;
  customResolveSeq += 1;
  return customResolveSeq;
}

function setGlobalCustomObjectUrl(id: string, nextUrl: string): void {
  if (cachedCustomObjectUrl && cachedCustomObjectUrl !== nextUrl) {
    try {
      URL.revokeObjectURL(cachedCustomObjectUrl);
    } catch {
      // ignore
    }
  }
  cachedCustomObjectId = id;
  cachedCustomObjectUrl = nextUrl;
}

async function resolveCustomWallpaperUrl(customId: string): Promise<string> {
  if (!customId) {
    invalidateCustomResolution('');
    setGlobalCustomObjectUrl('', '');
    return '';
  }
  if (cachedCustomObjectId === customId && cachedCustomObjectUrl) {
    return cachedCustomObjectUrl;
  }
  if (resolvingCustomPromise && resolvingCustomTargetId === customId) {
    return resolvingCustomPromise;
  }

  const seq = invalidateCustomResolution(customId);
  const promise = (async () => {
    const item = await getCustomWallpaperById(customId);
    const isCurrent =
      seq === customResolveSeq && resolvingCustomTargetId === customId;
    if (!item) {
      if (isCurrent) {
        setGlobalCustomObjectUrl('', '');
      }
      return '';
    }
    if (isCurrent && item.thumbDataUrl) {
      writeCachedActiveThumb(item.thumbDataUrl);
    }
    const url = item.blob ? URL.createObjectURL(item.blob) : item.thumbDataUrl;
    if (seq === customResolveSeq && resolvingCustomTargetId === customId) {
      setGlobalCustomObjectUrl(customId, url);
      return url;
    }
    if (item.blob && url.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    return cachedCustomObjectId === customId ? cachedCustomObjectUrl : '';
  })().finally(() => {
    if (seq === customResolveSeq && resolvingCustomTargetId === customId) {
      resolvingCustomPromise = null;
    }
  });

  resolvingCustomPromise = promise;
  return promise;
}

export function applyWallpaperTokensToDOM(
  prefs: WallpaperPrefs,
  hasResolvedImage: boolean
): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const active = isWallpaperActive(prefs) && hasResolvedImage;

  if (!active) {
    root.removeAttribute('data-mh-wallpaper');
    return;
  }

  root.setAttribute('data-mh-wallpaper', prefs.scope);
  const t = computeWallpaperOpacityTokens(prefs.translucencyPct);
  root.style.setProperty('--mh-wp-panel-light', String(t.panelLight));
  root.style.setProperty('--mh-wp-panel-dark', String(t.panelDark));
  root.style.setProperty('--mh-wp-tg-sidebar-light', String(t.tgSidebarLight));
  root.style.setProperty('--mh-wp-tg-sidebar-dark', String(t.tgSidebarDark));
  root.style.setProperty('--mh-wp-row-light', String(t.rowLight));
  root.style.setProperty('--mh-wp-row-dark', String(t.rowDark));
  root.style.setProperty('--mh-wp-pinned-light', String(t.pinnedRowLight));
  root.style.setProperty('--mh-wp-pinned-dark', String(t.pinnedRowDark));
  root.style.setProperty('--mh-wp-reading-light', String(t.readingLight));
  root.style.setProperty('--mh-wp-reading-dark', String(t.readingDark));
  root.style.setProperty('--mh-wp-chrome-light', String(t.chromeLight));
  root.style.setProperty('--mh-wp-chrome-dark', String(t.chromeDark));
  root.style.setProperty(
    '--mh-wp-dock-light',
    String(Math.min(0.95, Math.round((t.chromeLight + 0.05) * 1000) / 1000))
  );
  root.style.setProperty(
    '--mh-wp-dock-dark',
    String(Math.min(0.94, Math.round((t.chromeDark + 0.05) * 1000) / 1000))
  );
  root.style.setProperty(
    '--mh-wp-dock-focus-light',
    String(Math.min(0.97, Math.round((t.chromeLight + 0.12) * 1000) / 1000))
  );
  root.style.setProperty(
    '--mh-wp-dock-focus-dark',
    String(Math.min(0.96, Math.round((t.chromeDark + 0.12) * 1000) / 1000))
  );
  root.style.setProperty('--mh-wp-inspector-light', String(t.inspectorLight));
  root.style.setProperty('--mh-wp-inspector-dark', String(t.inspectorDark));
  root.style.setProperty('--mh-wp-bubble-in-light', String(t.bubbleInLight));
  root.style.setProperty('--mh-wp-bubble-in-dark', String(t.bubbleInDark));
  root.style.setProperty('--mh-wp-bubble-out-light', String(t.bubbleOutLight));
  root.style.setProperty('--mh-wp-bubble-out-dark', String(t.bubbleOutDark));
}

export function useWallpaper() {
  const [prefs, setPrefs] = useState<WallpaperPrefs>(() => readWallpaperPrefs());
  const [customImageUrl, setCustomImageUrl] = useState<string>(() => {
    const initial = readWallpaperPrefs();
    if (initial.sourceKind !== 'custom' || !initial.customId) return '';
    if (
      cachedCustomObjectId === initial.customId &&
      cachedCustomObjectUrl
    ) {
      return cachedCustomObjectUrl;
    }
    return readCachedActiveThumb();
  });

  useEffect(() => {
    const syncPrefs = () => setPrefs(readWallpaperPrefs());
    window.addEventListener(WALLPAPER_CHANGE_EVENT, syncPrefs);
    window.addEventListener('storage', syncPrefs);
    return () => {
      window.removeEventListener(WALLPAPER_CHANGE_EVENT, syncPrefs);
      window.removeEventListener('storage', syncPrefs);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (prefs.sourceKind !== 'custom' || !prefs.customId) {
      invalidateCustomResolution('');
      setGlobalCustomObjectUrl('', '');
      setCustomImageUrl('');
      return;
    }

    if (cachedCustomObjectId === prefs.customId && cachedCustomObjectUrl) {
      setCustomImageUrl(cachedCustomObjectUrl);
    } else {
      const thumb = readCachedActiveThumb();
      if (thumb) setCustomImageUrl(thumb);
    }

    void resolveCustomWallpaperUrl(prefs.customId).then((url) => {
      if (cancelled) return;
      if (!url) {
        // 自定义图片已被清空时优雅回退
        setPrefs(writeWallpaperPrefs({ sourceKind: 'none', customId: '' }));
        setCustomImageUrl('');
        return;
      }
      setCustomImageUrl(url);
    });

    return () => {
      cancelled = true;
    };
  }, [prefs.sourceKind, prefs.customId]);

  const resolvedImageUrl =
    prefs.sourceKind === 'preset'
      ? resolveBuiltinPreset(prefs.presetId).svgDataUrl
      : prefs.sourceKind === 'custom'
      ? customImageUrl
      : '';

  const active = isWallpaperActive(prefs) && Boolean(resolvedImageUrl);

  useEffect(() => {
    applyWallpaperTokensToDOM(prefs, Boolean(resolvedImageUrl));
  }, [prefs, resolvedImageUrl]);

  const updatePrefs = useCallback((patch: Partial<WallpaperPrefs>) => {
    const next = writeWallpaperPrefs(patch);
    setPrefs(next);
    return next;
  }, []);

  const selectNone = useCallback(() => {
    updatePrefs({ sourceKind: 'none' });
  }, [updatePrefs]);

  const selectPreset = useCallback(
    (presetId: string) => {
      const cur = readWallpaperPrefs();
      updatePrefs({
        scope: cur.scope === 'off' ? 'both' : cur.scope,
        sourceKind: 'preset',
        presetId,
      });
    },
    [updatePrefs]
  );

  const selectCustom = useCallback(
    (item: Pick<CustomWallpaperItem, 'id' | 'thumbDataUrl'>) => {
      if (item.thumbDataUrl) {
        writeCachedActiveThumb(item.thumbDataUrl);
      }
      const cur = readWallpaperPrefs();
      updatePrefs({
        scope: cur.scope === 'off' ? 'both' : cur.scope,
        sourceKind: 'custom',
        customId: item.id,
      });
    },
    [updatePrefs]
  );

  const importAndActivateFile = useCallback(
    async (file: File): Promise<CustomWallpaperItem> => {
      const saved = await saveCustomWallpaperFile(file);
      invalidateCustomResolution(saved.id);
      writeCachedActiveThumb(saved.thumbDataUrl);
      if (saved.blob) {
        const objUrl = URL.createObjectURL(saved.blob);
        setGlobalCustomObjectUrl(saved.id, objUrl);
        setCustomImageUrl(objUrl);
      }
      const cur = readWallpaperPrefs();
      updatePrefs({
        scope: cur.scope === 'off' ? 'both' : cur.scope,
        sourceKind: 'custom',
        customId: saved.id,
      });
      return saved;
    },
    [updatePrefs]
  );

  const toggleWallpaperEnabled = useCallback(() => {
    const cur = readWallpaperPrefs();
    if (isWallpaperActive(cur)) {
      updatePrefs({ scope: 'off' });
      return;
    }
    if (cur.sourceKind === 'none') {
      updatePrefs({
        scope: 'both',
        sourceKind: 'preset',
        presetId: cur.presetId || BUILTIN_WALLPAPER_PRESETS[0].id,
      });
      return;
    }
    updatePrefs({ scope: 'both' });
  }, [updatePrefs]);

  const cycleNextWallpaper = useCallback(async () => {
    const customs = await listCustomWallpapers();
    const cur = readWallpaperPrefs();
    const next = cycleWallpaperSelection(cur, customs);
    if (next.sourceKind === 'custom') {
      const hit = customs.find((c) => c.id === next.customId);
      if (hit?.thumbDataUrl) writeCachedActiveThumb(hit.thumbDataUrl);
    }
    updatePrefs(next);
  }, [updatePrefs]);

  return {
    prefs,
    active,
    resolvedImageUrl,
    updatePrefs,
    selectNone,
    selectPreset,
    selectCustom,
    importAndActivateFile,
    toggleWallpaperEnabled,
    cycleNextWallpaper,
  };
}

export function useCustomWallpaperLibrary() {
  const [items, setItems] = useState<CustomWallpaperItem[]>([]);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    const list = await listCustomWallpapers();
    setItems(list);
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
    const onChange = () => void reload();
    window.addEventListener(LIBRARY_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(LIBRARY_CHANGE_EVENT, onChange);
  }, [reload]);

  const removeItem = useCallback(
    async (id: string) => {
      await deleteCustomWallpaperById(id);
      if (cachedCustomObjectId === id) {
        setGlobalCustomObjectUrl('', '');
      }
      const cur = readWallpaperPrefs();
      if (cur.sourceKind === 'custom' && cur.customId === id) {
        const remaining = await listCustomWallpapers();
        if (remaining.length > 0) {
          writeCachedActiveThumb(remaining[0].thumbDataUrl);
          writeWallpaperPrefs({
            sourceKind: 'custom',
            customId: remaining[0].id,
          });
        } else {
          writeWallpaperPrefs({ sourceKind: 'none', customId: '' });
        }
      }
      window.dispatchEvent(new CustomEvent(LIBRARY_CHANGE_EVENT));
    },
    []
  );

  return {
    items,
    loading,
    reload,
    removeItem,
  };
}
