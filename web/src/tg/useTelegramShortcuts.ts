import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChannelThread, ChatBubbleMessage, MessageSummary, SenderThread, TGPrefAction } from '../api/client';
import { IS_LITE_EDITION } from '../edition';
import {
  isEditableEventTarget,
  matchGlobalMailShortcut,
} from '../utils/mailShortcuts';
import type { ActiveChatTarget, TGViewMode } from './TelegramChatList';
import { resolveTelegramEscapeRoute } from '../utils/tgEscapeRouting';

export function doesMessageMatchActiveRoom(
  target: ActiveChatTarget | null,
  accountScopeId: number,
  incoming: MessageSummary,
  incomingConvKey: string
): boolean {
  if (!target) return false;
  if (target.kind === 'otp_bot') {
    return Boolean(incoming.otp_code) && (accountScopeId === 0 || accountScopeId === incoming.account_id);
  }
  if (target.kind === 'channel') {
    return target.accountId === incoming.account_id;
  }
  return (
    target.senderKey === incomingConvKey &&
    (accountScopeId === 0 || accountScopeId === incoming.account_id)
  );
}

export interface UndoToastState {
  message: string;
  markedReadOTPIDs: number[];
  archivedSenderKeys: string[];
  deletedMessageIds?: number[];
  prefUndo?: {
    senderKeys: string[];
    action: TGPrefAction;
  };
}

export function useTelegramUndoToast(durationMs = 8500) {
  const [undoToast, setUndoToast] = useState<UndoToastState | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const showUndoToast = useCallback(
    (nextToast: UndoToastState, customDurationMs?: number) => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoToast(nextToast);
      undoTimerRef.current = setTimeout(
        () => setUndoToast(null),
        customDurationMs ?? durationMs
      );
    },
    [durationMs]
  );

  const dismissUndoToast = useCallback(() => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoToast(null);
  }, []);

  return { undoToast, showUndoToast, dismissUndoToast };
}

export function getChatIdentity(target: ActiveChatTarget | null): string {
  if (!target) return '';
  if (target.kind === 'otp_bot') return 'otp_bot';
  if (target.kind === 'channel') return `channel:${target.accountId}`;
  return `sender:${target.senderKey}`;
}

export function usePersistedState<T>(
  key: string,
  parse: (raw: string | null) => T,
  serialize: (val: T) => string = String
): [T, (next: T) => void] {
  const [state, setState] = useState<T>(() => {
    try {
      return parse(localStorage.getItem(key));
    } catch {
      return parse(null);
    }
  });
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        clearTimeout(persistTimerRef.current);
      }
    };
  }, []);

  const update = useCallback(
    (next: T) => {
      setState(next);
      // 延迟至下一宏任务异步落盘，避免 WKWebView 点击首帧被跨进程 localStorage IPC 同步阻塞
      if (persistTimerRef.current !== null) {
        clearTimeout(persistTimerRef.current);
      }
      persistTimerRef.current = setTimeout(() => {
        persistTimerRef.current = null;
        try {
          localStorage.setItem(key, serialize(next));
        } catch {
          // ignore
        }
      }, 0);
    },
    [key, serialize]
  );

  return [state, update];
}

export function useDebouncedTrimmed(value: string, delayMs = 200): [string, React.Dispatch<React.SetStateAction<string>>] {
  const [debounced, setDebounced] = useState(() => value.trim());
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value.trim()), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return [debounced, setDebounced];
}

