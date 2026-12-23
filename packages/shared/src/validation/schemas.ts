/**
 * Input schemas for every financial mutation. The API validates every request
 * body with these before it reaches a service.
 */
import { z } from 'zod';
import { FinancialRuleError } from '../errors';
import { associationScheduleProblem, collectionTurnsProblem, monthDaysProblem, halfTurnsProblem, resolveAssociationAmounts, storedHalfTurns } from '../engine/association';
import { floatingRate } from '../engine/certificate';
import { DEBT_TYPES, LOAN_FEES_TIMINGS, LOAN_FREQUENCIES, LOAN_INTEREST_METHODS, LOAN_RATE_BASES, MAX_LOAN_INSTALLMENTS } from '../engine/installment-loan';
import { exactDecimal, isValidCalculatorAmount } from '../engine/gold';
import { type WalletTransferFeeFields, transferFeeRuleProblem, walletTransferFeeRule } from '../engine/transfer-fee';
import { WALLET_SORT_MODES } from '../engine/wallet';
import { tagIdsQuery } from '../transaction-tags';
import { CONVERSION_RATE_SIDES, parsePairRates } from '../currency/fx';
import { FinanceDecimal, Money } from '../money';
import {
  ASSOCIATION_FREQUENCIES,
  CATEGORY_KINDS,
  CERTIFICATE_RATE_TYPES,
  CERTIFICATE_RECEIPT_METHODS,
  MASTER_STATUSES,
  DEFAULT_PURITY,
  GOLD_KARATS,
  METALS,
  type Metal,
  type MetalPurity,
  SILVER_FINENESS,
  isPurityOf,
  INCOME_SOURCE_TYPES,
  PAYOUT_FREQUENCIES,
  TRANSFER_FEE_METHODS,
  TRANSFER_FEE_PAYERS,
  TRANSFER_FEE_UNIT_ROUNDINGS,
  WALLET_TYPES,
} from '../enums';
import {
  MSG,
  currencyCode,
  entityId,
  grams,
  hexColor,
  isoDate,
  month,
  nonNegativeMoney,
  optionalEntityId,
  optionalIsoDate,
  optionalText,
  positiveMoney,
  ratePercent,
  rateValue,
  requiredText,
  signedMoney,
  year,
  foreignPaymentSchema,
} from './primitives';
import { t as tl } from '../i18n';

const choice = <T extends readonly [string, ...string[]]>(values: T) =>
  z.enum(values, { error: (i) => (i.input === undefined ? MSG.required : MSG.invalid) });

// ---------------------------------------------------------------- query params

export const periodQuerySchema = z.object({ year, month });
export type PeriodQuery = z.infer<typeof periodQuerySchema>;

export const yearQuerySchema = z.object({ year });


export const idParamSchema = z.object({ id: z.coerce.number().int().positive({ error: MSG.id }) });

// ---------------------------------------------------------------- settings

export const settingsUpdateSchema = z.object({
  /** The timezone is system configuration (APP_TIMEZONE), not a user setting. */
  timezone: z.undefined({ error: tl('المنطقة الزمنية تُضبط مركزياً من إعدادات النظام (APP_TIMEZONE) ولا يمكن تغييرها من هنا') }).optional(),
  numberingSystem: z.enum(['latn', 'arab']).optional(),
  paydayDay: z.number().int().min(1).max(31).nullable().optional(),
  /** The account's ledger currency (ISO 4217); the API decides whether it may change. */
  currencyCode: z.string().regex(/^[A-Z]{3}$/, { error: tl('رمز عملة غير صالح') }).optional(),
  language: z.enum(['ar', 'en']).optional(),
});
export type SettingsUpdateInput = z.infer<typeof settingsUpdateSchema>;

/**
 * Save how the wallets page sorts; with `ids`, also save the custom order
 * (only with the custom mode). Wallets left out keep following in their
 * current order.
 */
export const walletOrderSchema = z
  .object({
    mode: z.enum(WALLET_SORT_MODES),
    ids: z.array(z.number().int().positive()).max(1000).optional(),
  })
  .strict()
  .refine((v) => !v.ids || new Set(v.ids).size === v.ids.length, { error: tl('كل محفظة تظهر مرة واحدة في الترتيب'), path: ['ids'] })
  .refine((v) => !v.ids || v.mode === 'custom', { error: tl('الترتيب المخصص يُحفظ مع وضع «الترتيب المخصص»'), path: ['mode'] });
export type WalletOrderInput = z.infer<typeof walletOrderSchema>;


// ---------------------------------------------------------------- exchange rates

/**
 * A saved rate (Settings → Exchange rates): one pair (1 BASE = rate QUOTE),
 * effective from a date. Every save is kept (the history); a transfer keeps
 * the rate it applied, so editing or adding a rate never changes one.
 */
export const exchangeRateCreateSchema = z
  .object({
    baseCurrency: currencyCode,
    quoteCurrency: currencyCode,
    effectiveDate: isoDate,
    /** The bank's buying rate for 1 BASE (you sell BASE). */
    buyRate: rateValue,
    /** The bank's selling rate for 1 BASE (you buy BASE). */
    sellRate: rateValue,
    /** Optional reference / mid-market rate. */
    midRate: z
      .union([rateValue, z.literal(''), z.null()])
      .optional()
      .transform((v) => (v === '' || v === undefined ? null : v)),
    notes: optionalText(300),
  })
  .refine((r) => r.baseCurrency !== r.quoteCurrency, { error: tl('اختر عملتين مختلفتين'), path: ['quoteCurrency'] })
  .refine((r) => new FinanceDecimal(r.buyRate).lte(r.sellRate), { error: tl('سعر البيع لا يقل عن سعر الشراء'), path: ['sellRate'] });
export type ExchangeRateCreate = z.infer<typeof exchangeRateCreateSchema>;

/** Correcting a saved rate: its pair stays; transfers that used it keep the rate they recorded. */
export const exchangeRateUpdateSchema = z
  .object({
    effectiveDate: isoDate.optional(),
    buyRate: rateValue.optional(),
    sellRate: rateValue.optional(),
    midRate: z.union([rateValue, z.literal(''), z.null()]).optional().transform((v) => (v === '' ? null : v)),
    notes: optionalText(300).optional(),
  })
  .refine((r) => !r.buyRate || !r.sellRate || new FinanceDecimal(r.buyRate).lte(r.sellRate), { error: tl('سعر البيع لا يقل عن سعر الشراء'), path: ['sellRate'] });
export type ExchangeRateUpdate = z.infer<typeof exchangeRateUpdateSchema>;

/** A conversion fee percentage: 0 (none) up to, but not including, 100, with up to 4 decimals. */
const conversionFeePercent = z
  .union([z.string(), z.number(), z.null()])
  .optional()
  .transform((v) => (v === null || v === undefined || String(v).trim() === '' ? '0' : String(v).trim()))
  .refine((v) => /^\d{1,2}(\.\d{1,4})?$/.test(v), { error: tl('نسبة الرسوم يجب أن تكون من 0 إلى أقل من 100 بحد أقصى 4 منازل عشرية') })
  .transform((v) => new FinanceDecimal(v).toFixed());
const optionalRate = z.union([rateValue, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === undefined ? null : v));

/**
 * A wallet's (or card's) own conversion settings for one pair (1 BASE =
 * rate QUOTE, written the market's way): its buying and selling rates (both
 * or neither — without them the saved rates apply), and its fee: a
 * percentage of the amount on its side plus an optional fixed fee in its
 * currency. A transfer keeps what it applied, so changing these never
 * changes one.
 */
export const conversionSettingInputSchema = z
  .object({
    baseCurrency: currencyCode,
    quoteCurrency: currencyCode,
    /** The bank's buying rate for 1 BASE (you sell BASE). */
    buyRate: optionalRate,
    /** The bank's selling rate for 1 BASE (you buy BASE). */
    sellRate: optionalRate,
    feePercent: conversionFeePercent,
    /** In the wallet's currency. */
    feeFixed: z.union([nonNegativeMoney, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === null || v === undefined ? '0.00' : v)),
  })
  .refine((r) => r.baseCurrency !== r.quoteCurrency, { error: tl('اختر عملتين مختلفتين'), path: ['quoteCurrency'] })
  .refine((r) => (r.buyRate === null) === (r.sellRate === null), { error: tl('أدخل سعري الشراء والبيع معاً، أو اتركهما فارغين لاستخدام أسعار الصرف المحفوظة'), path: ['sellRate'] })
  .refine((r) => r.buyRate === null || r.sellRate === null || new FinanceDecimal(r.buyRate).lte(r.sellRate), { error: tl('سعر البيع لا يقل عن سعر الشراء'), path: ['sellRate'] });
export type ConversionSettingInput = z.infer<typeof conversionSettingInputSchema>;

/** Replace a wallet's conversion settings (one entry per pair; a pair with no rates and no fee is removed). */
export const conversionSettingsSchema = z
  .object({ settings: z.array(conversionSettingInputSchema).max(20) })
  .strict()
  .refine((v) => new Set(v.settings.map((s) => `${s.baseCurrency}/${s.quoteCurrency}`)).size === v.settings.length, { error: tl('كل زوج عملات يظهر مرة واحدة'), path: ['settings'] });
export type ConversionSettingsInput = z.infer<typeof conversionSettingsSchema>;

/**
 * Which currency a report shows (CurrencyView): `currency` alone — that
 * currency's own amounts (default: the account's); with `rates` — every
 * currency consolidated into `currency` at those rates ("USD/EGP:48.75"),
 * which the user picked explicitly.
 */
