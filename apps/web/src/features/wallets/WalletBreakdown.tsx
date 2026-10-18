import { Money, type WalletListItem, type WalletMovementKind } from '@pfm/shared';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';

/**
 * Balance formula, line by line, exactly as the engine computes it:
 *   opening + income − expenses + transfers in − transfers out
 *   − loans given + loans returned + debts received − debt repayments
 *   (± gold / certificates, + association payouts when present) = current balance
 */
const LINES: { kind: WalletMovementKind; label: string; sign: 1 | -1; always: boolean }[] = [
  { kind: 'income', label: 'الدخل', sign: 1, always: true },
  { kind: 'expense', label: 'المصروفات', sign: -1, always: true },
  { kind: 'transfer_in', label: 'تحويلات واردة', sign: 1, always: true },
  { kind: 'transfer_out', label: 'تحويلات صادرة', sign: -1, always: true },
  { kind: 'loan_given', label: 'سلف أعطيتها', sign: -1, always: true },
  { kind: 'loan_repayment_received', label: 'سلف رُدّت', sign: 1, always: true },
  { kind: 'debt_received', label: 'ديون استلمتها', sign: 1, always: true },
  { kind: 'debt_repayment', label: 'سداد ديون', sign: -1, always: true },
  { kind: 'gold_purchase', label: 'شراء ذهب', sign: -1, always: false },
  { kind: 'gold_sale', label: 'بيع ذهب', sign: 1, always: false },
  { kind: 'certificate_purchase', label: 'شراء شهادات', sign: -1, always: false },
  { kind: 'certificate_redemption', label: 'استرداد شهادات', sign: 1, always: false },
  { kind: 'association_payout', label: 'استلام جمعيات', sign: 1, always: false },
  { kind: 'investment_funding', label: 'تمويل محافظ استثمار', sign: -1, always: false },
  { kind: 'investment_return', label: 'سحب من محافظ استثمار', sign: 1, always: false },
  { kind: 'cloud_funding', label: 'إيداع في سحابات الادخار', sign: -1, always: false },
  { kind: 'cloud_return', label: 'سحب من سحابات الادخار', sign: 1, always: false },
  { kind: 'card_external_payment', label: 'أقساط سُددت بدون محفظة', sign: 1, always: false },
];

export function WalletBreakdown({ wallet }: { wallet: WalletListItem }) {
  const b = wallet.balance;
  const lines = LINES.filter((l) => l.always || !Money.of(b.totals[l.kind]).isZero());
  return (
    <Card>
      <CardHeader title="تفاصيل الرصيد" subtitle={`${wallet.name} · كل العمليات المسجلة`} />
      <dl className="px-5 py-3 text-sm">
        <div className="flex items-center justify-between py-1.5">
          <dt className="text-slate-500">الرصيد الافتتاحي</dt>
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
                  aria-label={l.sign === 1 ? 'يضاف' : 'يخصم'}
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
          <dt>= الرصيد الحالي</dt>
          <dd>
            <MoneyText value={b.balance} colored />
          </dd>
        </div>
      </dl>
    </Card>
  );
}
