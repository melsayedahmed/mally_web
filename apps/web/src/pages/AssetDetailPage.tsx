/**
 * /assets/:id — one asset: its payment plan's dashboard, schedule, payments, documents and updates, and
 * its own data (value, details, valuations). The tab is in the URL (?tab=…).
 */
import { ASSET_CATEGORIES, ASSET_STATUS_LABELS, type AssetPlanLine, type AssetPlanPaymentRecord, type AssetStatus, assetSubtypeLabel, t } from '@pfm/shared';
import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, type BadgeTone, MoneyText } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { AssetDataPanel } from '../features/assets/detail';
import { AssetForm, RevalueForm, SellForm } from '../features/assets/forms';
import { useAsset, useAssetMutations, useAssetPlan } from '../features/assets/hooks';
import { DocumentsTab, PayModal, PaymentsTab, PlanOverview, ProgressLine, ScheduleTab, UpdatesTab } from '../features/assets/plan';
import { TimeShareTab } from '../features/assets/timeshare';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';

const TABS = ['overview', 'timeshare', 'schedule', 'payments', 'documents', 'updates', 'details'] as const;
type Tab = (typeof TABS)[number];
const TAB_LABELS: Record<Tab, string> = {
  overview: t('نظرة عامة'),
  timeshare: t('التايم شير والصيانة'),
  schedule: t('جدول السداد'),
  payments: t('المدفوعات'),
  documents: t('المستندات'),
  updates: t('التحديثات'),
  details: t('البيانات والتقييم'),
};
const STATUS_TONE: Record<AssetStatus, BadgeTone> = { owned: 'success', sold: 'info', archived: 'neutral' };

