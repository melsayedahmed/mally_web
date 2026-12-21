/** Credit-card installment plans: forms, dialogs and shared pieces. */
import { formatPercent } from '@pfm/shared';
import {
  type CardBillingRules,
  type CreditCardSummary,
  INSTALLMENT_COUNT_PRESETS,
  type INSTALLMENT_EARLY_POLICIES,
  type INSTALLMENT_FEES_TIMINGS,
  type INSTALLMENT_LIMIT_IMPACTS,
  INSTALLMENT_METHODS,
  INSTALLMENT_METHOD_LABELS,
  INSTALLMENT_PLAN_STATUS_LABELS,
  INSTALLMENT_RATE_BASES,
  INSTALLMENT_RATE_BASIS_LABELS,
  INSTALLMENT_STATUS_LABELS,
  type InstallmentLine,
  type InstallmentMethod,
  type InstallmentPlanDetail,
  type InstallmentPlanSummary,
  type InstallmentRateBasis,
  type InstallmentStatus,
  Money,
  type PlanPreview,
  addMonths,
  buildSchedule,
  installmentCancelSchema,
  installmentPaySchema,
  installmentPlanCreateSchema,
  installmentPlanUpdateSchema,
  installmentRescheduleSchema,
  installmentSettleSchema,
  isValidIsoDate,
  regularChargeDates,
  today,
  type MoneyInput,
} from '@pfm/shared';
import { formatMoney as formatAmount } from '../../lib/money';
import { MoneyCurrency, useFormatMoney } from '../../lib/currency';
import { AlertTriangle, ChevronDown, Info } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { type BadgeTone, MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { useDebounced } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { Skeleton, SkeletonTable } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatDate, formatShortDate } from '../../lib/format';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { PurchaseModal } from './forms';
import { useInstallmentMutations, useInstallmentPreview, useSettlementPreview } from './hooks';
import { newRequestId } from '../../lib/request-id';
import { t } from '@pfm/shared';
import { orDash } from '../../lib/display';

const errorText = (e: unknown) => (e instanceof ApiError ? e.message : t('تعذر الحساب'));

export const LINE_STATUS: Record<InstallmentStatus, { label: string; tone: BadgeTone }> = {
  upcoming: { label: INSTALLMENT_STATUS_LABELS.upcoming, tone: 'neutral' },
  due: { label: INSTALLMENT_STATUS_LABELS.due, tone: 'yellow' },
  partial: { label: INSTALLMENT_STATUS_LABELS.partial, tone: 'warning' },
  paid: { label: INSTALLMENT_STATUS_LABELS.paid, tone: 'success' },
  overdue: { label: INSTALLMENT_STATUS_LABELS.overdue, tone: 'danger' },
  cancelled: { label: INSTALLMENT_STATUS_LABELS.cancelled, tone: 'neutral' },
};

/** A line's badge: «مستحق» is yellow; on its own due day (its turn, the day its reminder comes) «مستحق اليوم» in orange. */
export function lineStatus(line: { status: InstallmentStatus; dueDate: string }, on: string = today()): { label: string; tone: BadgeTone } {
  if (line.status === 'due' && line.dueDate === on) return { label: t('مستحق اليوم'), tone: 'orange' };
  return LINE_STATUS[line.status];
}

export const PLAN_STATUS: Record<InstallmentPlanSummary['status'], { label: string; tone: BadgeTone }> = {
  active: { label: INSTALLMENT_PLAN_STATUS_LABELS.active, tone: 'brand' },
  completed: { label: INSTALLMENT_PLAN_STATUS_LABELS.completed, tone: 'success' },
  settled: { label: INSTALLMENT_PLAN_STATUS_LABELS.settled, tone: 'info' },
  cancelled: { label: INSTALLMENT_PLAN_STATUS_LABELS.cancelled, tone: 'neutral' },
};

export const lineTitle = (l: Pick<InstallmentLine, 'kind' | 'number'>, count: number) =>
  l.kind === 'down_payment' ? t('الدفعة المقدمة') : l.kind === 'settlement' ? t('السداد المبكر') : t('القسط {0} من {1}', [l.number, count]);

export const rulesOfCard = (c: CreditCardSummary): CardBillingRules => ({
  repaymentMode: c.repaymentMode,
  repaymentDays: c.repaymentDays,
  purchaseDayCounts: c.purchaseDayCounts,
  statementClosingDay: c.statementClosingDay,
  dueRule: c.dueRule,
  paymentDueDays: c.paymentDueDays,
  paymentDueDay: c.paymentDueDay,
});

/** The first due date the card's own rules suggest: the first statement's due date, or a month after the purchase. */
const suggestedFirstDue = (c: CreditCardSummary | undefined, date: string) => {
  if (!c || !isValidIsoDate(date)) return '';
  return c.repaymentMode === 'statement' ? regularChargeDates(date, rulesOfCard(c)).dueDate : addMonths(date, 1);
};

