/**
 * Corporate actions: the history (bonus shares, splits, rights, spin-offs
 * and cash dividends) with filters, the detail of one action (inputs, the
 * calculation, before / after holdings, cash impact, audit trail) and the
 * form with a preview computed by the server's engine before saving.
 * Every figure comes from the server; nothing is calculated in the browser.
 */
import { formatPercent, formatNumber } from '@pfm/shared';
import {
  CORPORATE_ACTION_GROUP_LABELS,
  CORPORATE_ACTION_LABELS,
  CORPORATE_ACTION_STATE_GROUPS,
  CORPORATE_ACTION_STATE_LABELS,
  CORPORATE_ACTION_VERIFICATION_LABELS,
  FRACTION_TREATMENT_LABELS,
  FinanceDecimal,
  Money,
  type CorporateActionDetail,
  type CorporateActionGroup,
  type CorporateActionKind,
  type CorporateActionPreview,
  type CorporateActionRecord,
  type CorporateActionRow,
  type CorporateActionState,
  type CorporateActionType,
  type CorporateActionsView,
  type FractionTreatment,
  type HoldingSnapshot,
  corporateActionSchema,
  entitlementDate,
  issuesToFieldErrors,
  rightsExerciseSchema,
  today,
} from '@pfm/shared';
import { formatPrice } from './ui';
import { formatMoney } from '../../lib/money';
import { ArrowLeft, BadgeCheck, ChevronLeft, ChevronRight, ExternalLink, Layers3, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Button, buttonClass } from '../../components/ui/Button';
import { Badge, type BadgeTone, MoneyText } from '../../components/ui/Card';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp, trimDecimal } from '../../lib/format';
import { type CorporateActionFilters, heldOnDate, previewCorporateAction, useCorporateAction, useCorporateActions, useInvestmentMutations } from './hooks';
import { newRequestId } from '../../lib/request-id';
import { t as tl } from '@pfm/shared';
import { orDash } from '../../lib/display';

const PAGE = 20;
const STATE_TONES: Record<CorporateActionGroup, BadgeTone> = { pending: 'info', completed: 'success', partial: 'warning', cancelled: 'neutral' };
const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';
/** A quantity or ratio up to 4 decimals, grouped, trailing zeros dropped (display only). */
const q4 = (v: string | null | undefined) => (v ? formatNumber(v, { maximumFractionDigits: 4 }) : '—');

export function ActionStateBadge({ state }: { state: CorporateActionState }) {
  return <Badge tone={STATE_TONES[CORPORATE_ACTION_STATE_GROUPS[state]]}>{CORPORATE_ACTION_STATE_LABELS[state]}</Badge>;
}


// ---------------------------------------------------------------- history