export const currencyViewQuerySchema = z
  .object({
    currency: currencyCode.optional(),
    rates: z
      .string()
      .trim()
      .max(400)
      .optional()
      .transform((v, ctx) => {
        if (!v) return undefined;
        try {
          return parsePairRates(v);
        } catch {
          ctx.addIssue({ code: 'custom', message: tl('سعر صرف غير صالح للعرض الموحد') });
          return z.NEVER;
        }
      }),
  });
export type CurrencyViewQuery = z.infer<typeof currencyViewQuerySchema>;

// ---------------------------------------------------------------- master data

/*
 * PATCH schemas are written out explicitly: every field is `.optional()` with
 * no defaults, so an omitted field stays undefined and is never overwritten.
 * (Deriving them with `.partial()` would re-apply create-time defaults, and
 * `optionalText()` alone would turn an omitted field into null.)
 */

export const masterStatus = choice(MASTER_STATUSES);

/** List filter: one status, `current` (= not archived) or `all`. */
export const masterListQuerySchema = z.object({
  status: z.enum([...MASTER_STATUSES, 'current', 'all']).default('all'),
});
export type MasterListQuery = z.infer<typeof masterListQuerySchema>;

/** Optional budget / expected amount: null or empty means "none". */
const optionalAmount = z
  .union([nonNegativeMoney, z.literal(''), z.null()])
  .optional()
  .transform((v) => (v === '' || v === undefined ? null : v));

export const categoryCreateSchema = z.object({
  name: requiredText(60),
  monthlyBudget: optionalAmount,
  kind: choice(CATEGORY_KINDS).default('essential'),
  color: hexColor.default('#64748b'),
  icon: optionalText(40),
  sortOrder: z.number().int().min(0).default(100),
  status: masterStatus.default('active'),
});
export type CategoryCreateInput = z.input<typeof categoryCreateSchema>;
export type CategoryCreate = z.infer<typeof categoryCreateSchema>;

export const categoryUpdateSchema = z.object({
  name: requiredText(60).optional(),
  monthlyBudget: z.union([nonNegativeMoney, z.literal('').transform(() => null), z.null()]).optional(),
  kind: choice(CATEGORY_KINDS).optional(),
  color: hexColor.optional(),
  icon: optionalText(40).optional(),
  sortOrder: z.number().int().min(0).optional(),
  status: masterStatus.optional(),
});
export type CategoryUpdateInput = z.input<typeof categoryUpdateSchema>;
export type CategoryUpdate = z.infer<typeof categoryUpdateSchema>;

/** A subcategory of an expense category: its name and an optional monthly budget of its own. */
export const subcategoryCreateSchema = z.object({
  name: requiredText(60),
  monthlyBudget: optionalAmount,
  sortOrder: z.number().int().min(0).optional(),
});
export type SubcategoryCreate = z.infer<typeof subcategoryCreateSchema>;

export const subcategoryUpdateSchema = z.object({
  name: requiredText(60).optional(),
  monthlyBudget: z.union([nonNegativeMoney, z.literal('').transform(() => null), z.null()]).optional(),
  sortOrder: z.number().int().min(0).optional(),
});
export type SubcategoryUpdate = z.infer<typeof subcategoryUpdateSchema>;

export const OPENING_BALANCE_MSG = tl('الرصيد الافتتاحي لا يمكن أن يكون سالباً إلا لبطاقات الائتمان');
export const OPENING_BALANCE_TYPE_MSG = tl('لا يمكن تغيير نوع محفظة رصيدها الافتتاحي سالب — اجعل الرصيد الافتتاحي صفراً أو أكثر أولاً');

/** Why an opening balance is refused: below zero on a wallet that may not be, or a type change that would leave it so. */
export type OpeningBalanceProblem = 'negative' | 'type_change';

/**
 * The opening-balance rule. Only a credit card's ledger — a wallet linked to a credit card record (`isCreditCard`),
 * never decided by its type — may start below zero: what is owed on the card. A wallet kept from before this rule
 * with a negative opening balance (type "card" without a credit card) keeps it exactly as it is: its other fields
 * may change, its opening balance may become zero or more but never another negative value, and while it stays
 * negative its type stays "card" (the database allows a negative opening balance only for that type).
 * `previous`: the stored wallet when editing (absent when creating).
 */
export function openingBalanceProblem(i: {
  openingBalance: string;
  type: string;
  isCreditCard: boolean;
  previous?: { openingBalance: string } | null;
}): OpeningBalanceProblem | null {
  if (i.isCreditCard || !Money.isValid(i.openingBalance) || !Money.of(i.openingBalance).isNegative()) return null;
  const unchanged = i.previous !== null && i.previous !== undefined && Money.isValid(i.previous.openingBalance) && Money.of(i.previous.openingBalance).eq(i.openingBalance);
  if (unchanged) return i.type === 'card' ? null : 'type_change';
  return 'negative';
}

export const openingBalanceMessage = (problem: OpeningBalanceProblem): string => (problem === 'type_change' ? OPENING_BALANCE_TYPE_MSG : OPENING_BALANCE_MSG);

/**
 * A wallet's transfer-fee settings ("رسوم التحويل"). Disabled, the wallet's
 * transfers carry no fee; the other values are kept for when it is enabled.
 */
const positiveAmount = z.union([positiveMoney, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === undefined ? null : v));
const feePercent = z.union([ratePercent, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === undefined ? null : v));
export const transferFeeFields = {
  transferFeeEnabled: z.boolean({ error: MSG.invalid }),
  transferFeeMethod: z.union([choice(TRANSFER_FEE_METHODS), z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === undefined ? null : v)),
  /** The fee itself (fixed), or a base added to a percentage / per-unit fee. */
  transferFeeFixed: optionalAmount,
  transferFeePercent: feePercent,
  transferFeePerUnit: optionalAmount,
  transferFeeUnitAmount: positiveAmount,
  transferFeeUnitRounding: choice(TRANSFER_FEE_UNIT_ROUNDINGS),
  transferFeeMin: optionalAmount,
  transferFeeMax: optionalAmount,
  transferFeePayer: choice(TRANSFER_FEE_PAYERS),
};
/** Patch variant: an omitted field stays as stored; '' or null clears it. */
const patchable = <T extends z.ZodType>(schema: T) =>
  z.union([schema, z.literal(''), z.null()]).optional().transform((v) => (v === '' ? null : v) as z.output<T> | null | undefined);

/** Same rule the service applies to the stored wallet merged with a patch. */
export function refineTransferFee(w: Partial<Record<keyof typeof transferFeeFields, unknown>>, ctx: z.RefinementCtx) {
  if (!w.transferFeeEnabled) return;
  const problem = transferFeeRuleProblem(walletTransferFeeRule(w as unknown as WalletTransferFeeFields));
  if (problem) ctx.addIssue({ code: 'custom', message: problem.message, path: [problem.field] });
}

export const walletCreateSchema = z
  .object({
    name: requiredText(60),
    type: choice(WALLET_TYPES),
    openingBalance: signedMoney.default('0.00'),
    openingDate: isoDate,
    color: hexColor.default('#0f766e'),
    status: masterStatus.default('active'),
    notes: optionalText(),
    /** Holds savings: money added to it counts toward savings challenges. */
    isSavings: z.boolean().default(false),
    /**
     * The currency the wallet keeps its amounts in (ISO 4217). Omitted = the
     * account's currency; the API allows the account's currency and the
     * supported ones (SUPPORTED_CURRENCIES).
     */
    currency: currencyCode.optional(),
    ...transferFeeFields,
    transferFeeEnabled: transferFeeFields.transferFeeEnabled.default(false),
    transferFeeUnitRounding: transferFeeFields.transferFeeUnitRounding.default('proportional'),
    transferFeePayer: transferFeeFields.transferFeePayer.default('source'),
  })
  // A new wallet never starts below zero: a credit card is added from the cards page (its own ledger is made there).
  .refine((w) => openingBalanceProblem({ openingBalance: w.openingBalance, type: w.type, isCreditCard: false }) === null, { error: OPENING_BALANCE_MSG, path: ['openingBalance'] })
  .superRefine(refineTransferFee);
export type WalletCreateInput = z.input<typeof walletCreateSchema>;
export type WalletCreate = z.infer<typeof walletCreateSchema>;

/** The fee fields of a patch (a wallet's or a payment method's): an omitted field stays as stored; '' or null clears it. */
export const transferFeePatchFields = {
  transferFeeEnabled: transferFeeFields.transferFeeEnabled.optional(),
  transferFeeMethod: patchable(choice(TRANSFER_FEE_METHODS)),
  transferFeeFixed: patchable(nonNegativeMoney),
  transferFeePercent: patchable(ratePercent),
  transferFeePerUnit: patchable(nonNegativeMoney),
  transferFeeUnitAmount: patchable(positiveMoney),
  transferFeeUnitRounding: transferFeeFields.transferFeeUnitRounding.optional(),
  transferFeeMin: patchable(nonNegativeMoney),
  transferFeeMax: patchable(nonNegativeMoney),
  transferFeePayer: transferFeeFields.transferFeePayer.optional(),
};

export const walletUpdateSchema = z
  .object({
    name: requiredText(60).optional(),
    type: choice(WALLET_TYPES).optional(),
    openingBalance: signedMoney.optional(),
    openingDate: isoDate.optional(),
    color: hexColor.optional(),
    status: masterStatus.optional(),
    notes: optionalText().optional(),
    isSavings: z.boolean().optional(),
    /** Only while the wallet has no record at all: otherwise its amounts would change meaning (the API refuses). */
    currency: currencyCode.optional(),
    transferFeeEnabled: transferFeeFields.transferFeeEnabled.optional(),
    transferFeeMethod: patchable(choice(TRANSFER_FEE_METHODS)),
    transferFeeFixed: patchable(nonNegativeMoney),
    transferFeePercent: patchable(ratePercent),
    transferFeePerUnit: patchable(nonNegativeMoney),
    transferFeeUnitAmount: patchable(positiveMoney),
    transferFeeUnitRounding: transferFeeFields.transferFeeUnitRounding.optional(),
    transferFeeMin: patchable(nonNegativeMoney),
    transferFeeMax: patchable(nonNegativeMoney),
    transferFeePayer: transferFeeFields.transferFeePayer.optional(),
  })
  // What is known from the patch alone (only type "card" may hold a negative opening balance); the service checks the
  // full rule (openingBalanceProblem) against the stored wallet and its credit card link.
  .refine((w) => !w.openingBalance || !w.type || w.type === 'card' || !Money.isValid(w.openingBalance) || !Money.of(w.openingBalance).isNegative(), {
    error: OPENING_BALANCE_MSG,
    path: ['openingBalance'],
  });
