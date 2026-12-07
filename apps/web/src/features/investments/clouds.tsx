/**
 * Savings clouds: named balances inside a portfolio growing at the annual
 * return the user sets (APY, compounded daily). Every figure here comes from
 * the server (shared engine); the form preview uses the same shared
 * functions. Estimated returns are projections of the user's assumption —
 * labelled as such, never shown as money received.
 */
import { formatPercent } from '@pfm/shared';
import {
  CLOUD_DISPLAY_MODE_LABELS,
  CLOUD_ICONS,
  CLOUD_RETURN_MODE_LABELS,
  CLOUD_TX_LABELS,
  type CloudDisplayMode,
  type CloudIcon,
  type CloudRecord,
  type CloudReturnMode,
  type CloudTransaction,
  type CloudTxType,
  type CloudView,
  Money,
  type InvestmentPortfolioSummary,
  cloudApy,
  cloudCreateSchema,
  cloudProjection,
  cloudRateSchema,
  cloudReverseSchema,
  cloudTransactionSchema,
  cloudUpdateSchema,
  today,
} from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Car,
  Cloud,
  Gift,
  GraduationCap,
  Heart,
  Home,
  type LucideIcon,
  Pencil,
  PiggyBank,
  Plane,
  Plus,
  Shield,
  Star,
  Trash2,
  Archive,
  ArchiveRestore,
  Undo2,
  Coins,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { Badge, MoneyText } from '../../components/ui/Card';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { MoneyField, SelectField, TextAreaField, TextField } from '../../components/ui/Field';
import { segment, segmented } from '../../components/ui/Filters';
import { Modal } from '../../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { useMasterList } from '../settings/hooks';
import { optionLabel, selectableOptions, inCurrency } from '../settings/options';
import { useEntityForm } from '../settings/useEntityForm';
import { useCloud, useClouds, useInvestmentMutations, useInvestments } from './hooks';
import { Kpi, PerformanceChart } from './ui';
import { newRequestId } from '../../lib/request-id';
import { t as tl } from '@pfm/shared';
import { isCardWallet } from '@pfm/shared';

export const CLOUD_ICON: Readonly<Record<CloudIcon, LucideIcon>> = {
  cloud: Cloud,
  piggy: PiggyBank,
  home: Home,
  car: Car,
  plane: Plane,
  graduation: GraduationCap,
  heart: Heart,
  gift: Gift,
  shield: Shield,
  star: Star,
};
const ICON_LABELS: Readonly<Record<CloudIcon, string>> = {
  cloud: tl('سحابة'),
  piggy: tl('حصالة'),
  home: tl('منزل'),
  car: tl('سيارة'),
  plane: tl('سفر'),
  graduation: tl('تعليم'),
  heart: tl('صحة'),
  gift: tl('هدية'),
  shield: tl('طوارئ'),
  star: tl('حلم'),
};

const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';
const pct = (v: string) => formatPercent(v, { maximumFractionDigits: 4 });
const failText = (err: unknown) => (err instanceof ApiError ? err.message : tl('تعذر التنفيذ'));
const SIMULATED_NOTE = tl('تقدير حسب النسبة السنوية التي أدخلتها — ليس مالاً مستلماً ولا ربحاً مضموناً.');

export function CloudIconBadge({ icon, className }: { icon: CloudIcon; className?: string }) {
  const Icon = CLOUD_ICON[icon] ?? Cloud;
  return (
    <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-inset ring-sky-100 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/20', className)} aria-hidden>
      <Icon className="size-5" />
    </span>
  );
}

// ---------------------------------------------------------------- panel

type Dialog = { type: 'new' } | { type: 'edit'; cloud: CloudRecord } | { type: 'move'; view: CloudView; txType: CloudTxType } | { type: 'detail'; id: number };

