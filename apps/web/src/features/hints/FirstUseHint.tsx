/**
 * A first-use hint: one or two sentences about a feature, shown in the page
 * flow (never over buttons, inputs or figures, never a dialog) the first
 * time the signed-in account opens that feature, with "Got it" to close it.
 * It is decided once per visit when the feature's content is ready
 * (`ready` false while loading, on an error or when the feature isn't
 * usable yet) and the feature tour isn't due; it is remembered on the
 * account as soon as it shows. See lib/first-use-hints.
 */
import { type FirstUseHintId, t } from '@pfm/shared';
import { Lightbulb } from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import { claimHintSlot, modalOpen, releaseHintSlot, shouldShowHint, useModalOpen } from '../../lib/first-use-hints';
import { useGettingStarted, useRememberHint } from '../getting-started/GettingStarted';
import { cn } from '../../lib/cn';

/** The hint texts (Arabic source; English in packages/shared/src/i18n/en.ts). */
export const HINT_TEXTS: Record<FirstUseHintId, () => string> = {
  wallets: () => t('يمكنك إضافة أكثر من محفظة، نقدية وحساب بنكي ومحفظة إلكترونية مثلاً، ولكل محفظة رصيدها المستقل.'),
  budgets: () => t('ضع ميزانية شهرية لكل فئة، وتابع هنا ما صرفته منها وما تبقى قبل أن تصل إلى الحد.'),
  transactions: () => t('استخدم البحث والفلاتر أعلى الجدول للوصول إلى أي عملية بالتاريخ أو المحفظة.'),
  installments: () => t('تابع هنا جدول أقساط كل عملية شراء بالتقسيط: موعد القسط القادم وعدد الأقساط المتبقية.'),
  loans: () => t('سجّل قروضك لتتابع المتبقي من كل قرض وما سددته من أقساط.'),
  metals: () => t('سجّل ما تملكه من ذهب وفضة بالوزن والعيار، وتابع قيمته بآخر سعر متاح.'),
  investments: () => t('سجّل أسهمك في البورصة المصرية لتتابع الكمية ومتوسط التكلفة وقيمة محفظتك.'),
  intelligence: () => t('يعرض هذا القسم تحليلاً لمحفظتك وإشارات ومؤشرات للمخاطر، بناءً على البيانات المتاحة فقط.'),
  'strategy-lab': () => t('اختبر استراتيجيات الاستثمار على البيانات التاريخية المتاحة. النتائج السابقة لا تضمن نتائج مستقبلية.'),
  reports: () => t('اختر الفترة من أعلى الصفحة لمراجعة ملخص دخلك ومصروفاتك ووضعك المالي خلالها.'),
};

export function FirstUseHint({ id, ready = true, className }: { id: FirstUseHintId; ready?: boolean; className?: string }) {
  // Mounted only once the feature's content is ready, so the decision is made on real content, not a skeleton.
  return ready ? <HintGate id={id} className={className} /> : null;
}

function HintGate({ id, className }: { id: FirstUseHintId; className?: string }) {
  const state = useGettingStarted();
  const remember = useRememberHint();
  const [params] = useSearchParams();
  // 'wait' until the account's state is known and the tour isn't due; then shown (and remembered) or off for this visit.
  const [phase, setPhase] = useState<'wait' | 'shown' | 'off'>('wait');
  const waiting = phase === 'wait' && shouldShowHint(id, state.data, params.get('tour') === '1');
  // Not behind a dialog (a level-up, a form): it waits for the dialog to close.
  const modal = useModalOpen(waiting);
  const eligible = waiting && !modal;
  const alreadySeen = phase === 'wait' && !!state.data?.hintsSeen.includes(id);

  useEffect(() => {
    if (alreadySeen) setPhase('off');
  }, [alreadySeen]);
  useEffect(() => {
    // A dialog may have opened since this render: wait for it (useModalOpen re-renders when it closes).
    if (!eligible || modalOpen()) return;
    // Another hint is on screen: not this visit (and not recorded, so it can appear another time).
    if (!claimHintSlot(id)) return setPhase('off');
    setPhase('shown');
    remember(id);
  }, [eligible, id, remember]);
  useEffect(() => () => releaseHintSlot(id), [id]);

  if (phase !== 'shown') return null;
  return (
    <HintCard
      text={HINT_TEXTS[id]()}
      className={className}
      onDismiss={() => {
        releaseHintSlot(id);
        setPhase('off');
      }}
    />
  );
}

/** The hint's look: subtle brand tint, logical spacing (RTL / LTR), a real button to close it (Escape works too). */
export function HintCard({ text, onDismiss, className }: { text: string; onDismiss: () => void; className?: string }) {
  const labelId = useId();
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onDismiss();
    }
  };
  return (
    <aside
      aria-labelledby={labelId}
      data-hint
      onKeyDown={onKeyDown}
      className={cn(
        'flex animate-fade-in items-start gap-3 rounded-2xl border border-brand-200/70 bg-brand-50/60 px-4 py-3 text-sm leading-6 text-slate-700 dark:border-brand-500/20 dark:bg-brand-500/[0.07] dark:text-slate-200 print:hidden',
        className,
      )}
    >
      <Lightbulb className="mt-1 size-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden />
      <p className="min-w-0 flex-1">
        <span id={labelId} className="sr-only">
          {t('تلميح')}:{' '}
        </span>
        {text}
      </p>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-semibold text-brand-700 hover:bg-brand-100/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 dark:text-brand-300 dark:hover:bg-brand-500/10"
      >
        {t('فهمت')}
      </button>
    </aside>
  );
}