export type WalletUpdateInput = z.input<typeof walletUpdateSchema>;
export type WalletUpdate = z.infer<typeof walletUpdateSchema>;

export const incomeSourceCreateSchema = z.object({
  name: requiredText(60),
  type: choice(INCOME_SOURCE_TYPES).default('other'),
  expectedMonthlyAmount: optionalAmount,
  status: masterStatus.default('active'),
  notes: optionalText(),
});
export type IncomeSourceCreateInput = z.input<typeof incomeSourceCreateSchema>;
export type IncomeSourceCreate = z.infer<typeof incomeSourceCreateSchema>;

export const incomeSourceUpdateSchema = z.object({
  name: requiredText(60).optional(),
  type: choice(INCOME_SOURCE_TYPES).optional(),
  expectedMonthlyAmount: z.union([nonNegativeMoney, z.literal('').transform(() => null), z.null()]).optional(),
  status: masterStatus.optional(),
  notes: optionalText().optional(),
});
export type IncomeSourceUpdateInput = z.input<typeof incomeSourceUpdateSchema>;
export type IncomeSourceUpdate = z.infer<typeof incomeSourceUpdateSchema>;

// ---------------------------------------------------------------- transactions

/**
 * The payment instrument a record was made with (P1·S5): a debit card, InstaPay, a banking app… of the record's own
 * wallet. It only says how the money was reached: the wallet's balance and every figure are the same with or without
 * it. null (or omitted on create) = none; on an edit, omitted keeps it and null removes it.
 */
const instrumentRef = entityId.nullable().optional();


export const incomeCreateSchema = z.object({
  date: isoDate,
  amount: positiveMoney,
  walletId: entityId,
  incomeSourceId: entityId,
  description: optionalText(200),
  notes: optionalText(),
  instrumentId: instrumentRef,
  /** One per income the user confirms: a retried request returns the same income. */
  requestId: z.uuid({ error: MSG.invalid }).optional(),
});
export type IncomeCreate = z.infer<typeof incomeCreateSchema>;

export const expenseCreateSchema = z.object({
  date: isoDate,
  amount: positiveMoney,
  walletId: entityId,
  categoryId: entityId,
  /** A subcategory of categoryId (optional; omitted or null: the category alone). */
  subcategoryId: entityId.nullable().optional(),
  description: optionalText(200),
  notes: optionalText(),
  instrumentId: instrumentRef,
  /** Paid in another currency (see foreignPaymentSchema); omitted or null: paid in the wallet's own currency. */
  foreign: foreignPaymentSchema.nullable().optional(),
  /**
   * Apply the wallet's fee to this expense ("تطبيق رسوم العملية"). Only when
   * asked for (omitted = no fee: imports, recurring, cards… are unchanged).
   * The fee itself is always worked out by the server.
   */
  applyFee: z.boolean({ error: MSG.invalid }).optional(),
  /** One per expense the user confirms: a retried request returns the same expense (and charges no second fee). */
  requestId: z.uuid({ error: MSG.invalid }).optional(),
});
export type ExpenseCreate = z.infer<typeof expenseCreateSchema>;

/**
 * One entry from the home-screen widget (a linked device): an expense or an
 * income, saved through the same services as the app's own form. requestId
 * is required — the device sends the same one on every retry of the entry.
 * Without a date it is today (the account's calendar day).
 */
const quickEntryBase = {
  amount: positiveMoney,
  walletId: entityId,
  date: isoDate.optional(),
  notes: optionalText(),
  requestId: z.uuid({ error: MSG.invalid }),
};
export const quickEntrySchema = z.discriminatedUnion(
  'kind',
  [
    z.object({ kind: z.literal('expense'), categoryId: entityId, applyFee: z.boolean({ error: MSG.invalid }).optional(), ...quickEntryBase }),
    z.object({ kind: z.literal('income'), incomeSourceId: entityId, ...quickEntryBase }),
  ],
  { error: MSG.invalid },
);
export type QuickEntry = z.infer<typeof quickEntrySchema>;

/** Edits: every field optional, omitted fields are left unchanged. */
export const incomeUpdateSchema = z.object({
  date: isoDate.optional(),
  amount: positiveMoney.optional(),
  walletId: entityId.optional(),
  incomeSourceId: entityId.optional(),
  description: optionalText(200).optional(),
  notes: optionalText().optional(),
  instrumentId: instrumentRef,
});
export type IncomeUpdate = z.infer<typeof incomeUpdateSchema>;

export const expenseUpdateSchema = z.object({
  date: isoDate.optional(),
  amount: positiveMoney.optional(),
  walletId: entityId.optional(),
  categoryId: entityId.optional(),
  /** A subcategory of the (new) category, or null to leave it in the category alone. Omitted: kept, unless the category changes. */
  subcategoryId: entityId.nullable().optional(),
  description: optionalText(200).optional(),
  notes: optionalText().optional(),
  instrumentId: instrumentRef,
  /**
   * Paid in another currency: given, the amount is worked out from it again; null: paid in the wallet's own
   * currency (the amount sent, or the one it had, stays). Omitted: kept — unless a new amount is sent, which
   * is then in the wallet's currency and drops it.
   */
  foreign: foreignPaymentSchema.nullable().optional(),
  /** Turn the wallet's fee on or off for this expense (on works it out with the wallet's current rule). */
  applyFee: z.boolean({ error: MSG.invalid }).optional(),
});
export type ExpenseUpdate = z.infer<typeof expenseUpdateSchema>;

// ---------------------------------------------------------------- transaction list filters

const optionalId = z.coerce.number().int().positive({ error: MSG.id }).optional();

/**
 * Shared date filter: month+year, year only, or an explicit from/to range
 * (which takes precedence). See resolveDateFilter().
 */
const dateFilterShape = {
  year: year.optional(),
  month: month.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
};

function refineDateFilter(v: { year?: number; month?: number; from?: string; to?: string }, ctx: z.RefinementCtx) {
  if (v.month !== undefined && v.year === undefined) {
    ctx.addIssue({ code: 'custom', message: tl('يجب تحديد السنة مع الشهر'), path: ['year'] });
  }
  if (v.from && v.to && v.from > v.to) {
    ctx.addIssue({ code: 'custom', message: tl('تاريخ البداية يجب أن يسبق تاريخ النهاية'), path: ['to'] });
  }
}

const pagingShape = {
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
};

export const INCOME_SORT_FIELDS = ['date', 'amount', 'wallet', 'source', 'createdAt'] as const;
export const EXPENSE_SORT_FIELDS = ['date', 'amount', 'wallet', 'category', 'createdAt'] as const;

export const incomeListQuerySchema = z
  .object({
    ...dateFilterShape,
    ...pagingShape,
    walletId: optionalId,
    /** Only records of wallets in this currency. */
    currency: currencyCode.optional(),
    incomeSourceId: optionalId,
    /** Only records made with this payment instrument. */
    instrumentId: optionalId,
    /** Only records carrying any of these tags ("3,7"). */
    tagIds: tagIdsQuery,
    sortBy: z.enum(INCOME_SORT_FIELDS).default('date'),
  })
  .superRefine(refineDateFilter);
export type IncomeListQuery = z.infer<typeof incomeListQuerySchema>;

export const expenseListQuerySchema = z
  .object({
    ...dateFilterShape,
    ...pagingShape,
    walletId: optionalId,
    /** Only records of wallets in this currency. */
    currency: currencyCode.optional(),
    categoryId: optionalId,
    /** Only records of this subcategory. */
    subcategoryId: optionalId,
    /** Only records made with this payment instrument. */
    instrumentId: optionalId,
    /** Only records carrying any of these tags ("3,7"). */
    tagIds: tagIdsQuery,
    sortBy: z.enum(EXPENSE_SORT_FIELDS).default('date'),
  })
  .superRefine(refineDateFilter);
export type ExpenseListQuery = z.infer<typeof expenseListQuerySchema>;

/**
 * A transfer between wallets of different currencies (a conversion). The
 * service requires the rate when the wallets' currencies differ and refuses
 * these fields when they are the same; same-currency transfers are exactly
 * as before.
 */
const conversionFields = {
  /** The rate applied, quoted for the wallets' pair: 1 BASE = rate QUOTE (USD/EGP 48.50). */
  exchangeRate: rateValue.optional(),
  /** Which rate it is: a side of a saved entry (exchangeRateId), or one typed for this transfer ('custom'). */
  rateSide: z.enum(CONVERSION_RATE_SIDES, { error: MSG.invalid }).optional(),
  /** The saved rate entry it was taken from (Settings → Exchange rates). */
  exchangeRateId: entityId.optional(),
  /** What reaches the destination, in its currency. Omitted = the amount converted at the rate (half-up, 2 decimals). */
  toAmount: positiveMoney.optional(),
  /** The wallet (one of the two) whose own rate it is (its conversion settings). */
  rateWalletId: entityId.optional(),
  /**
   * A fee entered for this conversion, in the source wallet's currency (an
   * expense of the source) — instead of the conversion fee of the settings.
   */
  conversionFee: nonNegativeMoney.optional(),
  /**
   * The fee the user reviewed ("0" when none), in the paying wallet's
   * currency: refused when the settings now give another one.
   */
  expectedFee: nonNegativeMoney.optional(),
};

