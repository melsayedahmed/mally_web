/**
 * Profile photos (migration 0103). Works on the account itself (account routes,
 * outside the data scope), always by the session's own user id — never one
 * from the client. The declared type is not trusted: the bytes must be a PNG,
 * JPEG or WebP image of that type, at most MAX_AVATAR_BYTES, and are decoded
 * and re-encoded (lib/image-upload.ts) — no metadata or hidden content is kept.
 */
import { type AvatarType, type AvatarUpload, MAX_AVATAR_BYTES, t } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { NotFoundError, ValidationError } from '../lib/errors';
import { AVATAR_IMAGE, sanitizeImage } from '../lib/image-upload';

/** The photo's version: changes on every upload (null without a photo). */
export const avatarVersionOf = (updatedAt: Date | string | null) => (updatedAt ? String(new Date(updatedAt).getTime()) : null);

const TOO_BIG = () => new ValidationError({ data: t('الصورة كبيرة — 256 كيلوبايت على الأكثر') });

async function decode(input: AvatarUpload): Promise<{ bytes: Buffer; type: AvatarType }> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new ValidationError({ data: t('ملف الصورة تالف') });
  const raw = Buffer.from(input.data, 'base64');
  if (!raw.length) throw new ValidationError({ data: t('اختر صورة') });
  if (raw.length > MAX_AVATAR_BYTES) throw TOO_BIG();
  const { bytes, type } = await sanitizeImage(raw, input.type, AVATAR_IMAGE, 'data');
  if (bytes.length > MAX_AVATAR_BYTES) throw TOO_BIG();
  return { bytes, type };
}

/** Saves (or replaces) the account's photo; returns its new version. */
export async function setAvatar(db: Queryable, userId: number, input: AvatarUpload): Promise<string> {
  const { bytes, type } = await decode(input);
  const { rows } = await db.query<{ updated_at: Date }>(
    `INSERT INTO user_avatars (user_id, image, content_type, size) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, content_type = EXCLUDED.content_type, size = EXCLUDED.size, updated_at = clock_timestamp(),
       public_key = replace(gen_random_uuid()::text, '-', '')
     RETURNING updated_at`,
    [userId, bytes, type, bytes.length],
  );
  return avatarVersionOf(rows[0]!.updated_at)!;
}

export async function deleteAvatar(db: Queryable, userId: number): Promise<void> {
  await db.query('DELETE FROM user_avatars WHERE user_id = $1', [userId]);
}

export async function getAvatar(db: Queryable, userId: number): Promise<{ type: AvatarType; data: Buffer; version: string }> {
  const { rows } = await db.query<{ image: Uint8Array; content_type: AvatarType; updated_at: Date }>('SELECT image, content_type, updated_at FROM user_avatars WHERE user_id = $1', [userId]);
  const r = rows[0];
  if (!r) throw new NotFoundError(t('لا توجد صورة للحساب'));
  return { type: r.content_type, data: Buffer.from(r.image), version: avatarVersionOf(r.updated_at)! };
}

/** Public keys are 32 hex characters (a random UUID without dashes); anything else is not a photo. */
export const PUBLIC_AVATAR_KEY = /^[0-9a-f]{32}$/;

/**
 * Another member's photo, by the random key the leaderboards give (migration 0112) — never by user id.
 * The key changes on every upload, so an old link stops working; a deleted photo or an inactive account
 * is not found.
 */
export async function getPublicAvatar(db: Queryable, key: string): Promise<{ type: AvatarType; data: Buffer }> {
  if (!PUBLIC_AVATAR_KEY.test(key)) throw new NotFoundError(t('لا توجد صورة للحساب'));
  const { rows } = await db.query<{ image: Uint8Array; content_type: AvatarType }>(
    `SELECT a.image, a.content_type FROM user_avatars a JOIN users u ON u.id = a.user_id AND u.status = 'active' WHERE a.public_key = $1`,
    [key],
  );
  const r = rows[0];
  if (!r) throw new NotFoundError(t('لا توجد صورة للحساب'));
  return { type: r.content_type, data: Buffer.from(r.image) };
}
