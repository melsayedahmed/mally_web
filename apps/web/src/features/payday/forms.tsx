import {
  SALARY_ASSOCIATION_TIMING_LABELS,
  SALARY_DEDUCTION_ACTION_LABELS,
  SALARY_DEDUCTION_KIND_LABELS,
  SALARY_DEDUCTION_TIMING_LABELS,
  SALARY_FREQUENCY_LABELS,
  SALARY_WEEKEND_RULE_LABELS,
  type SalaryAmountSource,
  type SalaryAssociationTiming,
  type SalaryDeductionAction,
  type SalaryDeductionItem,
  type SalaryDeductionKind,
  type SalaryDeductionTiming,
  type SalaryFrequency,
  type SalaryRecurringItem,
  type SalaryScheduleView,
  type SalaryWeekendRule,
  WEEKDAY_NAMES,
  addDays,
  adjustForWeekend,
  isMonthDayFrequency,
  isValidIsoDate,
  salaryDeductionSchema,
  salaryScheduleSchema,
  scheduledPayments,
  today,
  weekdayOf,
} from '@pfm/shared';
import { CalendarClock, Link2, Plus, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate, formatWeekday } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useSettlementList } from '../settlements/hooks';
import { useSalaryMutations } from './hooks';
import { t as tl } from '@pfm/shared';

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);

