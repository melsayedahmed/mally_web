/** Freelance: badges, tags and the figures that stay apart (contract value ≠ collected ≠ outstanding ≠ wallet money). */
import {
  FREELANCE_OBLIGATION_STATUS_LABELS,
  FREELANCE_PAYMENT_STATUS_LABELS,
  FREELANCE_PRIORITY_LABELS,
  FREELANCE_PROJECT_STATUS_LABELS,
  FREELANCE_STAGE_STATUS_LABELS,
  type FreelanceObligationStatus,
  type FreelancePaymentStatus,
  type FreelancePriority,
  type FreelanceProjectStatus,
  type FreelanceStageStatus,
  type FreelanceTagRef,
  type ProjectFigures,
} from '@pfm/shared';
import { Badge, type BadgeTone, MoneyText } from '../../components/ui/Card';
import { t as tl } from '@pfm/shared';

const PROJECT_TONE: Record<FreelanceProjectStatus, BadgeTone> = { lead: 'neutral', quoted: 'info', active: 'brand', on_hold: 'warning', completed: 'success', cancelled: 'neutral' };
const STAGE_TONE: Record<FreelanceStageStatus, BadgeTone> = { todo: 'neutral', in_progress: 'brand', review: 'info', changes_requested: 'warning', done: 'success', cancelled: 'neutral' };
const OBLIGATION_TONE: Record<FreelanceObligationStatus, BadgeTone> = { scheduled: 'neutral', due: 'info', partially_paid: 'warning', paid: 'success', overdue: 'danger', cancelled: 'neutral' };
const PAYMENT_TONE: Record<FreelancePaymentStatus, BadgeTone> = { none: 'neutral', unpaid: 'info', partial: 'warning', paid: 'success', overdue: 'danger' };
const PRIORITY_TONE: Record<FreelancePriority, BadgeTone> = { low: 'neutral', medium: 'info', high: 'warning', urgent: 'danger' };

export const ProjectStatusBadge = ({ status }: { status: FreelanceProjectStatus }) => <Badge tone={PROJECT_TONE[status]}>{FREELANCE_PROJECT_STATUS_LABELS[status]}</Badge>;
export const StageStatusBadge = ({ status }: { status: FreelanceStageStatus }) => <Badge tone={STAGE_TONE[status]}>{FREELANCE_STAGE_STATUS_LABELS[status]}</Badge>;
export const ObligationStatusBadge = ({ status }: { status: FreelanceObligationStatus }) => <Badge tone={OBLIGATION_TONE[status]}>{FREELANCE_OBLIGATION_STATUS_LABELS[status]}</Badge>;
export const PaymentStatusBadge = ({ status }: { status: FreelancePaymentStatus }) => <Badge tone={PAYMENT_TONE[status]}>{FREELANCE_PAYMENT_STATUS_LABELS[status]}</Badge>;
export const PriorityBadge = ({ priority }: { priority: FreelancePriority }) => (
  <Badge tone={PRIORITY_TONE[priority]} dot={false}>
    {tl('أولوية {0}', [FREELANCE_PRIORITY_LABELS[priority]])}
  </Badge>
);

export function TagChips({ tags }: { tags: readonly FreelanceTagRef[] }) {
  if (!tags.length) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {tags.map((t) => (
        <span key={t.id} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          <span className="size-1.5 rounded-full" style={{ backgroundColor: t.color ?? '#64748b' }} aria-hidden />
          {t.name}
        </span>
      ))}
    </span>
  );
}

/** The four amounts of a project, never mixed: agreed, collected (by where it went), still to collect, not yet scheduled. */
export function FiguresGrid({ f }: { f: ProjectFigures }) {
  const cell = 'min-w-0 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/50';
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm lg:grid-cols-4">
      <div className={cell}>
        <dt className="text-xs text-slate-500">{tl('قيمة التعاقد')}</dt>
        <dd className="mt-0.5 font-bold">
          <MoneyText value={f.contractValue} />
        </dd>
        <dd className="text-[11px] text-slate-500">{tl('ليست دخلاً ولا نقدية')}</dd>
      </div>
      <div className={cell}>
        <dt className="text-xs text-slate-500">{tl('المحصّل فعلاً')}</dt>
        <dd className="mt-0.5 font-bold text-emerald-700 dark:text-emerald-400">
          <MoneyText value={f.collected} />
        </dd>
        <dd className="flex flex-wrap gap-x-2 text-[11px] text-slate-500">
          <span>
            {tl('في المحافظ')}{' '}<MoneyText value={f.collectedToWallet} />
          </span>
          <span>
            {tl('بدون محفظة')}{' '}<MoneyText value={f.collectedOffWallet} />
          </span>
        </dd>
      </div>
      <div className={cell}>
        <dt className="text-xs text-slate-500">{tl('المتبقي للتحصيل')}</dt>
        <dd className="mt-0.5 font-bold">
          <MoneyText value={f.outstanding} />
        </dd>
        {Number(f.overdue) > 0 && (
          <dd className="text-[11px] text-rose-600 dark:text-rose-400">
            {tl('منها متأخر')}{' '}<MoneyText value={f.overdue} />
          </dd>
        )}
      </div>
      <div className={cell}>
        <dt className="text-xs text-slate-500">{tl('غير مجدول بعد')}</dt>
        <dd className="mt-0.5 font-bold">
          <MoneyText value={f.unscheduled} />
        </dd>
        <dd className="text-[11px] text-slate-500">{tl('من التعاقد بلا دفعة محددة')}</dd>
      </div>
    </dl>
  );
}

export function ProgressBar({ value, label }: { value: number | null; label: string }) {
  if (value === null) return <span className="text-xs text-slate-400">{tl('بلا مراحل')}</span>;
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value}>
        <span className="block h-full rounded-full bg-brand-500" style={{ width: `${value}%` }} />
      </span>
      <span className="num text-xs text-slate-500">{value}%</span>
    </span>
  );
}
