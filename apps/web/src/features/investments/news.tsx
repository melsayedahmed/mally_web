/**
 * Headlines about your stocks from the configured, licensed news source:
 * headline, source, publication time, the original link and the related
 * stock. Nothing is summarised or written here; without an active source the
 * reason is shown instead of any headline.
 */
import type { InvestmentPortfolioDetail, MarketNewsView } from '@pfm/shared';
import { ExternalLink, Newspaper } from 'lucide-react';
import { useState } from 'react';
import { filterControl } from '../../components/ui/Filters';
import { EmptyState, ErrorState, Skeleton } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { useNews } from './hooks';
import { t } from '@pfm/shared';

export function newsUnavailableText(v: MarketNewsView): string | null {
  if (v.state === 'not_configured') return t('لا يوجد مصدر أخبار مُفعّل على هذا الخادم. تُعرض العناوين فقط من مزود مرخّص (يُضبط من إعدادات الخادم)، ولا تُكتب أو تُلخَّص أخبار هنا.');
  if (v.state === 'pending_license') return t('مصدر الأخبار {0} مُعدّ لكن لم يُؤكَّد ترخيص عرض أخباره بعد (MARKET_NEWS_LICENSE_CONFIRMED)، لذلك لا يُستخدم.', [v.providerName ?? '']);
  if (v.trackedSymbols === 0) return t('تُربط الأخبار بالأسهم المختارة من قائمة الرموز الموثقة فقط؛ لا يوجد في محافظك سهم موثق الرمز بعد.');
  return null;
}

export function NewsList({ view, compact = false }: { view: MarketNewsView; compact?: boolean }) {
  const reason = newsUnavailableText(view);
  if (reason) return <p className={cn('text-xs leading-5 text-slate-500', !compact && 'rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60')}>{reason}</p>;
  if (!view.articles.length) return <p className="text-xs text-slate-500">{t('لا توجد أخبار حديثة عن أسهمك')}{view.lastRun ? t(' (آخر تحديث {0})', [formatTimestamp(view.lastRun.finishedAt)]) : ''}.</p>;
  return (
    <ul className={cn('divide-y divide-slate-100 dark:divide-slate-800', compact && '-my-1')}>
      {view.articles.map((a) => (
        <li key={a.id} className={cn(compact ? 'py-2' : 'py-3')}>
          <a href={a.url} target="_blank" rel="noopener noreferrer nofollow" className="group inline-flex items-start gap-1 font-semibold text-slate-800 hover:text-brand-700 dark:text-slate-100 dark:hover:text-brand-300">
            <span className={cn(compact && 'line-clamp-2')}>{a.headline}</span>
            <ExternalLink className="mt-1 size-3.5 shrink-0 opacity-60 group-hover:opacity-100" aria-label={t('يفتح المصدر الأصلي')} />
          </a>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500">
            <span>{a.source ?? t('مصدر غير معروف')}</span>·<span>{formatTimestamp(a.publishedAt)}</span>
            {a.related.map((r) => (
              <span key={`${r.portfolioId}-${r.assetId}`} className="num rounded bg-slate-100 px-1 font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300" dir="ltr">
                {r.symbol}
              </span>
            ))}
          </p>
        </li>
      ))}
    </ul>
  );
}

export function NewsPanel({ detail }: { detail: InvestmentPortfolioDetail }) {
  const symbols = [...new Set(detail.assets.filter((a) => a.securityId && a.symbol).map((a) => a.symbol!))];
  const [symbol, setSymbol] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const q = useNews({ portfolioId: detail.portfolio.id, symbol, from, to });
  return (
    <div className="flex flex-col gap-3 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="me-auto flex items-center gap-1.5 text-sm font-bold text-slate-800 dark:text-slate-100">
          <Newspaper className="size-4" aria-hidden />{' '}{t('أخبار أسهم المحفظة')}
        </h3>
        {symbols.length > 1 && (
          <select aria-label={t('السهم')} className={cn(filterControl, 'w-auto')} value={symbol} onChange={(e) => setSymbol(e.target.value)}>
            <option value="">{t('كل الأسهم')}</option>
            {symbols.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        <input type="date" aria-label={t('من تاريخ')} className={cn(filterControl, 'w-auto')} value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" aria-label={t('إلى تاريخ')} className={cn(filterControl, 'w-auto')} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {q.isPending ? (
        <Skeleton className="h-32" />
      ) : q.isError ? (
        <ErrorState message={q.error instanceof ApiError ? q.error.message : t('تعذر تحميل الأخبار')} onRetry={() => q.refetch()} />
      ) : q.data.articles.length === 0 && !newsUnavailableText(q.data) ? (
        <EmptyState compact icon={<Newspaper />} title={t('لا توجد أخبار في هذه الفترة')} />
      ) : (
        <NewsList view={q.data} />
      )}
      {q.data?.lastRun && (
        <p className={cn('text-[11px]', q.data.lastRun.status === 'failed' ? 'text-amber-700 dark:text-amber-300' : 'text-slate-500')}>
          {t('آخر تحديث للأخبار {0} من {1}', [formatTimestamp(q.data.lastRun.finishedAt), q.data.providerName])}
          {q.data.lastRun.status === 'failed' ? t(' — تعذر التحديث ({0})؛ المعروض آخر قائمة ناجحة.', [q.data.lastRun.detail ?? t('خطأ لدى المزود')]) : '.'}{' '}{t('العناوين وروابطها من المصدر كما هي، بدون تلخيص.')}
        </p>
      )}
    </div>
  );
}