export const transferCreateSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    fromWalletId: entityId,
    toWalletId: entityId,
    notes: optionalText(),
    /** The source's instrument (of the source wallet) and the destination's (of the destination wallet), each checked on its own. */
    fromInstrumentId: instrumentRef,
    toInstrumentId: instrumentRef,
    /** One per transfer the user confirms: a retried request returns the same transfer (and charges no second fee). */
    requestId: z.uuid({ error: MSG.invalid }).optional(),
    /**
     * Apply the source wallet's transfer fee to this operation ("تطبيق رسوم
     * التحويل"). Omitted = true; false skips the fee for this transfer only.
     * The fee itself is always worked out by the server.
     */
    applyFee: z.boolean({ error: MSG.invalid }).optional(),
    ...conversionFields,
  })
  .refine((t) => t.fromWalletId !== t.toWalletId, {
    error: tl('لا يمكن التحويل إلى نفس المحفظة'),
    path: ['toWalletId'],
  });
export type TransferCreate = z.infer<typeof transferCreateSchema>;

export const transferUpdateSchema = z
  .object({
    date: isoDate.optional(),
    amount: positiveMoney.optional(),
    fromWalletId: entityId.optional(),
    toWalletId: entityId.optional(),
    notes: optionalText().optional(),
    fromInstrumentId: instrumentRef,
    toInstrumentId: instrumentRef,
    /** Turn the fee on or off for this transfer (on works it out with the source wallet's current rule). */
    applyFee: z.boolean({ error: MSG.invalid }).optional(),
    ...conversionFields,
    /** null: the rate is no longer taken from a saved entry. */
    exchangeRateId: entityId.nullable().optional(),
    rateWalletId: entityId.nullable().optional(),
  })
  // Checked here when both are sent; the service checks the merged record otherwise.
  .refine((t) => t.fromWalletId === undefined || t.fromWalletId !== t.toWalletId, {
    error: tl('لا يمكن التحويل إلى نفس المحفظة'),
    path: ['toWalletId'],
  });
export type TransferUpdate = z.infer<typeof transferUpdateSchema>;

export const TRANSFER_SORT_FIELDS = ['date', 'amount', 'createdAt'] as const;

export const transferListQuerySchema = z
  .object({
    year: year.optional(),
    month: month.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    search: z.string().trim().max(100).optional(),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
    /** Either side of the transfer. */
    walletId: z.coerce.number().int().positive({ error: MSG.id }).optional(),
    /** Either side made with this payment instrument. */
    instrumentId: z.coerce.number().int().positive({ error: MSG.id }).optional(),
    /** Either side in this currency (a conversion appears under both of its currencies). */
    currency: currencyCode.optional(),
    sortBy: z.enum(TRANSFER_SORT_FIELDS).default('date'),
  })
  .superRefine((v, ctx) => {
    if (v.month !== undefined && v.year === undefined) ctx.addIssue({ code: 'custom', message: tl('يجب تحديد السنة مع الشهر'), path: ['year'] });
    if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: 'custom', message: tl('تاريخ البداية يجب أن يسبق تاريخ النهاية'), path: ['to'] });
  });
export type TransferListQuery = z.infer<typeof transferListQuerySchema>;

// ---------------------------------------------------------------- loans & debts

const dueAfterDate = <T extends { date: string; dueDate: string | null }>(v: T) => !v.dueDate || v.dueDate >= v.date;
const dueAfterMsg = { error: tl('تاريخ الاستحقاق لا يمكن أن يسبق تاريخ العملية'), path: ['dueDate'] };

/**
 * Whether recording the loan/debt moves money now: true (default, the
 * existing behaviour) pays the principal out of / into the chosen wallet;
 * false only tracks an amount whose money moved before — no wallet, no
 * wallet transaction. Repayments always move their wallet. Fixed at creation.
 */
const settlementCreateShape = {
  /** One submission: a retry with the same id returns the record already saved (never a second one). */
  requestId: z.uuid({ error: MSG.invalid }).optional(),
  date: isoDate,
  affectsWallet: z.boolean({ error: MSG.invalid }).default(true),
  walletId: optionalEntityId,
  principal: positiveMoney,
  dueDate: optionalIsoDate,
  notes: optionalText(),
};
// Reported together with the other missing fields (runs even when they fail).
const walletChosen = (v: { affectsWallet?: boolean; walletId?: number | null }) => v?.affectsWallet === false || !!v?.walletId;
const walletChosenMsg = { error: tl('اختر المحفظة'), path: ['walletId'], when: () => true };

export const loanCreateSchema = z
  .object({ ...settlementCreateShape, borrowerName: requiredText(80) })
  .refine(dueAfterDate, dueAfterMsg)
  .refine(walletChosen, walletChosenMsg)
  .transform((v) => ({ ...v, walletId: v.affectsWallet ? v.walletId : null }));
export type LoanCreate = z.infer<typeof loanCreateSchema>;

/** Empty / missing optional amount → null. */
const loanMoney = (money: typeof positiveMoney) => z.union([money, z.literal(''), z.null()]).optional().transform((v) => (v === '' || v === undefined ? null : v));
const loanCount = (min: number, max: number, message: string) =>
  z
    .union([z.coerce.number({ error: message }).int({ error: message }).min(min, { error: message }).max(max, { error: message }), z.literal(''), z.null()])
    .optional()
    .transform((v) => (v === '' || v === undefined ? null : v));
/** Percent, up to 4 decimals, 0–100 (0 is allowed: a rate written as 0%). */
const loanRate = z
  .union([z.string().trim(), z.number(), z.null()])
  .optional()
  .transform((v, ctx) => {
    if (v === '' || v === undefined || v === null) return null;
    const s = String(v);
    if (!/^\d{1,3}(\.\d{1,4})?$/.test(s) || Number(s) > 100) {
      ctx.addIssue({ code: 'custom', message: tl('النسبة بين 0 و 100 (حتى 4 أرقام عشرية)') });
      return z.NEVER;
    }
    return s;
  });

/**
 * An installment loan's contract terms (قرض بالتقسيط). Only the terms the
 * chosen method uses are kept; whether they are enough for a reliable
 * schedule is decided by the engine (buildLoanSchedule), which names the
 * missing term instead of assuming one.
 */
export const loanTermsSchema = z
  .object({
    firstDueDate: isoDate,
    frequency: choice(LOAN_FREQUENCIES),
    intervalDays: loanCount(1, 366, tl('عدد الأيام بين الأقساط من 1 إلى 366')),
    count: loanCount(1, MAX_LOAN_INSTALLMENTS, tl('عدد الأقساط من 1 إلى {0}', [MAX_LOAN_INSTALLMENTS])),
    installmentAmount: loanMoney(positiveMoney),
    interestMethod: choice(LOAN_INTEREST_METHODS).default('none'),
    rate: loanRate,
    rateBasis: choice(LOAN_RATE_BASES).nullish().transform((v) => v ?? null),
    interestAmount: loanMoney(nonNegativeMoney),
    fees: loanMoney(nonNegativeMoney),
    feesTiming: choice(LOAN_FEES_TIMINGS).default('first'),
    balloon: loanMoney(nonNegativeMoney),
    contractTotal: loanMoney(positiveMoney),
  })
  .transform((v) => {
    const rated = v.interestMethod === 'flat_rate' || v.interestMethod === 'reducing_balance';
    return {
      ...v,
      intervalDays: v.frequency === 'custom' ? v.intervalDays : null,
      // The count wins when both are written; the amount alone gives the count.
      installmentAmount: v.count === null ? v.installmentAmount : null,
      rate: rated ? v.rate : null,
      rateBasis: rated ? v.rateBasis : null,
      interestAmount: v.interestMethod === 'fixed_amount' ? v.interestAmount : null,
    };
  });
export type LoanTermsInput = z.input<typeof loanTermsSchema>;
export type LoanTermsData = z.infer<typeof loanTermsSchema>;

/**
 * A debt: simple (دين عادي — the existing behaviour, the default) or an
 * installment loan (قرض بالتقسيط) with its contract terms. For a loan, the
 * expected repayment date is its last installment's.
 */
export const debtCreateSchema = z
  .object({
    ...settlementCreateShape,
    lenderName: requiredText(80),
    debtType: choice(DEBT_TYPES).default('simple'),
    loan: loanTermsSchema.nullish(),
    repaymentWalletId: optionalEntityId,
  })
  .refine(dueAfterDate, dueAfterMsg)
  .refine(walletChosen, walletChosenMsg)
  .refine((v) => v.debtType === 'simple' || !!v.loan, { error: tl('اكتب شروط القرض: تاريخ أول قسط والدورية وعدد الأقساط أو قيمة القسط'), path: ['loan'] })
  .transform((v) => ({
    ...v,
    walletId: v.affectsWallet ? v.walletId : null,
    loan: v.debtType === 'installment' ? v.loan! : null,
    repaymentWalletId: v.debtType === 'installment' ? v.repaymentWalletId : null,
    dueDate: v.debtType === 'installment' ? null : v.dueDate,
  }));
export type DebtCreate = z.infer<typeof debtCreateSchema>;

/** The schedule a loan's terms give, before it is recorded (the form's preview). */
export const loanPreviewSchema = z.object({ principal: positiveMoney, date: isoDate, loan: loanTermsSchema });
export type LoanPreviewInput = z.infer<typeof loanPreviewSchema>;

