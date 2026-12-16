import { useCallback, useEffect, useState } from 'react';
import {
  EMPTY_MOOD_CHANGE_EVENT,
  EMPTY_MOOD_STORAGE_KEY,
  readEmptyMoodPrefs,
  writeEmptyMoodPrefs,
  type EmptyMoodPrefs,
} from '../utils/emptyMood';

export function useEmptyMoodPrefs() {
  const [prefs, setPrefs] = useState<EmptyMoodPrefs>(() => readEmptyMoodPrefs());

  useEffect(() => {
    const sync = () => {
      setPrefs(readEmptyMoodPrefs());
    };
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === EMPTY_MOOD_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener(EMPTY_MOOD_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(EMPTY_MOOD_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    setPrefs(writeEmptyMoodPrefs({ enabled }));
  }, []);

  return {
    prefs,
    enabled: prefs.enabled,
    setEnabled,
  };
}