/** A row of choice chips (single select), as a radio group. */
export function Segmented<T extends string>({ label, value, options, onChange, className }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1 dark:bg-slate-800/80', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'min-h-9 flex-1 whitespace-nowrap rounded-lg px-3 text-[13px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50',
            value === o.value ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white' : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function FormSection({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 border-t border-slate-100 pt-4 first:border-0 first:pt-0 dark:border-slate-800">
      <div>
        <h3 className="text-[13px] font-bold text-slate-800 dark:text-slate-100">{title}</h3>
        {hint && <p className="mt-0.5 text-xs leading-5 text-slate-500">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- schedule

const PRESETS: { label: string; days: [number, number] }[] = [
  { label: tl('1 و 16'), days: [1, 16] },
  { label: tl('1 و 15'), days: [1, 15] },
  { label: tl('15 و 30'), days: [15, 30] },
];
const slotCount: Record<SalaryFrequency, number> = { monthly: 1, semi_monthly: 2, weekly: 1, biweekly: 1, custom: 2 };

interface SlotRow {
  day: string;
  amount: string;
}

/** The first date on or after `from` that falls on `weekday`. */
const nextWeekday = (from: string, weekday: number) => addDays(from, (weekday - weekdayOf(from) + 7) % 7);

export function ScheduleFormModal({ schedule, onClose }: { schedule: SalaryScheduleView; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const sources = useMasterList('income-sources');
  const { saveSchedule } = useSalaryMutations();
  const isNew = schedule.isDefault;
  const { form, set, errors, submit } = useEntityForm({
    frequency: (isNew ? 'semi_monthly' : schedule.frequency) as SalaryFrequency,
    anchorDate: isNew ? today() : schedule.anchorDate,
    weekday: String(weekdayOf(isNew ? today() : schedule.anchorDate)),
    slots: schedule.slots.map((s) => ({ day: s.day ? String(s.day) : '', amount: s.amount ?? '' })) as SlotRow[],
    amountSource: (isNew ? 'per_payment' : schedule.amountSource) as SalaryAmountSource,
    weekendRule: schedule.weekendRule as SalaryWeekendRule,
    weekendDays: schedule.weekendDays,
    associationTiming: schedule.associationTiming as SalaryAssociationTiming,
    incomeSourceId: schedule.incomeSourceId ? String(schedule.incomeSourceId) : '',
    walletId: schedule.walletId ? String(schedule.walletId) : '',
  });
  const monthDays = isMonthDayFrequency(form.frequency);
  const perPayment = form.amountSource === 'per_payment';

  const setFrequency = (f: SalaryFrequency) => {
    set('frequency', f);
    const n = slotCount[f];
    const rows = form.slots.slice(0, n);
    while (rows.length < n) rows.push({ day: '', amount: rows[0]?.amount ?? '' });
    set('slots', rows);
  };
  const setSlot = (i: number, patch: Partial<SlotRow>) => set('slots', form.slots.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const preset = (days: [number, number]) => set('slots', days.map((d, i) => ({ day: String(d), amount: form.slots[i]?.amount ?? '' })));

  const anchor = form.frequency === 'weekly' && isValidIsoDate(form.anchorDate) ? nextWeekday(form.anchorDate, Number(form.weekday)) : form.anchorDate;
  const prepare = (f: typeof form) => ({
    frequency: f.frequency,
    anchorDate: f.frequency === 'weekly' && isValidIsoDate(f.anchorDate) ? nextWeekday(f.anchorDate, Number(f.weekday)) : f.anchorDate,
    amountSource: f.amountSource,
    slots: f.slots.map((s) => ({ day: isMonthDayFrequency(f.frequency) ? (s.day ? Number(s.day) : null) : null, amount: f.amountSource === 'per_payment' ? s.amount : null })),
    weekendRule: f.weekendRule,
    weekendDays: f.weekendDays,
    associationTiming: f.associationTiming,
    incomeSourceId: f.incomeSourceId ? Number(f.incomeSourceId) : null,
    walletId: f.walletId ? Number(f.walletId) : null,
  });
  const onSubmit = submit(salaryScheduleSchema, (data) => saveSchedule.mutateAsync(data), tl('تم حفظ جدول المرتب'), onClose, prepare);

  // Live preview of the next expected dates.
  const parsed = salaryScheduleSchema.safeParse(prepare(form));
  const preview = parsed.success
    ? scheduledPayments(parsed.data, today() > parsed.data.anchorDate ? today() : parsed.data.anchorDate, addDays(today(), 120))
        .slice(0, 4)
        .map((p) => adjustForWeekend(p.scheduledDate, parsed.data.weekendRule, parsed.data.weekendDays))
    : [];

  return (
    <Modal
      open
      onClose={onClose}
      busy={saveSchedule.isPending}
      variant="drawer"
      title={tl('جدول المرتب')}
      description={tl('متى يصلك المرتب وكم يصلك في كل مرة. تغيير الجدول لا يغيّر أي مرتب أو عملية سُجّلت من قبل.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={saveSchedule.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="salary-schedule-form" loading={saveSchedule.isPending}>
            {tl('حفظ الجدول')}
          </Button>
        </>
      }
    >
      <form id="salary-schedule-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <FormSection title={tl('كم مرة يصلك المرتب؟')}>
          <Segmented
            label={tl('عدد مرات القبض')}
            value={form.frequency}
            onChange={setFrequency}
            className="grid grid-cols-2 sm:grid-cols-3"
            options={(['monthly', 'semi_monthly', 'weekly', 'biweekly', 'custom'] as const).map((f) => ({ value: f, label: SALARY_FREQUENCY_LABELS[f] }))}
          />
        </FormSection>

        <FormSection title={tl('المواعيد والمبالغ')} hint={monthDays ? tl('لو اليوم غير موجود في الشهر (مثل 31 في أبريل) يكون القبض في آخر يوم من الشهر.') : undefined}>
          <Segmented
            label={tl('مصدر المبلغ المتوقع')}
            value={form.amountSource}
            onChange={(v) => set('amountSource', v)}
            options={[
              { value: 'per_payment', label: tl('مبلغ محدد لكل قبض') },
              { value: 'income_plan', label: tl('من تخطيط الدخل') },
            ]}
          />
          {!perPayment && <p className="text-xs leading-5 text-slate-500">{tl('يُقسم الدخل المتوقع لكل شهر (من صفحة تخطيط الدخل) بالتساوي على مرات القبض في ذلك الشهر.')}</p>}

          {form.frequency === 'semi_monthly' && (
            <div className="flex flex-wrap items-center gap-1.5" aria-label={tl('اختيارات سريعة')}>
              {PRESETS.map((p) => {
                const active = form.slots.map((s) => s.day).join(',') === p.days.join(',');
                return (
                  <button
                    key={p.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => preset(p.days)}
                    className={cn(
                      'h-8 rounded-full px-3 text-xs font-semibold ring-1 ring-inset transition-colors',
                      active ? 'bg-brand-50 text-brand-700 ring-brand-300 dark:bg-brand-500/15 dark:text-brand-300 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800',
                    )}
                  >
                    {tl('يوم {0}', [p.label])}
                  </button>
                );
              })}
              <span className="text-xs text-slate-400">{tl('أو اختر يومين بنفسك')}</span>
            </div>
          )}

          {monthDays ? (
            <div className="flex flex-col gap-3">
              {form.slots.map((s, i) => (
                <div key={i} className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] items-start gap-2">
                  <SelectField label={form.slots.length > 1 ? tl('اليوم {0}', [i + 1]) : tl('يوم القبض')} required value={s.day} onChange={(e) => setSlot(i, { day: e.target.value })} error={errors[`slots.${i}.day`]}>
                    <option value="">{tl('اليوم…')}</option>
                    {DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </SelectField>
                  {perPayment ? (
                    <MoneyField label={tl('المبلغ المتوقع')} required value={s.amount} onChange={(e) => setSlot(i, { amount: e.target.value })} error={errors[`slots.${i}.amount`]} />
                  ) : (
                    <span />
                  )}
                  {form.frequency === 'custom' && form.slots.length > 1 ? (
                    <Button variant="ghost" size="icon" className="mt-6" aria-label={tl('حذف الموعد {0}', [i + 1])} icon={<Trash2 className="size-4" />} onClick={() => set('slots', form.slots.filter((_, j) => j !== i))} />
                  ) : (
                    <span className="w-0" />
                  )}
                </div>
              ))}
              {form.frequency === 'custom' && form.slots.length < 4 && (
                <Button variant="secondary" size="sm" className="self-start" icon={<Plus className="size-4" />} onClick={() => set('slots', [...form.slots, { day: '', amount: '' }])}>
                  {tl('إضافة موعد')}
                </Button>
              )}
              <TextField label={tl('أول موعد قبض متوقع')} type="date" required value={form.anchorDate} onChange={(e) => set('anchorDate', e.target.value)} error={errors.anchorDate} hint={tl('لا يُتوقع أي مرتب قبل هذا التاريخ.')} />
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {form.frequency === 'weekly' ? (
                <SelectField label={tl('يوم القبض')} required value={form.weekday} onChange={(e) => set('weekday', e.target.value)}>
                  {WEEKDAY_NAMES.map((n, i) => (
                    <option key={n} value={i}>
                      {n}
                    </option>
                  ))}
                </SelectField>
              ) : null}
              <TextField
                label={form.frequency === 'weekly' ? tl('بدءاً من') : tl('أول موعد قبض متوقع')}
                type="date"
                required
                value={form.anchorDate}
                onChange={(e) => set('anchorDate', e.target.value)}
                error={errors.anchorDate}
                hint={form.frequency === 'biweekly' && isValidIsoDate(form.anchorDate) ? tl('كل أسبوعين يوم {0}', [formatWeekday(form.anchorDate)]) : undefined}
              />
              {perPayment && <MoneyField label={tl('المبلغ المتوقع كل مرة')} required value={form.slots[0]?.amount ?? ''} onChange={(e) => setSlot(0, { amount: e.target.value })} error={errors['slots.0.amount']} />}
            </div>
          )}
          {errors.slots && (
            <p role="alert" className="text-xs text-rose-600 dark:text-rose-400">
              {errors.slots}
            </p>
          )}
          {preview.length > 0 && (
            <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50">
              <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-slate-500">
                <CalendarClock className="size-3.5" aria-hidden />{' '}{tl('المواعيد القادمة')}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {preview.map((d) => (
                  <li key={d} className="rounded-lg bg-white px-2 py-1 text-xs text-slate-700 ring-1 ring-slate-200 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700">
                    {formatWeekday(d)} <span className="num">{formatDate(d)}</span>
                  </li>
                ))}
              </ul>
              {form.frequency === 'weekly' && anchor !== form.anchorDate && isValidIsoDate(anchor) && <p className="mt-1.5 text-[11px] text-slate-400">{tl('أول قبض: {0}', [formatDate(anchor)])}</p>}
            </div>
          )}
        </FormSection>

        <FormSection title={tl('العطلات')} hint={tl('لو وافق موعد القبض يوم عطلة، متى تتوقع وصوله؟ يمكنك أيضاً تغيير موعد قبض واحد (مثل الأعياد) من الخطة.')}>
          <SelectField label={tl('موعد القبض في العطلة')} value={form.weekendRule} onChange={(e) => set('weekendRule', e.target.value as SalaryWeekendRule)}>
            {(['none', 'previous', 'next'] as const).map((r) => (
              <option key={r} value={r}>
                {SALARY_WEEKEND_RULE_LABELS[r]}
              </option>
            ))}
          </SelectField>
          {form.weekendRule !== 'none' && (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={tl('أيام العطلة')}>
              {WEEKDAY_NAMES.map((n, i) => {
                const on = form.weekendDays.includes(i);
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set('weekendDays', on ? form.weekendDays.filter((d) => d !== i) : [...form.weekendDays, i])}
                    className={cn(
                      'h-8 rounded-full px-3 text-xs font-semibold ring-1 ring-inset',
                      on ? 'bg-slate-900 text-white ring-slate-900 dark:bg-white dark:text-slate-900 dark:ring-white' : 'text-slate-600 ring-slate-200 dark:text-slate-300 dark:ring-slate-700',
                    )}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          )}
        </FormSection>

        <FormSection title={tl('الاستلام والجمعيات')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <SelectField label={tl('مصدر الدخل')} value={form.incomeSourceId} onChange={(e) => set('incomeSourceId', e.target.value)} error={errors.incomeSourceId} hint={tl('يُستخدم عند تأكيد استلام المرتب.')}>
              <option value="">{tl('اختر المصدر…')}</option>
              {selectableOptions(sources.data, schedule.incomeSourceId ?? undefined).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
            <SelectField label={tl('المحفظة التي يصلها المرتب')} value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
              <option value="">{tl('اختر المحفظة…')}</option>
              {selectableOptions(inCurrency(wallets.data), schedule.walletId ?? undefined).map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
            </SelectField>
          </div>
          <SelectField label={tl('أقساط الجمعيات')} value={form.associationTiming} onChange={(e) => set('associationTiming', e.target.value as SalaryAssociationTiming)}>
            {(['first_payment', 'due_date', 'none'] as const).map((t) => (
              <option key={t} value={t}>
                {SALARY_ASSOCIATION_TIMING_LABELS[t]}
              </option>
            ))}
          </SelectField>
        </FormSection>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- deductions

export function DeductionFormModal({ item, recurring, onClose }: { item?: SalaryDeductionItem; recurring: SalaryRecurringItem[]; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const categories = useMasterList('categories');
  const debts = useSettlementList('debt', { status: 'open', pageSize: 100 });
  const { createDeduction, updateDeduction } = useSalaryMutations();
  const { form, set, errors, submit } = useEntityForm({
    name: item?.name ?? '',
    recurringId: item?.recurringId ? String(item.recurringId) : '',
    kind: (item?.kind ?? 'fixed') as SalaryDeductionKind,
    amount: item?.amount ?? '',
    percent: item?.percent ?? '',
    timing: (item?.timing ?? 'every_payment') as SalaryDeductionTiming,
    dayOfMonth: item?.dayOfMonth ? String(item.dayOfMonth) : '',
    intervalMonths: String(item?.intervalMonths ?? 1),
    startDate: item?.startDate ?? today(),
    endDate: item?.endDate ?? '',
    active: item?.active ?? true,
    action: (item?.action ?? 'none') as SalaryDeductionAction,
    walletId: item?.walletId ? String(item.walletId) : '',
    categoryId: item?.categoryId ? String(item.categoryId) : '',
    toWalletId: item?.toWalletId ? String(item.toWalletId) : '',
    debtId: item?.debtId ? String(item.debtId) : '',
    notes: item?.notes ?? '',
  });
  const busy = createDeduction.isPending || updateDeduction.isPending;
  const linked = form.recurringId !== '';
  const id = (v: string) => (v ? Number(v) : null);
  const prepare = (f: typeof form) => ({
    ...f,
    recurringId: id(f.recurringId),
    walletId: id(f.walletId),
    categoryId: id(f.categoryId),
    toWalletId: id(f.toWalletId),
    debtId: id(f.debtId),
    dayOfMonth: f.dayOfMonth ? Number(f.dayOfMonth) : null,
    endDate: f.endDate || null,
  });
  const onSubmit = item
    ? submit(salaryDeductionSchema, (data) => updateDeduction.mutateAsync({ id: item.id, body: data }), tl('تم حفظ الخصم'), onClose, prepare)
    : submit(salaryDeductionSchema, (data) => createDeduction.mutateAsync(data), tl('تمت إضافة الخصم'), onClose, prepare);

  const linkable = recurring.filter((r) => r.deductionId === null || r.deductionId === item?.id);
  const walletOptions = selectableOptions(inCurrency(wallets.data), item?.walletId ?? undefined, item?.toWalletId ?? undefined);
  const chosen = recurring.find((r) => String(r.id) === form.recurringId);

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      variant="drawer"
      title={item ? tl('تعديل الخصم') : tl('خصم جديد من القبض')}
      description={tl('مبلغ تخطط لخصمه من المرتب. لا يُسجَّل أي شيء ولا يتغير رصيد إلا عندما تؤكد الدفع.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="salary-deduction-form" loading={busy}>
            {item ? tl('حفظ') : tl('إضافة')}
          </Button>
        </>
      }
    >
      <form id="salary-deduction-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-5">
        <FormSection title={tl('الخصم')}>
          <TextField label={tl('الاسم')} required maxLength={100} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={tl('مثال: الإيجار، الادخار')} />
          <SelectField
            label={tl('ربط بمعاملة متكررة (اختياري)')}
            value={form.recurringId}
            onChange={(e) => set('recurringId', e.target.value)}
            error={errors.recurringId}
            hint={linked ? tl('يتبع مواعيد المعاملة المتكررة ومبلغها، ويُحسب مرة واحدة فقط في الخطة. يُسجَّل الدفع من خلالها.') : tl('اربطه لو كان له معاملة متكررة، حتى لا يُحسب مرتين.')}
          >
            <option value="">{tl('بدون ربط')}</option>
            {linkable.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} — {r.frequencyLabel}
              </option>
            ))}
          </SelectField>
          {chosen && (
            <p className="flex items-center gap-1.5 rounded-xl bg-brand-50 px-3 py-2 text-xs text-brand-800 dark:bg-brand-500/10 dark:text-brand-200">
              <Link2 className="size-3.5 shrink-0" aria-hidden />
              {chosen.kind === 'transfer' ? tl('تحويل {0} ← {1}', [chosen.walletName, chosen.toWalletName]) : tl('مصروف {0} من {1}', [chosen.categoryName ?? '', chosen.walletName])}
            </p>
          )}
        </FormSection>

        {!linked && (
          <>
            <FormSection title={tl('المبلغ')}>
              <Segmented
                label={tl('نوع المبلغ')}
                value={form.kind}
                onChange={(v) => set('kind', v)}
                className="grid grid-cols-2"
                options={(['fixed', 'percent_gross', 'percent_net', 'variable'] as const).map((k) => ({ value: k, label: SALARY_DEDUCTION_KIND_LABELS[k] }))}
              />
              {form.kind === 'fixed' || form.kind === 'variable' ? (
                <MoneyField
                  label={form.kind === 'variable' ? tl('المبلغ التقريبي (اختياري)') : tl('المبلغ')}
                  required={form.kind === 'fixed'}
                  value={form.amount}
                  onChange={(e) => set('amount', e.target.value)}
                  error={errors.amount}
                  hint={form.kind === 'variable' ? tl('تحدد المبلغ الفعلي لكل قبض من الخطة.') : undefined}
                />
              ) : (
                <TextField
                  label={tl('النسبة %')}
                  required
                  inputMode="decimal"
                  value={form.percent}
                  onChange={(e) => set('percent', e.target.value)}
                  error={errors.percent}
                  hint={form.kind === 'percent_net' ? tl('من المرتب بعد باقي خصومات نفس القبض.') : tl('من مبلغ المرتب (الفعلي بعد استلامه، والمتوقع قبله).')}
                />
              )}
            </FormSection>

            <FormSection title={tl('متى يُخصم؟')}>
              <SelectField label={tl('التوقيت')} value={form.timing} onChange={(e) => set('timing', e.target.value as SalaryDeductionTiming)} error={errors.timing}>
                {(['every_payment', 'first_payment_of_month', 'second_payment_of_month', 'day_of_month', 'once'] as const).map((t) => (
                  <option key={t} value={t}>
                    {SALARY_DEDUCTION_TIMING_LABELS[t]}
                  </option>
                ))}
              </SelectField>
              {form.timing === 'day_of_month' && (
                <div className="grid grid-cols-2 gap-3">
                  <SelectField label={tl('اليوم')} required value={form.dayOfMonth} onChange={(e) => set('dayOfMonth', e.target.value)} error={errors.dayOfMonth} hint={tl('يُخصم من القبض السابق لهذا اليوم.')}>
                    <option value="">{tl('اليوم…')}</option>
                    {DAYS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </SelectField>
                  <SelectField label={tl('التكرار')} value={form.intervalMonths} onChange={(e) => set('intervalMonths', e.target.value)} error={errors.intervalMonths}>
                    {[1, 2, 3, 6, 12].map((n) => (
                      <option key={n} value={n}>
                        {n === 1 ? tl('كل شهر') : n === 2 ? tl('كل شهرين') : n === 12 ? tl('كل سنة') : tl('كل {0} أشهر', [n])}
                      </option>
                    ))}
                  </SelectField>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <TextField label={form.timing === 'once' ? tl('التاريخ') : tl('يبدأ من')} type="date" required value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
                {form.timing !== 'once' && <TextField label={tl('ينتهي في (اختياري)')} type="date" value={form.endDate} onChange={(e) => set('endDate', e.target.value)} error={errors.endDate} />}
              </div>
            </FormSection>

            <FormSection title={tl('عند الدفع')} hint={tl('ماذا يُسجَّل عندما تؤكد دفع هذا الخصم؟')}>
              <SelectField label={tl('العملية')} value={form.action} onChange={(e) => set('action', e.target.value as SalaryDeductionAction)}>
                {(['none', 'expense', 'transfer', 'debt_repayment'] as const).map((a) => (
                  <option key={a} value={a}>
                    {SALARY_DEDUCTION_ACTION_LABELS[a]}
                  </option>
                ))}
              </SelectField>
              {form.action !== 'none' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <SelectField label={form.action === 'transfer' ? tl('من محفظة') : tl('المحفظة')} value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId} hint={tl('يمكنك تغييرها عند الدفع.')}>
                    <option value="">{tl('تُحدد عند الدفع')}</option>
                    {walletOptions.map((o) => (
                      <option key={o.id} value={o.id}>
                        {optionLabel(o)}
                      </option>
                    ))}
                  </SelectField>
                  {form.action === 'expense' && (
                    <SelectField label={tl('التصنيف')} required value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId}>
                      <option value="">{tl('اختر التصنيف…')}</option>
                      {selectableOptions(categories.data, item?.categoryId ?? undefined).map((o) => (
                        <option key={o.id} value={o.id}>
                          {optionLabel(o)}
                        </option>
                      ))}
                    </SelectField>
                  )}
                  {form.action === 'transfer' && (
                    <SelectField label={tl('إلى محفظة')} required value={form.toWalletId} onChange={(e) => set('toWalletId', e.target.value)} error={errors.toWalletId}>
                      <option value="">{tl('اختر المحفظة…')}</option>
                      {walletOptions
                        .filter((o) => String(o.id) !== form.walletId)
                        .map((o) => (
                          <option key={o.id} value={o.id}>
                            {optionLabel(o)}
                          </option>
                        ))}
                    </SelectField>
                  )}
                  {form.action === 'debt_repayment' && (
                    <SelectField label={tl('الدين')} required value={form.debtId} onChange={(e) => set('debtId', e.target.value)} error={errors.debtId}>
                      <option value="">{tl('اختر الدين…')}</option>
                      {(debts.data?.items ?? []).map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.personName}
                        </option>
                      ))}
                      {item?.debtId && !debts.data?.items.some((d) => d.id === item.debtId) && <option value={item.debtId}>{item.debtName}</option>}
                    </SelectField>
                  )}
                </div>
              )}
            </FormSection>
          </>
        )}

        <FormSection title={tl('الحالة')}>
          <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="size-4 accent-brand-600" checked={form.active} onChange={(e) => set('active', e.target.checked)} />
            {tl('مفعّل — يظهر في الخطة')}
          </label>
          <TextAreaField label={tl('ملاحظات')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </FormSection>
      </form>
    </Modal>
  );
}