/** Early settlement of an installment loan: everything still owed, or without the interest of installments not due yet. */
export const loanSettleSchema = z.object({
  date: isoDate,
  walletId: entityId,
  waiveFutureInterest: z.boolean({ error: MSG.invalid }).default(false),
  notes: optionalText(),
  requestId: z.uuid({ error: tl('قيمة غير صالحة') }).optional(),
});
export type LoanSettle = z.infer<typeof loanSettleSchema>;

/** An installment no payment touched: its date, interest and fees (its principal stays). */
export const loanInstallmentUpdateSchema = z
  .object({ dueDate: isoDate.optional(), interest: nonNegativeMoney.optional(), fees: nonNegativeMoney.optional() })
  .refine((v) => v.dueDate !== undefined || v.interest !== undefined || v.fees !== undefined, { error: tl('لا توجد تغييرات للحفظ') });
export type LoanInstallmentUpdate = z.infer<typeof loanInstallmentUpdateSchema>;

/** Loan repayment received or debt repayment made. */
export const repaymentCreateSchema = z.object({
  date: isoDate,
  amount: positiveMoney,
  walletId: entityId,
  notes: optionalText(),
  /** A retried request returns the payment already recorded (debts). */
  requestId: z.uuid({ error: tl('قيمة غير صالحة') }).optional(),
});
export type RepaymentCreate = z.infer<typeof repaymentCreateSchema>;

export const repaymentUpdateSchema = z.object({
  date: isoDate.optional(),
  amount: positiveMoney.optional(),
  walletId: entityId.optional(),
  notes: optionalText().optional(),
});
export type RepaymentUpdate = z.infer<typeof repaymentUpdateSchema>;

/** What a payment paid of one installment's principal, interest and fees (must add up to its amount). */
const paymentSplit = z
  .object({ principal: nonNegativeMoney, interest: nonNegativeMoney, fees: nonNegativeMoney })
  .optional();
const splitMatches = (v: { amount?: string; split?: { principal: string; interest: string; fees: string } }) =>
  !v.split || !v.amount || Money.of(v.split.principal).plus(v.split.interest).plus(v.split.fees).eq(v.amount);
const splitMsg = { error: tl('توزيع الدفعة (أصل + فائدة + رسوم) يجب أن يساوي المبلغ'), path: ['split'] };

/**
 * A debt payment. affectsWallet (default true, the existing behaviour) moves
 * the chosen wallet; false records a payment whose money moved outside the app
 * (e.g. installments paid before the loan was entered) — no wallet, no wallet
 * transaction. Installment loans: installmentId pays that installment (split:
 * its principal / interest / fees); without it the payment covers the oldest
 * installments first.
 */
export const debtRepaymentCreateSchema = z
  .object({
    date: isoDate,
    amount: positiveMoney,
    affectsWallet: z.boolean({ error: MSG.invalid }).default(true),
    walletId: optionalEntityId,
    notes: optionalText(),
    requestId: z.uuid({ error: tl('قيمة غير صالحة') }).optional(),
    installmentId: entityId.optional(),
    split: paymentSplit,
  })
  .refine(walletChosen, walletChosenMsg)
  .refine(splitMatches, splitMsg)
  .refine((v) => !v.split || v.installmentId !== undefined, { error: tl('اختر القسط الذي توزع عليه الدفعة'), path: ['installmentId'] })
  .transform((v) => ({ ...v, walletId: v.affectsWallet ? v.walletId : null }));
export type DebtRepaymentCreate = z.infer<typeof debtRepaymentCreateSchema>;

/**
 * Correcting a debt payment. walletImpact:
 * - 'apply' (default): the wallet follows the corrected payment — its one
 *   transaction is adjusted (or created once / removed, per affectsWallet).
 * - 'keep': only the payment and its installments change; the wallet
 *   transaction (if any) stays exactly as it is.
 */
export const debtRepaymentUpdateSchema = z
  .object({
    date: isoDate.optional(),
    amount: positiveMoney.optional(),
    walletId: optionalEntityId.optional(),
    notes: optionalText().optional(),
    walletImpact: z.enum(['apply', 'keep'], { error: MSG.invalid }).default('apply'),
    affectsWallet: z.boolean({ error: MSG.invalid }).optional(),
    installmentId: entityId.optional(),
    split: paymentSplit,
  })
  .refine(splitMatches, splitMsg)
  .refine((v) => v.walletImpact === 'apply' || (v.affectsWallet === undefined && v.walletId === undefined), {
    error: tl('مع «تعديل القسط فقط» لا تتغير المحفظة ولا أثرها'),
    path: ['walletImpact'],
  });
export type DebtRepaymentUpdate = z.infer<typeof debtRepaymentUpdateSchema>;

/** Installments paid before the loan was entered: each one up to `throughNumber` is recorded paid, without wallet impact. */
export const priorInstallmentsSchema = z.object({
  throughNumber: z.coerce.number({ error: MSG.invalid }).int({ error: MSG.invalid }).min(1, { error: MSG.invalid }).max(360, { error: MSG.invalid }),
  requestId: z.uuid({ error: tl('قيمة غير صالحة') }).optional(),
});
export type PriorInstallments = z.infer<typeof priorInstallmentsSchema>;

const settlementUpdateShape = {
  date: isoDate.optional(),
  walletId: entityId.optional(),
  principal: positiveMoney.optional(),
  dueDate: isoDate.nullable().optional(),
  notes: optionalText().optional(),
};
const dueAfterIfBoth = (v: { date?: string; dueDate?: string | null }) => !v.date || !v.dueDate || v.dueDate >= v.date;

export const loanUpdateSchema = z
  .object({ ...settlementUpdateShape, borrowerName: requiredText(80).optional() })
  .refine(dueAfterIfBoth, dueAfterMsg);
export type LoanUpdate = z.infer<typeof loanUpdateSchema>;

/** A loan's terms change only while nothing is paid yet (its schedule is rebuilt); the type never changes. */
export const debtUpdateSchema = z
  .object({ ...settlementUpdateShape, lenderName: requiredText(80).optional(), loan: loanTermsSchema.optional(), repaymentWalletId: optionalEntityId.optional() })
  .refine(dueAfterIfBoth, dueAfterMsg);
export type DebtUpdate = z.infer<typeof debtUpdateSchema>;

export const SETTLEMENT_SORT_FIELDS = ['date', 'principal', 'remaining', 'person', 'dueDate'] as const;

/** Loans / debts list: filter by YEAR/MONTH (or year, or range) of the loan/debt date. */
export const settlementListQuerySchema = z
  .object({
    year: year.optional(),
    month: month.optional(),
    from: isoDate.optional(),
    to: isoDate.optional(),
    status: z.enum(['open', 'settled']).optional(),
    /** Debts only: دين عادي / قرض بالتقسيط. */
    debtType: z.enum(DEBT_TYPES).optional(),
    walletId: z.coerce.number().int().positive({ error: MSG.id }).optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    sortBy: z.enum(SETTLEMENT_SORT_FIELDS).default('date'),
    sortDir: z.enum(['asc', 'desc']).default('desc'),
  })
  .superRefine((v, ctx) => {
    if (v.month !== undefined && v.year === undefined) ctx.addIssue({ code: 'custom', message: tl('يجب تحديد السنة مع الشهر'), path: ['year'] });
    if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: 'custom', message: tl('تاريخ البداية يجب أن يسبق تاريخ النهاية'), path: ['to'] });
  });
export type SettlementListQuery = z.infer<typeof settlementListQuerySchema>;

// ---------------------------------------------------------------- associations

const installmentsCount = z
  .number({ error: MSG.required })
  .int({ error: MSG.invalid })
  // Matches the database constraint (installments_count BETWEEN 2 AND 120): a جمعية has at least two turns.
  .min(2, { error: tl('عدد الأقساط يجب أن يكون 2 على الأقل') })
  .max(120, { error: tl('عدد الأقساط لا يتجاوز 120') });

const associationFrequency = z.enum(ASSOCIATION_FREQUENCIES, { error: tl('اختر نظام الجمعية: شهري أو مرتين شهريًا أو كل أسبوعين أو أسبوعي') });

/** A fixed payment day of the month for a twice-a-month association (31 = the month's last day in shorter months). */
const monthDayField = z
  .number({ error: tl('يوم الدفع يكون من 1 إلى 31') })
  .int({ error: tl('يوم الدفع يكون من 1 إلى 31') })
  .min(1, { error: tl('يوم الدفع يكون من 1 إلى 31') })
  .max(31, { error: tl('يوم الدفع يكون من 1 إلى 31') });

/** A twice-a-month schedule's days and start, reported on the field the user should change. */
function checkSchedule(a: { frequency?: string; startDate?: string; monthDay1?: number | null; monthDay2?: number | null }, ctx: z.RefinementCtx): void {
  if (a.frequency !== 'semimonthly') return;
  const days = monthDaysProblem(a.monthDay1, a.monthDay2);
  if (days) {
    const ok = (d: number | null | undefined) => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 31;
    // Missing or out of range → that day; same or reversed order → the second; first after 27 → the first.
    const field = !ok(a.monthDay1) ? 'monthDay1' : !ok(a.monthDay2) || a.monthDay1! >= a.monthDay2! ? 'monthDay2' : 'monthDay1';
    ctx.addIssue({ code: 'custom', message: days, path: [field] });
    return;
  }
  if (a.startDate === undefined) return;
  const problem = associationScheduleProblem({ startDate: a.startDate, frequency: 'semimonthly', monthDay1: a.monthDay1, monthDay2: a.monthDay2 });
  if (problem) ctx.addIssue({ code: 'custom', message: problem, path: ['startDate'] });
}

/**
 * «عدد الحصص»: whole or half shares — 0.5, 1, 1.5, 2 … Each whole share has
 * its own collection turn; a half share has a half turn (half the pot).
 */
