/** Signing out / switching accounts leaves nothing of the account on the device. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearPrivateData } from '../src/pwa/privacy';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
  setItem(k: string, v: string) {
    this.map.set(k, v);
  }
  keys() {
    return [...this.map.keys()].sort();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('clearPrivateData', () => {
  it('clears this app’s session and account state, keeps device preferences, and tells the service worker', async () => {
    const session = new MemoryStorage();
    const local = new MemoryStorage();
    session.setItem('pfm.period', '{"year":2026,"month":10}');
    session.setItem('other.app', 'x');
    local.setItem('pfm.theme', '"dark"');
    local.setItem('pfm.sidebarCollapsed', 'true');
    local.setItem('pfm.install.dismissedAt', '1');
    local.setItem('pfm.someAccountDraft', '{"amount":"500"}');
    vi.stubGlobal('window', { sessionStorage: session, localStorage: local });

    const posted: unknown[] = [];
    vi.stubGlobal('navigator', {
      serviceWorker: {
        controller: {
          postMessage: (msg: unknown, ports: MessagePort[]) => {
            posted.push(msg);
            ports[0]!.postMessage({ cleared: true });
          },
        },
      },
    });

    await clearPrivateData();
    expect(session.keys()).toEqual(['other.app']);
    expect(local.keys()).toEqual(['pfm.install.dismissedAt', 'pfm.sidebarCollapsed', 'pfm.theme']);
    expect(posted).toEqual([{ type: 'clear-private' }]);
  });

  it('works without a service worker or with blocked storage', async () => {
    vi.stubGlobal('window', {
      get sessionStorage(): Storage {
        throw new Error('SecurityError');
      },
      localStorage: undefined,
    });
    vi.stubGlobal('navigator', {});
    await expect(clearPrivateData()).resolves.toBeUndefined();
  });
});
