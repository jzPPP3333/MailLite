import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * 在指定毫秒数后自动复位状态的轻量 Hook，组件卸载或重复触发时自动清理残留 setTimeout。
 */
export function useTimedValue<T>(
  emptyValue: T
): [T, (next: T, ms?: number) => void] {
  const [value, setValue] = useState<T>(emptyValue);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const trigger = useCallback(
    (next: T, ms = 1800) => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      setValue(next);
      if (next !== emptyValue) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setValue(emptyValue);
        }, ms);
      }
    },
    [emptyValue]
  );

  return [value, trigger];
}