const sharesField = z.union([z.number({ error: MSG.invalid }), z.string({ error: MSG.invalid })]).transform((v, ctx) => {
  const s = typeof v === 'number' ? String(v) : v.trim();
  if (!/^\d{1,3}(\.(5|50|0|00))?$/.test(s) || !(Number(s) > 0) || Number(s) > 120) {
    ctx.addIssue({ code: 'custom', message: tl('عدد الحصص يكون بالحصة أو نصف الحصة (مثل 0.5 أو 1 أو 1.5 أو 2)') });
    return z.NEVER;
  }
  return new FinanceDecimal(s).toString();
});

/** The period of each collection turn, in share order (share 1, share 2 …). */
const collectionTurnsField = z.array(z.number({ error: MSG.invalid }).int({ error: MSG.invalid }), { error: MSG.invalid }).max(120);

/**
 * How many of the member's turns are half turns («نص فرد»: half the installment, half the pot): 1 share as two
 * half turns = 2. null = the default split (one whole turn per share, a half turn for a half share).
 */
const halfTurnsField = z.number({ error: MSG.invalid }).int({ error: MSG.invalid }).min(0, { error: MSG.invalid }).max(240, { error: MSG.invalid });

/** Turns chosen (or the single legacy myTurnNumber), checked against the shares and periods. */
function checkTurns(
  a: { shares?: string; installmentsCount?: number; collectionTurns?: number[]; myTurnNumber?: number | null; halfTurns?: number | null },
  ctx: z.RefinementCtx,
): number[] | undefined {
  const periods = a.collectionTurns ?? (a.myTurnNumber === undefined ? undefined : a.myTurnNumber === null ? [] : [a.myTurnNumber]);
  if (a.halfTurns !== null && a.halfTurns !== undefined) {
    const split = halfTurnsProblem(a.shares ?? '1', a.halfTurns);
    if (split) {
      ctx.addIssue({ code: 'custom', message: split, path: ['halfTurns'] });
      return periods;
    }
  }
  if (periods === undefined || a.installmentsCount === undefined) return periods;
  const problem = collectionTurnsProblem(a.shares ?? '1', a.installmentsCount, periods, a.halfTurns);
  if (problem) ctx.addIssue({ code: 'custom', message: problem, path: [a.collectionTurns ? 'collectionTurns' : 'myTurnNumber'] });
  return periods;
}

/**
 * currentInstallment on create = installments already paid before tracking
 * started (no expense is recorded for those). Later payments made through the
 * app move it forward and are booked as expenses under "جمعيات".
 *
 * Amounts: shares × shareAmount (contribution per share per period) = the
 * installment the member pays each period. installmentAmount alone (one
 * share) is still accepted from older clients.
 */
export const associationCreateSchema = z
  .object({
    name: requiredText(80),
    frequency: associationFrequency.default('monthly'),
    /** Twice a month: the two fixed payment days (e.g. 1 and 15); ignored for other frequencies. */
    monthDay1: monthDayField.nullish(),
    monthDay2: monthDayField.nullish(),
    shares: sharesField.optional(),
    shareAmount: positiveMoney.optional(),
    installmentAmount: positiveMoney.optional(),
    installmentsCount,
    currentInstallment: z.number({ error: MSG.invalid }).int({ error: MSG.invalid }).min(0, { error: MSG.invalid }).default(0),
    startDate: isoDate,
    /** One period per turn (turn order: whole turns, then half turns); empty = not chosen yet. */
    collectionTurns: collectionTurnsField.optional(),
    halfTurns: halfTurnsField.nullish().transform((v) => v ?? null),
    /** Older clients: the single turn of a one-share member. */
    myTurnNumber: z.number({ error: MSG.invalid }).int().min(1, { error: MSG.invalid }).nullish().transform((v) => v ?? null),
    organizerName: optionalText(80),
    defaultWalletId: optionalEntityId,
    notes: optionalText(),
  })
  .superRefine((a, ctx) => {
    if (a.currentInstallment > a.installmentsCount) {
      ctx.addIssue({ code: 'custom', message: tl('رقم القسط الحالي لا يتجاوز عدد الأقساط'), path: ['currentInstallment'] });
    }
    checkTurns(a, ctx);
    checkSchedule(a, ctx);
  })
  // Reported together with the other missing fields (runs even when they fail).
  .refine((a) => a?.shareAmount !== undefined || a?.installmentAmount !== undefined, {
    message: tl('قيمة الفرد لكل فترة مطلوبة'),
    path: ['shareAmount'],
    when: () => true,
  })
  .transform((a, ctx) => {
    try {
      const collectionTurns = a.collectionTurns ?? (a.myTurnNumber === null ? [] : [a.myTurnNumber]);
      const twiceAMonth = a.frequency === 'semimonthly';
      const amounts = resolveAssociationAmounts(a);
      return {
        ...a,
        ...amounts,
        halfTurns: storedHalfTurns(amounts.shares, a.halfTurns),
        monthDay1: twiceAMonth ? (a.monthDay1 ?? null) : null,
        monthDay2: twiceAMonth ? (a.monthDay2 ?? null) : null,
        collectionTurns,
        myTurnNumber: collectionTurns[0] ?? null,
      };
    } catch (err) {
      if (!(err instanceof FinancialRuleError)) throw err;
      ctx.addIssue({ code: 'custom', message: err.message, path: [String(err.details?.field ?? 'shareAmount')] });
      return z.NEVER;
    }
  });
export type AssociationCreateInput = z.input<typeof associationCreateSchema>;
export type AssociationCreate = z.infer<typeof associationCreateSchema>;

export const associationUpdateSchema = z
  .object({
    name: requiredText(80).optional(),
    frequency: associationFrequency.optional(),
    monthDay1: monthDayField.nullable().optional(),
    monthDay2: monthDayField.nullable().optional(),
    shares: sharesField.optional(),
    shareAmount: positiveMoney.optional(),
    installmentAmount: positiveMoney.optional(),
    installmentsCount: installmentsCount.optional(),
    currentInstallment: z.number({ error: MSG.invalid }).int({ error: MSG.invalid }).min(0, { error: MSG.invalid }).optional(),
    startDate: isoDate.optional(),
    collectionTurns: collectionTurnsField.optional(),
    halfTurns: halfTurnsField.nullable().optional(),
    myTurnNumber: z.number({ error: MSG.invalid }).int().min(1, { error: MSG.invalid }).nullable().optional(),
    organizerName: optionalText(80).optional(),
    defaultWalletId: entityId.nullable().optional(),
    notes: optionalText().optional(),
  })
  .superRefine((a, ctx) => {
    if (a.installmentsCount !== undefined && a.currentInstallment !== undefined && a.currentInstallment > a.installmentsCount) {
      ctx.addIssue({ code: 'custom', message: tl('رقم القسط الحالي لا يتجاوز عدد الأقساط'), path: ['currentInstallment'] });
    }
    // Checked here when the request carries everything needed; the service checks against the stored values too.
    if (a.shares !== undefined) checkTurns(a, ctx);
    // The days alone are checked here; with the stored start date and frequency in the service.
    if (a.frequency === 'semimonthly' && (a.monthDay1 !== undefined || a.monthDay2 !== undefined)) checkSchedule({ ...a, startDate: undefined }, ctx);
  });
export type AssociationUpdate = z.infer<typeof associationUpdateSchema>;

/** Collect one turn: its amount is fixed (one share's pot, or half), so only date, wallet and notes. */
/** Collect a turn: all of what is left of it (the default) or part of it — never more. requestId makes a retry safe. */
export const associationTurnCollectSchema = z.object({
  date: isoDate,
  walletId: entityId,
  amount: positiveMoney.optional(),
  notes: optionalText(),
  requestId: z.uuid({ error: MSG.invalid }).optional(),
});
export type AssociationTurnCollect = z.infer<typeof associationTurnCollectSchema>;

/** Pay the next installment. The amount defaults to (and must equal) the agreed installment. */
export const associationPaymentCreateSchema = z.object({
  /** One submission: a retry with the same id returns the association as it is (no second payment). */
  requestId: z.uuid({ error: MSG.invalid }).optional(),
  date: isoDate,
  walletId: entityId,
  amount: positiveMoney.optional(),
  notes: optionalText(),
  /**
   * "تطبيق رسوم العملية": the paying wallet's fee rule (InstaPay, a wallet's transfer fee…) applies on top of the
   * installment — default on. Only the choice is sent: the fee and the total are always worked out by the server.
   */
  applyFee: z.boolean().optional(),
  /** How it was paid (InstaPay, a card… of the paying wallet): its own fee applies in place of the wallet's when it has one. */
  instrumentId: instrumentRef,
});
export type AssociationPaymentCreate = z.infer<typeof associationPaymentCreateSchema>;

/** استلام الجمعية: the pot collected into a wallet. Not income — it returns contributions already booked as expenses. */
export const associationPayoutCreateSchema = z.object({
  date: isoDate,
  amount: positiveMoney,
  walletId: entityId,
  notes: optionalText(),
  requestId: z.uuid({ error: MSG.invalid }).optional(),
});
export type AssociationPayoutCreate = z.infer<typeof associationPayoutCreateSchema>;

export const associationPaymentUpdateSchema = z.object({
  date: isoDate.optional(),
  walletId: entityId.optional(),
  notes: optionalText().optional(),
  /** Changing it (or the wallet, or the payment method) works the fee out again with the current rule. */
  applyFee: z.boolean().optional(),
  /** Omitted keeps it, null removes it. */
  instrumentId: instrumentRef,
});
export type AssociationPaymentUpdate = z.infer<typeof associationPaymentUpdateSchema>;

/** التراجع عن دفعة: the reason is optional. */
export const associationPaymentReverseSchema = z.object({
  reason: optionalText(300),
});
export type AssociationPaymentReverse = z.infer<typeof associationPaymentReverseSchema>;

