/**
 * Import preview: every row is checked exactly as if it were entered in the
 * app, before anything is written.
 *
 * 1. Cells are parsed (dates, amounts, enums…) from the mapped columns.
 * 2. Names are resolved to the user's own wallets / categories / income
 *    sources (only records visible under the user's row-level security).
 * 3. The input goes through the same zod schema the API uses for manual
 *    entry (incomeCreateSchema, …) and the same reference rules
 *    (active wallet/category/source, not before the wallet's opening date).
 * 4. Duplicates are detected against the user's existing records and
 *    within the file (see duplicateKey()).
 * 5. Currencies, as in the app: an income or expense is in its wallet's
 *    currency (a currency column, when given, must be that one); a transfer
 *    between wallets of two currencies needs its exchange rate (its received
 *    amount is computed, or checked when given); gold and certificates take
 *    the account currency's wallets only.
 *
 * The commit step runs this again on the server, so a client can never skip
 * validation by sending a different preview.
 */
import {
  type CategoryCreate,
  type CertificateCreate,
  type ColumnMapping,
  DATASETS,
  type DatasetField,
  type ExpenseCategory,
  type ExpenseCreate,
  FinanceDecimal,
  FinancialRuleError,
  type GoldTransactionCreate,
  type ImportDatasetKey,
  type ImportOptions,
  type ImportPreview,
  type ImportRow,
  type IncomeCreate,
  type IncomeSource,
  type IncomeSourceCreate,
  type IsoDate,
  type Parsed,
  type PreviewRow,
  type RowMessage,
  type TransferCreate,
  type Wallet,
  type WalletCreate,
  CATEGORY_KIND_LABELS,
  CATEGORY_KIND_WORDS,
  INCOME_SOURCE_TYPE_LABELS,
  Money,
  SOURCE_TYPE_WORDS,
  PAYOUT_FREQUENCY_WORDS,
  PAYOUT_FREQUENCY_LABELS,
  TX_TYPE_WORDS,
  WALLET_TYPE_LABELS,
  WALLET_TYPE_WORDS,
  categoryCreateSchema,
  certificateCreateSchema,
  certificateFigures,
  convertAmount,
  formatMoney,
  isConsistentConversion,
  isValidRate,
  isWalletCurrency,
  normalizeRate,
  ratePair,
  expenseCreateSchema,
  goldTransactionCreateSchema,
  incomeCreateSchema,
  incomeSourceCreateSchema,
  normalizeName,
  parseAmountCell,
  parseDateCell,
  parseEnumCell,
  parseNumberCell,
  today,
  transferCreateSchema,
  walletCreateSchema,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Queryable } from '../db/client';
import { ValidationError } from '../lib/errors';
import * as ref from '../repositories/reference.repo';
import { accountCurrency } from '../services/currency.service';
import { type WalletCurrencyRule, assertUsable, assertWalletUsable } from '../services/guards';

// ---------------------------------------------------------------- prepared records

/** Placeholder id for a category / income source that the import will create. */
export const PENDING_ID = 2_147_483_647;

export type Prepared =
  | { kind: 'income'; input: IncomeCreate; pendingSource?: string }
  | { kind: 'expense'; input: ExpenseCreate; pendingCategory?: string }
  | { kind: 'transfer'; input: TransferCreate }
  | { kind: 'gold'; input: GoldTransactionCreate }
  | { kind: 'certificate'; input: CertificateCreate }
  | { kind: 'wallet'; input: WalletCreate }
  | { kind: 'category'; input: CategoryCreate }
  | { kind: 'source'; input: IncomeSourceCreate };

export interface PreparedRow {
  preview: PreviewRow;
  record: Prepared | null;
}

export interface PreviewResult extends ImportPreview {
  prepared: PreparedRow[];
  /** Display name of each missing category / source, by normalised name. */
  pending: { categories: Map<string, string>; incomeSources: Map<string, string> };
}

// ---------------------------------------------------------------- context

interface Context {
  today: IsoDate;
  options: ImportOptions;
  /** The account's currency (gold, certificates and a wallet without a currency column use it). */
  accountCurrency: string;
  wallets: Map<string, Wallet>;
  categories: Map<string, ExpenseCategory>;
  sources: Map<string, IncomeSource>;
  pendingCategories: Map<string, string>;
  pendingSources: Map<string, string>;
}

/** Name → record; a live (non-archived) record wins over an archived one with the same name. */
function byName<T extends { name: string; status: string }>(rows: T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const r of rows) {
    const key = normalizeName(r.name);
    const prev = map.get(key);
    if (!prev || (prev.status === 'archived' && r.status !== 'archived')) map.set(key, r);
  }
  return map;
}

