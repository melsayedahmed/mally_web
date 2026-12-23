/**
 * Currencies: the account's main currency, which currencies its wallets and
 * cards may use, the exchange rates the user keeps, conversions (transfers
 * between currencies) and the currency a report is shown in.
 *
 * - The account's currency (settings.currency_code) is its main currency: new
 *   wallets default to it, and the features kept in one currency (loans,
 *   gold, certificates, associations, investments… — guards.requireWallet)
 *   use only its wallets. A wallet or card may also be kept in a supported
 *   currency (SUPPORTED_CURRENCIES); its currency is fixed once it has a
 *   record.
 * - Exchange rates are automatic (0143): the internal job fetches them twice a
 *   day from free public services (market-data/fx-rates.ts, fx_rates), and
 *   each account gets its own copy (exchange_rates.auto, one row per pair and
 *   day, buy = sell = mid) the first time it reads its rates after a fetch
 *   (syncAutoRates). Entries typed before stay in the history. Each entry is
 *   one pair (1 base = rate quote) effective from a date; correcting one is
 *   recorded in audit_log, and one a transfer applied can't be deleted. A
 *   transfer keeps its own copy of the rate, so nothing recorded ever changes
 *   with a rate — and every operation shows the rate to confirm or change.
 * - A conversion never uses a rate it wasn't given: the rate comes with the
 *   request — typed, or one side of a saved entry, checked against it.
 * - Reports: one currency's own amounts (default: the account's currency),
 *   or every currency consolidated into one at the rates the request gives.
 */
