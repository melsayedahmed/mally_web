/**
 * Transaction colour tags: personal labels on income and expense records
 * ("Essential", "Work", "Reimbursable"…) for organising and filtering only.
 * A tag never changes a record's category, amount, wallet or date, and is
 * never part of a balance, total, budget, report or XP. Each account has its
 * own tags (names unique like every other name); a record can carry several.
 * Kinds of record that can be tagged are listed in TAGGABLE_KINDS, so another
 * kind (transfers) can be added later with its own link table.
 */
import { z } from 'zod';
import { t } from './i18n';
import { entityId, requiredText } from './validation/primitives';

/** The colour palette: keys stored on the tag; the web app maps each to soft light / dark badge colours. */
export const TAG_COLORS = ['slate', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'violet', 'pink'] as const;
export type TagColor = (typeof TAG_COLORS)[number];

export const TAGGABLE_KINDS = ['income', 'expense'] as const;
export type TaggableKind = (typeof TAGGABLE_KINDS)[number];

export const MAX_TAGS_PER_ACCOUNT = 50;
export const MAX_TAGS_PER_TRANSACTION = 10;
export const TAG_NAME_MAX = 30;

/** A tag as it appears on a record. */
export interface TagRef {
  id: number;
  name: string;
  color: TagColor;
}

/** A tag in the account's list, with how many records carry it. */
export interface TransactionTag extends TagRef {
  incomeCount: number;
  expenseCount: number;
  usageCount: number;
}

export const transactionTagSchema = z.object({ name: requiredText(TAG_NAME_MAX), color: z.enum(TAG_COLORS) }).strict();
export type TransactionTagInput = z.output<typeof transactionTagSchema>;

/** The whole set of tags on one record (replaces what it had). */
export const transactionTagsSetSchema = z
  .object({ tagIds: z.array(entityId).max(MAX_TAGS_PER_TRANSACTION, { error: t('يمكن وضع {0} أوسمة على الأكثر للعملية', [MAX_TAGS_PER_TRANSACTION]) }) })
  .strict();
export type TransactionTagsSet = z.output<typeof transactionTagsSetSchema>;

/** Tags in a list query: "3,7" → [3, 7] (unknown or repeated ids are dropped). */
export const tagIdsQuery = z
  .string()
  .max(400)
  .optional()
  .transform((v) => [...new Set((v ?? '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_TAGS_PER_ACCOUNT));

/**
 * Suggested starting tags (only created when the user asks for them), named
 * in the language of the person adding them: a tag's name is the user's own
 * text afterwards and is never translated.
 */
export const SUGGESTED_TAGS: readonly { ar: string; en: string; color: TagColor }[] = [
  { ar: 'أساسي', en: 'Essential', color: 'teal' },
  { ar: 'شخصي', en: 'Personal', color: 'violet' },
  { ar: 'عمل', en: 'Work', color: 'blue' },
  { ar: 'عائلة', en: 'Family', color: 'pink' },
  { ar: 'قابل للاسترداد', en: 'Reimbursable', color: 'amber' },
  { ar: 'مناسبة', en: 'Occasion', color: 'orange' },
];

export const suggestedTagsSchema = z.object({ language: z.enum(['ar', 'en']).default('ar') }).strict();
