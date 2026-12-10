import { useCallback, useEffect, useState } from 'react';
import {
  ATTACHMENT_THUMB_HEIGHT_DEFAULT,
  normalizeAttachmentThumbHeight,
} from './utils/attachmentPreview';
import {
  BUBBLE_MAX_HEIGHT_DEFAULT,
  normalizeBubbleMaxHeight,
} from './utils/bubbleHeight';

export type DefaultMailBodyMode = 'original' | 'rich' | 'plain';

const DEFAULT_BODY_MODE_KEY = 'mh_default_body_mode';
const LEGACY_PREFER_RICH_KEY = 'mh_prefer_rich_mail';
const ALLOW_REMOTE_IMAGES_KEY = 'mh_allow_remote_images';
const ATTACHMENT_THUMB_HEIGHT_KEY = 'mh_attachment_thumb_height';
const BUBBLE_MAX_HEIGHT_KEY = 'mh_bubble_max_height';
const COLLAPSE_LONG_BUBBLES_KEY = 'mh_collapse_long_bubbles';
const MAIL_PREFS_EVENT = 'mh:mail-prefs-change';

export interface MailDisplayPrefs {
  defaultBodyMode: DefaultMailBodyMode;
  allowRemoteImages: boolean;
  attachmentThumbHeight: number;
  bubbleMaxHeight: number;
  collapseLongBubbles: boolean;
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
    const rawThumbH = localStorage.getItem(ATTACHMENT_THUMB_HEIGHT_KEY);
    const rawBubbleH = localStorage.getItem(BUBBLE_MAX_HEIGHT_KEY);
    const rawCollapse = localStorage.getItem(COLLAPSE_LONG_BUBBLES_KEY);
    return {
      defaultBodyMode: normalizeBodyMode(rawMode, legacyRich),
      // 默认开启外链图片展示
      allowRemoteImages: rawImg === null ? true : rawImg !== '0',
      attachmentThumbHeight: normalizeAttachmentThumbHeight(rawThumbH),
      bubbleMaxHeight: normalizeBubbleMaxHeight(rawBubbleH),
      // 默认开启超长正文自动折叠，保持历史行为一致
      collapseLongBubbles: rawCollapse === null ? true : rawCollapse !== '0',
    };
  } catch {
    return {
      defaultBodyMode: 'rich',
      allowRemoteImages: true,
      attachmentThumbHeight: ATTACHMENT_THUMB_HEIGHT_DEFAULT,
      bubbleMaxHeight: BUBBLE_MAX_HEIGHT_DEFAULT,
      collapseLongBubbles: true,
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
    attachmentThumbHeight:
      patch.attachmentThumbHeight !== undefined
        ? normalizeAttachmentThumbHeight(patch.attachmentThumbHeight)
        : cur.attachmentThumbHeight,
    bubbleMaxHeight:
      patch.bubbleMaxHeight !== undefined
        ? normalizeBubbleMaxHeight(patch.bubbleMaxHeight)
        : cur.bubbleMaxHeight,
    collapseLongBubbles:
      patch.collapseLongBubbles !== undefined
        ? Boolean(patch.collapseLongBubbles)
        : cur.collapseLongBubbles,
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
    localStorage.setItem(
      ATTACHMENT_THUMB_HEIGHT_KEY,
      String(next.attachmentThumbHeight)
    );
    localStorage.setItem(
      BUBBLE_MAX_HEIGHT_KEY,
      String(next.bubbleMaxHeight)
    );
    localStorage.setItem(
      COLLAPSE_LONG_BUBBLES_KEY,
      next.collapseLongBubbles ? '1' : '0'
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

  const setAllowRemoteImages = useCallback((val: boolean) => {
    setPrefs(writeMailDisplayPrefs({ allowRemoteImages: val }));
  }, []);

  const setAttachmentThumbHeight = useCallback((height: number) => {
    setPrefs(writeMailDisplayPrefs({ attachmentThumbHeight: height }));
  }, []);

  const setBubbleMaxHeight = useCallback((height: number) => {
    setPrefs(writeMailDisplayPrefs({ bubbleMaxHeight: height }));
  }, []);

  const setCollapseLongBubbles = useCallback((val: boolean) => {
    setPrefs(writeMailDisplayPrefs({ collapseLongBubbles: val }));
  }, []);

  return {
    defaultBodyMode: prefs.defaultBodyMode,
    allowRemoteImages: prefs.allowRemoteImages,
    attachmentThumbHeight: prefs.attachmentThumbHeight,
    bubbleMaxHeight: prefs.bubbleMaxHeight,
    collapseLongBubbles: prefs.collapseLongBubbles,
    setDefaultBodyMode,
    setAllowRemoteImages,
    setAttachmentThumbHeight,
    setBubbleMaxHeight,
    setCollapseLongBubbles,
  };
}
