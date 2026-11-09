/**
 * Freelance forms. Every amount is validated by the server too; the receipt
 * form asks, each time, how the collection is recorded — without any wallet,
 * or into a wallet (an income in the existing ledger).
 */
import {
  FREELANCE_PRIORITIES,
  FREELANCE_PRIORITY_LABELS,
  FREELANCE_PROJECT_STATUSES,
  FREELANCE_PROJECT_STATUS_LABELS,
  FREELANCE_RECEIPT_METHOD_LABELS,
  FREELANCE_STAGE_STATUSES,
  FREELANCE_STAGE_STATUS_LABELS,
  type FreelanceClient,
  type FreelanceObligation,
  type FreelanceProjectDetail,
  type FreelanceProjectSummary,
  type FreelanceReceiptMethod,
  type FreelanceStage,
  type FreelanceTag,
  freelanceClientSchema,
  freelanceObligationSchema,
  freelanceProjectSchema,
  freelanceReasonSchema,
  freelanceReceiptSchema,
  freelanceStageSchema,
  freelanceTagSchema,
  today,
} from '@pfm/shared';
import { useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { formatMoney } from '../../lib/money';
import { newRequestId } from '../../lib/request-id';
import { Segmented } from '../payday/forms';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useFreelanceClients, useFreelanceMutations, useFreelanceTags } from './hooks';
import { t as tl } from '@pfm/shared';

const footer = (formId: string, busy: boolean, onClose: () => void, label = tl('حفظ'), tone: 'primary' | 'danger' | 'success' = 'primary') => (
  <>
    <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
      {tl('إلغاء')}
    </Button>
    <Button type="submit" form={formId} loading={busy} variant={tone}>
      {label}
    </Button>
  </>
);