export function parseInitialChatFromLocation(): {
  activeChat: ActiveChatTarget | null;
  mobileInRoom: boolean;
} {
  if (typeof window === 'undefined') {
    return { activeChat: null, mobileInRoom: false };
  }
  const q = new URLSearchParams(window.location.search);
  const mobileInRoom = Boolean(q.get('chat') || q.get('sender') || q.get('channel'));
  const chatParam = (q.get('chat') || '').trim().toLowerCase();
  if (chatParam === 'otp' || chatParam === 'otp_bot') {
    return { activeChat: { kind: 'otp_bot' }, mobileInRoom };
  }
  const chId = Number(q.get('channel') || 0);
  if (chId > 0) {
    return { activeChat: { kind: 'channel', accountId: chId }, mobileInRoom };
  }
  const senderParam = (q.get('sender') || '').trim().toLowerCase();
  if (senderParam) {
    return {
      activeChat: {
        kind: 'sender',
        senderKey: senderParam,
        senderName: q.get('name') || senderParam,
        senderAddress: senderParam.includes('@') ? senderParam : '',
      },
      mobileInRoom,
    };
  }
  return { activeChat: null, mobileInRoom: false };
}

interface UseTelegramShortcutsParams {
  viewMode: TGViewMode;
  senders: SenderThread[];
  senderNavTargets?: ActiveChatTarget[];
  channels: ChannelThread[];
  activeChat: ActiveChatTarget | null;
  paletteOpen: boolean;
  triageOpen: boolean;
  htmlModalMessage: ChatBubbleMessage | null;
  composeOpen: boolean;
  accountModalOpen: boolean;
  settingsOpen: boolean;
  folderModalOpen: boolean;
  shortcutsOpen?: boolean;
  shareLinksOpen?: boolean;
  chatSearchInput: string;
  inspectorOpen: boolean;
  sidebarCollapsed?: boolean;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setTriageOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setShortcutsOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  setShareLinksOpen?: React.Dispatch<React.SetStateAction<boolean>>;
  setHtmlModalMessage: React.Dispatch<React.SetStateAction<ChatBubbleMessage | null>>;
  setComposeOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setChatSearchInput: React.Dispatch<React.SetStateAction<string>>;
  setInspectorOpen: (next: boolean) => void;
  setSidebarCollapsed?: (next: boolean) => void;
  setActiveChat: React.Dispatch<React.SetStateAction<ActiveChatTarget | null>>;
  setMobileInRoom: React.Dispatch<React.SetStateAction<boolean>>;
  onSelectChat: (target: ActiveChatTarget) => void;
  onOpenCompose?: () => void;
  onCopyOTPShortcut?: () => void | Promise<void>;
}

