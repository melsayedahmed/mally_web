/**
 * Reusable zod primitives with Arabic messages. Shared by the API (authoritative
 * server-side validation) and the web client (instant form feedback).
 */
import { z } from 'zod';
import { isValidRate, normalizeRate } from '../currency/fx';
import { isValidIsoDate } from '../dates';
import { isValidGrams } from '../engine/gold';
import { Money, MONEY_MAX_INTEGER_DIGITS } from '../money';
import { MAX_YEAR, MIN_YEAR } from '../period';
import { t } from '../i18n';

export const MSG = {
  required: t('هذا الحقل مطلوب'),
  invalid: t('قيمة غير صالحة'),
  moneyFormat: t('صيغة المبلغ غير صحيحة (رقم بحد أقصى منزلتين عشريتين)'),
  moneyPositive: t('المبلغ يجب أن يكون أكبر من صفر'),
  moneyNonNegative: t('المبلغ لا يمكن أن يكون سالباً'),
  date: t('تاريخ غير صالح (الصيغة YYYY-MM-DD)'),
  id: 'يجب اختيار عنصر صالح',
  tooLong: (max: number) => t('الحد الأقصى {0} حرفاً', [max]),
  grams: t('الوزن يجب أن يكون رقماً موجباً بحد أقصى 3 منازل عشرية'),
} as const;

const requiredOr = (fallback: string) => (issue: { input?: unknown }) =>
  issue.input === undefined || issue.input === null ? MSG.required : fallback;

const MONEY_PATTERN = new RegExp(`^-?\\d{1,${MONEY_MAX_INTEGER_DIGITS}}(\\.\\d{1,2})?$`);

/** Any exact money value (may be negative). Normalised to "0.00" format. */
export const signedMoney = z
  .union([z.string(), z.number()], { error: requiredOr(MSG.moneyFormat) })
  .transform((v) => String(v).trim())
  .refine((v) => MONEY_PATTERN.test(v), { error: MSG.moneyFormat })
  .transform((v) => Money.of(v).toString());

export const positiveMoney = signedMoney.refine((v) => Money.of(v).isPositive(), {
  error: MSG.moneyPositive,
});

export const nonNegativeMoney = signedMoney.refine((v) => !Money.of(v).isNegative(), {
  error: MSG.moneyNonNegative,
});

/** An ISO 4217 code ("USD"); which ones a wallet or card may use is decided by the API. */
export const currencyCode = z
  .string({ error: requiredOr(MSG.invalid) })
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, { error: t('رمز عملة غير صالح') });

/** An exchange rate: 1 BASE = rate QUOTE, a positive number with up to 6 decimals (normalised: "48.500" → "48.5"). */
export const rateValue = z
  .union([z.string(), z.number()], { error: requiredOr(t('أدخل سعر الصرف')) })
  .transform((v) => String(v).trim())
  .refine((v) => isValidRate(v), { error: t('سعر الصرف يجب أن يكون رقماً أكبر من صفر بحد أقصى 6 منازل عشرية') })
  .transform((v) => normalizeRate(v));

/**
 * «الشراء كان بعملة تانية»: an expense paid in another currency than its wallet's ($20 on an EGP card). What was
 * paid, its currency (never the wallet's) and the rate the bank charged it at — 1 BASE = rate QUOTE for the pair
 * as ratePair() writes it (USD/EGP 54). The expense's `amount`, in the wallet's currency, is worked out from them
 * by the server (convertAmount: half-up to the piastre), whatever amount was sent with them.
 */
export const foreignPaymentSchema = z.object({ amount: positiveMoney, currency: currencyCode, rate: rateValue });
export type ForeignPayment = z.infer<typeof foreignPaymentSchema>;

export const isoDate = z
  .string({ error: requiredOr(MSG.date) })
  .refine((v) => isValidIsoDate(v), { error: MSG.date });

export const entityId = z
  .number({ error: requiredOr(MSG.id) })
  .int({ error: MSG.id })
  .positive({ error: MSG.id });

/** PostgreSQL TEXT cannot store NUL; reject it as invalid input rather than failing in the database. */
const noNul = (v: string | null | undefined) => !v || !v.includes('\u0000');

export const requiredText = (max = 120) =>
  z
    .string({ error: requiredOr(MSG.invalid) })
    .trim()
    .min(1, { error: MSG.required })
    .max(max, { error: MSG.tooLong(max) })
    .refine(noNul, { error: MSG.invalid })
    // Collapse internal runs of whitespace so names are stored consistently.
    .transform((v) => v.replace(/\s+/g, ' '));

/** Optional free text; empty strings become null. */
export const optionalText = (max = 1000) =>
  z
    .string({ error: MSG.invalid })
    .trim()
    .max(max, { error: MSG.tooLong(max) })
    .refine(noNul, { error: MSG.invalid })
    .nullish()
    .transform((v) => (v ? v : null));

export const optionalIsoDate = isoDate.nullish().transform((v) => v ?? null);
export const optionalEntityId = entityId.nullish().transform((v) => v ?? null);

export const grams = z
  .union([z.string(), z.number()], { error: requiredOr(MSG.grams) })
  .transform((v) => String(v).trim())
  .refine((v) => isValidGrams(v) && Number(v) > 0, { error: MSG.grams });

export const ratePercent = z
  .union([z.string(), z.number()], { error: requiredOr(MSG.invalid) })
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) > 0 && Number(v) <= 100, {
    error: t('نسبة العائد يجب أن تكون بين 0 و 100 بحد أقصى 4 منازل عشرية'),
  });

export const year = z.coerce
  .number({ error: MSG.invalid })
  .int({ error: MSG.invalid })
  .min(MIN_YEAR, { error: t('السنة يجب أن تكون بين {0} و {1}', [MIN_YEAR, MAX_YEAR]) })
  .max(MAX_YEAR, { error: t('السنة يجب أن تكون بين {0} و {1}', [MIN_YEAR, MAX_YEAR]) });

export const month = z.coerce
  .number({ error: MSG.invalid })
  .int({ error: MSG.invalid })
  .min(1, { error: t('الشهر يجب أن يكون بين 1 و 12') })
  .max(12, { error: t('الشهر يجب أن يكون بين 1 و 12') });

export const hexColor = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, { error: t('لون غير صالح') });

/** Flatten zod issues into { "field.path": "message" } (first message per field). */
export function issuesToFieldErrors(issues: readonly { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const issue of issues) {
    const key = issue.path.map(String).join('.') || '_';
    fields[key] ??= issue.message;
  }
  return fields;
}
