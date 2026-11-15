/**
 * Profile photos (migration 0103). Works on the account itself (account routes,
 * outside the data scope), always by the session's own user id — never one
 * from the client. The declared type is not trusted: the bytes must be a PNG,
 * JPEG or WebP image of that type, at most MAX_AVATAR_BYTES.
 */
import { type AvatarType, type AvatarUpload, MAX_AVATAR_BYTES, t } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { NotFoundError, ValidationError } from '../lib/errors';
import { detectProofType } from './billing.service';

/** The photo's version: changes on every upload (null without a photo). */
export const avatarVersionOf = (updatedAt: Date | string | null) => (updatedAt ? String(new Date(updatedAt).getTime()) : null);

function decode(input: AvatarUpload): { bytes: Buffer; type: AvatarType } {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)) throw new ValidationError({ data: t('ملف الصورة تالف') });
  const bytes = Buffer.from(input.data, 'base64');
  if (!bytes.length) throw new ValidationError({ data: t('اختر صورة') });
  if (bytes.length > MAX_AVATAR_BYTES) throw new ValidationError({ data: t('الصورة كبيرة — 256 كيلوبايت على الأكثر') });
  const type = detectProofType(bytes);
  if (type !== input.type) throw new ValidationError({ data: t('الصورة بصيغة PNG أو JPG أو WEBP') });
  return { bytes, type };
}

/** Saves (or replaces) the account's photo; returns its new version. */
export async function setAvatar(db: Queryable, userId: number, input: AvatarUpload): Promise<string> {
  const { bytes, type } = decode(input);
  const { rows } = await db.query<{ updated_at: Date }>(
    `INSERT INTO user_avatars (user_id, image, content_type, size) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id) DO UPDATE SET image = EXCLUDED.image, content_type = EXCLUDED.content_type, size = EXCLUDED.size, updated_at = clock_timestamp()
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
