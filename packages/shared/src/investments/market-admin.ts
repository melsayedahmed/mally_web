/**
 * Administration of the stock-exchange reference data: exchanges, the
 * security catalogue and the market-data sync settings. Global reference
 * data only — nothing here reads or changes a user's portfolio, holding or
 * transaction. Provider credentials never appear in these types.
 */
import { z } from 'zod';
import { optionalText, requiredText } from '../validation/primitives';
import type { MarketDataState } from './schemas';
import { t } from '../i18n';

export const WEEKDAY_LABELS = [t('الأحد'), t('الاثنين'), t('الثلاثاء'), t('الأربعاء'), t('الخميس'), t('الجمعة'), t('السبت')] as const;

const code = (re: RegExp, message: string) =>
  z
    .string({ error: message })
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => re.test(v), { error: message });
const optionalUpper = (re: RegExp, message: string) =>
  z
    .union([z.string(), z.null()])
    .optional()
    .transform((v) => (v ?? '').trim().toUpperCase())
    .refine((v) => v === '' || re.test(v), { error: message })
    .transform((v) => (v === '' ? null : v));
const time = z
  .union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: t('الوقت بصيغة HH:MM') }), z.literal(''), z.null()])
  .optional()
  .transform((v) => (v ? v : null));

/** An exchange as the admin enters it. Trading days and hours stay empty unless entered (never assumed). */
export const marketExchangeSchema = z
  .object({
    code: code(/^[A-Z0-9]{2,10}$/, t('الكود من 2 إلى 10 حروف إنجليزية أو أرقام')),
    nameAr: requiredText(120),
    nameEn: optionalText(120),
    country: optionalUpper(/^[A-Z]{2}$/, t('رمز الدولة حرفان (مثل EG)')),
    currency: code(/^[A-Z]{3}$/, t('العملة 3 حروف (مثل EGP)')),
    timezone: optionalText(60).refine((v) => v === null || /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/.test(v), { error: t('المنطقة الزمنية بصيغة Africa/Cairo') }),
    tradingDays: z
      .array(z.number().int().min(0).max(6), { error: t('أيام غير صالحة') })
      .max(7)
      .default([])
      .transform((v) => [...new Set(v)].sort((a, b) => a - b)),
    sessionOpen: time,
    sessionClose: time,
    notes: optionalText(500),
  })
  .superRefine((v, ctx) => {
    if ((v.sessionOpen === null) !== (v.sessionClose === null)) ctx.addIssue({ code: 'custom', path: ['sessionClose'], message: t('أدخل وقتي الفتح والإغلاق معاً أو اتركهما فارغين') });
    if (v.sessionOpen && v.sessionClose && v.sessionOpen >= v.sessionClose) ctx.addIssue({ code: 'custom', path: ['sessionClose'], message: t('الإغلاق بعد الفتح') });
  });
export type MarketExchangeInput = z.output<typeof marketExchangeSchema>;

/** A security entered by an admin (provider "manual"). Provider-listed ones keep their symbol and exchange. */
export const marketSecuritySchema = z.object({
  exchange: code(/^[A-Z0-9]{2,10}$/, t('اختر البورصة')),
  symbol: code(/^[A-Z0-9.]{1,20}$/, t('الرمز من حروف إنجليزية وأرقام فقط (حتى 20)')),
  nameAr: optionalText(200),
  nameEn: optionalText(200),
  isin: optionalUpper(/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/, t('رمز ISIN من 12 خانة (مثل EGS60121C018)')),
  currency: code(/^[A-Z]{3}$/, t('العملة 3 حروف (مثل EGP)')),
}).superRefine((v, ctx) => {
  if (!v.nameAr && !v.nameEn) ctx.addIssue({ code: 'custom', path: ['nameAr'], message: t('أدخل الاسم بالعربية أو بالإنجليزية') });
});
export type MarketSecurityInput = z.output<typeof marketSecuritySchema>;

export const marketStatusChangeSchema = z.object({ status: z.enum(['active', 'archived'], { error: t('قيمة غير صالحة') }) });

