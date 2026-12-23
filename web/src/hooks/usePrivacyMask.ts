import { useCallback, useEffect, useState } from 'react';
import {
  PRIVACY_MASK_CHANGE_EVENT,
  PRIVACY_MASK_STORAGE_KEY,
  applyPrivacyMaskDomAttrs,
  cyclePrivacyMaskScope,
  readPrivacyMaskPrefs,
  resolvePrivacyShortcutAction,
  togglePrivacyMaskEnabled,
  togglePrivacyMaskStyle,
  writePrivacyMaskPrefs,
  type PrivacyMaskPrefs,
  type PrivacyMaskScope,
  type PrivacyMaskStyle,
} from '../utils/privacyPrefs.ts';

export function isEditablePrivacyTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (selector: string) => Element | null;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  return Boolean(
    tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      el.isContentEditable ||
      (typeof el.closest === 'function' &&
        el.closest('[contenteditable="true"]'))
  );
}

export function usePrivacyMask() {
  const [prefs, setPrefs] = useState<PrivacyMaskPrefs>(() =>
    readPrivacyMaskPrefs()
  );

  useEffect(() => {
    applyPrivacyMaskDomAttrs(prefs);
  }, [prefs]);

  useEffect(() => {
    const sync = () => {
      const next = readPrivacyMaskPrefs();
      applyPrivacyMaskDomAttrs(next);
      setPrefs(next);
    };
    const onStorage = (ev: StorageEvent) => {
      if (!ev.key || ev.key === PRIVACY_MASK_STORAGE_KEY) {
        sync();
      }
    };
    window.addEventListener(PRIVACY_MASK_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(PRIVACY_MASK_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const setEnabled = useCallback((enabled: boolean) => {
    setPrefs(writePrivacyMaskPrefs({ enabled }));
  }, []);

  const toggleEnabled = useCallback(() => {
    setPrefs(togglePrivacyMaskEnabled());
  }, []);

  const setScope = useCallback((scope: PrivacyMaskScope) => {
    setPrefs(writePrivacyMaskPrefs({ scope }));
  }, []);

  const cycleScope = useCallback(() => {
    setPrefs(cyclePrivacyMaskScope());
  }, []);

  const setStyle = useCallback((style: PrivacyMaskStyle) => {
    setPrefs(writePrivacyMaskPrefs({ style }));
  }, []);

  const toggleStyle = useCallback(() => {
    setPrefs(togglePrivacyMaskStyle());
  }, []);

  const setHoverPeek = useCallback((hoverPeek: boolean) => {
    setPrefs(writePrivacyMaskPrefs({ hoverPeek }));
  }, []);

  const setHideIndicator = useCallback((hideIndicator: boolean) => {
    setPrefs(writePrivacyMaskPrefs({ hideIndicator }));
  }, []);

  return {
    prefs,
    enabled: prefs.enabled,
    scope: prefs.scope,
    style: prefs.style,
    hoverPeek: prefs.hoverPeek,
    hideIndicator: prefs.hideIndicator,
    setEnabled,
    toggleEnabled,
    setScope,
    cycleScope,
    setStyle,
    toggleStyle,
    setHoverPeek,
    setHideIndicator,
  };
}

/**
 * 在根路由挂载一次，负责全局 Alt+P / Alt+Shift+P 快捷键监听与首帧 DOM 属性同步。
 */
export function useGlobalPrivacyMaskShortcut(): void {
  useEffect(() => {
    applyPrivacyMaskDomAttrs(readPrivacyMaskPrefs());

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (isEditablePrivacyTarget(ev.target)) return;
      const action = resolvePrivacyShortcutAction(ev);
      if (!action) return;
      ev.preventDefault();
      if (action === 'toggle') {
        togglePrivacyMaskEnabled();
      } else if (action === 'cycle_scope') {
        cyclePrivacyMaskScope();
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
}