/** All clouds (or one portfolio's): totals, then one card per cloud. */
export function CloudsPanel({ portfolioId, embedded = false }: { portfolioId?: number; embedded?: boolean }) {
  const q = useClouds(portfolioId);
  const overview = useInvestments();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const close = () => setDialog(null);
  const portfolios = (overview.data?.portfolios ?? []).filter((p) => p.portfolio.status === 'active' || p.portfolio.id === portfolioId);
  const canCreate = portfolioId ? portfolios.some((p) => p.portfolio.id === portfolioId && p.portfolio.status === 'active') : portfolios.some((p) => p.portfolio.status === 'active');

  if (q.isPending) {
    return (
      <div className={cn('flex flex-col gap-4', embedded && 'p-4 sm:p-5')} aria-busy="true" aria-label={tl('جارٍ تحميل السحابات')}>
        <Skeleton className="h-24 rounded-2xl" />
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-52 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }
  if (q.isError) return <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />;
  const data = q.data;
  const t = data.totals;
  const list = data.clouds.filter((v) => showArchived || v.cloud.status === 'active');
  const archived = data.clouds.filter((v) => v.cloud.status === 'archived').length;
  const anySimulated = data.clouds.some((v) => v.cloud.returnMode === 'simulated');
  const anyRecorded = data.clouds.some((v) => v.cloud.returnMode === 'recorded');

  return (
    <div className={cn('flex flex-col gap-4', embedded && 'p-4 sm:p-5')}>
      <section aria-labelledby="clouds-title" className={cn(!embedded && panel, !embedded && 'p-4 sm:p-6')}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="clouds-title" className="text-base font-bold text-slate-900 dark:text-white">
              {tl('سحابات الادخار')}
            </h2>
            <p className="text-xs leading-5 text-slate-500">{tl('أرصدة باسمك داخل المحفظة تنمو بنسبة سنوية تحددها أنت (عائد سنوي فعلي، مركّب يومياً). منفصلة عن قيمة الأسهم.')}</p>
          </div>
          {canCreate && (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ type: 'new' })}>
              {tl('سحابة جديدة')}
            </Button>
          )}
        </div>
        {data.clouds.length > 0 && (
          <>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <Kpi label={tl('الرصيد الحالي')} emphasis hint={tl('{0} سحابة نشطة', [t.count])}>
                <MoneyText value={t.balance} />
              </Kpi>
              <Kpi label={tl('صافي الإيداعات')} hint={tl('أُودع {0}', [formatMoney(t.deposited)])}>
                <MoneyText value={t.netContributions} />
              </Kpi>
              {anySimulated && (
                <Kpi label={tl('العائد التقديري المتراكم')} hint={tl('محاكاة — ليس مالاً مستلماً')}>
                  <MoneyText value={t.simulatedAccrued} />
                </Kpi>
              )}
              {anyRecorded && (
                <Kpi label={tl('العوائد الفعلية المسجلة')} hint={tl('ما سجّلته كمستلم فعلياً')}>
                  <MoneyText value={t.recordedReturns} />
                </Kpi>
              )}
              <Kpi label={tl('ربح يومي تقديري')} hint={tl('هذا الشهر تقديراً: {0}', [formatMoney(t.month)])}>
                <MoneyText value={t.daily} />
              </Kpi>
            </div>
            <p className="mt-2 text-xs leading-5 text-slate-500">{tl('{0} لا تُحتسب السحابات في قيمة الأسهم أو عائدها.', [SIMULATED_NOTE])}</p>
          </>
        )}
      </section>

      {data.clouds.length === 0 ? (
        <div className={cn(!embedded && panel)}>
          <EmptyState
            icon={<Cloud />}
            title={tl('لا توجد سحابات بعد')}
            description={canCreate ? tl('أنشئ سحابة باسم هدفك ونسبة العائد السنوي التي تتوقعها، وتابع العائد التقديري يومياً وشهرياً.') : tl('أنشئ محفظة استثمارية نشطة أولاً.')}
            action={
              canCreate ? (
                <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setDialog({ type: 'new' })}>
                  {tl('سحابة جديدة')}
                </Button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          {archived > 0 && (
            <label className="flex items-center gap-2 self-start text-sm text-slate-600 dark:text-slate-300">
              <input type="checkbox" className="size-4 accent-brand-600" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
              {tl('عرض المؤرشفة ({0})', [archived])}
            </label>
          )}
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" aria-label={tl('السحابات')}>
            {list.map((v) => (
              <li key={v.cloud.id} className="min-w-0">
                <CloudCard view={v} showPortfolio={!portfolioId} onOpen={() => setDialog({ type: 'detail', id: v.cloud.id })} onMove={(txType) => setDialog({ type: 'move', view: v, txType })} />
              </li>
            ))}
          </ul>
        </>
      )}

      {dialog?.type === 'new' && <CloudFormModal portfolios={portfolios} defaultPortfolioId={portfolioId} onClose={close} onSaved={(id) => setDialog({ type: 'detail', id })} />}
      {dialog?.type === 'edit' && <CloudFormModal cloud={dialog.cloud} portfolios={portfolios} onClose={close} onSaved={(id) => setDialog({ type: 'detail', id })} />}
      {dialog?.type === 'move' && <CloudMoveModal view={dialog.view} type={dialog.txType} onClose={close} />}
      {dialog?.type === 'detail' && (
        <CloudDetailModal id={dialog.id} onClose={close} onEdit={(cloud) => setDialog({ type: 'edit', cloud })} onMove={(view, txType) => setDialog({ type: 'move', view, txType })} />
      )}
    </div>
  );
}

