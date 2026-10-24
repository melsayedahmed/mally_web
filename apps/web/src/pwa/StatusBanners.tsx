/**
 * App-wide status: offline (nothing can be saved, figures may be out of
 * date) and "a new version is ready". Shown at the top, above everything,
 * and announced to screen readers.
 */
import { RefreshCw, WifiOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { installState } from './pwa';
import { t } from '@pfm/shared';

const subscribeOnline = (fn: () => void) => {
  window.addEventListener('online', fn);
  window.addEventListener('offline', fn);
  return () => {
    window.removeEventListener('online', fn);
    window.removeEventListener('offline', fn);
  };
};

export function StatusBanners() {
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const updateReady = useSyncExternalStore(installState.subscribe, installState.updateReady, () => false);
  if (online && !updateReady) return null;
  return (
    <div className="fixed inset-x-0 top-0 z-50 flex flex-col pt-[env(safe-area-inset-top)]">
      {!online && (
        <div role="status" className="flex items-center justify-center gap-2 bg-amber-500 px-4 py-1.5 text-center text-[13px] font-semibold text-amber-950">
          <WifiOff className="size-4 shrink-0" aria-hidden />
          {t('أنت غير متصل بالإنترنت — الأرقام قد لا تكون محدّثة، ولن يُحفظ أي تعديل حتى يعود الاتصال.')}
        </div>
      )}
      {online && updateReady && (
        <div role="status" className="flex items-center justify-center gap-3 bg-brand-600 px-4 py-1.5 text-[13px] font-semibold text-white">
          {t('يتوفر إصدار جديد من التطبيق.')}
          <button type="button" onClick={() => window.location.reload()} className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-0.5 hover:bg-white/25">
            <RefreshCw className="size-3.5" aria-hidden />
            {t('تحديث الآن')}
          </button>
        </div>
      )}
    </div>
  );
}
