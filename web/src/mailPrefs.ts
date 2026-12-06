import { useCallback, useEffect, useState } from 'react';

export type DefaultMailBodyMode = 'original' | 'rich' | 'plain';

const DEFAULT_BODY_MODE_KEY = 'mh_default_body_mode';
const LEGACY_PREFER_RICH_KEY = 'mh_prefer_rich_mail';
const ALLOW_REMOTE_IMAGES_KEY = 'mh_allow_remote_images';
const MAIL_PREFS_EVENT = 'mh:mail-prefs-change';

export interface MailDisplayPrefs {
  defaultBodyMode: DefaultMailBodyMode;
  allowRemoteImages: boolean;
}

function normalizeBodyMode(raw: string | null, legacyRich: string | null): DefaultMailBodyMode {
  if (raw === 'original' || raw === 'rich' || raw === 'plain') {
    return raw;
  }
  if (legacyRich === '0') {
    return 'plain';
  }
  return 'rich';
}

export function readMailDisplayPrefs(): MailDisplayPrefs {
  try {
    const rawMode = localStorage.getItem(DEFAULT_BODY_MODE_KEY);
    const legacyRich = localStorage.getItem(LEGACY_PREFER_RICH_KEY);
    const rawImg = localStorage.getItem(ALLOW_REMOTE_IMAGES_KEY);
    return {
      defaultBodyMode: normalizeBodyMode(rawMode, legacyRich),
      // 默认开启外链图片展示
      allowRemoteImages: rawImg === null ? true : rawImg !== '0',
    };
  } catch {
    return {
      defaultBodyMode: 'rich',
      allowRemoteImages: true,
    };
  }
}

export function writeMailDisplayPrefs(
  patch: Partial<MailDisplayPrefs>
): MailDisplayPrefs {
  const cur = readMailDisplayPrefs();
  const next: MailDisplayPrefs = {
    defaultBodyMode:
      patch.defaultBodyMode !== undefined
        ? patch.defaultBodyMode
        : cur.defaultBodyMode,
    allowRemoteImages:
      patch.allowRemoteImages !== undefined
        ? patch.allowRemoteImages
        : cur.allowRemoteImages,
  };
  try {
    localStorage.setItem(DEFAULT_BODY_MODE_KEY, next.defaultBodyMode);
    localStorage.setItem(
      LEGACY_PREFER_RICH_KEY,
      next.defaultBodyMode === 'plain' ? '0' : '1'
    );
    localStorage.setItem(
      ALLOW_REMOTE_IMAGES_KEY,
      next.allowRemoteImages ? '1' : '0'
    );
  } catch {
    // ignore storage quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(MAIL_PREFS_EVENT, { detail: next }));
  }
  return next;
}

export function useMailDisplayPrefs() {
  const [prefs, setPrefs] = useState<MailDisplayPrefs>(() =>
    readMailDisplayPrefs()
  );

  useEffect(() => {
    const sync = () => setPrefs(readMailDisplayPrefs());
    window.addEventListener(MAIL_PREFS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(MAIL_PREFS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const setDefaultBodyMode = useCallback((mode: DefaultMailBodyMode) => {
    setPrefs(writeMailDisplayPrefs({ defaultBodyMode: mode }));
  }, []);

  const setPreferRichMail = useCallback((val: boolean) => {
    setPrefs(writeMailDisplayPrefs({ defaultBodyMode: val ? 'rich' : 'plain' }));
  }, []);

  const setAllowRemoteImages = useCallback((val: boolean) => {
    setPrefs(writeMailDisplayPrefs({ allowRemoteImages: val }));
  }, []);

  return {
    defaultBodyMode: prefs.defaultBodyMode,
    preferRichMail: prefs.defaultBodyMode !== 'plain',
    allowRemoteImages: prefs.allowRemoteImages,
    setDefaultBodyMode,
    setPreferRichMail,
    setAllowRemoteImages,
  };
}
