import { WALLET_TYPE_LABELS, type WalletListItem } from '@pfm/shared';
import { CreditCard, Pencil, Repeat, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { formatShortDate } from '../../lib/format';
import { useCreditCards } from '../credit-cards/hooks';
import { FREQUENCY_NAMES } from '../recurring/RecurringFormModal';
import { useRecurringList } from '../recurring/hooks';
import { WalletFormModal } from '../settings/WalletFormModal';
import { transferFeeSummary } from './TransferFeeSection';
import { t } from '@pfm/shared';

/**
 * The selected wallet's settings at a glance, next to its balance: type,
 * savings flag, the transfer-fee rule applied to transfers from it, its
 * recurring schedules, and — for a credit card's wallet — the card page
 * that manages it. Editing opens the same form as the settings page.
 */
export function WalletSettingsCard({ wallet }: { wallet: WalletListItem }) {
  const [editing, setEditing] = useState(false);
  const cards = useCreditCards();
  const recurring = useRecurringList();
  const card = [...(cards.data?.cards ?? []), ...(cards.data?.deletedCards ?? [])].find((c) => c.walletId === wallet.id);
  const fee = transferFeeSummary(wallet);
  const schedules = (recurring.data ?? []).filter((r) => r.status !== 'ended' && (r.walletId === wallet.id || r.toWalletId === wallet.id));

  return (
    <Card>
      <CardHeader
        title={t('إعدادات المحفظة')}
        subtitle={WALLET_TYPE_LABELS[wallet.type]}
        icon={<Settings2 className="size-4" />}
        actions={
          <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setEditing(true)}>
            {t('تعديل')}
          </Button>
        }
      />
      <dl className="flex flex-col gap-2.5 px-5 py-3 text-sm">
        {card && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
            <span className="flex items-center gap-2 text-slate-700 dark:text-slate-200">
              <CreditCard className="size-4 text-slate-400" aria-hidden />
              {t('محفظة البطاقة «{0}» — الاسم والحالة والحد من صفحة البطاقة', [card.name])}
            </span>
            <Link to={`/credit-cards/${card.id}`} className={buttonClass('secondary', 'sm')}>
              {t('فتح البطاقة')}
            </Link>
          </div>
        )}
        {!card && wallet.type === 'card' && (
          <p className="rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {t('محفظة من نوع «بطاقة» غير مرتبطة ببطاقة ائتمان: لا تُحسب لها كشوف ولا حد ائتماني ولا مواعيد سداد. لمتابعة بطاقة ائتمان كاملة أضفها من{0}', [' '])}
            <Link to="/credit-cards" className="font-semibold underline">
              {t('صفحة البطاقات')}
            </Link>
            .
          </p>
        )}
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500">{t('بداية المتابعة')}</dt>
          <dd className="num">{formatShortDate(wallet.openingDate)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-slate-500">{t('محفظة ادخار')}</dt>
          <dd>{wallet.isSavings ? <Badge tone="success">{t('نعم')}</Badge> : <span className="text-slate-500">{t('لا')}</span>}</dd>
        </div>
        <div className="flex flex-col gap-1">
          <dt className="text-slate-500">{t('رسوم التحويل منها')}</dt>
          <dd className={fee ? 'leading-6 text-slate-800 dark:text-slate-100' : 'text-slate-500'}>{fee ?? t('بدون رسوم')}</dd>
        </div>
        {wallet.notes && (
          <div className="flex flex-col gap-1">
            <dt className="text-slate-500">{t('ملاحظات')}</dt>
            <dd className="whitespace-pre-line text-slate-700 dark:text-slate-200">{wallet.notes}</dd>
          </div>
        )}
        <div className="flex flex-col gap-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
          <dt className="flex items-center justify-between gap-2 text-slate-500">
            <span className="flex items-center gap-1.5">
              <Repeat className="size-3.5" aria-hidden />{' '}{t('معاملات متكررة على هذه المحفظة')}
            </span>
            <Link to="/recurring-transactions" className="text-xs font-semibold text-brand-700 hover:underline dark:text-brand-400">
              {t('الكل')}
            </Link>
          </dt>
          <dd>
            {recurring.isPending ? (
              <span className="text-xs text-slate-400">{t('جارٍ التحميل…')}</span>
            ) : schedules.length === 0 ? (
              <span className="text-xs text-slate-500">{t('لا توجد')}</span>
            ) : (
              <ul className="flex flex-col gap-1">
                {schedules.map((r) => (
                  <li key={r.id}>
                    <Link to={`/recurring-transactions?id=${r.id}`} className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-800/50">
                      <span className="min-w-0 truncate">
                        {r.name}
                        <span className="text-xs text-slate-500">
                          {' '}
                          · {FREQUENCY_NAMES[r.frequency]}
                          {r.status === 'paused' ? t(' · متوقفة') : r.nextDate ? t(' · التالية {0}', [formatShortDate(r.nextDate)]) : ''}
                        </span>
                      </span>
                      <MoneyText value={r.kind === 'income' || r.toWalletId === wallet.id ? r.amount : `-${r.amount}`} signed colored className="shrink-0 text-xs font-semibold" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </dd>
        </div>
      </dl>
      {editing && <WalletFormModal wallet={wallet} cardName={card?.name} onClose={() => setEditing(false)} />}
    </Card>
  );
}
