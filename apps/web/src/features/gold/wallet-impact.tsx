import { formatMoney } from '../../lib/money';
import { Wallet } from 'lucide-react';
import { SelectField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { cn } from '../../lib/cn';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { t } from '@pfm/shared';

/** Whether a gold purchase takes its price out of a wallet, or a sale puts its net proceeds into one. */
export function WalletImpactField({
  direction,
  enabled,
  onEnabledChange,
  walletId,
  onWalletChange,
  keepWalletId,
  error,
}: {
  direction: 'debit' | 'credit';
  enabled: boolean;
  onEnabledChange: (v: boolean) => void;
  walletId: string;
  onWalletChange: (v: string) => void;
  /** An archived wallet the record already uses stays selectable. */
  keepWalletId?: number;
  error?: string;
}) {
  const wallets = useMasterList('wallets');
  const question = direction === 'debit' ? t('خصم المبلغ من محفظة؟') : t('إيداع صافي المتحصل في محفظة؟');
  return (
    <fieldset className="flex flex-col gap-2.5">
      <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{question}</legend>
      <div className={cn(segmented, 'w-fit')} role="radiogroup" aria-label={question}>
        {[
          { v: true, label: t('نعم') },
          { v: false, label: t('لا') },
        ].map((o) => (
          <button key={o.label} type="button" role="radio" aria-checked={enabled === o.v} className={cn(segment(enabled === o.v), 'px-5')} onClick={() => onEnabledChange(o.v)}>
            {o.label}
          </button>
        ))}
      </div>
      {enabled ? (
        <SelectField label={t('المحفظة')} required value={walletId} onChange={(e) => onWalletChange(e.target.value)} error={error}>
          <option value="">{t('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data), keepWalletId).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
      ) : (
        <p className="text-xs leading-5 text-slate-500">
          {direction === 'debit' ? t('لن يُخصم المبلغ من أي محفظة ولن يتغير أي رصيد؛ تُسجَّل القطعة ضمن ذهبك فقط.') : t('لن يُضاف المبلغ إلى أي محفظة ولن يتغير أي رصيد؛ يُحتسب البيع في الربح المحقق فقط.')}
        </p>
      )}
    </fieldset>
  );
}

/** What saving will do to wallet balances, in one line (shown before saving). */
export function WalletImpactSummary({ direction, amount, enabled, walletName }: { direction: 'debit' | 'credit'; amount: string | null; enabled: boolean; walletName: string | null }) {
  // An amount still being typed may not be a number yet: then the line names the wallet only.
  let shown: string | null = null;
  try {
    shown = amount === null ? null : formatMoney(amount);
  } catch {
    shown = null;
  }
  const text = !enabled
    ? t('لن يتغير رصيد أي محفظة.')
    : walletName === null
      ? t('اختر المحفظة التي {0}.', [direction === 'debit' ? t('سيُخصم منها المبلغ') : t('سيُضاف إليها صافي المتحصل')])
      : shown === null
        ? t('سيُ{0} «{1}».', [direction === 'debit' ? t('خصم المبلغ من') : t('ضاف المبلغ إلى'), walletName])
        : direction === 'debit'
          ? t('سيُخصم {0} من «{1}» كشراء ذهب (ليس مصروفاً).', [shown, walletName])
          : t('سيُضاف {0} إلى «{1}» كبيع ذهب (ليس دخلاً).', [shown, walletName]);
  return (
    <p className="flex items-start gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300" aria-live="polite">
      <Wallet className="mt-0.5 size-3.5 shrink-0 text-brand-600" aria-hidden />
      {text}
    </p>
  );
}
