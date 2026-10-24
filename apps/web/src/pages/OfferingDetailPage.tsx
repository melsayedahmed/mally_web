import { type EligibilityRow } from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { ArrowRight, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button, buttonClass } from '../components/ui/Button';
import { Badge, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { useOffering, useSubscriptionMutations } from '../features/investments/hooks';
import { InvestmentSectionNav } from '../features/investments/section-nav';
import { ApplicationFormModal, EntitlementModal, OfferingFormModal, OfferingPhaseModal } from '../features/investments/subscriptions/forms';
import { RightsCard } from '../features/investments/subscriptions/panels';
import { ApplicationStateBadge, EligibilityBadge, OfferingStateBadge, OfferingTermsView, OfferingTypeBadge, VerificationBadge, dateText, panel, q4 } from '../features/investments/subscriptions/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatTimestamp } from '../lib/format';
import { t } from '@pfm/shared';

/**
 * /investments/subscriptions/offerings/:id — one offering you follow: its
 * terms with their source and verification, your eligibility (rights: the
 * shares you held at the entitlement date, never today's), your
 * applications and rights for it, and the record of changes.
 */
export function OfferingDetailPage() {
  const id = Number(useParams().id);
  const q = useOffering(id);
  const navigate = useNavigate();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const { offeringStep, removeOffering } = useSubscriptionMutations();
  const [dialog, setDialog] = useState<'edit' | 'phase' | 'delete' | { entitlement: EligibilityRow } | null>(null);
  const applying = params.get('apply') === '1';
  const closeApply = () => setParams((p) => (p.delete('apply'), p), { replace: true });

  if (q.isPending)
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <InvestmentSectionNav />
        <Skeleton className="h-40 rounded-2xl" />
        <Skeleton className="h-64 rounded-2xl" />
      </div>
    );
  if (q.isError)
    return (
      <div className="flex flex-col gap-4">
        <InvestmentSectionNav />
        <div className={panel}>
          <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الطرح')} onRetry={() => q.refetch()} />
        </div>
      </div>
    );
  const d = q.data;
  const o = d.offering;
  const sync = () => offeringStep.mutateAsync({ id, step: 'sync' }).then(() => toast.success(t('أُخذت الشروط الرسمية الحالية')), (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر التحديث')));

  return (
    <div className="flex flex-col gap-5">
      <InvestmentSectionNav />
      <Link to="/investments/subscriptions?tab=opportunities" className="inline-flex w-max items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
        <ArrowRight className="size-3.5" aria-hidden />{' '}{t('الفرص')}
      </Link>
      <section className={cn(panel, 'flex flex-col gap-4 p-4 sm:p-5')} aria-labelledby="offering-title">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 id="offering-title" className="flex flex-wrap items-baseline gap-2 text-lg font-bold text-slate-900 dark:text-white">
              {o.companyName}
              {o.symbol && (
                <span className="num text-sm font-medium text-slate-500" dir="ltr">
                  {o.symbol}
                </span>
              )}
            </h1>
            <p className="mt-1 flex flex-wrap gap-1.5">
              <OfferingTypeBadge type={o.offeringType} />
              <OfferingStateBadge state={d.state} />
              <VerificationBadge v={o.verification} />
              <Badge tone="neutral" dot={false}>
                {o.exchange}
              </Badge>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {d.state !== 'cancelled' && (
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => setParams((p) => (p.set('apply', '1'), p), { replace: true })}>
                {t('طلب اكتتاب')}
              </Button>
            )}
            <Button size="sm" variant="secondary" icon={<Pencil className="size-4" />} onClick={() => setDialog('edit')}>
              {t('تعديل')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDialog('phase')}>
              {t('المرحلة')}
            </Button>
            {d.applications.length === 0 && d.rights.length === 0 && (
              <Button size="sm" variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setDialog('delete')}>
                {t('حذف')}
              </Button>
            )}
          </div>
        </div>
        {d.catalog?.changed && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            <span>{t('عدّل المسؤول الشروط الرسمية لهذا الطرح بعد أن أضفته ({0}). نسختك لم تتغير؛ طلباتك تحتفظ بسعرها.', [formatTimestamp(d.catalog.updatedAt)])}</span>
            <Button size="sm" variant="secondary" icon={<RefreshCw className="size-4" />} loading={offeringStep.isPending} onClick={sync}>
              {t('أخذ الشروط الرسمية')}
            </Button>
          </div>
        )}
        {o.verification === 'unverified' && (
          <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
            {t('هذه الشروط أدخلتها ولم تؤكدها من الإعلان الرسمي — عاملها كتقدير حتى تتحقق منها.')}
          </p>
        )}
        {o.phase === 'cancelled' && o.cancelReason && <p className="rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">{t('ملغى: {0}', [o.cancelReason])}</p>}
        <OfferingTermsView o={o} />
        {(o.terms || o.notes) && (
          <div className="grid gap-3 md:grid-cols-2">
            {o.terms && (
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/40">
                <p className="mb-1 text-xs font-bold text-slate-700 dark:text-slate-200">{t('الشروط المهمة')}</p>
                <p className="whitespace-pre-line text-xs leading-5 text-slate-700 dark:text-slate-200">{o.terms}</p>
              </div>
            )}
            {o.notes && (
              <div className="rounded-xl bg-slate-50 p-3 dark:bg-slate-800/40">
                <p className="mb-1 text-xs font-bold text-slate-700 dark:text-slate-200">{t('ملاحظات')}</p>
                <p className="whitespace-pre-line text-xs leading-5 text-slate-700 dark:text-slate-200">{o.notes}</p>
              </div>
            )}
          </div>
        )}
      </section>

      {o.offeringType === 'rights' && (
        <section className={cn(panel, 'flex flex-col gap-3 p-4 sm:p-5')} aria-labelledby="eligibility-title">
          <div>
            <h2 id="eligibility-title" className="text-sm font-bold text-slate-900 dark:text-white">
              {t('الأحقية')}
            </h2>
            <p className="text-xs leading-5 text-slate-500">{t('من رصيدك المسجل في نهاية يوم الاستحقاق (اليوم السابق لتاريخ Ex-date، أو تاريخ القيد). «نظري» حتى تؤكده من كشف السمسار.')}</p>
          </div>
          {!o.symbol ? (
            <p className="text-sm text-slate-500">{t('أضف رمز الشركة إلى الطرح لنطابقه مع أسهمك.')}</p>
          ) : d.eligibility.length === 0 ? (
            <p className="text-sm text-slate-500">{t('لا يوجد سهم برمز {0} في محافظك النشطة — لا أحقية مسجلة.', [o.symbol])}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {d.eligibility.map((r) => (
                <li key={r.assetId} className="flex flex-col gap-2 rounded-xl p-3 ring-1 ring-slate-200/80 dark:ring-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {r.assetName} <span className="text-xs font-normal text-slate-500">· {r.portfolioName}</span>
                    </p>
                    <EligibilityBadge status={r.status} />
                  </div>
                  {r.result ? (
                    <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div>
                        <dt className="text-slate-500">{t('رصيدك في {0}', [dateText(r.entitlementDate)])}</dt>
                        <dd className="num font-bold text-slate-900 dark:text-white">{t('{0} سهم', [q4(r.result.held)])}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">{t('الأحقية النظرية')}</dt>
                        <dd className="num font-bold text-slate-900 dark:text-white">{t('{0} سهم', [q4(r.result.entitled)])}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">{t('كسور لا تُستحق')}</dt>
                        <dd className="num font-bold text-slate-900 dark:text-white">{q4(r.result.fraction)}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">{t('أقصى مبلغ اكتتاب')}</dt>
                        <dd className="font-bold text-slate-900 dark:text-white">{r.result.maxAmount ? <MoneyText value={r.result.maxAmount} /> : '—'}</dd>
                      </div>
                    </dl>
                  ) : null}
                  {r.reason && <p className="text-xs text-amber-800 dark:text-amber-200">{r.reason}</p>}
                  {r.result && (
                    <ul className="list-inside list-disc text-[11px] leading-5 text-slate-500">
                      {r.result.assumptions.map((x) => (
                        <li key={x}>{x}</li>
                      ))}
                      {r.result.belowMinimum && <li className="text-amber-800 dark:text-amber-200">{t('الأحقية أقل من الحد الأدنى للاكتتاب في الشروط.')}</li>}
                    </ul>
                  )}
                  <div>
                    {r.actionId ? (
                      <span className="text-xs text-emerald-700 dark:text-emerald-300">{t('حقك مسجل — انظر «حقوقك في هذا الطرح» أدناه.')}</span>
                    ) : (
                      <Button size="sm" variant="secondary" disabled={!o.ratioNew || !o.offerPrice} onClick={() => setDialog({ entitlement: r })}>
                        {t('تسجيل الأحقية')}
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {d.rights.length > 0 && (
        <section aria-labelledby="rights-title" className="flex flex-col gap-3">
          <h2 id="rights-title" className="text-sm font-bold text-slate-900 dark:text-white">
            {t('حقوقك في هذا الطرح')}
          </h2>
          <ul className="grid gap-3 xl:grid-cols-2">
            {d.rights.map((v) => (
              <RightsCard key={v.action.id} v={v} />
            ))}
          </ul>
        </section>
      )}

      <section className={cn(panel, 'p-4 sm:p-5')} aria-labelledby="apps-title">
        <h2 id="apps-title" className="mb-3 text-sm font-bold text-slate-900 dark:text-white">
          {t('طلباتك لهذا الطرح')}
        </h2>
        {d.applications.length === 0 ? (
          <EmptyState compact title={t('لا توجد طلبات')} description={t('سجّل طلبك بعد تقديمه لدى شركة السمسرة أو البنك.')} />
        ) : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {d.applications.map((a) => (
              <li key={a.id}>
                <Link to={`/investments/subscriptions/applications/${a.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-2 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <span className="text-sm text-slate-800 dark:text-slate-100">
                    {dateText(a.applicationDate)} · <span className="num">{q4(a.requestedQuantity)}</span>{' '}{t('سهم · {0} · {1}', [formatMoney(a.grossAmount), a.portfolioName])}
                  </span>
                  <ApplicationStateBadge state={a.state} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {d.history.length > 0 && (
        <details className={cn(panel, 'p-4 sm:p-5')}>
          <summary className="cursor-pointer text-sm font-bold text-slate-900 dark:text-white">{t('سجل التغييرات ({0})', [d.history.length])}</summary>
          <ul className="mt-3 flex flex-col gap-1 text-xs text-slate-600 dark:text-slate-300">
            {d.history.map((h, i) => (
              <li key={i}>
                {formatTimestamp(h.changedAt)} — {h.action === 'UPDATE' ? t('تعديل') : h.action === 'DELETE' ? t('حذف') : h.action}
              </li>
            ))}
          </ul>
        </details>
      )}

      {dialog === 'edit' && <OfferingFormModal editing={o} onClose={() => setDialog(null)} onSaved={() => setDialog(null)} />}
      {dialog === 'phase' && <OfferingPhaseModal current={o.phase} send={(body) => offeringStep.mutateAsync({ id, step: 'phase', body })} onClose={() => setDialog(null)} />}
      {dialog && typeof dialog === 'object' && <EntitlementModal offeringId={id} row={dialog.entitlement} onClose={() => setDialog(null)} />}
      <ConfirmDialog
        open={dialog === 'delete'}
        title={t('حذف الطرح')}
        message={t('يُحذف «{0}» من متابعتك. لا طلبات أو حقوق مسجلة عليه، ولا يتغير التقويم الرسمي.', [o.companyName])}
        confirmLabel={t('حذف')}
        busy={removeOffering.isPending}
        onCancel={() => setDialog(null)}
        onConfirm={() =>
          removeOffering.mutateAsync(id).then(
            () => (toast.success(t('حُذف الطرح')), navigate('/investments/subscriptions?tab=opportunities')),
            (err: unknown) => toast.error(err instanceof ApiError ? err.message : t('تعذر الحذف')),
          )
        }
      />
      {applying && <ApplicationFormModal offeringId={id} onClose={closeApply} onSaved={(appId) => navigate(`/investments/subscriptions/applications/${appId}`)} />}
      <p className="text-[11px] leading-5 text-slate-500">
        {t('لا نضيف طروحات أو مواعيد أو أسعاراً من عندنا: ما تراه هو الإعلان الرسمي كما أُدخل (التقويم الرسمي) أو كما أدخلته أنت.{0}', [' '])}
        <Link to="/investments/subscriptions" className={cn(buttonClass('ghost', 'sm'), 'inline-flex h-auto px-1 py-0')}>
          {t('كل الاكتتابات')}
        </Link>
      </p>
    </div>
  );
}
