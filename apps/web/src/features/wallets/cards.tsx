/**
 * Credit cards on the wallets pages. A card's ledger is the wallet a credit card record is linked to (never
 * decided by the wallet type); its negative balance is
 * money owed (a liability), never negative cash: it is left out of the wallets' total and shown as
 * «المبلغ المستحق», a positive amount. An overpaid card shows its credit (owed back by the bank).
 */
import { type MoneyInput, Money, isCardWallet, t } from '@pfm/shared';
import { CreditCard } from 'lucide-react';
import { Link } from 'react-router';
import { MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { type CurrencyAmount, CurrencyAmounts, totalsByCurrency } from '../currency/ui';

type Balanced = { isCreditCard?: boolean; currency: string; balance: { balance: MoneyInput } };

/** Wallets (owned) and cards (owed), apart. */
export function splitCards<T extends { isCreditCard?: boolean }>(list: readonly T[]): { owned: T[]; cards: T[] } {
  return { owned: list.filter((w) => !isCardWallet(w)), cards: list.filter((w) => isCardWallet(w)) };
}

/** Σ balances of the wallets that are not cards, per currency. */
export const walletTotals = (list: readonly Balanced[]): CurrencyAmount[] => totalsByCurrency(splitCards(list).owned, (w) => w.currency, (w) => w.balance.balance);

/** Σ owed on the cards (each negative balance as a positive amount), per currency — only currencies with a debt. */
export function cardDebtTotals(list: readonly Balanced[]): CurrencyAmount[] {
  return totalsByCurrency(splitCards(list).cards, (w) => w.currency, (w) => {
    const b = Money.of(w.balance.balance);
    return b.isNegative() ? b.negated() : Money.zero();
  }).filter((a) => Money.of(a.amount).isPositive());
}

/** A card's own line: «المبلغ المستحق» (owed, positive), its credit when overpaid, or nothing owed. */
export function CardOwed({ balance, size = 'lg', className }: { balance: MoneyInput; size?: 'lg' | 'xl'; className?: string }) {
  const b = Money.of(balance);
  const figure = size === 'xl' ? 'text-[26px] font-extrabold leading-tight' : 'text-2xl font-bold leading-8';
  return (
    <span className={cn('block min-w-0', className)}>
      <span className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400">{b.isPositive() ? t('رصيد دائن لك') : t('المبلغ المستحق')}</span>
      <MoneyText
        value={b.isNegative() ? b.negated().toString() : b.toString()}
        className={cn('block truncate tracking-tight tabular-nums', figure, b.isNegative() ? 'text-orange-700 dark:text-orange-400' : b.isPositive() ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white')}
      />
    </span>
  );
}

/** Under the wallets' total: the cards' debt, owed, on its own (links to the cards page). */
export function CardDebtLine({ amounts, className }: { amounts: readonly CurrencyAmount[]; className?: string }) {
  if (!amounts.length) return null;
  return (
    <Link to="/credit-cards" className={cn('inline-flex flex-wrap items-baseline gap-x-1.5 text-[13px] font-semibold text-orange-700 hover:underline dark:text-orange-400', className)}>
      <CreditCard className="size-3.5 self-center" aria-hidden />
      {t('إجمالي مديونية البطاقات')}
      <CurrencyAmounts amounts={amounts} className="font-extrabold" />
      <span className="text-[11px] font-normal text-slate-500 dark:text-slate-400">· {t('غير محسوبة في أرصدة المحافظ')}</span>
    </Link>
  );
}
