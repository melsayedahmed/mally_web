/**
 * «حذف عملية الشراء نهائياً»: shows what deleting an installment purchase
 * would do — the expenses leaving the card, every payment of it reversed by
 * its own method (money back to each wallet once; a payment made without a
 * wallet touches no wallet), closed statements credited (their printed
 * balance stays) — or why it can't be deleted. Nothing changes until the user
 * confirms with a reason. Also «التراجع عن تسجيل المقدم» (same pattern).
 */
import { type InstallmentPlanDetail, type StatementCreditPreview, installmentDeleteSchema, installmentUndoDownPaymentSchema, type MoneyInput } from '@pfm/shared';
import { useNavigate } from 'react-router';
import { formatMoney as formatAmount } from '../../lib/money';
import { MoneyCurrency } from '../../lib/currency';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { ErrorState, SkeletonDetails } from '../../components/ui/States';
import { ApiError } from '../../lib/api';
import { formatShortDate } from '../../lib/format';
import { useEntityForm } from '../settings/useEntityForm';
import { useDeletePreview, useDownPaymentUndoPreview, useInstallmentMutations } from './hooks';
import { t } from '@pfm/shared';
import { orDash } from '../../lib/display';

export function DeletePurchaseModal({ plan, onClose }: { plan: InstallmentPlanDetail; onClose: () => void }) {
  const formatMoney = (v: MoneyInput) => formatAmount(v, { currency: plan.currency });
  const preview = useDeletePreview(plan.id);
  const { deletePurchase } = useInstallmentMutations();
  const navigate = useNavigate();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  // The plan no longer exists afterwards: back to its card.
  const onSubmit = submit(installmentDeleteSchema, (data) => deletePurchase.mutateAsync({ id: plan.id, reason: data.reason }), t('تم حذف عملية الشراء نهائياً وعكس آثارها المالية'), () =>
    navigate(`/credit-cards/${plan.cardId}`, { replace: true }),
  );
  const v = preview.data;
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={deletePurchase.isPending}
        title={t('حذف عملية الشراء نهائياً')}
        description={t('يُعكس كل أثر مالي لهذا الشراء وفق قواعد البطاقة: تُحذف مصروفات الشراء والفوائد والمصاريف، ويُتراجع عن كل سداد مرتبط به مرة واحدة، ثم تُحذف الخطة وجدولها نهائياً. لا يمكن التراجع عن الحذف.')}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={deletePurchase.isPending}>
              {t('رجوع')}
            </Button>
            <Button type="submit" form="purchase-delete-form" variant="danger" icon={<Trash2 className="size-4" />} loading={deletePurchase.isPending} disabled={!v?.canDelete}>
              {t('حذف نهائياً')}
            </Button>
          </>
        }
      >
        {preview.isLoading ? (
          <SkeletonDetails lines={2} />
        ) : preview.isError || !v ? (
          <ErrorState message={preview.error instanceof ApiError ? preview.error.message : t('تعذر تحميل تفاصيل الحذف')} onRetry={() => void preview.refetch()} />
        ) : (
          <form id="purchase-delete-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-3 dark:bg-slate-800/50">
              <Item label={t('الشراء')}>{v.description}</Item>
              <Item label={t('المبلغ الأصلي')}>
                <MoneyText value={v.purchaseAmount} />
              </Item>
              <Item label={t('البطاقة')}>{v.cardName}</Item>
              <Item label={t('الأقساط')}>
                {t('{0} ({1} مدفوع · {2} غير مدفوع)', [v.count, v.paidLines, v.unpaidLines])}
              </Item>
              <Item label={t('الفوائد')}>
                <MoneyText value={v.totalInterest} />
              </Item>
              <Item label={t('المصاريف')}>
                <MoneyText value={v.totalFees} />
              </Item>
            </dl>

            <section className="flex flex-col gap-2 text-sm" aria-label={t('ما سيحدث')}>
              <p className="font-semibold text-slate-800 dark:text-slate-100">{t('ما سيحدث عند الحذف')}</p>
              <ul className="flex list-disc flex-col gap-1 ps-5 text-slate-600 dark:text-slate-300">
                <li>{t('تُحذف من البطاقة مصروفات بقيمة {0} (الشراء والفوائد والمصاريف)، فيقل المستحق ويزيد الحد المتاح.', [formatMoney(v.expensesTotal)])}</li>
                <li>{t('تُلغى الأقساط غير المدفوعة ولا تظهر في المستحقات أو التذكيرات.')}</li>
                {v.reversals.length === 0 ? (
                  <li>{t('لا توجد مدفوعات مرتبطة بهذا الشراء.')}</li>
                ) : (
                  <li>
                    {t('يُتراجع عن')}{' '}{v.reversals.length === 1 ? t('سداد واحد') : t('{0} مدفوعات', [v.reversals.length])}{' '}{t('مرتبطة به:')}
                    <ul className="mt-1 flex flex-col gap-1">
                      {v.reversals.map((r, i) => (
                        <li key={i} className="flex flex-wrap items-center gap-x-2 text-xs">
                          <span>{r.lineTitle}</span>
                          <span className="num">{formatShortDate(r.date)}</span>
                          <MoneyText value={r.amount} className="font-semibold" />
                          <span className="text-slate-500">{r.method === 'external' ? t('بدون محفظة — لا تتأثر أي محفظة') : t('يعود إلى {0}', [r.fromWalletName ?? t('المحفظة')])}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                )}
                {v.walletRefunds.map((w) => (
                  <li key={w.walletName}>
                    {t('يعود {0} إلى «{1}» مرة واحدة.', [formatMoney(w.amount), w.walletName])}
                  </li>
                ))}
                <StatementCredits credits={v.statementCredits} />
                {Number(v.pooledPaid) > 0 && <li>{t('{0} مسدد بسداد عام للبطاقة: يبقى السداد على البطاقة (يُخصم من مستحقات أخرى أو يبقى رصيداً دائناً).', [formatMoney(v.pooledPaid)])}</li>}
                <li>{t('تُحذف الخطة وجدول أقساطها وسجلها من التطبيق نهائياً.')}</li>
              </ul>
            </section>

            {v.blockers.length > 0 && (
              <div className="flex flex-col gap-1.5 rounded-xl bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-100" role="alert">
                <p className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />{' '}{t('لا يمكن الحذف الآن — لم يتغير شيء')}
                </p>
                <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5">
                  {v.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}

            {v.canDelete && <TextField label={t('سبب الحذف')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />}
          </form>
        )}
      </Modal>
    </MoneyCurrency>
  );
}

/** Closed statements credited by the correction (their printed figures stay). */
function StatementCredits({ credits }: { credits: StatementCreditPreview[] }) {
  if (!credits.length) return null;
  return (
    <li>
      {t('كشوف مغلقة سبق أن فوترته: تبقى كما صدرت، ويُسجَّل لكل كشف رصيد دائن بقيمة ما فوتره:')}
      <ul className="mt-1 flex flex-col gap-1">
        {credits.map((c) => (
          <li key={c.statementId} className="flex flex-wrap items-center gap-x-2 text-xs">
            <span>{t('كشف {0}', [formatShortDate(c.periodEnd)])}</span>
            <MoneyText value={c.amount} className="font-semibold" />
          </li>
        ))}
      </ul>
    </li>
  );
}

/** «التراجع عن تسجيل المقدم»: what it would do, or why it can't; nothing changes until confirmed with a reason. */
export function UndoDownPaymentModal({ plan, onClose }: { plan: InstallmentPlanDetail; onClose: () => void }) {
  const formatMoney = (v: MoneyInput) => formatAmount(v, { currency: plan.currency });
  const preview = useDownPaymentUndoPreview(plan.id);
  const { undoDownPayment } = useInstallmentMutations();
  const { form, set, errors, submit } = useEntityForm({ reason: '' });
  const onSubmit = submit(installmentUndoDownPaymentSchema, (data) => undoDownPayment.mutateAsync({ id: plan.id, reason: data.reason }), t('تم التراجع عن تسجيل المقدم'), onClose);
  const v = preview.data;
  return (
    <MoneyCurrency currency={plan.currency}>
      <Modal
        open
        onClose={onClose}
        busy={undoDownPayment.isPending}
        title={t('التراجع عن تسجيل المقدم')}
        description={t('يعود مبلغ المقدم إلى المبلغ الممول وتحمله الأقساط التي لم تُفوتر بعد بنفس شروط الخطة. مبلغ الشراء والأقساط المفوترة والمدفوعة لا تتغير.')}
        footer={
          <>
            <Button variant="secondary" onClick={onClose} disabled={undoDownPayment.isPending}>
              {t('رجوع')}
            </Button>
            <Button type="submit" form="dp-undo-form" variant="danger" loading={undoDownPayment.isPending} disabled={!v?.canUndo}>
              {t('تأكيد التراجع')}
            </Button>
          </>
        }
      >
        {preview.isLoading ? (
          <SkeletonDetails lines={2} />
        ) : preview.isError || !v ? (
          <ErrorState message={preview.error instanceof ApiError ? preview.error.message : t('تعذر تحميل التفاصيل')} onRetry={() => void preview.refetch()} />
        ) : (
          <form id="dp-undo-form" noValidate onSubmit={onSubmit} className="flex flex-col gap-4">
            <dl className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-3 text-sm sm:grid-cols-3 dark:bg-slate-800/50">
              <Item label={t('المقدم')}>
                <MoneyText value={v.downPayment} />
              </Item>
              <Item label={t('الأقساط التي تحمله')}>{v.openInstallments}</Item>
              <Item label={t('القسط قبل / بعد')}>
                {v.regularBefore ? <MoneyText value={v.regularBefore} /> : '—'} ← {v.regularAfter ? <MoneyText value={v.regularAfter} /> : '—'}
              </Item>
              <Item label={t('فوائدها قبل / بعد')}>
                <MoneyText value={v.interestBefore} /> ← <MoneyText value={v.interestAfter} />
              </Item>
            </dl>
            <section className="flex flex-col gap-2 text-sm" aria-label={t('ما سيحدث')}>
              <ul className="flex list-disc flex-col gap-1 ps-5 text-slate-600 dark:text-slate-300">
                {v.reversals.length === 0 ? (
                  <li>{t('لا يوجد سداد مسجل على المقدم نفسه.')}</li>
                ) : (
                  v.reversals.map((r, i) => (
                    <li key={i}>
                      {t('يُتراجع عن سداد المقدم {0} بتاريخ {1}', [formatMoney(r.amount), formatShortDate(r.date)])} —{' '}
                      {r.method === 'external' ? t('بدون محفظة — لا تتأثر أي محفظة') : t('يعود إلى {0}', [r.fromWalletName ?? t('المحفظة')])}
                    </li>
                  ))
                )}
                <StatementCredits credits={v.statementCredits} />
                {Number(v.pooledPaid) > 0 && <li>{t('{0} مسدد بسداد عام للبطاقة: يبقى السداد على البطاقة (يُخصم من مستحقات أخرى أو يبقى رصيداً دائناً).', [formatMoney(v.pooledPaid)])}</li>}
              </ul>
            </section>
            {v.blockers.length > 0 && (
              <div className="flex flex-col gap-1.5 rounded-xl bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-500/10 dark:text-rose-100" role="alert">
                <p className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />{' '}{t('لا يمكن التراجع الآن — لم يتغير شيء')}
                </p>
                <ul className="flex list-disc flex-col gap-1 ps-5 text-xs leading-5">
                  {v.blockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            )}
            {v.canUndo && <TextField label={t('السبب')} required maxLength={300} value={form.reason} onChange={(e) => set('reason', e.target.value)} error={errors.reason} />}
          </form>
        )}
      </Modal>
    </MoneyCurrency>
  );
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="break-words font-semibold">{orDash(children)}</dd>
    </div>
  );
}
