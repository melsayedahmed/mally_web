import type { NotificationCategory, NotificationItem } from '@pfm/shared';
import { Bell, Check, Megaphone, ScrollText, ShieldCheck, Trash2, Wallet, Trophy } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import { cn } from '../../lib/cn';
import { formatDate, formatTimestamp } from '../../lib/format';
import { maskAmountsInText, usePrivacy } from '../../lib/privacy';
import { useNotificationActions } from './hooks';
import { appLocale, reminderDateOf, reminderFeatureOf, t, translateText } from '@pfm/shared';

export const CATEGORY: Record<NotificationCategory, { label: string; icon: LucideIcon; tone: string }> = {
  security: { label: t('الأمان'), icon: ShieldCheck, tone: 'bg-rose-500/10 text-rose-600 dark:text-rose-400' },
  certificates: { label: t('الشهادات'), icon: ScrollText, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-400' },
  financial: { label: t('مالية'), icon: Wallet, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400' },
  system: { label: t('النظام'), icon: Megaphone, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-400' },
  progress: { label: t('رحلتي المالية'), icon: Trophy, tone: 'bg-amber-500/10 text-amber-600 dark:text-amber-400' },
};

const relative = new Intl.RelativeTimeFormat(appLocale('ar'), { numeric: 'auto' });
function ago(iso: string): string {
  const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, 'hour');
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 7) return relative.format(days, 'day');
  return formatTimestamp(iso);
}

/**
 * One notification. Opening it marks it read and goes to its page (in-app
 * paths only — action URLs are validated server-side to start with "/").
 */
export function NotificationItemView({ n, compact = false, onNavigate }: { n: NotificationItem; compact?: boolean; onNavigate?: () => void }) {
  usePrivacy(); // amounts written in the text are masked in privacy mode
  const navigate = useNavigate();
  const { markRead, remove } = useNotificationActions();
  const meta = CATEGORY[n.category] ?? { label: '', icon: Bell, tone: 'bg-slate-100 text-slate-500' };
  const Icon = meta.icon;
  const unread = n.readAt === null;
  // A reminder names the date it is about (a due date, a maturity, a turn) beside when it was sent.
  const about = reminderFeatureOf(n.type) ? reminderDateOf(n.metadata) : null;

  const open = () => {
    if (unread) markRead.mutate(n.id);
    if (n.actionUrl?.startsWith('/')) {
      onNavigate?.();
      navigate(n.actionUrl);
    }
  };

  return (
    <div
      className={cn(
        'group relative flex gap-3 rounded-xl px-3 py-3 transition-colors',
        unread ? 'bg-brand-50/60 dark:bg-brand-500/[0.06]' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40',
      )}
    >
      {unread && <span className="absolute start-1 top-1/2 size-1.5 -translate-y-1/2 rounded-full bg-brand-500" aria-label={t('غير مقروء')} />}
      <span className={cn('mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg', meta.tone)}>
        <Icon className="size-4" aria-hidden />
      </span>
      <button type="button" onClick={open} className="min-w-0 flex-1 text-start focus-visible:outline-none">
        <p className={cn('text-sm leading-6', unread ? 'font-bold text-slate-900 dark:text-white' : 'font-semibold text-slate-700 dark:text-slate-200')}>{maskAmountsInText(translateText(n.title))}</p>
        <p className={cn('text-[13px] leading-6 text-slate-500 dark:text-slate-400', compact && 'line-clamp-2')}>{maskAmountsInText(translateText(n.message))}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-400">
          <span>
            {meta.label} · {ago(n.createdAt)}
          </span>
          {about && (
            <span className="rounded-md bg-slate-100 px-1.5 font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {t('الموعد: {0}', [formatDate(about)])}
            </span>
          )}
        </p>
      </button>
      <div className={cn('flex shrink-0 flex-col gap-1', compact && 'opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100')}>
        {unread && (
          <button
            type="button"
            onClick={() => markRead.mutate(n.id)}
            className="grid size-7 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            aria-label={t('تعليم كمقروء')}
            title={t('تعليم كمقروء')}
          >
            <Check className="size-4" />
          </button>
        )}
        {!compact && (
          <button
            type="button"
            onClick={() => remove.mutate(n.id)}
            className="grid size-7 place-items-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-500/10"
            aria-label={t('حذف الإشعار')}
            title={t('حذف')}
          >
            <Trash2 className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