async function loadContext(q: Queryable, options: ImportOptions, todayDate: IsoDate): Promise<Context> {
  const [wallets, categories, sources, account] = await Promise.all([ref.listWallets(q, 'all'), ref.listCategories(q, 'all'), ref.listIncomeSources(q, 'all'), accountCurrency(q)]);
  return {
    today: todayDate,
    options,
    accountCurrency: account,
    wallets: byName(wallets),
    categories: byName(categories),
    sources: byName(sources),
    pendingCategories: new Map(),
    pendingSources: new Map(),
  };
}

// ---------------------------------------------------------------- row builder

/** Schema field → dataset field (for attaching schema messages to the right column). */
const SCHEMA_FIELD: Record<string, string> = {
  walletId: 'wallet',
  incomeSourceId: 'source',
  categoryId: 'category',
  fromWalletId: 'from',
  toWalletId: 'to',
};

class RowBuilder {
  readonly messages: RowMessage[] = [];
  readonly values: Record<string, string | null> = {};
  /** The wallets resolved so far, by field. */
  readonly walletOf: Record<string, Wallet> = {};
  constructor(
    readonly row: ImportRow,
    readonly mapping: ColumnMapping,
    readonly fields: DatasetField[],
    readonly ctx: Context,
    /** Field key used for "category" lookups in the transactions dataset (expense vs income). */
  ) {}

  raw(key: string): string {
    const col = this.mapping[key];
    return col === null || col === undefined ? '' : (this.row.cells[col] ?? '').trim();
  }
  label(key: string): string {
    return this.fields.find((f) => f.key === key)?.label ?? key;
  }
  error(field: string | null, text: string) {
    this.messages.push({ field, level: 'error', text });
  }
  warn(field: string | null, text: string) {
    this.messages.push({ field, level: 'warning', text });
  }
  get hasErrors() {
    return this.messages.some((m) => m.level === 'error');
  }

  /** Parse an optional/required cell with a parser; undefined when empty-optional or invalid. */
  parse<T>(key: string, parser: (raw: string) => Parsed<T>, required: boolean): T | undefined {
    const raw = this.raw(key);
    if (!raw) {
      if (required) this.error(key, `${this.label(key)}: مطلوب`);
      return undefined;
    }
    const p = parser(raw);
    if (!p.ok) {
      this.error(key, `${this.label(key)}: ${p.error}`);
      return undefined;
    }
    if (p.warning) this.warn(key, p.warning);
    return p.value;
  }

  text(key: string, required = false): string | undefined {
    const v = this.raw(key);
    if (!v && required) this.error(key, `${this.label(key)}: مطلوب`);
    if (v) this.values[key] = v;
    return v || undefined;
  }

  date(key: string, required = true): string | undefined {
    const v = this.parse(key, parseDateCell, required);
    if (v) this.values[key] = v;
    return v;
  }

  amount(key: string, required = true): string | undefined {
    const v = this.parse(key, parseAmountCell, required);
    if (v) this.values[key] = v;
    return v;
  }

  /** Resolve a wallet by name and apply the same rules as requireWallet() (currency included). */
  wallet(key: string, required: boolean, date: string | undefined, currency: WalletCurrencyRule = 'account'): number | undefined {
    const name = this.raw(key);
    if (!name) {
      if (required) this.error(key, `${this.label(key)}: مطلوب`);
      return undefined;
    }
    const w = this.ctx.wallets.get(normalizeName(name));
    if (!w) {
      this.error(key, `المحفظة "${name}" غير موجودة في حسابك. أضفها من المحافظ أو استورد ملف المحافظ أولاً.`);
      return undefined;
    }
    this.values[key] = w.name;
    this.walletOf[key] = w;
    this.rule(key, () => assertWalletUsable(w, date));
    const needed = currency === 'any' ? null : currency === 'account' ? this.ctx.accountCurrency : currency;
    if (needed && w.currency !== needed) {
      this.error(key, `«${w.name}» بعملة ${w.currency}، وهذه البيانات بعملة الحساب (${needed}) فقط — اختر محفظة بعملة ${needed}`);
    }
    return w.id;
  }