// ---------------------------------------------------------------- planning

export const budgetUpsertSchema = z.object({
  year,
  month,
  categoryId: entityId,
  amount: nonNegativeMoney,
  notes: optionalText(),
});
export type BudgetUpsert = z.infer<typeof budgetUpsertSchema>;

/**
 * Set a category budget from the budget screen.
 * scope "default": the category's monthly budget (applies to every month without its own budget)
 * scope "month":   a budget for the selected YEAR/MONTH only; null removes it
 */
export const budgetSetSchema = z.object({
  year,
  month,
  scope: z.enum(['default', 'month']),
  amount: z.union([nonNegativeMoney, z.literal('').transform(() => null), z.null()]),
});
export type BudgetSet = z.infer<typeof budgetSetSchema>;

export const incomePlanUpsertSchema = z.object({
  year,
  month,
  incomeSourceId: entityId,
  expectedAmount: nonNegativeMoney,
  expectedDate: optionalIsoDate,
  notes: optionalText(),
});
export type IncomePlanUpsert = z.infer<typeof incomePlanUpsertSchema>;

/** Expected income for one month; null / '' removes the plan (لا يوجد خطة). */
const expectedAmount = z.union([nonNegativeMoney, z.literal('').transform(() => null), z.null()], {
  error: (i) => (i.input === undefined ? MSG.required : MSG.moneyFormat),
});

export const monthlyIncomePlanSetSchema = z.object({
  expectedAmount,
  notes: optionalText().optional(),
});
export type MonthlyIncomePlanSet = z.infer<typeof monthlyIncomePlanSetSchema>;

/** Set several months of one year at once (atomic). */
export const monthlyIncomePlanBulkSchema = z.object({
  months: z
    .array(z.object({ month, expectedAmount }))
    .min(1, { error: MSG.required })
    .max(12)
    .refine((ms) => new Set(ms.map((m) => m.month)).size === ms.length, { error: tl('كل شهر يُذكر مرة واحدة فقط') }),
});
export type MonthlyIncomePlanBulk = z.infer<typeof monthlyIncomePlanBulkSchema>;

export const yearMonthParamsSchema = z.object({ year, month });

export const paydayPlanCreateSchema = z.object({
  year,
  month,
  paydayDate: isoDate,
  expectedIncome: nonNegativeMoney,
  notes: optionalText(),
  items: z
    .array(
      z.object({
        title: requiredText(80),
        amount: positiveMoney,
        categoryId: optionalEntityId,
        walletId: optionalEntityId,
      }),
    )
    .max(100)
    .default([]),
});
export type PaydayPlanCreate = z.infer<typeof paydayPlanCreateSchema>;

// ---------------------------------------------------------------- investments

export const goldKarat = z
  .number({ error: MSG.required })
  .refine((k): k is (typeof GOLD_KARATS)[number] => (GOLD_KARATS as readonly number[]).includes(k), {
    error: tl('العيار يجب أن يكون أحد: {0}', [GOLD_KARATS.join(tl('، '))]),
  });

/** Gold or silver (default gold: every request made before silver existed means gold). */
const metalField = z.enum(METALS, { error: tl('المعدن يجب أن يكون ذهباً أو فضة') }).default('gold');
/** A gold karat or a silver fineness; which one is allowed depends on the metal (checked with it). */
export const metalPurity = z
  .number({ error: MSG.required })
  .refine((k): k is MetalPurity => isPurityOf('gold', k) || isPurityOf('silver', k), { error: tl('العيار غير صالح') });
const purityMatchesMetal = (v: { metal?: Metal; karat?: number }) => v.karat === undefined || isPurityOf(v.metal ?? 'gold', v.karat);
const PURITY_MISMATCH = {
  error: tl('العيار لا يناسب المعدن: الذهب {0}، والفضة {1}', [GOLD_KARATS.join(tl('، ')), SILVER_FINENESS.join(tl('، '))]),
  path: ['karat'],
};

/**
 * A gold or silver purchase: only the inputs are stored; commission, sale
 * value and profit are derived. Without a karat: 24K gold, 999 silver.
 */
export const goldTransactionCreateSchema = z.object({
  date: isoDate,
  metal: metalField,
  karat: metalPurity.optional(),
  weightGrams: grams,
  purchasePrice: nonNegativeMoney,
  /** Optional: when unknown the commission is shown as unknown, never guessed. */
  goldPricePerGram: positiveMoney.nullish().transform((v) => v ?? null),
  walletId: optionalEntityId,
  description: optionalText(200),
  notes: optionalText(),
  /** A retried submission with the same id returns the first purchase (never a second wallet deduction). */
  requestId: z.uuid({ error: MSG.invalid }).optional(),
})
  .refine(purityMatchesMetal, PURITY_MISMATCH)
  .transform((v) => ({ ...v, karat: v.karat ?? DEFAULT_PURITY[v.metal] }));
export type GoldTransactionCreateInput = z.input<typeof goldTransactionCreateSchema>;
export type GoldTransactionCreate = z.infer<typeof goldTransactionCreateSchema>;

/** Edit a purchase; its metal stays (a karat change is checked against it on the server). */
export const goldTransactionUpdateSchema = z.object({
  date: isoDate.optional(),
  karat: metalPurity.optional(),
  weightGrams: grams.optional(),
  purchasePrice: nonNegativeMoney.optional(),
  goldPricePerGram: positiveMoney.nullable().optional(),
  walletId: entityId.nullable().optional(),
  description: optionalText(200).optional(),
  notes: optionalText().optional(),
});
export type GoldTransactionUpdate = z.infer<typeof goldTransactionUpdateSchema>;

const goldSaleFields = {
  date: isoDate,
  /** The purchase (piece) sold from. */
  sourcePurchaseId: entityId,
  weightGrams: grams,
  /** Total received before deductions. */
  grossProceeds: positiveMoney,
  /** Deductions from the sale (fees, charges); net proceeds = gross − fees. */
  saleFees: nonNegativeMoney.default('0.00'),
  /** The wallet the net proceeds go into; null: no wallet is touched. */
  walletId: optionalEntityId,
  description: optionalText(200),
  notes: optionalText(),
};
const feesWithinGross = (v: { grossProceeds?: string; saleFees?: string }) =>
  v.grossProceeds === undefined || v.saleFees === undefined || !Money.of(v.saleFees).gt(v.grossProceeds);
const FEES_TOO_HIGH = { error: tl('الخصومات لا يمكن أن تزيد على إجمالي البيع'), path: ['saleFees'] };

/** A gold sale from one piece; its cost and realized profit are derived. */
export const goldSaleCreateSchema = z
  .object({ ...goldSaleFields, requestId: z.uuid({ error: MSG.invalid }).optional() })
  .refine(feesWithinGross, FEES_TOO_HIGH);
export type GoldSaleCreateInput = z.input<typeof goldSaleCreateSchema>;
export type GoldSaleCreate = z.infer<typeof goldSaleCreateSchema>;

/** Edit a sale (the piece it comes from stays). Fees and gross are checked together on the server when only one changes. */
export const goldSaleUpdateSchema = z
  .object({
    date: isoDate.optional(),
    weightGrams: grams.optional(),
    grossProceeds: positiveMoney.optional(),
    saleFees: nonNegativeMoney.optional(),
    walletId: entityId.nullable().optional(),
    description: optionalText(200).optional(),
    notes: optionalText().optional(),
  })
  .refine(feesWithinGross, FEES_TOO_HIGH);
export type GoldSaleUpdate = z.infer<typeof goldSaleUpdateSchema>;

/** Filters of the gold profit and loss report. */
export const goldReportQuerySchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
    metal: metalField,
    type: z.enum(['all', 'buy', 'sell']).default('all'),
    karat: z.coerce.number().pipe(metalPurity).optional(),
    /** 'all', 'none' (no wallet involved) or a wallet id. */
    wallet: z.union([z.enum(['all', 'none']), z.coerce.number().int().positive()]).default('all'),
    granularity: z.enum(['day', 'month', 'year']).default('month'),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { error: tl('تاريخ البداية بعد تاريخ النهاية'), path: ['to'] })
  .refine(purityMatchesMetal, PURITY_MISMATCH);
export type GoldReportQuery = z.infer<typeof goldReportQuerySchema>;

/** Current sale price of a predefined piece (karat + exact weight). */
export const goldWeightPriceUpsertSchema = z.object({
  karat: goldKarat.default(24),
  weightGrams: grams,
  salePrice: nonNegativeMoney,
  label: optionalText(60),
});
export type GoldWeightPriceUpsert = z.infer<typeof goldWeightPriceUpsertSchema>;

/** A day's market price per gram of one gold karat or silver fineness, entered by hand. */
export const goldPriceUpsertSchema = z
  .object({
    date: isoDate,
    metal: metalField,
    karat: metalPurity,
    buyPricePerGram: positiveMoney,
    sellPricePerGram: positiveMoney,
    cashbackPerGram: nonNegativeMoney.default('0.00'),
  })
  .refine(purityMatchesMetal, PURITY_MISMATCH);
export type GoldPriceUpsert = z.infer<typeof goldPriceUpsertSchema>;

/** GET /api/gold/prices/history?karat=21 (silver: &metal=silver&karat=925) */
export const goldPriceHistoryQuerySchema = z
  .object({ metal: metalField, karat: z.coerce.number({ error: MSG.required }).pipe(metalPurity) })
  .refine(purityMatchesMetal, PURITY_MISMATCH);
/** GET /api/gold?metal=silver */
export const goldOverviewQuerySchema = z.object({ metal: metalField });

