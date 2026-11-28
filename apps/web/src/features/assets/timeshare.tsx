/**
 * A Time Share: the subscription (resort, unit, people, usage periods, beneficiaries), what is paid and
 * left of it, and its maintenance year by year — "will use / won't use" sets the year's amount (or one
 * typed by hand). Each year keeps its own amounts; its maintenance is paid like any payment of the plan.
 */
import { ASSET_LINE_STATUS_LABELS, type AssetItem, type AssetPlanLine, type AssetPlanView, Money, type TimeShareYear, t, timeShareYearSchema } from '@pfm/shared';
import { CalendarDays, Pencil, Plus, Trash2, Users, Wallet } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { EmptyState } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { formatMoney } from '../../lib/money';
import { formatShortDate } from '../../lib/format';
import { ActionsMenu, type MenuAction } from '../investments/ui';
import { useEntityForm } from '../settings/useEntityForm';
import { usePlanMutations } from './hooks';
import { LINE_STATUS_TONE } from './plan';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t('تعذر الحفظ'));
const mmdd = (v: string) => {
  const [m, d] = v.split('-');
  return `${Number(d)}/${Number(m)}`;
};

function Figure({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-0.5 font-bold text-slate-900 dark:text-white">{children}</p>
      {hint && <p className="text-[11px] text-slate-500">{hint}</p>}
    </div>
  );
}

/** "1 week", "2 weeks"… in the reader's language. */
export const usageText = (n: number, weeks: boolean) => (n === 1 ? (weeks ? t('أسبوع واحد') : t('يوم واحد')) : weeks ? t('{0} أسابيع', [n]) : t('{0} أيام', [n]));

const usageLabel = (y: Pick<TimeShareYear, 'willUse'>) => (y.willUse === true ? t('سأستخدمها') : y.willUse === false ? t('لن أستخدمها') : t('لم أحدد بعد'));

