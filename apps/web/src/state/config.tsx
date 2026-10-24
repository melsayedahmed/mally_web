/**
 * Loads system configuration from the API before the app renders and applies
 * the single application timezone (APP_TIMEZONE on the server). Everything
 * below — "today", the current month, timestamp display — then uses it
 * without passing a timezone around.
 */
import { configureTimeZone } from '@pfm/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../components/ui/Button';
import { ApiError, api } from '../lib/api';
import { t } from '@pfm/shared';

export interface AppConfig {
  timezone: string;
  currencyCode: string;
  locale: string;
  /** Server capabilities the UI adapts to (e.g. no email provider → no verification emails). */
  features: { email: boolean; ai: boolean };
}

const CONFIG_KEY = ['config'] as const;

/** The loaded configuration (inside ConfigGate). */
export function useAppConfig(): AppConfig | undefined {
  return useQuery({ queryKey: CONFIG_KEY, queryFn: () => api.get<AppConfig>('/config'), staleTime: Infinity }).data;
}

export function ConfigGate({ children }: { children: ReactNode }) {
  const q = useQuery({
    queryKey: CONFIG_KEY,
    queryFn: async () => {
      const config = await api.get<AppConfig>('/config');
      configureTimeZone(config.timezone); // before any date logic renders
      return config;
    },
    staleTime: Infinity,
    retry: 1,
  });

  if (q.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-sm text-slate-500" role="status">
        <span className="flex items-center gap-2">
          <Loader2 className="size-5 animate-spin text-brand-600" aria-hidden />
          {t('جارٍ التحميل…')}
        </span>
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="grid min-h-dvh place-items-center px-6 text-center" role="alert">
        <div>
          <p className="font-semibold text-slate-800 dark:text-slate-100">{t('تعذر تحميل إعدادات النظام')}</p>
          <p className="mt-1 text-sm text-slate-500">{q.error instanceof ApiError ? q.error.message : t('حدث خطأ غير متوقع')}</p>
          <Button className="mt-4" variant="secondary" onClick={() => q.refetch()}>
            {t('إعادة المحاولة')}
          </Button>
        </div>
      </div>
    );
  }
  return <>{children}</>;
}