export const marketSettingsSchema = z.object({
  /** The daily job refreshes provider data (only while a licensed provider is active). */
  autoRefresh: z.boolean({ error: t('قيمة غير صالحة') }),
  /** How often the provider's symbol list is re-read. */
  symbolsRefreshDays: z.coerce.number({ error: t('عدد أيام بين 1 و90') }).int({ error: t('عدد أيام صحيح') }).min(1, { error: t('عدد أيام بين 1 و90') }).max(90, { error: t('عدد أيام بين 1 و90') }),
});
export type MarketSettingsInput = z.output<typeof marketSettingsSchema>;

export const MARKET_SECURITY_SORTS = ['symbol', 'name', 'updated'] as const;
export const marketSecuritiesQuerySchema = z.object({
  search: z.string().trim().max(60, { error: t('نص البحث طويل') }).optional(),
  exchange: z.string().trim().max(10).optional(),
  status: z.enum(['active', 'archived']).optional(),
  source: z.enum(['provider', 'manual']).optional(),
  missingArabic: z.enum(['true', 'false']).optional(),
  sort: z.enum(MARKET_SECURITY_SORTS).default('symbol'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(5).max(100).default(25),
});
export type MarketSecuritiesQuery = z.output<typeof marketSecuritiesQuerySchema>;

// ---------------------------------------------------------------- API types

export interface MarketExchange {
  code: string;
  nameAr: string;
  nameEn: string | null;
  country: string | null;
  currency: string;
  timezone: string | null;
  tradingDays: number[];
  sessionOpen: string | null;
  sessionClose: string | null;
  status: 'active' | 'archived';
  notes: string | null;
  /** Securities listed on it (counts only). */
  securities: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminMarketSecurity {
  id: number;
  exchange: string;
  symbol: string;
  nameAr: string | null;
  nameEn: string | null;
  isin: string | null;
  currency: string;
  /** "manual" = entered by an admin; otherwise the provider id. */
  provider: string;
  active: boolean;
  adminArchived: boolean;
  verifiedAt: string;
  adminEditedAt: string | null;
  /** Holdings across all accounts pointing at it — a count only, never who. */
  inUse: number;
  latestQuoteDate: string | null;
}

export interface MarketRun {
  id: number;
  provider: string;
  kind: string;
  status: 'ok' | 'partial' | 'failed';
  detail: string | null;
  counts: Record<string, number>;
  startedAt: string;
  finishedAt: string;
}

export interface MarketSettings {
  autoRefresh: boolean;
  symbolsRefreshDays: number;
  updatedAt: string;
}

export interface AdminMarketOverview {
  provider: {
    state: MarketDataState;
    id: string | null;
    name: string | null;
    /** As the provider declares it: real_time, delayed or end_of_day. */
    dataType: string | null;
    newsState: MarketDataState;
    benchmarks: number;
    /** A manual sync can run now (a licensed provider is active). */
    canSync: boolean;
  };
  exchanges: { total: number; active: number };
  securities: { total: number; active: number; archived: number; provider: number; manual: number; missingArabic: number };
  /** Aggregates over all accounts' holdings — counts only. */
  pricing: { providerPricedSecurities: number; withoutQuote: number; stale: number; staleAfterDays: number; latestQuoteDate: string | null };
  lastSuccess: Record<string, string | null>;
  recentFailures: MarketRun[];
  settings: MarketSettings;
  /** How accounts use the stock market — counts over all accounts, never who or how much. */
  activity: AdminStockActivity;
}

export interface AdminStockActivity {
  /** Accounts with at least one active portfolio. */
  users: number;
  portfolios: { active: number; archived: number; linkedToWallets: number };
  clouds: { active: number };
  offerings: { calendarPublished: number; calendarArchived: number; followedCopies: number; userEntered: number; unverified: number };
  applications: { draft: number; submitted: number; completed: number; rejected: number; cancelled: number; awaitingResult: number; refundsPending: number };
  rightsPositions: number;
  /** Stock-market rewards in the global points ledger. */
  points: { users: number; awards: number; points: number; last30Days: number };
}

export interface AdminMarketSecurityPage {
  items: AdminMarketSecurity[];
  total: number;
  page: number;
  pageSize: number;
}
