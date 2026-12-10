import { useCallback, useEffect, useState } from 'react';
import {
  TG_SEAM_AUTO_MODE_KEY,
  TG_SEAM_CHANGE_EVENT,
  TG_SEAM_STORAGE_KEY,
  applyTGSeamAutoSwitchIfNeeded,
  readTGSeamAutoMode,
  readTGSeamStyle,
  writeTGSeamAutoMode,
  writeTGSeamStyle,
  type TGSeamAdaptiveContext,
  type TGSeamAutoMode,
  type TGSeamStyle,
} from '../utils/tgSeamPrefs';
import {
  WALLPAPER_CHANGE_EVENT,
  WALLPAPER_STORAGE_KEY,
  isWallpaperActive,
  readWallpaperPrefs,
} from '../utils/wallpaperPrefs';

function readCurrentAdaptiveContext(): TGSeamAdaptiveContext {
  const wallpaperActive = isWallpaperActive(readWallpaperPrefs());
  let isDark = false;
  if (typeof document !== 'undefined') {
    if (document.documentElement.classList.contains('dark')) {
      isDark = true;
    } else if (typeof window !== 'undefined') {
      try {
        const storedTheme = localStorage.getItem('mh_theme_mode');
        if (storedTheme === 'dark') {
          isDark = true;
        } else if (storedTheme !== 'light' && window.matchMedia) {
          isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        }
      } catch {
        // ignore
      }
    }
  }
  return { wallpaperActive, isDark };
}

export function useTGSeamStyle(): {
  seamStyle: TGSeamStyle;
  setSeamStyle: (next: TGSeamStyle) => void;
  autoMode: TGSeamAutoMode;
  setAutoMode: (next: TGSeamAutoMode) => void;
} {
  const [seamStyle, setSeamStyleState] = useState<TGSeamStyle>(() =>
    readTGSeamStyle()
  );
  const [autoMode, setAutoModeState] = useState<TGSeamAutoMode>(() =>
    readTGSeamAutoMode()
  );

  // 启动/挂载时按当前自动模式幂等评估一次（冷启动轮换、跨天轮换、智能适配）
  useEffect(() => {
    const applied = applyTGSeamAutoSwitchIfNeeded(readCurrentAdaptiveContext());
    setSeamStyleState(applied);
    setAutoModeState(readTGSeamAutoMode());
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-mh-tg-seam', seamStyle);
    }
  }, [seamStyle]);

  useEffect(() => {
    const sync = () => {
      setSeamStyleState(readTGSeamStyle());
      setAutoModeState(readTGSeamAutoMode());
    };
    const onStorage = (ev: StorageEvent) => {
      if (
        !ev.key ||
        ev.key === TG_SEAM_STORAGE_KEY ||
        ev.key === TG_SEAM_AUTO_MODE_KEY
      ) {
        sync();
      } else if (ev.key === WALLPAPER_STORAGE_KEY || ev.key === 'mh_theme_mode') {
        if (readTGSeamAutoMode() === 'adaptive') {
          setSeamStyleState(
            applyTGSeamAutoSwitchIfNeeded(readCurrentAdaptiveContext())
          );
        }
      }
    };
    window.addEventListener(TG_SEAM_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(TG_SEAM_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  // 每日一换：窗口回到前台时惰性检查是否跨过本地零点，避免阅读中途突然跳变
  useEffect(() => {
    if (autoMode !== 'daily') return;
    const checkDaily = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      const next = applyTGSeamAutoSwitchIfNeeded(readCurrentAdaptiveContext());
      setSeamStyleState(next);
    };
    window.addEventListener('focus', checkDaily);
    document.addEventListener('visibilitychange', checkDaily);
    return () => {
      window.removeEventListener('focus', checkDaily);
      document.removeEventListener('visibilitychange', checkDaily);
    };
  }, [autoMode]);

  // 智能适配：联动壁纸开关与深浅色模式变更
  useEffect(() => {
    if (autoMode !== 'adaptive') return;
    const syncAdaptive = () => {
      const next = applyTGSeamAutoSwitchIfNeeded(readCurrentAdaptiveContext());
      setSeamStyleState(next);
    };
    syncAdaptive();
    window.addEventListener(WALLPAPER_CHANGE_EVENT, syncAdaptive);

    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      observer = new MutationObserver(syncAdaptive);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
    }
    return () => {
      window.removeEventListener(WALLPAPER_CHANGE_EVENT, syncAdaptive);
      observer?.disconnect();
    };
  }, [autoMode]);

  const setSeamStyle = useCallback((next: TGSeamStyle) => {
    const applied = writeTGSeamStyle(next, { fromManual: true });
    setSeamStyleState(applied);
    setAutoModeState(readTGSeamAutoMode());
  }, []);

  const setAutoMode = useCallback((next: TGSeamAutoMode) => {
    const appliedMode = writeTGSeamAutoMode(next, readCurrentAdaptiveContext());
    setAutoModeState(appliedMode);
    setSeamStyleState(readTGSeamStyle());
  }, []);

  return { seamStyle, setSeamStyle, autoMode, setAutoMode };
}
