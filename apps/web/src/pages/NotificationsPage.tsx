import { type NotificationCategory, REMINDER_FEATURES, type ReminderFeature } from '@pfm/shared';
import { BellOff, CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { SearchBox, filterControl, segment, segmented, useDebounced } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { type NotificationFilters, useNotificationActions, useNotificationList } from '../features/notifications/hooks';
import { CATEGORY, NotificationItemView } from '../features/notifications/NotificationItemView';
import { t } from '@pfm/shared';

/** Reminders by feature: what each one is about. */
const FEATURE_LABELS: Record<ReminderFeature, string> = {
  installments: t('الأقساط'),
  cards: t('بطاقات الائتمان'),
  budgets: t('الميزانية'),
  certificates: t('الشهادات وعوائدها'),
  associations: t('الجمعيات'),
  recurring: t('المعاملات المتكررة'),
};

const STATUS: { key: NotificationFilters['status']; label: string }[] = [
  { key: 'all', label: t('الكل') },
  { key: 'unread', label: t('غير المقروءة') },
  { key: 'read', label: t('المقروءة') },
];

export function NotificationsPage() {
  const [status, setStatus] = useState<NotificationFilters['status']>('all');
  const [category, setCategory] = useState<NotificationFilters['category']>('');
  const [feature, setFeature] = useState<NotificationFilters['feature']>('');
  const [search, setSearch] = useState('');
  const q = useNotificationList({ status, category, feature, search: useDebounced(search) });
  const { markAllRead } = useNotificationActions();
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const unread = q.data?.pages[0]?.unreadCount ?? 0;
  const filtered = status !== 'all' || category !== '' || feature !== '' || search.trim() !== '';

  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4 dark:border-slate-800/80">
        <div className={segmented} role="tablist" aria-label={t('الحالة')}>
          {STATUS.map((s) => (
            <button key={s.key} type="button" role="tab" aria-selected={status === s.key} className={segment(status === s.key)} onClick={() => setStatus(s.key)}>
              {s.label}
              {s.key === 'unread' && unread > 0 && <span className="ms-1.5 rounded-full bg-rose-500 px-1.5 text-[10px] font-bold text-white">{unread}</span>}
            </button>
          ))}
        </div>
        <select aria-label={t('التصنيف')} className={filterControl} value={category} onChange={(e) => setCategory(e.target.value as NotificationCategory | '')}>
          <option value="">{t('كل التصنيفات')}</option>
          {(Object.keys(CATEGORY) as NotificationCategory[]).map((c) => (
            <option key={c} value={c}>
              {CATEGORY[c].label}
            </option>
          ))}
        </select>
        <select aria-label={t('التذكيرات')} className={filterControl} value={feature} onChange={(e) => setFeature(e.target.value as NotificationFilters['feature'])}>
          <option value="">{t('كل الإشعارات')}</option>
          <option value="reminders">{t('كل التذكيرات')}</option>
          {REMINDER_FEATURES.map((f) => (
            <option key={f} value={f}>
              {t('تذكيرات: {0}', [FEATURE_LABELS[f]])}
            </option>
          ))}
        </select>
        <div className="min-w-[12rem] flex-1">
          <SearchBox value={search} onChange={setSearch} placeholder={t('بحث في الإشعارات…')} />
        </div>
        {unread > 0 && (
          <Button variant="secondary" size="sm" icon={<CheckCheck className="size-4" />} loading={markAllRead.isPending} onClick={() => markAllRead.mutate()}>
            {t('تعليم الكل كمقروء')}
          </Button>
        )}
      </div>
      <div className="p-2 sm:p-3">
        {q.isPending ? (
          <div className="flex flex-col gap-2 p-2">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        ) : q.isError ? (
          <ErrorState message={t('تعذر تحميل الإشعارات')} onRetry={() => q.refetch()} />
        ) : items.length === 0 ? (
          filtered ? (
            <EmptyState icon={<BellOff />} title={t('لا توجد إشعارات مطابقة')} description={t('غيّر عوامل التصفية أو البحث.')} />
          ) : (
            <EmptyState icon={<span className="text-2xl">🎉</span>} title={t('أنت على اطلاع بكل شيء')} description={t('ستظهر هنا تذكيرات الأقساط والميزانية والشهادات وعوائدها والجمعيات والمعاملات المتكررة، والتنبيهات الأمنية.')} />
          )
        ) : (
          <div className="flex flex-col gap-1">
            {items.map((n) => (
              <NotificationItemView key={n.id} n={n} />
            ))}
            {q.hasNextPage && (
              <Button variant="secondary" className="m-2" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
                {t('عرض المزيد')}
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
