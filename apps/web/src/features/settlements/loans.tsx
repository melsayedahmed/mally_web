/**
 * Installment loans (قرض بالتقسيط) inside the debts screens: the contract's
 * terms with a live schedule preview (the server's engine — a missing term is
 * asked for, never assumed), the schedule with what is paid of each
 * installment, early settlement and editing installments nothing was paid on.
 */
import {
  LOAN_FREQUENCIES,
  LOAN_FREQUENCY_LABELS,
  LOAN_INSTALLMENT_STATUS_LABELS,
  LOAN_INTEREST_METHODS,
  LOAN_INTEREST_METHOD_LABELS,
  LOAN_RATE_BASES,
  LOAN_RATE_BASIS_LABELS,
  type LoanFeesTiming,
  type LoanFrequency,
  type LoanInstallmentItem,
  type LoanInstallmentStatus,
  type LoanInterestMethod,
  type LoanRateBasis,
  type LoanSchedule,
  type LoanTermsData,
  Money,
  type SettlementDetail,
  loanInstallmentUpdateSchema,
  loanSettleSchema,
  loanSettlementQuote,
  t,
  today,
} from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, ChevronDown, CirclePlus, Info, Pencil } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, type BadgeTone, MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { SkeletonTable } from '../../components/ui/States';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { formatShortDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { newRequestId } from '../../lib/request-id';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useSettlementMutations } from './hooks';

// ---------------------------------------------------------------- terms (form state ↔ API)

export interface LoanTermsForm {
  firstDueDate: string;
  frequency: LoanFrequency;
  intervalDays: string;
  /** 'count' (number of installments) or 'amount' (installment amount; the count is what it takes). */
  sizing: 'count' | 'amount';
  count: string;
  installmentAmount: string;
  interestMethod: LoanInterestMethod;
  rate: string;
  rateBasis: LoanRateBasis;
  interestAmount: string;
  fees: string;
  feesTiming: LoanFeesTiming;
  balloon: string;
  contractTotal: string;
}

export function loanTermsForm(terms?: LoanTermsData | null): LoanTermsForm {
  return {
    firstDueDate: terms?.firstDueDate ?? '',
    frequency: terms?.frequency ?? 'monthly',
    intervalDays: terms?.intervalDays ? String(terms.intervalDays) : '',
    sizing: terms && terms.count === null && terms.installmentAmount ? 'amount' : 'count',
    count: terms?.count ? String(terms.count) : '',
    installmentAmount: terms?.installmentAmount ?? '',
    interestMethod: terms?.interestMethod ?? 'none',
    rate: terms?.rate ?? '',
    rateBasis: terms?.rateBasis ?? 'annual_nominal',
    interestAmount: terms?.interestAmount ?? '',
    fees: terms?.fees ?? '',
    feesTiming: terms?.feesTiming ?? 'first',
    balloon: terms?.balloon ?? '',
    contractTotal: terms?.contractTotal ?? '',
  };
}

/** The API's loan terms (empty fields → null; the server keeps only what the method uses). */
export function loanTermsBody(f: LoanTermsForm) {
  const rated = f.interestMethod === 'flat_rate' || f.interestMethod === 'reducing_balance';
  return {
    firstDueDate: f.firstDueDate,
    frequency: f.frequency,
    intervalDays: f.frequency === 'custom' ? f.intervalDays || null : null,
    count: f.sizing === 'count' ? f.count || null : null,
    installmentAmount: f.sizing === 'amount' ? f.installmentAmount || null : null,
    interestMethod: f.interestMethod,
    rate: rated ? f.rate || null : null,
    rateBasis: rated ? f.rateBasis : null,
    interestAmount: f.interestMethod === 'fixed_amount' ? f.interestAmount || null : null,
    fees: f.fees || null,
    feesTiming: f.feesTiming,
    balloon: f.balloon || null,
    contractTotal: f.contractTotal || null,
  };
}

/** A field error from the loan terms, from the client check (loan.x) or the server (x). */
export const termError = (errors: Record<string, string>, key: string) => errors[`loan.${key}`] || errors[key] || undefined;