function CloudCard({ view, showPortfolio, onOpen, onMove }: { view: CloudView; showPortfolio: boolean; onOpen: () => void; onMove: (t: CloudTxType) => void }) {
  const { cloud: c, replay: r, projection: p } = view;
  const active = c.status === 'active' && c.portfolioStatus === 'active';
  const monthly = c.displayMode === 'monthly';
  const goal = view.goalPercent ? Math.min(100, Number(view.goalPercent)) : null;
  return (
    <article className={cn(panel, 'flex h-full flex-col gap-3 p-4')} aria-label={c.name}>
      <div className="flex items-start gap-3">
        <CloudIconBadge icon={c.icon} />
        <div className="min-w-0 flex-1">
          <button type="button" onClick={onOpen} className="block max-w-full truncate text-start font-bold text-slate-900 hover:underline focus-visible:underline focus-visible:outline-none dark:text-white">
            {c.name}
          </button>
          <p className="truncate text-xs text-slate-500">{showPortfolio ? c.portfolioName : c.description || CLOUD_DISPLAY_MODE_LABELS[c.displayMode]}</p>
        </div>
        <div className="flex flex-col items-end gap-1">
          <Badge tone="brand" dot={false}>
            <span className="num">{pct(r.currentApy)}</span>{' '}{tl('سنوياً')}
          </Badge>
          {c.status === 'archived' && <Badge tone="neutral">{tl('مؤرشفة')}</Badge>}
        </div>
      </div>
      <div>
        <p className="text-xs text-slate-500">{tl('الرصيد')}{c.returnMode === 'simulated' ? tl(' (شامل العائد التقديري)') : ''}</p>
        <p className="text-2xl font-bold text-slate-900 dark:text-white">
          <MoneyText value={r.balance} />
        </p>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-sm">
        {monthly ? (
          <>
            <div>
              <dt className="text-xs text-slate-500">{tl('نهاية الشهر (تقديري)')}</dt>
              <dd className="font-semibold">
                <MoneyText value={p.endOfMonthBalance} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{tl('يومياً (تقديري)')}</dt>
              <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                +<MoneyText value={p.daily} />
              </dd>
            </div>
          </>
        ) : (
          <>
            <div>
              <dt className="text-xs text-slate-500">{tl('يومياً (تقديري)')}</dt>
              <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                +<MoneyText value={p.daily} />
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{tl('شهرياً (تقديري)')}</dt>
              <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                +<MoneyText value={p.month} />
              </dd>
            </div>
          </>
        )}
      </dl>
      {goal !== null && c.goalAmount && (
        <div>
          <div className="mb-1 flex justify-between text-xs text-slate-500">
            <span>{tl('الهدف {0}', [formatMoney(c.goalAmount)])}</span>
            <span className="num">{view.goalPercent}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800" role="progressbar" aria-label={tl('التقدم نحو هدف {0}', [c.name])} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(goal)}>
            <div className="h-full rounded-full bg-sky-500" style={{ width: `${goal}%` }} />
          </div>
        </div>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {active && (
          <>
            <Button size="sm" variant="secondary" icon={<ArrowDownToLine className="size-4" />} onClick={() => onMove('deposit')} aria-label={tl('إيداع في {0}', [c.name])}>
              {tl('إيداع')}
            </Button>
            <Button size="sm" variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => onMove('withdrawal')} disabled={Money.of(r.balance).isZero()} aria-label={tl('سحب من {0}', [c.name])}>
              {tl('سحب')}
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={onOpen} aria-label={tl('تفاصيل {0}', [c.name])}>
          {tl('التفاصيل')}
        </Button>
      </div>
    </article>
  );
}

// ---------------------------------------------------------------- create / edit

export function CloudFormModal({
  cloud,
  portfolios,
  defaultPortfolioId,
  onClose,
  onSaved,
}: {
  cloud?: CloudRecord;
  portfolios: InvestmentPortfolioSummary[];
  defaultPortfolioId?: number;
  onClose: () => void;
  onSaved?: (id: number) => void;
}) {
  const { createCloud, updateCloud } = useInvestmentMutations();
  const requestId = useRef(newRequestId());
  // After a successful save: open the saved cloud (instead of only closing the form).
  const saved = useRef<number | null>(null);
  const done = () => (saved.current !== null && onSaved ? onSaved(saved.current) : onClose());
  const activePortfolios = portfolios.filter((p) => p.portfolio.status === 'active');
  const { form, set, errors, submit } = useEntityForm({
    portfolioId: String(cloud?.portfolioId ?? defaultPortfolioId ?? activePortfolios[0]?.portfolio.id ?? ''),
    name: cloud?.name ?? '',
    description: cloud?.description ?? '',
    icon: (cloud?.icon ?? 'cloud') as CloudIcon,
    apy: '',
    startDate: today(),
    startingBalance: '',
    source: 'cash' as CloudSource,
    displayMode: (cloud?.displayMode ?? 'daily') as CloudDisplayMode,
    returnMode: (cloud?.returnMode ?? 'simulated') as CloudReturnMode,
    goalAmount: cloud?.goalAmount ?? '',
    monthlyTarget: cloud?.monthlyTarget ?? '',
    plannedWithdrawalDate: cloud?.plannedWithdrawalDate ?? '',
  });
  const busy = createCloud.isPending || updateCloud.isPending;
  const settings = (f: typeof form) => ({
    name: f.name,
    description: f.description,
    icon: f.icon,
    displayMode: f.displayMode,
    returnMode: f.returnMode,
    goalAmount: f.goalAmount,
    monthlyTarget: f.displayMode === 'monthly' ? f.monthlyTarget : null,
    plannedWithdrawalDate: f.displayMode === 'monthly' ? f.plannedWithdrawalDate || null : null,
  });
  const onSubmit = cloud
    ? submit(
        cloudUpdateSchema,
        (data) =>
          updateCloud.mutateAsync({ id: cloud.id, body: data }).then((d) => {
            saved.current = d.cloud.id;
          }),
        tl('تم حفظ السحابة'),
        done,
        settings,
      )
    : submit(
        cloudCreateSchema,
        (data) =>
          createCloud.mutateAsync(data).then((d) => {
            saved.current = d.cloudId;
          }),
        tl('تم إنشاء السحابة'),
        done,
        (f) => ({ ...settings(f), portfolioId: Number(f.portfolioId) || undefined, apy: f.apy, startDate: f.startDate, startingBalance: f.startingBalance, ...(f.startingBalance ? cloudSourceFields(f.source) : { fromPortfolioCash: false, walletId: null }), requestId: requestId.current }),
      );

  // Live preview with the shared engine (the server computes the saved figures the same way).
  const apyOk = cloudApy.safeParse(form.apy).success;
  const amountOk = /^\d{1,12}(\.\d{1,2})?$/.test(form.startingBalance) && Number(form.startingBalance) > 0;
  const preview = !cloud && apyOk ? cloudProjection(amountOk ? form.startingBalance : '0', form.apy, today()) : null;

  return (
    <Modal
      open
      onClose={onClose}
      busy={busy}
      size="lg"
      title={cloud ? tl('تعديل {0}', [cloud.name]) : tl('سحابة ادخار جديدة')}
      description={cloud ? tl('تغيير النسبة السنوية من تفاصيل السحابة («تغيير النسبة»): تسري من اليوم ولا تغيّر العائد السابق.') : tl('أدخل الاسم والمبلغ والنسبة السنوية التي تتوقعها؛ تظهر المعاينة فوراً.')}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={busy}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="cloud-form" loading={busy}>
            {cloud ? tl('حفظ') : tl('إنشاء السحابة')}
          </Button>
        </>
      }
    >
      <form id="cloud-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        {!cloud && (
          <SelectField label={tl('المحفظة')} required value={form.portfolioId} onChange={(e) => set('portfolioId', e.target.value)} error={errors.portfolioId}>
            {activePortfolios.map((p) => (
              <option key={p.portfolio.id} value={p.portfolio.id}>
                {p.portfolio.name}
              </option>
            ))}
          </SelectField>
        )}
        <TextField label={tl('اسم السحابة')} required maxLength={60} value={form.name} onChange={(e) => set('name', e.target.value)} error={errors.name} placeholder={tl('مثال: صندوق الطوارئ')} />
        <fieldset>
          <legend className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('الأيقونة')}</legend>
          <div role="radiogroup" aria-label={tl('الأيقونة')} className="flex flex-wrap gap-1.5">
            {CLOUD_ICONS.map((icon) => {
              const Icon = CLOUD_ICON[icon];
              return (
                <button
                  key={icon}
                  type="button"
                  role="radio"
                  aria-checked={form.icon === icon}
                  aria-label={ICON_LABELS[icon]}
                  title={ICON_LABELS[icon]}
                  onClick={() => set('icon', icon)}
                  className={cn(
                    'grid size-10 place-items-center rounded-xl ring-1 ring-inset transition-colors',
                    form.icon === icon ? 'bg-sky-50 text-sky-700 ring-sky-400 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-400/60' : 'text-slate-500 ring-slate-200 hover:bg-slate-50 dark:ring-slate-700 dark:hover:bg-slate-800',
                  )}
                >
                  <Icon className="size-5" aria-hidden />
                </button>
              );
            })}
          </div>
        </fieldset>
        {!cloud && (
          <div className="grid gap-3 sm:grid-cols-3">
            <MoneyField label={tl('الرصيد الابتدائي')} value={form.startingBalance} onChange={(e) => set('startingBalance', e.target.value)} error={errors.startingBalance} />
            <TextField label={tl('العائد السنوي الفعلي (%)')} required inputMode="decimal" dir="ltr" value={form.apy} onChange={(e) => set('apy', e.target.value)} error={errors.apy} hint={tl('من 0 إلى 100 — نسبتك أنت')} />
            <TextField label={tl('تاريخ البداية')} type="date" required max={today()} value={form.startDate} onChange={(e) => set('startDate', e.target.value)} error={errors.startDate} />
          </div>
        )}
        {preview && (
          <section aria-label={tl('المعاينة')} className="rounded-xl bg-sky-50/70 p-3 ring-1 ring-inset ring-sky-100 dark:bg-sky-500/10 dark:ring-sky-500/20">
            <p className="mb-2 text-xs font-semibold text-sky-800 dark:text-sky-200">
              {tl('معاينة تقديرية — نسبة يومية فعلية')}{' '}<span className="num">{pct(preview.dailyRatePercent)}</span>
            </p>
            <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              {(
                [
                  [tl('يومياً'), preview.daily],
                  [tl('30 يوماً'), preview.thirtyDay],
                  [tl('هذا الشهر ({0} يوماً)', [preview.monthDays]), preview.month],
                  [tl('سنة'), preview.year],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-slate-500">{label}</dt>
                  <dd className="font-semibold text-emerald-700 dark:text-emerald-400">
                    +<MoneyText value={value} />
                  </dd>
                </div>
              ))}
            </dl>
            {!amountOk && <p className="mt-1.5 text-xs text-slate-500">{tl('أدخل الرصيد الابتدائي لرؤية المبالغ.')}</p>}
            <p className="mt-1.5 text-[11px] leading-4 text-slate-500">{SIMULATED_NOTE}</p>
          </section>
        )}
        {!cloud && form.startingBalance && (
          <CloudSourceField
            direction="deposit"
            value={form.source}
            onChange={(v) => set('source', v)}
            cash={portfolios.find((p) => String(p.portfolio.id) === form.portfolioId)?.account.cash ?? null}
            amount={form.startingBalance}
            error={errors.walletId || errors.fromPortfolioCash}
          />
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium text-slate-700 dark:text-slate-200">{tl('طريقة العرض')}</p>
          <div role="radiogroup" aria-label={tl('طريقة العرض')} className={cn(segmented, 'w-max')}>
            {(['daily', 'monthly'] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={form.displayMode === m} onClick={() => set('displayMode', m)} className={cn(segment(form.displayMode === m), 'px-3 py-1.5')}>
                {CLOUD_DISPLAY_MODE_LABELS[m]}
              </button>
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">{tl('يغيّر طريقة العرض فقط؛ النسبة والعائد لا يتغيران.')}</p>
        </div>
        {form.displayMode === 'monthly' && (
          <div className="grid gap-3 sm:grid-cols-2">
            <MoneyField label={tl('هدف شهري (اختياري)')} value={form.monthlyTarget} onChange={(e) => set('monthlyTarget', e.target.value)} error={errors.monthlyTarget} />
            <TextField label={tl('تاريخ سحب مخطط (اختياري)')} type="date" value={form.plannedWithdrawalDate} onChange={(e) => set('plannedWithdrawalDate', e.target.value)} error={errors.plannedWithdrawalDate} />
          </div>
        )}
        <SelectField label={tl('حساب العائد')} value={form.returnMode} onChange={(e) => set('returnMode', e.target.value as CloudReturnMode)} error={errors.returnMode} hint={tl('«تقديري»: يضيف التطبيق العائد المتوقع للرصيد. «فعلي»: تسجّل ما يُضاف لك فعلاً، والتقدير للعرض فقط.')}>
          {(['simulated', 'recorded'] as const).map((m) => (
            <option key={m} value={m}>
              {CLOUD_RETURN_MODE_LABELS[m]}
            </option>
          ))}
        </SelectField>
        <MoneyField label={tl('هدف الادخار (اختياري)')} value={form.goalAmount} onChange={(e) => set('goalAmount', e.target.value)} error={errors.goalAmount} />
        <TextAreaField label={tl('وصف (اختياري)')} rows={2} maxLength={300} value={form.description} onChange={(e) => set('description', e.target.value)} error={errors.description} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- where the money comes from / goes

/** 'cash' = the portfolio's cash (the investment wallet), 'outside' = a record only, or a personal wallet's id (chosen per transaction). */
type CloudSource = string;

/** The request fields of a source choice (one source only, as the server requires). */
export function cloudSourceFields(source: CloudSource): { fromPortfolioCash: boolean; walletId: number | null } {
  return { fromPortfolioCash: source === 'cash', walletId: /^\d+$/.test(source) ? Number(source) : null };
}

/**
 * Where a deposit comes from / a withdrawal goes. The portfolio's cash comes
 * first: like an investment wallet, the money moves between cash and the
 * cloud — counted once, and refused by the server if the cash is not there.
 */
function CloudSourceField({
  direction,
  value,
  onChange,
  cash,
  amount,
  error,
}: {
  direction: 'deposit' | 'withdrawal';
  value: CloudSource;
  onChange: (v: CloudSource) => void;
  /** The portfolio's cash now (null while loading). */
  cash: string | null;
  amount: string;
  error?: string | undefined;
}) {
  const wallets = useMasterList('wallets');
  const amountOk = /^\d{1,12}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0;
  const wallet = wallets.data?.find((w) => String(w.id) === value);
  const deposit = direction === 'deposit';
  const after = cash !== null && amountOk ? (deposit ? Money.of(cash).minus(amount) : Money.of(cash).plus(amount)) : null;
  return (
    <div className="flex flex-col gap-2">
      <SelectField label={deposit ? tl('من أين يأتي المبلغ؟') : tl('إلى أين يذهب المبلغ؟')} value={value} onChange={(e) => onChange(e.target.value)} error={error}>
        <option value="cash">
          {deposit ? tl('من') : tl('إلى')}{' '}{tl('نقدية المحفظة الاستثمارية')}{cash !== null ? tl(' — {0} متاحة', [formatMoney(cash)]) : ''}
        </option>
        {selectableOptions(inCurrency(wallets.data))
            .filter((w) => !isCardWallet(w))
            .map((o) => (
              <option key={o.id} value={o.id}>
                {deposit ? tl('من') : tl('إلى')}{' '}{tl('محفظة شخصية: {0} — {1}', [optionLabel(o), formatMoney(o.balance.balance)])}
              </option>
            ))}
        <option value="outside">{deposit ? tl('من خارج التطبيق (تسجيل فقط — رأس مال جديد)') : tl('إلى خارج التطبيق (تسجيل فقط)')}</option>
      </SelectField>
      {value === 'cash' && after && (
        <p className={cn('rounded-xl px-3 py-2 text-sm', after.isNegative() ? 'bg-rose-50 text-rose-800 dark:bg-rose-500/10 dark:text-rose-200' : 'bg-sky-50 text-sky-900 dark:bg-sky-500/10 dark:text-sky-100')} role="status">
          {after.isNegative()
            ? tl('النقدية المتاحة {0} لا تكفي لهذا المبلغ. بِع أسهماً أو اسحب من سحابة أو أضف رأس مال أولاً.', [formatMoney(cash!)])
            : tl('نقدية المحفظة: {0} ← {1}. المبلغ ينتقل بين النقدية والسحابة ولا يُحسب مرتين.', [formatMoney(cash!), formatMoney(after)])}
        </p>
      )}
      {wallet && amountOk && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
          {deposit ? tl('سيُخصم') : tl('سيُضاف')} {formatMoney(amount)} {deposit ? tl('من') : tl('إلى')} «{wallet.name}»: {formatMoney(wallet.balance.balance)} ←{' '}
          {formatMoney(deposit ? Money.of(wallet.balance.balance).minus(amount) : Money.of(wallet.balance.balance).plus(amount))}
        </p>
      )}
      {value === 'outside' && (
        <p className="text-xs leading-5 text-slate-500">
          {deposit ? tl('لا تتحرك نقدية المحفظة ولا أي محفظة شخصية؛ يُحسب المبلغ رأس مال جديداً دخل الحساب.') : tl('لا تتحرك نقدية المحفظة ولا أي محفظة شخصية؛ يُحسب المبلغ خارجاً من الحساب.')}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- deposit / withdraw / return

export function CloudMoveModal({ view, type, onClose }: { view: CloudView; type: CloudTxType; onClose: () => void }) {
  const { cloudMove } = useInvestmentMutations();
  const overview = useInvestments();
  const requestId = useRef(newRequestId());
  const c = view.cloud;
  const cash = overview.data?.portfolios.find((p) => p.portfolio.id === c.portfolioId)?.account.cash ?? null;
  const { form, set, errors, submit } = useEntityForm({ type, amount: '', date: today(), source: 'cash' as CloudSource, notes: '' });
  const t = form.type;
  const types: CloudTxType[] = c.returnMode === 'recorded' ? ['deposit', 'withdrawal', 'return'] : ['deposit', 'withdrawal'];
  const onSubmit = submit(cloudTransactionSchema, (data) => cloudMove.mutateAsync({ id: c.id, body: data }), tl('تم تسجيل {0}', [CLOUD_TX_LABELS[t]]), onClose, (f) => ({
    type: f.type,
    amount: f.amount,
    date: f.date,
    ...(f.type === 'return' ? { fromPortfolioCash: false, walletId: null } : cloudSourceFields(f.source)),
    notes: f.notes,
    requestId: requestId.current,
  }));
  const amountOk = /^\d{1,12}(\.\d{1,2})?$/.test(form.amount) && Number(form.amount) > 0;
  const over = t === 'withdrawal' && amountOk && form.date === today() && Money.of(form.amount).gt(view.replay.balance);
  return (
    <Modal
      open
      onClose={onClose}
      busy={cloudMove.isPending}
      title={`${CLOUD_TX_LABELS[t]} — ${c.name}`}
      description={tl('الرصيد الحالي {0}{1}.', [formatMoney(view.replay.balance), c.returnMode === 'simulated' ? tl(' (شامل العائد التقديري)') : ''])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={cloudMove.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="cloud-move-form" loading={cloudMove.isPending}>
            {tl('تسجيل')}
          </Button>
        </>
      }
    >
      <form id="cloud-move-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
        <div role="radiogroup" aria-label={tl('نوع العملية')} className={cn(segmented, 'w-max max-w-full flex-wrap')}>
          {types.map((x) => (
            <button key={x} type="button" role="radio" aria-checked={t === x} onClick={() => set('type', x)} className={cn(segment(t === x), 'px-3 py-1.5')}>
              {CLOUD_TX_LABELS[x]}
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <MoneyField label={tl('المبلغ')} required value={form.amount} onChange={(e) => set('amount', e.target.value)} error={errors.amount || (over ? tl('الرصيد {0} فقط', [formatMoney(view.replay.balance)]) : undefined)} />
          <TextField label={tl('التاريخ')} type="date" required min={c.startDate} max={today()} value={form.date} onChange={(e) => set('date', e.target.value)} error={errors.date} />
        </div>
        {t !== 'return' && (
          <CloudSourceField direction={t} value={form.source} onChange={(v) => set('source', v)} cash={cash} amount={form.amount} error={errors.walletId || errors.fromPortfolioCash} />
        )}
        {t === 'return' && <p className="text-xs leading-5 text-slate-500">{tl('العائد الذي أُضيف لك فعلاً (من كشف الحساب). عائد واحد لكل يوم؛ يُضاف لرصيد السحابة كربح فعلي.')}</p>}
        <TextField label={tl('ملاحظة (اختياري)')} maxLength={300} value={form.notes} onChange={(e) => set('notes', e.target.value)} error={errors.notes} />
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- detail

function RateForm({ id, current, onDone }: { id: number; current: string; onDone: () => void }) {
  const { cloudRate } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ apy: '', effectiveFrom: today() });
  const onSubmit = submit(cloudRateSchema, (data) => cloudRate.mutateAsync({ id, body: data }), tl('تم تغيير النسبة'), onDone);
  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-3 rounded-xl bg-slate-50 p-3 dark:bg-slate-800/60" aria-label={tl('تغيير النسبة السنوية')}>
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField label={tl('النسبة السنوية الجديدة (%)')} required inputMode="decimal" dir="ltr" value={form.apy} onChange={(e) => set('apy', e.target.value)} error={errors.apy} placeholder={current} />
        <TextField label={tl('تسري من')} type="date" required min={today()} value={form.effectiveFrom} onChange={(e) => set('effectiveFrom', e.target.value)} error={errors.effectiveFrom} />
      </div>
      <p className="text-xs leading-5 text-slate-500">{tl('تسري من اليوم أو بعده فقط؛ الأيام السابقة تبقى بنسبتها ولا يُعاد حساب عائدها.')}</p>
      <div className="flex justify-end gap-2">
        <Button data-cancel size="sm" variant="secondary" onClick={onDone} disabled={cloudRate.isPending}>
          {tl('إلغاء')}
        </Button>
        <Button size="sm" type="submit" loading={cloudRate.isPending}>
          {tl('حفظ النسبة')}
        </Button>
      </div>
    </form>
  );
}

function ReverseModal({ tx, onClose }: { tx: CloudTransaction; onClose: () => void }) {
  const { reverseCloudMove } = useInvestmentMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(cloudReverseSchema, (data) => reverseCloudMove.mutateAsync({ id: tx.id, reason: data.reason }), tl('تم عكس العملية'), onClose);
  return (
    <Modal
      open
      onClose={onClose}
      busy={reverseCloudMove.isPending}
      size="sm"
      title={tl('عكس {0}', [CLOUD_TX_LABELS[tx.type]])}
      description={tl('{0} · {1}. تبقى في السجل مع السبب ولا تُحتسب{2}.', [formatShortDate(tx.date), formatMoney(tx.amount), tx.walletName ? tl('، ويُعاد أثرها على «{0}»', [tx.walletName]) : ''])}
      footer={
        <>
          <Button data-cancel variant="secondary" onClick={onClose} disabled={reverseCloudMove.isPending}>
            {tl('إلغاء')}
          </Button>
          <Button type="submit" form="cloud-reverse-form" variant="danger" loading={reverseCloudMove.isPending}>
            {tl('عكس العملية')}
          </Button>
        </>
      }
    >
      <form id="cloud-reverse-form" noValidate onSubmit={onSubmit}>
        <TextField label={tl('السبب')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />
      </form>
    </Modal>
  );
}

const CLOUD_CHART_LABELS = { value: 'الرصيد', invested: tl('صافي الإيداعات'), aria: tl('نمو رصيد السحابة مقابل صافي الإيداعات'), note: null };

export function CloudDetailModal({ id, onClose, onEdit, onMove }: { id: number; onClose: () => void; onEdit: (c: CloudRecord) => void; onMove: (v: CloudView, t: CloudTxType) => void }) {
  const q = useCloud(id);
  const { cloudStatus, removeCloud } = useInvestmentMutations();
  const toast = useToast();
  const [sub, setSub] = useState<'rate' | 'delete' | { reverse: CloudTransaction } | null>(null);
  const [showReversed, setShowReversed] = useState(false);
  const d = q.data;
  const c = d?.cloud;
  const active = c?.status === 'active' && c.portfolioStatus === 'active';
  const view: CloudView | null = d ? { cloud: d.cloud, replay: d.replay, projection: d.projection, goalPercent: d.goalPercent } : null;

  const footer = c && view && (
    <div className="flex w-full flex-wrap justify-end gap-2">
      {active && (
        <>
          <Button variant="secondary" icon={<ArrowDownToLine className="size-4" />} onClick={() => onMove(view, 'deposit')}>
            {tl('إيداع')}
          </Button>
          <Button variant="secondary" icon={<ArrowUpFromLine className="size-4" />} onClick={() => onMove(view, 'withdrawal')} disabled={Money.of(d.replay.balance).isZero()}>
            {tl('سحب')}
          </Button>
          {c.returnMode === 'recorded' && (
            <Button variant="secondary" icon={<Coins className="size-4" />} onClick={() => onMove(view, 'return')}>
              {tl('تسجيل عائد فعلي')}
            </Button>
          )}
        </>
      )}
      <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(c)}>
        {tl('تعديل')}
      </Button>
      <Button
        variant="ghost"
        icon={c.status === 'active' ? <Archive className="size-4" /> : <ArchiveRestore className="size-4" />}
        loading={cloudStatus.isPending}
        onClick={() =>
          cloudStatus.mutateAsync({ id: c.id, status: c.status === 'active' ? 'archived' : 'active' }).then(
            () => toast.success(c.status === 'active' ? tl('تمت أرشفة السحابة') : tl('أُعيد تفعيل السحابة')),
            (err: unknown) => toast.error(failText(err)),
          )
        }
      >
        {c.status === 'active' ? tl('أرشفة') : tl('إعادة تفعيل')}
      </Button>
      <Button variant="ghost" className="text-rose-600" icon={<Trash2 className="size-4" />} onClick={() => setSub('delete')}>
        {tl('حذف')}
      </Button>
    </div>
  );

  const txs = (d?.transactions ?? []).filter((t) => showReversed || !t.reversedAt);
  const reversedCount = (d?.transactions ?? []).filter((t) => t.reversedAt).length;
  return (
    <Modal open onClose={onClose} size="lg" variant="drawer" title={c ? c.name : tl('السحابة')} description={c ? `${c.portfolioName} · ${CLOUD_DISPLAY_MODE_LABELS[c.displayMode]} · ${CLOUD_RETURN_MODE_LABELS[c.returnMode]}` : undefined} footer={footer}>
      {q.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-24" />
          <Skeleton className="h-56" />
        </div>
      ) : q.isError || !d || !c ? (
        <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} />
      ) : (
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            <Kpi label={tl('الرصيد')} emphasis hint={c.returnMode === 'simulated' ? tl('شامل العائد التقديري') : tl('إيداعات − سحوبات + عوائد مسجلة')}>
              <MoneyText value={d.replay.balance} />
            </Kpi>
            <Kpi label={tl('صافي الإيداعات')} hint={tl('أُودع {0} · سُحب {1}', [formatMoney(d.replay.deposited), formatMoney(d.replay.withdrawn)])}>
              <MoneyText value={d.replay.netContributions} />
            </Kpi>
            {c.returnMode === 'simulated' ? (
              <Kpi label={tl('العائد التقديري المتراكم')} hint={tl('{0} يوم محسوب — محاكاة، ليس مالاً مستلماً', [d.replay.accrualDays])}>
                <MoneyText value={d.replay.simulatedAccrued} />
              </Kpi>
            ) : (
              <Kpi label={tl('العوائد الفعلية المسجلة')} hint={tl('ربح فعلي سجّلته')}>
                <MoneyText value={d.replay.recordedReturns} />
              </Kpi>
            )}
          </div>

          <section aria-labelledby="cloud-rate" className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="cloud-rate" className="text-sm font-bold text-slate-800 dark:text-slate-100">
                {tl('النسبة والتقديرات')}
              </h3>
              {active && sub !== 'rate' && (
                <Button size="sm" variant="ghost" onClick={() => setSub('rate')}>
                  {tl('تغيير النسبة')}
                </Button>
              )}
            </div>
            {sub === 'rate' && <RateForm id={c.id} current={d.replay.currentApy} onDone={() => setSub(null)} />}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-3 dark:bg-slate-800/60">
              {(
                [
                  [tl('العائد السنوي المُدخل'), pct(d.replay.currentApy), null],
                  [tl('النسبة اليومية الفعلية'), pct(d.projection.dailyRatePercent), null],
                  [tl('ربح يومي تقديري'), null, d.projection.daily],
                  [tl('30 يوماً تقديراً'), null, d.projection.thirtyDay],
                  [tl('هذا الشهر ({0} يوماً)', [d.projection.monthDays]), null, d.projection.month],
                  [tl('رصيد نهاية الشهر (بعد {0} يوماً)', [d.projection.daysLeftInMonth]), null, d.projection.endOfMonthBalance],
                ] as const
              ).map(([label, text, money]) => (
                <div key={label} className="min-w-0">
                  <dt className="truncate text-xs text-slate-500">{label}</dt>
                  <dd className="font-semibold">{text ? <span className="num">{text}</span> : <MoneyText value={money!} />}</dd>
                </div>
              ))}
            </dl>
            {c.displayMode === 'monthly' && (c.monthlyTarget || c.plannedWithdrawalDate) && (
              <p className="text-xs text-slate-500">
                {c.monthlyTarget && <>{tl('الهدف الشهري {0}.', [formatMoney(c.monthlyTarget)])}{' '}</>}
                {c.plannedWithdrawalDate && <>{tl('سحب مخطط في {0} (تذكير فقط — لا قيود على السحب).', [formatShortDate(c.plannedWithdrawalDate)])}</>}
              </p>
            )}
            <p className="text-xs leading-5 text-slate-500">
              {tl('{0} التقديرات على الرصيد الحالي دون إيداعات أو سحوبات جديدة.', [SIMULATED_NOTE])}
            </p>
            <ul className="flex flex-wrap gap-1.5 text-xs" aria-label={tl('سجل النسب')}>
              {d.rates.map((r) => (
                <li key={r.id} className="rounded-full bg-slate-100 px-2.5 py-1 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  <span className="num">{pct(r.apy)}</span>{' '}{tl('من {0}', [formatShortDate(r.effectiveFrom)])}
                </li>
              ))}
            </ul>
          </section>

          {d.series.length > 1 && (
            <section aria-labelledby="cloud-growth">
              <h3 id="cloud-growth" className="mb-2 text-sm font-bold text-slate-800 dark:text-slate-100">
                {tl('نمو الرصيد')}
              </h3>
              <PerformanceChart points={d.series.map((p) => ({ date: p.date, value: p.balance, netInvested: p.contributed }))} height={200} labels={CLOUD_CHART_LABELS} />
            </section>
          )}

          <section aria-labelledby="cloud-txs">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
              <h3 id="cloud-txs" className="text-sm font-bold text-slate-800 dark:text-slate-100">
                {tl('العمليات')}
              </h3>
              {reversedCount > 0 && (
                <label className="flex items-center gap-2 text-xs text-slate-500">
                  <input type="checkbox" className="size-4 accent-brand-600" checked={showReversed} onChange={(e) => setShowReversed(e.target.checked)} />
                  {tl('المعكوسة ({0})', [reversedCount])}
                </label>
              )}
            </div>
            {txs.length === 0 ? (
              <EmptyState compact icon={<Cloud />} title={tl('لا توجد عمليات')} />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {txs.map((t) => (
                  <li key={t.id} className={cn('flex items-center gap-3 py-2.5 text-sm', t.reversedAt && 'opacity-60')}>
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-1.5 font-semibold">
                        {CLOUD_TX_LABELS[t.type]}
                        {t.reversedAt && <Badge tone="neutral">{tl('معكوسة')}</Badge>}
                      </p>
                      <p className="truncate text-xs text-slate-500">
                        {formatShortDate(t.date)}
                        {t.walletName ? ` · ${t.type === 'deposit' ? tl('من') : tl('إلى')} ${t.walletName}` : ''}
                        {t.notes ? ` · ${t.notes}` : ''}
                        {t.reversalReason ? tl(' · السبب: {0}', [t.reversalReason]) : ''}
                      </p>
                    </div>
                    <MoneyText value={t.type === 'withdrawal' ? `-${t.amount}` : t.amount} className="font-semibold" />
                    {!t.reversedAt && (
                      <Button size="icon-sm" variant="ghost" aria-label={tl('عكس {0} بتاريخ {1}', [CLOUD_TX_LABELS[t.type], formatShortDate(t.date)])} title={tl('عكس')} onClick={() => setSub({ reverse: t })}>
                        <Undo2 className="size-4" />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {d.history.length > 0 && (
            <p className="text-xs text-slate-500">
              {tl('{0} تغيير محفوظ في سجل التعديلات، آخرها {1}.', [d.history.length, formatTimestamp(d.history[0]!.changedAt)])}
            </p>
          )}
        </div>
      )}
      {sub && typeof sub === 'object' && <ReverseModal tx={sub.reverse} onClose={() => setSub(null)} />}
      <ConfirmDialog
        open={sub === 'delete'}
        title={c ? tl('حذف {0}؟', [c.name]) : ''}
        message={tl('تُحذف السحابة وكل عملياتها ونسبها نهائياً. يُرفض الحذف إن كانت لها إيداعات أو سحوبات مرتبطة بمحافظك — اعكسها أو أرشف السحابة.')}
        confirmLabel={tl('حذف نهائياً')}
        busy={removeCloud.isPending}
        onCancel={() => setSub(null)}
        onConfirm={() =>
          c &&
          removeCloud.mutateAsync(c.id).then(
            () => (toast.success(tl('تم حذف السحابة')), onClose()),
            (err: unknown) => (setSub(null), toast.error(failText(err))),
          )
        }
      />
    </Modal>
  );
}

