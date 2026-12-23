import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { prepareLanguage } from './lib/locale';
import './index.css';

// Pages load on first visit (App.tsx). A tab opened before a release may ask for a page chunk the new release no
// longer has: load the new release once instead of showing the error (at most once a minute, so never a loop).
window.addEventListener('vite:preloadError', (event) => {
  const key = 'pfm.chunkReloadAt';
  const last = Number(sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  location.reload();
});

// The interface language is set up first (document direction, English dictionary): the app's modules build some
// of their labels when they load, so they are imported only after it.
void prepareLanguage().then(async () => {
  const [{ App }, { InstallPrompt }, { StatusBanners }, { startPwa }, { refreshWidgetWhenHidden }, { captureReferral }] = await Promise.all([
    import('./App'),
    import('./pwa/InstallPrompt'),
    import('./pwa/StatusBanners'),
    import('./pwa/pwa'),
    import('./native/widget'),
    import('./features/referrals/capture'),
  ]);
  // A friend's referral link (?ref=CODE) on any page: kept until sign-up.
  captureReferral(location.search);
  startPwa();
  refreshWidgetWhenHidden();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
      <StatusBanners />
      <InstallPrompt />
    </StrictMode>,
  );
});
