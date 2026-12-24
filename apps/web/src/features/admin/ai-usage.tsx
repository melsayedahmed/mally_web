import { type AdminAiUsage, formatNumber, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { Bot, MessageCircle, MessageCircleX } from 'lucide-react';
import { SectionTitle } from '../../components/ui/Card';
import { ErrorState, SkeletonCards } from '../../components/ui/States';
import { api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTimestamp } from '../../lib/format';
import { AdminStat, count } from './ui';

/** The assistant's use across every account (counts only); refreshed every minute while the page is visible. */
export const useAdminAiUsage = () =>
  useQuery({
    queryKey: ['admin', 'ai-usage'],
    queryFn: () => api.get<AdminAiUsage>('/admin/ai-usage'),
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

/** From 80% of the provider's daily quota the figure turns amber, and red once it is used up. */
export const quotaLevel = (used: number, limit: number | null): 'ok' | 'near' | 'full' =>
  limit === null ? 'ok' : used >= limit ? 'full' : used >= limit * 0.8 ? 'near' : 'ok';

function QuotaBar({ used, limit }: { used: number; limit: number }) {
  const p = Math.min(100, Math.round((used / limit) * 100));
  const l = quotaLevel(used, limit);
  return (
    <span
      className="mb-1.5 block h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800"
      role="progressbar"
      aria-label={t('المستخدم من طلبات اليوم')}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={p}
    >
      <span className={cn('block h-full rounded-full', l === 'full' ? 'bg-rose-500' : l === 'near' ? 'bg-amber-500' : 'bg-brand-500')} style={{ width: `${p}%` }} />
    </span>
  );
}

function Tiles({ u }: { u: AdminAiUsage }) {
  const { provider: p, today } = u;
  const l = quotaLevel(p.used, p.limit);
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-3" data-admin-ai-usage>
      <AdminStat
        label={t('طلبات المزود اليوم')}
        icon={Bot}
        accent={l === 'full' ? 'rose' : l === 'near' ? 'amber' : 'brand'}
        hint={
          <>
            {p.limit !== null && <QuotaBar used={p.used} limit={p.limit} />}
            {t('يتجدد {0} (منتصف الليل بتوقيت المحيط الهادئ)', [formatTimestamp(p.resetsAt)])}
            {p.failed > 0 && <span className="block text-rose-700 dark:text-rose-300">{t('منها {0} فشلت', [count(p.failed)])}</span>}
          </>
        }
      >
        {/* No left-to-right number box around the sentence: «17 من 500» keeps its order in Arabic. */}
        <span data-ai-requests>{p.limit === null ? count(p.used) : t('{0} من {1}', [count(p.used), formatNumber(p.limit)])}</span>
      </AdminStat>
      <AdminStat
        label={t('أسئلة اليوم')}
        icon={MessageCircle}
        accent="sky"
        hint={
          u.perUserDaily === null
            ? t('من {0} مستخدم', [count(today.users)])
            : t('من {0} مستخدم · لكل مستخدم {1} في اليوم، تتجدد منتصف الليل', [count(today.users), count(u.perUserDaily)])
        }
      >
        <span className="num" data-ai-questions>
          {count(today.questions)}
        </span>
      </AdminStat>
      <AdminStat
        label={t('أسئلة بلا إجابة اليوم')}
        icon={MessageCircleX}
        accent={today.unanswered > 0 ? 'rose' : 'emerald'}
        hint={t('المزود لم يرد أو كان مشغولاً — لا تُحسب من أسئلة المستخدم')}
      >
        <span className="num">{count(today.unanswered)}</span>
      </AdminStat>
    </div>
  );
}

/**
 * The admin overview's assistant section: the requests sent to the provider since its day began (midnight Pacific
 * time) against the key's daily quota, shared by every account, and today's questions. No question or account is shown.
 */
export function AiUsageSection() {
  const q = useAdminAiUsage();
  const u = q.data;
  const subtitle = !u
    ? undefined
    : !u.configured
      ? t('المساعد غير مفعّل على الخادم — لا تُرسل أي طلبات.')
      : // The free tier is named only when the server says the key is on it; nothing is guessed about a paid one.
        [u.model, u.freeTier ? t('الباقة المجانية') : null, t('أعداد فقط، بدون أي سؤال أو اسم')].filter(Boolean).join(' · ');
  return (
    <section className="flex flex-col gap-3">
      <SectionTitle title={t('المساعد الذكي')} subtitle={subtitle} />
      {q.isPending ? (
        <SkeletonCards count={3} className="lg:grid-cols-3" />
      ) : q.isError ? (
        <ErrorState message={t('تعذر تحميل استخدام المساعد')} onRetry={() => q.refetch()} />
      ) : (
        <Tiles u={q.data} />
      )}
    </section>
  );
}