export function TimeShareTab({ asset, view, onPay }: { asset: AssetItem; view: AssetPlanView; onPay: (line: AssetPlanLine) => void }) {
  const m = usePlanMutations(asset.id);
  const toast = useToast();
  const d = asset.details;
  const c = view.plan.totals.byComponent;
  const years = view.timeShareYears;
  const [editing, setEditing] = useState<TimeShareYear | 'new' | null>(null);
  const [removing, setRemoving] = useState<TimeShareYear | null>(null);
  const choose = (y: TimeShareYear, willUse: boolean) =>
    m.setYear.mutate({ year: y.year, willUse, overrideAmount: null, dueDate: y.dueDate, notes: y.notes }, { onSuccess: () => toast.success(t('تم تحديث صيانة {0}', [y.year])), onError: (e) => toast.error(errorText(e)) });
  const menu = (y: TimeShareYear): MenuAction[] => [
    ...(y.lineId !== null && Money.of(y.remaining).isPositive() ? [{ key: 'pay', label: t('سداد'), icon: <Wallet />, onSelect: () => onPay(view.plan.lines.find((l) => l.id === y.lineId)!) }] : []),
    { key: 'edit', label: t('تعديل'), icon: <Pencil />, onSelect: () => setEditing(y) },
    ...(Money.of(y.paid).isZero() ? [{ key: 'delete', label: t('حذف'), icon: <Trash2 />, danger: true, onSelect: () => setRemoving(y) }] : []),
  ];
  const periods = d.periods ?? [];
  const beneficiaries = d.beneficiaries ?? [];
  const nextYear = years.length ? Math.max(...years.map((y) => y.year)) + 1 : Number(new Date().getFullYear());

  return (
    <div className="flex flex-col gap-4" data-timeshare>
      <Card className="p-4 sm:p-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Figure label={t('إجمالي قيمة الاشتراك')} hint={asset.purchasePrice && Money.of(c.principal.total).isZero() ? t('لا يوجد جدول سداد') : undefined}>
            <MoneyText value={Money.of(c.principal.total).isZero() ? (asset.purchasePrice ?? '0') : c.principal.total} />
          </Figure>
          <Figure label={t('المدفوع من الاشتراك')} hint={t('المتبقي {0}', [formatMoney(c.principal.remaining)])}>
            <MoneyText value={c.principal.paid} />
          </Figure>
          <Figure label={t('الصيانة المدفوعة')} hint={t('المستحق {0}', [formatMoney(c.maintenance.remaining)])}>
            <MoneyText value={c.maintenance.paid} />
          </Figure>
          <Figure label={t('مصاريف إضافية')} hint={t('المدفوع {0}', [formatMoney(c.fee.paid)])}>
            <MoneyText value={c.fee.total} />
          </Figure>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t('الاشتراك ومواعيد الاستخدام')} icon={<CalendarDays className="size-4" />} />
          <dl className="grid gap-x-4 gap-y-1.5 px-4 pb-4 text-sm sm:grid-cols-2 sm:px-5">
            {[
              [t('المنتجع'), d.resort],
              [t('الوحدة'), [d.unitName, d.unitNumber].filter(Boolean).join(' · ')],
              [t('عدد الأفراد'), d.maxPersons],
              [t('مدة الاستخدام'), d.usageAmount ? usageText(Number(d.usageAmount), d.usageUnit === 'weeks') : null],
              [t('بداية الملكية'), d.ownershipStart ? formatShortDate(String(d.ownershipStart)) : null],
            ]
              .filter(([, v]) => v !== null && v !== undefined && v !== '')
              .map(([k, v]) => (
                <div key={String(k)} className="flex justify-between gap-2 border-b border-slate-100 py-1 dark:border-slate-800">
                  <dt className="text-slate-500">{k}</dt>
                  <dd className="font-medium text-slate-900 dark:text-white">{String(v)}</dd>
                </div>
              ))}
          </dl>
          {periods.length === 0 ? (
            <p className="px-4 pb-4 text-xs text-slate-500 sm:px-5">{t('لم تُحدد فترات الاستخدام — أضفها من «تعديل».')}</p>
          ) : (
            <ul className="flex flex-wrap gap-2 px-4 pb-4 sm:px-5">
              {periods.map((p, i) => (
                <li key={i}>
                  <Badge tone="info" dot={false}>
                    {p.label ? `${p.label}: ` : ''}
                    <span className="num">{t('من {0} إلى {1}', [mmdd(p.from), mmdd(p.to)])}</span>
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card>
          <CardHeader title={t('المستفيدون والتوريث')} icon={<Users className="size-4" />} />
          {beneficiaries.length === 0 ? (
            <p className="px-4 pb-4 text-xs text-slate-500 sm:px-5">{t('لا يوجد مستفيدون مسجلون — أضفهم من «تعديل».')}</p>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {beneficiaries.map((b, i) => (
                <li key={i} className="flex items-center justify-between gap-2 px-4 py-2 text-sm sm:px-5">
                  <span>
                    <span className="font-semibold">{b.name}</span>
                    {b.relation && <span className="text-slate-500"> · {b.relation}</span>}
                  </span>
                  {b.sharePercent && <span className="num text-slate-600 dark:text-slate-300">{Number(b.sharePercent)}%</span>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader
          title={t('الصيانة السنوية')}
          subtitle={t('كل سنة: هتستخدم الوحدة ولا لا — وقيمة صيانتها بحسب اختيارك. كل سنة تحتفظ بقيمتها.')}
          actions={
            asset.status !== 'archived' ? (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-add-year>
                {t('سنة')}
              </Button>
            ) : undefined
          }
        />
        {years.length === 0 ? (
          <EmptyState compact icon={<CalendarDays />} title={t('لا توجد سنوات مسجلة')} description={t('أضف سنة لتحدد هل ستستخدم الوحدة فيها، فتُضاف صيانتها لجدول السداد.')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {years.map((y) => (
              <li key={y.year} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3 sm:px-5" data-year={y.year}>
                <span className="num w-12 text-lg font-extrabold text-slate-900 dark:text-white">{y.year}</span>
                <div className="min-w-[13rem] flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    <MoneyText value={y.amount} className="font-bold" />
                    <Badge tone={y.willUse === true ? 'brand' : y.willUse === false ? 'neutral' : 'warning'} dot={false}>
                      {usageLabel(y)}
                    </Badge>
                    {y.overrideAmount !== null && <Badge dot={false}>{t('قيمة يدوية')}</Badge>}
                    {y.status && <Badge tone={LINE_STATUS_TONE[y.status]}>{t(ASSET_LINE_STATUS_LABELS[y.status])}</Badge>}
                  </p>
                  <p className="text-xs text-slate-500">
                    {t('يستحق {0}', [formatShortDate(y.dueDate)])}
                    {Money.of(y.paid).isPositive() && <> · {t('مدفوع {0}', [formatMoney(y.paid)])}</>}
                    {' · '}
                    {t('استخدام {0} / بدون {1}', [formatMoney(y.usedAmount), formatMoney(y.unusedAmount)])}
                  </p>
                </div>
                {asset.status !== 'archived' && y.overrideAmount === null && (
                  <div className="ms-15 flex gap-1 sm:ms-0">
                    <Button size="sm" variant={y.willUse === true ? 'primary' : 'secondary'} onClick={() => choose(y, true)} disabled={m.setYear.isPending || y.willUse === true}>
                      {t('سأستخدمها')}
                    </Button>
                    <Button size="sm" variant={y.willUse === false ? 'primary' : 'secondary'} onClick={() => choose(y, false)} disabled={m.setYear.isPending || y.willUse === false}>
                      {t('لن أستخدمها')}
                    </Button>
                  </div>
                )}
                <ActionsMenu label={t('إجراءات سنة {0}', [y.year])} actions={menu(y)} />
              </li>
            ))}
          </ul>
        )}
        <p className="border-t border-slate-100 px-4 py-3 text-xs text-slate-500 sm:px-5 dark:border-slate-800">{t('المصاريف الإضافية (رسوم تغيير موعد، رسوم إدارية، صيانة استثنائية، استخدام إضافي…) تُضاف كدفعة من «جدول السداد».')}</p>
      </Card>

      {editing && <YearModal assetId={asset.id} year={editing === 'new' ? null : editing} defaultYear={nextYear} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={removing !== null}
        title={t('حذف سنة')}
        message={t('تُحذف صيانة سنة {0} من جدول السداد. لا تتأثر باقي السنوات.', [removing?.year ?? ''])}
        confirmLabel={t('حذف')}
        busy={m.deleteYear.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && m.deleteYear.mutate(removing.year, { onSuccess: () => (toast.success(t('تم الحذف')), setRemoving(null)), onError: (e) => toast.error(errorText(e)) })}
      />
    </div>
  );
}

function YearModal({ assetId, year, defaultYear, onClose }: { assetId: number; year: TimeShareYear | null; defaultYear: number; onClose: () => void }) {
  const { setYear } = usePlanMutations(assetId);
  const { form, set, errors, submit } = useEntityForm({
    year: String(year?.year ?? defaultYear),
    willUse: year ? (year.willUse === null ? '' : String(year.willUse)) : 'true',
    overrideAmount: year?.overrideAmount ?? '',
    dueDate: year?.dueDate ?? '',
    notes: year?.notes ?? '',
  });
  const onSubmit = submit(
    timeShareYearSchema,
    (d) => setYear.mutateAsync(d),
    t('تم حفظ صيانة السنة'),
    onClose,
    (f) => ({ year: f.year, willUse: f.willUse === '' ? null : f.willUse === 'true', overrideAmount: f.overrideAmount || null, dueDate: f.dueDate || null, notes: f.notes }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={setYear.isPending}
      title={year ? t('صيانة سنة {0}', [year.year]) : t('إضافة سنة')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={setYear.isPending}>
            {t('إلغاء')}
          </Button>
          <Button type="submit" form="ts-year" loading={setYear.isPending}>
            {t('حفظ')}
          </Button>
        </>
      }
    >
      <form id="ts-year" onSubmit={onSubmit} noValidate className="flex flex-col gap-4" data-year-form>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('السنة')} inputMode="numeric" value={form.year} onChange={(e) => set('year', e.target.value)} error={errors.year || undefined} disabled={!!year} required />
          <SelectField label={t('الاستخدام')} value={form.willUse} onChange={(e) => set('willUse', e.target.value)}>
            <option value="true">{t('سأستخدمها')}</option>
            <option value="false">{t('لن أستخدمها')}</option>
            <option value="">{t('لم أحدد بعد')}</option>
          </SelectField>
          <MoneyField label={t('قيمة يدوية (اختياري)')} hint={t('تحل محل قيمة الاستخدام أو عدمه لهذه السنة فقط')} value={form.overrideAmount} onChange={(e) => set('overrideAmount', e.target.value)} error={errors.overrideAmount || undefined} />
          <TextField type="date" label={t('تاريخ الاستحقاق')} hint={t('فارغ: من شهر ويوم الاستحقاق في بيانات الاشتراك')} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate || undefined} />
        </div>
        <TextField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={300} />
      </form>
    </Modal>
  );
}
