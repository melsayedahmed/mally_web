/**
 * Where every pound of the stock-market account is: available cash,
 * money reserved for subscriptions, stocks and savings clouds — parts of one
 * total, never separate money — then the capital put in and the performance
 * (total − capital). Figures come from the server (investmentAccount); this
 * only lays them out.
 */
import { formatPercent } from '@pfm/shared';
import { type CashSettlement, type InvestmentAccountFigures, SETTLEMENT_DAYS_OPTIONS } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { formatShortDate } from '../../lib/format';
import { Money } from '@pfm/shared';
import { Info } from 'lucide-react';
import { MoneyText } from '../../components/ui/Card';
import { cn } from '../../lib/cn';
import { ChangeText, PercentPill } from './ui';
import { t } from '@pfm/shared';

// Validated (dataviz validator: light and dark surfaces, colour-blind separation) in this order.
const PARTS = [
  { key: 'stocks', label: t('الأسهم'), note: t('بآخر سعر مسجل (بلا سعر: بالتكلفة)'), color: '#0d9488' },
  { key: 'cash', label: t('نقدية متاحة'), note: t('غير مستثمرة — للشراء أو للسحابات'), color: '#d97706' },
  { key: 'reserved', label: t('محجوز لاكتتابات'), note: t('مدفوع ولم يتحول لأسهم بعد — غير متاح'), color: '#7c3aed' },
  { key: 'clouds', label: t('سحابات الادخار'), note: t('الرصيد الفعلي (بدون العائد التقديري)'), color: '#0284c7' },
] as const;

const share = (part: string, total: string) => (Money.of(total).isZero() ? 0 : Math.max(0, (Number(part) / Number(total)) * 100));

