import { useCallback, useEffect, useState } from 'react';
import { isHostApp, updateHostPrefs } from './platform/bridge';

export type ThemeMode = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'mh_theme_mode';
const LIGHT_THEME_COLOR = '#f8fafc';
const DARK_THEME_COLOR = '#1e1e20';

function getStoredMode(): ThemeMode {
  try {
    if (typeof window !== 'undefined') {
      const qTheme = (
        new URLSearchParams(window.location.search).get('theme') || ''
      ).toLowerCase();
      if (qTheme === 'light' || qTheme === 'dark' || qTheme === 'system') {
        return qTheme;
      }
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // ignore
  }
  return 'system';
}

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(mode: ThemeMode, sysDark = getSystemDark()): ResolvedTheme {
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return sysDark ? 'dark' : 'light';
}

export function applyThemeToDOM(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const isDark = resolved === 'dark';
  const root = document.documentElement;
  root.classList.toggle('dark', isDark);
  root.style.colorScheme = isDark ? 'dark' : 'light';
  root.removeAttribute('data-mh-palette');

  let meta = document.getElementById('mh-theme-color') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.id = 'mh-theme-color';
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.setAttribute('content', isDark ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
}

export function useTheme() {
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => getStoredMode());
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDark());

  const resolvedTheme: ResolvedTheme = resolveTheme(themeMode, systemDark);

  useEffect(() => {
    applyThemeToDOM(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (ev: MediaQueryListEvent) => {
      setSystemDark(ev.matches);
    };
    setSystemDark(mql.matches);
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onSyncTheme = (ev: Event) => {
      const qTheme = (
        new URLSearchParams(window.location.search).get('theme') || ''
      ).toLowerCase();
      if (qTheme === 'light' || qTheme === 'dark' || qTheme === 'system') {
        return;
      }
      const next = (ev as CustomEvent<ThemeMode>).detail;
      if (next === 'light' || next === 'dark' || next === 'system') {
        setThemeModeState(next);
      }
    };
    window.addEventListener('maillite:sync-theme', onSyncTheme);
    return () => window.removeEventListener('maillite:sync-theme', onSyncTheme);
  }, []);

  const setThemeMode = useCallback((next: ThemeMode) => {
    setThemeModeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<ThemeMode>('maillite:sync-theme', { detail: next }));
    }
    if (isHostApp()) {
      void updateHostPrefs({ theme: next });
    }
  }, []);

  // 快捷一键切换：始终立即反转当前明暗；若目标明暗恰好与系统一致，则自动归位为跟随系统
  const toggleQuickTheme = useCallback(() => {
    const sysDarkNow = getSystemDark();
    const currentResolved = resolveTheme(themeMode, sysDarkNow);
    const targetDark = currentResolved !== 'dark';
    const nextMode: ThemeMode =
      targetDark === sysDarkNow ? 'system' : targetDark ? 'dark' : 'light';
    setThemeMode(nextMode);
  }, [themeMode, setThemeMode]);

  return {
    themeMode,
    resolvedTheme,
    setThemeMode,
    toggleQuickTheme,
  };
}