import { type PriceFeedStatus, type PriceSourceStatus, priceFeedLabel, priceFeedNote, priceSourceReason, t as tl } from '@pfm/shared';
import { AlertTriangle, PlugZap, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { Badge, Card, CardHeader } from '../../components/ui/Card';
import { type Column, DataTable, cardFromColumns } from '../../components/ui/DataTable';
import { ErrorState, SkeletonCards } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { useCheckPriceSources, usePriceSources } from './market';
import { count } from './ui';

/**
 * Admin «مصادر الأسعار»: every automatic price feed (gold, silver, the world price, EGX prices, indices, Arabic names,
 * six months of history, exchange rates) with its sources in the order they are tried — the last attempt, whether it
 * worked and why not, the last success — where today's prices came from, and a check that tries them all now.
 */

const failText = (err: unknown) => (err instanceof ApiError ? err.message : tl('تعذر التنفيذ'));
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** Sources whose last attempt failed. */
export const failingSources = (feeds: readonly PriceFeedStatus[]) => feeds.reduce((n, f) => n + f.sources.filter((s) => s.ok === false).length, 0);

const columns: Column<PriceSourceStatus>[] = [
  {
    key: 'order',
    header: tl('الترتيب'),
    render: (s) =>
      s.order === 1 ? (
        <Badge tone="brand" dot={false}>
          {tl('أساسي')}
        </Badge>
      ) : (
        <Badge tone="neutral" dot={false}>
          {tl('احتياطي {0}', [s.order - 1])}
        </Badge>
      ),
  },
  {
    key: 'source',
    header: tl('المصدر'),
    render: (s) => (
      <div className="min-w-0">
        <p className="truncate font-semibold" dir="ltr">
          {s.source}
        </p>
        <a href={s.url} target="_blank" rel="noreferrer noopener" className="truncate text-xs text-slate-500 hover:underline" dir="ltr" onClick={(e) => e.stopPropagation()}>
          {host(s.url)}
        </a>
      </div>
    ),
  },
  {
    key: 'result',
    header: tl('النتيجة'),
    render: (s) => (s.ok === null ? <Badge tone="neutral">{tl('لسه ما اتجربش')}</Badge> : s.ok ? <Badge tone="success">{tl('نجح')}</Badge> : <Badge tone="danger">{tl('فشل')}</Badge>),
  },
  {
    key: 'tried',
    header: tl('آخر محاولة'),
    render: (s) =>
      s.triedAt ? (
        <span className="text-xs">
          {formatTimestamp(s.triedAt)}
          {s.byCheck && <span className="text-slate-500"> · {tl('تجربة يدوية')}</span>}
        </span>
      ) : (
        <span className="text-xs text-slate-400">—</span>
      ),
  },
  {
    key: 'reason',
    header: tl('السبب'),
    render: (s) =>
      s.ok === false ? (
        <div className="min-w-0">
          <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">{priceSourceReason(s.error)}</p>
          {s.error && (
            <p className="break-all text-[11px] text-slate-500" dir="ltr">
              {s.error}
            </p>
          )}
          {s.failuresInRow > 1 && <p className="text-[11px] text-slate-500">{tl('فشل {0} مرات ورا بعض', [count(s.failuresInRow)])}</p>}
        </div>
      ) : (
        <span className="text-xs text-slate-400">—</span>
      ),
  },
  {
    key: 'lastOk',
    header: tl('آخر نجاح'),
    render: (s) => <span className="text-xs text-slate-500">{s.lastOkAt ? formatTimestamp(s.lastOkAt) : '—'}</span>,
  },
];
const mobile = cardFromColumns(columns, { title: 'source', value: 'result' });

function FeedCard({ feed }: { feed: PriceFeedStatus }) {
  const p = feed.progress;
  return (
    <Card>
      <CardHeader title={priceFeedLabel(feed.feed)} subtitle={priceFeedNote(feed.feed)} />
      <div className="flex flex-wrap gap-x-4 gap-y-1 px-5 pb-3 text-xs text-slate-600 dark:text-slate-300">
        {feed.inUse ? (
          <span>
            {tl('الأسعار الحالية من: {0}', [feed.inUse])}
            {feed.updatedAt && <span className="text-slate-500"> · {tl('آخر تحديث {0}', [formatTimestamp(feed.updatedAt)])}</span>}
          </span>
        ) : (
          <span className="text-amber-700 dark:text-amber-300">{tl('لسه مفيش أسعار اتجابت')}</span>
        )}
        {p && p.total > 0 && (
          <span className="text-slate-500">
            {feed.feed === 'stock_names' ? tl('{0} سهم من {1} ليهم اسم عربي', [count(p.done), count(p.total)]) : tl('اتجاب تاريخ {0} سهم من {1}', [count(p.done), count(p.total)])}
          </span>
        )}
      </div>
      <DataTable rows={feed.sources} columns={columns} mobile={mobile} rowKey={(s) => s.source} rowClassName={(s) => (s.ok === false ? 'bg-rose-50/60 dark:bg-rose-950/20' : undefined)} />
    </Card>
  );
}

export function PriceSourcesTab() {
  const q = usePriceSources();
  const check = useCheckPriceSources();
  const toast = useToast();
  const run = () =>
    check.mutateAsync().then(
      (data) => {
        const failed = failingSources(data.feeds);
        if (failed) toast.error(tl('خلصت التجربة: {0} مصدر فشل', [count(failed)]));
        else toast.success(tl('خلصت التجربة: كل المصادر شغالة'));
      },
      (err: unknown) => toast.error(failText(err)),
    );
  const failed = q.data ? failingSources(q.data.feeds) : 0;
  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader
          title={tl('مصادر الأسعار التلقائية')}
          subtitle={tl('لكل نوع أسعار: المصادر بالترتيب اللي بنجربها بيه. أول مصدر يرد بأسعار سليمة بنستخدمه، والباقي احتياطي بيتجرب بس لو اللي قبله فشل. التجربة اليدوية بتجرب الكل ومش بتحفظ أسعار.')}
          icon={<PlugZap className="size-4" />}
          actions={
            <Button size="sm" icon={<RefreshCw className={cn('size-4', check.isPending && 'animate-spin')} />} onClick={run} disabled={check.isPending}>
              {check.isPending ? tl('بنجرب المصادر…') : tl('جرّب كل المصادر دلوقتي')}
            </Button>
          }
        />
        {q.data && (
          <p className={cn('flex items-center gap-2 px-5 pb-4 text-sm font-semibold', failed ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300')}>
            {failed ? <AlertTriangle className="size-4 shrink-0" /> : null}
            {failed ? tl('{0} مصدر فشل في آخر محاولة', [count(failed)]) : tl('كل المصادر اللي اتجربت شغالة')}
          </p>
        )}
      </Card>
      {q.isPending ? <SkeletonCards count={3} /> : q.isError ? <ErrorState message={failText(q.error)} onRetry={() => q.refetch()} /> : q.data.feeds.map((f) => <FeedCard key={f.feed} feed={f} />)}
    </div>
  );
}

/** On the overview: a warning only when some source's last attempt failed. */
export function PriceSourcesAlert({ onOpen }: { onOpen: () => void }) {
  const q = usePriceSources();
  const failed = q.data ? failingSources(q.data.feeds) : 0;
  if (!failed) return null;
  const names = q.data!.feeds.filter((f) => f.sources.some((s) => s.ok === false)).map((f) => priceFeedLabel(f.feed));
  return (
    <Card className="border-rose-200 dark:border-rose-900/60">
      <CardHeader
        title={tl('{0} مصدر أسعار فشل في آخر محاولة', [count(failed)])}
        subtitle={names.join(' · ')}
        icon={<AlertTriangle className="size-4 text-rose-600" />}
        actions={
          <Button size="sm" variant="ghost" onClick={onOpen}>
            {tl('افتح مصادر الأسعار')}
          </Button>
        }
      />
    </Card>
  );
}
