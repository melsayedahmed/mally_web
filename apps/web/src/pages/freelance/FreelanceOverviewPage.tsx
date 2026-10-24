/** الفريلانس — نظرة عامة: contract value, collections and what is still owed, kept apart; deadlines and due payments. */
import { Money } from '@pfm/shared';
import { Briefcase, CalendarClock, History, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Card, CardHeader, MoneyText } from '../../components/ui/Card';
import { PrivacyBlur } from '../../components/ui/PrivateChart';
import { EmptyState, ErrorState, SkeletonCards } from '../../components/ui/States';
import { ProjectFormModal } from '../../features/freelance/forms';
import { useFreelanceOverview } from '../../features/freelance/hooks';
import { EVENT_LABELS, FreelanceNav, eventText } from '../../features/freelance/nav';
import { ObligationStatusBadge } from '../../features/freelance/ui';
import { StatTile } from '../../features/transactions/charts';
import { formatShortDate, formatTimestamp } from '../../lib/format';
import { usePrivacy } from '../../lib/privacy';
import { t } from '@pfm/shared';
import { appLocale } from '@pfm/shared';

const MONTH = new Intl.DateTimeFormat(appLocale('ar-EG'), { month: 'short', timeZone: 'UTC' });

export function FreelanceOverviewPage() {
  const q = useFreelanceOverview();
  const hidden = usePrivacy();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const v = q.data;
  const max = v ? v.monthly.reduce((m, x) => Money.max(m, x.collected), Money.zero()) : Money.zero();
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FreelanceNav />
        <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
          {t('مشروع جديد')}
        </Button>
      </div>
      {q.isLoading ? (
        <SkeletonCards count={5} />
      ) : q.isError || !v ? (
        <ErrorState message={t('تعذر تحميل ملخص الفريلانس')} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5">
            <StatTile label={t('مشاريع نشطة')}>
              <span className="num">{v.kpis.activeProjects}</span>
            </StatTile>
            <StatTile label={t('قيمة التعاقدات')} hint={t('المتفق عليه — ليس نقدية ولا دخلاً')}>
              <MoneyText value={v.kpis.contractValue} />
            </StatTile>
            <StatTile
              label={t('المحصّل فعلاً')}
              hint={
                <>
                  {t('في المحافظ')}{' '}<MoneyText value={v.kpis.collectedToWallet} />{' '}{t('· بدون محفظة')}{' '}<MoneyText value={v.kpis.collectedOffWallet} />
                </>
              }
            >
              <MoneyText value={v.kpis.collected} className="text-emerald-700 dark:text-emerald-400" />
            </StatTile>
            <StatTile label={t('المتبقي للتحصيل')} hint={<>{t('غير مجدول بعد')}{' '}<MoneyText value={v.kpis.unscheduled} /></>}>
              <MoneyText value={v.kpis.outstanding} />
            </StatTile>
            <StatTile label={t('متأخر')} hint={t('{0} دفعة متأخرة', [v.kpis.overdueCount])}>
              <MoneyText value={v.kpis.overdue} className={v.kpis.overdueCount ? 'text-rose-600 dark:text-rose-400' : undefined} />
            </StatTile>
          </div>

          <div className="grid gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Card>
              <CardHeader title={t('التحصيل الشهري')} subtitle={t('آخر 12 شهراً — المحصّل فعلاً (في المحافظ + بدون محفظة)')} />
              <div className="px-5 pb-4 pt-5">
                <PrivacyBlur active={hidden}>
                  <ul className="flex h-40 items-end gap-1.5" aria-label={t('التحصيل لكل شهر')}>
                    {v.monthly.map((m) => {
                      const pct = (x: string) => (max.isZero() ? 0 : Number(Money.of(x).ratioTo(max) ?? 0) * 100);
                      return (
                        <li key={m.month} className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${m.month}`}>
                          <span className="flex w-full flex-col justify-end overflow-hidden rounded-t-[4px]" style={{ height: `${pct(m.collected)}%` }}>
                            <span className="block w-full bg-amber-500" style={{ height: `${Money.of(m.collected).isZero() ? 0 : (Number(m.offWallet) / Number(m.collected)) * 100}%` }} />
                            <span className="block w-full flex-1 bg-teal-600" />
                          </span>
                          <span className="text-[10px] text-slate-500">{MONTH.format(new Date(`${m.month}-01T00:00:00Z`))}</span>
                        </li>
                      );
                    })}
                  </ul>
                </PrivacyBlur>
                <ul className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600 dark:text-slate-300" aria-label={t('مفتاح الرسم')}>
                  <li className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-sm bg-teal-600" aria-hidden />{' '}{t('في المحافظ')}
                  </li>
                  <li className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-sm bg-amber-500" aria-hidden />{' '}{t('بدون محفظة')}
                  </li>
                </ul>
              </div>
            </Card>
            <Card>
              <CardHeader title={t('مواعيد نهائية قريبة')} subtitle={t('خلال 14 يوماً أو فاتت')} icon={<CalendarClock className="size-4" />} />
              {v.deadlines.length === 0 ? (
                <EmptyState compact title={t('لا مواعيد قريبة')} />
              ) : (
                <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                  {v.deadlines.map((p) => (
                    <li key={p.id}>
                      <Link to={`/freelance/projects/${p.id}`} className="flex items-center gap-3 px-5 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{p.name}</span>
                          <span className="text-xs text-slate-500">{p.clientName}</span>
                        </span>
                        <span className={p.daysToDeadline! < 0 ? 'text-xs font-semibold text-rose-600 dark:text-rose-400' : 'text-xs text-slate-500'}>
                          {p.daysToDeadline! < 0 ? t('فات منذ {0} يوم', [-p.daysToDeadline!]) : p.daysToDeadline === 0 ? t('اليوم') : t('بعد {0} يوم', [p.daysToDeadline])}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            {(['overdue', 'upcoming'] as const).map((key) => (
              <Card key={key}>
                <CardHeader title={key === 'overdue' ? t('دفعات متأخرة') : t('دفعات قادمة')} subtitle={key === 'overdue' ? t('فات موعدها ولم تُحصّل بالكامل') : t('خلال الشهر القادم')} />
                {v[key].length === 0 ? (
                  <EmptyState compact title={key === 'overdue' ? t('لا دفعات متأخرة') : t('لا دفعات قادمة')} />
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                    {v[key].map((o) => (
                      <li key={o.id}>
                        <button type="button" onClick={() => navigate(`/freelance/projects/${o.projectId}?tab=payments`)} className="flex w-full items-center gap-3 px-5 py-2.5 text-start text-sm hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{o.description}</span>
                            <span className="text-xs text-slate-500">
                              {o.projectName} · {o.clientName} · <span className="num">{formatShortDate(o.dueDate)}</span>
                            </span>
                          </span>
                          <span className="flex flex-col items-end gap-1">
                            <MoneyText value={o.remaining} className="font-semibold" />
                            <ObligationStatusBadge status={o.status} />
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader title={t('آخر النشاط')} icon={<History className="size-4" />} />
            {v.recent.length === 0 ? (
              <EmptyState
                icon={<Briefcase className="size-7" />}
                title={t('ابدأ بأول مشروع')}
                description={t('أضف عميلاً ومشروعاً بمراحله ودفعاته، ثم سجّل كل تحصيل بطريقته.')}
                action={
                  <Button icon={<Plus className="size-4" />} onClick={() => setCreating(true)}>
                    {t('مشروع جديد')}
                  </Button>
                }
              />
            ) : (
              <ol className="divide-y divide-slate-100 dark:divide-slate-800">
                {v.recent.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-2.5 text-sm">
                    <Link to={`/freelance/projects/${e.projectId}`} className="font-semibold text-slate-800 hover:underline dark:text-slate-100">
                      {e.projectName}
                    </Link>
                    <span className="text-slate-500">{EVENT_LABELS[e.kind]}</span>
                    <span className="min-w-0 flex-1 break-words text-xs text-slate-500">{eventText(e)}</span>
                    <span className="num text-[11px] text-slate-400">{formatTimestamp(e.createdAt)}</span>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </>
      )}
      {creating && <ProjectFormModal onClose={() => setCreating(false)} onSaved={(id) => navigate(`/freelance/projects/${id}`)} />}
    </div>
  );
}
