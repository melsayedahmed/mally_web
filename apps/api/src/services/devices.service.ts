/**
 * Linked devices: the credential a phone's home-screen widget uses.
 *
 * A signed-in account issues one to its own phone (from the app running on
 * that phone). The token is random (256 bits), prefixed so it can never be
 * mistaken for a session cookie, shown once, and stored only as its SHA-256
 * hash (table device_tokens, outside the user's data scope).
 *
 * It works only on routes declared `device: true` (the quick-entry routes),
 * sent as `Authorization: Bearer …` — never as a cookie, so no other site can
 * make a browser send it (nothing to forge across sites). It ends when the
 * user revokes it, after DEVICE_TOKEN_DAYS, after DEVICE_IDLE_DAYS unused,
 * when the password changes or is reset, when the user signs out other
 * devices, and with the account. A suspended account's tokens stop working.
 */
import type { DeviceLink, DeviceLinkResult, LinkedDevice } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { displayOf } from '../lib/display';
import { hashToken, newToken } from '../lib/auth';
import { HttpError } from '../lib/errors';
import { logSecurityEvent } from '../lib/security-log';
import type { ResolvedSession } from './auth.service';

export const DEVICE_TOKEN_PREFIX = 'pfmd_';
export const DEVICE_TOKEN_DAYS = 365;
export const DEVICE_IDLE_DAYS = 90;
export const MAX_DEVICES = 10;

const DEVICE_TOKEN = /^pfmd_[A-Za-z0-9_-]{43}$/;

interface DeviceRow {
  id: number | string;
  name: string;
  platform: 'android' | 'ios';
  created_at: Date;
  last_used_at: Date;
  expires_at: Date;
}

const toDevice = (r: DeviceRow): LinkedDevice => ({
  id: Number(r.id),
  name: r.name,
  platform: r.platform,
  createdAt: new Date(r.created_at).toISOString(),
  lastUsedAt: new Date(r.last_used_at).toISOString(),
  expiresAt: new Date(r.expires_at).toISOString(),
});

/** A token still in force (`alias.` prefixes the columns). */
const active = (alias = '') => `${alias}expires_at > now() AND ${alias}last_used_at > now() - make_interval(days => ${DEVICE_IDLE_DAYS})`;
const ACTIVE = active();

/** Issue a token for one of the account's phones. Expired ones are cleared first; at most MAX_DEVICES stay linked. */
export function linkDevice(db: Database, userId: number, input: DeviceLink, client: string): Promise<DeviceLinkResult> {
  return db.transaction(async (tx) => {
    await tx.query(`DELETE FROM device_tokens WHERE user_id = $1 AND NOT (${ACTIVE})`, [userId]);
    // Serialises concurrent links of one account, so the limit holds.
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const { rows: count } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM device_tokens WHERE user_id = $1', [userId]);
    if (count[0]!.n >= MAX_DEVICES) {
      throw new HttpError(409, 'CONFLICT', `لا يمكن ربط أكثر من ${MAX_DEVICES} أجهزة. ألغِ ربط جهاز من الإعدادات أولاً.`);
    }
    const full = DEVICE_TOKEN_PREFIX + newToken().token;
    const { rows } = await tx.query<DeviceRow>(
      `INSERT INTO device_tokens (token_hash, user_id, name, platform, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))
       RETURNING id, name, platform, created_at, last_used_at, expires_at`,
      [hashToken(full), userId, input.name, input.platform, DEVICE_TOKEN_DAYS],
    );
    const device = toDevice(rows[0]!);
    await logSecurityEvent(tx, { kind: 'device_linked', userId, client, detail: { deviceId: device.id, platform: device.platform } });
    return { device, token: full };
  });
}

export async function listDevices(q: Queryable, userId: number): Promise<LinkedDevice[]> {
  const { rows } = await q.query<DeviceRow>(
    `SELECT id, name, platform, created_at, last_used_at, expires_at FROM device_tokens WHERE user_id = $1 AND ${ACTIVE} ORDER BY last_used_at DESC`,
    [userId],
  );
  return rows.map(toDevice);
}

/** Unlink one of the account's devices. Another account's device id simply isn't found. */
export async function revokeDevice(q: Queryable, userId: number, deviceId: number, client: string): Promise<void> {
  const { rows } = await q.query('DELETE FROM device_tokens WHERE user_id = $1 AND id = $2 RETURNING 1', [userId, deviceId]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'الجهاز غير موجود');
  await logSecurityEvent(q, { kind: 'device_revoked', userId, client, detail: { deviceId } });
}

/** Every device of the account (password change / reset, "sign out other devices"). */
export async function revokeAllDevices(q: Queryable, userId: number): Promise<number> {
  const { rows } = await q.query('DELETE FROM device_tokens WHERE user_id = $1 RETURNING 1', [userId]);
  return rows.length;
}

/** The token from an `Authorization: Bearer …` header, or undefined. */
export function bearerToken(header: string | undefined): string | undefined {
  const match = header && /^Bearer ([^\s]+)$/.exec(header.trim());
  return match ? match[1] : undefined;
}

/**
 * The account behind a device token, or null when missing, malformed,
 * revoked, expired, idle too long or the account is suspended. Last use is
 * refreshed at most hourly.
 */
export async function resolveDevice(db: Database, token: string | undefined): Promise<(ResolvedSession & { deviceId: number }) | null> {
  if (!token || !DEVICE_TOKEN.test(token)) return null;
  const tokenHash = hashToken(token);
  const { rows } = await db.query<{
    id: number | string;
    user_id: number;
    role: ResolvedSession['role'];
    status: string;
    email: string;
    name: string | null;
    stale: boolean;
    currency_code: string | null;
    language: string | null;
  }>(
    `SELECT d.id, d.user_id, u.role, u.status, u.email, coalesce(u.full_name, u.display_name) AS name, d.last_used_at < now() - interval '1 hour' AS stale,
            st.currency_code, to_jsonb(st) ->> 'language' AS language
       FROM device_tokens d JOIN users u ON u.id = d.user_id
       LEFT JOIN settings st ON st.user_id = d.user_id
      WHERE d.token_hash = $1 AND ${active('d.')}`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row || row.status !== 'active') return null;
  if (row.stale) await db.query('UPDATE device_tokens SET last_used_at = now() WHERE token_hash = $1', [tokenHash]);
  return {
    userId: row.user_id,
    sessionId: 0,
    tokenHash,
    // A widget token works on its own routes only (never admin); it proves no second factor.
    mfaAt: null,
    role: row.role,
    email: row.email,
    name: row.name,
    display: displayOf(row),
    deviceId: Number(row.id),
  };
}
