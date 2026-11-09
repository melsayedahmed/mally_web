import { type AiStatus, t } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, SkeletonForm } from '../components/ui/States';
import { useCommandCenter } from '../features/investments/hooks';
import { type Loadable, IntelligenceSettingsView } from '../features/investments/intelligence-settings';
import { IntelligenceShell } from '../features/investments/intelligence-shell';
import { useNotificationPreferences } from '../features/notifications/hooks';
import { ApiError, api } from '../lib/api';

const loadable = <T,>(q: { isPending: boolean; isError: boolean; data: T | undefined }): Loadable<T> =>
  q.data !== undefined ? { state: 'ready', data: q.data } : q.isError ? { state: 'error' } : { state: 'loading' };

/**
 * /investments/intelligence/settings — Intelligence Settings, read-only: the
 * existing settings and fixed rules behind the Investment Intelligence pages,
 * and where each is changed. Reads only; nothing is stored here.
 */
export function IntelligenceSettingsPage() {
  const center = useCommandCenter();
  const notifications = useNotificationPreferences();
  // Same key as the AI assistant page, so both share one cached status.
  const ai = useQuery({ queryKey: ['ai', 'status'], queryFn: () => api.get<AiStatus>('/ai/status'), retry: false });

  return (
    <IntelligenceShell>
      {center.isPending ? (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"><SkeletonForm fields={4} /></div>
      ) : center.isError ? (
        <ErrorState message={center.error instanceof ApiError ? center.error.message : t('تعذر تحميل إعدادات الذكاء')} onRetry={() => void center.refetch()} />
      ) : (
        <IntelligenceSettingsView center={center.data} notifications={loadable(notifications)} ai={loadable(ai)} />
      )}
    </IntelligenceShell>
  );
}
