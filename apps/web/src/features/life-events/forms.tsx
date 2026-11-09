/**
 * Life event forms: the event (simple, or advanced with cost items), a cost
 * item, a funding plan with its sources, and what actually happened (a
 * contribution, withdrawal or payment). The server enforces the same rules:
 * wallets of the event's currency, a source in another currency only with
 * the user's rate, a real transaction only after the user confirms it, and a
 * retried submission recorded once.
 */
import {
  FUNDING_KINDS,
  FUNDING_KIND_LABELS,
  type FundingSourceFacts,
  ITEM_PRIORITIES,
  ITEM_PRIORITY_LABELS,
  LIFE_EVENT_PRIORITIES,
  LIFE_EVENT_PRIORITY_LABELS,
  LIFE_EVENT_TEMPLATES,
  LIFE_EVENT_TEMPLATE_ITEMS,
  LIFE_EVENT_TEMPLATE_LABELS,
  type LifeEntry,
  type LifeEntryKind,
  type LifeEventDetail,
  type LifeEventMode,
  type LifeEventTemplate,
  type LifeItem,
  type LifePlan,
  Money,
  PAYMENT_METHODS_PLANNED,
  PLANNED_PAYMENT_METHOD_LABELS,
  PLAN_STRATEGIES,
  PLAN_STRATEGY_LABELS,
  type PlanStrategy,
  addMonths,
  lifeEntrySchema,
  lifeEntryUpdateSchema,
  lifeEventCreateSchema,
  lifeItemSchema,
  lifePlanSchema,
  monthsUntil,
  simulatePlan,
  simulationContext,
  t,
  today,
} from '@pfm/shared';
import { Briefcase, Car, Hammer, Heart, House, Info, Plane, Plus, Sofa, Sparkles, Trash2 } from 'lucide-react';
import { type FormEvent, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { cn } from '../../lib/cn';
import { formatDate } from '../../lib/format';
import { formatMoney } from '../../lib/money';
import { newRequestId } from '../../lib/request-id';
import { useCurrencies } from '../currency/hooks';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { useEntityForm } from '../settings/useEntityForm';
import { useLifeEvent, useLifeEventMutations, useLifeEvents } from './hooks';
import { WALLET_SEARCH_FROM, type WalletChoice, entryWalletChoices, eventWalletChoices, searchChoices } from './wallet-options';

export const TEMPLATE_ICONS: Record<LifeEventTemplate, typeof Heart> = {
  marriage: Heart,
  home_purchase: House,
  home_furnishing: Sofa,
  home_renovation: Hammer,
  car: Car,
  travel: Plane,
  business: Briefcase,
  custom: Sparkles,
};

const footer = (formId: string, busy: boolean, onClose: () => void, label = t('حفظ')) => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {t('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy}>
      {label}
    </Button>
  </>
);

export function Note({ children, tone = 'info' }: { children: React.ReactNode; tone?: 'info' | 'warning' }) {
  return (
    <p
      className={cn(
        'flex items-start gap-2 rounded-xl p-3 text-[13px] leading-6 ring-1 ring-inset',
        tone === 'info' ? 'bg-sky-50 text-sky-900 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-100 dark:ring-sky-900' : 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-100 dark:ring-amber-900',
      )}
    >
      <Info className="mt-1 size-4 shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

/**
 * Every wallet and card, with its type and currency; those the rules don't
 * allow here are shown disabled with the reason. A search box filters a long
 * list (the chosen wallet always stays).
 */
function WalletPicker({ label, value, onChange, choices, none, hint, error }: { label: string; value: string; onChange: (id: string) => void; choices: WalletChoice[]; none?: string; hint?: string; error?: string }) {
  const [query, setQuery] = useState('');
  const shown = searchChoices(choices, query, value ? Number(value) : null);
  return (
    <div className="flex flex-col gap-2">
      {choices.length > WALLET_SEARCH_FROM && (
        <TextField type="search" label={t('ابحث في المحافظ والبطاقات')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('الاسم أو النوع أو العملة')} />
      )}
      <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} error={error} hint={hint} data-wallet-picker="">
        <option value="">{none ?? t('اختر المحفظة')}</option>
        {shown.map((c) => (
          <option key={c.id} value={c.id} disabled={c.disabled}>
            {c.reason ? `${c.label} — ${c.reason}` : c.label}
          </option>
        ))}
      </SelectField>
      {query && shown.length === 0 && <p className="text-xs text-slate-500">{t('لا محفظة ولا بطاقة بهذا الاسم.')}</p>}
    </div>
  );
}

function CurrencySelect({ label, value, onChange, disabled, hint, error }: { label: string; value: string; onChange: (c: string) => void; disabled?: boolean; hint?: string; error?: string }) {
  const currencies = useCurrencies();
  const list = currencies.data?.available ?? [value || 'EGP'];
  return (
    <SelectField label={label} value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} hint={hint} error={error}>
      {(list.includes(value) ? list : [value, ...list]).map((c) => (
        <option key={c} value={c}>
          {c}
        </option>
      ))}
    </SelectField>
  );
}

// ---------------------------------------------------------------- the event

interface ItemRowForm {
  key: number;
  name: string;
  plannedAmount: string;
  priority: (typeof ITEM_PRIORITIES)[number];
  dueDate: string;
}

let rowKey = 0;
const templateRows = (template: LifeEventTemplate): ItemRowForm[] => LIFE_EVENT_TEMPLATE_ITEMS[template]().map((name) => ({ key: ++rowKey, name, plannedAmount: '', priority: 'important', dueDate: '' }));

export function TemplatePicker({ value, onChange }: { value: LifeEventTemplate; onChange: (v: LifeEventTemplate) => void }) {
  return (
    <div role="radiogroup" aria-label={t('نوع المناسبة')} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {LIFE_EVENT_TEMPLATES.map((tpl) => {
        const Icon = TEMPLATE_ICONS[tpl];
        const on = value === tpl;
        return (
          <button
            key={tpl}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(tpl)}
            className={cn(
              'flex min-h-16 flex-col items-center justify-center gap-1 rounded-xl p-2 text-center text-xs font-semibold ring-1 ring-inset transition',
              on ? 'bg-brand-50 text-brand-800 ring-brand-300 dark:bg-brand-500/15 dark:text-brand-100 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800/60',
            )}
          >
            <Icon className="size-5" aria-hidden />
            {LIFE_EVENT_TEMPLATE_LABELS[tpl]()}
          </button>
        );
      })}
    </div>
  );
}

export function EventFormModal({ event, onClose }: { event?: LifeEventDetail; onClose: () => void }) {
  const { create, update } = useLifeEventMutations();
  const wallets = useMasterList('wallets');
  const currencies = useCurrencies();
  const account = currencies.data?.account ?? 'EGP';
  const { form, set, errors, submit } = useEntityForm({
    template: event?.template ?? ('marriage' as LifeEventTemplate),
    mode: event?.mode ?? ('simple' as LifeEventMode),
    name: event?.name ?? LIFE_EVENT_TEMPLATE_LABELS.marriage(),
    description: event?.description ?? '',
    targetAmount: event?.targetAmount ?? '',
    currency: event?.currency ?? account,
    targetDate: event?.targetDate ?? '',
    initialAmount: event && Number(event.initialAmount) ? event.initialAmount : '',
    walletId: event?.walletId ? String(event.walletId) : '',
    priority: event?.priority ?? 'medium',
    inflationRate: event && Number(event.inflationRate) ? event.inflationRate : '',
  });
  const [rows, setRows] = useState<ItemRowForm[]>(() => (event ? [] : templateRows('marriage')));
  const busy = create.isPending || update.isPending;
  const locked = !!event && (event.entryCount > 0 || event.itemCount > 0 || event.plans.length > 0);
  const walletChoices = eventWalletChoices(wallets.data, { currency: form.currency, currencyLocked: locked, keepId: event?.walletId ?? null });
  const pickWallet = (id: string) => {
    set('walletId', id);
    const w = walletChoices.find((c) => String(c.id) === id);
    if (w && w.currency !== form.currency && !locked) set('currency', w.currency);
  };
  const pickTemplate = (tpl: LifeEventTemplate) => {
    // The name follows the template until the user types one.
    if (!form.name || LIFE_EVENT_TEMPLATES.some((x) => LIFE_EVENT_TEMPLATE_LABELS[x]() === form.name)) set('name', tpl === 'custom' ? '' : LIFE_EVENT_TEMPLATE_LABELS[tpl]());
    set('template', tpl);
    if (!event && rows.every((r) => !r.plannedAmount)) setRows(templateRows(tpl));
  };
  const advanced = form.mode === 'advanced';
  const filled = rows.filter((r) => r.name.trim() && r.plannedAmount.trim());
  const itemsTotal = Money.sum(filled.filter((r) => Money.isValid(r.plannedAmount)).map((r) => r.plannedAmount));
  // A preview of the simple plan (the server works out the real figures).
  const cost = advanced && filled.length && !event ? itemsTotal : Money.isValid(form.targetAmount) ? Money.of(form.targetAmount) : null;
  const months = form.targetDate ? monthsUntil(today(), form.targetDate) : 0;
  const left = cost ? cost.minus(Money.isValid(form.initialAmount) ? form.initialAmount : '0') : null;
  const suggested = left && left.isPositive() && months > 0 ? left.dividedBy(months) : null;

  const onSubmit = submit(
    lifeEventCreateSchema,
    (d) => (event ? update.mutateAsync({ ...d, id: event.id }) : create.mutateAsync(d)),
    event ? t('تم حفظ المناسبة') : t('تمت إضافة المناسبة'),
    () => onClose(),
    (f) => ({
      ...f,
      description: f.description || null,
      walletId: f.walletId ? Number(f.walletId) : null,
      initialAmount: f.initialAmount || '0',
      inflationRate: f.inflationRate || '0',
      // Advanced, new: the filled cost items (and a budget of their total when none was typed).
      targetAmount: f.targetAmount || (advanced && !event && filled.length ? itemsTotal.toString() : ''),
      items: advanced && !event ? filled.map((r) => ({ name: r.name, plannedAmount: r.plannedAmount, priority: r.priority, dueDate: r.dueDate || null })) : [],
    }),
  );

  return (
    <Modal open onClose={onClose} busy={busy} size="lg" title={event ? t('تعديل المناسبة') : t('مناسبة جديدة')} footer={footer('life-event-form', busy, onClose)}>
      <form id="life-event-form" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TemplatePicker value={form.template} onChange={pickTemplate} />
        <Segmented
          label={t('طريقة التخطيط')}
          value={form.mode}
          onChange={(v) => set('mode', v)}
          options={[
            { value: 'simple', label: t('تخطيط بسيط') },
            { value: 'advanced', label: t('تخطيط متقدم (بنود)') },
          ]}
        />
        <p className="-mt-2 text-xs leading-5 text-slate-500">
          {advanced ? t('قسّم التكلفة إلى بنود لكل منها مبلغ وأولوية وموعد دفع، وتابع المخطط والمدخر والمدفوع لكل بند.') : t('مبلغ واحد وموعد واحد — ونحسب لك ما تدخره شهرياً لتصل في موعدك.')}
        </p>
        <TextField label={t('اسم المناسبة')} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name || undefined} maxLength={120} required />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label={advanced ? t('الميزانية') : t('التكلفة المستهدفة')}
            value={form.targetAmount}
            onChange={(e) => set('targetAmount', e.target.value)}
            error={errors.targetAmount || undefined}
            currency={form.currency}
            hint={advanced && !event ? t('اتركها فارغة لتكون مجموع البنود.') : undefined}
            required={!advanced}
          />
          <CurrencySelect
            label={t('العملة')}
            value={form.currency}
            onChange={(c) => {
              set('currency', c);
              if (walletChoices.find((w) => String(w.id) === form.walletId)?.currency !== c) set('walletId', '');
            }}
            disabled={locked}
            hint={locked ? t('لا تتغير عملة مناسبة لها بنود أو خطط أو عمليات.') : undefined}
            error={errors.currency || undefined}
          />
          <TextField type="date" label={t('الموعد المستهدف')} value={form.targetDate} onChange={(e) => set('targetDate', e.target.value)} error={errors.targetDate || undefined} min={event ? undefined : today()} required />
          <MoneyField
            label={t('ما لديك بالفعل لها (اختياري)')}
            value={form.initialAmount}
            onChange={(e) => set('initialAmount', e.target.value)}
            error={errors.initialAmount || undefined}
            currency={form.currency}
            hint={t('مبلغ فعلي تذكره أنت — لا يُنقل أي مال.')}
          />
          <SelectField label={t('الأولوية')} value={form.priority} onChange={(e) => set('priority', e.target.value as typeof form.priority)}>
            {LIFE_EVENT_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {LIFE_EVENT_PRIORITY_LABELS[p]()}
              </option>
            ))}
          </SelectField>
          <TextField
            label={t('التضخم السنوي المتوقع % (افتراض)')}
            inputMode="decimal"
            value={form.inflationRate}
            onChange={(e) => set('inflationRate', e.target.value)}
            error={errors.inflationRate || undefined}
            placeholder="0"
            hint={t('افتراضك لارتفاع الأسعار حتى الموعد — يرفع التكلفة المتوقعة لما لم يُدفع بعد.')}
          />
        </div>

        {advanced && !event && (
          <section aria-label={t('بنود التكلفة')} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('بنود التكلفة')}</h3>
              <span className="text-xs text-slate-500">
                {t('المجموع')}: <MoneyText value={itemsTotal.toString()} currency={form.currency} className="font-semibold" />
              </span>
            </div>
            <p className="text-xs text-slate-500">{t('بنود مقترحة لهذا النوع — عدّل أو احذف أو أضف. البنود بلا مبلغ لا تُحفظ.')}</p>
            <ul className="flex flex-col gap-2">
              {rows.map((r, n) => (
                <li key={r.key} className="grid grid-cols-[1fr_auto] gap-2 rounded-xl p-2 ring-1 ring-inset ring-slate-200 sm:grid-cols-[2fr_1.3fr_1fr_1.3fr_auto] dark:ring-slate-800">
                  <TextField label={t('البند')} value={r.name} onChange={(e) => setRows(rows.map((x, i) => (i === n ? { ...x, name: e.target.value } : x)))} maxLength={120} />
                  <div className="row-start-1 self-end sm:hidden">
                    <Button size="icon-sm" variant="ghost" aria-label={t('حذف البند')} onClick={() => setRows(rows.filter((_, i) => i !== n))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  <MoneyField label={t('المبلغ')} value={r.plannedAmount} onChange={(e) => setRows(rows.map((x, i) => (i === n ? { ...x, plannedAmount: e.target.value } : x)))} currency={form.currency} />
                  <SelectField label={t('الأولوية')} value={r.priority} onChange={(e) => setRows(rows.map((x, i) => (i === n ? { ...x, priority: e.target.value as ItemRowForm['priority'] } : x)))}>
                    {ITEM_PRIORITIES.map((p) => (
                      <option key={p} value={p}>
                        {ITEM_PRIORITY_LABELS[p]()}
                      </option>
                    ))}
                  </SelectField>
                  <TextField type="date" label={t('موعد الدفع')} value={r.dueDate} onChange={(e) => setRows(rows.map((x, i) => (i === n ? { ...x, dueDate: e.target.value } : x)))} />
                  <div className="hidden self-end sm:block">
                    <Button size="icon-sm" variant="ghost" aria-label={t('حذف البند')} onClick={() => setRows(rows.filter((_, i) => i !== n))}>
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            {errors['items'] && <p className="text-xs text-rose-600">{errors['items']}</p>}
            <div>
              <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setRows([...rows, { key: ++rowKey, name: '', plannedAmount: '', priority: 'important', dueDate: '' }])}>
                {t('إضافة بند')}
              </Button>
            </div>
          </section>
        )}

        {suggested && (
          <Note>
            {t('اقتراح مبدئي (توقع): ادخر نحو {0} شهرياً لمدة {1} شهر لتصل في موعدك.', [formatMoney(suggested.toString(), { currency: form.currency }), months])}
          </Note>
        )}

        <WalletPicker
          label={t('محفظة المناسبة (اختياري)')}
          value={form.walletId}
          onChange={pickWallet}
          choices={walletChoices}
          none={t('بدون محفظة')}
          error={errors.walletId || undefined}
          hint={t('المحفظة التي تحفظ فيها مال المناسبة، بعملتها. بدونها تسجّل ادخارك فقط دون نقل أي مال.')}
        />
        <TextAreaField label={t('وصف (اختياري)')} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description || undefined} maxLength={1000} rows={2} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- a cost item

export function ItemFormModal({ event, item, onClose }: { event: LifeEventDetail; item?: LifeItem; onClose: () => void }) {
  const { saveItem } = useLifeEventMutations();
  const { form, set, errors, submit } = useEntityForm({
    name: item?.name ?? '',
    plannedAmount: item?.plannedAmount ?? '',
    priority: item?.priority ?? 'important',
    dueDate: item?.dueDate ?? '',
    paymentMethod: item?.paymentMethod ?? 'cash',
    notes: item?.notes ?? '',
  });
  const onSubmit = submit(
    lifeItemSchema,
    (d) => saveItem.mutateAsync({ ...d, id: event.id, itemId: item?.id }),
    item ? t('تم حفظ البند') : t('تمت إضافة البند'),
    onClose,
    (f) => ({ ...f, dueDate: f.dueDate || null, notes: f.notes || null }),
  );
  return (
    <Modal open onClose={onClose} busy={saveItem.isPending} title={item ? t('تعديل البند') : t('بند تكلفة جديد')} description={event.name} footer={footer('life-item-form', saveItem.isPending, onClose)}>
      <form id="life-item-form" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <TextField label={t('البند')} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name || undefined} maxLength={120} required list="life-item-suggestions" />
        <datalist id="life-item-suggestions">
          {LIFE_EVENT_TEMPLATE_ITEMS[event.template]().map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ المخطط')} value={form.plannedAmount} onChange={(e) => set('plannedAmount', e.target.value)} error={errors.plannedAmount || undefined} currency={event.currency} required />
          <SelectField label={t('الأولوية')} value={form.priority} onChange={(e) => set('priority', e.target.value as typeof form.priority)}>
            {ITEM_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {ITEM_PRIORITY_LABELS[p]()}
              </option>
            ))}
          </SelectField>
          <TextField type="date" label={t('موعد الدفع المتوقع')} value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate || undefined} hint={t('فارغ: موعد المناسبة ({0}).', [formatDate(event.targetDate)])} />
          <SelectField label={t('طريقة الدفع')} value={form.paymentMethod} onChange={(e) => set('paymentMethod', e.target.value as typeof form.paymentMethod)}>
            {PAYMENT_METHODS_PLANNED.map((m) => (
              <option key={m} value={m}>
                {PLANNED_PAYMENT_METHOD_LABELS[m]()}
              </option>
            ))}
          </SelectField>
        </div>
        <TextField label={t('ملاحظة (اختياري)')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- a funding plan

interface SourceRowForm {
  key: number;
  kind: FundingSourceFacts['kind'];
  label: string;
  amount: string;
  currency: string;
  rate: string;
  frequency: FundingSourceFacts['frequency'];
  startDate: string;
  months: string;
}

const sourceRow = (currency: string, s?: Partial<FundingSourceFacts>): SourceRowForm => ({
  key: ++rowKey,
  kind: s?.kind ?? 'monthly_income',
  label: s?.label ?? '',
  amount: s?.amount ?? '',
  currency: s?.currency ?? currency,
  rate: s?.rate ?? '',
  frequency: s?.frequency ?? 'monthly',
  startDate: s?.startDate ?? addMonths(today(), 1),
  months: s?.months ? String(s.months) : '',
});

const DEFAULT_PLAN_NAMES: Record<PlanStrategy, () => string> = {
  cash: () => t('شراء نقدي'),
  installment: () => t('مقدم وتقسيط'),
  postpone: () => t('تأجيل الموعد'),
  custom: () => t('خطة بديلة'),
};

export function PlanFormModal({ event, plan, strategy: initial, onClose }: { event: LifeEventDetail; plan?: LifePlan; strategy?: PlanStrategy; onClose: () => void }) {
  const { savePlan } = useLifeEventMutations();
  const strategy0 = plan?.strategy ?? initial ?? 'cash';
  const { form, set, errors, submit } = useEntityForm({
    name: plan?.name ?? DEFAULT_PLAN_NAMES[strategy0](),
    strategy: strategy0,
    postponeMonths: plan?.postponeMonths ? String(plan.postponeMonths) : strategy0 === 'postpone' ? '6' : '',
    downPayment: plan && Number(plan.downPayment) ? plan.downPayment : '',
    installmentMonths: plan?.installmentMonths ? String(plan.installmentMonths) : strategy0 === 'installment' ? '12' : '',
    financingRate: plan && Number(plan.financingRate) ? plan.financingRate : '',
  });
  const [sources, setSources] = useState<SourceRowForm[]>(() => (plan ? plan.sources.map((s) => sourceRow(event.currency, s)) : [sourceRow(event.currency)]));
  const edit = (n: number, patch: Partial<SourceRowForm>) => setSources(sources.map((s, i) => (i === n ? { ...s, ...patch } : s)));
  const toInput = (f: typeof form) => ({
    name: f.name,
    strategy: f.strategy,
    postponeMonths: f.postponeMonths ? Number(f.postponeMonths) : null,
    downPayment: f.downPayment || '0',
    installmentMonths: f.installmentMonths ? Number(f.installmentMonths) : null,
    financingRate: f.financingRate || '0',
    sources: sources
      .filter((s) => s.amount.trim())
      .map((s) => ({ kind: s.kind, label: s.label || null, amount: s.amount, currency: s.currency, rate: s.currency === event.currency ? null : s.rate || null, frequency: s.frequency, startDate: s.startDate, months: s.frequency === 'monthly' && s.months ? Number(s.months) : null })),
  });
  // A live preview of this plan (the same calculation as the server's; nothing is saved).
  const parsed = lifePlanSchema.safeParse(toInput(form));
  const preview = parsed.success ? simulatePlan(simulationContext(event, event.figures), { ...parsed.data, id: null }, today()) : null;
  const onSubmit = submit(lifePlanSchema, (d) => savePlan.mutateAsync({ ...d, id: event.id, planId: plan?.id }), plan ? t('تم حفظ الخطة') : t('تمت إضافة الخطة'), onClose, toInput);

  return (
    <Modal open onClose={onClose} busy={savePlan.isPending} size="lg" title={plan ? t('تعديل خطة التمويل') : t('خطة تمويل جديدة')} description={event.name} footer={footer('life-plan-form', savePlan.isPending, onClose)}>
      <form id="life-plan-form" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Note>{t('الخطة افتراضات تقارن بها — لا تنقل أي مال ولا تُحسب دخلاً أو مصروفاً.')}</Note>
        <Segmented
          label={t('نوع الخطة')}
          value={form.strategy}
          onChange={(v) => {
            if (!form.name || Object.values(DEFAULT_PLAN_NAMES).some((f) => f() === form.name)) set('name', DEFAULT_PLAN_NAMES[v]());
            set('strategy', v);
            if (v === 'postpone' && !form.postponeMonths) set('postponeMonths', '6');
            if (v === 'installment' && !form.installmentMonths) set('installmentMonths', '12');
          }}
          options={PLAN_STRATEGIES.map((s) => ({ value: s, label: PLAN_STRATEGY_LABELS[s]() }))}
        />
        <TextField label={t('اسم الخطة')} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name || undefined} maxLength={120} required />
        {form.strategy === 'postpone' && (
          <TextField label={t('التأجيل بالشهور')} inputMode="numeric" value={form.postponeMonths} onChange={(e) => set('postponeMonths', e.target.value.replace(/\D/g, ''))} error={errors.postponeMonths || undefined} required />
        )}
        {form.strategy === 'installment' && (
          <div className="grid gap-4 sm:grid-cols-3">
            <MoneyField label={t('المقدم')} value={form.downPayment} onChange={(e) => set('downPayment', e.target.value)} error={errors.downPayment || undefined} currency={event.currency} />
            <TextField label={t('عدد شهور التقسيط')} inputMode="numeric" value={form.installmentMonths} onChange={(e) => set('installmentMonths', e.target.value.replace(/\D/g, ''))} error={errors.installmentMonths || undefined} required />
            <TextField label={t('فائدة سنوية ثابتة % (افتراض)')} inputMode="decimal" value={form.financingRate} onChange={(e) => set('financingRate', e.target.value)} error={errors.financingRate || undefined} placeholder="0" />
          </div>
        )}

        <section aria-label={t('مصادر التمويل')} className="flex flex-col gap-2">
          <h3 className="text-sm font-bold text-slate-800 dark:text-slate-100">{t('مصادر التمويل')}</h3>
          <ul className="flex flex-col gap-2">
            {sources.map((s, n) => (
              <li key={s.key} className="grid gap-2 rounded-xl p-3 ring-1 ring-inset ring-slate-200 sm:grid-cols-4 dark:ring-slate-800">
                <SelectField label={t('المصدر')} value={s.kind} onChange={(e) => edit(n, { kind: e.target.value as SourceRowForm['kind'] })}>
                  {FUNDING_KINDS.map((k) => (
                    <option key={k} value={k}>
                      {FUNDING_KIND_LABELS[k]()}
                    </option>
                  ))}
                </SelectField>
                <TextField label={t('وصف (اختياري)')} value={s.label} onChange={(e) => edit(n, { label: e.target.value })} maxLength={120} />
                <SelectField label={t('التكرار')} value={s.frequency} onChange={(e) => edit(n, { frequency: e.target.value as SourceRowForm['frequency'] })}>
                  <option value="monthly">{t('كل شهر')}</option>
                  <option value="once">{t('مرة واحدة')}</option>
                </SelectField>
                <TextField type="date" label={s.frequency === 'once' ? t('متاح في') : t('من شهر')} value={s.startDate} onChange={(e) => edit(n, { startDate: e.target.value })} />
                <MoneyField label={s.frequency === 'once' ? t('المبلغ') : t('المبلغ الشهري')} value={s.amount} onChange={(e) => edit(n, { amount: e.target.value })} currency={s.currency} error={errors[`sources.${n}.amount`] || undefined} />
                <CurrencySelect label={t('العملة')} value={s.currency} onChange={(c) => edit(n, { currency: c })} />
                {s.currency !== event.currency ? (
                  <TextField
                    label={t('سعر الصرف: 1 {0} = ? {1}', [s.currency, event.currency])}
                    inputMode="decimal"
                    value={s.rate}
                    onChange={(e) => edit(n, { rate: e.target.value })}
                    error={errors[`sources.${n}.rate`] || undefined}
                    hint={t('سعرك المفترض — يُحفظ مع المصدر ولا يتغير.')}
                    required
                  />
                ) : s.frequency === 'monthly' ? (
                  <TextField label={t('لعدد شهور (اختياري)')} inputMode="numeric" value={s.months} onChange={(e) => edit(n, { months: e.target.value.replace(/\D/g, '') })} hint={t('فارغ: حتى الموعد.')} />
                ) : (
                  <span className="hidden sm:block" />
                )}
                <div className="flex items-end justify-end">
                  <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setSources(sources.filter((_, i) => i !== n))}>
                    {t('حذف')}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
          <div>
            <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setSources([...sources, sourceRow(event.currency, { kind: 'bonus', frequency: 'once' })])}>
              {t('إضافة مصدر')}
            </Button>
          </div>
        </section>

        {preview && (
          <div className="grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-xs sm:grid-cols-4 dark:bg-slate-800/50" aria-live="polite">
            <p>
              <span className="block text-slate-500">{t('مطلوب نقداً حتى الموعد')}</span>
              <MoneyText value={preview.cashNeeded} currency={event.currency} className="font-bold" />
            </p>
            <p>
              <span className="block text-slate-500">{t('متاح حتى الموعد (توقع)')}</span>
              <MoneyText value={preview.fundsByTarget} currency={event.currency} className="font-bold" />
            </p>
            <p>
              <span className="block text-slate-500">{preview.feasible ? t('فائض') : t('عجز')}</span>
              <MoneyText value={preview.feasible ? preview.surplus : preview.shortfall} currency={event.currency} className={cn('font-bold', preview.feasible ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400')} />
            </p>
            <p>
              <span className="block text-slate-500">{t('التكلفة الكلية')}</span>
              <MoneyText value={preview.totalCost} currency={event.currency} className="font-bold" />
            </p>
          </div>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- what actually happened

const ENTRY_TITLES: Record<LifeEntryKind, () => string> = {
  contribution: () => t('ادخار للمناسبة'),
  withdrawal: () => t('سحب من مدخر المناسبة'),
  payment: () => t('تسجيل دفعة فعلية'),
};

export function EntryFormModal({ event, kind: initialKind, itemId, onClose }: { event: LifeEventDetail; kind: LifeEntryKind; itemId?: number; onClose: () => void }) {
  const { addEntry } = useLifeEventMutations();
  const wallets = useMasterList('wallets');
  const categories = useMasterList('categories');
  // Fixed for this form: a double submit or a retry records it once.
  const [requestId] = useState(newRequestId);
  const confirmed = useRef(false);
  const [asking, setAsking] = useState(false);
  const { form, set, errors, submit } = useEntityForm({
    kind: initialKind,
    amount: '',
    date: today(),
    itemId: itemId ? String(itemId) : '',
    fromSavings: true,
    createTransaction: false,
    walletId: '',
    categoryId: '',
    notes: '',
  });
  const payment = form.kind === 'payment';
  const fromEventWallet = payment && form.fromSavings && event.walletId !== null;
  const choices = entryWalletChoices(wallets.data, { currency: event.currency, eventWalletId: event.walletId, includeEventWallet: payment });
  // A transfer needs the event's wallet; a payment can always be a real expense.
  const canTransact = payment || event.walletId !== null;
  const walletId = fromEventWallet && form.createTransaction ? String(event.walletId) : form.walletId;
  const onHand = Money.of(event.figures.onHand);

  const onSubmit = submit(
    lifeEntrySchema,
    (d) => addEntry.mutateAsync({ ...d, id: event.id }),
    form.createTransaction ? t('تم التسجيل وإنشاء العملية الفعلية') : t('تم التسجيل'),
    onClose,
    (f) => ({
      kind: f.kind,
      amount: f.amount,
      date: f.date,
      itemId: payment && f.itemId ? Number(f.itemId) : null,
      fromSavings: payment ? f.fromSavings : true,
      createTransaction: f.createTransaction,
      confirm: f.createTransaction && confirmed.current,
      walletId: f.createTransaction && walletId ? Number(walletId) : null,
      categoryId: payment && f.createTransaction && f.categoryId ? Number(f.categoryId) : null,
      notes: f.notes || null,
      requestId,
    }),
  );
  // A real transaction is created only after the user saw what it does and confirmed it.
  const handle = (e: FormEvent) => {
    e.preventDefault();
    if (form.createTransaction && !confirmed.current) {
      setAsking(true);
      return;
    }
    void onSubmit(e);
  };
  const walletName = choices.find((c) => String(c.id) === walletId)?.name ?? '';
  const amountText = Money.isValid(form.amount) ? formatMoney(Money.of(form.amount).toString(), { currency: event.currency }) : form.amount;
  const confirmText =
    form.kind === 'contribution'
      ? t('سيُنشأ تحويل فعلي بمبلغ {0} من «{1}» إلى «{2}» — يتغير رصيدا المحفظتين، ولا يُحسب مصروفاً.', [amountText, walletName, event.walletName ?? ''])
      : form.kind === 'withdrawal'
        ? t('سيُنشأ تحويل فعلي بمبلغ {0} من «{1}» إلى «{2}» — يتغير رصيدا المحفظتين، ولا يُحسب دخلاً.', [amountText, event.walletName ?? '', walletName])
        : t('سيُنشأ مصروف فعلي بمبلغ {0} من «{1}» — ينقص رصيدها ويظهر في مصروفاتك وتقاريرك.', [amountText, walletName]);

  return (
    <Modal open onClose={onClose} busy={addEntry.isPending} title={ENTRY_TITLES[form.kind]()} description={event.name} footer={footer('life-entry-form', addEntry.isPending, onClose, t('تسجيل'))}>
      <form id="life-entry-form" onSubmit={handle} noValidate className="flex flex-col gap-4">
        <Segmented
          label={t('النوع')}
          value={form.kind}
          onChange={(v) => set('kind', v)}
          options={[
            { value: 'contribution', label: t('ادخار') },
            { value: 'payment', label: t('دفعة') },
            { value: 'withdrawal', label: t('سحب') },
          ]}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField
            label={t('المبلغ')}
            value={form.amount}
            onChange={(e) => set('amount', e.target.value)}
            error={errors.amount || undefined}
            currency={event.currency}
            hint={form.kind === 'withdrawal' || (payment && form.fromSavings) ? t('المدخر المتاح: {0}', [formatMoney(onHand.toString(), { currency: event.currency })]) : undefined}
            required
          />
          <TextField type="date" label={t('التاريخ')} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date || undefined} max={today()} required />
        </div>
        {payment && (
          <>
            {event.items.length > 0 && (
              <SelectField label={t('البند (اختياري)')} value={form.itemId} onChange={(e) => set('itemId', e.target.value)} error={errors.itemId || undefined}>
                <option value="">{t('المناسبة كلها')}</option>
                {event.items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}
                  </option>
                ))}
              </SelectField>
            )}
            <Segmented
              label={t('دُفعت من')}
              value={form.fromSavings ? 'savings' : 'elsewhere'}
              onChange={(v) => set('fromSavings', v === 'savings')}
              options={[
                { value: 'savings', label: t('من المدخر للمناسبة') },
                { value: 'elsewhere', label: t('من مصدر آخر') },
              ]}
            />
          </>
        )}

        {canTransact ? (
          <label className="flex items-start gap-3 rounded-xl p-3 ring-1 ring-inset ring-slate-200 dark:ring-slate-800">
            <input type="checkbox" className="mt-1 size-4 shrink-0 accent-brand-600" checked={form.createTransaction} onChange={(e) => set('createTransaction', e.target.checked)} />
            <span className="text-sm">
              <b className="block text-slate-800 dark:text-slate-100">{payment ? t('أنشئ مصروفاً فعلياً في محفظتي') : t('انقل المال فعلاً (تحويل بين محافظي)')}</b>
              <span className="text-xs leading-5 text-slate-500">{t('بدون ذلك يُسجَّل المبلغ في المناسبة فقط ولا يتغير رصيد أي محفظة. ستؤكد قبل الإنشاء.')}</span>
            </span>
          </label>
        ) : (
          <Note>{t('يُسجَّل للمناسبة فقط ولا يتغير رصيد أي محفظة. لتنقل المال فعلاً، اربط المناسبة بمحفظة من «تعديل».')}</Note>
        )}

        {form.createTransaction &&
          (fromEventWallet ? (
            <Note>{t('تُدفع من محفظة المناسبة «{0}».', [event.walletName ?? ''])}</Note>
          ) : (
            <WalletPicker
              label={form.kind === 'contribution' ? t('من محفظة') : form.kind === 'withdrawal' ? t('إلى محفظة') : t('ادفع من محفظة')}
              value={form.walletId}
              onChange={(id) => set('walletId', id)}
              choices={choices}
              error={errors.walletId || undefined}
            />
          ))}
        {payment && form.createTransaction && (
          <SelectField label={t('تصنيف المصروف')} value={form.categoryId} onChange={(e) => set('categoryId', e.target.value)} error={errors.categoryId || undefined} required>
            <option value="">{t('اختر التصنيف')}</option>
            {(categories.data ?? [])
              .filter((c) => !c.isSystem && c.status === 'active')
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </SelectField>
        )}
        <TextField label={t('ملاحظة (اختياري)')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
      </form>
      <ConfirmDialog
        open={asking}
        tone="primary"
        title={t('إنشاء عملية فعلية؟')}
        message={confirmText}
        confirmLabel={t('نعم، أنشئها')}
        busy={addEntry.isPending}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          confirmed.current = true;
          setAsking(false);
          // Asked again for any later attempt (a changed amount or wallet is a new decision).
          void Promise.resolve(onSubmit({ preventDefault() {} } as FormEvent)).finally(() => {
            confirmed.current = false;
          });
        }}
      />
    </Modal>
  );
}

const ENTRY_EDIT_TITLES: Record<LifeEntryKind, () => string> = {
  contribution: () => t('تعديل ادخار'),
  withdrawal: () => t('تعديل سحب'),
  payment: () => t('تعديل دفعة'),
};

/**
 * Correct a recorded entry in place (its kind stays). One that created a real transfer or expense
 * keeps its amount, date and occasion — only its item and note change here.
 */
export function EntryEditModal({ event, entry, onClose }: { event: LifeEventDetail; entry: LifeEntry; onClose: () => void }) {
  const { updateEntry } = useLifeEventMutations();
  const overview = useLifeEvents(true);
  const linked = entry.transferId !== null || entry.expenseId !== null;
  const payment = entry.kind === 'payment';
  const { form, set, errors, submit } = useEntityForm({
    amount: entry.amount,
    date: entry.date,
    eventId: String(event.id),
    itemId: entry.itemId === null ? '' : String(entry.itemId),
    notes: entry.notes ?? '',
  });
  const moving = form.eventId !== String(event.id);
  // Another occasion's items (a payment moved there may pay one of them).
  const target = useLifeEvent(moving && payment ? Number(form.eventId) : null);
  const items = moving ? (target.data?.items ?? []) : event.items;
  // Same currency only; a saving goes to an active occasion, a payment to one not cancelled.
  const occasions = (overview.data?.events ?? []).filter(
    (o) => o.id === event.id || (o.currency === event.currency && (entry.kind === 'contribution' ? o.status === 'active' : o.status !== 'cancelled')),
  );

  const onSubmit = submit(
    lifeEntryUpdateSchema,
    (d) => updateEntry.mutateAsync({ ...d, id: event.id, entryId: entry.id }),
    t('تم حفظ التعديل'),
    onClose,
    (f) => ({ amount: f.amount, date: f.date, eventId: Number(f.eventId), itemId: payment && f.itemId ? Number(f.itemId) : null, notes: f.notes || null }),
  );

  return (
    <Modal open onClose={onClose} busy={updateEntry.isPending} title={ENTRY_EDIT_TITLES[entry.kind]()} description={event.name} footer={footer('life-entry-edit', updateEntry.isPending, onClose)}>
      <form id="life-entry-edit" onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {linked && (
          <Note>
            {entry.transferId !== null
              ? t('أنشأت هذه العملية تحويلاً فعلياً، فمبلغها وتاريخها ومناسبتها ثابتة — لتغييرها احذفها وسجّلها من جديد.')
              : t('أنشأت هذه العملية مصروفاً فعلياً، فمبلغها وتاريخها ومناسبتها ثابتة — لتغييرها احذفها وسجّلها من جديد.')}
          </Note>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={t('المبلغ')} value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount || undefined} currency={event.currency} disabled={linked} required />
          <TextField type="date" label={t('التاريخ')} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date || undefined} max={today()} disabled={linked} required />
        </div>
        <SelectField
          label={t('المناسبة')}
          value={form.eventId}
          onChange={(e) => {
            set('eventId', e.target.value);
            set('itemId', '');
          }}
          error={errors.eventId || undefined}
          disabled={linked || occasions.length < 2}
        >
          {(occasions.length ? occasions : [event]).map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </SelectField>
        {payment && items.length > 0 && (
          <SelectField label={t('البند (اختياري)')} value={form.itemId} onChange={(e) => set('itemId', e.target.value)} error={errors.itemId || undefined}>
            <option value="">{t('المناسبة كلها')}</option>
            {items.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name}
              </option>
            ))}
          </SelectField>
        )}
        <TextField label={t('ملاحظة (اختياري)')} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes || undefined} maxLength={500} />
      </form>
    </Modal>
  );
}
