/**
 * Latest updates (آخر التحديثات): what changed in the app. Each production
 * deployment publishes its release notes automatically (release-notes.ts);
 * administrators can still edit them, take them back to draft or write one
 * by hand. Every account reads the published ones, newest first. A publication time is set by the server when an update
 * is published — never entered — so the dates shown are real.
 */
import { z } from 'zod';
import { t } from './i18n';

export const APP_UPDATE_CATEGORIES = ['feature', 'improvement', 'fix', 'security', 'financial'] as const;
export type AppUpdateCategory = (typeof APP_UPDATE_CATEGORIES)[number];
export const APP_UPDATE_CATEGORY_LABELS: Record<AppUpdateCategory, string> = {
  feature: t('ميزة جديدة'),
  improvement: t('تحسين'),
  fix: t('إصلاح'),
  security: t('أمان'),
  financial: t('مالي'),
};

/** A published update, as every account sees it. */
export interface AppUpdate {
  id: number;
  title: string;
  body: string;
  category: AppUpdateCategory;
  version: string | null;
  /** When it was published (server time; the page shows it in the reader's local time). */
  publishedAt: string;
  /** Edited after publishing (shown as such); null when never edited since. */
  editedAt: string | null;
  /** Published after this account last opened the list. */
  unread: boolean;
}

export interface AppUpdatesList {
  updates: AppUpdate[];
  unreadCount: number;
}

/** An update as administrators see it: drafts too. */
export interface AdminAppUpdate {
  id: number;
  title: string;
  body: string;
  category: AppUpdateCategory;
  version: string | null;
  status: 'draft' | 'published';
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  /** Generated from a production release (automatic release notes); false when written by hand. */
  automatic: boolean;
}

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,23}$/;

const fields = {
  title: z.string().trim().min(1, t('العنوان مطلوب')).max(120, t('العنوان 120 حرفاً على الأكثر')),
  body: z.string().trim().min(1, t('الوصف مطلوب')).max(1000, t('الوصف 1000 حرف على الأكثر')),
  category: z.enum(APP_UPDATE_CATEGORIES, { error: t('اختر التصنيف') }),
  /** Optional, e.g. 2.4.0 — letters, digits, dots, + and −. */
  version: z
    .string()
    .trim()
    .max(24)
    .transform((v) => v || null)
    .refine((v) => v === null || VERSION.test(v), { error: t('رقم الإصدار: أرقام وحروف ونقاط فقط، مثل 2.4.0') })
    .nullish()
    .transform((v) => v ?? null),
};

/** Create an update: a draft, or published at once. A retried request (same id) returns the first one. */
export const appUpdateCreateSchema = z.object({
  ...fields,
  publish: z.boolean().default(false),
  requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
});
export type AppUpdateCreateInput = z.input<typeof appUpdateCreateSchema>;
export type AppUpdateCreate = z.infer<typeof appUpdateCreateSchema>;

/** Edit an update's text (a published one keeps its publication time). */
export const appUpdateEditSchema = z.object({ title: fields.title.optional(), body: fields.body.optional(), category: fields.category.optional(), version: fields.version.optional() });
export type AppUpdateEdit = z.infer<typeof appUpdateEditSchema>;