  /** An optional currency code; when given it must be the wallet's (an amount is in its wallet's currency). */
  currencyOf(key: string, walletKey: string): void {
    const raw = this.raw(key).toUpperCase();
    if (!raw) return;
    if (!/^[A-Z]{3}$/.test(raw)) {
      this.error(key, `${this.label(key)}: رمز عملة غير صالح (مثل EGP أو USD)`);
      return;
    }
    this.values[key] = raw;
    const w = this.walletOf[walletKey];
    if (w && w.currency !== raw) this.error(key, `المبلغ بعملة ${raw} لكن «${w.name}» بعملة ${w.currency} — المبلغ يُسجَّل بعملة محفظته`);
  }

  category(key: string, required: boolean): { id: number; pending?: string } | undefined {
    const name = this.raw(key);
    if (!name) {
      if (required) this.error(key, `${this.label(key)}: مطلوب`);
      return undefined;
    }
    const norm = normalizeName(name);
    const c = this.ctx.categories.get(norm);
    if (c) {
      this.values[key] = c.name;
      this.rule(key, () => assertUsable(c.status, `التصنيف "${c.name}"`, { categoryId: c.id }));
      return { id: c.id };
    }
    return this.pending(key, name, norm, this.ctx.pendingCategories, 'تصنيف المصروفات', categoryCreateSchema);
  }

  source(key: string, required: boolean): { id: number; pending?: string } | undefined {
    const name = this.raw(key);
    if (!name) {
      if (required) this.error(key, `${this.label(key)}: مطلوب`);
      return undefined;
    }
    const norm = normalizeName(name);
    const s = this.ctx.sources.get(norm);
    if (s) {
      this.values[key] = s.name;
      this.rule(key, () => assertUsable(s.status, `مصدر الدخل "${s.name}"`, { incomeSourceId: s.id }));
      return { id: s.id };
    }
    return this.pending(key, name, norm, this.ctx.pendingSources, 'مصدر الدخل', incomeSourceCreateSchema);
  }

  private pending(
    key: string,
    name: string,
    norm: string,
    pending: Map<string, string>,
    what: string,
    schema: z.ZodType,
  ): { id: number; pending: string } | undefined {
    const valid = schema.safeParse({ name });
    if (!valid.success) {
      this.error(key, `${this.label(key)}: ${valid.error.issues[0]?.message ?? 'قيمة غير صالحة'}`);
      return undefined;
    }
    this.values[key] = name.replace(/\s+/g, ' ');
    if (!pending.has(norm)) pending.set(norm, name.replace(/\s+/g, ' '));
    if (this.ctx.options.createMissing) {
      this.warn(key, `${what} "${name}" غير موجود وسيتم إنشاؤه`);
    } else {
      this.error(key, `${what} "${name}" غير موجود في حسابك. أضفه أولاً أو فعّل خيار "إنشاء التصنيفات ومصادر الدخل الناقصة".`);
    }
    return { id: PENDING_ID, pending: norm };
  }

  /** Run a business rule from the services; its message becomes a row error. */
  rule(field: string | null, check: () => void) {
    try {
      check();
    } catch (err) {
      if (err instanceof FinancialRuleError) this.error(field, err.message);
      else throw err;
    }
  }