import {
  type ConversionFee,
  type ConversionQuote,
  type ConversionRateSide,
  type ConversionSetting,
  type ConversionSettingsInput,
  type CurrencyPair,
  type CurrencyView,
  type CurrencyViewQuery,
  type ExchangeRateCreate,
  type ExchangeRateEntry,
  type ExchangeRateUpdate,
  type FeeChoice,
  FinanceDecimal,
  FinancialRuleError,
  Money,
  type MoneyString,
  type RateChoice,
  type RateString,
  type TransferFeeRule,
  type Wallet,
  defaultRateSide,
  formatMoney,
  hasConversionFee,
  isWalletCurrency,
  normalizeRate,
  pairLabel,
  SUPPORTED_CURRENCIES,
  quoteConversion,
  ratePair,
  viewFactor,
  walletCurrencies,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { readMemo } from '../lib/read-memo';
import { NotFoundError } from '../lib/errors';
import { mapRow } from '../lib/rows';

// ---------------------------------------------------------------- the account's currencies

/** The account's main (ledger) currency. */
export async function accountCurrency(q: Queryable): Promise<string> {
  return readMemo('accountCurrency', async () => (await q.query<{ c: string }>('SELECT account_currency() AS c')).rows[0]!.c.trim());
}

/** The currency a new wallet or card may be kept in: the account's own, or a supported one. */
export async function assertWalletCurrency(q: Queryable, code: string, field = 'currency'): Promise<void> {
  const account = await accountCurrency(q);
  if (!isWalletCurrency(code, account)) {
    throw new FinancialRuleError('INVALID_INPUT', `العملة ${code} غير متاحة للمحافظ والبطاقات — المتاح: ${walletCurrencies(account).join('، ')}`, { field });
  }
}

/** Every currency the account's wallets and cards are kept in, the account's own first (it always counts). */
export async function currenciesInUse(q: Queryable): Promise<string[]> {
  return readMemo('currenciesInUse', async () => {
    const [account, { rows }] = await Promise.all([accountCurrency(q), q.query<{ c: string }>('SELECT DISTINCT currency AS c FROM wallets ORDER BY 1')]);
    return [account, ...rows.map((r) => r.c.trim()).filter((c) => c !== account)];
  });
}

// ---------------------------------------------------------------- exchange rates

const RATE_SELECT = `SELECT r.id, r.base_currency, r.quote_currency, r.effective_date::text AS effective_date,
         r.buy_rate::text AS buy_rate, r.sell_rate::text AS sell_rate, r.mid_rate::text AS mid_rate, r.notes, r.created_at, r.updated_at, (to_jsonb(r) ->> 'auto')::boolean IS TRUE AS auto,
         (SELECT count(*)::int FROM wallet_transfers t WHERE t.exchange_rate_id = r.id) AS usage_count
    FROM exchange_rates r`;

const toEntry = (row: Record<string, unknown>): ExchangeRateEntry => {
  const e = mapRow<ExchangeRateEntry>(row);
  return { ...e, baseCurrency: e.baseCurrency.trim(), quoteCurrency: e.quoteCurrency.trim(), buyRate: normalizeRate(e.buyRate), sellRate: normalizeRate(e.sellRate), midRate: e.midRate === null ? null : normalizeRate(e.midRate) };
};

/**
 * The account's copy of the automatic rates (0143): every pair of two supported currencies (written the market's
 * way, ratePair), one row per day the job fetched, from the day after the newest the account has (its latest day
 * again, which a later fetch that day may have changed) — at most a year back. Nothing to do when the account is
 * already up to date with the last fetch, or on a database before 0143.
 */
export async function syncAutoRates(q: Queryable): Promise<void> {
  return readMemo('syncAutoRates', async () => {
    const { rows: has } = await q.query<{ ok: boolean }>(`SELECT to_regclass('fx_rates') IS NOT NULL AS ok`);
    if (!has[0]?.ok) return;
    const { rows: fresh } = await q.query<{ stale: boolean }>(
      `SELECT coalesce((SELECT max(fetched_at) FROM fx_rates) > coalesce((SELECT max(updated_at) FROM exchange_rates WHERE auto), '-infinity'), false) AS stale`,
    );
    if (!fresh[0]?.stale) return;
    const account = await accountCurrency(q);
    const codes = walletCurrencies(account).filter((c) => (SUPPORTED_CURRENCIES as readonly string[]).includes(c));
    const bases: string[] = [];
    const quotes: string[] = [];
    for (let i = 0; i < codes.length; i++) {
      for (let j = i + 1; j < codes.length; j++) {
        const p = ratePair(codes[i]!, codes[j]!, account);
        bases.push(p.base);
        quotes.push(p.quote);
      }
    }
    await q.query(
      `INSERT INTO exchange_rates (base_currency, quote_currency, effective_date, buy_rate, sell_rate, mid_rate, notes, auto)
       SELECT p.base, p.quote, b.rate_date, x.r, x.r, x.r, 'تلقائي — ' || qt.source, true
         FROM unnest($1::text[], $2::text[]) AS p(base, quote)
         JOIN fx_rates b ON b.currency = p.base
         JOIN fx_rates qt ON qt.currency = p.quote AND qt.rate_date = b.rate_date
         CROSS JOIN LATERAL (SELECT round(qt.per_usd / b.per_usd, 6) AS r) x
        WHERE x.r > 0
          AND b.rate_date >= coalesce(
                (SELECT max(e.effective_date) FROM exchange_rates e WHERE e.auto AND e.base_currency = p.base AND e.quote_currency = p.quote),
                current_date - 366)
       ON CONFLICT (user_id, base_currency, quote_currency, effective_date) WHERE auto
       DO UPDATE SET buy_rate = EXCLUDED.buy_rate, sell_rate = EXCLUDED.sell_rate, mid_rate = EXCLUDED.mid_rate, notes = EXCLUDED.notes, updated_at = now()`,
      [bases, quotes],
    );
  });
}

/**
 * The history: every entry, newest effective date first (most recently recorded first on the same day). The
 * automatic ones first brought up to date. `recentAuto`: only the last 45 days of automatic entries (and each
 * pair's latest) — what the apps need to fill a rate in; the server's own conversions read them all.
 */
export async function listRates(q: Queryable, { recentAuto = false }: { recentAuto?: boolean } = {}): Promise<ExchangeRateEntry[]> {
  await syncAutoRates(q);
  const recent = recentAuto
    ? `WHERE NOT r.auto OR r.effective_date >= current_date - 45
          OR r.effective_date = (SELECT max(e.effective_date) FROM exchange_rates e WHERE e.auto AND e.base_currency = r.base_currency AND e.quote_currency = r.quote_currency)`
    : '';
  const { rows } = await q.query<Record<string, unknown>>(`${RATE_SELECT} ${recent} ORDER BY r.base_currency, r.quote_currency, r.effective_date DESC, r.created_at DESC, r.id DESC`);
  return rows.map(toEntry);
}

export async function getRate(q: Queryable, id: number): Promise<ExchangeRateEntry> {
  const { rows } = await q.query<Record<string, unknown>>(`${RATE_SELECT} WHERE r.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('سعر الصرف غير موجود');
  return toEntry(rows[0]);
}

/** A pair the account can use, written the market's way (USD/EGP, never EGP/USD). */
async function assertPair(q: Queryable, base: string, quote: string): Promise<void> {
  const account = await accountCurrency(q);
  for (const [code, field] of [
    [base, 'baseCurrency'],
    [quote, 'quoteCurrency'],
  ] as const) {
    if (!isWalletCurrency(code, account)) {
      throw new FinancialRuleError('INVALID_INPUT', `العملة ${code} غير متاحة — المتاح: ${walletCurrencies(account).join('، ')}`, { field });
    }
  }
  const pair = ratePair(base, quote, account);
  if (pair.base !== base) {
    throw new FinancialRuleError('INVALID_INPUT', `يُكتب سعر هذا الزوج ${pairLabel(pair)}: كم ${pair.quote} مقابل 1 ${pair.base}`, { field: 'baseCurrency' });
  }
}

export function createRate(db: Database, input: ExchangeRateCreate): Promise<ExchangeRateEntry> {
  return db.transaction(async (tx) => {
    await assertPair(tx, input.baseCurrency, input.quoteCurrency);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO exchange_rates (base_currency, quote_currency, effective_date, buy_rate, sell_rate, mid_rate, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [input.baseCurrency, input.quoteCurrency, input.effectiveDate, input.buyRate, input.sellRate, input.midRate, input.notes],
    );
    return getRate(tx, rows[0]!.id);
  });
}

/** Correct an entry (its pair stays). Transfers that applied it keep the rate they recorded. */
export function updateRate(db: Database, id: number, patch: ExchangeRateUpdate): Promise<ExchangeRateEntry> {
  return db.transaction(async (tx) => {
    const current = await getRate(tx, id);
    const buy = patch.buyRate ?? current.buyRate;
    const sell = patch.sellRate ?? current.sellRate;
    if (!(await ordered(tx, buy, sell))) throw new FinancialRuleError('INVALID_INPUT', 'سعر البيع لا يقل عن سعر الشراء', { field: 'sellRate' });
    await tx.query(
      `UPDATE exchange_rates SET effective_date = $2, buy_rate = $3, sell_rate = $4, mid_rate = $5, notes = $6 WHERE id = $1`,
      [id, patch.effectiveDate ?? current.effectiveDate, buy, sell, patch.midRate === undefined ? current.midRate : patch.midRate, patch.notes === undefined ? current.notes : patch.notes],
    );
    return getRate(tx, id);
  });
}

/** buy ≤ sell, compared exactly by the database (no float). */
async function ordered(q: Queryable, buy: RateString, sell: RateString): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>('SELECT $1::numeric <= $2::numeric AS ok', [buy, sell]);
  return rows[0]!.ok;
}

/** Only an entry no transfer applied: one in use stays in the history. */
export function deleteRate(db: Database, id: number): Promise<void> {
  return db.transaction(async (tx) => {
    const entry = await getRate(tx, id);
    if (entry.usageCount > 0) {
      throw new FinancialRuleError('IN_USE', `طُبق هذا السعر على ${entry.usageCount} تحويل، فيبقى في السجل — أضف سعراً جديداً بدلاً من حذفه`);
    }
    await tx.query('DELETE FROM exchange_rates WHERE id = $1', [id]);
  });
}

// ---------------------------------------------------------------- conversion settings

const SETTING_SELECT = `SELECT wallet_id, btrim(base_currency) AS base_currency, btrim(quote_currency) AS quote_currency,
         buy_rate::text AS buy_rate, sell_rate::text AS sell_rate, fee_percent::text AS fee_percent, fee_fixed, updated_at
    FROM wallet_conversion_settings`;

const toSetting = (row: Record<string, unknown>): ConversionSetting => {
  const s = mapRow<Omit<ConversionSetting, 'updatedAt'> & { updatedAt: Date | string }>(row);
  return {
    ...s,
    buyRate: s.buyRate === null ? null : normalizeRate(s.buyRate),
    sellRate: s.sellRate === null ? null : normalizeRate(s.sellRate),
    feePercent: new FinanceDecimal(s.feePercent).toFixed(),
    feeFixed: Money.of(s.feeFixed).toString(),
    updatedAt: new Date(s.updatedAt).toISOString(),
  };
};

/** Every wallet's and card's own conversion settings (a card's are on its wallet); `walletIds` narrows them. */
export async function listConversionSettings(q: Queryable, walletIds?: readonly number[]): Promise<ConversionSetting[]> {
  const { rows } = walletIds
    ? await q.query<Record<string, unknown>>(`${SETTING_SELECT} WHERE wallet_id = ANY($1::int[]) ORDER BY wallet_id, base_currency, quote_currency`, [walletIds])
    : await q.query<Record<string, unknown>>(`${SETTING_SELECT} ORDER BY wallet_id, base_currency, quote_currency`);
  return rows.map(toSetting);
}

/**
 * Replace a wallet's (or card's) conversion settings: one entry per pair,
 * each a pair of the wallet's currency with another the account can use,
 * written the market's way. An entry with no rates and no fee is removed.
 * Recorded transfers keep the rate and the fee they applied.
 */
export function replaceConversionSettings(db: Database, walletId: number, input: ConversionSettingsInput): Promise<ConversionSetting[]> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ currency: string; name: string }>('SELECT btrim(currency) AS currency, name FROM wallets WHERE id = $1', [walletId]);
    const wallet = rows[0];
    if (!wallet) throw new NotFoundError('المحفظة غير موجودة');
    const account = await accountCurrency(tx);
    const kept: string[] = [];
    for (const [i, s] of input.settings.entries()) {
      const field = `settings.${i}.baseCurrency`;
      if (s.baseCurrency !== wallet.currency && s.quoteCurrency !== wallet.currency) {
        throw new FinancialRuleError('INVALID_INPUT', `«${wallet.name}» بعملة ${wallet.currency}: إعداداتها لزوج فيه عملتها فقط`, { field });
      }
      for (const code of [s.baseCurrency, s.quoteCurrency]) {
        if (!isWalletCurrency(code, account)) throw new FinancialRuleError('INVALID_INPUT', `العملة ${code} غير متاحة — المتاح: ${walletCurrencies(account).join('، ')}`, { field });
      }
      const pair = ratePair(s.baseCurrency, s.quoteCurrency, account);
      if (pair.base !== s.baseCurrency) {
        throw new FinancialRuleError('INVALID_INPUT', `يُكتب سعر هذا الزوج ${pairLabel(pair)}: كم ${pair.quote} مقابل 1 ${pair.base}`, { field });
      }
      if (s.buyRate === null && !hasConversionFee(s)) continue;
      kept.push(`${s.baseCurrency}/${s.quoteCurrency}`);
      // Only a real change touches the row (and the audit log).
      await tx.query(
        `INSERT INTO wallet_conversion_settings (wallet_id, base_currency, quote_currency, buy_rate, sell_rate, fee_percent, fee_fixed)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (wallet_id, base_currency, quote_currency) DO UPDATE
           SET buy_rate = EXCLUDED.buy_rate, sell_rate = EXCLUDED.sell_rate, fee_percent = EXCLUDED.fee_percent, fee_fixed = EXCLUDED.fee_fixed
         WHERE (wallet_conversion_settings.buy_rate, wallet_conversion_settings.sell_rate, wallet_conversion_settings.fee_percent, wallet_conversion_settings.fee_fixed)
               IS DISTINCT FROM (EXCLUDED.buy_rate, EXCLUDED.sell_rate, EXCLUDED.fee_percent, EXCLUDED.fee_fixed)`,
        [walletId, s.baseCurrency, s.quoteCurrency, s.buyRate, s.sellRate, s.feePercent, s.feeFixed],
      );
    }
    await tx.query(`DELETE FROM wallet_conversion_settings WHERE wallet_id = $1 AND NOT ((btrim(base_currency) || '/' || btrim(quote_currency)) = ANY($2::text[]))`, [walletId, kept]);
    return listConversionSettings(tx, [walletId]);
  });
}

// ---------------------------------------------------------------- conversions

/** What a request says about a conversion (transfers and card payments). */
export interface ConversionRequest {
  /** What leaves the source, in its currency (omitted: `toAmount` converted). */
  amount?: MoneyString | undefined;
  /** What reaches the destination, in its currency (omitted = `amount` converted). */
  toAmount?: MoneyString | undefined;
  exchangeRate?: RateString | undefined;
  rateSide?: ConversionRateSide | undefined;
  exchangeRateId?: number | null | undefined;
  rateWalletId?: number | null | undefined;
  conversionFee?: MoneyString | undefined;
  /** false: no fee from the settings for this operation. */
  applyFee?: boolean | undefined;
  expectedFee?: MoneyString | undefined;
}

/** A conversion as it is recorded on the transfer. */
export interface Conversion {
  amount: MoneyString;
  toAmount: MoneyString;
  exchangeRate: RateString;
  rateBase: string;
  rateQuote: string;
  rateSide: ConversionRateSide;
  exchangeRateId: number | null;
  rateWalletId: number | null;
  /** In the paying wallet's currency; null when none. */
  fee: ConversionFee | null;
}

type Party = Pick<Wallet, 'id' | 'name' | 'currency' | 'type' | 'isCreditCard'>;

const hasConversionFields = (r: Partial<ConversionRequest>) =>
  r.exchangeRate !== undefined ||
  r.toAmount !== undefined ||
  (r.exchangeRateId !== undefined && r.exchangeRateId !== null) ||
  (r.rateWalletId !== undefined && r.rateWalletId !== null) ||
  r.rateSide !== undefined ||
  r.conversionFee !== undefined ||
  r.expectedFee !== undefined;

/** The rate a request names: a wallet's own, a saved entry's side, one typed — or, with none, whatever applies. */
function rateChoiceOf(r: ConversionRequest, from: Party, to: Party, pair: CurrencyPair): RateChoice {
  const side = r.rateSide && r.rateSide !== 'custom' ? r.rateSide : null;
  if (r.rateWalletId) return { kind: 'wallet', walletId: r.rateWalletId, side: side ?? defaultRateSide(from.currency, to.currency, pair) };
  if (r.exchangeRateId && side) return { kind: 'saved', entryId: r.exchangeRateId, side };
  if (r.exchangeRate) return { kind: 'custom', rate: r.exchangeRate };
  return { kind: 'auto' };
}

/**
 * The fee a request asks for: one entered, none (applyFee false), or —
 * otherwise — `recorded` (an edited transfer keeps the fee it applied) or the
 * settings wallet's conversion fee.
 */
export function feeChoiceOf(r: ConversionRequest, recorded?: FeeChoice): FeeChoice {
  if (r.conversionFee !== undefined) return { kind: 'manual', amount: r.conversionFee };
  if (r.applyFee === false) return { kind: 'none' };
  if (r.applyFee === true && recorded?.kind === 'none') return { kind: 'settings' };
  return recorded ?? { kind: 'settings' };
}

/** The fee a recorded transfer applied, as a choice an edit keeps. */
export function recordedFee(t: { feeAmount: string; feeRule: TransferFeeRule | null }): FeeChoice {
  if (t.feeRule) return { kind: 'rule', rule: t.feeRule };
  return Money.of(t.feeAmount).isPositive() ? { kind: 'manual', amount: t.feeAmount } : { kind: 'none' };
}

const toConversion = (c: ConversionQuote): Conversion => ({
  amount: c.amount,
  toAmount: c.toAmount,
  exchangeRate: c.rate,
  rateBase: c.pair.base,
  rateQuote: c.pair.quote,
  rateSide: c.side,
  exchangeRateId: c.exchangeRateId,
  rateWalletId: c.rateWalletId,
  fee: c.fee,
});

/** The fee the user reviewed must still be the fee: settings changed in between are shown again, never applied unseen. */
function assertExpectedFee(r: ConversionRequest, c: ConversionQuote): void {
  if (r.expectedFee === undefined || Money.of(r.expectedFee).eq(c.fee?.amount ?? '0')) return;
  const fee = c.fee ? formatMoney(c.fee.amount, { currency: c.fee.currency }) : formatMoney('0', { currency: c.fromCurrency });
  throw new FinancialRuleError('INVALID_INPUT', `رسوم التحويل أصبحت ${fee} بعد تغيير الإعدادات — راجع التحويل من جديد`, { field: 'expectedFee' });
}

/**
 * The conversion between two wallets, or null when they share a currency
 * (then no conversion field may be sent: a transfer within one currency is
 * exactly as before). Between two currencies the rate is the one the request
 * names — a wallet's own (rateWalletId), a saved entry's side, or one typed —
 * checked against what it says now; with none, the settings wallet's own
 * rate, else the saved rate in effect on `date`, else EXCHANGE_RATE_REQUIRED
 * (never assumed). The fee: one entered (conversionFee), none (applyFee
 * false), or the settings wallet's conversion fee — `fee` overrides it (an
 * edit keeps the fee rule its transfer recorded). `history` (an imported past
 * transfer): only the rate and the fee it gives.
 */
export async function resolveConversion(
  q: Queryable,
  from: Party,
  to: Party,
  r: ConversionRequest,
  date: string,
  { history = false, fee }: { history?: boolean; fee?: FeeChoice } = {},
): Promise<Conversion | null> {
  if (from.currency === to.currency) {
    if (hasConversionFields(r)) {
      throw new FinancialRuleError('INVALID_INPUT', `«${from.name}» و«${to.name}» بنفس العملة (${from.currency}) — لا يُطبق سعر صرف`, { field: 'exchangeRate' });
    }
    return null;
  }
  const pair = ratePair(from.currency, to.currency, await accountCurrency(q));
  const rate = rateChoiceOf(r, from, to, pair);
  if (history && rate.kind === 'auto') {
    throw new FinancialRuleError(
      'EXCHANGE_RATE_REQUIRED',
      `«${from.name}» بعملة ${from.currency} و«${to.name}» بعملة ${to.currency}: أدخل سعر الصرف (1 ${pair.base} = ? ${pair.quote}) أو اختر سعراً من «أسعار الصرف»`,
      { field: 'exchangeRate' },
    );
  }
  const [settings, entries] = await Promise.all([
    listConversionSettings(q, [from.id, to.id]),
    rate.kind === 'saved' || rate.kind === 'auto' ? listRates(q) : Promise.resolve([]),
  ]);
  const historyFee: FeeChoice = r.conversionFee !== undefined ? { kind: 'manual', amount: r.conversionFee } : { kind: 'none' };
  const quote = quoteConversion({
    from,
    to,
    date,
    pair,
    amount: r.amount,
    toAmount: r.toAmount,
    rate,
    fee: fee ?? (history ? historyFee : feeChoiceOf(r)),
    settings,
    entries,
    expectedRate: rate.kind === 'custom' ? undefined : r.exchangeRate,
  });
  assertExpectedFee(r, quote);
  return toConversion(quote);
}

/**
 * An edited conversion keeping the rate its transfer recorded (a later
 * change of a saved rate or of a wallet's settings never changes it): the
 * received amount is `amount` converted at it, or `toAmount` when given —
 * then one of the two must be the other's rounded conversion; the fee
 * follows `fee` (the recorded rule, unless the edit enters or drops one —
 * or turns the settings' fee on again: `settings`, the two wallets').
 */
export function conversionAt(
  from: Party,
  to: Party,
  amount: MoneyString,
  rate: Omit<Conversion, 'amount' | 'toAmount' | 'fee'>,
  toAmount: MoneyString | undefined,
  fee: FeeChoice,
  r: ConversionRequest = {},
  settings: readonly ConversionSetting[] = [],
): Conversion {
  const quote = quoteConversion({
    from,
    to,
    date: '9999-12-31',
    pair: { base: rate.rateBase, quote: rate.rateQuote },
    amount,
    toAmount,
    rate: { kind: 'custom', rate: rate.exchangeRate },
    fee,
    settings,
    entries: [],
  });
  assertExpectedFee(r, quote);
  return { ...toConversion(quote), rateSide: rate.rateSide, exchangeRateId: rate.exchangeRateId, rateWalletId: rate.rateWalletId };
}

// ---------------------------------------------------------------- report views

/**
 * A report's currency, resolved for the account: the view itself, every
 * currency in use (the account's first), and the account's currency (the
 * one the single-currency features — gold, loans, certificates… — are in).
 */
export interface ReportView extends CurrencyView {
  currencies: string[];
  account: string;
}

/**
 * The view a report request asks for. Default: the account's currency on its
 * own (exactly every report as it was, for an account in one currency).
 * Consolidated (`rates`): every currency in use needs the rate of its pair
 * with the view's currency — one missing is asked for, never assumed.
 */
export async function resolveView(q: Queryable, query: Partial<CurrencyViewQuery> = {}): Promise<ReportView> {
  const [account, currencies] = await Promise.all([accountCurrency(q), currenciesInUse(q)]);
  const currency = query.currency ?? account;
  if (!walletCurrencies(account).includes(currency) && !currencies.includes(currency)) {
    throw new FinancialRuleError('INVALID_INPUT', `لا يمكن عرض التقارير بعملة ${currency}`, { field: 'currency' });
  }
  if (!query.rates) return { currency, rates: null, currencies, account };
  const view: CurrencyView = { currency, rates: query.rates };
  for (const c of currencies) {
    if (!viewFactor(view, c)) {
      throw new FinancialRuleError('EXCHANGE_RATE_REQUIRED', `اختر سعر ${pairLabel(ratePair(c, currency, account))} لعرض الأرقام موحدة بعملة ${currency}`, { field: 'rates' });
    }
  }
  const used = query.rates.filter((r) => currencies.some((c) => c !== currency && ((r.base === c && r.quote === currency) || (r.base === currency && r.quote === c))));
  return { currency, rates: used, currencies, account };
}

/** The account's own currency on its own: the view every report had before (budgets are evaluated in it only). */
export const isAccountView = (view: ReportView) => view.rates === null && view.currency === view.account;

/** The single view of one currency (no conversion). */
export async function currencyOnly(q: Queryable, currency?: string): Promise<ReportView> {
  const [account, currencies] = await Promise.all([accountCurrency(q), currenciesInUse(q)]);
  return { currency: currency ?? account, rates: null, currencies, account };
}

/**
 * The SQL of a view: a VALUES list of the currencies it counts, each with the
 * factor its amounts are multiplied by (1 for the view's own currency, the
 * chosen rate for the others when consolidated). Joining it on a wallet's
 * currency keeps only the rows the view counts; `amount * fx.factor` puts
 * them in the view's currency. A single-currency view is the factor 1 of
 * one currency — exactly that currency's sums.
 */
export function viewJoin(view: ReportView, walletAlias: string): string {
  const rows: string[] = [];
  for (const c of new Set([view.currency, ...view.currencies])) {
    if (!/^[A-Z]{3}$/.test(c)) throw new RangeError(`Invalid currency code ${c}`);
    const f = viewFactor(view, c);
    if (f) rows.push(`('${c}', ${f.toSignificantDigits(30).toFixed()}::numeric)`);
  }
  return `JOIN (VALUES ${rows.join(', ')}) AS fx(currency, factor) ON fx.currency = ${walletAlias}.currency::text`;
}

/** Units of the view's currency for one unit of the account's currency (the single-currency features), or null when the view leaves it out. */
export const accountFactor = (view: ReportView) => viewFactor(view, view.account);

/** An amount of `currency` in the view (null when the view leaves that currency out). */
export function inView(view: ReportView, currency: string, amount: MoneyString): MoneyString | null {
  const f = viewFactor(view, currency);
  return f ? Money.of(amount).times(f).toString() : null;
}

/** For responses: which view the figures are in. */
export function viewInfo(view: ReportView) {
  return { currency: view.currency, rates: view.rates, currencies: view.currencies, account: view.account };
}