export function CorporateActionsPanel({ portfolioId, embedded = false }: { portfolioId?: number; embedded?: boolean }) {
  const [filters, setFilters] = useState<CorporateActionFilters>({ portfolioId });
  const q = useCorporateActions({ ...filters, portfolioId: portfolioId ?? filters.portfolioId });
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [form, setForm] = useState<{ editing?: CorporateActionRecord } | null>(null);
  const set = (k: keyof CorporateActionFilters, v: string) => (setPage(0), setFilters((f) => ({ ...f, [k]: v ? (k === 'portfolioId' || k === 'assetId' ? Number(v) : v) : undefined, ...(k === 'portfolioId' ? { assetId: undefined } : {}) })));
  const pid = portfolioId ?? filters.portfolioId;

  if (q.isPending) return <div className="flex flex-col gap-2 p-4" aria-busy="true">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14" />)}</div>;
  if (q.isError) return <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر تحميل الإجراءات المؤسسية')} onRetry={() => q.refetch()} />;
  const v = q.data;
  const rows = v.rows;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = rows.slice(current * PAGE, current * PAGE + PAGE);
  const stocks = v.assets.filter((a) => !pid || a.portfolioId === pid);
  const canAdd = v.portfolios.some((p) => !p.archived) && v.assets.length > 0;

  return (
    <div className={cn(!embedded && panel)}>
      <div className="flex flex-wrap items-end gap-3 border-b border-slate-100 p-3 sm:p-4 dark:border-slate-800">
        {!portfolioId && (
          <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
            {tl('المحفظة')}
            <select className={filterControl} value={filters.portfolioId ?? ''} onChange={(e) => set('portfolioId', e.target.value)}>
              <option value="">{tl('كل المحافظ')}</option>
              {v.portfolios.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.archived ? tl(' (مؤرشفة)') : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('السهم')}
          <select className={filterControl} value={filters.assetId ?? ''} onChange={(e) => set('assetId', e.target.value)}>
            <option value="">{tl('كل الأسهم')}</option>
            {stocks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.symbol ? ` (${a.symbol})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-36 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('النوع')}
          <select className={filterControl} value={filters.kind ?? ''} onChange={(e) => set('kind', e.target.value)}>
            <option value="">{tl('كل الأنواع')}</option>
            {(Object.keys(CORPORATE_ACTION_LABELS) as CorporateActionKind[]).map((k) => (
              <option key={k} value={k}>
                {CORPORATE_ACTION_LABELS[k]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-32 flex-1 flex-col gap-1 text-xs text-slate-500 sm:flex-none">
          {tl('الحالة')}
          <select className={filterControl} value={filters.group ?? ''} onChange={(e) => set('group', e.target.value)}>
            <option value="">{tl('الكل')}</option>
            {(Object.keys(CORPORATE_ACTION_GROUP_LABELS) as CorporateActionGroup[]).map((g) => (
              <option key={g} value={g}>
                {CORPORATE_ACTION_GROUP_LABELS[g]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {tl('من')}
          <input type="date" className={filterControl} value={filters.from ?? ''} onChange={(e) => set('from', e.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-500">
          {tl('إلى')}
          <input type="date" className={filterControl} value={filters.to ?? ''} onChange={(e) => set('to', e.target.value)} />
        </label>
        <div className="ms-auto">
          <Button size="sm" icon={<Plus className="size-4" />} disabled={!canAdd} onClick={() => setForm({})}>
            {tl('إجراء جديد')}
          </Button>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          compact
          icon={<Layers3 />}
          title={tl('لا توجد إجراءات مؤسسية')}
          description={tl('سجّل الأسهم المجانية والتجزئة وحقوق الاكتتاب والانقسامات كما في إفصاح الشركة. التوزيعات النقدية تظهر هنا من قسم التوزيعات.')}
        />
      ) : (
        <>
          <div className="relative hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <caption className="sr-only">{tl('الإجراءات المؤسسية والتوزيعات')}</caption>
              <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
                <tr>
                  <th scope="col" className="px-3 py-2.5 ps-5 text-start font-medium">
                    {tl('التاريخ')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-start font-medium">
                    {tl('السهم')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-start font-medium">
                    {tl('الإجراء')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-start font-medium">
                    {tl('الأثر')}
                  </th>
                  <th scope="col" className="whitespace-nowrap px-3 py-2.5 text-end font-medium">
                    {tl('أثر نقدي (ج.م)')}
                  </th>
                  <th scope="col" className="px-3 py-2.5 pe-5 text-start font-medium">
                    {tl('الحالة')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((r) => (
                  <tr key={r.key} className="group relative hover:bg-slate-50/80 dark:hover:bg-slate-800/30">
                    <td className="whitespace-nowrap px-3 py-3 ps-5 text-slate-600 dark:text-slate-300">{r.date ? formatShortDate(r.date) : '—'}</td>
                    <td className="px-3 py-3">
                      <p className="flex items-baseline gap-1.5">
                        <span className="max-w-40 truncate font-semibold text-slate-900 dark:text-white">{r.assetName}</span>
                        {r.symbol && (
                          <span className="num text-xs text-slate-500" dir="ltr">
                            {r.symbol}
                          </span>
                        )}
                      </p>
                      {!portfolioId && <p className="max-w-48 truncate text-[11px] text-slate-500">{r.portfolioName}</p>}
                    </td>
                    <td className="px-3 py-3">
                      <RowOpen row={r} onOpen={() => setOpen(r.id)} />
                      <p className="text-[11px] text-slate-500">{r.terms}</p>
                    </td>
                    <td className="px-3 py-3 text-slate-700 dark:text-slate-200">{r.impact}</td>
                    <td className="px-3 py-3 text-end">{r.cashImpact ? <MoneyText value={r.cashImpact} signed className="text-xs" /> : <span className="text-slate-400">—</span>}</td>
                    <td className="px-3 py-3 pe-5">
                      <span className="flex flex-wrap items-center gap-1">
                        <ActionStateBadge state={r.state} />
                        {r.verification && r.verification !== 'unverified' && <BadgeCheck className="size-4 text-emerald-600 dark:text-emerald-400" aria-label={CORPORATE_ACTION_VERIFICATION_LABELS[r.verification]} />}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ul className="divide-y divide-slate-100 md:hidden dark:divide-slate-800" aria-label={tl('الإجراءات المؤسسية')}>
            {visible.map((r) => (
              <li key={r.key} className="flex flex-col gap-1 px-4 py-3">
                <p className="flex items-center justify-between gap-2">
                  <RowOpen row={r} onOpen={() => setOpen(r.id)} />
                  <ActionStateBadge state={r.state} />
                </p>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {r.assetName}
                  {r.symbol ? (
                    <span className="num ms-1.5 text-xs font-normal text-slate-500" dir="ltr">
                      {r.symbol}
                    </span>
                  ) : null}
                </p>
                <p className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-500">
                  <span>{r.terms}</span>
                  <span>{r.date ? formatShortDate(r.date) : ''}</span>
                </p>
                <p className="flex flex-wrap justify-between gap-x-3 text-xs text-slate-700 dark:text-slate-200">
                  <span>{r.impact}</span>
                  {r.cashImpact && <MoneyText value={r.cashImpact} signed />}
                </p>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <nav aria-label={tl('صفحات الإجراءات')} className="flex items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 sm:px-5 dark:border-slate-800">
              <span>
                <span className="num">{current * PAGE + 1}</span>–<span className="num">{Math.min(rows.length, (current + 1) * PAGE)}</span>{' '}{tl('من')}{' '}<span className="num">{rows.length}</span>
              </span>
              <span className="flex gap-1">
                <button type="button" className={buttonClass('secondary', 'sm')} disabled={current === 0} onClick={() => setPage(current - 1)} aria-label={tl('الصفحة السابقة')}>
                  <ChevronRight className="size-4" aria-hidden />
                </button>
                <button type="button" className={buttonClass('secondary', 'sm')} disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label={tl('الصفحة التالية')}>
                  <ChevronLeft className="size-4" aria-hidden />
                </button>
              </span>
            </nav>
          )}
        </>
      )}
      <p className="border-t border-slate-100 px-4 py-3 text-[11px] leading-5 text-slate-500 sm:px-5 dark:border-slate-800">
        {tl('الشروط (النسب والتواريخ ومعالجة الكسور) كما تدخلها من إفصاح الشركة؛ لا نفترض قواعد البورصة أو الضرائب أو شركة السمسرة. الأسهم المجانية والتجزئة لا تُعدّ ربحاً ولا دخلاً، والأسعار المسجلة قبلها لا تتغير — تُعدَّل للتقييم فقط.')}
      </p>

      {open !== null && <ActionDetailModal id={open} onClose={() => setOpen(null)} onEdit={(a) => (setOpen(null), setForm({ editing: a }))} />}
      {form && <ActionFormModal view={v} editing={form.editing} defaultPortfolioId={pid} onClose={() => setForm(null)} onSaved={(id) => (setForm(null), setOpen(id))} />}
    </div>
  );
}

/** The action's name: opens its detail; a cash dividend opens the portfolio's dividends tab. */
function RowOpen({ row, onOpen }: { row: CorporateActionRow; onOpen: () => void }) {
  const label = CORPORATE_ACTION_LABELS[row.kind];
  if (row.kind === 'cash_dividend') {
    return (
      <Link to={`/investments/${row.portfolioId}?tab=dividends`} className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline dark:text-brand-300">
        {label} <ExternalLink className="size-3" aria-hidden />
      </Link>
    );
  }
  return (
    <button type="button" onClick={onOpen} className="font-semibold text-brand-700 hover:underline focus-visible:outline-2 focus-visible:outline-brand-500 dark:text-brand-300">
      {label}
    </button>
  );
}

// ---------------------------------------------------------------- detail

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-sm font-semibold text-slate-900 dark:text-white">{orDash(children)}</dd>
    </div>
  );
}

function BeforeAfter({ title, before, after }: { title: string; before: HoldingSnapshot; after: HoldingSnapshot }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="mb-1 text-start text-xs font-bold text-slate-700 dark:text-slate-200">{title}</caption>
        <thead className="text-xs text-slate-500">
          <tr>
            <th scope="col" className="py-1.5 text-start font-medium" />
            <th scope="col" className="py-1.5 text-end font-medium">
              {tl('قبل')}
            </th>
            <th scope="col" className="w-6" />
            <th scope="col" className="py-1.5 text-end font-medium">
              {tl('بعد')}
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          <tr>
            <th scope="row" className="py-1.5 text-start font-normal text-slate-600 dark:text-slate-300">
              {tl('عدد الأسهم')}
            </th>
            <td className="num [direction:rtl] py-1.5 text-end">{before.quantity}</td>
            <td className="text-center text-slate-400">
              <ArrowLeft className="inline size-3.5" aria-hidden />
            </td>
            <td className="num [direction:rtl] py-1.5 text-end font-bold">{after.quantity}</td>
          </tr>
          <tr>
            <th scope="row" className="py-1.5 text-start font-normal text-slate-600 dark:text-slate-300">
              {tl('التكلفة الإجمالية')}
            </th>
            <td className="py-1.5 text-end">
              <MoneyText value={before.costBasis} />
            </td>
            <td className="text-center text-slate-400">
              <ArrowLeft className="inline size-3.5" aria-hidden />
            </td>
            <td className="py-1.5 text-end font-bold">
              <MoneyText value={after.costBasis} />
            </td>
          </tr>
          <tr>
            <th scope="row" className="py-1.5 text-start font-normal text-slate-600 dark:text-slate-300">
              {tl('متوسط التكلفة للسهم')}
            </th>
            <td className="num [direction:rtl] py-1.5 text-end">{q4(before.averageCost)}</td>
            <td className="text-center text-slate-400">
              <ArrowLeft className="inline size-3.5" aria-hidden />
            </td>
            <td className="num [direction:rtl] py-1.5 text-end font-bold">{q4(after.averageCost)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/** The calculation (preview or applied): before / after, delivered shares, fraction and cash. */
function ImpactView({ kind, impact, action }: { kind: CorporateActionType; impact: CorporateActionPreview | CorporateActionDetail['impact']; action?: CorporateActionRecord | null }) {
  const r = impact.result;
  return (
    <div className="flex flex-col gap-3">
      {impact.entitlementDate && (
        <p className="text-xs text-slate-600 dark:text-slate-300">
          {tl('رصيدك في نهاية {0} (تاريخ الاستحقاق):', [formatShortDate(impact.entitlementDate)])}{' '}<b className="num">{impact.heldAtEntitlement ?? tl('لم يحن بعد')}</b>{' '}{tl('سهم')}
        </p>
      )}
      {kind === 'rights' && impact.rights && (
        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-4 dark:bg-slate-800/50">
          <Field label={tl('الحق المحسوب')}>{tl('{0} سهم', [q4(impact.rights.exact)])}</Field>
          <Field label={tl('يمكنك الاكتتاب في')}>{tl('{0} سهم', [q4(impact.rights.entitled)])}</Field>
          <Field label={tl('كسر غير مستحق')}>{q4(impact.rights.fraction)}</Field>
          <Field label={tl('تكلفة الاكتتاب الكامل')}>
            <MoneyText value={impact.rights.fullCost} />
          </Field>
        </dl>
      )}
      {kind === 'rights' && <p className="text-xs text-slate-500">{tl('الحق لا يضيف أسهماً ولا يخصم نقدية. الأسهم تُضاف فقط عند تسجيل الاكتتاب والدفع (عملية شراء بسعر الاكتتاب).')}</p>}
      {r && (
        <>
          <BeforeAfter title={kind === 'spinoff' ? tl('السهم الأصلي') : tl('السهم')} before={r.before} after={r.after} />
          {r.target && <BeforeAfter title={tl('الأصل الموزَّع{0}', [action?.targetAssetName ? ` — ${action.targetAssetName}` : ''])} before={r.target.before} after={r.target.after} />}
          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-4 dark:bg-slate-800/50">
            <Field label={tl('الأسهم حسب النسبة')}>{q4(r.exactShares)}</Field>
            <Field label={tl('المُسلَّم')}>{q4(r.delivered)}</Field>
            <Field label={tl('كسر غير مُسلَّم')}>{q4(r.fraction)}</Field>
            <Field label={tl('أثر نقدي')}>{r.cashInLieu !== '0.00' ? <MoneyText value={r.cashInLieu} signed /> : tl('لا شيء')}</Field>
            {r.realized !== null && (
              <Field label={tl('ربح/خسارة الكسر')}>
                <MoneyText value={r.realized} signed colored />
              </Field>
            )}
            {kind === 'spinoff' && <Field label={tl('التكلفة المنقولة')}>{r.costMoved ? <MoneyText value={r.costMoved} /> : <span className="text-amber-700 dark:text-amber-300">{tl('معلّقة حتى تؤكدها')}</span>}</Field>}
          </dl>
          {impact.priceFactor && (
            <p className="text-xs text-slate-500">
              {tl('الأسعار المسجلة قبل هذا الإجراء تُضرب في')}{' '}<span className="num">{q4(impact.priceFactor)}</span>{' '}{tl('عند التقييم فقط (لا تتغير السجلات)، حتى لا يظهر ربح أو خسارة وهمية من تغير عدد الأسهم.')}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function ReasonModal({ title, label, busy, onCancel, onConfirm }: { title: string; label: string; busy: boolean; onCancel: () => void; onConfirm: (reason: string) => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  return (
    <Modal
      open
      size="sm"
      onClose={onCancel}
      busy={busy}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={busy}>
            {tl('رجوع')}
          </Button>
          <Button variant="danger" loading={busy} onClick={() => (reason.trim() ? onConfirm(reason.trim()) : setError(tl('اكتب السبب')))}>
            {label}
          </Button>
        </>
      }
    >
      <TextField label={tl('السبب')} required maxLength={300} value={reason} onChange={(e) => (setReason(e.target.value), setError(''))} error={error} hint={tl('يُحفظ مع السجل في سجل التعديلات.')} />
    </Modal>
  );
}

function ExerciseModal({ d, onClose }: { d: CorporateActionDetail; onClose: () => void }) {
  const { actionStep } = useInvestmentMutations();
  const toast = useToast();
  const [requestId] = useState(newRequestId);
  // What is left after sales, expiry and exercises through applications.
  const max = d.rights?.position.remaining ?? d.impact.rights?.entitled ?? '';
  const [form, setForm] = useState({ quantity: max, date: today(), fees: '', taxes: '', fundFromNewCapital: false });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const price = d.action.subscriptionPrice ?? '0';
  const qty = Number(form.quantity);
  // Exact: shares × subscription price (decimal), shown as money.
  const cost = Number.isFinite(qty) && qty > 0 ? formatMoney(Money.fromDecimal(new FinanceDecimal(String(form.quantity).trim()).times(price)).toString()) : '—';
  const submit = async () => {
    const parsed = rightsExerciseSchema.safeParse({ ...form, requestId });
    if (!parsed.success) return setErrors(issuesToFieldErrors(parsed.error.issues));
    try {
      await actionStep.mutateAsync({ id: d.action.id, step: 'exercise', body: parsed.data });
      toast.success(tl('تم تسجيل الاكتتاب كعملية شراء'));
      onClose();
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
      toast.error(err instanceof ApiError ? err.message : tl('تعذر التسجيل'));
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      busy={actionStep.isPending}
      title={tl('تسجيل الاكتتاب والدفع')}
      description={tl('يُسجَّل شراء بسعر الاكتتاب {0} ج.م للسهم ويُخصم من نقدية المحفظة. الحد الأقصى {1} سهم.', [formatPrice(price), q4(max)])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={actionStep.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button loading={actionStep.isPending} onClick={submit}>
            {tl('تسجيل')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField grouped label={tl('عدد الأسهم المكتتب فيها')} required inputMode="decimal" dir="ltr" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} error={errors.quantity} hint={tl('القيمة ≈ {0} ج.م', [cost])} />
          <TextField label={tl('تاريخ الدفع')} required type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} error={errors.date} />
          <MoneyField label={tl('رسوم')} value={form.fees} onChange={(e) => setForm({ ...form, fees: e.target.value })} error={errors.fees} />
          <MoneyField label={tl('ضرائب')} value={form.taxes} onChange={(e) => setForm({ ...form, taxes: e.target.value })} error={errors.taxes} />
        </div>
        <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
          <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={form.fundFromNewCapital} onChange={(e) => setForm({ ...form, fundFromNewCapital: e.target.checked })} />
          <span>
            {tl('مموّل من رأس مال جديد')}
            <span className="block text-xs text-slate-500">{tl('يُسجَّل إيداع رأس مال في المحفظة بنفس التاريخ (بدون أي محفظة نقدية شخصية).')}</span>
          </span>
        </label>
      </div>
    </Modal>
  );
}

function AllocationModal({ d, onClose }: { d: CorporateActionDetail; onClose: () => void }) {
  const { actionStep } = useInvestmentMutations();
  const toast = useToast();
  const [value, setValue] = useState(d.action.allocationPercent ? q4(d.action.allocationPercent) : '');
  const [error, setError] = useState('');
  const save = () =>
    actionStep.mutateAsync({ id: d.action.id, step: 'allocation', body: { allocationPercent: value } }).then(
      () => (toast.success(tl('تم حفظ توزيع التكلفة')), onClose()),
      (err: unknown) => setError(err instanceof ApiError ? err.message : tl('تعذر الحفظ')),
    );
  return (
    <Modal
      open
      size="sm"
      onClose={onClose}
      busy={actionStep.isPending}
      title={tl('توزيع التكلفة على الأصل الموزَّع')}
      description={tl('النسبة من تكلفة السهم الأصلي التي تنتقل إلى الأصل الموزَّع، كما في إفصاح الشركة أو إرشادات جهة موثوقة. لا نفترض نسبة.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={actionStep.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button loading={actionStep.isPending} onClick={save}>
            {tl('حفظ')}
          </Button>
        </>
      }
    >
      <TextField label={tl('النسبة المنقولة (%)')} inputMode="decimal" dir="ltr" value={value} onChange={(e) => (setValue(e.target.value), setError(''))} error={error} hint={tl('بين 0 و100 (حتى 4 منازل).')} />
    </Modal>
  );
}

export function ActionDetailModal({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (a: CorporateActionRecord) => void }) {
  const q = useCorporateAction(id);
  const { actionStep } = useInvestmentMutations();
  const toast = useToast();
  const [sub, setSub] = useState<'cancel' | 'undo' | 'exercise' | 'allocation' | null>(null);
  const run = (step: 'apply' | 'unapply', done: string) =>
    actionStep.mutateAsync({ id, step }).then(
      () => toast.success(done),
      (err: unknown) => toast.error(err instanceof ApiError ? err.message : tl('تعذر التنفيذ')),
    );
  const d = q.data;
  const a = d?.action;
  const footer = a && d && (
    <div className="flex w-full flex-wrap justify-end gap-2">
      {a.status !== 'cancelled' && (
        <Button variant="secondary" onClick={() => onEdit(a)}>
          {tl('تعديل')}
        </Button>
      )}
      {a.actionType !== 'rights' && a.status === 'announced' && (
        <Button loading={actionStep.isPending} onClick={() => run('apply', tl('تم تطبيق الإجراء على الرصيد'))}>
          {tl('تطبيق على الرصيد')}
        </Button>
      )}
      {a.status === 'applied' && (
        <Button variant="secondary" loading={actionStep.isPending} onClick={() => run('unapply', tl('أُلغي التطبيق؛ الإجراء معلن فقط'))}>
          {tl('إلغاء التطبيق')}
        </Button>
      )}
      {a.actionType === 'spinoff' && a.status !== 'cancelled' && (
        <Button variant="secondary" onClick={() => setSub('allocation')}>
          {a.allocationPercent === null ? tl('تأكيد توزيع التكلفة') : tl('تعديل توزيع التكلفة')}
        </Button>
      )}
      {a.actionType === 'rights' && a.status !== 'cancelled' && !a.exerciseTransactionId && d.state !== 'expired' && (!d.rights || Number(d.rights.position.remaining) > 0) && <Button onClick={() => setSub('exercise')}>{tl('تسجيل الاكتتاب')}</Button>}
      {a.exerciseTransactionId && (
        <Button variant="secondary" onClick={() => setSub('undo')}>
          {tl('إلغاء الاكتتاب')}
        </Button>
      )}
      {a.status !== 'cancelled' && !a.exerciseTransactionId && (
        <Button variant="ghost" className="text-rose-600" onClick={() => setSub('cancel')}>
          {tl('إلغاء الإجراء')}
        </Button>
      )}
    </div>
  );

  return (
    <Modal open onClose={onClose} size="lg" title={a ? `${CORPORATE_ACTION_LABELS[a.actionType]} — ${a.assetName}` : tl('الإجراء')} description={a ? a.portfolioName : undefined} footer={footer}>
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.isError || !d || !a ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : tl('تعذر التحميل')} onRetry={() => q.refetch()} />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2">
            <ActionStateBadge state={d.state} />
            <Badge tone={a.verification === 'unverified' ? 'neutral' : 'success'} dot={false}>
              {CORPORATE_ACTION_VERIFICATION_LABELS[a.verification]}
            </Badge>
            {a.source === 'manual' && <span className="text-xs text-slate-500">{tl('إدخال يدوي')}</span>}
          </div>
          {d.rights && (
            <section aria-label={tl('مركز الحقوق')} className="rounded-xl bg-slate-50 p-3 text-xs dark:bg-slate-800/40">
              <p className="mb-1 font-bold text-slate-800 dark:text-slate-100">{tl('مركز الحقوق')}</p>
              <p className="text-slate-600 dark:text-slate-300">
                {tl('الأحقية')}{' '}<span className="num">{d.rights.position.entitled}</span>{' '}{tl('· مكتتب')}{' '}<span className="num">{d.rights.position.exercised}</span>{' '}{tl('· مباع')}{' '}<span className="num">{d.rights.position.sold}</span>{' '}{tl('· منتهٍ{0}', [' '])}
                <span className="num">{d.rights.position.expired}</span>{' '}{tl('· متبقٍ')}{' '}<b className="num">{d.rights.position.remaining}</b>
              </p>
              <Link to="/investments/subscriptions?tab=rights" className="mt-1 inline-block text-brand-700 hover:underline dark:text-brand-300">
                {tl('البيع والانتهاء والاكتتاب بطلب من «الاكتتابات»')}
              </Link>
            </section>
          )}
          <section aria-label={tl('الشروط')}>
            <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{tl('الشروط')}</h3>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Field label={tl('النسبة')}>
                {a.actionType === 'split' ? (
                  <>
                    {tl('كل')}{' '}<span className="num">{a.ratioBase}</span>{' '}{tl('سهم ←')}{' '}<span className="num">{a.ratioNew}</span>
                  </>
                ) : (
                  <>
                    <span className="num">{a.ratioNew}</span>{' '}{tl('لكل')}{' '}<span className="num">{a.ratioBase}</span>
                  </>
                )}
              </Field>
              {a.eligibleQuantity && <Field label={tl('الأسهم المستحقة')}>{q4(a.eligibleQuantity)}</Field>}
              {a.actionType !== 'rights' && <Field label={tl('الكسور')}>{FRACTION_TREATMENT_LABELS[a.fractionTreatment]}</Field>}
              {a.subscriptionPrice && <Field label={tl('سعر الاكتتاب')}>{tl('{0} ج.م', [formatPrice(a.subscriptionPrice)])}</Field>}
              {(a.subscriptionStart || a.subscriptionEnd) && (
                <Field label={tl('فترة الاكتتاب')}>
                  {a.subscriptionStart ? formatShortDate(a.subscriptionStart) : '—'} – {a.subscriptionEnd ? formatShortDate(a.subscriptionEnd) : '—'}
                </Field>
              )}
              {a.targetAssetName && <Field label={tl('الأصل الموزَّع')}>{a.targetAssetName}</Field>}
              {a.actionType === 'spinoff' && <Field label={tl('التكلفة المنقولة')}>{a.allocationPercent ? formatPercent(a.allocationPercent, { maximumFractionDigits: 4 }) : tl('معلّقة')}</Field>}
              {a.announcementDate && <Field label={tl('الإعلان')}>{formatShortDate(a.announcementDate)}</Field>}
              {a.exDate && <Field label={tl('الاستحقاق (Ex-date)')}>{formatShortDate(a.exDate)}</Field>}
              {a.recordDate && <Field label={tl('القيد')}>{formatShortDate(a.recordDate)}</Field>}
              {a.effectiveDate && <Field label={tl('التنفيذ')}>{formatShortDate(a.effectiveDate)}</Field>}
              {a.exercisedQuantity && <Field label={tl('تم الاكتتاب في')}>{tl('{0} سهم', [q4(a.exercisedQuantity)])}</Field>}
            </dl>
            {a.sourceReference && <p className="mt-2 text-xs text-slate-500">{tl('المصدر: {0}', [a.sourceReference])}</p>}
            {a.notes && <p className="mt-1 whitespace-pre-line text-xs text-slate-600 dark:text-slate-300">{a.notes}</p>}
            {a.cancelReason && <p className="mt-1 text-xs text-rose-600 dark:text-rose-400">{tl('سبب الإلغاء: {0}', [a.cancelReason])}</p>}
          </section>
          <section aria-label={tl('الحساب')}>
            <h3 className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">{a.status === 'applied' ? tl('الأثر على الرصيد') : tl('الأثر المتوقع عند التطبيق')}</h3>
            <ImpactView kind={a.actionType} impact={d.impact} action={a} />
          </section>
          <section aria-label={tl('سجل التغييرات')} className="text-xs text-slate-500">
            <h3 className="mb-1 text-sm font-bold text-slate-800 dark:text-slate-100">{tl('السجل')}</h3>
            <ul className="flex flex-col gap-0.5">
              <li>{tl('أُنشئ {0}', [formatTimestamp(a.createdAt)])}</li>
              {a.appliedAt && <li>{tl('طُبِّق {0}', [formatTimestamp(a.appliedAt)])}</li>}
              {a.cancelledAt && <li>{tl('أُلغي {0}', [formatTimestamp(a.cancelledAt)])}</li>}
              {d.history.length > 0 && <li>{tl('{0} تغيير محفوظ في سجل التعديلات، آخرها {1}', [d.history.length, formatTimestamp(d.history[0]!.changedAt)])}</li>}
            </ul>
          </section>
        </div>
      )}
      {sub === 'cancel' && (
        <ReasonModal
          title={tl('إلغاء الإجراء؟')}
          label={tl('إلغاء الإجراء')}
          busy={actionStep.isPending}
          onCancel={() => setSub(null)}
          onConfirm={(reason) =>
            actionStep.mutateAsync({ id, step: 'cancel', body: { reason } }).then(
              () => (setSub(null), toast.success(tl('أُلغي الإجراء؛ لم يعد يؤثر على الرصيد'))),
              (err: unknown) => (setSub(null), toast.error(err instanceof ApiError ? err.message : tl('تعذر الإلغاء'))),
            )
          }
        />
      )}
      {sub === 'undo' && (
        <ReasonModal
          title={tl('إلغاء الاكتتاب؟')}
          label={tl('إلغاء الاكتتاب')}
          busy={actionStep.isPending}
          onCancel={() => setSub(null)}
          onConfirm={(reason) =>
            actionStep.mutateAsync({ id, step: 'undo-exercise', body: { reason } }).then(
              () => (setSub(null), toast.success(tl('عُكست عملية الشراء وعاد الحق متاحاً'))),
              (err: unknown) => (setSub(null), toast.error(err instanceof ApiError ? err.message : tl('تعذر الإلغاء'))),
            )
          }
        />
      )}
      {sub === 'exercise' && d && <ExerciseModal d={d} onClose={() => setSub(null)} />}
      {sub === 'allocation' && d && <AllocationModal d={d} onClose={() => setSub(null)} />}
    </Modal>
  );
}

// ---------------------------------------------------------------- form

const TYPES: CorporateActionType[] = ['bonus', 'split', 'rights', 'spinoff'];

interface FormState {
  actionType: CorporateActionType;
  portfolioId: string;
  assetId: string;
  targetAssetId: string;
  announcementDate: string;
  exDate: string;
  recordDate: string;
  effectiveDate: string;
  ratioNew: string;
  ratioBase: string;
  eligibleQuantity: string;
  fractionTreatment: FractionTreatment;
  cashInLieu: string;
  allocationPercent: string;
  subscriptionPrice: string;
  subscriptionStart: string;
  subscriptionEnd: string;
  sourceReference: string;
  verification: 'unverified' | 'user_verified';
  notes: string;
}

function initialForm(view: CorporateActionsView, editing: CorporateActionRecord | undefined, portfolioId: number | undefined): FormState {
  const e = editing;
  const pid = e?.portfolioId ?? portfolioId ?? view.portfolios.find((p) => !p.archived)?.id;
  return {
    actionType: e?.actionType ?? 'bonus',
    portfolioId: pid ? String(pid) : '',
    assetId: e ? String(e.assetId) : '',
    targetAssetId: e?.targetAssetId ? String(e.targetAssetId) : '',
    announcementDate: e?.announcementDate ?? '',
    exDate: e?.exDate ?? '',
    recordDate: e?.recordDate ?? '',
    effectiveDate: e?.effectiveDate ?? '',
    ratioNew: e?.ratioNew ?? '',
    ratioBase: e?.ratioBase ?? '',
    eligibleQuantity: e?.eligibleQuantity ? q4(e.eligibleQuantity) : '',
    fractionTreatment: e?.fractionTreatment ?? 'round_down',
    cashInLieu: e && e.cashInLieu !== '0.00' ? e.cashInLieu : '',
    allocationPercent: e?.allocationPercent ? q4(e.allocationPercent) : '',
    subscriptionPrice: e?.subscriptionPrice ? q4(e.subscriptionPrice) : '',
    subscriptionStart: e?.subscriptionStart ?? '',
    subscriptionEnd: e?.subscriptionEnd ?? '',
    sourceReference: e?.sourceReference ?? '',
    verification: e?.verification === 'user_verified' ? 'user_verified' : 'unverified',
    notes: e?.notes ?? '',
  };
}

/** The payload for the chosen type (only its fields). */
function payload(f: FormState) {
  const common = {
    actionType: f.actionType,
    assetId: f.assetId ? Number(f.assetId) : undefined,
    announcementDate: f.announcementDate,
    exDate: f.exDate,
    recordDate: f.recordDate,
    sourceReference: f.sourceReference,
    verification: f.verification,
    notes: f.notes,
    ratioNew: f.ratioNew,
    ratioBase: f.ratioBase,
  };
  if (f.actionType === 'split') return { ...common, effectiveDate: f.effectiveDate, fractionTreatment: f.fractionTreatment, cashInLieu: f.cashInLieu };
  if (f.actionType === 'bonus') return { ...common, effectiveDate: f.effectiveDate, eligibleQuantity: f.eligibleQuantity, fractionTreatment: f.fractionTreatment, cashInLieu: f.cashInLieu };
  if (f.actionType === 'rights')
    return {
      ...common,
      effectiveDate: f.effectiveDate,
      eligibleQuantity: f.eligibleQuantity,
      subscriptionPrice: f.subscriptionPrice,
      subscriptionStart: f.subscriptionStart,
      subscriptionEnd: f.subscriptionEnd,
      fractionTreatment: f.fractionTreatment === 'keep' ? 'keep' : 'round_down',
    };
  return {
    ...common,
    effectiveDate: f.effectiveDate,
    targetAssetId: f.targetAssetId ? Number(f.targetAssetId) : undefined,
    eligibleQuantity: f.eligibleQuantity,
    allocationPercent: f.allocationPercent,
    fractionTreatment: f.fractionTreatment,
    cashInLieu: f.cashInLieu,
  };
}

export function ActionFormModal({
  view,
  editing,
  defaultPortfolioId,
  onClose,
  onSaved,
}: {
  view: CorporateActionsView;
  editing?: CorporateActionRecord;
  defaultPortfolioId?: number;
  onClose: () => void;
  onSaved: (id: number) => void;
}) {
  const { createAction, updateAction } = useInvestmentMutations();
  const toast = useToast();
  const [form, setFormState] = useState<FormState>(() => initialForm(view, editing, defaultPortfolioId));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [applyNow, setApplyNow] = useState(true);
  const [requestId] = useState(newRequestId);
  const [preview, setPreview] = useState<{ data: CorporateActionPreview | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: false });
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => (setFormState((f) => ({ ...f, [k]: v })), setErrors((e) => ({ ...e, [k]: '' })));
  const t = form.actionType;
  const stocks = view.assets.filter((a) => String(a.portfolioId) === form.portfolioId);
  const busy = createAction.isPending || updateAction.isPending;
  const parsed = useMemo(() => corporateActionSchema.safeParse(payload(form)), [form]);
  const key = parsed.success ? JSON.stringify(parsed.data) : '';

  // Preview from the server's engine, a moment after the inputs settle.
  useEffect(() => {
    if (!parsed.success) return setPreview({ data: null, error: null, loading: false });
    setPreview((p) => ({ ...p, loading: true }));
    const timer = window.setTimeout(() => {
      previewCorporateAction(parsed.data, editing?.id).then(
        (data) => setPreview({ data, error: null, loading: false }),
        (err: unknown) => setPreview({ data: null, error: err instanceof ApiError ? err.message : tl('تعذر حساب المعاينة'), loading: false }),
      );
    }, 350);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const fillEligible = async () => {
    const date = entitlementDate({ exDate: form.exDate || null, recordDate: form.recordDate || null, effectiveDate: form.effectiveDate || null });
    if (!form.assetId || !date) return setErrors((e) => ({ ...e, eligibleQuantity: tl('اختر السهم وتاريخ الاستحقاق أو القيد أولاً') }));
    try {
      const h = await heldOnDate(Number(form.assetId), date);
      set('eligibleQuantity', trimDecimal(h.quantity)); // an input's value: raw, never grouped
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : tl('تعذر قراءة الرصيد'));
    }
  };

  const submit = async () => {
    const r = corporateActionSchema.safeParse({ ...payload(form), requestId: editing ? undefined : requestId });
    if (!r.success) return setErrors(issuesToFieldErrors(r.error.issues));
    try {
      if (editing) {
        await updateAction.mutateAsync({ id: editing.id, action: r.data });
        toast.success(tl('تم حفظ الإجراء'));
        onSaved(editing.id);
      } else {
        const res = await createAction.mutateAsync({ action: r.data, apply: t !== 'rights' && applyNow });
        toast.success(res.action.state === 'announced' || res.action.state === 'available' ? tl('تم تسجيل الإجراء') : tl('تم تسجيل الإجراء وتطبيقه على الرصيد'));
        onSaved(res.actionId);
      }
    } catch (err) {
      if (err instanceof ApiError && Object.keys(err.fields).length) setErrors(err.fields);
      toast.error(err instanceof ApiError ? err.message : tl('تعذر الحفظ'));
    }
  };

  const future = form.effectiveDate && form.effectiveDate > today();
  const ratioLabels: Record<CorporateActionType, [string, string, string]> = {
    bonus: [tl('أسهم مجانية'), tl('لكل أسهم مستحقة'), tl('مثال: 1 مجاني لكل 5 أسهم')],
    split: [tl('عدد الأسهم بعد'), tl('عدد الأسهم قبل'), tl('تجزئة 1→5: قبل 1، بعد 5 · تجميع 5→1: قبل 5، بعد 1')],
    rights: [tl('أسهم اكتتاب'), tl('لكل أسهم مستحقة'), tl('مثال: سهم اكتتاب لكل 4 أسهم')],
    spinoff: [tl('أسهم موزعة'), tl('لكل أسهم مستحقة'), tl('مثال: سهم من الشركة الجديدة لكل 2')],
  };

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      busy={busy}
      title={editing ? tl('تعديل {0}', [CORPORATE_ACTION_LABELS[editing.actionType]]) : tl('إجراء مؤسسي جديد')}
      description={
        editing?.exerciseTransactionId
          ? tl('تم الاكتتاب بهذه الشروط: يمكن تعديل المصدر والتحقق والملاحظات. لتغيير التواريخ أو النسبة أو السعر ألغِ الاكتتاب أولاً.')
          : editing?.status === 'applied'
            ? tl('الإجراء مُطبَّق: عند الحفظ يُعاد احتسابه بالشروط الجديدة على كامل السجل في خطوة واحدة، ويُرفض التعديل إن تعارض مع عمليات لاحقة (مثل بيع أسهم المنحة).')
            : tl('أدخل الشروط كما في إفصاح الشركة الرسمي. تظهر المعاينة قبل الحفظ.')
      }
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button loading={busy} onClick={submit}>
            {editing ? tl('حفظ') : t !== 'rights' && applyNow && !future ? tl('حفظ وتطبيق') : tl('حفظ')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {!editing && (
          <div>
            <div role="radiogroup" aria-label={tl('نوع الإجراء')} className={cn(segmented, 'w-full flex-wrap')}>
              {TYPES.map((x) => (
                <button key={x} type="button" role="radio" aria-checked={t === x} onClick={() => set('actionType', x)} className={cn(segment(t === x), 'flex-1 justify-center whitespace-nowrap px-3 py-1.5 text-sm')}>
                  {CORPORATE_ACTION_LABELS[x]}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-slate-500">
              {tl('التوزيعات النقدية تُسجَّل من قسم «التوزيعات» في صفحة المحفظة')}
              {form.portfolioId && (
                <>
                  {' '}
                  —{' '}
                  <Link to={`/investments/${form.portfolioId}?tab=dividends`} className="font-semibold text-brand-700 hover:underline dark:text-brand-300">
                    {tl('فتح التوزيعات')}
                  </Link>
                </>
              )}
              .
            </p>
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label={tl('المحفظة')} required disabled={Boolean(editing)} value={form.portfolioId} onChange={(e) => (set('portfolioId', e.target.value), set('assetId', ''), set('targetAssetId', ''))}>
            {view.portfolios
              .filter((p) => !p.archived || String(p.id) === form.portfolioId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </SelectField>
          <SelectField label={t === 'spinoff' ? tl('السهم الأصلي') : tl('السهم')} required disabled={Boolean(editing)} value={form.assetId} onChange={(e) => set('assetId', e.target.value)} error={errors.assetId}>
            <option value="">{tl('اختر السهم')}</option>
            {stocks.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
                {a.symbol ? ` (${a.symbol})` : ''}
              </option>
            ))}
          </SelectField>
          {t === 'spinoff' && (
            <SelectField label={tl('السهم أو الأصل الموزَّع')} required value={form.targetAssetId} onChange={(e) => set('targetAssetId', e.target.value)} error={errors.targetAssetId} hint={tl('أضفه أولاً كسهم في نفس المحفظة إن لم يكن موجوداً.')}>
              <option value="">{tl('اختر')}</option>
              {stocks
                .filter((a) => String(a.id) !== form.assetId)
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </SelectField>
          )}
        </div>

        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-1 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('النسبة')}</legend>
          <TextField label={ratioLabels[t][0]} required inputMode="decimal" dir="ltr" value={form.ratioNew} onChange={(e) => set('ratioNew', e.target.value)} error={errors.ratioNew} />
          <TextField label={ratioLabels[t][1]} required inputMode="decimal" dir="ltr" value={form.ratioBase} onChange={(e) => set('ratioBase', e.target.value)} error={errors.ratioBase} />
          <p className="text-xs text-slate-500 sm:col-span-2">{ratioLabels[t][2]}</p>
        </fieldset>

        <div className="grid gap-3 sm:grid-cols-2">
          <TextField type="date" label={tl('تاريخ الإعلان')} value={form.announcementDate} onChange={(e) => set('announcementDate', e.target.value)} error={errors.announcementDate} />
          <TextField type="date" label={tl('تاريخ الاستحقاق (Ex-date)')} value={form.exDate} onChange={(e) => set('exDate', e.target.value)} error={errors.exDate} />
          <TextField type="date" label={tl('تاريخ القيد')} value={form.recordDate} onChange={(e) => set('recordDate', e.target.value)} error={errors.recordDate} />
          <TextField
            type="date"
            label={t === 'rights' ? tl('تاريخ إدراج الأسهم (اختياري)') : tl('تاريخ التنفيذ')}
            required={t !== 'rights'}
            value={form.effectiveDate}
            onChange={(e) => set('effectiveDate', e.target.value)}
            error={errors.effectiveDate}
            hint={t !== 'rights' ? tl('يتغير الرصيد من هذا التاريخ (قبل عمليات اليوم نفسه).') : undefined}
          />
        </div>

        {t !== 'split' && (
          <div className="flex items-end gap-2">
            <div className="flex-1">
              <TextField grouped label={tl('الأسهم المستحقة')} required inputMode="decimal" dir="ltr" value={form.eligibleQuantity} onChange={(e) => set('eligibleQuantity', e.target.value)} error={errors.eligibleQuantity} hint={tl('رصيدك في نهاية اليوم السابق لتاريخ الاستحقاق (أو تاريخ القيد).')} />
            </div>
            <Button variant="secondary" size="sm" className="mb-6" onClick={fillEligible}>
              {tl('من رصيدي')}
            </Button>
          </div>
        )}

        {t === 'rights' && (
          <div className="grid gap-3 sm:grid-cols-3">
            <TextField money label={tl('سعر الاكتتاب للسهم (ج.م)')} required inputMode="decimal" dir="ltr" value={form.subscriptionPrice} onChange={(e) => set('subscriptionPrice', e.target.value)} error={errors.subscriptionPrice} />
            <TextField type="date" label={tl('بداية الاكتتاب')} value={form.subscriptionStart} onChange={(e) => set('subscriptionStart', e.target.value)} error={errors.subscriptionStart} />
            <TextField type="date" label={tl('نهاية الاكتتاب')} value={form.subscriptionEnd} onChange={(e) => set('subscriptionEnd', e.target.value)} error={errors.subscriptionEnd} />
          </div>
        )}

        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField label={tl('كسور الأسهم')} value={form.fractionTreatment} onChange={(e) => set('fractionTreatment', e.target.value as FractionTreatment)} error={errors.fractionTreatment} hint={tl('حسب شروط الإجراء الفعلية.')}>
            {(t === 'rights' ? (['round_down', 'keep'] as const) : (['round_down', 'cash_in_lieu', 'keep'] as const)).map((x) => (
              <option key={x} value={x}>
                {FRACTION_TREATMENT_LABELS[x]}
              </option>
            ))}
          </SelectField>
          {form.fractionTreatment === 'cash_in_lieu' && t !== 'rights' && <MoneyField label={tl('المبلغ المدفوع عن الكسور')} required value={form.cashInLieu} onChange={(e) => set('cashInLieu', e.target.value)} error={errors.cashInLieu} />}
          {t === 'spinoff' && (
            <TextField
              label={tl('نسبة التكلفة المنقولة (%)')}
              inputMode="decimal"
              dir="ltr"
              value={form.allocationPercent}
              onChange={(e) => set('allocationPercent', e.target.value)}
              error={errors.allocationPercent}
              hint={tl('اتركها فارغة إن لم تُعلن بعد: تبقى التكلفة معلّقة ولا يُحسب ربح أو خسارة غير محققة.')}
            />
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={tl('المصدر (رابط أو رقم الإفصاح)')} maxLength={300} value={form.sourceReference} onChange={(e) => set('sourceReference', e.target.value)} error={errors.sourceReference} />
          <SelectField label={tl('التحقق')} value={form.verification} onChange={(e) => set('verification', e.target.value as FormState['verification'])}>
            <option value="unverified">{CORPORATE_ACTION_VERIFICATION_LABELS.unverified}</option>
            <option value="user_verified">{CORPORATE_ACTION_VERIFICATION_LABELS.user_verified}</option>
          </SelectField>
        </div>
        <TextAreaField label={tl('ملاحظات')} rows={2} maxLength={500} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />

        {!editing && t !== 'rights' && (
          <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
            <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={applyNow && !future} disabled={Boolean(future)} onChange={(e) => setApplyNow(e.target.checked)} />
            <span>
              {tl('تطبيقه على الرصيد الآن')}
              <span className="block text-xs text-slate-500">{future ? tl('تاريخ التنفيذ في المستقبل: يُسجَّل كمعلن وتطبّقه عند تنفيذه.') : tl('بدون ذلك يُسجَّل كمعلن فقط ولا يتغير الرصيد.')}</span>
            </span>
          </label>
        )}

        <section aria-label={tl('المعاينة')} aria-live="polite" className="rounded-xl ring-1 ring-slate-200 dark:ring-slate-700">
          <h3 className="border-b border-slate-100 px-4 py-2 text-sm font-bold text-slate-800 dark:border-slate-800 dark:text-slate-100">{tl('المعاينة قبل الحفظ')}</h3>
          <div className="p-4">
            {!parsed.success ? (
              <p className="text-xs text-slate-500">{tl('أكمل الحقول المطلوبة لتظهر المعاينة.')}</p>
            ) : preview.loading && !preview.data ? (
              <Skeleton className="h-24" />
            ) : preview.error ? (
              <p className="text-xs text-rose-600 dark:text-rose-400">{preview.error}</p>
            ) : preview.data ? (
              <>
                {preview.data.problem && <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">{preview.data.problem}</p>}
                <ImpactView kind={t} impact={preview.data} action={null} />
              </>
            ) : null}
          </div>
        </section>
      </div>
    </Modal>
  );
}