/** "4 of 12 paid" progress bar. */
export function PlanProgress({ plan, className }: { plan: Pick<InstallmentPlanSummary, 'installmentsPaid' | 'installmentsTotal' | 'paidTotal' | 'totalPayable' | 'description'>; className?: string }) {
  const pct = Money.of(plan.totalPayable).isPositive() ? Math.min(100, (Number(plan.paidTotal) / Number(plan.totalPayable)) * 100) : 0;
  return (
    <div className={className}>
      <div className="mb-1 flex justify-between gap-2 text-xs text-slate-500">
        <span>
          <span className="num font-semibold text-slate-700 dark:text-slate-200">{plan.installmentsPaid}</span>{' '}{t('من')}{' '}<span className="num">{plan.installmentsTotal}</span>{' '}{t('مدفوعة')}
        </span>
        <span className="num">{formatPercent(pct, { maximumFractionDigits: 0 })}</span>
      </div>
      <div
        role="progressbar"
        aria-label={t('تقدم سداد {0}', [plan.description])}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
      >
        <span className="block h-full rounded-full bg-emerald-500 transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Row({ label, value, strong, hint }: { label: string; value: ReactNode; strong?: boolean; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className="text-slate-500">
        {label}
        {hint && <span className="block text-[11px] text-slate-400">{hint}</span>}
      </dt>
      <dd className={cn('text-end', strong ? 'text-base font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-800 dark:text-slate-100')}>{orDash(value)}</dd>
    </div>
  );
}

