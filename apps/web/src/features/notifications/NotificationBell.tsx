import { Bell, CheckCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { SkeletonList } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { useDismissable } from '../../lib/dismissable';
import { useNotificationActions, useNotificationSummary } from './hooks';
import { NotificationItemView } from './NotificationItemView';
import { t } from '@pfm/shared';

/** Header bell: unread badge + a panel with the latest notifications. */
export function NotificationBell({ buttonClass }: { buttonClass: string }) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const summary = useNotificationSummary();
  const { markAllRead } = useNotificationActions();
  const location = useLocation();
  const unread = summary.data?.unreadCount ?? 0;

  useEffect(() => setOpen(false), [location.pathname]);
  // A press outside (mouse or touch) or Escape closes it; Escape returns focus to the bell.
  const bell = useRef<HTMLButtonElement>(null);
  useDismissable(
    open,
    (reason) => {
      setOpen(false);
      if (reason === 'escape') bell.current?.focus();
    },
    panel,
  );

  return (
    <div ref={panel} className="relative">
      <button
        ref={bell}
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(buttonClass, 'relative')}
        aria-label={unread ? t('الإشعارات، {0} غير مقروء', [unread]) : t('الإشعارات')}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <Bell className="size-[18px]" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -end-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-none text-white ring-2 ring-slate-50 dark:ring-slate-950">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t('الإشعارات')}
          // Choosing a notification (a link) closes the panel, even when it points to the page already open.
          onClick={(e) => (e.target as Element).closest('a[href]') && setOpen(false)}
          className="fixed inset-x-3 top-16 z-50 animate-fade-in overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-raised sm:absolute sm:inset-x-auto sm:end-0 sm:top-12 sm:w-[400px] dark:border-slate-800 dark:bg-slate-900"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 dark:border-slate-800">
            <div>
              <p className="text-[15px] font-bold text-slate-900 dark:text-white">{t('الإشعارات')}</p>
              <p className="text-xs text-slate-500">{unread ? t('{0} غير مقروء', [unread]) : t('لا جديد')}</p>
            </div>
            {unread > 0 && (
              <button
                type="button"
                onClick={() => markAllRead.mutate()}
                disabled={markAllRead.isPending}
                className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-500/10"
              >
                <CheckCheck className="size-4" aria-hidden />
                {t('تعليم الكل كمقروء')}
              </button>
            )}
          </div>
          <div className="max-h-[min(28rem,70dvh)] overflow-y-auto p-2">
            {summary.isPending ? (
              <SkeletonList rows={4} trailing={false} className="divide-y-0" />
            ) : !summary.data?.latest.length ? (
              <div className="px-4 py-10 text-center">
                <p className="text-2xl" aria-hidden>
                  🎉
                </p>
                <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{t('أنت على اطلاع بكل شيء')}</p>
                <p className="mt-1 text-xs text-slate-500">{t('ستظهر هنا تذكيرات الشهادات وتنبيهات الأمان.')}</p>
              </div>
            ) : (
              summary.data.latest.map((n) => <NotificationItemView key={n.id} n={n} compact onNavigate={() => setOpen(false)} />)
            )}
          </div>
          <Link
            to="/notifications"
            className="block border-t border-slate-100 px-4 py-3 text-center text-sm font-semibold text-brand-700 hover:bg-slate-50 dark:border-slate-800 dark:text-brand-400 dark:hover:bg-slate-800/50"
          >
            {t('عرض كل الإشعارات')}
          </Link>
        </div>
      )}
    </div>
  );
}
