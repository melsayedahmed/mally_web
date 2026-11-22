/**
 * Fundamentals of a stock (EGX upgrade, phase 5): P/E, P/B and dividend yield at your latest price, from the figures
 * you enter from the company's published results. A loss has no P/E; a missing figure shows why.
 */
import { type Ratio, formatPercent, t, today } from '@pfm/shared';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { ErrorState, SkeletonCard } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { useFundamentals, useFundamentalsMutations } from './market-data-hooks';
import { Kpi } from './ui';

const REASON: Record<string, string> = { no_price: t('لا يوجد سعر'), no_figure: t('أدخل الرقم من نتائج الشركة'), not_meaningful: t('غير ذي معنى (خسارة)') };
const ratio = (r: Ratio, pct = false) => (r.available ? <span className="num">{pct ? formatPercent(r.value) : r.value}</span> : <span className="text-xs font-normal text-slate-400">{REASON[r.reason]}</span>);
const EMPTY = { periodEnd: '', epsTtm: '', bookValuePerShare: '', dividendPerShare: '', sharesOutstanding: '', source: '' };

export function FundamentalsPanel({ assetId }: { assetId: number }) {
  const q = useFundamentals(assetId);
  const { save, remove } = useFundamentalsMutations();
  const toast = useToast();
  const [form, setForm] = useState(EMPTY);
  const [open, setOpen] = useState(false);
  if (q.isPending) return <SkeletonCard />;
  if (q.error) return <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر التحميل')} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(
      { symbol: d.symbol, ...form },
      { onSuccess: () => (setForm(EMPTY), setOpen(false), toast.success(t('تم الحفظ'))), onError: (err) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحفظ')) },
    );
  };
  const set = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Card>
      <CardHeader
        title={t('التحليل الأساسي')}
        subtitle={d.price ? t('بسعرك الأخير {0} في {1} — من أرقام تدخلها من نتائج الشركة المنشورة.', [d.price.value, formatDate(d.price.date)]) : t('من أرقام تدخلها من نتائج الشركة المنشورة.')}
        actions={
          d.symbol ? (
            <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setOpen((o) => !o)}>
              {t('أرقام فترة')}
            </Button>
          ) : undefined
        }
      />
      <div className="flex flex-col gap-4 p-4 sm:p-5">
        {!d.symbol && <p className="text-sm text-slate-500">{t('أضف رمز السهم أولاً من تعديل السهم.')}</p>}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Kpi label={t('مكرر الربحية (P/E)')} hint={d.latest?.epsTtm ? t('ربحية السهم (12 شهراً) {0}', [d.latest.epsTtm]) : undefined}>
            {ratio(d.pe)}
          </Kpi>
          <Kpi label={t('السعر للقيمة الدفترية (P/B)')} hint={d.latest?.bookValuePerShare ? t('القيمة الدفترية للسهم {0}', [d.latest.bookValuePerShare]) : undefined}>
            {ratio(d.pb)}
          </Kpi>
          <Kpi label={t('عائد التوزيعات')} hint={d.dividendPerShare ? (d.dividendBasis === 'recorded' ? t('من توزيعاتك المسجلة آخر 12 شهراً: {0} للسهم', [d.dividendPerShare]) : t('التوزيع للسهم {0}', [d.dividendPerShare])) : undefined}>
            {ratio(d.dividendYield, true)}
          </Kpi>
          <Kpi label={t('القيمة السوقية')}>{d.marketCap ? <MoneyText value={d.marketCap} /> : <span className="text-xs font-normal text-slate-400">{t('أدخل عدد الأسهم')}</span>}</Kpi>
        </div>
        {open && d.symbol && (
          <form onSubmit={submit} className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-3 dark:bg-slate-900/60">
            <TextField label={t('نهاية الفترة')} type="date" required max={today()} value={form.periodEnd} onChange={set('periodEnd')} />
            <TextField label={t('ربحية السهم (12 شهراً)')} inputMode="decimal" dir="ltr" value={form.epsTtm} onChange={set('epsTtm')} />
            <TextField label={t('القيمة الدفترية للسهم')} inputMode="decimal" dir="ltr" value={form.bookValuePerShare} onChange={set('bookValuePerShare')} />
            <TextField label={t('التوزيع للسهم (12 شهراً)')} inputMode="decimal" dir="ltr" value={form.dividendPerShare} onChange={set('dividendPerShare')} />
            <TextField label={t('عدد الأسهم المصدرة')} inputMode="numeric" dir="ltr" value={form.sharesOutstanding} onChange={set('sharesOutstanding')} />
            <TextField label={t('المصدر (اختياري)')} maxLength={300} value={form.source} onChange={set('source')} placeholder={t('مثال: القوائم المالية للربع الثالث')} />
            <div className="col-span-full flex justify-end">
              <Button type="submit" loading={save.isPending}>
                {t('حفظ')}
              </Button>
            </div>
          </form>
        )}
        {d.history.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-sm">
              <thead className="text-xs text-slate-500">
                <tr>
                  {[t('نهاية الفترة'), 'EPS', t('القيمة الدفترية'), t('التوزيع'), t('المصدر'), ''].map((h) => (
                    <th key={h} scope="col" className="px-2 py-1.5 text-start font-semibold">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {d.history.map((r) => (
                  <tr key={r.id}>
                    <td className="px-2 py-1.5">{formatDate(r.periodEnd)}</td>
                    <td className="num px-2 py-1.5">{r.epsTtm ?? '—'}</td>
                    <td className="num px-2 py-1.5">{r.bookValuePerShare ?? '—'}</td>
                    <td className="num px-2 py-1.5">{r.dividendPerShare ?? '—'}</td>
                    <td className="px-2 py-1.5 text-xs text-slate-500">{r.source ?? ''}</td>
                    <td className="px-2 py-1.5">
                      <button type="button" aria-label={t('حذف')} className="rounded p-1 text-slate-400 hover:text-red-600" onClick={() => remove.mutate(r.id)}>
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}
