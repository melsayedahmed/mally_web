/**
 * Which currency the reports show (dashboard, monthly / annual / financial
 * reports, the month's income and expenses).
 *
 * - One currency at a time, each with its own figures — the default is the
 *   account's currency, exactly the reports as they were. Amounts of two
 *   currencies are never added.
 * - Consolidated (optional): every currency in one, at rates the user picks
 *   explicitly — one side of a saved rate, or a typed rate — never assumed.
 *   The converted figures are reporting values only (a banner says so, with
 *   the rate); the records keep their own amounts and currencies.
 * The choice is remembered on this device (a convenience: it can always be
 * changed, and the server checks the rates it is given).
 */
import {
  type ConversionRateSide,
  type ExchangeRateEntry,
  type PairRate,
  RATE_SIDES,
  type RateSide,
  type ReportViewInfo,
  formatPairRates,
  isValidRate,
  normalizeRate,
  pairLabel,
  rateOf,
  ratePair,
  t,
} from '@pfm/shared';
import { Info, Layers } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { pageCurrency } from '../../lib/locale';
import { readStored, writeStored } from '../../lib/storage';
import { SIDE_LABELS } from './ConversionFields';
import { useCurrencies, useExchangeRates } from './hooks';

/** The rate chosen for one other currency of a consolidated view. */
export interface ViewRateChoice {
  entryId: number | null;
  side: ConversionRateSide;
  customRate: string;
}

export interface ViewChoice {
  /** The single currency shown (null: the account's). */
  currency: string | null;
  consolidated: boolean;
  /** The consolidated view's currency (null: the account's). */
  base: string | null;
  /** Per other currency (its code): the rate chosen for it. */
  rates: Record<string, ViewRateChoice>;
}

const KEY = 'pfm.reportCurrencyView';
const EMPTY: ViewChoice = { currency: null, consolidated: false, base: null, rates: {} };

function load(): ViewChoice {
  const v = readStored<Partial<ViewChoice> | null>(KEY, null);
  if (!v || typeof v !== 'object') return EMPTY;
  return {
    currency: typeof v.currency === 'string' ? v.currency : null,
    consolidated: v.consolidated === true,
    base: typeof v.base === 'string' ? v.base : null,
    rates: v.rates && typeof v.rates === 'object' ? v.rates : {},
  };
}

let choice: ViewChoice = load();
const listeners = new Set<() => void>();
export function setViewChoice(next: ViewChoice): void {
  choice = next;
  writeStored(KEY, next);
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const currentChoice = () => choice;

/** The rate a choice stands for (null until there is one). */
function rateOfChoice(c: ViewRateChoice | undefined, entries: readonly ExchangeRateEntry[] | undefined): string | null {
  if (!c) return null;
  if (c.side === 'custom') return isValidRate(c.customRate.trim()) ? normalizeRate(c.customRate.trim()) : null;
  const e = entries?.find((x) => x.id === c.entryId);
  return e ? rateOf(e, c.side as RateSide) : null;
}

export interface CurrencyViewState {
  choice: ViewChoice;
  set: (next: ViewChoice) => void;
  /** Every currency in use (the account's first); one: the bar is not shown. */
  currencies: string[];
  account: string;
  /** The currency the figures are in. */
  currency: string;
  /** Consolidated and complete (every other currency has its rate). */
  consolidated: boolean;
  /** The rates sent, each with where it came from (for the banner). */
  rates: (PairRate & { label: string })[];
  /** Pairs still without a rate (consolidated chosen but not complete). */
  missing: string[];
  /** Query parameters for the report endpoints. */
  params: { currency?: string; rates?: string };
}

export function useCurrencyView(): CurrencyViewState {
  const current = useSyncExternalStore(subscribe, currentChoice, currentChoice);
  const currencies = useCurrencies();
  const entries = useExchangeRates();
  const account = currencies.data?.account ?? pageCurrency();
  const inUse = currencies.data?.inUse ?? [account];
  const single = current.currency && inUse.includes(current.currency) ? current.currency : account;
  const base = current.base && inUse.includes(current.base) ? current.base : account;
  const others = inUse.filter((c) => c !== base);
  const rates: CurrencyViewState['rates'] = [];
  const missing: string[] = [];
  if (current.consolidated && inUse.length > 1) {
    for (const c of others) {
      const pair = ratePair(c, base, account);
      const chosen = current.rates[c];
      const rate = rateOfChoice(chosen, entries.data);
      if (!rate) {
        missing.push(pairLabel(pair));
        continue;
      }
      const entry = chosen?.side !== 'custom' ? entries.data?.find((e) => e.id === chosen?.entryId) : undefined;
      rates.push({ ...pair, rate, label: entry ? `${SIDE_LABELS[chosen!.side]} · ${formatDate(entry.effectiveDate)}` : SIDE_LABELS.custom });
    }
  }
  const consolidated = current.consolidated && inUse.length > 1 && missing.length === 0;
  const currency = consolidated ? base : single;
  return {
    choice: current,
    set: setViewChoice,
    currencies: inUse,
    account,
    currency,
    consolidated,
    rates,
    missing,
    params: consolidated ? { currency: base, rates: formatPairRates(rates) } : currency === account ? {} : { currency },
  };
}

/** The view the figures of a response are in (the server's own account of it). */
export const viewOf = (v: ReportViewInfo | undefined, fallback: CurrencyViewState) => v?.currency ?? fallback.currency;

// ---------------------------------------------------------------- the bar

/**
 * Choose the rate of one other currency of the consolidated view: a saved
 * rate (its date, then which of its rates) or a typed one. Nothing is chosen
 * until the user chooses (no rate is assumed).
 */
function RatePicker({ from, base, value, onChange }: { from: string; base: string; value: ViewRateChoice | undefined; onChange: (v: ViewRateChoice) => void }) {
  const entries = useExchangeRates();
  const pair = ratePair(from, base, pageCurrency());
  const list = (entries.data ?? []).filter((e) => e.baseCurrency === pair.base && e.quoteCurrency === pair.quote);
  const entry = value && value.side !== 'custom' ? list.find((e) => e.id === value.entryId) : undefined;
  const sides = entry ? RATE_SIDES.filter((s) => rateOf(entry, s) !== null) : [];
  const source = !value ? '' : value.side === 'custom' ? 'custom' : String(value.entryId ?? '');
  const control = 'h-10 rounded-lg border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-900';
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="font-semibold text-slate-700 dark:text-slate-200">{pairLabel(pair)}</span>
      <select
        aria-label={t('سعر {0}', [pairLabel(pair)])}
        className={control}
        value={source}
        onChange={(e) => {
          const v = e.target.value;
          if (v === 'custom') onChange({ entryId: null, side: 'custom', customRate: value?.customRate ?? '' });
          else if (v) {
            const picked = list.find((x) => x.id === Number(v));
            onChange({ entryId: Number(v), side: picked?.midRate ? 'mid' : 'buy', customRate: '' });
          }
        }}
      >
        <option value="" disabled>
          {t('اختر سعراً…')}
        </option>
        {list.map((e) => (
          <option key={e.id} value={e.id}>
            {t('محفوظ: {0}', [formatDate(e.effectiveDate)])}
          </option>
        ))}
        <option value="custom">{t('سعر آخر')}</option>
      </select>
      {entry && (
        <select aria-label={t('أي سعر')} className={control} value={value!.side} onChange={(e) => onChange({ entryId: entry.id, side: e.target.value as ConversionRateSide, customRate: '' })}>
          {sides.map((s) => (
            <option key={s} value={s}>
              {SIDE_LABELS[s]} {rateOf(entry, s)}
            </option>
          ))}
        </select>
      )}
      {value?.side === 'custom' && (
        <input
          aria-label={t('سعر الصرف: 1 {0} = ? {1}', [pair.base, pair.quote])}
          inputMode="decimal"
          dir="ltr"
          placeholder="48.50"
          className={cn(control, 'w-28')}
          value={value.customRate}
          onChange={(e) => onChange({ entryId: null, side: 'custom', customRate: e.target.value })}
        />
      )}
      {list.length === 0 && (
        <Link to="/settings/preferences#exchange-rates" className="font-semibold text-sky-700 underline dark:text-sky-300">
          {t('أضف سعراً محفوظاً')}
        </Link>
      )}
    </div>
  );
}