/** A calculator amount (commission / cash back per gram): a number ≥ 0 with at most 4 decimals, kept exactly as written. */
const calculatorAmount = z
  .union([z.string(), z.number()], { error: (issue) => (issue.input === undefined || issue.input === null ? tl('هذا الحقل مطلوب') : tl('رقم غير صالح')) })
  .transform((v) => String(v).trim())
  .refine((v) => isValidCalculatorAmount(v), { error: tl('أدخل رقماً موجباً أو صفراً بحد أقصى 4 منازل عشرية') })
  .transform(exactDecimal);
const calculatorGrams = grams.refine((v) => Number(v) < 1_000_000, { error: tl('الوزن أقل من مليون جرام') }).transform(exactDecimal);

/** One row of the gold calculator (حاسبة الذهب); its buy and sell prices are calculated from today's gold price. */
export const goldCalculatorRowSchema = z.object({
  weightGrams: calculatorGrams,
  commissionPerGram: calculatorAmount,
  cashbackPerGram: calculatorAmount,
  /** The karat the row prices (0135): its own commission and cash back on that karat's price. Older clients: 24. */
  karat: goldKarat.default(24),
});
export type GoldCalculatorRowInput = z.infer<typeof goldCalculatorRowSchema>;
/** A row keeps its karat (another karat is another row). */
export const goldCalculatorRowUpdateSchema = goldCalculatorRowSchema.omit({ karat: true }).partial();
/** Which karat's calculator to read (default 24, as before 0135). */
export const goldCalculatorQuerySchema = z.object({ karat: z.coerce.number().pipe(goldKarat).default(24) });
export type GoldCalculatorRowUpdate = z.infer<typeof goldCalculatorRowUpdateSchema>;

const durationYears = z
  .number({ error: MSG.required })
  .int({ error: tl('المدة بالسنوات يجب أن تكون عدداً صحيحاً') })
  .min(1, { error: tl('المدة سنة واحدة على الأقل') })
  .max(30, { error: tl('المدة لا تتجاوز 30 سنة') });

const payoutFrequency = z.enum(PAYOUT_FREQUENCIES, { error: tl('اختر دورية صرف العائد: شهري أو ربع سنوي أو نصف سنوي أو سنوي أو في نهاية المدة') });

const rateType = z.enum(CERTIFICATE_RATE_TYPES, { error: tl('اختر نوع العائد: ثابت أو متغير أو مرتبط بسعر المركزي أو متناقص') });

/** A floating certificate's margin over its reference rate, in percent; may be negative (e.g. −0.5). */
const rateMarginPercent = z
  .union([z.string(), z.number()], { error: (i) => (i.input === undefined ? MSG.required : MSG.invalid) })
  .transform((v) => String(v).trim())
  .refine((v) => /^-?\d{1,2}(\.\d{1,4})?$/.test(v), { error: tl('الهامش نسبة بين −99 و 99 بحد أقصى 4 منازل عشرية') });

/** Rates of years 2 … N of a declining certificate (year 1 is annualRatePercent). */
const decliningRates = z.array(ratePercent, { error: MSG.invalid }).max(29);

/**
 * A bank certificate. Issue date, returns, status and days remaining are
 * derived from these inputs (engine/certificate.ts).
 *
 * By rate type:
 * - fixed / variable: annualRatePercent is the rate at issue.
 * - floating: referenceRatePercent + rateMarginPercent; the rate at issue is their sum.
 * - declining: annualRatePercent is year 1, decliningRates are years 2 … N.
 */
export const certificateCreateSchema = z
  .object({
    /** One submission: a retry with the same id returns the certificate already saved. */
    requestId: z.uuid({ error: MSG.invalid }).optional(),
    certificateNumber: requiredText(60),
    principal: positiveMoney,
    /** How the rate behaves over the term; fixed when not given. */
    rateType: rateType.default('fixed'),
    /** Annual return rate in percent (e.g. 27 for 27%); worked out for a floating certificate. */
    annualRatePercent: ratePercent.optional(),
    referenceRatePercent: ratePercent.optional(),
    rateMarginPercent: rateMarginPercent.optional(),
    decliningRates: decliningRates.optional(),
    maturityDate: isoDate,
    durationYears,
    /** How often the bank pays the return; quarterly when not given. */
    payoutFrequency: payoutFrequency.default('quarterly'),
    bankName: optionalText(80),
    /** Wallet the principal was paid from (optional). */
    walletId: optionalEntityId,
    /** Where interest payments are received ("محفظة استلام العائد"); optional. */
    returnWalletId: optionalEntityId,
    /** Where the principal is received at maturity; optional. */
    maturityWalletId: optionalEntityId,
    notes: optionalText(),
  })
  // The rates each type needs, reported together with the other missing fields (runs even when they fail).
  .superRefine(
    (v, ctx) => {
      const required = (path: string) => ctx.addIssue({ code: 'custom', message: MSG.required, path: [path] });
      if (v?.rateType === 'floating') {
        if (v.referenceRatePercent === undefined) required('referenceRatePercent');
        if (v.rateMarginPercent === undefined) required('rateMarginPercent');
      } else if (v?.annualRatePercent === undefined) required('annualRatePercent');
      if (v?.rateType === 'declining' && !v.decliningRates?.length) {
        ctx.addIssue({ code: 'custom', message: tl('أدخل عائد كل سنة بعد السنة الأولى'), path: ['decliningRates'] });
      }
    },
    { when: () => true },
  )
  .transform((v, ctx) => {
    const floating = v.rateType === 'floating';
    try {
      return {
        ...v,
        annualRatePercent: floating ? floatingRate(v.referenceRatePercent!, v.rateMarginPercent!) : v.annualRatePercent!,
        referenceRatePercent: floating ? v.referenceRatePercent! : null,
        rateMarginPercent: floating ? v.rateMarginPercent! : null,
        decliningRates: v.rateType === 'declining' ? v.decliningRates! : [],
      };
    } catch (err) {
      if (!(err instanceof FinancialRuleError)) throw err;
      ctx.addIssue({ code: 'custom', message: err.message, path: [String(err.details?.field ?? 'rateMarginPercent')] });
      return z.NEVER;
    }
  });
export type CertificateCreateInput = z.input<typeof certificateCreateSchema>;
export type CertificateCreate = z.infer<typeof certificateCreateSchema>;

/**
 * Omitted fields keep their value. The rate type and its rates are terms:
 * they change only while no return has been received. For a floating
 * certificate the rate comes from referenceRatePercent + rateMarginPercent
 * (annualRatePercent is ignored).
 */
export const certificateUpdateSchema = z.object({
  certificateNumber: requiredText(60).optional(),
  principal: positiveMoney.optional(),
  rateType: rateType.optional(),
  annualRatePercent: ratePercent.optional(),
  referenceRatePercent: ratePercent.optional(),
  rateMarginPercent: rateMarginPercent.optional(),
  decliningRates: decliningRates.optional(),
  maturityDate: isoDate.optional(),
  durationYears: durationYears.optional(),
  payoutFrequency: payoutFrequency.optional(),
  bankName: optionalText(80).optional(),
  walletId: entityId.nullable().optional(),
  returnWalletId: entityId.nullable().optional(),
  maturityWalletId: entityId.nullable().optional(),
  /**
   * From when a new interest destination applies (today when not given):
   * returns not yet received and due on or after it move to the new wallet;
   * earlier ones keep theirs, and received returns are never changed.
   */
  destinationEffectiveDate: isoDate.optional(),
  notes: optionalText().optional(),
});
export type CertificateUpdate = z.infer<typeof certificateUpdateSchema>;

/**
 * A rate change of a variable certificate (the new ratePercent) or a floating
 * one (the new referenceRatePercent; the margin is added). It applies from the
 * first monthly accrual period starting on or after effectiveDate.
 */
export const certificateRateChangeCreateSchema = z
  .object({
    effectiveDate: isoDate,
    ratePercent: ratePercent.optional(),
    referenceRatePercent: ratePercent.optional(),
    notes: optionalText(200),
  })
  .refine((v) => v.ratePercent !== undefined || v.referenceRatePercent !== undefined, { error: tl('أدخل النسبة الجديدة'), path: ['ratePercent'] });
export type CertificateRateChangeCreate = z.infer<typeof certificateRateChangeCreateSchema>;

/** Record a return as received: it becomes income under "عائد شهادات". */
export const certificateReturnReceiveSchema = z
  .object({
    /** Chosen for this return only: into a wallet (income), or without affecting any wallet. Older clients: 'wallet'. */
    receiptMethod: z.enum(CERTIFICATE_RECEIPT_METHODS, { error: tl('اختر طريقة الاستلام') }).default('wallet'),
    receivedDate: isoDate,
    /** Wallet receipts: defaults to the return's planned destination. */
    walletId: entityId.optional(),
    /** Defaults to the expected return. */
    actualAmount: positiveMoney.optional(),
    notes: optionalText(),
  })
  .refine((v) => v.receiptMethod === 'wallet' || v.walletId === undefined, {
    error: tl('الاستلام بدون محفظة لا يضيف المبلغ لأي محفظة — لا تختر محفظة'),
    path: ['walletId'],
  });
export type CertificateReturnReceive = z.infer<typeof certificateReturnReceiveSchema>;

/** Principal returned to a wallet (at maturity or early). */
export const certificateRedeemSchema = z.object({
  date: isoDate,
  /** Wallet the principal is received in; defaults to the certificate's maturity destination. */
  walletId: entityId.optional(),
  /** Also receive the final scheduled return (when it is still expected), in the same step. */
  finalReturn: z
    .object({
      /** Defaults to the return's planned destination. */
      walletId: entityId.optional(),
      actualAmount: positiveMoney.optional(),
    })
    .optional(),
  /** Other maturity proceeds (e.g. a bonus): income under "عائد شهادات" in the principal's wallet. */
  otherProceeds: positiveMoney.optional(),
});
export type CertificateRedeem = z.infer<typeof certificateRedeemSchema>;
