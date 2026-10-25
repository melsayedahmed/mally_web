import { APP_UPDATE_CATEGORIES, type AppUpdate, type AppUpdateCategory, currentLanguage, localizeUpdate } from '@pfm/shared';
import { Megaphone } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Badge, Card } from '../components/ui/Card';
import { segment, segmented } from '../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../components/ui/States';
import { useMarkUpdatesSeen, useUpdates } from '../features/updates/hooks';
import { CATEGORY_LOOK, categoryLabel } from '../features/updates/ui';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatTimestamp } from '../lib/format';
import { t } from '@pfm/shared';

/**
 * /updates — what changed in the app: the published updates, newest first,
 * filtered by category. Each shows when it was actually published (the
 * reader's local time). Updates published since the last visit are marked
 * new for this visit; opening the page clears the sidebar's dot.
 */
export function UpdatesPage() {
  const q = useUpdates();
  const seen = useMarkUpdatesSeen();
  const [category, setCategory] = useState<AppUpdateCategory | 'all'>('all');
  const marked = useRef(false);
  const unread = q.data?.unreadCount ?? 0;
  useEffect(() => {
    if (unread > 0 && !marked.current) {
      marked.current = true;
      seen.mutate();
    }
  }, [unread, seen]);

  if (q.isPending) {
    return (
      <div className="flex flex-col gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-28 rounded-2xl" />
        ))}
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل التحديثات')} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const all = q.data.updates;
  const shown = category === 'all' ? all : all.filter((u) => u.category === category);
  const countOf = (c: AppUpdateCategory) => all.filter((u) => u.category === c).length;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <p className="text-sm leading-6 text-slate-500">
        {t('ما الجديد في التطبيق: الميزات والتحسينات والإصلاحات، الأحدث أولاً.')}
        {unread > 0 && <span className="ms-1 font-semibold text-brand-700 dark:text-brand-400">{t('{0} جديد منذ آخر زيارة.', [unread])}</span>}
      </p>

      {all.length > 0 && (
        <div className={cn(segmented, 'w-fit max-w-full flex-wrap')} role="radiogroup" aria-label={t('التصنيف')}>
          {(['all', ...APP_UPDATE_CATEGORIES] as const).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={category === c} onClick={() => setCategory(c)} className={cn(segment(category === c), 'whitespace-nowrap')}>
              {c === 'all' ? t('الكل') : categoryLabel(c)}
              <span className="num ms-1 text-[10px] opacity-60">{c === 'all' ? all.length : countOf(c)}</span>
            </button>
          ))}
        </div>
      )}

      {all.length === 0 ? (
        <Card>
          <EmptyState icon={<Megaphone className="size-7" />} title={t('لا توجد تحديثات منشورة بعد')} description={t('عندما يُنشر تحديث للتطبيق يظهر هنا بتاريخ نشره.')} />
        </Card>
      ) : shown.length === 0 ? (
        <Card>
          <EmptyState compact icon={<Megaphone />} title={t('لا توجد تحديثات في هذا التصنيف')} />
        </Card>
      ) : (
        <ol className="flex flex-col gap-3" aria-label={t('آخر التحديثات')}>
          {shown.map((u) => (
            <li key={u.id}>
              <UpdateCard update={u} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function UpdateCard({ update: u }: { update: AppUpdate }) {
  const look = CATEGORY_LOOK[u.category];
  // The app language's text, else the other language's (marked so it keeps its own direction, and said so).
  const appLang = currentLanguage();
  const text = localizeUpdate(u, appLang);
  const lang = text.lang ?? undefined;
  const otherLanguage = text.lang !== null && text.lang !== appLang;
  const Icon = look.icon;
  return (
    <Card className={cn('flex gap-3 p-4 sm:gap-4 sm:p-5', u.unread && 'ring-1 ring-brand-500/40')}>
      <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', look.tile)} aria-hidden>
        <Icon className="size-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h2 className="min-w-0 break-words font-semibold leading-6 text-slate-900 dark:text-white" lang={lang} dir="auto">
            {text.title}
          </h2>
          {u.unread && (
            <Badge tone="brand" dot>
              {t('جديد')}
            </Badge>
          )}
        </div>
        <p className="mt-1 whitespace-pre-line break-words text-sm leading-6 text-slate-600 dark:text-slate-300" lang={lang} dir="auto">
          {text.body}
        </p>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <Badge tone={look.tone} dot={false}>
            {categoryLabel(u.category)}
          </Badge>
          {u.version && (
            <span className="num rounded-md bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300" dir="ltr">
              v{u.version}
            </span>
          )}
          <time dateTime={u.publishedAt}>{formatTimestamp(u.publishedAt)}</time>
          {u.editedAt && <span title={formatTimestamp(u.editedAt)}>{t('· عُدّل')}</span>}
          {otherLanguage && <span data-update-other-language>{text.lang === 'en' ? t('· النص متاح بالإنجليزية فقط') : t('· النص متاح بالعربية فقط')}</span>}
        </div>
      </div>
    </Card>
  );
}
