import {
  CERTIFICATE_RATE_TYPE_LABELS,
  CERTIFICATE_RECORDED_RATE_TYPES,
  type CertificateDetail,
  type CertificateListItem,
  type CertificateReturnItem,
  Money,
  PAYOUT_FREQUENCY_LABELS,
  certificateReturnLabel,
} from '@pfm/shared';
import { formatMoney } from '../lib/money';
import { CalendarClock, Info, Landmark, Pencil, Plus, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { Badge, Card, CardHeader, ExactAmountText, MoneyText } from '../components/ui/Card';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { type Column, DataTable } from '../components/ui/DataTable';
import { Modal } from '../components/ui/Modal';
import { EmptyState, ErrorState, Skeleton, Spinner } from '../components/ui/States';
import { useToast } from '../components/ui/Toast';
import { CertificateFormModal, RateChangeModal, ReceiveReturnModal, RedeemModal } from '../features/certificates/forms';
import { useCertificate, useCertificateMutations, useCertificates } from '../features/certificates/hooks';
import { StatusBadge } from '../features/settings/components';
import { StatTile } from '../features/transactions/charts';
import { ApiError } from '../lib/api';
import { cn } from '../lib/cn';
import { formatDate, formatShortDate, trimDecimal } from '../lib/format';

function daysText(days: number) {
  if (days < 0) return `منذ ${-days} يوم`;
  if (days === 0) return 'اليوم';
  return `${days} يوم`;
}

/** When returns are paid during the year: every month, the listed months, or once with the principal. */
function payoutMonthsText(c: CertificateListItem) {
  if (c.payoutFrequency === 'monthly') return 'كل شهر';
  if (c.payoutFrequency === 'at_maturity') return 'مرة واحدة مع الاستحقاق';
  return c.returnMonths.join(' · ');
}

/** The rate from issue, then each change: when it applies and at what rate. */
function RateTimeline({ c, onRemove }: { c: CertificateDetail; onRemove: (changeId: number) => void }) {
  const recorded = CERTIFICATE_RECORDED_RATE_TYPES.includes(c.rateType);
  const floating = c.rateType === 'floating';
  const rows = [
    { id: 0, from: c.issueDate, rate: c.annualRatePercent, reference: c.referenceRatePercent, notes: c.rateType === 'declining' ? 'السنة 1' : 'عند الإصدار' },
    ...c.rateChanges.map((x, i) => ({
      id: x.id,
      from: x.effectiveDate,
      rate: x.ratePercent,
      reference: x.referenceRatePercent,
      notes: c.rateType === 'declining' ? `السنة ${i + 2}` : (x.notes ?? ''),
    })),
  ];
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
      <table className="w-full min-w-[420px] text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/50">
          <tr>
            <th className="px-3 py-2 text-start font-medium">يسري من</th>
            {floating && <th className="px-3 py-2 text-end font-medium">السعر المرجعي</th>}
            <th className="px-3 py-2 text-end font-medium">العائد السنوي</th>
            <th className="px-3 py-2 text-start font-medium" />
            {recorded && <th className="px-3 py-2" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
              <td className="num px-3 py-2">{formatShortDate(r.from)}</td>
              {floating && <td className="num px-3 py-2 text-end">{r.reference ? `${trimDecimal(r.reference)}%` : '—'}</td>}
              <td className="num px-3 py-2 text-end font-semibold">{trimDecimal(r.rate)}%</td>
              <td className="px-3 py-2 text-xs text-slate-500">{r.notes}</td>
              {recorded && (
                <td className="px-3 py-2 text-end">
                  {r.id !== 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label="حذف التغيير"
                      title="حذف التغيير (يُعاد حساب العوائد غير المستلمة)"
                      icon={<Trash2 className="size-4" />}
                      onClick={() => onRemove(r.id)}
                    />
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DetailsModal({ id, onClose, onEdit, onDelete }: { id: number; onClose: () => void; onEdit: (c: CertificateListItem) => void; onDelete: (c: CertificateListItem) => void }) {
  const q = useCertificate(id);
  const toast = useToast();
  const { unreceive, unredeem, removeRateChange } = useCertificateMutations();
  const [receiving, setReceiving] = useState<CertificateReturnItem | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  const [changingRate, setChangingRate] = useState(false);
  const c = q.data;

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر تنفيذ العملية');
    }
  };

  return (
    <>
      <Modal
        open
        onClose={onClose}
        size="lg"
        title={c ? `شهادة ${c.certificateNumber}${c.bankName ? ` — ${c.bankName}` : ''}` : 'الشهادة'}
        footer={
          c && (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={() => onDelete(c)}>
                حذف
              </Button>
              <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => onEdit(c)}>
                تعديل
              </Button>
              {c.redeemedDate ? (
                <Button variant="secondary" icon={<Undo2 className="size-4" />} onClick={() => run(() => unredeem.mutateAsync(c.id), 'تم إلغاء الاسترداد')}>
                  إلغاء استرداد الأصل
                </Button>
              ) : (
                <Button onClick={() => setRedeeming(true)} aria-label="تسجيل استلام أصل الشهادة">
                  <span className="sm:hidden">استلام الأصل</span>
                  <span className="hidden sm:inline">تسجيل استلام أصل الشهادة</span>
                </Button>
              )}
            </>
          )
        }
      >
        {q.isPending ? (
          <Spinner />
        ) : q.isError || !c ? (
          <ErrorState message="تعذر التحميل" onRetry={() => q.refetch()} />
        ) : (
          <div className="flex flex-col gap-4 text-sm">
            <div className="grid grid-cols-2 gap-3 rounded-xl bg-slate-50 p-4 sm:grid-cols-4 dark:bg-slate-800/50">
              {[
                { l: 'الأصل', v: <MoneyText value={c.principal} /> },
                { l: certificateReturnLabel(c.payoutFrequency), v: <ExactAmountText value={c.periodicReturn} /> },
                { l: 'إجمالي العائد', v: <MoneyText value={c.totalReturn} /> },
                { l: 'الإجمالي عند الاستحقاق', v: <MoneyText value={c.totalReceived} /> },
              ].map((x) => (
                <div key={x.l}>
                  <p className="text-xs text-slate-500">{x.l}</p>
                  <p className="font-bold text-slate-900 dark:text-white">{x.v}</p>
                </div>
              ))}
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
              <dt className="text-slate-500">نوع العائد</dt>
              <dd>{CERTIFICATE_RATE_TYPE_LABELS[c.rateType]}</dd>
              <dt className="text-slate-500">{c.rateType === 'fixed' ? 'العائد السنوي' : 'العائد الحالي'}</dt>
              <dd className="num">{trimDecimal(c.currentRatePercent)}%</dd>
              {c.rateType !== 'fixed' && (
                <>
                  <dt className="text-slate-500">متوسط العائد على المدة</dt>
                  <dd className="num">{trimDecimal(c.averageRatePercent)}%</dd>
                </>
              )}
              {c.rateType === 'floating' && (
                <>
                  <dt className="text-slate-500">الهامش فوق السعر المرجعي</dt>
                  <dd className="num">{trimDecimal(c.rateMarginPercent!)}%</dd>
                </>
              )}
              <dt className="text-slate-500">المدة</dt>
              <dd>{c.durationYears} سنة</dd>
              <dt className="text-slate-500">الإصدار</dt>
              <dd>{formatDate(c.issueDate)}</dd>
              <dt className="text-slate-500">الاستحقاق</dt>
              <dd>{formatDate(c.maturityDate)}</dd>
              <dt className="text-slate-500">المتبقي</dt>
              <dd className="flex items-center gap-2">
                {daysText(c.daysRemaining)} <StatusBadge domain="certificate" value={c.status} />
              </dd>
              <dt className="text-slate-500">دورية صرف العائد</dt>
              <dd>
                {PAYOUT_FREQUENCY_LABELS[c.payoutFrequency]} · <span className="num">{c.payoutsCount}</span> صرفة
              </dd>
              <dt className="text-slate-500">شهور العائد</dt>
              <dd className="num">{payoutMonthsText(c)}</dd>
              {c.redeemedDate && (
                <>
                  <dt className="text-slate-500">استلام الأصل</dt>
                  <dd>
                    {formatDate(c.redeemedDate)} ← {c.redemptionWalletName}
                    {c.maturityIncomeAmount && (
                      <span className="block text-xs text-slate-500">
                        + متحصلات أخرى <MoneyText value={c.maturityIncomeAmount} />
                      </span>
                    )}
                  </dd>
                </>
              )}
              <dt className="text-slate-500">محفظة استلام العائد</dt>
              <dd>{c.returnWalletName ?? <span className="text-slate-400">تُختار عند الاستلام</span>}</dd>
              <dt className="text-slate-500">محفظة استلام الأصل</dt>
              <dd>{c.maturityWalletName ?? <span className="text-slate-400">تُختار عند الاسترداد</span>}</dd>
            </dl>
            {(() => {
              const next = c.returns.find((r) => r.status === 'expected');
              if (!next) return null;
              return (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-brand-100 bg-brand-50/60 p-3 dark:border-brand-900/50 dark:bg-brand-950/30">
                  <span className="text-sm">
                    <span className="block text-xs text-slate-500">الدفعة المتوقعة التالية — العائد {next.sequence}</span>
                    <span className="font-semibold">
                      <MoneyText value={next.amount} /> · {formatDate(next.dueDate)}
                    </span>
                    <span className="block text-xs text-slate-500">إلى {next.destinationWalletName ?? 'محفظة تُختار عند الاستلام'} — متوقع فقط حتى تأكيد الاستلام</span>
                  </span>
                  <Button size="sm" onClick={() => setReceiving(next)}>
                    استلام العائد
                  </Button>
                </div>
              );
            })()}
            {c.rateType !== 'fixed' && (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs leading-5 text-slate-500">
                    {c.rateType === 'declining'
                      ? 'نسبة كل سنة محددة مسبقاً؛ تُعدل من «تعديل» قبل استلام أي عائد.'
                      : 'كل تغيير يسري من أول شهر عائد يبدأ في تاريخه أو بعده. العوائد المتوقعة بعد آخر تغيير محسوبة على آخر نسبة معروفة.'}
                  </p>
                  {CERTIFICATE_RECORDED_RATE_TYPES.includes(c.rateType) && (
                    <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setChangingRate(true)}>
                      تسجيل تغيير في النسبة
                    </Button>
                  )}
                </div>
                <RateTimeline c={c} onRemove={(changeId) => run(() => removeRateChange.mutateAsync({ id: c.id, changeId }), 'تم حذف التغيير وإعادة حساب العوائد')} />
              </div>
            )}
            <div className="overflow-x-auto rounded-xl border border-slate-100 dark:border-slate-800">
              <table className="w-full min-w-[700px] text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/50">
                  <tr>
                    <th className="px-3 py-2 text-start font-medium">#</th>
                    <th className="px-3 py-2 text-start font-medium">الموعد</th>
                    <th className="px-3 py-2 text-end font-medium">المتوقع</th>
                    <th className="px-3 py-2 text-end font-medium">الفعلي</th>
                    <th className="px-3 py-2 text-end font-medium">الفرق</th>
                    <th className="px-3 py-2 text-start font-medium">المحفظة</th>
                    <th className="px-3 py-2 text-start font-medium">الاستلام</th>
                    <th className="px-3 py-2 text-start font-medium">الحالة</th>
                    <th className="px-3 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {c.returns.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="num px-3 py-2 text-slate-500">{r.sequence}</td>
                      <td className="num px-3 py-2">{formatShortDate(r.dueDate)}</td>
                      <td className="px-3 py-2 text-end">
                        <MoneyText value={r.amount} />
                      </td>
                      <td className="px-3 py-2 text-end">{r.actualAmount ? <MoneyText value={r.actualAmount} className="font-semibold" /> : '—'}</td>
                      <td className="px-3 py-2 text-end">{r.difference ? <MoneyText value={r.difference} signed colored /> : '—'}</td>
                      <td className="px-3 py-2 text-xs">
                        {r.status === 'received' ? (
                          r.receiptMethod === 'no_wallet' ? (
                            <Badge tone="neutral" dot={false}>
                              بدون محفظة
                            </Badge>
                          ) : (
                            r.walletName
                          )
                        ) : (
                          <span className="text-slate-400">{r.destinationWalletName ?? '—'}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs text-slate-500">
                        {r.receivedDate ? (
                          <>
                            {formatShortDate(r.receivedDate)}
                            {r.incomeTransactionId !== null ? (
                              <span className="num block text-[10px] text-slate-400" title="رقم معاملة الدخل">
                                مرجع #{r.incomeTransactionId}
                              </span>
                            ) : (
                              <span className="block text-[10px] text-slate-400">لم يُضف لأي محفظة</span>
                            )}
                          </>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge domain="certificateReturn" value={r.status} />
                      </td>
                      <td className="px-3 py-2 text-end">
                        {r.status === 'expected' ? (
                          <Button size="sm" variant="secondary" onClick={() => setReceiving(r)}>
                            استلام
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            aria-label="إلغاء الاستلام"
                            title={r.receiptMethod === 'no_wallet' ? 'إلغاء الاستلام' : 'إلغاء الاستلام (يحذف الدخل المرتبط)'}
                            icon={<Undo2 className="size-4" />}
                            onClick={() => run(() => unreceive.mutateAsync({ id: c.id, returnId: r.id }), 'تم إلغاء استلام العائد')}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </Modal>
      {receiving && c && <ReceiveReturnModal certificate={c} ret={receiving} onClose={() => setReceiving(null)} />}
      {redeeming && c && <RedeemModal certificate={c} onClose={() => setRedeeming(false)} />}
      {changingRate && c && <RateChangeModal certificate={c} onClose={() => setChangingRate(false)} />}
    </>
  );
}

export function CertificatesPage() {
  const toast = useToast();
  const q = useCertificates();
  const { remove } = useCertificateMutations();
  const [form, setForm] = useState<{ certificate?: CertificateListItem } | null>(null);
  // A reminder link (/certificates?certificate=12) opens that certificate directly.
  const [searchParams] = useSearchParams();
  const [detailsId, setDetailsId] = useState<number | null>(() => Number(searchParams.get('certificate')) || null);
  const [receiving, setReceiving] = useState<{
    certificate: CertificateListItem;
    ret: { id: number; sequence: number; dueDate: string; amount: string; destinationWalletId: number | null };
  } | null>(null);
  const [toDelete, setToDelete] = useState<CertificateListItem | null>(null);

  if (q.isPending) {
    return (
      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Card key={i} className="px-5 py-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="mt-3 h-7 w-28" />
          </Card>
        ))}
      </div>
    );
  }
  if (q.isError) {
    return (
      <Card>
        <ErrorState message={q.error instanceof ApiError ? q.error.message : 'حدث خطأ غير متوقع'} onRetry={() => q.refetch()} />
      </Card>
    );
  }

  const { certificates, summary: s, upcomingReturns, upcomingTotal } = q.data;
  const confirmDelete = async () => {
    if (!toDelete) return;
    try {
      await remove.mutateAsync(toDelete.id);
      toast.success('تم حذف الشهادة');
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : 'تعذر الحذف');
    }
    setToDelete(null);
  };

  const columns: Column<CertificateListItem>[] = [
    {
      key: 'number',
      header: 'الشهادة',
      sortValue: (c) => c.certificateNumber,
      render: (c) => (
        <span className="flex flex-col">
          <span className="font-medium text-slate-800 dark:text-slate-100">{c.certificateNumber}</span>
          <span className="text-[11px] text-slate-400">
            {c.bankName ?? '—'} · {trimDecimal(c.currentRatePercent)}%{c.rateType === 'fixed' ? '' : ` ${CERTIFICATE_RATE_TYPE_LABELS[c.rateType].replace('عائد ', '')}`} · {c.durationYears} سنة
          </span>
        </span>
      ),
    },
    { key: 'principal', header: 'الأصل', align: 'end', compare: (a, b) => Money.of(a.principal).compare(b.principal), render: (c) => <MoneyText value={c.principal} className="font-semibold" /> },
    {
      key: 'periodic',
      header: 'العائد الدوري',
      align: 'end',
      hideOnMobile: true,
      render: (c) => (
        <span className="flex flex-col items-end">
          <ExactAmountText value={c.periodicReturn} />
          <span className="text-[11px] text-slate-400">{PAYOUT_FREQUENCY_LABELS[c.payoutFrequency]}</span>
        </span>
      ),
    },
    {
      key: 'total',
      header: 'إجمالي العائد',
      align: 'end',
      hideOnMobile: true,
      render: (c) => (
        <span className="flex flex-col items-end">
          <MoneyText value={c.totalReturn} />
          <span className="text-[11px] text-slate-400">
            مستلم <MoneyText value={c.receivedTotal} /> ({c.receivedCount}/{c.returnsCount})
          </span>
        </span>
      ),
    },
    { key: 'value', header: 'عند الاستحقاق', align: 'end', hideOnMobile: true, render: (c) => <MoneyText value={c.totalReceived} /> },
    {
      key: 'maturity',
      header: 'الاستحقاق',
      sortValue: (c) => c.maturityDate,
      render: (c) => (
        <span className="flex flex-col">
          <span className="num">{formatShortDate(c.maturityDate)}</span>
          <span className="text-[11px] text-slate-400">{daysText(c.daysRemaining)}</span>
        </span>
      ),
    },
    { key: 'status', header: 'الحالة', sortValue: (c) => c.status, render: (c) => <StatusBadge domain="certificate" value={c.status} /> },
    {
      key: 'actions',
      header: '',
      align: 'end',
      render: (c) => (
        <div className="flex justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" aria-label="تعديل" title="تعديل" onClick={() => setForm({ certificate: c })} icon={<Pencil className="size-4" />} />
          <Button size="sm" variant="ghost" aria-label="حذف" title="حذف" onClick={() => setToDelete(c)} icon={<Trash2 className="size-4" />} />
        </div>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="flex max-w-3xl items-start gap-2 text-sm leading-6 text-slate-500">
          <Info className="mt-1 size-4 shrink-0 text-brand-600" />
          الشهادة أصل استثماري. يُصرف العائد حسب دورية الشهادة (شهري، ربع سنوي، نصف سنوي، سنوي، أو في نهاية المدة): عائد كل صرفة = الأصل × العائد السنوي × أشهر الصرفة ÷ 12، ويُسجل دخلاً تحت «عائد شهادات» فقط عند استلامه فعلياً. العائد ثابت أو متغير أو مرتبط بسعر المركزي أو متناقص؛ عند تغير النسبة يُعاد حساب العوائد التي لم تُستلم فقط.
        </p>
        <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
          شهادة جديدة
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 xl:grid-cols-4">
        <StatTile label="إجمالي الأصول">
          <MoneyText value={s.totalPrincipal} />
        </StatTile>
        <StatTile label="إجمالي العوائد المتوقعة">
          <MoneyText value={s.totalExpectedReturns} />
        </StatTile>
        <StatTile label="إجمالي القيمة عند الاستحقاق">
          <MoneyText value={s.totalMaturityValue} />
        </StatTile>
        <StatTile label="عوائد خلال 90 يوماً" hint={<><span className="num">{upcomingReturns.filter((r) => !r.overdue).length}</span> عائد قادم</>}>
          <MoneyText value={upcomingTotal} />
        </StatTile>
      </div>
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3 xl:grid-cols-5">
        <StatTile label="إجمالي العائد السنوي" hint="عائد سنة للشهادات القائمة، أياً كانت دورية الصرف">
          <ExactAmountText value={s.totalAnnualReturn} />
        </StatTile>
        <StatTile label="المستلم فعلياً" hint="من العوائد المسجلة كمستلمة">
          <MoneyText value={s.totalReceivedReturns} />
        </StatTile>
        <StatTile label="نشطة">
          <span className="num">{s.activeCount}</span>
        </StatTile>
        <StatTile label="قريبة الاستحقاق" hint="خلال 90 يوماً">
          <span className={cn('num', s.nearMaturityCount > 0 && 'text-amber-600')}>{s.nearMaturityCount}</span>
        </StatTile>
        <StatTile label="مستحقة">
          <span className="num">{s.maturedCount}</span>
        </StatTile>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card>
          <CardHeader title="الشهادات" subtitle="الحالة تُحسب من الأيام المتبقية حتى الاستحقاق" />
          <DataTable
            rows={certificates}
            columns={columns}
            rowKey={(c) => c.id}
            searchText={(c) => `${c.certificateNumber} ${c.bankName ?? ''}`}
            searchPlaceholder="بحث برقم الشهادة أو البنك…"
            onRowClick={(c) => setDetailsId(c.id)}
            empty={
              <EmptyState
                icon={<Landmark className="size-7" />}
                title="لا توجد شهادات"
                description="أضف شهاداتك لتتابع عوائدها ومواعيد استحقاقها."
                action={
                  <Button icon={<Plus className="size-4" />} onClick={() => setForm({})}>
                    شهادة جديدة
                  </Button>
                }
              />
            }
          />
        </Card>

        <Card>
          <CardHeader title="العوائد القادمة" subtitle="المتأخرة أولاً ثم الأقرب" />
          {upcomingReturns.length === 0 ? (
            <EmptyState icon={<CalendarClock className="size-7" />} title="لا توجد عوائد قادمة" />
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-slate-800">
              {upcomingReturns.map((r) => {
                const cert = certificates.find((c) => c.id === r.certificateId)!;
                return (
                  <li key={r.returnId} className="flex items-center gap-3 px-5 py-3 text-sm">
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium text-slate-800 dark:text-slate-100">
                        {r.certificateNumber} · العائد {r.sequence}
                        {r.destinationWalletName && <span className="ms-1 text-xs font-normal text-slate-500">← {r.destinationWalletName}</span>}
                      </span>
                      <span className="flex items-center gap-1.5 text-xs text-slate-500">
                        {formatShortDate(r.dueDate)}
                        {r.overdue && <Badge tone="warning">لم يُستلم</Badge>}
                      </span>
                    </span>
                    <MoneyText value={r.expectedAmount} className="font-semibold" />
                    <Button size="sm" variant="secondary" onClick={() => setReceiving({ certificate: cert, ret: { id: r.returnId, sequence: r.sequence, dueDate: r.dueDate, amount: r.expectedAmount, destinationWalletId: r.destinationWalletId } })}>
                      استلام
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      {form && <CertificateFormModal key={form.certificate?.id ?? 'new'} certificate={form.certificate} onClose={() => setForm(null)} />}
      {receiving && <ReceiveReturnModal certificate={receiving.certificate} ret={receiving.ret} onClose={() => setReceiving(null)} />}
      {detailsId !== null && (
        <DetailsModal
          id={detailsId}
          onClose={() => setDetailsId(null)}
          onEdit={(c) => {
            setDetailsId(null);
            setForm({ certificate: c });
          }}
          onDelete={(c) => {
            setDetailsId(null);
            setToDelete(c);
          }}
        />
      )}
      <ConfirmDialog
        open={!!toDelete}
        title="حذف الشهادة"
        message={
          toDelete
            ? `سيتم حذف الشهادة ${toDelete.certificateNumber} (${formatMoney(toDelete.principal)})${toDelete.receivedCount ? ` مع ${toDelete.receivedCount} عائد مستلم والدخل المرتبط به` : ''}.`
            : ''
        }
        confirmLabel="حذف"
        busy={remove.isPending}
        onConfirm={confirmDelete}
        onCancel={() => setToDelete(null)}
      />
    </div>
  );
}