/**
 * The currency switch of a report page: one button per currency in use, and
 * "consolidated" with its rates. Hidden for an account in one currency.
 */
export function CurrencyViewBar({ view, className }: { view: CurrencyViewState; className?: string }) {
  if (view.currencies.length < 2) return null;
  const { choice: c, set } = view;
  const base = c.base && view.currencies.includes(c.base) ? c.base : view.account;
  const pick = (currency: string) => set({ ...c, currency, consolidated: false });
  const segment = (active: boolean) =>
    cn(
      'min-h-10 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors',
      active ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300',
    );
  return (
    <div className={cn('flex flex-col gap-2', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-slate-500">{t('عرض الأرقام بـ')}</span>
        <div role="radiogroup" aria-label={t('عملة التقرير')} className="inline-flex flex-wrap gap-0.5 rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
          {view.currencies.map((cur) => (
            <button key={cur} type="button" role="radio" aria-checked={!c.consolidated && view.currency === cur} onClick={() => pick(cur)} className={segment(!c.consolidated && view.currency === cur)}>
              {cur}
            </button>
          ))}
          <button type="button" role="radio" aria-checked={c.consolidated} onClick={() => set({ ...c, consolidated: true })} className={segment(c.consolidated)}>
            <Layers className="me-1 inline size-3.5" aria-hidden />
            {t('موحّد')}
          </button>
        </div>
      </div>

      {c.consolidated && (
        <div className="flex flex-col gap-2 rounded-xl border border-violet-200 bg-violet-50/70 p-3 dark:border-violet-900/60 dark:bg-violet-950/20">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold text-violet-900 dark:text-violet-200">{t('العرض الموحد بعملة')}</span>
            <select
              aria-label={t('عملة العرض الموحد')}
              className="h-10 rounded-lg border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-900"
              value={base}
              onChange={(e) => set({ ...c, base: e.target.value })}
            >
              {view.currencies.map((cur) => (
                <option key={cur} value={cur}>
                  {cur}
                </option>
              ))}
            </select>
          </div>
          {view.currencies
            .filter((cur) => cur !== base)
            .map((cur) => (
              <RatePicker key={cur} from={cur} base={base} value={c.rates[cur]} onChange={(r) => set({ ...c, rates: { ...c.rates, [cur]: r } })} />
            ))}
          {view.missing.length > 0 ? (
            <p role="alert" className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t('اختر سعر {0} لعرض الأرقام موحدة — لا يُفترض أي سعر. حتى ذلك تُعرض أرقام {1} وحدها.', [view.missing.join('، '), view.currency])}
            </p>
          ) : (
            <p className="flex items-start gap-2 text-xs leading-5 text-violet-900 dark:text-violet-200">
              <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {t('أرقام محوَّلة للعرض فقط بعملة {0}', [view.currency])}:{' '}
                {view.rates.map((r) => (
                  <span key={`${r.base}${r.quote}`} className="num me-2 inline-block font-semibold">
                    1 {r.base} = {r.rate} {r.quote} ({r.label})
                  </span>
                ))}
                {t('— كل عملية تبقى بمبلغها وعملتها الأصلية.')}
              </span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}
