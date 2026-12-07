/**
 * A conversion's figures, worked out the same way by the server (which
 * records them) and by the app (which shows them for review before the user
 * confirms): the rate applied, both amounts, the fee and what each wallet
 * finally loses or gains.
 *
 * Each wallet and card may keep its own conversion settings for a pair
 * (ConversionSetting): its buying and selling rates, and its conversion fee —
 * a percentage of the amount on its side plus an optional fixed fee in its
 * currency. A conversion uses the settings of one of its two wallets: a
 * card's (its issuer converts what it is paid), else the source's, else the
 * destination's — the first of them that has settings for the pair.
 *
 * The rate, unless the user picks one:
 *   that wallet's own rate → the saved rate in effect on the date (Settings →
 *   Exchange rates) → none: one has to be entered, never assumed.
 * The side follows the direction: selling the pair's base (USD → EGP) takes
 * the buying rate, buying it (EGP → USD) the selling rate.
 *
 * The fee, unless entered for the operation or skipped:
 *   amount on the settings wallet's side × percent ÷ 100 + fixed fee, to two
 *   decimals (half-up) — paid by that wallet, in its currency, and booked as
 *   an expense of it under «رسوم التحويل».
 *
 * The transfer keeps the rate and the fee rule it applied, so changing a
 * wallet's settings (or a saved rate) never changes a recorded conversion.
 */
import { FinancialRuleError } from '../errors';
import { quoteTransferFee, type TransferFeeRule } from '../engine/transfer-fee';
import { isCardWallet } from '../engine/wallet-position';
import { t } from '../i18n';
import { FinanceDecimal, Money, type MoneyString, formatMoney } from '../money';
import {
  type ConversionRateSide,
  type CurrencyPair,
  type ExchangeRateEntry,
  type RateSide,
  type RateString,
  applicableRate,
  convertAmount,
  defaultRateSide,
  isConsistentConversion,
  pairLabel,
  rateOf,
  sameRate,
  samePair,
} from './fx';

/** A wallet's (or card's) own settings for one pair (1 base = rate quote). */
export interface ConversionSetting {
  walletId: number;
  baseCurrency: string;
  quoteCurrency: string;
  /** Its own buying rate for 1 base, with the selling rate — both or neither (then the saved rates apply). */
  buyRate: RateString | null;
  sellRate: RateString | null;
  /** Percent of the amount on this wallet's side ("0" when none). */
  feePercent: string;
  /** In the wallet's currency ("0.00" when none). */
  feeFixed: MoneyString;
  updatedAt: string;
}

/** A wallet taking part in a conversion. */
export interface ConversionParty {
  id: number;
  name: string;
  currency: string;
  type: string;
  /** A credit card's ledger (its card link, from the API): the only wallet treated as a card here. */
  isCreditCard?: boolean | null;
}

export const settingFor = (settings: readonly ConversionSetting[], walletId: number, pair: CurrencyPair) =>
  settings.find((s) => s.walletId === walletId && samePair({ base: s.baseCurrency, quote: s.quoteCurrency }, pair)) ?? null;

/** Whether a setting carries a fee. */
export const hasConversionFee = (s: Pick<ConversionSetting, 'feePercent' | 'feeFixed'>) => new FinanceDecimal(s.feePercent).gt(0) || Money.of(s.feeFixed).isPositive();

/**
 * Whose settings a conversion uses: the credit card's (when one side is a
 * credit card — by its card link, never the wallet type), else the source's,
 * else the destination's — the first with settings for the pair; null when
 * neither has any.
 */
export function conversionSettingsOf(from: ConversionParty, to: ConversionParty, pair: CurrencyPair, settings: readonly ConversionSetting[]): ConversionSetting | null {
  const order = isCardWallet(to) && !isCardWallet(from) ? [to, from] : [from, to];
  for (const w of order) {
    const s = settingFor(settings, w.id, pair);
    if (s) return s;
  }
  return null;
}

/** Which rate a conversion applies. */
export type RateChoice =
  /** Whatever applies: the settings wallet's own rate, else the saved rate in effect on the date. */
  | { kind: 'auto' }
  /** A wallet's own rate (one of the two wallets). */
  | { kind: 'wallet'; walletId: number; side: RateSide }
  /** One side of a saved entry (Settings → Exchange rates). */
  | { kind: 'saved'; entryId: number; side: RateSide }
  /** A rate entered for this operation. */
  | { kind: 'custom'; rate: RateString };

/** Which fee a conversion carries. */
export type FeeChoice =
  /** The settings wallet's fee (none when it has no fee). */
  | { kind: 'settings' }
  /** None for this operation (the settings don't change). */
  | { kind: 'none' }
  /** A fee entered for this operation, in the source's currency, paid by the source. */
  | { kind: 'manual'; amount: MoneyString }
  /** A recorded rule (an edited transfer keeps the fee rule it applied). */
  | { kind: 'rule'; rule: TransferFeeRule };

export interface ConversionFee {
  amount: MoneyString;
  currency: string;
  payer: 'source' | 'destination';
  /** The paying wallet (its expense, in its currency). */
  walletId: number;
  /** The rule it was worked out with (null: entered for this operation). */
  rule: TransferFeeRule | null;
}