  /** Validate with the API's own schema; messages are attached to the matching column. */
  schema<S extends z.ZodType>(schema: S, input: unknown): z.output<S> | null {
    const r = schema.safeParse(input);
    if (r.success) return r.data;
    const seen = new Set<string>();
    for (const issue of r.error.issues) {
      const path = String(issue.path[0] ?? '');
      const field = SCHEMA_FIELD[path] ?? (path || null);
      // A field that already has a parse error doesn't need a second message.
      if (field && this.messages.some((m) => m.field === field && m.level === 'error')) continue;
      const key = `${field}:${issue.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.error(field, field ? `${this.label(field)}: ${issue.message}` : issue.message);
    }
    return null;
  }

  futureWarning(key: string, date: string | undefined) {
    if (date && date > this.ctx.today) this.warn(key, `التاريخ ${date} في المستقبل`);
  }
}

// ---------------------------------------------------------------- per-dataset builders

type Builder = (b: RowBuilder) => Prepared | null;

const optionalSchemaText = (v: string | undefined) => v ?? null;

function incomeRow(b: RowBuilder, sourceKey: string, walletKey = 'wallet'): Prepared | null {
  const date = b.date('date');
  const amount = b.amount('amount');
  const source = b.source(sourceKey, true);
  const walletId = b.wallet(walletKey, true, date, 'any');
  b.currencyOf('currency', walletKey);
  const description = b.text('description');
  const notes = b.text('notes');
  b.futureWarning('date', date);
  if (b.hasErrors) return null;
  const input = b.schema(incomeCreateSchema, { date, amount, walletId, incomeSourceId: source!.id, description: optionalSchemaText(description), notes: optionalSchemaText(notes) });
  if (input) b.values.amount = input.amount;
  return input ? { kind: 'income', input, pendingSource: source!.pending } : null;
}

function expenseRow(b: RowBuilder, categoryKey: string, walletKey = 'wallet'): Prepared | null {
  const date = b.date('date');
  const amount = b.amount('amount');
  const category = b.category(categoryKey, true);
  const walletId = b.wallet(walletKey, true, date, 'any');
  b.currencyOf('currency', walletKey);
  const description = b.text('description');
  const notes = b.text('notes');
  b.futureWarning('date', date);
  if (b.hasErrors) return null;
  const input = b.schema(expenseCreateSchema, { date, amount, walletId, categoryId: category!.id, description: optionalSchemaText(description), notes: optionalSchemaText(notes) });
  if (input) b.values.amount = input.amount;
  return input ? { kind: 'expense', input, pendingCategory: category!.pending } : null;
}

const BUILDERS: Record<ImportDatasetKey, Builder> = {
  income: (b) => incomeRow(b, 'source'),
  expenses: (b) => expenseRow(b, 'category'),

  transactions: (b) => {
    // Type column, or the amount's sign when the type is empty (negative = expense).
    let type = b.parse('type', (raw) => parseEnumCell(raw, TX_TYPE_WORDS, 'النوع يجب أن يكون دخل أو مصروف'), false);
    const amountCol = b.mapping.amount;
    const rawAmount = b.raw('amount');
    const parsed = rawAmount ? parseAmountCell(rawAmount) : null;
    if (parsed?.ok && parsed.value.startsWith('-')) {
      if (type === 'income') {
        b.error('amount', 'المبلغ سالب لكن النوع "دخل" — اكتب المبلغ موجباً');
        return null;
      }
      if (type === undefined && !b.messages.some((m) => m.field === 'type')) b.warn('type', 'تم اعتبار الصف مصروفاً لأن المبلغ سالب');
      type = 'expense';
      // Store the magnitude; the type carries the direction.
      if (amountCol !== null && amountCol !== undefined) b.row.cells[amountCol] = parsed.value.slice(1);
    }
    if (type === undefined) {
      if (!b.messages.some((m) => m.field === 'type')) {
        if (parsed?.ok) {
          b.warn('type', 'تم اعتبار الصف دخلاً لأن النوع فارغ والمبلغ موجب');
          type = 'income';
        } else b.error('type', 'النوع: مطلوب (دخل أو مصروف)');
      }
    }
    b.values.type = type === 'income' ? 'دخل' : type === 'expense' ? 'مصروف' : null;
    if (type === 'income') return incomeRow(b, 'category');
    if (type === 'expense') return expenseRow(b, 'category');
    // Still validate the other cells so the user sees every problem at once.
    b.date('date');
    b.amount('amount');
    b.wallet('wallet', true, undefined, 'any');
    return null;
  },

  transfers: (b) => {
    const date = b.date('date');
    const amount = b.amount('amount');
    const fromWalletId = b.wallet('from', true, date, 'any');
    const toWalletId = b.wallet('to', true, date, 'any');
    const rawRate = b.raw('exchangeRate').replace(/,/g, '');
    const toAmount = b.amount('toAmount', false);
    const notes = b.text('notes');
    b.futureWarning('date', date);
    if (rawRate && !isValidRate(rawRate)) b.error('exchangeRate', `${b.label('exchangeRate')}: رقم أكبر من صفر بحد أقصى 6 منازل عشرية`);
    const from = b.walletOf.from;
    const to = b.walletOf.to;
    // A conversion (two currencies) needs its rate; a transfer within one currency has none.
    let conversion: { exchangeRate: string; toAmount: string } | null = null;
    if (from && to && from.currency !== to.currency && amount && !b.hasErrors) {
      const pair = ratePair(from.currency, to.currency, b.ctx.accountCurrency);
      if (!rawRate) {
        b.error('exchangeRate', `«${from.name}» بعملة ${from.currency} و«${to.name}» بعملة ${to.currency}: أدخل سعر الصرف (1 ${pair.base} = ? ${pair.quote})`);
      } else {
        const rate = normalizeRate(rawRate);
        const computed = convertAmount(amount, from.currency, to.currency, rate, pair).toString();
        if (toAmount && !isConsistentConversion(amount, from.currency, toAmount, to.currency, rate, pair)) {
          b.error(
            'toAmount',
            `المبلغ المستلم (${formatMoney(toAmount, { currency: to.currency })}) لا يطابق ${formatMoney(amount, { currency: from.currency })} بسعر ${rate} — المتوقع ${formatMoney(computed, { currency: to.currency })}`,
          );
        } else {
          conversion = { exchangeRate: rate, toAmount: toAmount ?? computed };
          b.values.exchangeRate = rate;
          b.values.toAmount = conversion.toAmount;
        }
      }
    } else if (from && to && from.currency === to.currency && (rawRate || toAmount)) {
      b.error(rawRate ? 'exchangeRate' : 'toAmount', `«${from.name}» و«${to.name}» بنفس العملة (${from.currency}) — اترك سعر الصرف والمبلغ المستلم فارغين`);
    }
    if (b.hasErrors) return null;
    const input = b.schema(transferCreateSchema, {
      date,
      amount,
      fromWalletId,
      toWalletId,
      notes: optionalSchemaText(notes),
      ...(conversion ? { exchangeRate: conversion.exchangeRate, rateSide: 'custom', toAmount: conversion.toAmount } : {}),
    });
    if (input) b.values.amount = input.amount;
    return input ? { kind: 'transfer', input } : null;
  },

  gold: (b) => {
    const date = b.date('date');
    const karat = b.parse('karat', (raw) => parseNumberCell(raw.replace(/[^\d٠-٩.]/g, '')), false);
    const weightGrams = b.parse('weightGrams', parseNumberCell, true);
    const purchasePrice = b.amount('purchasePrice');
    const goldPricePerGram = b.amount('goldPricePerGram', false);
    const walletId = b.wallet('wallet', false, date);
    const description = b.text('description');
    const notes = b.text('notes');
    if (karat) b.values.karat = karat;
    if (weightGrams) b.values.weightGrams = weightGrams;
    b.futureWarning('date', date);
    if (b.hasErrors) return null;
    const input = b.schema(goldTransactionCreateSchema, {
      date,
      karat: karat === undefined ? undefined : Number(karat),
      weightGrams,
      purchasePrice,
      goldPricePerGram: goldPricePerGram ?? null,
      walletId: walletId ?? null,
      description: optionalSchemaText(description),
      notes: optionalSchemaText(notes),
    });
    if (input) Object.assign(b.values, { karat: String(input.karat), purchasePrice: input.purchasePrice, goldPricePerGram: input.goldPricePerGram });
    return input ? { kind: 'gold', input } : null;
  },

  certificates: (b) => {
    const certificateNumber = b.text('certificateNumber', true);
    const bankName = b.text('bankName');
    const principal = b.amount('principal');
    const rate = b.parse('annualRatePercent', parseNumberCell, true);
    const maturityDate = b.date('maturityDate');
    const years = b.parse('durationYears', parseNumberCell, true);
    if (rate) {
      b.values.annualRatePercent = rate;
      if (new FinanceDecimal(rate).lessThan(1)) b.warn('annualRatePercent', `نسبة العائد ${rate}% أقل من 1% — تأكد أنها مكتوبة كنسبة مئوية (27 وليس 0.27)`);
    }
    if (years) b.values.durationYears = years;
    const payoutFrequency =
      b.parse('payoutFrequency', (raw) => parseEnumCell(raw, PAYOUT_FREQUENCY_WORDS, 'الدورية يجب أن تكون: شهري، ربع سنوي، نصف سنوي، سنوي، في نهاية المدة'), false) ?? 'quarterly';
    b.values.payoutFrequency = PAYOUT_FREQUENCY_LABELS[payoutFrequency];
    if (years && !/^\d+$/.test(years)) b.error('durationYears', 'المدة بالسنوات يجب أن تكون عدداً صحيحاً');
    const notes = b.text('notes');
    // The principal is paid on the issue date (maturity − duration), as in the certificate form.
    let issueDate: string | undefined;
    if (maturityDate && years && /^\d+$/.test(years) && principal && rate) {
      try {
        issueDate = certificateFigures({ principal, annualRatePercent: rate, maturityDate, durationYears: Number(years) }).issueDate;
      } catch {
        issueDate = undefined;
      }
    }
    const walletId = b.wallet('wallet', false, issueDate);
    if (b.hasErrors) return null;
    const input = b.schema(certificateCreateSchema, {
      certificateNumber,
      principal,
      annualRatePercent: rate,
      maturityDate,
      durationYears: Number(years),
      payoutFrequency,
      bankName: optionalSchemaText(bankName),
      walletId: walletId ?? null,
      notes: optionalSchemaText(notes),
    });
    if (input) b.values.principal = input.principal;
    return input ? { kind: 'certificate', input } : null;
  },

  accounts: (b) => {
    const name = b.text('name', true);
    const type = b.parse('type', (raw) => parseEnumCell(raw, WALLET_TYPE_WORDS, 'النوع يجب أن يكون: نقدي، حساب بنكي، محفظة إلكترونية، بطاقة، أخرى'), true);
    const openingBalance = b.amount('openingBalance', false);
    const openingDate = b.date('date');
    const notes = b.text('notes');
    // The wallet's currency: the account's unless the file names another supported one.
    const currency = b.raw('currency').toUpperCase() || b.ctx.accountCurrency;
    if (!isWalletCurrency(currency, b.ctx.accountCurrency)) b.error('currency', `${b.label('currency')}: ${currency} غير متاحة للمحافظ`);
    b.values.currency = currency;
    if (type) b.values.type = WALLET_TYPE_LABELS[type];
    if (b.hasErrors) return null;
    const input = b.schema(walletCreateSchema, { name, type, openingBalance: openingBalance ?? '0', openingDate, notes: optionalSchemaText(notes), currency });
    if (input) b.values.openingBalance = input.openingBalance;
    return input ? { kind: 'wallet', input } : null;
  },

  categories: (b) => {
    const name = b.text('name', true);
    const kind = b.parse('kind', (raw) => parseEnumCell(raw, CATEGORY_KIND_WORDS, 'النوع يجب أن يكون: أساسي، نمط حياة، التزامات، أخرى'), false);
    const monthlyBudget = b.amount('monthlyBudget', false);
    if (kind) b.values.kind = CATEGORY_KIND_LABELS[kind];
    if (b.hasErrors) return null;
    const input = b.schema(categoryCreateSchema, { name, kind, monthlyBudget: monthlyBudget ?? null });
    return input ? { kind: 'category', input } : null;
  },

  income_sources: (b) => {
    const name = b.text('name', true);
    const type = b.parse('type', (raw) => parseEnumCell(raw, SOURCE_TYPE_WORDS, 'النوع غير معروف'), false);
    const expected = b.amount('expectedMonthlyAmount', false);
    const notes = b.text('notes');
    if (type) b.values.type = INCOME_SOURCE_TYPE_LABELS[type];
    if (b.hasErrors) return null;
    const input = b.schema(incomeSourceCreateSchema, { name, type, expectedMonthlyAmount: expected ?? null, notes: optionalSchemaText(notes) });
    return input ? { kind: 'source', input } : null;
  },
};

// ---------------------------------------------------------------- duplicates

const text = (v: string | null | undefined) => normalizeName(v ?? '');
const grams3 = (w: string) => new FinanceDecimal(w).toFixed(3);

/**
 * What makes two records "the same" for each entity:
 * - income / expense: date + amount + wallet + source/category + description
 *   (description alone is never enough; two genuine identical purchases on
 *   one day are told apart by counting — see buildPreview()).
 * - transfer: date + amount + from + to.
 * - gold: date + karat + weight + purchase price.
 * - certificate: certificate number (unique per user in the database).
 * - wallet / category / income source: normalised name (unique per user).
 */
export function duplicateKey(r: Prepared): string {
  switch (r.kind) {
    case 'income':
      return `income|${r.input.date}|${Money.of(r.input.amount).toString()}|${r.input.walletId}|${r.pendingSource ?? r.input.incomeSourceId}|${text(r.input.description)}`;
    case 'expense':
      return `expense|${r.input.date}|${Money.of(r.input.amount).toString()}|${r.input.walletId}|${r.pendingCategory ?? r.input.categoryId}|${text(r.input.description)}`;
    case 'transfer':
      return `transfer|${r.input.date}|${Money.of(r.input.amount).toString()}|${r.input.fromWalletId}|${r.input.toWalletId}`;
    case 'gold':
      return `gold|${r.input.date}|${r.input.karat}|${grams3(r.input.weightGrams)}|${Money.of(r.input.purchasePrice).toString()}`;
    case 'certificate':
      return `certificate|${r.input.certificateNumber.trim().toLowerCase()}`;
    case 'wallet':
      return `wallet|${normalizeName(r.input.name)}`;
    case 'category':
      return `category|${normalizeName(r.input.name)}`;
    case 'source':
      return `source|${normalizeName(r.input.name)}`;
  }
}

/** Records whose uniqueness is enforced by the database: a duplicate can never be imported. */
const UNIQUE_KINDS = new Set<Prepared['kind']>(['certificate', 'wallet', 'category', 'source']);

/** Existing records' keys (as a multiset) — one query per entity, limited to the file's date span. */
async function existingKeys(q: Queryable, records: Prepared[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const add = (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1);
  const span = (kinds: Prepared['kind'][]) => {
    const dates = records.filter((r) => kinds.includes(r.kind)).map((r) => (r.input as { date: string }).date);
    return dates.length ? [dates.reduce((a, b) => (a < b ? a : b)), dates.reduce((a, b) => (a > b ? a : b))] : null;
  };
  const kinds = new Set(records.map((r) => r.kind));

  let range = span(['income']);
  if (range) {
    const { rows } = await q.query<{ date: string; amount: string; wallet_id: number; income_source_id: number; description: string | null }>(
      'SELECT date, amount, wallet_id, income_source_id, description FROM income_transactions WHERE date BETWEEN $1 AND $2',
      range,
    );
    for (const r of rows) add(`income|${r.date}|${Money.of(r.amount).toString()}|${r.wallet_id}|${r.income_source_id}|${text(r.description)}`);
  }
  range = span(['expense']);
  if (range) {
    const { rows } = await q.query<{ date: string; amount: string; wallet_id: number; category_id: number; description: string | null }>(
      'SELECT date, amount, wallet_id, category_id, description FROM expense_transactions WHERE date BETWEEN $1 AND $2',
      range,
    );
    for (const r of rows) add(`expense|${r.date}|${Money.of(r.amount).toString()}|${r.wallet_id}|${r.category_id}|${text(r.description)}`);
  }
  range = span(['transfer']);
  if (range) {
    const { rows } = await q.query<{ date: string; amount: string; from_wallet_id: number; to_wallet_id: number }>(
      'SELECT date, amount, from_wallet_id, to_wallet_id FROM wallet_transfers WHERE date BETWEEN $1 AND $2',
      range,
    );
    for (const r of rows) add(`transfer|${r.date}|${Money.of(r.amount).toString()}|${r.from_wallet_id}|${r.to_wallet_id}`);
  }
  range = span(['gold']);
  if (range) {
    const { rows } = await q.query<{ date: string; karat: number; weight_grams: string; purchase_price: string }>(
      "SELECT date, karat, weight_grams, purchase_price FROM gold_transactions WHERE type = 'buy' AND metal = 'gold' AND date BETWEEN $1 AND $2",
      range,
    );
    for (const r of rows) add(`gold|${r.date}|${r.karat}|${grams3(r.weight_grams)}|${Money.of(r.purchase_price).toString()}`);
  }
  if (kinds.has('certificate')) {
    const { rows } = await q.query<{ n: string }>('SELECT lower(btrim(certificate_number)) AS n FROM bank_certificates');
    for (const r of rows) add(`certificate|${r.n}`);
  }
  if (kinds.has('wallet')) {
    const { rows } = await q.query<{ name: string }>('SELECT name FROM wallets');
    for (const r of rows) add(`wallet|${normalizeName(r.name)}`);
  }
  if (kinds.has('category')) {
    const { rows } = await q.query<{ name: string }>("SELECT name FROM expense_categories WHERE status <> 'archived'");
    for (const r of rows) add(`category|${normalizeName(r.name)}`);
  }
  if (kinds.has('source')) {
    const { rows } = await q.query<{ name: string }>("SELECT name FROM income_sources WHERE status <> 'archived'");
    for (const r of rows) add(`source|${normalizeName(r.name)}`);
  }
  return counts;
}

// ---------------------------------------------------------------- preview

export interface PreviewInput {
  dataset: ImportDatasetKey;
  mapping: ColumnMapping;
  rows: ImportRow[];
  options: ImportOptions;
  forceRows?: number[];
}

/** Mapping problems are request errors (the user fixes the mapping, not the rows). */
function checkMapping(dataset: ImportDatasetKey, mapping: ColumnMapping): void {
  const fields = DATASETS[dataset].fields;
  const errors: Record<string, string> = {};
  for (const f of fields) {
    if (f.required && (mapping[f.key] === null || mapping[f.key] === undefined)) errors[`mapping.${f.key}`] = `اختر العمود الذي يحتوي على "${f.label}"`;
  }
  const used = new Map<number, string>();
  for (const f of fields) {
    const col = mapping[f.key];
    if (col === null || col === undefined) continue;
    const other = used.get(col);
    if (other) errors[`mapping.${f.key}`] = `نفس العمود مختار أيضاً لـ "${other}"`;
    used.set(col, f.label);
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

export async function buildPreview(q: Queryable, input: PreviewInput, todayDate: IsoDate = today()): Promise<PreviewResult> {
  checkMapping(input.dataset, input.mapping);
  const ctx = await loadContext(q, input.options, todayDate);
  const fields = DATASETS[input.dataset].fields;
  const build = BUILDERS[input.dataset];
  const mappedCols = fields.map((f) => input.mapping[f.key]).filter((c): c is number => c !== null && c !== undefined);

  const prepared: PreparedRow[] = [];
  for (const source of input.rows) {
    // Rows with nothing in the mapped columns (e.g. a notes-only line) are ignored.
    if (!mappedCols.some((c) => (source.cells[c] ?? '').trim())) continue;
    const b = new RowBuilder({ row: source.row, cells: [...source.cells] }, input.mapping, fields, ctx);
    const record = build(b);
    prepared.push({
      record: b.hasErrors ? null : record,
      preview: { row: source.row, status: 'valid', values: b.values, messages: b.messages, duplicate: null },
    });
  }

  // Duplicates: each existing record "absorbs" one identical row of the file, so
  // re-uploading a file finds every row, while two genuine identical rows in a
  // new file are both kept (the second gets a warning).
  const existing = await existingKeys(q, prepared.flatMap((p) => (p.record ? [p.record] : [])));
  const seenInFile = new Map<string, number>();
  for (const p of prepared) {
    if (!p.record) continue;
    const key = duplicateKey(p.record);
    const unique = UNIQUE_KINDS.has(p.record.kind);
    const left = existing.get(key) ?? 0;
    if (left > 0) {
      existing.set(key, left - 1);
      p.preview.duplicate = { of: 'existing', forceable: !unique };
      p.preview.messages.push({
        field: null,
        level: 'warning',
        text: unique ? 'موجود بالفعل في حسابك (لا يمكن تكراره)' : 'سجل مطابق موجود بالفعل في حسابك',
      });
    } else if (seenInFile.has(key)) {
      if (unique) {
        p.preview.messages.push({ field: null, level: 'error', text: `مكرر داخل الملف (نفس الصف ${seenInFile.get(key)})` });
        p.record = null;
      } else {
        p.preview.messages.push({ field: null, level: 'warning', text: `مطابق للصف ${seenInFile.get(key)} في الملف — سيُستورد الاثنان` });
      }
    }
    if (!seenInFile.has(key)) seenInFile.set(key, p.preview.row);
  }

  const force = new Set(input.forceRows ?? []);
  let toImport = 0;
  for (const p of prepared) {
    const msgs = p.preview.messages;
    p.preview.status = msgs.some((m) => m.level === 'error')
      ? 'error'
      : p.preview.duplicate
        ? 'duplicate'
        : msgs.some((m) => m.level === 'warning')
          ? 'warning'
          : 'valid';
    if (willImport(p, input.options, force)) toImport++;
  }

  // Names used in the file that don't exist yet (created at commit only with createMissing, and only for imported rows).
  const pendingCategories = ctx.pendingCategories;
  const pendingSources = ctx.pendingSources;

  const rows = prepared.map((p) => p.preview);
  return {
    dataset: input.dataset,
    total: rows.length,
    valid: rows.filter((r) => r.status === 'valid').length,
    warnings: rows.filter((r) => r.status === 'warning').length,
    errors: rows.filter((r) => r.status === 'error').length,
    duplicates: rows.filter((r) => r.status === 'duplicate').length,
    toImport,
    rows,
    missing: { categories: [...pendingCategories.values()], incomeSources: [...pendingSources.values()] },
    prepared,
    pending: { categories: pendingCategories, incomeSources: pendingSources },
  };
}

/** Whether a previewed row is written by the commit. */
export function willImport(p: PreparedRow, options: ImportOptions, force: Set<number>): boolean {
  if (!p.record || p.preview.status === 'error') return false;
  const dup = p.preview.duplicate;
  if (!dup) return true;
  if (!dup.forceable) return false;
  return options.duplicates === 'import' || (options.duplicates === 'review' && force.has(p.preview.row));
}

/** The API response (internal maps removed). */
export function publicPreview(p: PreviewResult): ImportPreview {
  const { prepared: _prepared, pending: _pending, ...rest } = p;
  return rest;
}
