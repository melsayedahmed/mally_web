/**
 * A conversion (a transfer or card payment between wallets of two
 * currencies): where its rate comes from, its fee, and every figure — shown
 * exactly as the server will record them (both work them out with
 * quoteConversion), and reviewed before the user confirms.
 *
 * The rate, unless the user picks another: the own rate of the wallet or
 * card whose settings apply (the card's, else the source's, else the
 * destination's), else the saved rate in effect on the operation's date
 * (Settings → Exchange rates), else none — one has to be entered, never
 * assumed. The side follows the direction (selling the pair's base takes the
 * bank's buying rate, buying it its selling rate). The fee: that wallet's
 * conversion fee (percent + fixed, in its currency), none, or one entered for
 * this operation (in the source's currency). An edit keeps the rate and fee
 * rule its transfer recorded unless others are chosen.
 */
import { formatPercent } from '@pfm/shared';
import {
  type ConversionParty,
  type ConversionQuote,
  type ConversionRateSide,
  type ConversionSetting,
  type CurrencyPair,
  type ExchangeRateEntry,
  type FeeChoice,
  FinanceDecimal,
  Money,
  RATE_SIDES,
  type RateChoice,
  type RateSide,
  type TransferFeeRule,
  applicableRate,
  conversionSettingsOf,
  convertAmount,
  defaultRateSide,
  isValidRate,
  normalizeRate,
  pairLabel,
  quoteConversion,
  rateOf,
  ratePair,
  settingFor,
  t,
} from '@pfm/shared';
import { ArrowLeft, ArrowLeftRight, Info, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { pageCurrency } from '../../lib/locale';
import { maskAmountsInText, usePrivacy } from '../../lib/privacy';
import { useConversionSettings, useExchangeRates } from './hooks';

export interface ConversionValue {
  /** Where the rate comes from: whatever applies, the transfer's recorded one (an edit), a wallet's own, a saved entry, or typed. */
  source: 'auto' | 'recorded' | 'wallet' | 'saved' | 'custom';
  walletId: number | null;
  entryId: number | null;
  /** null: the side usual for the direction. */
  side: RateSide | null;
  customRate: string;
  /** The settings' fee, none, one entered (feeAmount, in the source's currency), or the transfer's recorded one (an edit). */
  fee: 'settings' | 'none' | 'manual' | 'recorded';
  feeAmount: string;
}

export const emptyConversion = (): ConversionValue => ({ source: 'auto', walletId: null, entryId: null, side: null, customRate: '', fee: 'settings', feeAmount: '' });

/** What a recorded conversion applied (an edit keeps it unless another is chosen). */
export interface RecordedConversion {
  exchangeRate: string | null;
  rateBase: string | null;
  rateQuote: string | null;
  rateSide: ConversionRateSide | null;
  exchangeRateId: number | null;
  rateWalletId: number | null;
  feeAmount: string;
  feeRule: TransferFeeRule | null;
}

/** An edit starts from what the transfer recorded. */
export const conversionOf = (r: RecordedConversion): ConversionValue => ({ ...emptyConversion(), source: r.exchangeRate ? 'recorded' : 'auto', fee: r.exchangeRate ? 'recorded' : 'settings' });

export const SIDE_LABELS: Record<ConversionRateSide, string> = {
  buy: t('سعر شراء البنك'),
  sell: t('سعر بيع البنك'),
  mid: t('السعر المرجعي'),
  custom: t('سعر آخر'),
};

/** "1 USD = ? EGP", kept left to right inside Arabic text (a left-to-right isolate). */
export const rateFormula = (p: CurrencyPair) => `⁦1 ${p.base} = ? ${p.quote}⁩`;

/** The other amount of a conversion, as recorded (null until the amount and the rate are known). */
export function convertedAmount(amount: string, from: string, to: string, rate: string | null, pair: CurrencyPair): string | null {
  if (!rate || !Money.isValid(amount) || !Money.of(amount).isPositive()) return null;
  return convertAmount(amount, from, to, rate, pair).toString();
}

const recordedFeeChoice = (r: RecordedConversion): FeeChoice =>
  r.feeRule ? { kind: 'rule', rule: r.feeRule } : Money.of(r.feeAmount).isPositive() ? { kind: 'manual', amount: r.feeAmount } : { kind: 'none' };

export interface ConversionState {
  quote: ConversionQuote | null;
  /** Why there are no figures yet (no rate, amounts that disagree…); null while the amount is missing. */
  problem: string | null;
  pair: CurrencyPair;
  settings: ConversionSetting[];
  entries: ExchangeRateEntry[];
  /** The settings that apply (its wallet's fee, and its rate when it has one). */
  applied: ConversionSetting | null;
  /** An edit keeping the recorded rate. */
  keepsRecorded: boolean;
}

/**
 * The figures of a conversion between `from` and `to`. `amount` is what the
 * form asks for: what leaves the source (`amountIn` 'source', transfers) or
 * what reaches the destination (a card payment).
 */
export function useConversion({
  from,
  to,
  date,
  amount,
  amountIn = 'source',
  value,
  recorded,
}: {
  /** Missing, or of one currency: no conversion (the hooks still run). */
  from: ConversionParty | undefined;
  to: ConversionParty | undefined;
  date: string;
  amount: string;
  amountIn?: 'source' | 'destination';
  value: ConversionValue;
  recorded?: RecordedConversion | undefined;
}): ConversionState {
  const rates = useExchangeRates();
  const conversionSettings = useConversionSettings();
  const settings = conversionSettings.data ?? [];
  if (!from || !to || from.currency === to.currency) {
    return { quote: null, problem: null, pair: { base: from?.currency ?? '', quote: to?.currency ?? '' }, settings, entries: [], applied: null, keepsRecorded: false };
  }
  const recordedPair = recorded?.exchangeRate && recorded.rateBase && recorded.rateQuote && new Set([from.currency, to.currency, recorded.rateBase, recorded.rateQuote]).size === 2;
  const keepsRecorded = value.source === 'recorded' && !!recordedPair;
  const pair = keepsRecorded ? { base: recorded!.rateBase!, quote: recorded!.rateQuote! } : ratePair(from.currency, to.currency, pageCurrency());
  const entries = (rates.data ?? []).filter((e) => e.baseCurrency === pair.base && e.quoteCurrency === pair.quote);
  const applied = conversionSettingsOf(from, to, pair, settings);
  const state = { pair, settings, entries, applied, keepsRecorded };
  if (!Money.isValid(amount) || !Money.of(amount).isPositive() || !rates.data || !conversionSettings.data) return { ...state, quote: null, problem: null };

  const usual = defaultRateSide(from.currency, to.currency, pair);
  let rate: RateChoice | null;
  if (keepsRecorded) rate = { kind: 'custom', rate: recorded!.exchangeRate! };
  else if (value.source === 'wallet' && value.walletId) rate = { kind: 'wallet', walletId: value.walletId, side: value.side ?? usual };
  else if (value.source === 'saved' && value.entryId) rate = { kind: 'saved', entryId: value.entryId, side: value.side ?? usual };
  else if (value.source === 'custom') rate = isValidRate(value.customRate.trim()) ? { kind: 'custom', rate: normalizeRate(value.customRate.trim()) } : null;
  else rate = { kind: 'auto' };
  if (!rate) return { ...state, quote: null, problem: t('أدخل سعر الصرف لهذه العملية') };

  const fee: FeeChoice =
    value.fee === 'recorded' && recorded
      ? recordedFeeChoice(recorded)
      : value.fee === 'none'
        ? { kind: 'none' }
        : value.fee === 'manual'
          ? { kind: 'manual', amount: Money.isValid(value.feeAmount) && !Money.of(value.feeAmount).isNegative() ? value.feeAmount : '0' }
          : { kind: 'settings' };
  try {
    const quote = quoteConversion({ from, to, date, pair, ...(amountIn === 'source' ? { amount } : { toAmount: amount }), rate, fee, settings, entries });
    // An edit keeping its rate shows it as recorded (its side and where it came from).
    return { ...state, problem: null, quote: keepsRecorded ? { ...quote, side: recorded!.rateSide ?? 'custom', exchangeRateId: recorded!.exchangeRateId, rateWalletId: recorded!.rateWalletId, rateSource: recorded!.rateWalletId ? 'wallet' : recorded!.exchangeRateId ? 'saved' : 'custom' } : quote };
  } catch (err) {
    return { ...state, quote: null, problem: err instanceof Error ? err.message : t('تعذر حساب التحويل') };
  }
}

/**
 * The API fields of a conversion: the rate reviewed (the source it came from,
 * so the server checks it still is that), the fee choice, and the fee
 * reviewed (expectedFee). An edit keeping its recorded rate sends no rate.
 */
export function conversionPayload(v: ConversionValue, state: ConversionState, editing = false) {
  const q = state.quote;
  const rate =
    !q || state.keepsRecorded
      ? {}
      : q.rateSource === 'wallet'
        ? { rateWalletId: q.rateWalletId!, rateSide: q.side, exchangeRate: q.rate }
        : q.rateSource === 'saved'
          ? { exchangeRateId: q.exchangeRateId!, rateSide: q.side, exchangeRate: q.rate }
          : { exchangeRate: q.rate, rateSide: 'custom' as const };
  const fee =
    v.fee === 'manual'
      ? { conversionFee: Money.isValid(v.feeAmount) ? v.feeAmount.trim() : '0' }
      : v.fee === 'none'
        ? { applyFee: false }
        : v.fee === 'settings' && editing
          ? { applyFee: true }
          : {};
  return { ...rate, ...fee, ...(q ? { expectedFee: q.fee?.amount ?? '0' } : {}) };
}

/** "1% + 5.00 ج.م" — a fee rule in one line. */
function feeRuleText(rule: TransferFeeRule | null, currency: string): string | null {
  if (!rule) return null;
  const parts: string[] = [];
  if (rule.percent && new FinanceDecimal(rule.percent).gt(0)) parts.push(formatPercent(new FinanceDecimal(rule.percent).toFixed(), { maximumFractionDigits: 6 }));
  if (rule.fixedFee && Money.of(rule.fixedFee).isPositive()) parts.push(formatMoney(rule.fixedFee, { currency }));
  return parts.length ? parts.join(' + ') : null;
}

/** Where the rate came from, in words. */
function rateSourceText(q: ConversionQuote, names: Map<number, string>, entries: readonly ExchangeRateEntry[], keepsRecorded: boolean): string {
  const side = SIDE_LABELS[q.side];
  if (keepsRecorded) return t('السعر المسجل لهذا التحويل · {0}', [side]);
  if (q.rateSource === 'wallet') return t('{0} في إعدادات «{1}»', [side, names.get(q.rateWalletId!) ?? '']);
  if (q.rateSource === 'saved') {
    const e = entries.find((x) => x.id === q.exchangeRateId);
    return t('{0} من «أسعار الصرف» ({1})', [side, e ? formatDate(e.effectiveDate) : '']);
  }
  return t('سعر أدخلته لهذه العملية');
}

/** Every figure of a conversion: original amount, currency, rate (and where it came from), fee, and final amounts. */
export function ConversionSummary({ state, from, to, className }: { state: ConversionState; from: ConversionParty; to: ConversionParty; className?: string }) {
  const q = state.quote;
  const names = new Map([
    [from.id, from.name],
    [to.id, to.name],
  ]);
  const hidden = usePrivacy();
  if (!q) return null;
  const feeWallet = q.fee ? names.get(q.fee.walletId) : null;
  // The rule's fixed fee is an amount: hidden with the others in privacy mode.
  const ruleText = q.fee ? feeRuleText(q.fee.rule, q.fee.currency) : null;
  const rule = ruleText && hidden ? maskAmountsInText(ruleText) : ruleText;
  const row = 'contents';
  return (
    <dl aria-live="polite" className={cn('grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1.5 rounded-lg bg-white p-3 text-[13px] dark:bg-slate-900', className)}>
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">{t('المبلغ الأصلي')}</dt>
        <dd className="text-end font-semibold">
          <MoneyText value={q.amount} currency={q.fromCurrency} />
        </dd>
      </div>
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">
          {t('السعر المطبق')}
          <span className="block text-[11px] text-slate-500">{rateSourceText(q, names, state.entries, state.keepsRecorded)}</span>
        </dt>
        <dd className="num text-end font-semibold" dir="ltr">
          1 {q.pair.base} = {q.rate} {q.pair.quote}
        </dd>
      </div>
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">{t('المبلغ بعد التحويل')}</dt>
        <dd className="text-end font-semibold">
          <MoneyText value={q.toAmount} currency={q.toCurrency} />
        </dd>
      </div>
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">
          {t('رسوم التحويل بين العملات')}
          {q.fee && (
            <span className="block text-[11px] text-slate-500">
              {rule ? t('{0} — تتحملها «{1}»', [rule, feeWallet ?? '']) : t('مُدخلة لهذه العملية — تتحملها «{0}»', [feeWallet ?? ''])}
            </span>
          )}
        </dt>
        <dd className="text-end font-semibold">{q.fee ? <MoneyText value={q.fee.amount} currency={q.fee.currency} /> : t('بدون')}</dd>
      </div>
      <div className="col-span-2 my-0.5 border-t border-slate-100 dark:border-slate-800" />
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">{t('إجمالي الخصم من «{0}»', [from.name])}</dt>
        <dd className="text-end font-bold">
          <MoneyText value={q.sourceDebit} currency={q.fromCurrency} />
        </dd>
      </div>
      <div className={row}>
        <dt className="text-slate-600 dark:text-slate-400">{t('يصل إلى «{0}» صافياً', [to.name])}</dt>
        <dd className="text-end font-bold">
          <MoneyText value={q.destinationCredit} currency={q.toCurrency} />
        </dd>
      </div>
    </dl>
  );
}

/** The review before a conversion is confirmed: every figure, the balances after, and that they are kept as they are. */
export function ConversionReview({
  state,
  from,
  to,
  balances,
}: {
  state: ConversionState;
  from: ConversionParty;
  to: ConversionParty;
  /** Each wallet's balance now and after (new operations only). */
  balances?: { name: string; currency: string; before: string; after: string }[];
}) {
  return (
    <div className="flex flex-col gap-3" role="region" aria-label={t('مراجعة التحويل بين العملات')}>
      <p className="flex items-start gap-2 rounded-xl bg-sky-50 p-3 text-xs leading-5 text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
        <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('راجع التحويل قبل التأكيد. يُحفظ السعر والرسوم مع العملية كما هي، ولا يغيّرها أي تعديل لاحق في الإعدادات أو أسعار الصرف.')}
      </p>
      <ConversionSummary state={state} from={from} to={to} className="border border-slate-200 dark:border-slate-700" />
      {balances && balances.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/50">
          <p className="mb-2 text-xs font-medium text-slate-500">{t('الأرصدة بعد العملية')}</p>
          {balances.map((b) => (
            <div key={b.name} className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 py-0.5">
              <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{b.name}</span>
              <span className="flex items-center gap-2">
                <MoneyText value={b.before} currency={b.currency} className="text-slate-400" />
                <ArrowLeft className="size-3.5 text-slate-400" aria-hidden />
                <MoneyText value={b.after} currency={b.currency} colored={b.after.startsWith('-')} className="font-semibold" />
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ConversionFields({
  from,
  to,
  value,
  onChange,
  state,
  editing = false,
  recordedHasFee = false,
  errors = {},
}: {
  from: ConversionParty;
  to: ConversionParty;
  value: ConversionValue;
  onChange: (v: ConversionValue) => void;
  state: ConversionState;
  /** An edit (its recorded rate and fee can be kept). */
  editing?: boolean;
  /** The edited transfer recorded a fee. */
  recordedHasFee?: boolean;
  errors?: Record<string, string>;
}) {
  const { pair, entries, applied, quote } = state;
  const usual = defaultRateSide(from.currency, to.currency, pair);
  const set = (patch: Partial<ConversionValue>) => onChange({ ...value, ...patch });
  // The rates the user can pick: each wallet's own, each saved entry, or one typed.
  const own = [from, to].map((w) => ({ w, s: settingFor(state.settings, w.id, pair) })).filter((x) => x.s?.buyRate && x.s.sellRate);
  const names = new Map([
    [from.id, from.name],
    [to.id, to.name],
  ]);
  const effective = quote && !state.keepsRecorded ? (quote.rateSource === 'wallet' ? `w${quote.rateWalletId}` : quote.rateSource === 'saved' ? `e${quote.exchangeRateId}` : 'custom') : null;
  const selected = value.source === 'recorded' && state.keepsRecorded ? 'recorded' : value.source === 'auto' ? (effective ?? 'auto') : value.source === 'wallet' ? `w${value.walletId}` : value.source === 'saved' ? `e${value.entryId}` : 'custom';
  const choose = (key: string) => {
    if (key === 'recorded') return set({ source: 'recorded' });
    if (key === 'custom') return set({ source: 'custom', side: null });
    if (key.startsWith('w')) return set({ source: 'wallet', walletId: Number(key.slice(1)), entryId: null });
    if (key.startsWith('e')) return set({ source: 'saved', entryId: Number(key.slice(1)), walletId: null });
    set({ source: 'auto' });
  };
  const sideOptions: { side: RateSide; rate: string | null }[] =
    quote && !state.keepsRecorded && quote.rateSource === 'wallet'
      ? (['buy', 'sell'] as const).map((s) => {
          const ws = settingFor(state.settings, quote.rateWalletId!, pair);
          return { side: s, rate: s === 'buy' ? (ws?.buyRate ?? null) : (ws?.sellRate ?? null) };
        })
      : quote && !state.keepsRecorded && quote.rateSource === 'saved'
        ? RATE_SIDES.map((s) => {
            const e = entries.find((x) => x.id === quote.exchangeRateId);
            return { side: s, rate: e ? rateOf(e, s) : null };
          }).filter((x) => x.rate !== null)
        : [];
  const pickSide = (s: RateSide) => (quote?.rateSource === 'wallet' ? set({ source: 'wallet', walletId: quote.rateWalletId, side: s }) : set({ source: 'saved', entryId: quote?.exchangeRateId ?? null, side: s }));
  const appliedFee = applied && (new FinanceDecimal(applied.feePercent).gt(0) || Money.of(applied.feeFixed).isPositive());
  const appliedName = applied ? names.get(applied.walletId) : null;
  const latest = applicableRate(entries, pair, '9999-12-31');

  return (
    <div className="flex flex-col gap-3 rounded-xl border border-sky-200 bg-sky-50/60 p-3 dark:border-sky-900/60 dark:bg-sky-950/20">
      <p className="flex items-start gap-2 text-xs leading-5 text-sky-900 dark:text-sky-200">
        <ArrowLeftRight className="mt-0.5 size-4 shrink-0" aria-hidden />
        {t('تحويل بين عملتين: «{0}» بعملة {1} و«{2}» بعملة {3}. السعر من إعدادات المحفظة أو البطاقة، وإلا من «أسعار الصرف» — لا يُفترض أي سعر.', [from.name, from.currency, to.name, to.currency])}
      </p>

      <SelectField label={t('مصدر سعر الصرف ({0})', [pairLabel(pair)])} value={selected} onChange={(e) => choose(e.target.value)}>
        {editing && state.keepsRecorded && <option value="recorded">{t('السعر المسجل لهذا التحويل')}</option>}
        {editing && !state.keepsRecorded && value.source === 'recorded' && <option value="recorded">{t('السعر المسجل لهذا التحويل')}</option>}
        {!effective && value.source === 'auto' && <option value="auto">{t('لا يوجد سعر — اختر أو أدخل سعراً')}</option>}
        {own.map(({ w, s }) => (
          <option key={`w${w.id}`} value={`w${w.id}`}>
            {t('إعدادات «{0}» — شراء {1} · بيع {2}', [w.name, s!.buyRate!, s!.sellRate!])}
          </option>
        ))}
        {entries.map((e) => (
          <option key={`e${e.id}`} value={`e${e.id}`}>
            {t('أسعار الصرف {0} — شراء {1} · بيع {2}', [formatDate(e.effectiveDate), e.buyRate, e.sellRate])}
            {e.midRate ? t(' · مرجعي {0}', [e.midRate]) : ''}
          </option>
        ))}
        <option value="custom">{t('سعر آخر لهذه العملية')}</option>
      </SelectField>
      {value.source === 'auto' && quote && (
        <p className="-mt-1.5 text-[11px] text-slate-500">
          {quote.rateSource === 'wallet' ? t('سعر «{0}» الخاص — يُطبق تلقائياً.', [names.get(quote.rateWalletId!) ?? '']) : t('أحدث سعر ساري في تاريخ العملية — لا يوجد سعر خاص في إعدادات المحفظة أو البطاقة.')}
        </p>
      )}
      {own.length === 0 && entries.length === 0 && (
        <p role="note" className="flex items-start gap-2 rounded-lg bg-amber-50 p-2.5 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
          <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span>
            {t('لا يوجد سعر محفوظ لـ {0}. أدخل سعر هذه العملية، أو أضف السعر من', [pairLabel(pair)])}{' '}
            <Link to="/settings/preferences#exchange-rates" className="font-semibold underline">
              {t('أسعار الصرف')}
            </Link>
            .
          </span>
        </p>
      )}
      {latest && quote?.rateSource === 'saved' && quote.exchangeRateId !== latest.id && !state.keepsRecorded && (
        <p className="-mt-1.5 text-[11px] text-amber-700 dark:text-amber-300">{t('سعر أقدم من أحدث سعر محفوظ')}</p>
      )}

      {sideOptions.length > 0 && (
        <div role="radiogroup" aria-label={t('أي سعر')} className="flex flex-wrap gap-1.5">
          {sideOptions.map(({ side, rate }) => (
            <button
              key={side}
              type="button"
              role="radio"
              aria-checked={quote?.side === side}
              onClick={() => pickSide(side)}
              className={cn(
                'min-h-10 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                quote?.side === side ? 'border-sky-600 bg-sky-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
              )}
            >
              {SIDE_LABELS[side]} <span className="num">{rate}</span>
              {side === usual && <span className="ms-1 font-normal opacity-80">{t('(المعتاد لهذا الاتجاه)')}</span>}
            </button>
          ))}
        </div>
      )}

      {value.source === 'custom' && (
        <TextField
          label={t('سعر الصرف: {0}', [rateFormula(pair)])}
          required
          inputMode="decimal"
          dir="ltr"
          value={value.customRate}
          onChange={(e) => set({ customRate: e.target.value })}
          error={errors.exchangeRate}
          placeholder="48.50"
        />
      )}
      {value.source !== 'custom' && errors.exchangeRate && <p className="text-xs text-rose-600">{errors.exchangeRate}</p>}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[13px] font-semibold text-slate-700 dark:text-slate-300">{t('رسوم التحويل بين العملات')}</legend>
        <div role="radiogroup" aria-label={t('رسوم التحويل بين العملات')} className="flex flex-wrap gap-1.5">
          {(
            [
              ...(editing ? [['recorded', recordedHasFee ? t('الرسوم المسجلة') : t('كما سُجلت (بدون رسوم)')] as const] : []),
              // An edit can turn the settings' fee on only where it recorded none (one it recorded stays its own).
              ...(!editing || !recordedHasFee ? [['settings', appliedFee ? t('رسوم «{0}»', [appliedName ?? '']) : t('حسب الإعدادات')] as const] : []),
              ['manual', t('رسوم أخرى')] as const,
              ['none', t('بدون رسوم')] as const,
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={value.fee === k}
              onClick={() => set({ fee: k })}
              className={cn(
                'min-h-10 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors',
                value.fee === k ? 'border-sky-600 bg-sky-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:border-sky-300 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200',
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {value.fee === 'settings' && !appliedFee && <p className="text-[11px] text-slate-500">{t('لا توجد رسوم تحويل بين العملات في إعدادات «{0}» أو «{1}».', [from.name, to.name])}</p>}
        {value.fee === 'manual' && (
          <MoneyField
            label={t('رسوم هذه العملية')}
            currency={from.currency}
            value={value.feeAmount}
            onChange={(e) => set({ feeAmount: e.target.value })}
            error={errors.conversionFee}
            hint={t('تُخصم من «{0}» بعملتها وتُسجل مصروفاً تحت «رسوم التحويل» — بدلاً من رسوم الإعدادات.', [from.name])}
          />
        )}
        {errors.expectedFee && <p className="text-xs text-rose-600">{errors.expectedFee}</p>}
      </fieldset>

      {state.problem && <p className="rounded-lg bg-rose-50 p-2.5 text-xs text-rose-700 dark:bg-rose-950/40 dark:text-rose-300">{state.problem}</p>}
      <ConversionSummary state={state} from={from} to={to} />
      {errors.toAmount && <p className="text-xs text-rose-600">{errors.toAmount}</p>}
    </div>
  );
}
