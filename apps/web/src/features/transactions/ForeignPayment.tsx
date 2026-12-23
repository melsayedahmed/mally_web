/**
 * «الشراء كان بعملة تانية»: an expense paid in another currency than its wallet's ($20 on an EGP card). The amount
 * field then takes what was paid, in that currency; the rate is the bank's (1 BASE = rate QUOTE, the pair as
 * ratePair writes it — USD/EGP 54), started from the account's latest saved rate for the pair. What leaves the
 * wallet is their conversion (shown here, worked out again by the server).
 */
import { type ExchangeRateEntry, Money, convertAmount, defaultRateSide, isValidRate, pairLabel, rateOf, ratePair, t } from '@pfm/shared';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { SelectField, TextField } from '../../components/ui/Field';
import { formatMoney } from '../../lib/money';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';

/** What the wallet loses for `amount` of `currency` at `rate` ('' while either is incomplete). */
export function walletAmountFor(amount: string, currency: string, walletCurrency: string, rate: string): string {
  if (!Money.isValid(amount) || !Money.of(amount).isPositive() || !isValidRate(rate) || currency === walletCurrency) return '';
  const v = convertAmount(amount, currency, walletCurrency, rate);
  return v.isPositive() ? v.toString() : '';
}

/**
 * The saved rate for the pair in effect on `date` (the latest on or before it), on the side a purchase takes (buying
 * the other currency). A purchase dated before the pair's oldest rate — the automatic rates start on the day they
 * were first fetched, so a purchase from before then has none — takes the oldest one after it, the closest there is,
 * rather than an empty field (the user confirms or changes it before saving).
 */
export function savedRateFor(rates: ExchangeRateEntry[] | undefined, currency: string, walletCurrency: string, date: string): string {
  if (!rates || currency === walletCurrency) return '';
  const pair = ratePair(currency, walletCurrency);
  const forPair = rates.filter((r) => r.baseCurrency === pair.base && r.quoteCurrency === pair.quote);
  const entry =
    forPair.filter((r) => r.effectiveDate <= date).sort((a, b) => (a.effectiveDate < b.effectiveDate ? 1 : -1))[0] ??
    forPair.filter((r) => r.effectiveDate > date).sort((a, b) => (a.effectiveDate < b.effectiveDate ? -1 : 1))[0];
  return entry ? (rateOf(entry, defaultRateSide(walletCurrency, currency, pair)) ?? '') : '';
}

/**
 * The rate is confirmed before every save of a purchase in another currency (the user's choice: a wrong rate is a
 * wrong balance). `guard(submit)` wraps a form's submit: a complete purchase in another currency opens the
 * confirmation — the rate in its own field, started from the saved one and editable (50 → 55 or 45), with what the
 * wallet is charged updating as it is typed — and saves only on «أيوه، احفظ»; anything else saves (or shows its
 * errors) as before.
 */
export function useForeignConfirm(p: {
  active: boolean;
  amount: string;
  currency: string;
  rate: string;
  walletCurrency: string;
  walletName: string;
  walletAmount: string;
  onRate: (rate: string) => void;
}) {
  const [pending, setPending] = useState<null | (() => void)>(null);
  const guard = (submit: (e: FormEvent) => void) => (e: FormEvent) => {
    if (!p.active || !p.walletAmount) return submit(e);
    e.preventDefault();
    setPending(() => () => submit({ preventDefault() {} } as FormEvent));
  };
  const pair = p.active ? ratePair(p.currency, p.walletCurrency) : null;
  const rateOk = isValidRate(p.rate) && !!p.walletAmount;
  const dialog = (
    <Modal
      open={pending !== null && !!pair}
      onClose={() => setPending(null)}
      size="sm"
      title={t('تأكيد سعر الصرف')}
      footer={
        <>
          <Button variant="secondary" onClick={() => setPending(null)}>
            {t('رجوع')}
          </Button>
          <Button
            disabled={!rateOk}
            onClick={() => {
              const go = pending;
              setPending(null);
              go?.();
            }}
          >
            {t('أيوه، احفظ')}
          </Button>
        </>
      }
    >
      {pair && (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {t('هتدفع {0}. ده سعر الصرف دلوقتي — غيّره لو البنك حسب بسعر تاني.', [formatMoney(p.amount, { currency: p.currency })])}
          </p>
          <TextField
            label={t('سعر الصرف ({0})', [pairLabel(pair)])}
            inputMode="decimal"
            dir="ltr"
            data-autofocus
            value={p.rate}
            onChange={(e) => p.onRate(e.target.value.trim())}
            error={p.rate && !isValidRate(p.rate) ? t('سعر الصرف يجب أن يكون رقماً أكبر من صفر بحد أقصى 6 منازل عشرية') : !p.rate ? t('أدخل سعر الصرف') : undefined}
          />
          <p aria-live="polite" className="rounded-xl bg-slate-50 px-3 py-2 text-sm dark:bg-slate-800/60">
            {t('هيتخصم من «{0}»:', [p.walletName])}{' '}
            <span className="font-bold text-slate-900 dark:text-white">{p.walletAmount ? formatMoney(p.walletAmount, { currency: p.walletCurrency }) : '—'}</span>
          </p>
        </div>
      )}
    </Modal>
  );
  return { guard, dialog };
}

export function ForeignPaymentFields({
  on,
  onToggle,
  currency,
  onCurrency,
  rate,
  onRate,
  walletCurrency,
  walletName,
  currencies,
  walletAmount,
  errors,
}: {
  on: boolean;
  onToggle: (on: boolean) => void;
  currency: string;
  onCurrency: (code: string) => void;
  rate: string;
  onRate: (rate: string) => void;
  walletCurrency: string;
  walletName: string;
  /** The currencies a purchase may be in (the wallet's own is left out). */
  currencies: string[];
  walletAmount: string;
  errors: Record<string, string | undefined>;
}) {
  const others = currencies.filter((c) => c !== walletCurrency);
  if (!others.length && !on) return null;
  const pair = on && currency !== walletCurrency ? ratePair(currency, walletCurrency) : null;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-center gap-2.5 text-sm">
        <input type="checkbox" className="size-4 shrink-0 accent-brand-600" checked={on} onChange={(e) => onToggle(e.target.checked)} />
        <span className="font-semibold text-slate-800 dark:text-slate-100">{t('الشراء كان بعملة تانية')}</span>
      </label>
      {on && (
        <div className="flex flex-col gap-3 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField label={t('عملة الشراء')} value={currency} onChange={(e) => onCurrency(e.target.value)} error={errors['foreign.currency']}>
              {others.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </SelectField>
            <TextField
              label={pair ? t('سعر الصرف ({0})', [pairLabel(pair)]) : t('سعر الصرف')}
              inputMode="decimal"
              dir="ltr"
              value={rate}
              onChange={(e) => onRate(e.target.value.trim())}
              error={errors['foreign.rate']}
              hint={t('السعر اللي البنك حسب بيه، ومعاه رسوم الشراء بعملة أجنبية لو فيه.')}
            />
          </div>
          <p aria-live="polite" className="flex flex-wrap items-center gap-1 text-sm text-slate-600 dark:text-slate-300">
            {t('هيتخصم من «{0}»:', [walletName])}
            {walletAmount ? (
              <MoneyCurrency currency={walletCurrency}>
                <span className="font-bold text-slate-900 dark:text-white">
                  <MoneyText value={walletAmount} />
                </span>
              </MoneyCurrency>
            ) : (
              <span className="text-slate-400">{t('اكتب المبلغ والسعر')}</span>
            )}
          </p>
        </div>
      )}
    </div>
  );
}
