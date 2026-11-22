/**
 * Fundamentals and the calendar (EGX upgrade, phase 5). You enter a company's published figures (EPS, book value per
 * share, dividends per share); the ratios come from them and your latest price. The calendar lists the dates you
 * record (general assemblies, results, disclosures) with your recorded dividends and corporate actions.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { isoDate, optionalText, requiredText } from '../validation/primitives';
import { t } from '../i18n';

const symbol = z
  .string({ error: t('الرمز مطلوب') })
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9.]{1,20}$/, { error: t('الرمز من حروف إنجليزية وأرقام فقط (حتى 20)') });
const decimal = (allowNegative: boolean, message: string) =>
  z.preprocess(
    (v) => (v === '' || v === undefined ? null : typeof v === 'string' ? v.replace(/,/g, '').trim() : v),
    z
      .union([z.string(), z.number()], { error: message })
      .transform((v) => String(v))
      .refine((v) => (allowNegative ? /^-?\d{1,12}(\.\d{1,4})?$/ : /^\d{1,12}(\.\d{1,4})?$/).test(v), { error: message })
      .nullable(),
  );

export const fundamentalsSchema = z
  .object({
    symbol,
    periodEnd: isoDate,
    epsTtm: decimal(true, t('ربحية السهم رقم بحد أقصى 4 منازل عشرية')).optional().transform((v) => v ?? null),
    bookValuePerShare: decimal(true, t('القيمة الدفترية رقم بحد أقصى 4 منازل عشرية')).optional().transform((v) => v ?? null),
    dividendPerShare: decimal(false, t('التوزيع للسهم رقم موجب بحد أقصى 4 منازل عشرية')).optional().transform((v) => v ?? null),
    sharesOutstanding: z
      .preprocess((v) => (v === '' || v === undefined ? null : typeof v === 'string' ? v.replace(/[,\s]/g, '') : v), z.union([z.string(), z.number()]).transform(String).refine((v) => /^[1-9]\d{0,19}$/.test(v), { error: t('عدد الأسهم رقم صحيح موجب') }).nullable())
      .optional()
      .transform((v) => v ?? null),
    source: optionalText(300),
  })
  .refine((v) => v.epsTtm !== null || v.bookValuePerShare !== null || v.dividendPerShare !== null || v.sharesOutstanding !== null, { error: t('أدخل رقماً واحداً على الأقل'), path: ['epsTtm'] });
export type FundamentalsInput = z.output<typeof fundamentalsSchema>;

export interface FundamentalsRecord {
  id: number;
  symbol: string;
  periodEnd: IsoDate;
  epsTtm: string | null;
  bookValuePerShare: string | null;
  dividendPerShare: string | null;
  sharesOutstanding: string | null;
  source: string | null;
}

export type Ratio = { available: true; value: string } | { available: false; reason: 'no_price' | 'no_figure' | 'not_meaningful' };

/** Price ÷ a per-share figure; a figure of zero or below makes the ratio not meaningful (a loss has no P/E). */
export function priceRatio(price: string | null, perShare: string | null): Ratio {
  if (price === null) return { available: false, reason: 'no_price' };
  if (perShare === null) return { available: false, reason: 'no_figure' };
  if (Number(perShare) <= 0) return { available: false, reason: 'not_meaningful' };
  return { available: true, value: (Number(price) / Number(perShare)).toFixed(2) };
}

/** Dividends per share over the last 12 months ÷ the price, percent. */
export function dividendYield(price: string | null, dividendPerShare: string | null): Ratio {
  if (price === null) return { available: false, reason: 'no_price' };
  if (dividendPerShare === null) return { available: false, reason: 'no_figure' };
  return { available: true, value: ((100 * Number(dividendPerShare)) / Number(price)).toFixed(2) };
}

export interface FundamentalsView {
  assetId: number;
  symbol: string | null;
  price: { value: string; date: IsoDate } | null;
  latest: FundamentalsRecord | null;
  history: FundamentalsRecord[];
  pe: Ratio;
  pb: Ratio;
  dividendYield: Ratio;
  /** Where the dividend figure came from: what you entered, or your dividends recorded over the last 12 months. */
  dividendBasis: 'entered' | 'recorded' | null;
  dividendPerShare: string | null;
  marketCap: string | null;
}

// ---------------------------------------------------------------- calendar

export const CALENDAR_KINDS = ['agm', 'egm', 'earnings', 'dividend', 'disclosure', 'other'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];
export const CALENDAR_KIND_LABELS: Readonly<Record<CalendarKind | 'ex_dividend' | 'dividend_payment' | 'corporate_action', string>> = {
  agm: t('جمعية عامة عادية'),
  egm: t('جمعية عامة غير عادية'),
  earnings: t('نتائج الأعمال'),
  dividend: t('توزيعات'),
  disclosure: t('إفصاح'),
  other: t('أخرى'),
  ex_dividend: t('تاريخ استحقاق كوبون'),
  dividend_payment: t('صرف كوبون'),
  corporate_action: t('إجراء مؤسسي'),
};

export const calendarEventSchema = z.object({
  symbol: symbol.optional().nullable().transform((v) => v ?? null),
  kind: z.enum(CALENDAR_KINDS, { error: t('اختر قيمة من القائمة') }),
  eventDate: isoDate,
  title: requiredText(120),
  notes: optionalText(1000),
  url: z
    .union([z.string().trim().max(500).regex(/^https:\/\//, { error: t('الرابط يبدأ بـ https://') }), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v ? v : null)),
});
export type CalendarEventInput = z.output<typeof calendarEventSchema>;

export interface CalendarEntry {
  /** "e:<id>" for your events (editable), "d:<id>" / "a:<id>" for recorded dividends / corporate actions. */
  key: string;
  id: number | null;
  source: 'event' | 'dividend' | 'action';
  kind: CalendarKind | 'ex_dividend' | 'dividend_payment' | 'corporate_action';
  date: IsoDate;
  symbol: string | null;
  title: string;
  notes: string | null;
  url: string | null;
  /** You hold this symbol now. */
  held: boolean;
}
