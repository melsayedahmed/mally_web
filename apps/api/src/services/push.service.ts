/**
 * Device notifications (web push). Subscriptions are the user's own rows
 * (Row Level Security); sending runs with the server's rights from the daily
 * job, and only wakes devices whose account has unread notifications newer
 * than the last push.
 */
import type { PushConfig, PushSubscriptionInput } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { HttpError } from '../lib/errors';
import { type VapidConfig, isAllowedPushEndpoint, sendPush } from '../lib/web-push';

/** Subscriptions dropped after this many consecutive failures. */
const MAX_FAILURES = 5;

export async function getPushConfig(q: Queryable, vapid: VapidConfig | null): Promise<PushConfig> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM push_subscriptions');
  return { enabled: vapid !== null, publicKey: vapid?.publicKey ?? null, devices: rows[0]!.n };
}

export async function subscribe(q: Queryable, vapid: VapidConfig | null, input: PushSubscriptionInput, device: string | null): Promise<PushConfig> {
  if (!vapid) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'إشعارات الجهاز غير مفعّلة على الخادم');
  if (!isAllowedPushEndpoint(input.endpoint)) throw new HttpError(400, 'VALIDATION_ERROR', 'خدمة الإشعارات لهذا المتصفح غير مدعومة');
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM push_subscriptions');
  if (rows[0]!.n >= 20) throw new HttpError(422, 'BUSINESS_RULE', 'وصلت للحد الأقصى لعدد الأجهزة. أوقف الإشعارات على جهاز قديم أولاً.');
  await q.query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, device) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, endpoint) DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device`,
    [input.endpoint, input.keys.p256dh, input.keys.auth, device?.slice(0, 100) ?? null],
  );
  // Turning a device on also turns on the account-wide switch (Settings → الإشعارات).
  await q.query('INSERT INTO notification_preferences (push_enabled) VALUES (true) ON CONFLICT (user_id) DO UPDATE SET push_enabled = true');
  return getPushConfig(q, vapid);
}

export async function unsubscribe(q: Queryable, vapid: VapidConfig | null, endpoint: string): Promise<PushConfig> {
  await q.query('DELETE FROM push_subscriptions WHERE endpoint = $1', [endpoint]);
  return getPushConfig(q, vapid);
}

interface Target {
  id: number;
  endpoint: string;
}

async function deliver(db: Database, vapid: VapidConfig, targets: Target[]) {
  const result = { sent: 0, removed: 0, failed: 0 };
  for (const t of targets) {
    const outcome = await sendPush(vapid, t.endpoint);
    if (outcome === 'sent') {
      result.sent++;
      await db.query('UPDATE push_subscriptions SET last_notified_at = now(), failures = 0 WHERE id = $1', [t.id]);
    } else if (outcome === 'gone') {
      result.removed++;
      await db.query('DELETE FROM push_subscriptions WHERE id = $1', [t.id]);
    } else {
      result.failed++;
      await db.query(`DELETE FROM push_subscriptions WHERE id = $1 AND failures + 1 >= ${MAX_FAILURES}`, [t.id]);
      await db.query('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = $1', [t.id]);
    }
  }
  return result;
}

/** Daily job: wake every device whose account allows device notifications and has unread ones since its last push. */
export async function pushNewNotifications(db: Database, vapid: VapidConfig | null) {
  if (!vapid) return { sent: 0, removed: 0, failed: 0, enabled: false };
  const { rows } = await db.query<Target>(
    `SELECT s.id, s.endpoint FROM push_subscriptions s
      WHERE EXISTS (SELECT 1 FROM notification_preferences p WHERE p.user_id = s.user_id AND p.push_enabled)
        AND EXISTS (SELECT 1 FROM notifications n
                     WHERE n.user_id = s.user_id AND n.read_at IS NULL
                       AND n.created_at > coalesce(s.last_notified_at, s.created_at))
      ORDER BY s.id`,
  );
  return { ...(await deliver(db, vapid, rows)), enabled: true };
}

/** Right after a new notice (e.g. a budget threshold): wake this account's devices, if it allows device notifications. */
export async function pushToUser(db: Database, vapid: VapidConfig, userId: number) {
  const { rows } = await db.query<Target>(
    `SELECT s.id, s.endpoint FROM push_subscriptions s
      WHERE s.user_id = $1
        AND EXISTS (SELECT 1 FROM notification_preferences p WHERE p.user_id = s.user_id AND p.push_enabled)
        AND EXISTS (SELECT 1 FROM notifications n
                     WHERE n.user_id = s.user_id AND n.read_at IS NULL
                       AND n.created_at > coalesce(s.last_notified_at, s.created_at))
      ORDER BY s.id`,
    [userId],
  );
  return deliver(db, vapid, rows);
}

/** "Send a test" from the settings page: only the caller's own devices. */
export async function sendTest(db: Database, vapid: VapidConfig | null, userId: number) {
  if (!vapid) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'إشعارات الجهاز غير مفعّلة على الخادم');
  const { rows } = await db.query<Target>('SELECT id, endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY id', [userId]);
  if (!rows.length) throw new HttpError(422, 'BUSINESS_RULE', 'لا توجد أجهزة مفعّل عليها الإشعارات');
  return deliver(db, vapid, rows);
}