export interface ConversionQuote {
  pair: CurrencyPair;
  rate: RateString;
  side: ConversionRateSide;
  /** Where the rate came from. */
  rateSource: 'wallet' | 'saved' | 'custom';
  /** The wallet whose own rate it is (rateSource 'wallet'). */
  rateWalletId: number | null;
  /** The saved entry it is from (rateSource 'saved'). */
  exchangeRateId: number | null;
  /** The wallet whose settings the conversion used (its fee, and its rate when it has one); null when neither has settings. */
  settingsWalletId: number | null;
  /** Leaves the source, in its currency (without the fee). */
  amount: MoneyString;
  fromCurrency: string;
  /** Reaches the destination, in its currency (without the fee). */
  toAmount: MoneyString;
  toCurrency: string;
  fee: ConversionFee | null;
  /** All that leaves the source: amount (+ the fee when the source pays it), in its currency. */
  sourceDebit: MoneyString;
  /** What the destination keeps: toAmount (− the fee when it pays it), in its currency. */
  destinationCredit: MoneyString;
}

export interface ConversionQuoteInput {
  from: ConversionParty;
  to: ConversionParty;
  /** The operation's date (picks the saved rate in effect). */
  date: string;
  pair: CurrencyPair;
  /** What leaves the source — or, for an amount fixed on the destination (a card payment), `toAmount`. Both: they must agree at the rate. */
  amount?: MoneyString | undefined;
  toAmount?: MoneyString | undefined;
  rate: RateChoice;
  fee: FeeChoice;
  /** The settings of the two wallets (others are ignored). */
  settings: readonly ConversionSetting[];
  /** The saved rates. */
  entries: readonly Pick<ExchangeRateEntry, 'id' | 'baseCurrency' | 'quoteCurrency' | 'effectiveDate' | 'createdAt' | 'buyRate' | 'sellRate' | 'midRate'>[];
  /** The rate the user reviewed: refused when the chosen source now gives another one. */
  expectedRate?: RateString | undefined;
}

const missingRate = (i: ConversionQuoteInput) =>
  new FinancialRuleError(
    'EXCHANGE_RATE_REQUIRED',
    t('«{0}» بعملة {1} و«{2}» بعملة {3}: أدخل سعر الصرف (1 {4} = ? {5}) أو اختر سعراً من «أسعار الصرف»', [i.from.name, i.from.currency, i.to.name, i.to.currency, i.pair.base, i.pair.quote]),
    { field: 'exchangeRate' },
  );

function pickRate(i: ConversionQuoteInput, settings: ConversionSetting | null): Pick<ConversionQuote, 'rate' | 'side' | 'rateSource' | 'rateWalletId' | 'exchangeRateId'> {
  const c = i.rate;
  if (c.kind === 'custom') return { rate: c.rate, side: 'custom', rateSource: 'custom', rateWalletId: null, exchangeRateId: null };
  if (c.kind === 'wallet') {
    if (c.walletId !== i.from.id && c.walletId !== i.to.id) throw new FinancialRuleError('INVALID_REFERENCE', t('سعر المحفظة المختار ليس لإحدى محفظتي التحويل'), { field: 'rateWalletId' });
    const s = settingFor(i.settings, c.walletId, i.pair);
    const rate = s && c.side !== 'mid' ? (c.side === 'buy' ? s.buyRate : s.sellRate) : null;
    if (!rate) {
      const name = c.walletId === i.from.id ? i.from.name : i.to.name;
      throw new FinancialRuleError('INVALID_INPUT', t('لا يوجد سعر {0} محفوظ في إعدادات «{1}» — اختر سعراً آخر', [pairLabel(i.pair), name]), { field: 'rateWalletId' });
    }
    return { rate, side: c.side, rateSource: 'wallet', rateWalletId: c.walletId, exchangeRateId: null };
  }
  if (c.kind === 'saved') {
    const entry = i.entries.find((e) => e.id === c.entryId);
    if (!entry) throw new FinancialRuleError('INVALID_REFERENCE', t('سعر الصرف المختار غير موجود'), { field: 'exchangeRateId' });
    if (!samePair({ base: entry.baseCurrency, quote: entry.quoteCurrency }, i.pair)) {
      throw new FinancialRuleError('INVALID_INPUT', t('سعر الصرف المختار لزوج {0}/{1} وليس {2}', [entry.baseCurrency, entry.quoteCurrency, pairLabel(i.pair)]), { field: 'exchangeRateId' });
    }
    const rate = rateOf(entry, c.side);
    if (rate === null) throw new FinancialRuleError('INVALID_INPUT', t('لا يوجد سعر متوسط في سعر الصرف المختار'), { field: 'rateSide' });
    return { rate, side: c.side, rateSource: 'saved', rateWalletId: null, exchangeRateId: entry.id };
  }
  // auto: the settings wallet's own rate, else the saved rate in effect on the date.
  const side = defaultRateSide(i.from.currency, i.to.currency, i.pair);
  if (settings?.buyRate && settings.sellRate) {
    return { rate: side === 'buy' ? settings.buyRate : settings.sellRate, side, rateSource: 'wallet', rateWalletId: settings.walletId, exchangeRateId: null };
  }
  const entry = applicableRate(i.entries, i.pair, i.date);
  if (!entry) throw missingRate(i);
  return { rate: rateOf(entry, side)!, side, rateSource: 'saved', rateWalletId: null, exchangeRateId: entry.id };
}

