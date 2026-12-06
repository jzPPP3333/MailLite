import React, { Suspense, useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { IS_LITE_EDITION } from './edition';
import { I18nProvider, useI18n } from './i18n';
import './index.css';

const PREFERRED_UI_KEY = 'mh_preferred_ui';

const LazyTelegramApp = React.lazy(() =>
  import('./tg/TelegramApp').then((m) => ({ default: m.TelegramApp }))
);

function readPreferredUI(): 'tg' | 'classic' | null {
  try {
    const v = localStorage.getItem(PREFERRED_UI_KEY);
    if (v === 'tg' || v === 'classic') return v;
  } catch {
    // ignore
  }
  return null;
}

function savePreferredUI(ui: 'tg' | 'classic'): void {
  try {
    localStorage.setItem(PREFERRED_UI_KEY, ui);
  } catch {
    // ignore
  }
}

function detectIsTelegramRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  if (p === '/tg' || p.startsWith('/tg/')) return true;

  const q = new URLSearchParams(window.location.search);
  const uiParam = (q.get('ui') || '').toLowerCase();
  if (uiParam === 'tg') return true;
  if (uiParam === 'classic') return false;

  // 访问根路径 '/' 时：优先恢复上次停留视图；首次访问未记录偏好时，Lite 版默认呈现特色类 TG 只读聚合界面
  if (p === '/' || p === '') {
    const pref = readPreferredUI();
    if (pref === 'tg') return true;
    if (pref === 'classic') return false;
    return IS_LITE_EDITION;
  }
  return false;
}

function syncRouteHeadBranding(
  isTG: boolean,
  tr: (zh: string, en: string) => string
): void {
  const mf = document.getElementById('mh-manifest');
  const at = document.getElementById('mh-apple-title');
  const fSvg = document.getElementById('mh-favicon-svg');
  const fPng = document.getElementById('mh-favicon-png');
  const aIcon = document.getElementById('mh-apple-icon');

  if (isTG) {
    document.title = IS_LITE_EDITION
      ? tr('TeleMail · 多邮箱对话看信台', 'TeleMail · Chat-Style Multi-Mailbox Inbox')
      : tr('TeleMail · Telegram 对话看信台', 'TeleMail · Chat-Style Multi-Mailbox Inbox');
    if (mf) mf.setAttribute('href', '/tg-manifest.webmanifest?v=2');
    if (at) at.setAttribute('content', IS_LITE_EDITION ? 'TeleMail Lite' : 'TeleMail');
    if (fSvg) fSvg.setAttribute('href', '/tg-icon.svg?v=2');
    if (fPng) fPng.setAttribute('href', '/tg-icon-192.png?v=2');
    if (aIcon) aIcon.setAttribute('href', '/tg-icon-180.png?v=2');
  } else {
    document.title = tr(
      'MailLite · 多邮箱聚合收件台',
      'MailLite · Multi-Mailbox Real-Time Inbox'
    );
    if (mf) mf.setAttribute('href', '/manifest.webmanifest?v=2');
    if (at) at.setAttribute('content', 'MailLite');
    if (fSvg) fSvg.setAttribute('href', '/icon.svg?v=2');
    if (fPng) fPng.setAttribute('href', '/icon-192.png?v=2');
    if (aIcon) aIcon.setAttribute('href', '/icon-180.png?v=2');
  }
}

const RootRouter: React.FC = () => {
  const [isTG, setIsTG] = useState<boolean>(() => detectIsTelegramRoute());
  const { tr } = useI18n();

  useEffect(() => {
    const p = window.location.pathname.toLowerCase();
    const uiParam = (
      new URLSearchParams(window.location.search).get('ui') || ''
    ).toLowerCase();
    if (p === '/tg' || p.startsWith('/tg/') || uiParam === 'tg') {
      savePreferredUI('tg');
    } else if (uiParam === 'classic') {
      savePreferredUI('classic');
    }

    syncRouteHeadBranding(isTG, tr);
    if (isTG && (p === '/' || p === '')) {
      window.history.replaceState(
        window.history.state,
        '',
        `/tg${window.location.search}`
      );
    }

    const onPopState = () => {
      setIsTG(detectIsTelegramRoute());
    };
    // 兼容 Safari / Safari Web App (Add to Dock)：当阅读器不可用并透传 ⌘⇧R 时，按用户直觉执行刷新
    const onCaptureKeyDown = (ev: KeyboardEvent) => {
      if (
        ev.metaKey &&
        ev.shiftKey &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.isComposing &&
        ev.key.toLowerCase() === 'r'
      ) {
        ev.preventDefault();
        window.location.reload();
      }
    };
    window.addEventListener('popstate', onPopState);
    window.addEventListener('keydown', onCaptureKeyDown, { capture: true });
    return () => {
      window.removeEventListener('popstate', onPopState);
      window.removeEventListener('keydown', onCaptureKeyDown, { capture: true });
    };
  }, [isTG, tr]);

  const navigateTo = useCallback((targetPath: '/' | '/tg') => {
    savePreferredUI(targetPath === '/tg' ? 'tg' : 'classic');
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setIsTG(targetPath === '/tg');
  }, []);

  if (isTG) {
    return (
      <Suspense fallback={null}>
        <LazyTelegramApp onNavigateClassic={() => navigateTo('/')} />
      </Suspense>
    );
  }
  return <App onNavigateTelegram={() => navigateTo('/tg')} />;
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <I18nProvider>
      <RootRouter />
    </I18nProvider>
  </React.StrictMode>
);