/** The plan as it will be saved: totals, dates and (expandable) every line. */
export function PreviewPanel({ preview, footer }: { preview: PlanPreview; footer?: ReactNode }) {
  const formatMoney = useFormatMoney();
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={t('معاينة الخطة')} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm dark:border-slate-700 dark:bg-slate-800/40">
      <dl className="divide-y divide-slate-200/70 dark:divide-slate-700/60">
        <Row label={t('مبلغ الشراء')} value={<MoneyText value={preview.purchaseAmount} />} />
        {Money.of(preview.downPayment).isPositive() && <Row label={t('الدفعة المقدمة')} value={<MoneyText value={preview.downPayment} />} hint={t('تُستحق حسب قاعدة البطاقة العادية')} />}
        <Row label={t('المبلغ الممول (الأصل)')} value={<MoneyText value={preview.financed} />} />
        <Row label={t('الفوائد')} value={<MoneyText value={preview.totalInterest} />} hint={preview.monthlyRate ? t('نسبة شهرية مستخدمة {0}%', [(Number(preview.monthlyRate) * 100).toFixed(4)]) : undefined} />
        <Row label={t('المصاريف الإدارية')} value={<MoneyText value={preview.totalFees} />} />
        <Row label={t('إجمالي المستحق')} value={<MoneyText value={preview.totalPayable} />} strong />
        <Row label={t('عدد الأقساط')} value={<span className="num">{preview.count}</span>} />
        <Row label={t('القسط التقديري')} value={<MoneyText value={preview.regularAmount} />} strong />
        <Row label={t('أول قسط / آخر قسط')} value={<span className="num">{`${formatShortDate(preview.firstDueDate)} — ${formatShortDate(preview.finalDueDate)}`}</span>} />
      </dl>
      {footer}
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
        <ChevronDown className={cn('size-4 transition-transform', open && 'rotate-180')} aria-hidden /> {open ? t('إخفاء الجدول') : t('عرض جدول الأقساط')}
      </button>
      {open && (
        <ol className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto rounded-lg border border-slate-200 bg-white text-xs dark:divide-slate-800 dark:border-slate-700 dark:bg-slate-900">
          {preview.lines.map((l) => (
            <li key={`${l.kind}-${l.number}`} className="flex items-center gap-2 px-2.5 py-1.5">
              <span className="num w-9 shrink-0 font-semibold text-slate-500">{l.kind === 'down_payment' ? t('مقدم') : l.number}</span>
              <span className="min-w-0 flex-1">
                <span className="num block text-slate-700 dark:text-slate-200">{formatShortDate(l.dueDate)}</span>
                <span className="block truncate text-[11px] text-slate-400">
                  {t('أصل {0}', [formatMoney(l.principal)])}
                  {Money.of(l.interest).isPositive() && t(' · فائدة {0}', [formatMoney(l.interest)])}
                  {Money.of(l.fees).isPositive() && t(' · مصاريف {0}', [formatMoney(l.fees)])}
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

/** Method, rate and its basis, or the total financing charge (creation and rescheduling). */
function TermsFields({
  form,
  set,
  errors,
}: {
  form: { method: InstallmentMethod; rate: string; rateBasis: InstallmentRateBasis; financeCharge: string; count: string };
  set: (k: 'method' | 'rate' | 'rateBasis' | 'financeCharge' | 'count', v: string) => void;
  errors: Record<string, string>;
}) {
  const rated = form.method === 'flat_rate' || form.method === 'reducing_balance';
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <span className="text-[13px] font-semibold text-slate-700 dark:text-slate-200">{t('عدد الأقساط')}</span>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t('مدد شائعة')}>
          {INSTALLMENT_COUNT_PRESETS.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={form.count === String(n)}
              onClick={() => set('count', String(n))}
              className={cn(
                'num min-h-9 min-w-11 rounded-lg px-2.5 text-sm font-semibold ring-1 ring-inset transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/60',
                form.count === String(n) ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:ring-slate-700',
              )}
            >
              {n}
            </button>
          ))}
        </div>
        <TextField label={t('مدة مخصصة (شهور)')} type="number" inputMode="numeric" min={1} max={120} value={form.count} onChange={(e) => set('count', e.target.value)} error={errors.count} />
      </div>
      <SelectField label={t('طريقة الحساب')} required value={form.method} onChange={(e) => set('method', e.target.value)} error={errors.method}>
        {INSTALLMENT_METHODS.map((m) => (
          <option key={m} value={m}>
            {INSTALLMENT_METHOD_LABELS[m]}
          </option>
        ))}
      </SelectField>
      {rated && (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField label={t('نسبة الفائدة %')} required inputMode="decimal" value={form.rate} onChange={(e) => set('rate', e.target.value)} error={errors.rate} hint={t('كما في عقد البنك')} />
          <SelectField label={t('نوع النسبة')} required value={form.rateBasis} onChange={(e) => set('rateBasis', e.target.value)} error={errors.rateBasis}>
            {INSTALLMENT_RATE_BASES.filter((b) => form.method === 'reducing_balance' || b !== 'annual_effective').map((b) => (
              <option key={b} value={b}>
                {INSTALLMENT_RATE_BASIS_LABELS[b]}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {form.method === 'fixed_charge' && (
        <MoneyField label={t('إجمالي تكلفة التمويل (فوائد)')} required value={form.financeCharge} onChange={(e) => set('financeCharge', e.target.value)} error={errors.financeCharge} hint={t('المبلغ الذي يذكره البنك كتكلفة للتقسيط')} />
      )}
      <p className="flex gap-1.5 text-xs leading-5 text-slate-500">
        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        {form.method === 'interest_free'
          ? t('يقسم المبلغ الممول على عدد الأقساط؛ فروق القروش تُضاف للأقساط الأخيرة.')
          : form.method === 'fixed_charge'
            ? t('تكلفة التمويل توزع بالتساوي على الأقساط.')
            : form.method === 'flat_rate'
              ? t('الفائدة على أصل المبلغ كاملاً طوال المدة (أصل × نسبة شهرية × عدد الشهور).')
              : t('قسط ثابت؛ فائدة كل شهر على الرصيد المتبقي. النسبة السنوية الاسمية تُقسم على 12.')}
      </p>
    </>
  );
}

// ---------------------------------------------------------------- create (purchase in installments)

export function InstallmentPurchaseModal({
  cards,
  defaultCardId,
  onClose,
  onFullPayment,
  onCreated,
}: {
  cards: CreditCardSummary[];
  defaultCardId?: number;
  onClose: () => void;
  /** Switch back to a purchase paid in full. */
  onFullPayment?: () => void;
  onCreated?: (planId: number) => void;
}) {
  const categories = useMasterList('categories');
  const { create } = useInstallmentMutations();
  const usable = cards.filter((c) => c.status === 'active');
  const [requestId] = useState(newRequestId);
  const [advanced, setAdvanced] = useState(false);
  const initialCard = usable.find((c) => c.id === defaultCardId) ?? usable[0];
  const { form, set, errors, submit } = useEntityForm({
    cardId: String(initialCard?.id ?? ''),
    description: '',
    amount: '',
    date: today(),
    categoryId: '',
    count: '12',
    firstDueDate: suggestedFirstDue(initialCard, today()),
    method: 'interest_free' as InstallmentMethod,
    rate: '',
    rateBasis: 'annual_nominal' as InstallmentRateBasis,
    financeCharge: '',
    fees: '',
    feesTiming: 'first' as (typeof INSTALLMENT_FEES_TIMINGS)[number],
    downPayment: '',
    limitImpact: 'full' as (typeof INSTALLMENT_LIMIT_IMPACTS)[number],
    earlyInterestPolicy: 'charge_all' as (typeof INSTALLMENT_EARLY_POLICIES)[number],
    notes: '',
  });
  const card = cards.find((c) => String(c.id) === form.cardId);
  // The suggested first due date follows the card and the purchase date until the user picks one.
  const [dueTouched, setDueTouched] = useState(false);
  const setAndSuggest = (key: 'cardId' | 'date', value: string) => {
    set(key, value);
    if (!dueTouched) {
      const c = key === 'cardId' ? cards.find((x) => String(x.id) === value) : card;
      set('firstDueDate', suggestedFirstDue(c, key === 'date' ? value : form.date));
    }
  };
  const body = (f: typeof form) => ({
    description: f.description,
    amount: f.amount,
    date: f.date,
    categoryId: f.categoryId ? Number(f.categoryId) : undefined,
    count: f.count,
    firstDueDate: f.firstDueDate,
    method: f.method,
    rate: f.rate,
    rateBasis: f.rateBasis,
    financeCharge: f.financeCharge,
    fees: f.fees || '0',
    feesTiming: f.feesTiming,
    downPayment: f.downPayment || '0',
    limitImpact: f.limitImpact,
    earlyInterestPolicy: f.earlyInterestPolicy,
    notes: f.notes,
    requestId,
  });
  const live = useDebounced(body(form), 350);
  const valid = installmentPlanCreateSchema.safeParse(live).success;
  const { requestId: _r, ...previewBody } = live;
  const preview = useInstallmentPreview(card ? card.id : null, previewBody, valid);
  const blocked = preview.data?.overLimit && preview.data.overLimitPolicy === 'block';

  const onSubmit = submit(
    installmentPlanCreateSchema,
    async (data) => {
      const res = await create.mutateAsync({ cardId: Number(form.cardId), body: data });
      onCreated?.(res.plan.id);
    },
    t('تم تسجيل الشراء بالتقسيط'),
    onClose,
    body,
  );

  return (
    <MoneyCurrency currency={card?.currency}>
      <Modal
        open
        onClose={onClose}
        busy={create.isPending}
        size="lg"
        title={t('شراء ببطاقة ائتمان')}
        description={t('يُسجَّل الشراء مصروفاً واحداً على البطاقة، ويُقسَّم سداده حسب شروط اتفاقك مع البنك — لا يُخصم شيء من محافظك الآن.')}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={create.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="installment-form" loading={create.isPending} disabled={!usable.length || blocked}>
              {t('حفظ خطة التقسيط')}
            </Button>
          </>
        }
      >
        <form id="installment-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          {onFullPayment && (
            <Segmented
              label={t('طريقة الدفع')}
              value="installments"
              options={[
                { value: 'full', label: t('دفع كامل') },
                { value: 'installments', label: t('تقسيط') },
              ]}
              onChange={(v) => v === 'full' && onFullPayment()}
            />
          )}
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
            <div className="flex flex-col gap-4">
              <SelectField label={t('البطاقة')} required value={form.cardId} onChange={(e) => setAndSuggest('cardId', e.target.value)}>
                {usable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t('{0} — المتاح {1}', [c.name, formatAmount(c.figures.available, { currency: c.currency })])}
                  </option>
                ))}
              </SelectField>
              <TextField label={t('وصف المشتريات')} required maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
              <div className="grid gap-4 sm:grid-cols-2">
                <MoneyField label={t('مبلغ الشراء')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
                <TextField label={t('تاريخ الشراء')} type="date" required value={form.date} onChange={(e) => setAndSuggest('date', e.target.value)} error={errors.date} />
              </div>
              <SelectField label={t('التصنيف')} required value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId}>
                <option value="">{t('اختر التصنيف…')}</option>
                {selectableOptions(categories.data).map((o) => (
                  <option key={o.id} value={o.id}>
                    {optionLabel(o)}
                  </option>
                ))}
              </SelectField>
              <TermsFields form={form} set={(k, v) => set(k, v as never)} errors={errors} />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  label={t('موعد أول قسط')}
                  type="date"
                  required
                  value={form.firstDueDate}
                  onChange={(e) => {
                    setDueTouched(true);
                    set('firstDueDate', e.target.value);
                  }}
                  error={errors.firstDueDate}
                  hint={card?.repaymentMode === 'statement' ? t('تُوزَّع الأقساط على كشوف البطاقة الفعلية') : undefined}
                />
                <MoneyField label={t('دفعة مقدمة (اختياري)')} value={form.downPayment} onChange={(e) => set('downPayment', e.target.value)} error={errors.downPayment} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <MoneyField label={t('مصاريف إدارية (اختياري)')} value={form.fees} onChange={(e) => set('fees', e.target.value)} error={errors.fees} hint={t('منفصلة عن الفوائد')} />
                <SelectField label={t('توزيع المصاريف')} value={form.feesTiming} onChange={(e) => set('feesTiming', e.target.value as typeof form.feesTiming)}>
                  <option value="first">{t('مع القسط الأول')}</option>
                  <option value="spread">{t('على كل الأقساط')}</option>
                </SelectField>
              </div>
              <button type="button" onClick={() => setAdvanced((v) => !v)} aria-expanded={advanced} className="inline-flex items-center gap-1 self-start text-xs font-semibold text-brand-700 hover:underline dark:text-brand-300">
                <ChevronDown className={cn('size-4 transition-transform', advanced && 'rotate-180')} aria-hidden />{' '}{t('شروط الاتفاق مع البنك')}
              </button>
              {advanced && (
                <div className="grid gap-4 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50 sm:grid-cols-2">
                  <SelectField
                    label={t('استخدام حد البطاقة')}
                    value={form.limitImpact}
                    onChange={(e) => set('limitImpact', e.target.value as typeof form.limitImpact)}
                    hint={form.limitImpact === 'full' ? t('يستهلك أصل المبلغ من الحد، ويعود مع سداده؛ الفوائد والرسوم لا تُحتسب من الحد إلا عند فوترة القسط') : t('يحتسب من الحد ما تمت فوترته فقط')}
                  >
                    <option value="full">{t('أصل المبلغ (الشائع)')}</option>
                    <option value="billed">{t('الأقساط المفوترة فقط')}</option>
                  </SelectField>
                  <SelectField label={t('عند السداد المبكر')} value={form.earlyInterestPolicy} onChange={(e) => set('earlyInterestPolicy', e.target.value as typeof form.earlyInterestPolicy)}>
                    <option value="charge_all">{t('تبقى فوائد الأقساط المتبقية مستحقة')}</option>
                    <option value="waive_unbilled">{t('تُعفى فوائد الأقساط غير المفوترة')}</option>
                  </SelectField>
                </div>
              )}
              <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
            </div>

            <div className="lg:sticky lg:top-0 lg:self-start">
              {!valid ? (
                <p className="rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs leading-5 text-slate-500 dark:border-slate-700">{t('أكمل المبلغ والتاريخ والتصنيف والوصف وشروط التقسيط لتظهر المعاينة.')}</p>
              ) : preview.isPending ? (
                <SkeletonTable rows={5} columns={4} title={false} />
              ) : preview.isError ? (
                <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{errorText(preview.error)}</p>
              ) : (
                <PreviewPanel
                  preview={preview.data.preview}
                  footer={
                    <p
                      className={cn(
                        'mt-2 flex gap-1.5 rounded-lg px-2.5 py-2 text-xs leading-5',
                        preview.data.overLimit ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300' : 'bg-white text-slate-600 dark:bg-slate-900 dark:text-slate-300',
                      )}
                    >
                      {preview.data.overLimit && <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />}
                      {t('المتاح الآن {0} — بعد الخطة {1}', [formatAmount(preview.data.available, { currency: card?.currency }), formatAmount(preview.data.availableAfter, { currency: card?.currency })])}
                      {preview.data.overLimit && (preview.data.overLimitPolicy === 'block' ? t(' (يتجاوز الحد — غير مسموح لهذه البطاقة)') : t(' (يتجاوز الحد — مسموح مع تنبيه)'))}
                    </p>
                  }
                />
              )}
            </div>
          </div>
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

/** A card purchase: paid in full (one charge) or in installments — the user chooses. */
export function CardPurchaseDialog({
  cards,
  defaultCardId,
  initialMode = 'full',
  onClose,
  onCreated,
}: {
  cards: CreditCardSummary[];
  defaultCardId?: number;
  initialMode?: 'full' | 'installments';
  onClose: () => void;
  onCreated?: (planId: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  return mode === 'full' ? (
    <PurchaseModal cards={cards} defaultCardId={defaultCardId} onClose={onClose} onInstallments={() => setMode('installments')} />
  ) : (
    <InstallmentPurchaseModal cards={cards} defaultCardId={defaultCardId} onClose={onClose} onFullPayment={() => setMode('full')} onCreated={onCreated} />
  );
}

// ---------------------------------------------------------------- pay

export function PayInstallmentsModal({ plan, walletIdOfCard, preselected, onClose }: { plan: InstallmentPlanDetail; walletIdOfCard?: number; preselected?: number[]; onClose: () => void }) {
  const formatMoney = (v: MoneyInput) => formatAmount(v, { currency: plan.currency });
  const wallets = useMasterList('wallets');
  const { pay } = useInstallmentMutations();
  const [requestId] = useState(newRequestId);
  const open = plan.lines.filter((l) => !l.superseded && Money.of(l.remaining).isPositive());
  const [mode, setMode] = useState<'lines' | 'amount'>('lines');
  const [chosen, setChosen] = useState<number[]>(preselected?.length ? preselected : open.slice(0, 1).map((l) => l.id));
  const { form, set, errors, submit } = useEntityForm({ fromWalletId: '', date: today(), amount: '' });
  const selectedTotal = Money.sum(open.filter((l) => chosen.includes(l.id)).map((l) => l.remaining)).toString();
  const onSubmit = submit(installmentPaySchema, (data) => pay.mutateAsync({ id: plan.id, body: data }), t('تم تسجيل السداد'), onClose, (f) => ({
    fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : undefined,
    date: f.date,
    lineIds: mode === 'lines' ? chosen : [],
    amount: mode === 'amount' ? f.amount : null,
    requestId,
  }));
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={pay.isPending}
        title={t('سداد أقساط — {0}', [plan.description])}
        description={t('سداد للبطاقة من محفظتك (ليس مصروفاً جديداً). مثل أي سداد للبطاقة، يُخصم من الأقدم استحقاقاً عليها أولاً.')}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={pay.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="installment-pay-form" variant="success" loading={pay.isPending}>
              {t('تأكيد السداد {0}', [mode === 'lines' && Money.of(selectedTotal).isPositive() ? formatMoney(selectedTotal) : ''])}
            </Button>
          </>
        }
      >
        <form id="installment-pay-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <Segmented
            label={t('ما الذي تسدده')}
            value={mode}
            options={[
              { value: 'lines', label: t('أقساط محددة') },
              { value: 'amount', label: t('مبلغ (سداد جزئي)') },
            ]}
            onChange={setMode}
          />
          {mode === 'lines' ? (
            <fieldset className="flex max-h-64 flex-col gap-1 overflow-auto rounded-xl border border-slate-200 p-2 dark:border-slate-700">
              <legend className="px-1 text-xs font-semibold text-slate-500">{t('الأقساط غير المدفوعة')}</legend>
              {open.length === 0 && <p className="p-2 text-sm text-slate-500">{t('كل الأقساط مدفوعة.')}</p>}
              {open.map((l) => (
                <label key={l.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/60">
                  <input
                    type="checkbox"
                    className="size-4 accent-brand-600"
                    checked={chosen.includes(l.id)}
                    onChange={(e) => setChosen((c) => (e.target.checked ? [...c, l.id] : c.filter((x) => x !== l.id)))}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-slate-800 dark:text-slate-100">{lineTitle(l, plan.count)}</span>
                    <span className="text-xs text-slate-500">
                      {t('مستحق')}{' '}<span className="num">{formatShortDate(l.dueDate)}</span>
                    </span>
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-2">
                    <span className="hidden sm:inline">
                      <BadgeInline status={l.status} dueDate={l.dueDate} />
                    </span>
                    <MoneyText value={l.remaining} className="font-semibold" />
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <MoneyField label={t('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
          )}
          {errors.lineIds && <p className="text-xs text-rose-600">{errors.lineIds}</p>}
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label={t('من محفظة')} required value={form.fromWalletId} onChange={(e) => set('fromWalletId', e.target.value)} error={errors.fromWalletId}>
              <option value="">{t('اختر المحفظة…')}</option>
              {selectableOptions(inCurrency(wallets.data, plan.currency))
                .filter((w) => w.id !== walletIdOfCard)
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {optionLabel(o)}
                  </option>
                ))}
            </SelectField>
            <TextField label={t('تاريخ السداد')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          </div>
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

function BadgeInline({ status, dueDate }: { status: InstallmentStatus; dueDate: string }) {
  const s = lineStatus({ status, dueDate });
  const tones: Record<BadgeTone, string> = {
    neutral: 'text-slate-500',
    success: 'text-emerald-600 dark:text-emerald-400',
    warning: 'text-amber-600 dark:text-amber-400',
    danger: 'text-rose-600 dark:text-rose-400',
    info: 'text-sky-600 dark:text-sky-400',
    brand: 'text-brand-600 dark:text-brand-300',
    yellow: 'text-yellow-600 dark:text-yellow-300',
    orange: 'text-orange-600 dark:text-orange-400',
  };
  return <span className={cn('text-xs font-semibold', tones[s.tone])}>{s.label}</span>;
}

// ---------------------------------------------------------------- edit details

export function EditPlanModal({ plan, onClose }: { plan: InstallmentPlanDetail; onClose: () => void }) {
  const categories = useMasterList('categories');
  const { update } = useInstallmentMutations();
  const { form, set, errors, submit } = useEntityForm({ description: plan.description, categoryId: String(plan.categoryId ?? ''), notes: plan.notes ?? '' });
  const onSubmit = submit(installmentPlanUpdateSchema, (data) => update.mutateAsync({ id: plan.id, body: data }), t('تم حفظ التعديلات'), onClose, (f) => ({
    description: f.description,
    categoryId: f.categoryId ? Number(f.categoryId) : undefined,
    notes: f.notes,
  }));
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={update.isPending}
        title={t('تعديل بيانات الخطة')}
        description={t('الوصف والتصنيف والملاحظات فقط — المبالغ والأقساط لا تتغير من هنا.')}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={update.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="installment-edit-form" loading={update.isPending}>
              {t('حفظ')}
            </Button>
          </>
        }
      >
        <form id="installment-edit-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <TextField label={t('الوصف')} required maxLength={200} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
          <SelectField label={t('التصنيف')} required value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId}>
            <option value="">{t('اختر التصنيف…')}</option>
            {selectableOptions(categories.data).map((o) => (
              <option key={o.id} value={o.id}>
                {optionLabel(o)}
              </option>
            ))}
          </SelectField>
          <TextAreaField label={t('ملاحظات')} rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

// ---------------------------------------------------------------- reschedule

export function RescheduleModal({ plan, onClose }: { plan: InstallmentPlanDetail; onClose: () => void }) {
  const formatMoney = (v: MoneyInput) => formatAmount(v, { currency: plan.currency });
  const { reschedule } = useInstallmentMutations();
  const open = plan.lines.filter((l) => !l.superseded && !l.locked && l.kind === 'installment');
  const principal = Money.sum(open.map((l) => l.principal));
  const fees = Money.sum(open.map((l) => l.fees));
  const oldInterest = Money.sum(open.map((l) => l.interest));
  const { form, set, errors, submit } = useEntityForm({
    count: String(open.length),
    firstDueDate: open[0]?.dueDate ?? '',
    method: plan.method,
    rate: plan.rate ?? '',
    rateBasis: (plan.rateBasis ?? 'annual_nominal') as InstallmentRateBasis,
    financeCharge: '',
    reason: '',
  });
  const body = (f: typeof form) => ({ count: f.count, firstDueDate: f.firstDueDate, method: f.method, rate: f.rate, rateBasis: f.rateBasis, financeCharge: f.financeCharge, reason: f.reason });
  // Amounts preview with the same engine the server uses (dates follow the card's cycle on save).
  const estimate = (() => {
    const parsed = installmentRescheduleSchema.safeParse(body(form));
    if (!parsed.success || !principal.isPositive()) return null;
    try {
      return buildSchedule({ principal, count: parsed.data.count, method: parsed.data.method, rate: parsed.data.rate, rateBasis: parsed.data.rateBasis, financeCharge: parsed.data.financeCharge, fees, feesTiming: plan.feesTiming });
    } catch {
      return null;
    }
  })();
  const onSubmit = submit(installmentRescheduleSchema, (data) => reschedule.mutateAsync({ id: plan.id, body: data }), t('تمت إعادة الجدولة'), onClose, body);
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={reschedule.isPending}
        title={t('إعادة جدولة الأقساط القادمة')}
        description={t('تُعاد جدولة الأقساط التي لم تُفوتر بعد فقط. الأقساط المفوترة أو المدفوعة وكشوف الحساب المغلقة تبقى كما هي، والأقساط القديمة تُحفظ في السجل.')}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={reschedule.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="installment-reschedule-form" loading={reschedule.isPending}>
              {t('تأكيد إعادة الجدولة')}
            </Button>
          </>
        }
      >
        <form id="installment-reschedule-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <dl className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/60">
            {[
              [t('أصل متبقٍ'), principal.toString()],
              [t('مصاريف متبقية'), fees.toString()],
              [t('فوائد حالية'), oldInterest.toString()],
            ].map(([l, v]) => (
              <div key={l}>
                <dt className="text-slate-500">{l}</dt>
                <dd className="font-bold text-slate-800 dark:text-slate-100">{formatMoney(v!)}</dd>
              </div>
            ))}
          </dl>
          <TermsFields form={form} set={(k, v) => set(k, v as never)} errors={errors} />
          <TextField label={t('موعد أول قسط جديد')} type="date" required value={form.firstDueDate} onChange={(e) => set('firstDueDate', e.target.value)} error={errors.firstDueDate} />
          <TextField label={t('سبب التعديل (للسجل)')} maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />
          {estimate && (
            <dl className="rounded-xl border border-slate-200 p-3 text-sm dark:border-slate-700">
              <Row label={t('القسط الجديد التقديري')} value={<MoneyText value={estimate.regularAmount} />} strong />
              <Row label={t('فوائد الأقساط الجديدة')} value={<MoneyText value={estimate.totalInterest} />} hint={t('التغيير {0}', [formatMoney(Money.of(estimate.totalInterest).minus(oldInterest).toString())])} />
              <Row label={t('إجمالي الأقساط الجديدة')} value={<MoneyText value={estimate.total} />} />
            </dl>
          )}
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

// ---------------------------------------------------------------- early settlement

export function SettleModal({ plan, walletIdOfCard, onClose }: { plan: InstallmentPlanDetail; walletIdOfCard?: number; onClose: () => void }) {
  const wallets = useMasterList('wallets');
  const { settle } = useInstallmentMutations();
  const [requestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({ date: today(), accruedInterest: '', settlementFee: '', fromWalletId: '' });
  const body = (f: typeof form) => ({ date: f.date, accruedInterest: f.accruedInterest || '0', settlementFee: f.settlementFee || '0', fromWalletId: f.fromWalletId ? Number(f.fromWalletId) : null, requestId });
  const live = useDebounced({ date: form.date, accruedInterest: form.accruedInterest || '0', settlementFee: form.settlementFee || '0' }, 300);
  const valid = installmentSettleSchema.safeParse(live).success;
  const quote = useSettlementPreview(plan.id, live, valid);
  const onSubmit = submit(installmentSettleSchema, (data) => settle.mutateAsync({ id: plan.id, body: data }), t('تم تسجيل السداد المبكر'), onClose, body);
  const q = quote.data;
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={settle.isPending}
        title={t('سداد مبكر للخطة')}
        description={
          plan.earlyInterestPolicy === 'charge_all'
            ? t('حسب شروط الخطة: تبقى فوائد الأقساط المتبقية مستحقة. أدخل أي فوائد أو رسوم إضافية يذكرها البنك.')
            : t('حسب شروط الخطة: تُعفى فوائد الأقساط التي لم تُفوتر. أدخل أي فوائد مستحقة أو رسوم يذكرها البنك.')
        }
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={settle.isPending}>
              {t('إلغاء')}
            </Button>
            <Button type="submit" form="installment-settle-form" loading={settle.isPending} disabled={!q}>
              {t('تأكيد السداد المبكر')}
            </Button>
          </>
        }
      >
        <form id="installment-settle-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <TextField label={t('تاريخ السداد المبكر')} type="date" required value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
            <MoneyField label={t('فوائد مستحقة حتى التاريخ')} value={form.accruedInterest} onChange={(e) => set('accruedInterest', e.target.value)} error={errors.accruedInterest} hint={t('من عرض البنك (اختياري)')} />
            <MoneyField label={t('رسوم السداد المبكر')} value={form.settlementFee} onChange={(e) => set('settlementFee', e.target.value)} error={errors.settlementFee} />
          </div>
          {quote.isError ? (
            <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{errorText(quote.error)}</p>
          ) : !q ? (
            <Skeleton className="h-40" />
          ) : (
            <dl className="divide-y divide-slate-200/70 rounded-xl border border-slate-200 bg-slate-50/70 p-3 text-sm dark:divide-slate-700/60 dark:border-slate-700 dark:bg-slate-800/40">
              <Row label={t('أقساط تُسوّى')} value={<span className="num">{q.lines}</span>} />
              <Row label={t('الأصل المتبقي')} value={<MoneyText value={q.remainingPrincipal} />} />
              <Row label={t('فوائد تبقى مستحقة')} value={<MoneyText value={q.interestKept} />} />
              {Money.of(q.interestWaived).isPositive() && <Row label={t('فوائد مُعفاة')} value={<MoneyText value={q.interestWaived} />} />}
              <Row label={t('مصاريف متبقية')} value={<MoneyText value={q.feesKept} />} />
              <Row label={t('فوائد مستحقة حتى التاريخ')} value={<MoneyText value={q.accruedInterest} />} />
              <Row label={t('رسوم السداد المبكر')} value={<MoneyText value={q.settlementFee} />} />
              <Row label={t('مبلغ السداد المبكر')} value={<MoneyText value={q.total} />} strong hint={t('يُستحق {0} — الأقساط المفوترة تبقى كما هي', [formatDate(q.dueDate)])} />
            </dl>
          )}
          <SelectField
            label={t('ادفعه الآن من محفظة (اختياري)')}
            value={form.fromWalletId}
            onChange={(e) => set('fromWalletId', e.target.value)}
            error={errors.fromWalletId}
            hint={t('بدون اختيار: يُسجَّل كمستحق على البطاقة وتسدده لاحقاً')}
          >
            <option value="">{t('لا — أسدده لاحقاً')}</option>
            {selectableOptions(inCurrency(wallets.data, plan.currency))
              .filter((w) => w.id !== walletIdOfCard)
              .map((o) => (
                <option key={o.id} value={o.id}>
                  {optionLabel(o)}
                </option>
              ))}
          </SelectField>
        </form>
      </Modal>
    </MoneyCurrency>
  );
}

// ---------------------------------------------------------------- cancel

export function CancelPlanModal({ plan, onClose }: { plan: InstallmentPlanDetail; onClose: () => void }) {
  const { cancel } = useInstallmentMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(installmentCancelSchema, (data) => cancel.mutateAsync({ id: plan.id, reason: data.reason }), t('تم إلغاء الخطة'), onClose);
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={cancel.isPending}
        title={t('إلغاء خطة التقسيط')}
        description={t('مثلاً عند إرجاع المنتج. تُحذف مصروفات الشراء والفوائد والمصاريف من البطاقة، وتبقى الخطة وأقساطها في السجل كملغاة مع السبب. أي مبالغ سددتها تبقى على البطاقة (تُخصم من مستحقات أخرى أو تصبح رصيداً دائناً).')}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={cancel.isPending}>
              {t('رجوع')}
            </Button>
            <Button type="submit" form="installment-cancel-form" variant="danger" loading={cancel.isPending}>
              {t('إلغاء الخطة')}
            </Button>
          </>
        }
      >
        <form id="installment-cancel-form" noValidate onSubmit={onSubmit}>
          <TextField label={t('سبب الإلغاء')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />
        </form>
      </Modal>
    </MoneyCurrency>
  );
}
