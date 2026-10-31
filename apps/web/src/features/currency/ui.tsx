/**
 * Amounts of several currencies, shown side by side — never added together:
 * «1,250.00 ج.م · 40.00 USD». An account in one currency sees exactly one
 * amount, as before.
 */
import { Money, type MoneyInput, currencyInfo, t } from '@pfm/shared';
import { MoneyText } from '../../components/ui/Card';
import { filterControl } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { pageCurrency, pageLanguage } from '../../lib/locale';
import { currencyName } from './CurrencySelect';

export interface CurrencyAmount {
  currency: string;
  amount: MoneyInput;
}

/** Totals per currency of a list (each item's own currency), the account's first. */
export function totalsByCurrency<T>(items: readonly T[], currency: (item: T) => string, amount: (item: T) => MoneyInput): CurrencyAmount[] {
  const totals = new Map<string, Money>();
  for (const item of items) totals.set(currency(item), (totals.get(currency(item)) ?? Money.zero()).plus(amount(item)));
  return [...totals]
    .sort(([a], [b]) => (a === pageCurrency() ? -1 : b === pageCurrency() ? 1 : a.localeCompare(b)))
    .map(([c, m]) => ({ currency: c, amount: m.toString() }));
}

export function CurrencyAmounts({ amounts, className, signed, colored, empty = '0.00' }: { amounts: readonly CurrencyAmount[]; className?: string; signed?: boolean; colored?: boolean; empty?: MoneyInput }) {
  const list = amounts.length ? amounts : [{ currency: pageCurrency(), amount: empty }];
  return (
    <span className={cn('inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5', className)}>
      {list.map((a, i) => (
        <span key={a.currency} className="inline-flex items-baseline gap-2">
          {i > 0 && (
            <span aria-hidden className="text-slate-300 dark:text-slate-600">
              ·
            </span>
          )}
          <MoneyText value={a.amount} currency={a.currency} signed={signed} colored={colored} />
        </span>
      ))}
    </span>
  );
}

/** A short tag naming a wallet's or card's currency when it isn't the account's («USD»). */
export function CurrencyTag({ currency, className }: { currency: string; className?: string }) {
  if (currency === pageCurrency()) return null;
  return (
    <span
      title={currencyInfo(currency)?.names[pageLanguage()] ?? currency}
      aria-label={t('العملة: {0}', [currencyInfo(currency)?.names[pageLanguage()] ?? currency])}
      className={cn('inline-flex shrink-0 items-center rounded-md bg-sky-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-sky-800 dark:bg-sky-500/15 dark:text-sky-300', className)}
    >
      {currency}
    </span>
  );
}

/** The currencies of a list of wallets, the account's first. */
export function currenciesOf(wallets: readonly { currency: string }[] | undefined): string[] {
  return [...new Set((wallets ?? []).map((w) => w.currency))].sort((a, b) => (a === pageCurrency() ? -1 : b === pageCurrency() ? 1 : a.localeCompare(b)));
}

/** A list filter by currency — offered only when the wallets are in two or more currencies. */
export function CurrencyFilter({ currencies, value, onChange }: { currencies: readonly string[]; value: string; onChange: (currency: string) => void }) {
  if (currencies.length < 2) return null;
  return (
    <select aria-label={t('العملة')} value={value} onChange={(e) => onChange(e.target.value)} className={filterControl}>
      <option value="">{t('كل العملات')}</option>
      {currencies.map((c) => (
        <option key={c} value={c}>
          {currencyName(c)}
        </option>
      ))}
    </select>
  );
}
