/**
 * Profile photos: a small square image per account. The browser crops and
 * resizes the photo before upload (AVATAR_SIZE px, which also drops EXIF and
 * location data); the server re-checks the bytes, the type and the size.
 */
import { z } from 'zod';
import { t } from './i18n';

export const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type AvatarType = (typeof AVATAR_TYPES)[number];
/** Largest stored photo (bytes) — matches the database check. */
export const MAX_AVATAR_BYTES = 256 * 1024;
/** The square size (px) the browser scales a photo to before upload. */
export const AVATAR_SIZE = 256;
/** Largest original photo the browser accepts before resizing (bytes). */
export const MAX_AVATAR_SOURCE_BYTES = 15 * 1024 * 1024;

export const avatarUploadSchema = z.object({
  type: z.enum(AVATAR_TYPES, { error: t('الصورة بصيغة PNG أو JPG أو WEBP') }),
  /** The image as base64 (checked by content on the server, not by the declared type). */
  data: z.string().min(1, { error: t('اختر صورة') }).max(Math.ceil((MAX_AVATAR_BYTES * 4) / 3) + 4, { error: t('الصورة كبيرة — 256 كيلوبايت على الأكثر') }),
});
export type AvatarUpload = z.output<typeof avatarUploadSchema>;
