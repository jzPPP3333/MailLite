import { useCallback, useEffect, useState } from 'react';
import { syncHostClassicLayout } from '../platform/bridge';
import {
  CLASSIC_LAYOUT_AUTO_MODE_KEY,
  CLASSIC_LAYOUT_CHANGE_EVENT,
  CLASSIC_LAYOUT_STORAGE_KEY,
  applyClassicLayoutAutoSwitchIfNeeded,
  readClassicLayoutAutoMode,
  readClassicLayoutStyle,
  writeClassicLayoutAutoMode,
  writeClassicLayoutStyle,
  type ClassicLayoutAutoMode,
  type ClassicLayoutStyle,
} from '../utils/classicLayoutPrefs';

export function useClassicLayoutStyle(): {
  layoutStyle: ClassicLayoutStyle;
  setLayoutStyle: (next: ClassicLayoutStyle) => void;
  autoMode: ClassicLayoutAutoMode;
  setAutoMode: (next: ClassicLayoutAutoMode) => void;
} {
  const [layoutStyle, setLayoutStyleState] = useState<ClassicLayoutStyle>(() =>
    readClassicLayoutStyle()
  );
  const [autoMode, setAutoModeState] = useState<ClassicLayoutAutoMode>(() =>
    readClassicLayoutAutoMode()
  );

  useEffect(() => {
    const applied = applyClassicLayoutAutoSwitchIfNeeded();
    setLayoutStyleState(applied);
    setAutoModeState(readClassicLayoutAutoMode());
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute(
        'data-mh-classic-layout',
        layoutStyle
      );
    }
    syncHostClassicLayout(layoutStyle);
  }, [layoutStyle]);

  useEffect(() => {
    const sync = () => {
      setLayoutStyleState(readClassicLayoutStyle());
      setAutoModeState(readClassicLayoutAutoMode());
    };
    const onStorage = (ev: StorageEvent) => {
      if (
        !ev.key ||
        ev.key === CLASSIC_LAYOUT_STORAGE_KEY ||
        ev.key === CLASSIC_LAYOUT_AUTO_MODE_KEY
      ) {
        sync();
      }
    };
    window.addEventListener(CLASSIC_LAYOUT_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(CLASSIC_LAYOUT_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  useEffect(() => {
    if (autoMode !== 'daily') return;
    const checkDaily = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        return;
      }
      setLayoutStyleState(applyClassicLayoutAutoSwitchIfNeeded());
    };
    window.addEventListener('focus', checkDaily);
    document.addEventListener('visibilitychange', checkDaily);
    return () => {
      window.removeEventListener('focus', checkDaily);
      document.removeEventListener('visibilitychange', checkDaily);
    };
  }, [autoMode]);

  const setLayoutStyle = useCallback((next: ClassicLayoutStyle) => {
    const applied = writeClassicLayoutStyle(next, { fromManual: true });
    setLayoutStyleState(applied);
    setAutoModeState(readClassicLayoutAutoMode());
  }, []);

  const setAutoMode = useCallback((next: ClassicLayoutAutoMode) => {
    const appliedMode = writeClassicLayoutAutoMode(next);
    setAutoModeState(appliedMode);
    setLayoutStyleState(readClassicLayoutStyle());
  }, []);

  return { layoutStyle, setLayoutStyle, autoMode, setAutoMode };
}
