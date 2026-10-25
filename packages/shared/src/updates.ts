/**
 * Latest updates (آخر التحديثات): what changed in the app. Each production
 * deployment publishes its release notes automatically (release-notes.ts);
 * administrators can still edit them, take them back to draft or write one
 * by hand. Every account reads the published ones, newest first. A publication time is set by the server when an update
 * is published — never entered — so the dates shown are real.
 */
import { z } from 'zod';
import type { AppLanguage } from './currency/catalog';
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

/**
 * An update's text in each language. title/body are the text as first
 * written (any language); the others are null when missing.
 */
export interface AppUpdateTexts {
  title: string;
  body: string;
  titleEn: string | null;
  bodyEn: string | null;
  titleAr: string | null;
  bodyAr: string | null;
}

/**
 * The title and description to show in `lang`: that language's text, else
 * the other language's, else the original. `lang` is the language the
 * text is actually in when known (for dir/lang attributes), else null.
 */
export function localizeUpdate(u: AppUpdateTexts, lang: AppLanguage): { title: string; body: string; lang: AppLanguage | null } {
  const other: AppLanguage = lang === 'ar' ? 'en' : 'ar';
  const pair = (l: AppLanguage) => (l === 'ar' ? (u.titleAr && u.bodyAr ? { title: u.titleAr, body: u.bodyAr, lang: l } : null) : u.titleEn && u.bodyEn ? { title: u.titleEn, body: u.bodyEn, lang: l } : null);
  return pair(lang) ?? pair(other) ?? { title: u.title, body: u.body, lang: null };
}

/** A published update, as every account sees it. */
export interface AppUpdate extends AppUpdateTexts {
  id: number;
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
export interface AdminAppUpdate extends AppUpdateTexts {
  id: number;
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

/** An optional translation: empty is none. */
const optional = (field: z.ZodString) =>
  z
    .string()
    .trim()
    .transform((v) => v || null)
    .pipe(field.nullable())
    .nullish()
    .transform((v) => v ?? null);
const translations = {
  titleEn: optional(fields.title),
  bodyEn: optional(fields.body),
  titleAr: optional(fields.title),
  bodyAr: optional(fields.body),
};
/** A language's title and description come together, or not at all. */
const PAIR_MESSAGE = t('اكتب العنوان والوصف معاً لكل لغة');
const pairsComplete = (v: { titleEn?: string | null; bodyEn?: string | null; titleAr?: string | null; bodyAr?: string | null }) =>
  !v.titleEn === !v.bodyEn && !v.titleAr === !v.bodyAr;

/** Create an update: a draft, or published at once. A retried request (same id) returns the first one. */
export const appUpdateCreateSchema = z
  .object({
    ...fields,
    ...translations,
    publish: z.boolean().default(false),
    requestId: z.uuid({ error: t('قيمة غير صالحة') }).optional(),
  })
  .refine(pairsComplete, { error: PAIR_MESSAGE, path: ['titleEn'] });
export type AppUpdateCreateInput = z.input<typeof appUpdateCreateSchema>;
export type AppUpdateCreate = z.infer<typeof appUpdateCreateSchema>;

/** Edit an update's text (a published one keeps its publication time). */
export const appUpdateEditSchema = z
  .object({
    title: fields.title.optional(),
    body: fields.body.optional(),
    category: fields.category.optional(),
    version: fields.version.optional(),
    titleEn: translations.titleEn.optional(),
    bodyEn: translations.bodyEn.optional(),
    titleAr: translations.titleAr.optional(),
    bodyAr: translations.bodyAr.optional(),
  })
  .refine((v) => (v.titleEn === undefined) === (v.bodyEn === undefined) && (v.titleAr === undefined) === (v.bodyAr === undefined) && pairsComplete(v), { error: PAIR_MESSAGE, path: ['titleEn'] });
export type AppUpdateEdit = z.infer<typeof appUpdateEditSchema>;
