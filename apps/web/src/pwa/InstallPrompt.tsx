/**
 * "Install the app" banner for phones and tablets.
 *
 * - Android/Chromium: shown only after the browser fires `beforeinstallprompt`
 *   (i.e. the app really is installable); the button opens the browser's own
 *   install dialog.
 * - iPhone/iPad Safari (no install API): a short "Share → Add to Home Screen" hint.
 * - Anything else, or already installed: nothing.
 *
 * Dismissing hides it for 30 days; installing hides it for good.
 */
import { Plus, Share, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/ui/Button';
import { readStored, writeStored } from '../lib/storage';
import { installState, isStandalone } from './pwa';
import { t } from '@pfm/shared';

const DISMISSED_KEY = 'pfm.install.dismissedAt';
const SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

function isIosSafari(): boolean {
  const ua = navigator.userAgent;
  const iOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return iOS && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA/.test(ua);
}

const isTouchDevice = () => window.matchMedia('(pointer: coarse)').matches;

export function InstallPrompt() {
  const installable = useSyncExternalStore(installState.subscribe, () => installState.prompt() !== null);
  const installed = useSyncExternalStore(installState.subscribe, installState.installed);
  const [dismissed, setDismissed] = useState(() => Date.now() - readStored<number>(DISMISSED_KEY, 0) < SNOOZE_MS);
  // The iOS hint waits a moment so it never covers the first screen as it loads.
  const [iosReady, setIosReady] = useState(false);
  const ios = isIosSafari();

  useEffect(() => {
    if (!ios) return;
    const timer = window.setTimeout(() => setIosReady(true), 4000);
    return () => window.clearTimeout(timer);
  }, [ios]);

  if (dismissed || installed || isStandalone() || !isTouchDevice()) return null;
  const mode = installable ? 'prompt' : ios && iosReady ? 'ios' : null;
  if (!mode) return null;

  const dismiss = () => {
    writeStored(DISMISSED_KEY, Date.now());
    setDismissed(true);
  };

  return (
    <div
      role="dialog"
      aria-label={t('تثبيت التطبيق')}
      data-install-prompt
      className="fixed inset-x-3 bottom-3 z-40 animate-fade-in pb-[env(safe-area-inset-bottom)] sm:inset-x-auto sm:left-4 sm:w-96"
    >
      <div className="flex items-start gap-3 rounded-2xl border border-slate-200/80 bg-white p-3.5 shadow-raised dark:border-slate-800 dark:bg-slate-900">
        <img src="/icons/icon-192.png" alt="" className="size-10 shrink-0 rounded-xl" width={40} height={40} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-bold text-slate-900 dark:text-white">{t('ثبّت تطبيق «مالي»')}</p>
          {mode === 'prompt' ? (
            <p className="mt-0.5 text-xs leading-5 text-slate-500">{t('افتحه من الشاشة الرئيسية كتطبيق مستقل وبسرعة أكبر.')}</p>
          ) : (
            <p className="mt-0.5 text-xs leading-5 text-slate-500">
              {t('اضغط زر المشاركة')}{' '}<Share className="inline size-3.5 align-[-2px] text-brand-600 dark:text-brand-400" aria-label={t('مشاركة')} />{' '}{t('ثم اختر «إضافة إلى الشاشة الرئيسية»')}{' '}<Plus className="inline size-3.5 align-[-2px]" aria-hidden />
            </p>
          )}
          {mode === 'prompt' && (
            <Button size="sm" className="mt-2.5" onClick={() => installState.install()}>
              {t('تثبيت التطبيق')}
            </Button>
          )}
        </div>
        <button
          type="button"
          onClick={dismiss}
          aria-label={t('إغلاق')}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}