const segmentClass = (on: boolean) =>
  cn(
    'min-h-9 rounded-lg px-3 text-sm font-semibold ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60',
    on ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700',
  );

/** The contract's terms: dates and frequency, how many installments, interest, fees, balloon, the contract total. */
export function LoanTermsFields({ form, set, errors }: { form: LoanTermsForm; set: <K extends keyof LoanTermsForm>(k: K, v: LoanTermsForm[K]) => void; errors: Record<string, string> }) {
  const rated = form.interestMethod === 'flat_rate' || form.interestMethod === 'reducing_balance';
  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
      <legend className="px-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{t('شروط القرض')}</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField label={t('تاريخ أول قسط')} type="date" required value={form.firstDueDate} onChange={(e) => set('firstDueDate', e.target.value)} error={termError(errors, 'firstDueDate')} />
        <SelectField label={t('دورية الأقساط')} required value={form.frequency} onChange={(e) => set('frequency', e.target.value as LoanFrequency)} error={termError(errors, 'frequency')}>
          {LOAN_FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {LOAN_FREQUENCY_LABELS[f]}
            </option>
          ))}
        </SelectField>
      </div>
      {form.frequency === 'custom' && (
        <TextField label={t('عدد الأيام بين كل قسط والتالي')} type="number" inputMode="numeric" min={1} max={366} required value={form.intervalDays} onChange={(e) => set('intervalDays', e.target.value)} error={termError(errors, 'intervalDays')} />
      )}

      <div className="flex flex-col gap-2">
        <div role="radiogroup" aria-label={t('حجم الأقساط')} className="flex flex-wrap gap-1.5">
          {(
            [
              ['count', t('أعرف عدد الأقساط')],
              ['amount', t('أعرف قيمة القسط')],
            ] as const
          ).map(([v, label]) => (
            <button key={v} type="button" role="radio" aria-checked={form.sizing === v} onClick={() => set('sizing', v)} className={segmentClass(form.sizing === v)}>
              {label}
            </button>
          ))}
        </div>
        {form.sizing === 'count' ? (
          <TextField label={t('عدد الأقساط')} type="number" inputMode="numeric" min={1} max={360} required value={form.count} onChange={(e) => set('count', e.target.value)} error={termError(errors, 'count')} />
        ) : (
          <MoneyField
            label={t('قيمة القسط')}
            required
            value={form.installmentAmount}
            onChange={(e) => set('installmentAmount', e.target.value)}
            error={termError(errors, 'installmentAmount') ?? termError(errors, 'count')}
            hint={t('يُحسب عدد الأقساط منها (بدون فوائد أو بفائدة متناقصة)')}
          />
        )}
      </div>

      <SelectField label={t('الفائدة')} required value={form.interestMethod} onChange={(e) => set('interestMethod', e.target.value as LoanInterestMethod)} error={termError(errors, 'interestMethod')}>
        {LOAN_INTEREST_METHODS.map((m) => (
          <option key={m} value={m}>
            {LOAN_INTEREST_METHOD_LABELS[m]}
          </option>
        ))}
      </SelectField>
      {rated && (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('نسبة الفائدة %')} required inputMode="decimal" value={form.rate} onChange={(e) => set('rate', e.target.value)} error={termError(errors, 'rate')} hint={t('كما في العقد')} />
          <SelectField label={t('نوع النسبة')} required value={form.rateBasis} onChange={(e) => set('rateBasis', e.target.value as LoanRateBasis)} error={termError(errors, 'rateBasis')}>
            {LOAN_RATE_BASES.filter((b) => form.interestMethod === 'reducing_balance' || b !== 'annual_effective').map((b) => (
              <option key={b} value={b}>
                {LOAN_RATE_BASIS_LABELS[b]}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {form.interestMethod === 'fixed_amount' && (
        <MoneyField
          label={t('إجمالي الفائدة')}
          value={form.interestAmount}
          onChange={(e) => set('interestAmount', e.target.value)}
          error={termError(errors, 'interestAmount')}
          hint={t('اتركه فارغاً إذا كتبت إجمالي السداد في العقد: الفائدة = الإجمالي − الأصل − الرسوم')}
        />
      )}
      <p className="flex gap-1.5 text-xs leading-5 text-slate-500">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {form.interestMethod === 'none'
          ? t('يقسم أصل القرض على الأقساط؛ فروق القروش تُضاف للأقساط الأخيرة.')
          : form.interestMethod === 'fixed_amount'
            ? t('مبلغ الفائدة يوزع بالتساوي على الأقساط، منفصلاً عن الأصل.')
            : form.interestMethod === 'flat_rate'
              ? t('الفائدة على أصل القرض كاملاً طوال المدة (أصل × نسبة الفترة × عدد الأقساط).')
              : t('قسط ثابت؛ فائدة كل فترة على الأصل المتبقي. النسبة السنوية الاسمية تُقسم على عدد الأقساط في السنة.')}
      </p>

      <div className="grid gap-4 sm:grid-cols-2">
        <MoneyField label={t('الرسوم والمصاريف')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={termError(errors, 'fees')} hint={t('اختياري')} />
        <SelectField label={t('توقيت الرسوم')} value={form.feesTiming} onChange={(e) => set('feesTiming', e.target.value as LoanFeesTiming)}>
          <option value="first">{t('مع القسط الأول')}</option>
          <option value="spread">{t('موزعة على الأقساط')}</option>
        </SelectField>
        <MoneyField label={t('دفعة أخيرة كبيرة (Balloon)')} value={form.balloon} onChange={(e) => set('balloon', e.target.value)} error={termError(errors, 'balloon')} hint={t('اختياري — جزء من الأصل يُدفع مع آخر قسط')} />
        <MoneyField
          label={t('إجمالي السداد في العقد')}
          value={form.contractTotal}
          onChange={(e) => set('contractTotal', e.target.value)}
          error={termError(errors, 'contractTotal')}
          hint={t('اختياري — يُطابق عليه الجدول (فروق التقريب في القسط الأخير)')}
        />
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------- preview

function PreviewRow({ label, value, strong, hint }: { label: string; value: ReactNode; strong?: boolean; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-slate-500">
        {label}
        {hint && <span className="block text-[11px] text-slate-400">{hint}</span>}
      </dt>
      <dd className={cn('text-end', strong ? 'text-base font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100')}>{value}</dd>
    </div>
  );
}

/** The schedule the server's engine gives the terms (nothing is saved); its error names what is missing. */
export function LoanSchedulePreview({ principal, date, terms }: { principal: string; date: string; terms: LoanTermsForm }) {
  const body = useDebounced(JSON.stringify({ principal, date, loan: loanTermsBody(terms) }), 400);
  const ready = Money.isValid(principal) && Money.of(principal).isPositive() && !!date && !!terms.firstDueDate;
  const q = useQuery({
    queryKey: ['debts', 'schedule-preview', body],
    queryFn: () => api.post<LoanSchedule>('/debts/schedule-preview', JSON.parse(body)),
    enabled: ready,
    retry: false,
  });
  const [open, setOpen] = useState(false);
  if (!ready) return <p className="rounded-xl bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-800/50">{t('اكتب أصل القرض وتاريخ أول قسط لعرض جدول الأقساط.')}</p>;
  if (q.isPending) return <SkeletonTable rows={4} columns={4} title={false} />;
  if (q.isError) {
    return <p className="rounded-xl bg-amber-50 p-3 text-sm leading-6 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">{q.error instanceof ApiError ? q.error.message : t('تعذر حساب الجدول')}</p>;
  }
  const s = q.data;
  const last = s.lines[s.lines.length - 1]!;
  return (
    <section aria-label={t('معاينة جدول الأقساط')} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/40">
      <dl className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
        <PreviewRow label={t('أصل القرض')} value={<MoneyText value={s.totalPrincipal} />} />
        <PreviewRow label={t('الفوائد')} value={<MoneyText value={s.totalInterest} />} hint={s.periodicRate ? t('نسبة الفترة المستخدمة {0}%', [(Number(s.periodicRate) * 100).toFixed(4)]) : undefined} />
        <PreviewRow label={t('الرسوم')} value={<MoneyText value={s.totalFees} />} />
        <PreviewRow label={t('إجمالي السداد')} value={<MoneyText value={s.total} />} strong hint={Money.of(s.reconciled).isZero() ? undefined : t('طوبق على إجمالي العقد بفرق {0} في القسط الأخير', [formatMoney(s.reconciled)])} />
        <PreviewRow label={t('عدد الأقساط')} value={<span className="num">{s.count}</span>} />
        <PreviewRow label={t('القسط المعتاد')} value={<MoneyText value={s.regularAmount} />} strong />
        <PreviewRow label={t('أول قسط / آخر قسط')} value={<span className="num">{`${formatShortDate(s.lines[0]!.dueDate)} — ${formatShortDate(last.dueDate)}`}</span>} />
      </dl>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
        <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden /> {open ? t('إخفاء الجدول') : t('عرض جدول الأقساط')}
      </button>
      {open && (
        <ol className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200 bg-white text-xs dark:divide-slate-800 dark:border-slate-700 dark:bg-slate-900">
          {s.lines.map((l) => (
            <li key={l.number} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="num w-9 shrink-0 font-semibold text-slate-500">{l.number}</span>
              <span className="min-w-0 flex-1">
                <span className="num block text-slate-700 dark:text-slate-200">{formatShortDate(l.dueDate)}</span>
                <span className="block truncate text-[11px] text-slate-400">
                  {t('أصل {0}', [formatMoney(l.principal)])}
                  {Money.of(l.interest).isPositive() && t(' · فائدة {0}', [formatMoney(l.interest)])}
                  {Money.of(l.fees).isPositive() && t(' · رسوم {0}', [formatMoney(l.fees)])}
                </span>
              </span>
              <span className="num shrink-0 whitespace-nowrap font-semibold text-slate-900 dark:text-white">{formatMoney(l.amount)}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

// ---------------------------------------------------------------- the schedule

const STATUS_TONE: Record<LoanInstallmentStatus, BadgeTone> = { upcoming: 'neutral', due: 'warning', partial: 'info', paid: 'success', overdue: 'danger' };

export function InstallmentStatusBadge({ status }: { status: LoanInstallmentStatus }) {
  return <Badge tone={STATUS_TONE[status]}>{LOAN_INSTALLMENT_STATUS_LABELS[status]}</Badge>;
}

/** Every installment: its parts, what is paid and what is left; an installment nothing was paid on can be edited. */
export function LoanScheduleTable({
  items,
  onEdit,
  onPay,
}: {
  items: LoanInstallmentItem[];
  onEdit: (i: LoanInstallmentItem) => void;
  /** Mark it paid (the whole remaining amount) or record a partial payment on it. */
  onPay?: (i: LoanInstallmentItem, partial: boolean) => void;
}) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (!desktop) return <LoanScheduleCards items={items} onEdit={onEdit} onPay={onPay} />;
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/50">
          <tr>
            {[t('رقم'), t('الاستحقاق'), t('الأصل'), t('الفائدة'), t('الرسوم'), t('القسط'), t('المدفوع'), t('المتبقي'), t('الحالة'), ''].map((h, i) => (
              <th key={i} scope="col" className={cn('px-2.5 py-2 font-medium', i >= 2 && i <= 7 ? 'text-end' : 'text-start')}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((i) => (
            <tr key={i.id} className={cn(i.status === 'overdue' && 'bg-rose-50/40 dark:bg-rose-500/5')}>
              <td className="num px-2.5 py-2 font-semibold text-slate-500">{i.number}</td>
              <td className="num whitespace-nowrap px-2.5 py-2">{formatShortDate(i.dueDate)}</td>
              <td className="px-2.5 py-2 text-end"><MoneyText value={i.principal} /></td>
              <td className="px-2.5 py-2 text-end"><MoneyText value={i.interest} /></td>
              <td className="px-2.5 py-2 text-end"><MoneyText value={i.fees} /></td>
              <td className="px-2.5 py-2 text-end font-semibold"><MoneyText value={i.amount} /></td>
              <td className="px-2.5 py-2 text-end text-emerald-700 dark:text-emerald-300"><MoneyText value={i.paid} /></td>
              <td className="px-2.5 py-2 text-end"><MoneyText value={i.remaining} className={i.status === 'paid' ? 'text-slate-400' : 'font-medium'} /></td>
              <td className="px-2.5 py-2"><InstallmentStatusBadge status={i.status} /></td>
              <td className="whitespace-nowrap px-1 py-1 text-end">
                {onPay && i.status !== 'paid' && (
                  <>
                    <Button size="sm" variant="ghost" aria-label={t('تسجيل القسط {0} كمدفوع', [i.number])} title={t('تسجيل كمدفوع')} onClick={() => onPay(i, false)} icon={<CheckCircle2 className="size-4 text-emerald-600" />} />
                    <Button size="sm" variant="ghost" aria-label={t('دفعة جزئية على القسط {0}', [i.number])} title={t('دفعة جزئية')} onClick={() => onPay(i, true)} icon={<CirclePlus className="size-4" />} />
                  </>
                )}
                {i.editable && <Button size="sm" variant="ghost" aria-label={t('تعديل القسط {0}', [i.number])} title={t('تعديل')} onClick={() => onEdit(i)} icon={<Pencil className="size-4" />} />}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Phones and tablets: one card per installment — the same figures and the same actions as the table. */
function LoanScheduleCards({ items, onEdit, onPay }: { items: LoanInstallmentItem[]; onEdit: (i: LoanInstallmentItem) => void; onPay?: (i: LoanInstallmentItem, partial: boolean) => void }) {
  return (
    <ul className="flex flex-col gap-2">
      {items.map((i) => (
        <li key={i.id} className={cn('rounded-xl border border-slate-100 px-3 py-2.5 dark:border-slate-800', i.status === 'overdue' && 'border-rose-200 bg-rose-50/40 dark:border-rose-500/20 dark:bg-rose-500/5')}>
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
              {t('القسط {0}', [i.number])}
              <span className="num text-xs font-medium text-slate-500">{formatShortDate(i.dueDate)}</span>
            </span>
            <InstallmentStatusBadge status={i.status} />
          </div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <MoneyText value={i.amount} className="text-base font-extrabold text-slate-900 dark:text-white" />
            <span className="text-xs text-slate-500">
              {t('المتبقي')} <MoneyText value={i.remaining} className={i.status === 'paid' ? 'text-slate-400' : 'font-semibold text-slate-700 dark:text-slate-200'} />
            </span>
          </div>
          <dl className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-slate-500">
            {[
              [t('الأصل'), i.principal],
              [t('الفائدة'), i.interest],
              [t('الرسوم'), i.fees],
              [t('المدفوع'), i.paid],
            ].map(([label, value]) => (
              <div key={label} className="flex justify-between gap-2">
                <dt>{label}</dt>
                <dd>
                  <MoneyText value={value!} className={label === t('المدفوع') ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-200'} />
                </dd>
              </div>
            ))}
          </dl>
          {((onPay && i.status !== 'paid') || i.editable) && (
            <div className="mt-1.5 flex flex-wrap justify-end gap-1">
              {onPay && i.status !== 'paid' && (
                <>
                  <Button size="sm" variant="ghost" aria-label={t('تسجيل القسط {0} كمدفوع', [i.number])} onClick={() => onPay(i, false)} icon={<CheckCircle2 className="size-4 text-emerald-600" />}>
                    {t('تسجيل كمدفوع')}
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={t('دفعة جزئية على القسط {0}', [i.number])} onClick={() => onPay(i, true)} icon={<CirclePlus className="size-4" />}>
                    {t('دفعة جزئية')}
                  </Button>
                </>
              )}
              {i.editable && (
                <Button size="sm" variant="ghost" aria-label={t('تعديل القسط {0}', [i.number])} onClick={() => onEdit(i)} icon={<Pencil className="size-4" />}>
                  {t('تعديل')}
                </Button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

const footer = (formId: string, busy: boolean, onClose: () => void, label: string) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

/** Edit an installment nothing was paid on: its date, interest and fees (its principal stays, so the schedule repays the principal). */
export function InstallmentEditModal({ record, item, onClose }: { record: SettlementDetail; item: LoanInstallmentItem; onClose: () => void }) {
  const { editInstallment } = useSettlementMutations('debt');
  const { form, set, errors, submit } = useEntityForm({ dueDate: item.dueDate, interest: item.interest, fees: item.fees });
  const onSubmit = submit(loanInstallmentUpdateSchema, (data) => editInstallment.mutateAsync({ id: record.id, installmentId: item.id, patch: data }), t('تم حفظ القسط'), onClose);
  return (
    <Modal open onClose={onClose} busy={editInstallment.isPending} size="sm" title={t('تعديل القسط {0}', [item.number])} footer={footer('installment-form', editInstallment.isPending, onClose, t('حفظ'))}>
      <form id="installment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <p className="rounded-xl bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
          {t('أصل القسط {0} لا يتغير. لم يُدفع من هذا القسط شيء، فتعديله لا يغير أي دفعة مسجلة.', [formatMoney(item.principal)])}
        </p>
        <TextField label={t('تاريخ الاستحقاق')} type="date" required value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate} />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('الفائدة')} value={form.interest} onChange={(e) => set('interest', e.target.value)} error={errors.interest} />
          <MoneyField label={t('الرسوم')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={errors.fees} />
        </div>
      </form>
    </Modal>
  );
}

/** Early settlement: everything still owed, or without the interest of installments not due yet (per the contract). */
export function SettleLoanModal({ record, onClose }: { record: SettlementDetail; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { settle } = useSettlementMutations('debt');
  const [requestId] = useState(newRequestId);
  const todayDate = today();
  const { form, set, errors, submit } = useEntityForm({
    date: todayDate < record.date ? record.date : todayDate,
    walletId: String(record.repaymentWalletId ?? record.walletId ?? ''),
    waiveFutureInterest: false,
    notes: '',
  });
  const lines = (record.installments ?? []).map((i) => ({ ...i }));
  const quote = loanSettlementQuote(lines, form.date || todayDate, form.waiveFutureInterest);
  const onSubmit = submit(
    loanSettleSchema,
    (data) => settle.mutateAsync({ id: record.id, body: data }),
    t('تم السداد المبكر للقرض'),
    onClose,
    (f) => ({ ...f, walletId: f.walletId ? Number(f.walletId) : undefined, requestId }),
  );
  return (
    <Modal open onClose={onClose} busy={settle.isPending} size="sm" title={t('سداد مبكر — {0}', [record.personName])} footer={footer('settle-form', settle.isPending, onClose, t('سداد'))}>
      <form id="settle-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div className="rounded-xl bg-slate-50 p-3 text-sm dark:bg-slate-800/50">
          <p className="text-slate-500">{t('المبلغ المطلوب للسداد')}</p>
          <MoneyText value={quote.total} className="text-xl font-bold text-slate-900 dark:text-white" />
          {Money.of(quote.waivedInterest).isPositive() && <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">{t('بدون فوائد الأقساط القادمة: {0}', [formatMoney(quote.waivedInterest)])}</p>}
        </div>
        <label className="flex cursor-pointer items-start gap-2.5 text-[13px] leading-6 text-slate-800 dark:text-slate-100">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.waiveFutureInterest} onChange={(e) => set('waiveFutureInterest', e.target.checked)} />
          <span>
            {t('العقد يسقط فوائد الأقساط التي لم يحل موعدها')}
            <span className="block text-xs text-slate-500">{t('تُحذف فائدة الأقساط القادمة من الجدول، والرسوم تبقى. لا تختره إلا إذا نص العقد على ذلك.')}</span>
          </span>
        </label>
        <TextField label={t('التاريخ')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        <SelectField label={t('المحفظة المدفوع منها')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
          <option value="">{t('اختر المحفظة…')}</option>
          {selectableOptions(inCurrency(wallets.data)).map((o) => (
            <option key={o.id} value={o.id}>
              {optionLabel(o)}
            </option>
          ))}
        </SelectField>
        <TextAreaField label={t('ملاحظات')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}
