import React, { Suspense, useCallback, useEffect, useState } from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { IS_LITE_EDITION } from './edition';
import './index.css';

const LazyTelegramApp = !IS_LITE_EDITION
  ? React.lazy(() =>
      import('./tg/TelegramApp').then((m) => ({ default: m.TelegramApp }))
    )
  : null;

function detectIsTelegramRoute(): boolean {
  if (IS_LITE_EDITION || typeof window === 'undefined') return false;
  const p = window.location.pathname.toLowerCase();
  if (p === '/tg' || p.startsWith('/tg/')) return true;
  const q = new URLSearchParams(window.location.search);
  return q.get('ui') === 'tg';
}

const RootRouter: React.FC = () => {
  const [isTG, setIsTG] = useState<boolean>(() => detectIsTelegramRoute());

  useEffect(() => {
    if (IS_LITE_EDITION) {
      document.title = 'MailLite Pure · 极简纯收件台';
      const mf = document.getElementById('mh-manifest');
      if (mf) mf.setAttribute('href', '/manifest.webmanifest?v=2');
      const at = document.getElementById('mh-apple-title');
      if (at) at.setAttribute('content', 'MailLite');
      const fSvg = document.getElementById('mh-favicon-svg');
      if (fSvg) fSvg.setAttribute('href', '/icon.svg?v=2');
      const fPng = document.getElementById('mh-favicon-png');
      if (fPng) fPng.setAttribute('href', '/icon-192.png?v=2');
      const aIcon = document.getElementById('mh-apple-icon');
      if (aIcon) aIcon.setAttribute('href', '/icon-180.png?v=2');
      if (window.location.pathname.toLowerCase().startsWith('/tg')) {
        window.history.replaceState({}, '', '/');
      }
      return;
    }
    const onPopState = () => {
      setIsTG(detectIsTelegramRoute());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = useCallback((targetPath: '/' | '/tg') => {
    if (IS_LITE_EDITION) return;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setIsTG(targetPath === '/tg');
  }, []);

  if (!IS_LITE_EDITION && isTG && LazyTelegramApp) {
    return (
      <Suspense fallback={null}>
        <LazyTelegramApp onNavigateClassic={() => navigateTo('/')} />
      </Suspense>
    );
  }
  return (
    <App
      onNavigateTelegram={
        IS_LITE_EDITION ? undefined : () => navigateTo('/tg')
      }
    />
  );
};

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootRouter />
  </React.StrictMode>
);
