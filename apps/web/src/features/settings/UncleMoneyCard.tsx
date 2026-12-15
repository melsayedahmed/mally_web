/**
 * «عم فلوس» in Settings → الإشعارات: turn it on, choose the tone, and see what a comment can look like. A few minutes
 * after each expense you record, a short comment on it arrives as a notification, written from that expense and your
 * month by the app's own rules (no AI; nothing leaves the server).
 */
import { UNCLE_MONEY_EXAMPLES, UNCLE_MONEY_TONES, UNCLE_MONEY_TONE_LABELS, type UncleMoneySettings, type UncleMoneyTone, t } from '@pfm/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Coins } from 'lucide-react';
import { useState } from 'react';
import { Card, CardHeader } from '../../components/ui/Card';
import { segment, segmented } from '../../components/ui/Filters';
import { ErrorState, SkeletonForm } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/cn';
import { Toggle } from '../notifications/PreferencesForm';

const KEY = ['uncle-money'];

export function UncleMoneyCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<UncleMoneySettings>('/uncle-money') });
  const [preview, setPreview] = useState<UncleMoneyTone | null>(null);
  const save = useMutation({
    mutationFn: (body: Partial<Pick<UncleMoneySettings, 'enabled' | 'tone'>>) => api.put<UncleMoneySettings>('/uncle-money', body),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر الحفظ، حاول مرة أخرى')),
  });

  const s = q.data;
  const tone = preview ?? s?.tone ?? 'honest';
  return (
    <Card className="max-w-3xl">
      <CardHeader
        title={t('عم فلوس')}
        subtitle={t('بعد كل مصروف بـ {0} دقايق، عم فلوس بيبص عليه ويبعتلك تعليق صريح.', [s?.delayMinutes ?? 3])}
        icon={<Coins className="size-4" />}
        actions={s ? <Toggle label={t('عم فلوس')} checked={s.enabled} disabled={save.isPending} onChange={(v) => save.mutate({ enabled: v })} /> : undefined}
      />
      <div className="flex flex-col gap-4 p-5">
        {q.isPending ? (
          <SkeletonForm fields={1} toggles={1} />
        ) : q.isError || !s ? (
          <ErrorState message={t('تعذر تحميل الإعدادات')} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div>
              <p className="mb-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{t('اختار أسلوب الرد')}</p>
              <div role="radiogroup" aria-label={t('اختار أسلوب الرد')} className={cn(segmented, 'w-full')}>
                {UNCLE_MONEY_TONES.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={s.tone === k}
                    className={cn(segment(s.tone === k), 'flex-1 py-1.5 text-sm')}
                    onMouseEnter={() => setPreview(k)}
                    onMouseLeave={() => setPreview(null)}
                    onClick={() => (setPreview(null), save.mutate({ tone: k }))}
                  >
                    {UNCLE_MONEY_TONE_LABELS[k]}
                  </button>
                ))}
              </div>
            </div>
            <figure className="rounded-2xl bg-gradient-to-br from-emerald-50 to-amber-50 p-4 dark:from-emerald-500/10 dark:to-amber-500/10">
              <figcaption className="mb-2 text-xs font-semibold text-slate-500">{t('مثال')}</figcaption>
              <div className="flex items-start gap-3 rounded-xl bg-white/90 p-3 shadow-sm ring-1 ring-slate-200 dark:bg-slate-900/80 dark:ring-slate-700">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                  <Coins className="size-5" aria-hidden />
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 dark:text-white">
                    {t('عم فلوس')} <span className="ms-1 text-xs font-normal text-slate-500">· {UNCLE_MONEY_TONE_LABELS[tone]}</span>
                  </p>
                  <p className="mt-0.5 text-sm leading-6 text-slate-700 dark:text-slate-200">{UNCLE_MONEY_EXAMPLES[tone]}</p>
                </div>
              </div>
            </figure>
            <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5 text-slate-500">
              <li>{t('بيتكتب من أرقامك: المبلغ، الوقت، الفئة، اللي اتصرف في الشهر، والميزانية. من غير ذكاء اصطناعي، ومفيش حاجة بتخرج برة السيرفر.')}</li>
              <li>{t('بيوصلك كإشعار على الموبايل والمتصفح لو الإشعارات شغالة، بحد أقصى {0} تعليق في اليوم.', [s.dailyCap])}</li>
              <li>{t('مش بيعلّق على المصروفات القديمة، ولا الاستيراد، ولا رسوم التحويل، ولا لو مسحت المصروف قبل ما يوصل.')}</li>
              {s.enabled && <li>{t('اتبعت النهارده: {0}', [s.sentToday])}</li>}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}