/** Reusable tags, toggled on and off (one row per tag, never free text). */
function TagPicker({ value, onChange }: { value: number[]; onChange: (ids: number[]) => void }) {
  const tags = useFreelanceTags();
  if (!tags.data?.length) return <p className="text-xs text-slate-500">{tl('لا توجد وسوم بعد — أنشئها من صفحة «الوسوم».')}</p>;
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 text-sm font-semibold text-slate-700 dark:text-slate-200">{tl('الوسوم')}</legend>
      <div className="flex flex-wrap gap-1.5">
        {tags.data.map((t) => {
          const on = value.includes(t.id);
          return (
            <button
              key={t.id}
              type="button"
              role="checkbox"
              aria-checked={on}
              onClick={() => onChange(on ? value.filter((x) => x !== t.id) : [...value, t.id])}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset transition-colors ${on ? 'bg-brand-50 text-brand-700 ring-brand-300 dark:bg-brand-500/15 dark:text-brand-200 dark:ring-brand-500/40' : 'text-slate-600 ring-slate-200 hover:bg-slate-50 dark:text-slate-300 dark:ring-slate-700 dark:hover:bg-slate-800'}`}
            >
              <span className="size-2 rounded-full" style={{ backgroundColor: t.color ?? '#64748b' }} aria-hidden />
              {t.name}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

// ---------------------------------------------------------------- tags

export function TagFormModal({ tag, onClose }: { tag?: FreelanceTag | undefined; onClose: () => void }) {
  const m = useFreelanceMutations();
  const mut = tag ? m.updateTag : m.createTag;
  const { form, set, errors, submit } = useEntityForm({ name: tag?.name ?? '', color: tag?.color ?? '#0d9488' });
  const onSubmit = submit(freelanceTagSchema, (body) => (tag ? m.updateTag.mutateAsync({ id: tag.id, body }) : m.createTag.mutateAsync(body)), tag ? tl('تم حفظ الوسم') : tl('تمت إضافة الوسم'), onClose);
  return (
    <Modal open onClose={onClose} busy={mut.isPending} size="sm" title={tag ? tl('تعديل وسم') : tl('وسم جديد')} footer={footer('tag-form', mut.isPending, onClose)}>
      <form id="tag-form" noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-[1fr_auto]">
        <TextField label={tl('الاسم')} required maxLength={40} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <TextField label={tl('اللون')} type="color" value={form.color} onChange={(e) => set('color', e.target.value)} className="w-20 p-1" error={errors.color} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- clients

export function ClientFormModal({ client, onClose, onSaved }: { client?: FreelanceClient | undefined; onClose: () => void; onSaved?: (id: number) => void }) {
  const m = useFreelanceMutations();
  const mut = client ? m.updateClient : m.createClient;
  const { form, set, errors, submit } = useEntityForm({
    name: client?.name ?? '',
    company: client?.company ?? '',
    email: client?.email ?? '',
    phone: client?.phone ?? '',
    notes: client?.notes ?? '',
    tagIds: client?.tags.map((t) => t.id) ?? [],
  });
  const onSubmit = submit(
    freelanceClientSchema,
    async (body) => {
      const saved = client ? await m.updateClient.mutateAsync({ id: client.id, body }) : await m.createClient.mutateAsync(body);
      onSaved?.(saved.id);
    },
    client ? tl('تم حفظ العميل') : tl('تمت إضافة العميل'),
    onClose,
  );
  return (
    <Modal open onClose={onClose} busy={mut.isPending} title={client ? tl('تعديل العميل') : tl('عميل جديد')} description={tl('الاسم فقط مطلوب؛ بيانات التواصل اختيارية.')} footer={footer('client-form', mut.isPending, onClose)}>
      <form id="client-form" noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <TextField label={tl('الاسم')} required maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <TextField label={tl('الشركة')} maxLength={120} value={form.company} onChange={(e) => set('company', e.target.value)} error={errors.company} />
        <TextField label={tl('البريد الإلكتروني')} type="email" dir="ltr" value={form.email} onChange={(e) => set('email', e.target.value)} error={errors.email} />
        <TextField label={tl('الهاتف')} dir="ltr" inputMode="tel" maxLength={30} value={form.phone} onChange={(e) => set('phone', e.target.value)} error={errors.phone} />
        <div className="sm:col-span-2">
          <TagPicker value={form.tagIds} onChange={(v) => set('tagIds', v)} />
        </div>
        <div className="sm:col-span-2">
          <TextAreaField label={tl('ملاحظات')} maxLength={2000} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- projects

export function ProjectFormModal({
  project,
  clientId,
  onClose,
  onSaved,
}: {
  project?: FreelanceProjectSummary | undefined;
  clientId?: number | undefined;
  onClose: () => void;
  onSaved?: (id: number) => void;
}) {
  const m = useFreelanceMutations();
  const clients = useFreelanceClients();
  const mut = project ? m.updateProject : m.createProject;
  const { form, set, errors, submit } = useEntityForm({
    clientId: String(project?.clientId ?? clientId ?? ''),
    name: project?.name ?? '',
    description: project?.description ?? '',
    serviceType: project?.serviceType ?? '',
    agreedAmount: project?.agreedAmount ?? '',
    status: project?.status ?? 'active',
    priority: project?.priority ?? 'medium',
    startDate: project?.startDate ?? today(),
    deadline: project?.deadline ?? '',
    notes: project?.notes ?? '',
    tagIds: project?.tags.map((t) => t.id) ?? [],
    stages: '',
  });
  const onSubmit = submit(
    freelanceProjectSchema,
    async (body) => {
      const saved = project ? await m.updateProject.mutateAsync({ id: project.id, body }) : await m.createProject.mutateAsync(body);
      onSaved?.(saved.id);
    },
    project ? tl('تم حفظ المشروع') : tl('تمت إضافة المشروع'),
    onClose,
    (f) => ({
      ...f,
      clientId: f.clientId ? Number(f.clientId) : 0,
      startDate: f.startDate || null,
      deadline: f.deadline || null,
      stages: project
        ? undefined
        : f.stages
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
    }),
  );
  const pickable = (clients.data ?? []).filter((c) => !c.archivedAt || c.id === project?.clientId);
  return (
    <Modal
      open
      onClose={onClose}
      busy={mut.isPending}
      size="lg"
      title={project ? tl('تعديل المشروع') : tl('مشروع جديد')}
      description={tl('قيمة التعاقد هي ما اتفقت عليه مع العميل — ليست نقدية ولا دخلاً حتى تُحصَّل. حالة المشروع لا تغيّر حالة دفعاته.')}
      footer={footer('project-form', mut.isPending, onClose)}
    >
      <form id="project-form" noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <SelectField label={tl('العميل')} required value={form.clientId} onChange={(e) => set('clientId', e.target.value)} error={errors.clientId}>
          <option value="">{tl('اختر العميل…')}</option>
          {pickable.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
              {c.company ? ` — ${c.company}` : ''}
            </option>
          ))}
        </SelectField>
        <TextField label={tl('اسم المشروع')} required maxLength={150} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <TextField label={tl('نوع الخدمة')} maxLength={80} placeholder={tl('مثلاً: موقع، تطبيق، صيانة')} value={form.serviceType} onChange={(e) => set('serviceType', e.target.value)} error={errors.serviceType} />
        <MoneyField label={tl('قيمة التعاقد')} required value={form.agreedAmount} onChange={(e) => set('agreedAmount', e.target.value)} error={errors.agreedAmount} />
        <SelectField label={tl('الحالة')} value={form.status} onChange={(e) => set('status', e.target.value as typeof form.status)} error={errors.status}>
          {FREELANCE_PROJECT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {FREELANCE_PROJECT_STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <SelectField label={tl('الأولوية')} value={form.priority} onChange={(e) => set('priority', e.target.value as typeof form.priority)} error={errors.priority}>
          {FREELANCE_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              {FREELANCE_PRIORITY_LABELS[p]}
            </option>
          ))}
        </SelectField>
        <TextField label={tl('تاريخ البدء')} type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
        <TextField label={tl('الموعد النهائي')} type="date" value={form.deadline} onChange={(e) => set('deadline', e.target.value)} error={errors.deadline} />
        <div className="sm:col-span-2">
          <TagPicker value={form.tagIds} onChange={(v) => set('tagIds', v)} />
        </div>
        <div className="sm:col-span-2">
          <TextAreaField label={tl('الوصف')} maxLength={2000} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        </div>
        {!project && (
          <div className="sm:col-span-2">
            <TextAreaField
              label={tl('مراحل المشروع (اختياري)')}
              hint={tl('مرحلة في كل سطر، بالترتيب — خاصة بهذا المشروع ويمكن تعديلها لاحقاً. مثلاً: تصميم، برمجة، مراجعة، تسليم.')}
              value={form.stages}
              onChange={(e) => set('stages', e.target.value)}
              error={errors.stages}
            />
          </div>
        )}
        <div className="sm:col-span-2">
          <TextAreaField label={tl('ملاحظات')} maxLength={4000} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- stages

export function StageFormModal({ projectId, stage, onClose }: { projectId: number; stage?: FreelanceStage | undefined; onClose: () => void }) {
  const m = useFreelanceMutations();
  const mut = stage ? m.updateStage : m.addStage;
  const { form, set, errors, submit } = useEntityForm({
    name: stage?.name ?? '',
    description: stage?.description ?? '',
    status: stage?.status ?? 'todo',
    startDate: stage?.startDate ?? '',
    dueDate: stage?.dueDate ?? '',
    completedAt: stage?.completedAt ?? '',
    notes: stage?.notes ?? '',
  });
  const onSubmit = submit(
    freelanceStageSchema,
    (body) => (stage ? m.updateStage.mutateAsync({ id: stage.id, body }) : m.addStage.mutateAsync({ projectId, body })),
    stage ? tl('تم حفظ المرحلة') : tl('تمت إضافة المرحلة'),
    onClose,
    (f) => ({ ...f, startDate: f.startDate || null, dueDate: f.dueDate || null, completedAt: f.completedAt || null }),
  );
  return (
    <Modal open onClose={onClose} busy={mut.isPending} title={stage ? tl('تعديل المرحلة') : tl('مرحلة جديدة')} description={tl('إنهاء مرحلة لا يسجّل أي تحصيل ولا يحرك أي مال.')} footer={footer('stage-form', mut.isPending, onClose)}>
      <form id="stage-form" noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <TextField label={tl('الاسم')} required maxLength={120} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} />
        <SelectField label={tl('الحالة')} value={form.status} onChange={(e) => set('status', e.target.value as typeof form.status)} error={errors.status}>
          {FREELANCE_STAGE_STATUSES.map((s) => (
            <option key={s} value={s}>
              {FREELANCE_STAGE_STATUS_LABELS[s]}
            </option>
          ))}
        </SelectField>
        <TextField label={tl('تاريخ البدء')} type="date" value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
        <TextField label={tl('تاريخ الاستحقاق')} type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate} />
        <TextField label={tl('تاريخ الإنجاز')} type="date" hint={tl('يُملأ تلقائياً بتاريخ اليوم عند جعلها «منتهية»')} value={form.completedAt} onChange={(e) => set('completedAt', e.target.value)} error={errors.completedAt} />
        <div className="sm:col-span-2">
          <TextAreaField label={tl('الوصف')} maxLength={2000} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        </div>
        <div className="sm:col-span-2">
          <TextAreaField label={tl('ملاحظات')} maxLength={2000} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- obligations

export function ObligationFormModal({ project, obligation, onClose }: { project: FreelanceProjectDetail; obligation?: FreelanceObligation | undefined; onClose: () => void }) {
  const m = useFreelanceMutations();
  const mut = obligation ? m.updateObligation : m.addObligation;
  const { form, set, errors, submit } = useEntityForm({
    stageId: obligation?.stageId ? String(obligation.stageId) : '',
    description: obligation?.description ?? '',
    amount: obligation?.amount ?? '',
    dueDate: obligation?.dueDate ?? today(),
    notes: obligation?.notes ?? '',
  });
  const onSubmit = submit(
    freelanceObligationSchema,
    (body) => (obligation ? m.updateObligation.mutateAsync({ id: obligation.id, body }) : m.addObligation.mutateAsync({ projectId: project.id, body })),
    obligation ? tl('تم حفظ الدفعة') : tl('تمت إضافة الدفعة'),
    onClose,
    (f) => ({ ...f, stageId: f.stageId ? Number(f.stageId) : null }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={mut.isPending}
      title={obligation ? tl('تعديل دفعة مستحقة') : tl('دفعة مستحقة جديدة')}
      description={
        obligation && Number(obligation.collected) > 0
          ? tl('حُصِّل منها {0} — لا يقل مبلغها عن ذلك. الدفعة توقّع فقط، لا تحرك أي مال.', [formatMoney(obligation.collected)])
          : tl('مبلغ متوقع من العميل في تاريخ — ليس دخلاً، ولا يحرك أي محفظة حتى تسجّل تحصيله.')
      }
      footer={footer('obligation-form', mut.isPending, onClose)}
    >
      <form id="obligation-form" noValidate onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
        <TextField label={tl('الوصف')} required maxLength={200} placeholder={tl('مثلاً: دفعة التصميم')} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
        <SelectField label={tl('المرحلة (اختياري)')} value={form.stageId} onChange={(e) => set('stageId', e.target.value)} error={errors.stageId}>
          <option value="">{tl('بدون مرحلة')}</option>
          {project.stagesList.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </SelectField>
        <MoneyField label={tl('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} />
        <TextField label={tl('تاريخ الاستحقاق')} type="date" required value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} error={errors.dueDate} />
        <div className="sm:col-span-2">
          <TextAreaField label={tl('ملاحظات')} maxLength={2000} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- receipts

const METHOD_HINTS: Record<FreelanceReceiptMethod, string> = {
  no_wallet: tl('يُسجَّل التحصيل ويقل المتبقي على الدفعة، دون إضافة أي مبلغ لمحافظك ودون تسجيل دخل في التطبيق.'),
  wallet: tl('يُضاف المبلغ إلى المحفظة التي تختارها مرة واحدة ويُسجَّل دخلاً تحت مصدر الدخل المختار (يظهر في تقارير الدخل مرة واحدة).'),
};

export function ReceiptFormModal({ project, obligationId, onClose }: { project: FreelanceProjectDetail; obligationId?: number | null | undefined; onClose: () => void }) {
  const m = useFreelanceMutations();
  const wallets = useMasterList('wallets');
  const sources = useMasterList('income-sources');
  const open = project.obligations.filter((o) => o.status !== 'paid' && o.status !== 'cancelled');
  const initial = obligationId === undefined ? (open[0]?.id ?? null) : obligationId;
  const defaultSource = sources.data?.find((s) => s.type === 'freelance' && s.status === 'active')?.id;
  const [requestId, setRequestId] = useState(newRequestId);
  const { form, set, errors, submit } = useEntityForm({
    obligationId: initial === null ? '' : String(initial),
    amount: initial === null ? '' : (project.obligations.find((o) => o.id === initial)?.remaining ?? ''),
    date: today(),
    method: 'no_wallet' as FreelanceReceiptMethod,
    walletId: '',
    incomeSourceId: '',
    notes: '',
  });
  const chosen = project.obligations.find((o) => String(o.id) === form.obligationId);
  const onSubmit = submit(
    freelanceReceiptSchema,
    (body) => m.recordReceipt.mutateAsync({ projectId: project.id, body }),
    form.method === 'wallet' ? tl('تم تسجيل التحصيل وإضافته إلى المحفظة') : tl('تم تسجيل التحصيل بدون التأثير على المحفظة'),
    () => {
      setRequestId(newRequestId());
      onClose();
    },
    (f) => ({
      obligationId: f.obligationId ? Number(f.obligationId) : null,
      amount: f.amount,
      date: f.date,
      method: f.method,
      walletId: f.method === 'wallet' ? (f.walletId ? Number(f.walletId) : null) : null,
      incomeSourceId: f.method === 'wallet' ? (f.incomeSourceId ? Number(f.incomeSourceId) : (defaultSource ?? null)) : null,
      notes: f.notes,
      requestId,
    }),
  );
  return (
    <Modal
      open
      onClose={onClose}
      busy={m.recordReceipt.isPending}
      title={tl('تسجيل تحصيل — {0}', [project.name])}
      description={tl('التحصيل مبلغ استلمته فعلاً. اختر لكل تحصيل طريقة تسجيله.')}
      footer={footer('receipt-form', m.recordReceipt.isPending, onClose, tl('تسجيل التحصيل'), 'success')}
    >
      <form id="receipt-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <SelectField
          label={tl('الدفعة')}
          value={form.obligationId}
          onChange={(e) => {
            set('obligationId', e.target.value);
            const o = project.obligations.find((x) => String(x.id) === e.target.value);
            if (o) set('amount', o.remaining);
          }}
          error={errors.obligationId}
        >
          <option value="">{tl('دفعة مقدمة على المشروع (بدون دفعة محددة)')}</option>
          {open.map((o) => (
            <option key={o.id} value={o.id}>
              {tl('{0} — المتبقي {1}', [o.description, formatMoney(o.remaining)])}
            </option>
          ))}
        </SelectField>
        <div className="flex flex-col gap-1.5">
          <Segmented
            label={tl('طريقة تسجيل التحصيل')}
            value={form.method}
            onChange={(v) => set('method', v)}
            options={[
              { value: 'no_wallet', label: FREELANCE_RECEIPT_METHOD_LABELS.no_wallet },
              { value: 'wallet', label: FREELANCE_RECEIPT_METHOD_LABELS.wallet },
            ]}
            className="[&>button]:whitespace-normal [&>button]:py-1.5"
          />
          <p className="text-xs leading-5 text-slate-500">{METHOD_HINTS[form.method]}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <MoneyField label={tl('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount} hint={chosen ? tl('المتبقي {0}', [formatMoney(chosen.remaining)]) : undefined} />
          <TextField label={tl('تاريخ التحصيل')} type="date" required max={today()} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
          {form.method === 'wallet' && (
            <>
              <SelectField label={tl('المحفظة')} required value={form.walletId} onChange={(e) => set('walletId', e.target.value)} error={errors.walletId}>
                <option value="">{tl('اختر المحفظة…')}</option>
                {selectableOptions(inCurrency(wallets.data)).map((w) => (
                  <option key={w.id} value={w.id}>
                    {optionLabel(w)}
                  </option>
                ))}
              </SelectField>
              <SelectField label={tl('مصدر الدخل')} required value={form.incomeSourceId || String(defaultSource ?? '')} onChange={(e) => set('incomeSourceId', e.target.value)} error={errors.incomeSourceId}>
                <option value="">{tl('اختر المصدر…')}</option>
                {selectableOptions(sources.data).map((s) => (
                  <option key={s.id} value={s.id}>
                    {optionLabel(s)}
                  </option>
                ))}
              </SelectField>
            </>
          )}
        </div>
        <TextAreaField label={tl('ملاحظات')} maxLength={1000} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

/** A reason, then the action (cancel an obligation, reverse a receipt). */
export function ReasonModal({
  title,
  message,
  confirmLabel,
  success,
  busy,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  success: string;
  busy: boolean;
  onConfirm: (reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(freelanceReasonSchema, (b) => onConfirm(b.reason), success, onClose);
  return (
    <Modal open onClose={onClose} busy={busy} size="sm" title={title} description={message} footer={footer('reason-form', busy, onClose, confirmLabel, 'danger')}>
      <form id="reason-form" noValidate onSubmit={onSubmit}>
        <TextField label={tl('السبب')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />
      </form>
    </Modal>
  );
}