export function useTelegramShortcuts(params: UseTelegramShortcutsParams) {
  const {
    viewMode, senders, senderNavTargets, channels, activeChat, paletteOpen, triageOpen,
    htmlModalMessage, composeOpen, accountModalOpen, settingsOpen,
    folderModalOpen, shortcutsOpen = false, shareLinksOpen = false,
    chatSearchInput, inspectorOpen, sidebarCollapsed = false,
    setPaletteOpen, setTriageOpen, setShortcutsOpen, setShareLinksOpen, setHtmlModalMessage, setComposeOpen,
    setChatSearchInput, setInspectorOpen, setSidebarCollapsed, setActiveChat,
    setMobileInRoom, onSelectChat, onOpenCompose, onCopyOTPShortcut,
  } = params;

  const handleOpenHTMLModal = useCallback(
    (msg: ChatBubbleMessage) => {
      if (typeof window !== 'undefined' && window.innerWidth < 768 && window.history.state?.mhSubView !== 'tg_html') {
        window.history.pushState({ mhSubView: 'tg_html' }, '', window.location.href);
      }
      setHtmlModalMessage(msg);
    },
    [setHtmlModalMessage]
  );

  const handleCloseHTMLModal = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.state?.mhSubView === 'tg_html') {
      window.history.back();
    } else {
      setHtmlModalMessage(null);
    }
  }, [setHtmlModalMessage]);

  const handleBackMobileRoom = useCallback(() => {
    if (typeof window !== 'undefined' && window.history.state?.mhSubView === 'tg_room') {
      window.history.back();
    } else {
      setMobileInRoom(false);
    }
  }, [setMobileInRoom]);

  useEffect(() => {
    const onPopState = (ev: PopStateEvent) => {
      const sub = ev.state?.mhSubView;
      if (sub !== 'tg_html') setHtmlModalMessage(null);
      if (sub !== 'tg_room' && sub !== 'tg_html') setMobileInRoom(false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [setHtmlModalMessage, setMobileInRoom]);

  useEffect(() => {
    const anyModalOpen =
      settingsOpen ||
      accountModalOpen ||
      folderModalOpen ||
      triageOpen ||
      composeOpen ||
      shortcutsOpen ||
      shareLinksOpen ||
      Boolean(htmlModalMessage);

    const toggleLiveSidebar = () => {
      if (!setSidebarCollapsed) return;
      const shellEl =
        typeof document !== 'undefined'
          ? document.querySelector<HTMLElement>('.tg-left-pane-shell')
          : null;
      const liveCollapsed = shellEl
        ? shellEl.dataset.collapsed === '1'
        : sidebarCollapsed;
      setSidebarCollapsed(!liveCollapsed);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.isComposing || ev.keyCode === 229) return;

      const hasExternalOverlay =
        typeof document !== 'undefined' &&
        Boolean(document.querySelector('[data-mh-modal-open="1"]'));

      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
        if ((anyModalOpen || hasExternalOverlay) && !paletteOpen) return;
        ev.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }

      const target = ev.target as HTMLElement | null;
      const isEditable =
        isEditableEventTarget(ev.target, ev.isComposing) ||
        Boolean(
          target &&
            typeof target.closest === 'function' &&
            target.closest('[contenteditable="true"]')
        );

      if (!isEditable) {
        const shortcutAction = matchGlobalMailShortcut({
          key: ev.key,
          code: ev.code,
          altKey: ev.altKey,
          metaKey: ev.metaKey,
          ctrlKey: ev.ctrlKey,
          shiftKey: ev.shiftKey,
        });
        if (shortcutAction === 'open_shortcuts' && setShortcutsOpen) {
          if (
            !shortcutsOpen &&
            (anyModalOpen || paletteOpen || hasExternalOverlay)
          ) {
            return;
          }
          ev.preventDefault();
          setShortcutsOpen((v) => !v);
          return;
        }
        if (
          shortcutAction &&
          !anyModalOpen &&
          !paletteOpen &&
          !hasExternalOverlay
        ) {
          if (shortcutAction === 'toggle_immersive' && setSidebarCollapsed) {
            ev.preventDefault();
            toggleLiveSidebar();
            return;
          }
          if (shortcutAction === 'copy_otp' && onCopyOTPShortcut) {
            ev.preventDefault();
            void onCopyOTPShortcut();
            return;
          }
        }
      }

      if (hasExternalOverlay) return;

      const stepSelectChat = (delta: 1 | -1) => {
        if (viewMode === 'sender') {
          const targets: ActiveChatTarget[] =
            senderNavTargets && senderNavTargets.length > 0
              ? senderNavTargets
              : senders.map((s) => ({
                  kind: 'sender' as const,
                  senderKey: s.sender_key,
                  senderName: s.sender_name,
                  senderAddress: s.sender_address,
                }));
          if (targets.length === 0) return;
          const activeId = getChatIdentity(activeChat);
          const curIdx = activeId
            ? targets.findIndex((t) => getChatIdentity(t) === activeId)
            : -1;
          const next =
            targets[
              curIdx < 0 ? 0 : (curIdx + delta + targets.length) % targets.length
            ];
          onSelectChat(next);
        } else if (viewMode === 'channel' && channels.length > 0) {
          const curIdx =
            activeChat?.kind === 'channel'
              ? channels.findIndex((c) => c.account_id === activeChat.accountId)
              : -1;
          const next =
            channels[
              curIdx < 0
                ? 0
                : (curIdx + delta + channels.length) % channels.length
            ];
          onSelectChat({ kind: 'channel', accountId: next.account_id });
        }
      };

      if (
        !isEditable &&
        !anyModalOpen &&
        !paletteOpen &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.shiftKey &&
        ev.key === '/'
      ) {
        ev.preventDefault();
        window.dispatchEvent(new CustomEvent('maillite:focus-tg-search'));
        return;
      }

      if (
        ev.altKey &&
        !anyModalOpen &&
        !paletteOpen &&
        !isEditable &&
        (ev.key.toLowerCase() === 'i' || ev.code === 'KeyI')
      ) {
        ev.preventDefault();
        if (activeChat) setInspectorOpen(!inspectorOpen);
        return;
      }

      if (
        !anyModalOpen &&
        !paletteOpen &&
        !isEditable &&
        setSidebarCollapsed &&
        ((ev.altKey && (ev.key.toLowerCase() === 'b' || ev.code === 'KeyB')) ||
          ((ev.metaKey || ev.ctrlKey) && !ev.shiftKey && ev.key === '\\'))
      ) {
        ev.preventDefault();
        toggleLiveSidebar();
        return;
      }

      if (
        ev.altKey &&
        !anyModalOpen &&
        !paletteOpen &&
        !isEditable &&
        (ev.key === 'ArrowDown' || ev.key === 'ArrowUp')
      ) {
        ev.preventDefault();
        stepSelectChat(ev.key === 'ArrowDown' ? 1 : -1);
        return;
      }

      if (
        !anyModalOpen &&
        !paletteOpen &&
        !isEditable &&
        !ev.metaKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.shiftKey
      ) {
        const lowKey = ev.key.toLowerCase();
        if (lowKey === 'j') {
          ev.preventDefault();
          stepSelectChat(1);
          return;
        }
        if (lowKey === 'k') {
          ev.preventDefault();
          stepSelectChat(-1);
          return;
        }
        if (!IS_LITE_EDITION && lowKey === 'c') {
          ev.preventDefault();
          if (onOpenCompose) {
            onOpenCompose();
          } else {
            setComposeOpen(true);
          }
          return;
        }
      }

      if (ev.key === 'Escape') {
        if (resolveTelegramEscapeRoute({ shareLinksOpen }) === 'close_share_links') {
          // 分享弹窗打开时 Esc 只负责关闭弹窗，绝不能继续落到下方清空当前会话/搜索/检查器
          setShareLinksOpen?.(false);
          return;
        }
        if (paletteOpen) {
          setPaletteOpen(false);
          return;
        }
        if (triageOpen) {
          setTriageOpen(false);
          return;
        }
        if (htmlModalMessage) {
          handleCloseHTMLModal();
          return;
        }
        if (composeOpen) {
          setComposeOpen(false);
          return;
        }
        if (accountModalOpen || settingsOpen || folderModalOpen) return;
        if (isEditable && target?.tagName === 'TEXTAREA') {
          target.blur();
          return;
        }
        if (chatSearchInput) {
          setChatSearchInput('');
          return;
        }
        if (inspectorOpen) {
          setInspectorOpen(false);
          return;
        }
        if (activeChat && !isEditable) {
          setActiveChat(null);
          setMobileInRoom(false);
        } else if (isEditable) {
          target?.blur();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode, senders, senderNavTargets, channels, activeChat, paletteOpen, triageOpen,
    htmlModalMessage, composeOpen, accountModalOpen, settingsOpen,
    folderModalOpen, shortcutsOpen, shareLinksOpen, chatSearchInput, inspectorOpen, sidebarCollapsed,
    setPaletteOpen, setTriageOpen, setShortcutsOpen, setShareLinksOpen, setComposeOpen, setChatSearchInput,
    setInspectorOpen, setSidebarCollapsed, setActiveChat, setMobileInRoom,
    onSelectChat, onOpenCompose, handleCloseHTMLModal,
  ]);

  return { handleOpenHTMLModal, handleCloseHTMLModal, handleBackMobileRoom };
}