export function AssetDetailPage() {
  const id = Number(useParams().id);
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'overview';
  const setTab = (next: Tab) => setParams((p) => (next === 'overview' ? p.delete('tab') : p.set('tab', next), p), { replace: true });
  const asset = useAsset(id);
  const plan = useAssetPlan(id);
  const { unsell, setStatus } = useAssetMutations();
  const toast = useToast();
  const [form, setForm] = useState<'edit' | 'revalue' | 'sell' | null>(null);
  const [paying, setPaying] = useState<{ line?: AssetPlanLine | null; correcting?: AssetPlanPaymentRecord } | null>(null);
  const run = (p: Promise<unknown>, ok: string) => p.then(() => toast.success(ok), (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ')));

  if (asset.isError) return <ErrorState message={asset.error instanceof ApiError ? asset.error.message : t('تعذر تحميل الأصل')} onRetry={() => asset.refetch()} />;
  if (asset.isPending || !asset.data) return <Skeleton className="h-96 w-full rounded-2xl" />;
  const a = asset.data.asset;
  const editable = a.status !== 'archived';
  const tabs = TABS.filter((k) => k !== 'timeshare' || a.category === 'time_share');

  return (
    <div className="flex flex-col gap-5" data-asset-page>
      <div className="flex flex-col gap-3">
        <Link to="/assets" className="hidden w-fit items-center gap-1 text-sm font-semibold lg:inline-flex text-brand-700 hover:underline dark:text-brand-300">
          <ArrowRight className="size-4 ltr:rotate-180" aria-hidden />
          {t('الأصول والممتلكات')}
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">{a.name}</h1>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-sm text-slate-500">
              {[t(ASSET_CATEGORIES[a.category].label), a.details.customType ? String(a.details.customType) : t(assetSubtypeLabel(a.category, a.subtype))].filter((x, i, all) => all.indexOf(x) === i).join(' · ')}
              <Badge tone={STATUS_TONE[a.status]}>{t(ASSET_STATUS_LABELS[a.status])}</Badge>
              {a.status === 'owned' && !a.includeInNetWorth && <Badge tone="warning">{t('خارج صافي الثروة')}</Badge>}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {a.plan && a.plan.remaining !== '0.00' && (
              <Button size="sm" onClick={() => setPaying({})} data-pay>
                {t('تسجيل سداد')}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={() => setForm('edit')}>
              {t('تعديل')}
            </Button>
            {a.status === 'owned' && (
              <>
                <Button size="sm" variant="secondary" onClick={() => setForm('revalue')} data-revalue>
                  {t('تحديث القيمة')}
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setForm('sell')}>
                  {t('تسجيل البيع')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => run(setStatus.mutateAsync({ id, status: 'archived' }), t('تمت الأرشفة'))}>
                  {t('أرشفة')}
                </Button>
              </>
            )}
            {a.status === 'sold' && (
              <Button size="sm" variant="secondary" onClick={() => run(unsell.mutateAsync(id), t('تم إلغاء البيع'))}>
                {t('إلغاء تسجيل البيع')}
              </Button>
            )}
            {a.status === 'archived' && (
              <Button size="sm" variant="secondary" onClick={() => run(setStatus.mutateAsync({ id, status: 'owned' }), t('تمت الاستعادة'))}>
                {t('استعادة')}
              </Button>
            )}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <p className="text-xs text-slate-500">{t('حصتك من القيمة')}</p>
            <p className="mt-1 text-lg font-extrabold text-slate-900 dark:text-white">
              <MoneyText value={a.attributableValue} />
            </p>
          </div>
          {a.plan && (
            <div className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:col-span-2 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-xs text-slate-500">{t('سداد ثمن الأصل')}</p>
                <p className="text-xs text-slate-500">
                  {t('مدفوع')} <MoneyText value={a.plan.paid} className="font-semibold text-slate-800 dark:text-slate-100" /> · {t('متبقٍ')} <MoneyText value={a.plan.remaining} className="font-semibold text-slate-800 dark:text-slate-100" />
                </p>
              </div>
              <ProgressLine percent={a.plan.progressPercent} className="mt-2" />
              {a.plan.overdueCount > 0 && (
                <p className="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-400">
                  {t('{0} دفعة متأخرة', [a.plan.overdueCount])} · <MoneyText value={a.plan.overdueAmount} />
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        <div role="tablist" aria-label={t('أقسام الأصل')} className={cn(segmented, 'w-max')}>
          {tabs.map((k) => (
            <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls={`panel-${k}`} onClick={() => setTab(k)} className={cn(segment(tab === k), 'whitespace-nowrap px-3 py-1.5')}>
              {TAB_LABELS[k]}
            </button>
          ))}
        </div>
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'details' ? (
          <AssetDataPanel data={asset.data} />
        ) : plan.isError ? (
          <ErrorState message={plan.error instanceof ApiError ? plan.error.message : t('تعذر تحميل جدول السداد')} onRetry={() => plan.refetch()} />
        ) : !plan.data ? (
          <Skeleton className="h-72 w-full rounded-2xl" />
        ) : tab === 'timeshare' && a.category === 'time_share' ? (
          <TimeShareTab asset={a} view={plan.data} onPay={(line) => setPaying({ line })} />
        ) : tab === 'overview' || tab === 'timeshare' ? (
          <PlanOverview view={plan.data} onPay={(line) => setPaying({ line })} onOpenSchedule={() => setTab('schedule')} />
        ) : tab === 'schedule' ? (
          <ScheduleTab assetId={id} view={plan.data} editable={editable} onPay={(line) => setPaying({ line })} />
        ) : tab === 'payments' ? (
          <PaymentsTab assetId={id} view={plan.data} onCorrect={(p) => setPaying({ correcting: p })} />
        ) : tab === 'documents' ? (
          <DocumentsTab assetId={id} view={plan.data} />
        ) : (
          <UpdatesTab assetId={id} view={plan.data} />
        )}
      </div>

      {paying && plan.data && <PayModal assetId={id} view={plan.data} line={paying.line} correcting={paying.correcting} onClose={() => setPaying(null)} />}
      {form === 'edit' && <AssetForm asset={a} onClose={() => setForm(null)} />}
      {form === 'revalue' && <RevalueForm asset={a} onClose={() => setForm(null)} />}
      {form === 'sell' && <SellForm asset={a} onClose={() => setForm(null)} />}
    </div>
  );
}
