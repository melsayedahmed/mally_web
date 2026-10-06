/**
 * Installable-app (PWA) plumbing: service worker registration and the
 * browser's own install prompt. `beforeinstallprompt` can fire before React
 * mounts, so it is captured here at start-up and handed to the install banner.
 */

/** Chromium's install prompt event (not in the DOM typings). */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
/** A newer version took over while this page was open (a reload shows it). */
let updateReady = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

/** Running as an installed app (home screen / desktop app window). */
export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: fullscreen)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function startPwa(): void {
  window.addEventListener('beforeinstallprompt', (e) => {
    // Keep the browser's prompt for our banner instead of the default mini-infobar.
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferredPrompt = null;
    notify();
  });

  // Production only: in development Vite serves unbundled modules that must never be cached.
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((registration) => {
        // A new worker replacing an existing one = a new deployment is active; the first install is not an update.
        const hadController = !!navigator.serviceWorker.controller;
        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (!hadController) return;
          updateReady = true;
          notify();
        });
        // An installed app can stay open for days: look for a new version whenever it returns to the foreground.
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') registration.update().catch(() => undefined);
        });
      })
      .catch((err: unknown) => console.warn('Service worker registration failed', err));
  });
}

export const installState = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  /** The captured browser prompt, when the app is installable right now. */
  prompt: () => deferredPrompt,
  installed: () => installed,
  /** A new version is active; reloading the page shows it. */
  updateReady: () => updateReady,
  /** Show the browser's install dialog; the event can be used only once. */
  async install(): Promise<boolean> {
    const event = deferredPrompt;
    if (!event) return false;
    deferredPrompt = null;
    await event.prompt();
    const { outcome } = await event.userChoice;
    notify();
    return outcome === 'accepted';
  },
};
