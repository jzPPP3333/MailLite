import { useCallback, useEffect, useState } from 'react';
import {
  TG_SEAM_CHANGE_EVENT,
  TG_SEAM_STORAGE_KEY,
  readTGSeamStyle,
  writeTGSeamStyle,
  type TGSeamStyle,
} from '../utils/tgSeamPrefs';

export function useTGSeamStyle(): {
  seamStyle: TGSeamStyle;
  setSeamStyle: (next: TGSeamStyle) => void;
} {
  const [seamStyle, setSeamStyleState] = useState<TGSeamStyle>(() =>
    readTGSeamStyle()
  );

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-mh-tg-seam', seamStyle);
    }
  }, [seamStyle]);

  useEffect(() => {
    const sync = () => setSeamStyleState(readTGSeamStyle());
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === TG_SEAM_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener(TG_SEAM_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(TG_SEAM_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setSeamStyle = useCallback((next: TGSeamStyle) => {
    const applied = writeTGSeamStyle(next);
    setSeamStyleState(applied);
  }, []);

  return { seamStyle, setSeamStyle };
}
