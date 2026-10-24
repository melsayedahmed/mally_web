/** Web push (device notifications): validation and API types. */
import { z } from 'zod';
import { t } from '../i18n';

const b64url = (min: number, max: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`), t('مفتاح غير صالح'));

/** What PushSubscription.toJSON() gives in the browser. */
export const pushSubscriptionSchema = z.object({
  endpoint: z.string().url(t('عنوان غير صالح')).max(1000).startsWith('https://', 'عنوان غير صالح'),
  keys: z.object({ p256dh: b64url(80, 100), auth: b64url(16, 30) }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

export const pushUnsubscribeSchema = z.object({ endpoint: z.string().url().max(1000) });

export interface PushConfig {
  /** The server can send device notifications (VAPID keys configured). */
  enabled: boolean;
  /** VAPID public key for PushManager.subscribe (public by design). */
  publicKey: string | null;
  /** Devices of this account with notifications on. */
  devices: number;
}
