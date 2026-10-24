import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { type ReactNode, createContext, useCallback, useContext, useMemo, useState } from 'react';
import { cn } from '../../lib/cn';
import { t as tl } from '@pfm/shared';

type ToastTone = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);
let nextId = 1;

const toneStyles: Record<ToastTone, { icon: ReactNode; className: string }> = {
  success: { icon: <CheckCircle2 className="size-5 text-emerald-500" />, className: 'before:bg-emerald-500' },
  error: { icon: <XCircle className="size-5 text-rose-500" />, className: 'before:bg-rose-500' },
  info: { icon: <Info className="size-5 text-sky-500" />, className: 'before:bg-sky-500' },
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (tone: ToastTone, message: string) => {
      const id = nextId++;
      setToasts((t) => [...t.slice(-3), { id, tone, message }]);
      window.setTimeout(() => dismiss(id), tone === 'error' ? 6000 : 3500);
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(
    () => ({
      success: (m) => push('success', m),
      error: (m) => push('error', m),
      info: (m) => push('info', m),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        data-toasts
        className="pointer-events-none fixed inset-x-4 bottom-4 z-[60] flex flex-col items-center gap-2 sm:inset-x-auto sm:left-4 sm:items-start [:root[data-quick-actions]_&]:bottom-24 lg:[:root[data-quick-actions]_&]:bottom-28"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className={cn(
              'pointer-events-auto relative flex w-full max-w-sm animate-fade-up items-start gap-3 overflow-hidden rounded-xl border border-slate-200 bg-white py-3 pe-3 ps-4 shadow-pop before:absolute before:inset-y-0 before:start-0 before:w-1 dark:border-slate-700/80 dark:bg-slate-900',
              toneStyles[t.tone].className,
            )}
          >
            {toneStyles[t.tone].icon}
            <p className="flex-1 text-sm font-medium leading-6 text-slate-700 dark:text-slate-200">{t.message}</p>
            <button type="button" onClick={() => dismiss(t.id)} className="grid size-6 place-items-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800" aria-label={tl('إغلاق')}>
              <X className="size-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>');
  return ctx;
}
