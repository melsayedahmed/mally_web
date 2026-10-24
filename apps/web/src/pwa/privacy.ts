/**
 * Forget everything of the signed-in account that lives on this device when
 * signing out, when the session ends, or when another account signs in.
 *
 * - The in-memory query cache is cleared by the auth provider.
 * - sessionStorage: this app's per-tab state (e.g. the selected month).
 * - The service worker: told to drop any cache besides the public app shell
 *   (it never stores API data — this is a safety net) and to close
 *   notifications still on screen.
 * - Device preferences that aren't personal (theme, sidebar, install banner)
 *   stay in localStorage, and each account's privacy-mode choice (a single
 *   boolean, no financial data — pfm.privacy.<id>).
 */
import { PRIVACY_KEY_PREFIX } from '../lib/privacy';

const PREFIX = 'pfm.';
// The interface language and the last account's currency stay too, so the sign-in screen opens in the chosen language.
const DEVICE_PREFERENCES = new Set(['pfm.theme', 'pfm.sidebarCollapsed', 'pfm.install.dismissedAt', 'pfm.language', 'pfm.currency']);

function clearStorage(storage: Storage | undefined, keep: (key: string) => boolean): void {
  if (!storage) return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key && key.startsWith(PREFIX) && !keep(key)) keys.push(key);
    }
    keys.forEach((k) => storage.removeItem(k));
  } catch {
    /* storage blocked: nothing to clear */
  }
}

/** Ask the active service worker to clear private caches; resolves when done (or after a short wait). */
function clearServiceWorker(): Promise<void> {
  const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker?.controller : null;
  if (!sw) return Promise.resolve();
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const done = () => {
      channel.port1.close();
      resolve();
    };
    channel.port1.onmessage = done;
    setTimeout(done, 1500);
    sw.postMessage({ type: 'clear-private' }, [channel.port2]);
  });
}

export async function clearPrivateData(): Promise<void> {
  const w = typeof window !== 'undefined' ? window : undefined;
  clearStorage(safe(() => w?.sessionStorage), () => false);
  clearStorage(safe(() => w?.localStorage), (key) => DEVICE_PREFERENCES.has(key) || key.startsWith(PRIVACY_KEY_PREFIX));
  await clearServiceWorker();
}

function safe<T>(get: () => T): T | undefined {
  try {
    return get();
  } catch {
    return undefined;
  }
}
