/**
 * «حذف البطاقة»: shows what deleting a card will do before anything changes.
 * A card with no records is removed for good. A card with history leaves the
 * card list but keeps every purchase, payment, statement and installment
 * schedule (reports and balances don't move); if it still owes, the debt is
 * not erased — the user must acknowledge that it stays payable from the
 * «البطاقات المحذوفة» section, the payment calendar and the salary plan.
 */
import { Money } from '@pfm/shared';
import { AlertTriangle, Archive, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { Modal } from '../../components/ui/Modal';
import { ErrorState, SkeletonDetails } from '../../components/ui/States';
import { useToast } from '../../components/ui/Toast';
import { ApiError } from '../../lib/api';
import { useCardDeletePreview, useCardMutations } from './hooks';
import { t } from '@pfm/shared';
import { orDash } from '../../lib/display';

function Row({ label, children, tone }: { label: string; children: ReactNode; tone?: 'danger' }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-amber-900/80 dark:text-amber-100/80">{label}</dt>
      <dd className={tone === 'danger' ? 'font-bold text-rose-700 dark:text-rose-300' : 'font-bold text-amber-950 dark:text-amber-50'}>{orDash(children)}</dd>
    </div>
  );
}

export function DeleteCardDialog({ card, onClose, onDeleted }: { card: { id: number; name: string; currency?: string }; onClose: () => void; onDeleted?: () => void }) {
  const preview = useCardDeletePreview(card.id);
  const { remove } = useCardMutations();
  const toast = useToast();
  const [understood, setUnderstood] = useState(false);
  const v = preview.data;
  const owes = !!v && v.mode === 'keep_history' && v.hasBalance;

  const confirm = () =>
    remove.mutate(card.id, {
      onSuccess: (r) => {
        toast.success(
          r.mode === 'remove'
            ? t('تم حذف البطاقة نهائياً')
            : r.status === 'disabled'
              ? t('تم حذف البطاقة — المستحق عليها باقٍ في «البطاقات المحذوفة» حتى تسدّده')
              : t('تم حذف البطاقة، وسجلها محفوظ'),
        );
        onClose();
        onDeleted?.();
      },
      onError: (e) => toast.error(e instanceof ApiError ? e.message : t('تعذر حذف البطاقة، حاول مرة أخرى')),
    });

  return (
    <MoneyCurrency currency={card.currency}>
      <Modal
        open
        onClose={onClose}
        busy={remove.isPending}
        size="sm"
        title={t('حذف البطاقة «{0}»', [card.name])}
        footer={
          <>
            <Button data-cancel variant="secondary" onClick={onClose} disabled={remove.isPending}>
              {t('إلغاء')}
            </Button>
            <Button variant="danger" icon={<Trash2 className="size-4" />} loading={remove.isPending} disabled={!v || (owes && !understood)} onClick={confirm}>
              {t('حذف البطاقة')}
            </Button>
          </>
        }
      >
        {preview.isLoading ? (
          <SkeletonDetails lines={2} />
        ) : preview.isError || !v ? (
          <ErrorState message={preview.error instanceof ApiError ? preview.error.message : t('تعذر تحميل تفاصيل الحذف')} onRetry={() => void preview.refetch()} />
        ) : v.mode === 'remove' ? (
          <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">{t('لا توجد أي عملية مسجلة على هذه البطاقة، لذلك ستُحذف هي ومحفظتها نهائياً. لا يمكن التراجع عن ذلك.')}</p>
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <section aria-label={t('ما سيحدث')} className="flex flex-col gap-1.5">
              <p className="font-semibold text-slate-800 dark:text-slate-100">{t('ما سيحدث')}</p>
              <ul className="flex list-disc flex-col gap-1 ps-5 leading-6 text-slate-600 dark:text-slate-300">
                <li>{t('تختفي البطاقة من قائمة البطاقات ومن اختيار البطاقة عند الشراء.')}</li>
                <li>{t('لا يمكن تسجيل مشتريات أو تقسيط أو أي مصروف جديد عليها.')}</li>
                <li>{t('تجدها في قسم «البطاقات المحذوفة» أسفل صفحة البطاقات، ويمكنك استعادتها في أي وقت.')}</li>
              </ul>
            </section>
            <section aria-label={t('ما يبقى كما هو')} className="flex flex-col gap-1.5">
              <p className="font-semibold text-slate-800 dark:text-slate-100">{t('ما يبقى كما هو')}</p>
              <ul className="flex list-disc flex-col gap-1 ps-5 leading-6 text-slate-600 dark:text-slate-300">
                <li>{t('سجلها كاملاً: {0} عملية شراء، و{1} سداد، و{2} كشف حساب، و{3} خطة تقسيط نشطة.', [v.purchases, v.payments, v.statements, v.activePlans])}</li>
                <li>{t('لا يُحذف أي مصروف أو سداد، فلا تتغير أرصدة محافظك ولا الميزانية ولا التقارير.')}</li>
              </ul>
            </section>
            {owes && (
              <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3.5 dark:border-amber-500/30 dark:bg-amber-500/10" role="alert">
                <p className="flex items-start gap-2 font-semibold text-amber-950 dark:text-amber-50">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                  {Money.of(v.outstanding).isPositive() ? t('على البطاقة مبلغ مستحق — حذفها لا يلغيه.') : t('للبطاقة رصيد دائن — يبقى لك بعد حذفها.')}
                </p>
                <dl className="flex flex-col gap-1.5">
                  {Money.of(v.outstanding).isPositive() && (
                    <Row label={t('المستحق الكلي')}>
                      <MoneyText value={v.outstanding} />
                    </Row>
                  )}
                  {Money.of(v.overdue).isPositive() && (
                    <Row label={t('متأخر')} tone="danger">
                      <MoneyText value={v.overdue} />
                    </Row>
                  )}
                  {Money.of(v.dueNow).isPositive() && (
                    <Row label={t('مستحق الآن')}>
                      <MoneyText value={v.dueNow} />
                    </Row>
                  )}
                  {Money.of(v.scheduledInstallments).isPositive() && (
                    <Row label={t('أقساط مستقبلية')}>
                      <MoneyText value={v.scheduledInstallments} />
                    </Row>
                  )}
                  {Money.of(v.creditBalance).isPositive() && (
                    <Row label={t('رصيد دائن')}>
                      <MoneyText value={v.creditBalance} />
                    </Row>
                  )}
                </dl>
                <p className="leading-6 text-amber-900 dark:text-amber-100">
                  {t('تبقى البطاقة موقوفة حتى تُسوّى: يظل المستحق محسوباً في إجمالي المستحق ومواعيد السداد وخطة يوم القبض، وتستمر تذكيرات مواعيد السداد، ويمكنك السداد أو دفع الأقساط من صفحتها.')}
                </p>
                <label className="flex items-start gap-2 font-semibold text-amber-950 dark:text-amber-50">
                  <input type="checkbox" className="mt-1 size-4 accent-brand-600" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
                  {t('فهمت أن حذف البطاقة لا يلغي ما عليها، وأنني سأسدده من صفحتها.')}
                </label>
              </div>
            )}
            {!owes && (
              <p className="flex items-center gap-2 rounded-xl bg-slate-50 p-3 text-slate-600 dark:bg-slate-800/50 dark:text-slate-300">
                <Archive className="size-4 shrink-0 text-slate-400" aria-hidden />
                {t('لا يوجد مبلغ مستحق عليها، فستُؤرشف مع محفظتها.')}
              </p>
            )}
          </div>
        )}
      </Modal>
    </MoneyCurrency>
  );
}
