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
import { AlertTriangle, ArrowLeftRight, Info, Layers } from 'lucide-react';
import { useId, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router';
import { Card } from '../../components/ui/Card';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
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

const select = cn(filterControl, 'px-2 text-xs sm:text-sm');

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
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="num text-xs font-semibold text-slate-600 dark:text-slate-300" dir="ltr">
        {pairLabel(pair)}
      </span>
      <select
        aria-label={t('سعر {0}', [pairLabel(pair)])}
        className={cn(select, 'min-w-0 max-w-full')}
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
        <select aria-label={t('أي سعر')} className={cn(select, 'min-w-0 max-w-full')} value={value!.side} onChange={(e) => onChange({ entryId: entry.id, side: e.target.value as ConversionRateSide, customRate: '' })}>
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
          className={cn(select, 'num w-24')}
          value={value.customRate}
          onChange={(e) => onChange({ entryId: null, side: 'custom', customRate: e.target.value })}
        />
      )}
    </div>
  );
}

/**
 * The currency switch of a report page, one compact panel: a segmented
 * control (one option per currency in use, and "consolidated") beside the way
 * to the saved exchange rates, and — for the consolidated view only — its
 * currency, the rate of each other currency and the rates in use. What the
 * figures mean is a hint behind the info button. Hidden for an account in one
 * currency.
 */
export function CurrencyViewBar({ view, className }: { view: CurrencyViewState; className?: string }) {
  const [hint, setHint] = useState(false);
  const hintId = useId();
  if (view.currencies.length < 2) return null;
  const { choice: c, set } = view;
  const base = c.base && view.currencies.includes(c.base) ? c.base : view.account;
  const pick = (currency: string) => set({ ...c, currency, consolidated: false });
  const option = (active: boolean) => cn(segment(active), 'min-h-9 justify-center px-2.5 sm:min-h-8 sm:px-3');
  const missing = view.missing.length > 0;
  return (
    <Card data-currency-view className={cn('flex flex-col gap-2.5 px-3 py-2.5 sm:px-4', className)}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="hidden text-xs font-semibold text-slate-500 sm:inline dark:text-slate-400">{t('عرض الأرقام بـ')}</span>
        <div role="radiogroup" aria-label={t('عملة التقرير')} className={cn(segmented, 'max-w-full flex-wrap')}>
          {view.currencies.map((cur) => (
            <button key={cur} type="button" role="radio" aria-checked={!c.consolidated && view.currency === cur} onClick={() => pick(cur)} className={cn(option(!c.consolidated && view.currency === cur), 'num')}>
              {cur}
            </button>
          ))}
          <button type="button" role="radio" aria-checked={c.consolidated} onClick={() => set({ ...c, consolidated: true })} className={option(c.consolidated)}>
            <Layers className="size-3.5" aria-hidden />
            {t('موحّد')}
          </button>
        </div>
        <Link
          to="/settings/preferences#exchange-rates"
          aria-label={t('أسعار الصرف')}
          title={t('أسعار الصرف')}
          className="ms-auto inline-flex min-h-9 items-center gap-1 rounded-lg px-2 text-xs font-semibold text-brand-700 transition hover:bg-brand-50 focus-visible:outline-2 focus-visible:outline-brand-500 sm:min-h-8 dark:text-brand-400 dark:hover:bg-brand-500/10"
        >
          <ArrowLeftRight className="size-4 sm:size-3.5" aria-hidden />
          <span className="hidden sm:inline">{t('أسعار الصرف')}</span>
        </Link>
      </div>

      {c.consolidated && (
        <div className="flex flex-col gap-2 border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-500 dark:text-slate-400">{t('بعملة')}</span>
              <select aria-label={t('عملة العرض الموحد')} className={cn(select, 'num')} value={base} onChange={(e) => set({ ...c, base: e.target.value })}>
                {view.currencies.map((cur) => (
                  <option key={cur} value={cur}>
                    {cur}
                  </option>
                ))}
              </select>
            </div>
            {/* Phones: the currency and the rate status share a line, the rates take the next one. */}
            <div className="order-last flex w-full flex-col gap-2 sm:order-none sm:w-auto sm:flex-row sm:flex-wrap sm:gap-x-4">
              {view.currencies
                .filter((cur) => cur !== base)
                .map((cur) => (
                  <RatePicker key={cur} from={cur} base={base} value={c.rates[cur]} onChange={(r) => set({ ...c, rates: { ...c.rates, [cur]: r } })} />
                ))}
            </div>
            <div className="ms-auto flex flex-wrap items-center gap-1.5">
              {missing ? (
                <span role="status" className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200 dark:bg-amber-500/10 dark:text-amber-200 dark:ring-amber-500/25">
                  <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  {t('السعر مطلوب')}
                </span>
              ) : (
                view.rates.map((r) => (
                  <span key={`${r.base}${r.quote}`} title={r.label} dir="ltr" className="num inline-flex items-center rounded-md bg-violet-50 px-2 py-1 text-xs font-semibold text-violet-800 ring-1 ring-inset ring-violet-200 dark:bg-violet-500/10 dark:text-violet-200 dark:ring-violet-500/25">
                    1 {r.base} = {r.rate} {r.quote}
                  </span>
                ))
              )}
              <button
                type="button"
                aria-label={t('عن الأرقام الموحدة')}
                title={t('عن الأرقام الموحدة')}
                aria-expanded={hint}
                aria-controls={hintId}
                onClick={() => setHint((h) => !h)}
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-brand-500 dark:hover:bg-slate-800 dark:hover:text-slate-200',
                  hint && 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
                )}
              >
                <Info className="size-4" aria-hidden />
              </button>
            </div>
          </div>
          {hint && (
            <p id={hintId} className="text-xs leading-5 text-slate-500 dark:text-slate-400">
              {missing ? (
                t('اختر سعر {0} لعرض الأرقام موحدة — لا يُفترض أي سعر. حتى ذلك تُعرض أرقام {1} وحدها.', [view.missing.join('، '), view.currency])
              ) : (
                <>
                  {t('أرقام محوَّلة للعرض فقط بعملة {0}', [view.currency])}:{' '}
                  {view.rates.map((r) => (
                    <span key={`${r.base}${r.quote}`} className="num me-2 inline-block">
                      1 {r.base} = {r.rate} {r.quote} ({r.label})
                    </span>
                  ))}
                  {t('— كل عملية تبقى بمبلغها وعملتها الأصلية.')}
                </>
              )}
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
