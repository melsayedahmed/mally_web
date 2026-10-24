/**
 * Device notifications (web push) in the browser. The server must have VAPID
 * keys (GET /api/push/config says so); browsers need a service worker and
 * the Push API — on iPhone/iPad only once the app is added to the home screen.
 */
import type { PushConfig } from '@pfm/shared';
import { api } from '../lib/api';
import { t } from '@pfm/shared';

export type PushSupport = 'supported' | 'unsupported' | 'ios-needs-install';

export function pushSupport(): PushSupport {
  if (typeof window === 'undefined') return 'unsupported';
  const hasApi = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return 'ios-needs-install';
  return hasApi ? 'supported' : 'unsupported';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration('/')) ?? null;
}

/** This browser's current push subscription, if any. */
export async function currentSubscription(): Promise<PushSubscription | null> {
  try {
    return (await (await registration())?.pushManager.getSubscription()) ?? null;
  } catch {
    return null;
  }
}

/** Ask permission, subscribe this device and register it with the server. */
export async function enablePush(config: PushConfig): Promise<PushConfig> {
  if (!config.enabled || !config.publicKey) throw new Error(t('إشعارات الجهاز غير مفعّلة على الخادم'));
  const reg = await registration();
  if (!reg) throw new Error(t('التطبيق لم يكتمل تحميله على هذا الجهاز بعد. أعد فتح الصفحة ثم حاول مرة أخرى.'));
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(t('لم يتم السماح بالإشعارات. يمكنك السماح بها من إعدادات المتصفح.'));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(config.publicKey) }));
  return api.post<PushConfig>('/push/subscriptions', sub.toJSON());
}

/** Turn notifications off on this device: tell the server (when signed in), then drop the subscription. */
export async function disablePush(options: { server?: boolean } = {}): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) return;
  if (options.server !== false) await api.delete(`/push/subscriptions`, { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe().catch(() => undefined);
}
