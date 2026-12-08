import { Money, type WalletListItem, type WalletMovementKind, isCardWallet } from '@pfm/shared';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { t } from '@pfm/shared';

/**
 * Balance formula, line by line, exactly as the engine computes it:
 *   opening + income − expenses + transfers in − transfers out
 *   − loans given + loans returned + debts received − debt repayments
 *   (± gold / certificates, + association payouts when present) = current balance
 */
const LINES: { kind: WalletMovementKind; label: string; sign: 1 | -1; always: boolean }[] = [
  { kind: 'income', label: t('الدخل'), sign: 1, always: true },
  { kind: 'expense', label: t('المصروفات'), sign: -1, always: true },
  { kind: 'transfer_in', label: t('تحويلات واردة'), sign: 1, always: true },
  { kind: 'transfer_out', label: t('تحويلات صادرة'), sign: -1, always: true },
  { kind: 'loan_given', label: t('سلف أعطيتها'), sign: -1, always: true },
  { kind: 'loan_repayment_received', label: t('سلف رُدّت'), sign: 1, always: true },
  { kind: 'debt_received', label: t('ديون استلمتها'), sign: 1, always: true },
  { kind: 'debt_repayment', label: t('سداد ديون'), sign: -1, always: true },
  { kind: 'gold_purchase', label: t('شراء ذهب أو فضة'), sign: -1, always: false },
  { kind: 'gold_sale', label: t('بيع ذهب أو فضة'), sign: 1, always: false },
  { kind: 'certificate_purchase', label: t('شراء شهادات'), sign: -1, always: false },
  { kind: 'certificate_redemption', label: t('استرداد شهادات'), sign: 1, always: false },
  { kind: 'association_payout', label: t('استلام جمعيات'), sign: 1, always: false },
  { kind: 'investment_funding', label: t('تمويل محافظ استثمار'), sign: -1, always: false },
  { kind: 'investment_return', label: t('سحب من محافظ استثمار'), sign: 1, always: false },
  { kind: 'cloud_funding', label: t('إيداع في سحابات الادخار'), sign: -1, always: false },
  { kind: 'cloud_return', label: t('سحب من سحابات الادخار'), sign: 1, always: false },
  { kind: 'card_external_payment', label: t('أقساط سُددت بدون محفظة'), sign: 1, always: false },
  { kind: 'asset_payment', label: t('أقساط الأصول والعقارات'), sign: -1, always: false },
  { kind: 'consolidation_adjustment_out', label: t('تسوية دمج حسابات'), sign: -1, always: false },
  { kind: 'consolidation_adjustment_in', label: t('تسوية دمج حسابات'), sign: 1, always: false },
  { kind: 'expense_refund', label: t('استردادات المصروفات'), sign: 1, always: false },
];

export function WalletBreakdown({ wallet }: { wallet: WalletListItem }) {
  const b = wallet.balance;
  const lines = LINES.filter((l) => l.always || !Money.of(b.totals[l.kind]).isZero());
  return (
    <Card>
      <CardHeader title={t('تفاصيل الرصيد')} subtitle={t('{0} · كل العمليات المسجلة', [wallet.name])} />
      <dl className="px-5 py-3 text-sm">
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-slate-500">{t('الرصيد الافتتاحي')}</dt>
          <dd>
            <MoneyText value={b.openingBalance} className="font-medium" />
          </dd>
        </div>
        {lines.map((l) => {
          const zero = Money.of(b.totals[l.kind]).isZero();
          return (
            <div key={l.kind} className={cn('flex items-center justify-between py-1.5', zero && 'opacity-50')}>
              <dt className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                <span
                  className={cn(
                    'grid size-5 place-items-center rounded-full text-xs font-bold',
                    l.sign === 1 ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300' : 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300',
                  )}
                  aria-label={l.sign === 1 ? t('يضاف') : t('يخصم')}
                >
                  {l.sign === 1 ? '+' : '−'}
                </span>
                {l.label}
              </dt>
              <dd>
                <MoneyText value={b.totals[l.kind]} />
              </dd>
            </div>
          );
        })}
        <div className="mt-2 flex items-center justify-between border-t border-slate-200 pt-3 text-base font-bold dark:border-slate-700">
          <dt>{t('= الرصيد الحالي')}</dt>
          <dd>
            <MoneyText value={b.balance} colored />
          </dd>
        </div>
        {isCardWallet(wallet) && (
          <div className="flex items-center justify-between gap-3 rounded-lg bg-orange-500/[0.07] px-3 py-2 text-sm dark:bg-orange-400/10">
            <dt className="text-slate-600 dark:text-slate-300">{Money.of(b.balance).isPositive() ? t('رصيد دائن لك') : t('المبلغ المستحق')}</dt>
            <dd className={cn('font-bold', Money.of(b.balance).isNegative() ? 'text-orange-700 dark:text-orange-400' : 'text-emerald-700 dark:text-emerald-400')}>
              <MoneyText value={Money.of(b.balance).abs().toString()} />
            </dd>
          </div>
        )}
      </dl>
    </Card>
  );
}
