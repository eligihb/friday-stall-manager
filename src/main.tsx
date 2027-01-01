import React from 'react';
import ReactDOM from 'react-dom/client';
import { ErrorBoundary } from './components/ErrorBoundary';
import { runSafeCacheCleanup } from './lib/cacheBuster';
import App from './App';
import './index.css';

// הועבר מ-inline <script> ב-index.html כדי לאפשר CSP קשיח (script-src 'self') ללא פגיעה ב-bfcache
if (typeof window !== 'undefined') {
  const clearDomLocks = () => {
    if (document.body) {
      document.body.style.overflow = '';
      document.body.style.pointerEvents = '';
    }
    if (document.documentElement) {
      document.documentElement.style.overflow = '';
    }
  };
  window.addEventListener('pageshow', (e) => {
    if (e && e.persisted) {
      clearDomLocks();
      try {
        const now = Date.now();
        const last = Number(window.sessionStorage.getItem('fsm_bfcache_reload_at') || '0');
        if (now - last > 3000) {
          window.sessionStorage.setItem('fsm_bfcache_reload_at', String(now));
          window.location.reload();
        }
      } catch {
        window.location.reload();
      }
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      clearDomLocks();
    }
  });
}

runSafeCacheCleanup();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
