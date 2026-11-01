/**
 * Global search: one box for the account's own records — transactions,
 * wallets, certificates, installment plans, associations, loans and debts,
 * gold, cards, recurring transactions, assets, portfolios and freelance work.
 * The server searches only the signed-in account's rows (row-level security)
 * and matches Arabic loosely: hamza forms of alef, alef maqsura and ya, ta
 * marbuta and ha, and diacritics are treated alike, so «احمد» finds «أحمد».
 */
import { z } from 'zod';
import { t } from './i18n';

export const SEARCH_TYPES = [
  'income',
  'expense',
  'transfer',
  'wallet',
  'certificate',
  'installment',
  'association',
  'loan',
  'debt',
  'gold',
  'card',
  'recurring',
  'asset',
  'portfolio',
  'freelance',
] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];

/** Each type's name, for filters and result groups. */
export const SEARCH_TYPE_LABELS: Record<SearchType, () => string> = {
  income: () => t('الدخل'),
  expense: () => t('المصروفات'),
  transfer: () => t('التحويلات'),
  wallet: () => t('المحافظ'),
  certificate: () => t('الشهادات البنكية'),
  installment: () => t('خطط التقسيط'),
  association: () => t('الجمعيات'),
  loan: () => t('السلف'),
  debt: () => t('الديون'),
  gold: () => t('الذهب والفضة'),
  card: () => t('بطاقات الائتمان'),
  recurring: () => t('المعاملات المتكررة'),
  asset: () => t('الأصول'),
  portfolio: () => t('المحافظ الاستثمارية'),
  freelance: () => t('الفريلانس'),
};

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_RESULTS = 40;

export const searchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(SEARCH_MIN_LENGTH, { error: 'اكتب حرفين على الأقل للبحث' })
    .max(80, { error: 'نص البحث طويل جداً' }),
  types: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').filter((x): x is SearchType => (SEARCH_TYPES as readonly string[]).includes(x)) : [])),
  limit: z.coerce.number().int().min(1).max(SEARCH_MAX_RESULTS).default(SEARCH_MAX_RESULTS),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

export interface SearchResult {
  type: SearchType;
  id: number;
  /** The record's own name or description (as the user wrote it). */
  title: string;
  /** A second line: a category, a wallet, a bank, a counterparty. */
  subtitle: string | null;
  amount: string | null;
  /** The amount's currency (null: the account's). */
  currency: string | null;
  /** The record's date (a transaction's day, a certificate's maturity…). */
  date: string | null;
  /** Where the record opens in the app. */
  url: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

const ARABIC_FOLD: [RegExp, string][] = [
  [/[ً-ْٰـ]/g, ''], // diacritics, superscript alef, tatweel
  [/[أإآٱ]/g, 'ا'],
  [/ى/g, 'ي'],
  [/ة/g, 'ه'],
  [/ؤ/g, 'و'],
  [/ئ/g, 'ي'],
];

/** The form both the query and the records are compared in (lower case, Arabic letters folded). */
export function foldSearchText(text: string): string {
  let s = text.toLowerCase();
  for (const [re, to] of ARABIC_FOLD) s = s.replace(re, to);
  return s.replace(/\s+/g, ' ').trim();
}
