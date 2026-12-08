/**
 * Payment instruments on the record screens (P1·S6): the picker in the expense, income and transfer forms, the filter
 * above the lists, and the instrument's name beside a record's wallet. Records made before instruments (none) show
 * nothing extra.
 */
import type { PaymentInstrument } from '@pfm/shared';
import { CreditCard } from 'lucide-react';
import { SelectField } from '../../components/ui/Field';
import { filterControl } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';
import { type InstrumentWallet, instrumentChoices, instrumentFilterOptions, instrumentLabel } from './logic';

/**
 * The instrument a record was made with, on its wallet. Shown only when the wallet has one to offer (or the record
 * already names one): a credit card, an archived wallet or a wallet without instruments shows no picker at all.
 */
export function InstrumentSelect({
  label = t('وسيلة الدفع'),
  instruments,
  wallet,
  value,
  keepId,
  onChange,
  error,
}: {
  label?: string;
  instruments: readonly PaymentInstrument[] | undefined;
  wallet: InstrumentWallet | undefined;
  value: string;
  /** The record's own instrument (an edit): kept selectable even if archived or moved since. */
  keepId?: number | null;
  onChange: (id: string) => void;
  error?: string;
}) {
  const choices = instrumentChoices(instruments, wallet, keepId);
  if (choices.length === 0 && !error) return null;
  const chosen = choices.find((i) => String(i.id) === value);
  const hint = chosen && chosen.walletId !== wallet?.id
    ? t('هذه الوسيلة نُقلت إلى محفظة أخرى بعد تسجيل العملية؛ تبقى عليها ما لم تغيّرها.')
    : t('اختياري — يوضّح كيف دُفع المبلغ. الرصيد يتغير في المحفظة وحدها.');
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error} hint={hint}>
      <option value="">{t('بدون وسيلة دفع')}</option>
      {choices.map((i) => (
        <option key={i.id} value={i.id}>
          {instrumentLabel(i)}
        </option>
      ))}
    </SelectField>
  );
}

/** The list filter: every instrument (archived too, their records stay), of the chosen wallet when there is one. */
export function InstrumentFilter({ instruments, walletId, value, onChange }: { instruments: readonly PaymentInstrument[] | undefined; walletId?: string; value: string; onChange: (id: string) => void }) {
  const options = instrumentFilterOptions(instruments, walletId);
  if (options.length === 0) return null;
  return (
    <select aria-label={t('وسيلة الدفع')} value={value} onChange={(e) => onChange(e.target.value)} className={filterControl}>
      <option value="">{t('كل وسائل الدفع')}</option>
      {options.map((i) => (
        <option key={i.id} value={i.id}>
          {instrumentLabel(i)}
        </option>
      ))}
    </select>
  );
}

/** A record's instrument beside its wallet ("via Ahly card"); nothing for a record made without one. */
export function InstrumentName({ name, className }: { name: string | null | undefined; className?: string }) {
  if (!name) return null;
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400', className)} title={t('وسيلة الدفع')}>
      <CreditCard className="size-3 shrink-0" aria-hidden />
      <span className="truncate">{t('عبر {0}', [name])}</span>
    </span>
  );
}

/**
 * On a wallet's card: the cards and apps that reach its money («البنك الأهلي · إنستاباي»), so a payment method is seen
 * where its wallet is. Nothing for a wallet without active ones. The balance on the card is the wallet's alone.
 */
export function WalletInstrumentLine({ walletId, instruments, className }: { walletId: number; instruments: readonly PaymentInstrument[] | undefined; className?: string }) {
  const names = (instruments ?? []).filter((i) => i.walletId === walletId && i.status === 'active').map((i) => instrumentLabel(i));
  if (names.length === 0) return null;
  return (
    <span className={cn('flex min-w-0 items-center gap-1 text-xs text-slate-500 dark:text-slate-400', className)} title={names.join(' · ')}>
      <CreditCard className="size-3.5 shrink-0" aria-hidden />
      <span className="sr-only">{t('وسائل الدفع')}: </span>
      <span className="truncate">{names.join(' · ')}</span>
    </span>
  );
}
