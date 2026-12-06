/**
 * App notifications on the phone (Firebase Cloud Messaging, lib/fcm.ts).
 *
 * The phone registers its token with the account's own rights; waking runs
 * with the server's rights, right after a change that left a new unread
 * notification (every successful write request) and from the daily job
 * (reminders, schedules), and only for accounts that allow device
 * notifications (notification_preferences.push_enabled — the same switch as
 * web push). A wake carries no text.
 */
import { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import { type FcmConfig, sendFcm } from '../lib/fcm';
import { HttpError } from '../lib/errors';

const MAX_FAILURES = 5;
const MAX_DEVICES = 20;

export const mobileDeviceSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_:.-]{20,4096}$/),
  platform: z.enum(['android', 'ios']).default('android'),
});
export const mobileDeviceRemoveSchema = z.object({ token: z.string().min(1).max(4096) });

export interface MobilePushConfig {
  enabled: boolean;
  devices: number;
}

export async function mobileConfig(q: Queryable, fcm: FcmConfig | null): Promise<MobilePushConfig> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM mobile_push_devices');
  return { enabled: fcm !== null, devices: rows[0]!.n };
}

/**
 * Register this phone for the signed-in account. Runs with the server's rights
 * and the account's id spelled out (outside the request's transaction), so the
 * token can leave any other account first: one token, one account. Registering
 * also turns on the account-wide device switch, as on the web.
 */
export async function registerDevice(root: Database, fcm: FcmConfig | null, userId: number, input: z.infer<typeof mobileDeviceSchema>, device: string | null) {
  if (!fcm) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'إشعارات التطبيق غير مفعّلة على الخادم');
  await root.query('DELETE FROM mobile_push_devices WHERE token = $1 AND user_id <> $2', [input.token, userId]);
  const { rows } = await root.query<{ n: number }>('SELECT count(*)::int AS n FROM mobile_push_devices WHERE user_id = $1 AND token <> $2', [userId, input.token]);
  if (rows[0]!.n >= MAX_DEVICES) throw new HttpError(422, 'BUSINESS_RULE', 'وصلت للحد الأقصى لعدد الأجهزة. أوقف الإشعارات على جهاز قديم أولاً.');
  await root.query(
    `INSERT INTO mobile_push_devices (user_id, token, platform, device) VALUES ($1, $2, $3, $4)
     ON CONFLICT (token) DO UPDATE SET platform = EXCLUDED.platform, device = EXCLUDED.device WHERE mobile_push_devices.user_id = EXCLUDED.user_id`,
    [userId, input.token, input.platform, device?.slice(0, 100) ?? null],
  );
  await root.query('INSERT INTO notification_preferences (user_id, push_enabled) VALUES ($1, true) ON CONFLICT (user_id) DO UPDATE SET push_enabled = true', [userId]);
  const n = await root.query<{ n: number }>('SELECT count(*)::int AS n FROM mobile_push_devices WHERE user_id = $1', [userId]);
  return { enabled: true, devices: n.rows[0]!.n } satisfies MobilePushConfig;
}

/** This phone stops (signing out, or notifications turned off on it). */
export async function removeDevice(tenant: Queryable, fcm: FcmConfig | null, token: string) {
  await tenant.query('DELETE FROM mobile_push_devices WHERE token = $1', [token]);
  return mobileConfig(tenant, fcm);
}

interface Target {
  id: number;
  token: string;
}

async function deliver(db: Database, fcm: FcmConfig, targets: Target[], kind: 'notifications' | 'test' = 'notifications') {
  const result = { sent: 0, removed: 0, failed: 0 };
  for (const t of targets) {
    const outcome = await sendFcm(fcm, t.token, kind);
    if (outcome === 'sent') {
      result.sent++;
      await db.query('UPDATE mobile_push_devices SET last_notified_at = now(), failures = 0 WHERE id = $1', [t.id]);
    } else if (outcome === 'gone') {
      result.removed++;
      await db.query('DELETE FROM mobile_push_devices WHERE id = $1', [t.id]);
    } else {
      result.failed++;
      await db.query(`DELETE FROM mobile_push_devices WHERE id = $1 AND failures + 1 >= ${MAX_FAILURES}`, [t.id]);
      await db.query('UPDATE mobile_push_devices SET failures = failures + 1 WHERE id = $1', [t.id]);
    }
  }
  return result;
}

const DUE = `EXISTS (SELECT 1 FROM notification_preferences p WHERE p.user_id = d.user_id AND p.push_enabled)
  AND EXISTS (SELECT 1 FROM notifications n
               WHERE n.user_id = d.user_id AND n.read_at IS NULL
                 AND n.created_at > coalesce(d.last_notified_at, d.created_at))`;

/** Daily job: wake every phone whose account has unread notifications since its last wake. */
export async function wakeAllDevices(db: Database, fcm: FcmConfig | null) {
  if (!fcm) return { sent: 0, removed: 0, failed: 0, enabled: false };
  const { rows } = await db.query<Target>(`SELECT d.id, d.token FROM mobile_push_devices d WHERE ${DUE} ORDER BY d.id`);
  return { ...(await deliver(db, fcm, rows)), enabled: true };
}

/** After a change: wake this account's phones if it left something new and unread. */
export async function wakeUserDevices(db: Database, fcm: FcmConfig, userId: number) {
  const { rows } = await db.query<Target>(`SELECT d.id, d.token FROM mobile_push_devices d WHERE d.user_id = $1 AND ${DUE} ORDER BY d.id`, [userId]);
  return deliver(db, fcm, rows);
}

/** "Send a test" from the app: the caller's own phones (the app shows a fixed test line). */
export async function testDevices(db: Database, fcm: FcmConfig | null, userId: number) {
  if (!fcm) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'إشعارات التطبيق غير مفعّلة على الخادم');
  const { rows } = await db.query<Target>('SELECT id, token FROM mobile_push_devices WHERE user_id = $1 ORDER BY id', [userId]);
  if (!rows.length) throw new HttpError(422, 'BUSINESS_RULE', 'لا توجد أجهزة مفعّل عليها الإشعارات');
  return deliver(db, fcm, rows, 'test');
}