/** The settings wallet's fee as a fee rule (percent of its side's amount + fixed), or null when it has none. */
export function conversionFeeRule(s: ConversionSetting, payer: 'source' | 'destination'): TransferFeeRule | null {
  if (!hasConversionFee(s)) return null;
  const percent = new FinanceDecimal(s.feePercent).gt(0) ? new FinanceDecimal(s.feePercent).toFixed() : null;
  const fixed = Money.of(s.feeFixed).isPositive() ? Money.of(s.feeFixed).toString() : null;
  return { enabled: true, method: percent ? 'percentage' : 'fixed', fixedFee: fixed, percent, perUnitFee: null, unitAmount: null, unitRounding: 'proportional', minFee: null, maxFee: null, payer };
}

function feeFrom(rule: TransferFeeRule, i: ConversionQuoteInput, amount: Money, toAmount: Money): ConversionFee | null {
  const payer = rule.payer === 'destination' ? 'destination' : 'source';
  const base = payer === 'source' ? amount : toAmount;
  const q = quoteTransferFee(rule, base.toString());
  if (!Money.of(q.fee).isPositive()) return null;
  const wallet = payer === 'source' ? i.from : i.to;
  return { amount: q.fee, currency: wallet.currency, payer, walletId: wallet.id, rule };
}

/** The conversion's figures (throws when there is no rate, or the given amounts disagree with it). */
export function quoteConversion(i: ConversionQuoteInput): ConversionQuote {
  const settings = conversionSettingsOf(i.from, i.to, i.pair, i.settings);
  const picked = pickRate(i, settings);
  if (i.expectedRate !== undefined && !sameRate(i.expectedRate, picked.rate)) {
    throw new FinancialRuleError('INVALID_INPUT', t('السعر المرسل ({0}) لا يطابق السعر المحفوظ ({1}) — حدّث الصفحة واختر السعر من جديد', [i.expectedRate, picked.rate]), { field: 'exchangeRate' });
  }
  const p = i.pair;
  let amount: Money;
  let toAmount: Money;
  if (i.amount !== undefined) {
    amount = Money.of(i.amount);
    const computed = convertAmount(i.amount, i.from.currency, i.to.currency, picked.rate, p);
    toAmount = computed;
    if (i.toAmount !== undefined) {
      if (!isConsistentConversion(i.amount, i.from.currency, i.toAmount, i.to.currency, picked.rate, p)) {
        throw new FinancialRuleError(
          'INVALID_INPUT',
          t('المبلغ المستلم ({0}) لا يطابق {1} بسعر {2} — المتوقع {3}', [formatMoney(i.toAmount, { currency: i.to.currency }), formatMoney(i.amount, { currency: i.from.currency }), picked.rate, formatMoney(computed.toString(), { currency: i.to.currency })]),
          { field: 'toAmount' },
        );
      }
      toAmount = Money.of(i.toAmount);
    }
  } else if (i.toAmount !== undefined) {
    toAmount = Money.of(i.toAmount);
    amount = convertAmount(i.toAmount, i.to.currency, i.from.currency, picked.rate, p);
  } else {
    throw new RangeError('A conversion needs an amount');
  }
  if (!toAmount.isPositive() || !amount.isPositive()) {
    throw new FinancialRuleError('INVALID_INPUT', t('المبلغ بعد التحويل أقل من {0} — زِد المبلغ', [formatMoney('0.01', { currency: (toAmount.isPositive() ? i.from : i.to).currency })]), { field: 'amount' });
  }

  let fee: ConversionFee | null = null;
  const f = i.fee;
  if (f.kind === 'manual') {
    fee = Money.of(f.amount).isPositive() ? { amount: Money.of(f.amount).toString(), currency: i.from.currency, payer: 'source', walletId: i.from.id, rule: null } : null;
  } else if (f.kind === 'rule') {
    fee = feeFrom(f.rule, i, amount, toAmount);
  } else if (f.kind === 'settings' && settings) {
    const rule = conversionFeeRule(settings, settings.walletId === i.from.id ? 'source' : 'destination');
    fee = rule ? feeFrom(rule, i, amount, toAmount) : null;
  }
  return {
    pair: p,
    ...picked,
    settingsWalletId: settings?.walletId ?? null,
    amount: amount.toString(),
    fromCurrency: i.from.currency,
    toAmount: toAmount.toString(),
    toCurrency: i.to.currency,
    fee,
    sourceDebit: fee?.payer === 'source' ? amount.plus(fee.amount).toString() : amount.toString(),
    destinationCredit: fee?.payer === 'destination' ? toAmount.minus(fee.amount).toString() : toAmount.toString(),
  };
}