export function AccountBreakdown({ account, title = t('حساب البورصة — أين كل جنيه') }: { account: InvestmentAccountFigures & { unvalued?: number }; title?: string }) {
  const total = account.total;
  const values: Record<(typeof PARTS)[number]['key'], string | null> = { stocks: account.stocks, cash: account.cash, reserved: account.reserved, clouds: account.clouds };
  const shown = PARTS.filter((p) => p.key !== 'reserved' || !Money.of(account.reserved).isZero());
  return (
    <section aria-labelledby="account-heading" className="rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800">
      <div className="flex flex-wrap items-end justify-between gap-2 px-4 pt-4 sm:px-5">
        <div>
          <h2 id="account-heading" className="text-base font-bold text-slate-900 dark:text-white">
            {title}
          </h2>
          <p className="text-xs text-slate-500">{t('النقدية والأسهم والسحابات أجزاء من نفس المال، لا تُجمع كأنها أموال منفصلة.')}</p>
        </div>
        <div className="text-end">
          <p className="text-xs text-slate-500">{t('إجمالي قيمة الحساب')}</p>
          <p className="text-2xl font-bold text-slate-900 dark:text-white">{total ? <MoneyText value={total} /> : <span className="text-base font-normal text-slate-400">{t('لم يُقيَّم بعد')}</span>}</p>
        </div>
      </div>

      {total && !Money.of(total).isZero() && (
        <div className="mt-3 flex h-3 gap-0.5 overflow-hidden px-4 sm:px-5" aria-hidden>
          {shown.map((p) =>
            share(values[p.key] ?? '0', total) > 0 ? <span key={p.key} className="h-full first:rounded-s-full last:rounded-e-full" style={{ width: `${share(values[p.key] ?? '0', total)}%`, background: p.color }} /> : null,
          )}
        </div>
      )}

      <dl className={cn('mt-3 grid grid-cols-2 gap-px border-t border-slate-100 bg-slate-100 dark:border-slate-800 dark:bg-slate-800', shown.length === 4 ? 'sm:grid-cols-4' : 'sm:grid-cols-3')}>
        {shown.map((p, i) => (
          // An odd last tile spans the row on phones (no empty cell).
          <div key={p.key} className={cn('bg-white px-4 py-3 sm:px-5 dark:bg-slate-900', shown.length % 2 === 1 && i === shown.length - 1 && 'col-span-2 sm:col-span-1')}>
            <dt className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
              <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color }} aria-hidden />
              {p.label}
            </dt>
            <dd className="mt-1 text-lg font-bold text-slate-900 dark:text-white">{values[p.key] === null ? <span className="text-sm font-normal text-slate-400">—</span> : <MoneyText value={values[p.key]!} />}</dd>
            <dd className="text-[11px] leading-4 text-slate-500">
              {total && values[p.key] !== null && (
                <>
                  <span className="num" dir="ltr">
                    {formatPercent(share(values[p.key]!, total), { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
                  </span>
                  {' · '}
                </>
              )}
              {p.note}
            </dd>
          </div>
        ))}
      </dl>

      <dl className="grid gap-x-6 gap-y-2 border-t border-slate-100 px-4 py-3 text-sm sm:grid-cols-2 sm:px-5 dark:border-slate-800">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-slate-600 dark:text-slate-300">{t('صافي رأس المال المدفوع')}</dt>
          <dd className="font-semibold">
            <MoneyText value={account.netContributed} />
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-slate-600 dark:text-slate-300">{t('الأداء (القيمة − رأس المال)')}</dt>
          <dd className={cn('flex items-center gap-1.5 font-semibold')}>
            {account.performance === null ? <span className="text-slate-400">—</span> : <ChangeText value={account.performance} bare />}
            {account.performancePercent !== null && <PercentPill percent={account.performancePercent} value={account.performance} />}
          </dd>
        </div>
      </dl>

      <p className="flex items-start gap-1.5 border-t border-slate-100 px-4 py-2.5 text-[11px] leading-5 text-slate-500 sm:px-5 dark:border-slate-800">
        <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
        <span>
          {t('الإجمالي = النقدية + المحجوز + الأسهم + السحابات. رأس المال = ما أضفته − ما سحبته (ومنه ما أودعته في سحابة من خارج الحساب). نقل مبلغ بين النقدية وسحابة لا يغيّر أياً منهما؛ تغيّر الأسعار والعوائد المستلمة يظهر في الأداء وليس كنقدية ناقصة.')}
          {Money.of(account.reserved).isZero() && t(' لا توجد أوامر معلقة، فالنقدية المتاحة هي نفسها غير المخصصة.')}
          {!Money.of(account.cloudsEstimatedReturns).isZero() && (
            <>
              {t('{0}عائد تقديري للسحابات', [' '])}{' '}<MoneyText value={account.cloudsEstimatedReturns} />{' '}{t('غير محسوب في الإجمالي (من النسبة التي حددتها، غير مستلم).')}
            </>
          )}
          {account.unvalued ? t(' {0} محفظة بتقييم يدوي لم تُقيَّم بعد خارج الإجمالي والأداء.', [account.unvalued]) : ''}
        </span>
      </p>
    </section>
  );
}

/**
 * Cash available now vs. sale proceeds still settling (T+N), as a broker shows it. Only a display split of the
 * same cash; the portfolio's T+N is chosen here.
 */
export function SettlementStrip({ settlement, onChangeDays, busy }: { settlement: CashSettlement; onChangeDays?: (days: number) => void; busy?: boolean }) {
  const pending = !Money.of(settlement.pending).isZero();
  return (
    <section aria-label={t('تسوية النقدية')} className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl bg-white px-4 py-3 text-sm shadow-xs ring-1 ring-slate-200/80 sm:px-5 dark:bg-slate-900 dark:ring-slate-800">
      <div>
        <p className="text-xs text-slate-500">{t('متاح الآن')}</p>
        <p className="font-bold text-slate-900 dark:text-white">
          <MoneyText value={settlement.available} />
        </p>
      </div>
      <div>
        <p className="text-xs text-slate-500">{t('تحت التسوية')}</p>
        <p className={cn('font-bold', pending ? 'text-amber-700 dark:text-amber-300' : 'text-slate-900 dark:text-white')}>
          <MoneyText value={settlement.pending} />
        </p>
      </div>
      {pending && (
        <ul className="text-xs text-slate-600 dark:text-slate-300">
          {settlement.items.slice(0, 4).map((i) => (
            <li key={i.transactionId}>{t('{0} تُتاح في {1}', [formatMoney(i.amount), formatShortDate(i.settlesOn)])}</li>
          ))}
        </ul>
      )}
      <label className="ms-auto flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        {t('تسوية البيع')}
        <select
          className="rounded-lg bg-white px-2 py-1 text-xs ring-1 ring-slate-300 dark:bg-slate-950 dark:ring-slate-700"
          value={settlement.days}
          disabled={!onChangeDays || busy}
          onChange={(e) => onChangeDays?.(Number(e.target.value))}
        >
          {SETTLEMENT_DAYS_OPTIONS.map((d) => (
            <option key={d} value={d}>
              T+{d}
            </option>
          ))}
        </select>
      </label>
      <p className="basis-full text-[11px] leading-4 text-slate-500">{t('النقدية نفسها مقسمة فقط: حصيلة البيع تُتاح بعد أيام العمل المحددة (الأحد–الخميس). العطلات الرسمية غير معروفة للتطبيق، فقد تسبق الإتاحة هنا الوسيط بيوم.')}</p>
    </section>
  );
}
