/**
 * The portfolio's transaction history as a table: date and time, type, stock,
 * quantity × price, gross value, fees and taxes, net cash movement (signed,
 * from the portfolio's cash point of view), each sale's realized result, and
 * notes. Editing and deleting are safe: an edit reverses the original and
 * records the corrected entry, a delete reverses it — both keep the record,
 * replay the whole history and are refused if a later sale would oversell.
 * A note alone is edited in place (nothing financial changes).
 */
import { CLOUD_TRANSFER_TX_TYPES, INVESTMENT_FEE_CATEGORY_LABELS, INVESTMENT_TX_LABELS, type InvestmentPortfolioDetail, type InvestmentTransaction, type InvestmentTxType, Money } from '@pfm/shared';
import { formatMoney } from '../../lib/money';
import { BookOpenText, Cloud, History, NotebookPen, Pencil, Plus, Receipt, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { Badge } from '../../components/ui/Card';
import { filterControl, segment, segmented } from '../../components/ui/Filters';
import { Pager, usePaged } from '../../components/ui/Pager';
import { EmptyState } from '../../components/ui/States';
import { cn } from '../../lib/cn';
import { formatShortDate } from '../../lib/format';
import { ActionsMenu, ChangeText, formatPrice, formatQty } from './ui';
import { t as tl } from '@pfm/shared';

type Kind = 'all' | 'trades' | 'dividends' | 'capital' | 'costs' | 'subscriptions' | 'clouds';
const KIND_TYPES: Record<Exclude<Kind, 'all'>, InvestmentTxType[]> = {
  trades: ['buy', 'sell'],
  dividends: ['dividend'],
  capital: ['deposit', 'withdrawal'],
  costs: ['fee', 'tax'],
  subscriptions: ['subscription_payment', 'subscription_refund', 'rights_sale'],
  clouds: ['cloud_deposit', 'cloud_withdrawal'],
};
const KIND_LABELS: Record<Kind, string> = { all: tl('الكل'), trades: tl('شراء وبيع'), dividends: tl('توزيعات'), capital: tl('رأس المال'), costs: tl('رسوم وضرائب'), subscriptions: tl('اكتتابات'), clouds: tl('السحابات') };
/** Money coming into the portfolio's cash is positive (a subscription payment leaves cash for the held money; a refund returns it). */
const INFLOW: Record<InvestmentTxType, boolean> = {
  deposit: true,
  sell: true,
  dividend: true,
  withdrawal: false,
  buy: false,
  fee: false,
  tax: false,
  subscription_payment: false,
  subscription_refund: true,
  rights_sale: true,
  cloud_deposit: false,
  cloud_withdrawal: true,
};


export function TransactionsTable({
  detail,
  onRecord,
  onCorrect,
  onReverse,
  onNotes,
  onFeeCategory,
  onJournal,
  onHistory,
  initialAssetId,
}: {
  detail: InvestmentPortfolioDetail;
  onRecord: () => void;
  onCorrect: (t: InvestmentTransaction) => void;
  onReverse: (t: InvestmentTransaction) => void;
  /** Edit the note only (no reversal). */
  onNotes?: (t: InvestmentTransaction) => void;
  /** Classify a stand-alone fee (platform subscription, settlement, ...). */
  onFeeCategory?: (t: InvestmentTransaction) => void;
  /** Write a decision-journal note about this transaction. */
  onJournal?: (t: InvestmentTransaction) => void;
  /** Show the transaction's edit history (audit log). */
  onHistory?: (t: InvestmentTransaction) => void;
  /** Open filtered to one stock (e.g. from a journal entry). */
  initialAssetId?: number | null;
}) {
  const [kind, setKind] = useState<Kind>('all');
  const [assetId, setAssetId] = useState(initialAssetId ? String(initialAssetId) : '');
  const [showReversed, setShowReversed] = useState(false);
  const active = detail.portfolio.status === 'active';
  const sales = useMemo(() => new Map(detail.sales.map((s) => [s.transactionId, s])), [detail.sales]);
  const symbols = useMemo(() => new Map(detail.assets.map((a) => [a.id, a.symbol])), [detail.assets]);
  const navigate = useNavigate();
  const reversedCount = detail.transactions.filter((t) => t.reversedAt).length;
  const rows = detail.transactions.filter(
    (t) => (showReversed || !t.reversedAt) && (kind === 'all' || KIND_TYPES[kind].includes(t.type)) && (!assetId || String(t.assetId) === assetId),
  );
  const { visible, pager } = usePaged(rows, { initialSize: 25, resetKey: `${kind}|${assetId}|${showReversed}` });
  // A deleted (reversed) entry keeps only its history: it can't be edited again.
  // A cash ↔ cloud transfer is changed from its cloud (both sides together), never here.
  const menu = (t: InvestmentTransaction) => [
    ...(t.reversedAt
      ? []
      : CLOUD_TRANSFER_TX_TYPES.includes(t.type)
        ? [
            { key: 'cloud', label: tl('تُعدَّل أو تُعكس من صفحة السحابات'), icon: <Cloud />, onSelect: () => navigate('/investments/clouds') },
            ...(onNotes ? [{ key: 'notes', label: tl('تعديل الملاحظة فقط'), icon: <NotebookPen />, onSelect: () => onNotes(t) }] : []),
          ]
        : [
          { key: 'edit', label: tl('تعديل المبلغ أو التاريخ أو الكمية'), icon: <Pencil />, onSelect: () => onCorrect(t), disabled: !active },
          ...(onNotes ? [{ key: 'notes', label: tl('تعديل الملاحظة فقط'), icon: <NotebookPen />, onSelect: () => onNotes(t) }] : []),
          ...(onFeeCategory && t.type === 'fee' ? [{ key: 'fee-category', label: tl('نوع الرسوم'), icon: <NotebookPen />, onSelect: () => onFeeCategory(t) }] : []),
          ...(onJournal ? [{ key: 'journal', label: tl('ملاحظة عن القرار'), icon: <BookOpenText />, onSelect: () => onJournal(t) }] : []),
        ]),
    ...(onHistory ? [{ key: 'history', label: tl('سجل التعديلات'), icon: <History />, onSelect: () => onHistory(t) }] : []),
    ...(t.reversedAt || CLOUD_TRANSFER_TX_TYPES.includes(t.type) ? [] : [{ key: 'delete', label: tl('حذف (يبقى في السجل)'), icon: <Trash2 />, onSelect: () => onReverse(t), danger: true, disabled: !active }]),
  ];

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-2 px-4 pt-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 overflow-x-auto">
            <div className={cn(segmented, 'w-max')} role="radiogroup" aria-label={tl('نوع العملية')}>
              {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={cn(segment(kind === k), 'whitespace-nowrap')}>
                  {KIND_LABELS[k]}
                </button>
              ))}
            </div>
          </div>
          {active && (
            <Button size="sm" icon={<Plus className="size-4" />} onClick={onRecord} className="ms-auto">
              {tl('تسجيل عملية')}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label>
            <span className="sr-only">{tl('السهم')}</span>
            <select className={cn(filterControl, 'pe-7 text-xs')} value={assetId} onChange={(e) => setAssetId(e.target.value)}>
              <option value="">{tl('كل الأسهم')}</option>
              {detail.assets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {reversedCount > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
              <input type="checkbox" className="size-4 accent-brand-600" checked={showReversed} onChange={(e) => setShowReversed(e.target.checked)} />
              {tl('إظهار المحذوفة والمعدّلة ({0})', [reversedCount])}
            </label>
          )}
        </div>
        <p className="text-xs text-slate-500">{tl('عمليات سجّلتها بنفسك وليست أوامر منفذة لدى شركة سمسرة. صافي الحركة النقدية من منظور نقدية المحفظة: + دخل إليها، − خرج منها.')}</p>
      </div>

      {rows.length === 0 ? (
        <EmptyState compact icon={<Receipt />} title={tl('لا توجد عمليات')} description={detail.transactions.length ? tl('لا توجد عمليات بهذا التصنيف.') : tl('سجّل أول عملية شراء أو إضافة رأس مال.')} />
      ) : (
        <>
          {/* relative: the sr-only header labels (absolute) stay inside this scroller instead of widening the page. */}
          <div className="relative mt-3 hidden overflow-x-auto lg:block">
            <table className="w-full min-w-[960px] border-t border-slate-100 text-sm dark:border-slate-800">
              <caption className="sr-only">{tl('سجل عمليات المحفظة — المبالغ بالجنيه المصري')}</caption>
              <thead className="bg-slate-50/80 text-xs text-slate-500 dark:bg-slate-800/40 dark:text-slate-400">
                <tr>
                  <th className="whitespace-nowrap px-3 py-2.5 ps-5 text-start font-medium">{tl('التاريخ')}</th>
                  <th className="px-3 py-2.5 text-start font-medium">{tl('العملية')}</th>
                  <th className="px-3 py-2.5 text-start font-medium">{tl('السهم')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-end font-medium">{tl('الكمية × السعر')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-end font-medium">{tl('القيمة الإجمالية')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-end font-medium">{tl('رسوم وضرائب')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-end font-medium">{tl('صافي الحركة النقدية')}</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-end font-medium">{tl('ربح محقق')}</th>
                  <th className="w-10 px-3 py-2.5">
                    <span className="sr-only">{tl('إجراءات')}</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {visible.map((t) => {
                  const sale = sales.get(t.id);
                  const costs = Money.of(t.fees).plus(t.taxes);
                  return (
                    <tr key={t.id} className={cn(t.reversedAt && 'text-slate-400')}>
                      <td className="whitespace-nowrap px-3 py-2.5 ps-5">
                        <span>{formatShortDate(t.tradeDate)}</span>
                        {t.tradeTime && <span className="num block text-[11px] text-slate-500">{t.tradeTime}</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className={cn('font-semibold', t.reversedAt ? 'line-through' : 'text-slate-800 dark:text-slate-100')}>{INVESTMENT_TX_LABELS[t.type]}</span>
                        <span className="mt-0.5 flex flex-wrap gap-1">
                          {t.correctsId && <Badge tone="info">{tl('معدّلة')}</Badge>}
                          {t.reversedAt && <Badge tone="neutral">{tl('محذوفة')}</Badge>}
                          {t.walletName && <Badge tone="brand" dot={false}>{t.type === 'deposit' ? tl('من {0}', [t.walletName]) : tl('إلى {0}', [t.walletName])}</Badge>}
                          {t.feeCategory && <Badge tone="neutral" dot={false}>{INVESTMENT_FEE_CATEGORY_LABELS[t.feeCategory]}</Badge>}
                          {t.subscriptionId && (
                            <Link to={`/investments/subscriptions/applications/${t.subscriptionId}`} className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/50">
                              <Badge tone="info" dot={false}>
                                {tl('طلب اكتتاب')}
                              </Badge>
                            </Link>
                          )}
                        </span>
                        {(t.notes || t.reversalReason) && <span className="block max-w-56 truncate text-[11px] text-slate-500">{t.reversedAt ? tl('السبب: {0}', [t.reversalReason]) : t.notes}</span>}
                      </td>
                      <td className="px-3 py-2.5">
                        {t.assetName ? (
                          <>
                            <span className="block max-w-44 truncate">{t.assetName}</span>
                            {t.assetId && symbols.get(t.assetId) && (
                              <span className="num text-[11px] text-slate-500" dir="ltr">
                                {symbols.get(t.assetId)}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="num [direction:rtl] whitespace-nowrap px-3 py-2.5 text-end">{t.quantity && t.unitPrice ? <span dir="ltr">{`${formatQty(t.quantity)} × ${formatPrice(t.unitPrice)}`}</span> : '—'}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{formatMoney(t.grossAmount, { withCurrency: false })}</td>
                      <td className="num [direction:rtl] px-3 py-2.5 text-end">{costs.isZero() ? '—' : formatMoney(costs, { withCurrency: false })}</td>
                      <td className={cn('num [direction:rtl] px-3 py-2.5 text-end font-semibold', !t.reversedAt && (INFLOW[t.type] ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white'))}>
                        <span dir="ltr">
                          {INFLOW[t.type] ? '+' : '−'}
                          {formatMoney(t.netAmount, { withCurrency: false })}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-end font-semibold">{sale && !t.reversedAt ? <ChangeText value={sale.realized} bare className="justify-end" /> : <span className="text-slate-400">—</span>}</td>
                      <td className="px-3 py-2.5 pe-4 text-end">{(!t.reversedAt || onHistory) && <ActionsMenu label={tl('إجراءات {0} {1}', [INVESTMENT_TX_LABELS[t.type], formatShortDate(t.tradeDate)])} actions={menu(t)} />}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100 lg:hidden dark:divide-slate-800 dark:border-slate-800" aria-label={tl('سجل العمليات')}>
            {visible.map((t) => {
              const sale = sales.get(t.id);
              const costs = Money.of(t.fees).plus(t.taxes);
              return (
                <li key={t.id} className={cn('flex items-start gap-3 px-4 py-3', t.reversedAt && 'opacity-60')}>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-baseline justify-between gap-2">
                      <span className={cn('truncate font-semibold text-slate-900 dark:text-white', t.reversedAt && 'line-through')}>
                        {INVESTMENT_TX_LABELS[t.type]}
                        {t.feeCategory ? ` · ${INVESTMENT_FEE_CATEGORY_LABELS[t.feeCategory]}` : ''}
                        {t.assetName ? ` · ${t.assetName}` : ''}
                      </span>
                      <span className={cn('shrink-0 font-bold', INFLOW[t.type] ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white')}>
                        <span className="num">
                          {INFLOW[t.type] ? '+' : '−'}
                          {formatMoney(t.netAmount, { withCurrency: false })}
                        </span>{' '}
                        <span className="text-[0.72em] font-medium opacity-60">{tl('ج.م')}</span>
                      </span>
                    </p>
                    <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-slate-500">
                      <span>
                        {formatShortDate(t.tradeDate)}
                        {t.tradeTime ? <span className="num"> {t.tradeTime}</span> : null}
                      </span>
                      {t.quantity && t.unitPrice && (
                        <span className="num">
                          {formatQty(t.quantity)} × {formatPrice(t.unitPrice)}
                        </span>
                      )}
                      <span>
                        {tl('إجمالي')}{' '}<span className="num">{formatMoney(t.grossAmount, { withCurrency: false })}</span>
                      </span>
                      {!costs.isZero() && (
                        <span>
                          {tl('رسوم وضرائب')}{' '}<span className="num">{formatMoney(costs, { withCurrency: false })}</span>
                        </span>
                      )}
                    </p>
                    {sale && !t.reversedAt && (
                      <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500">
                        {tl('ربح محقق')}{' '}<ChangeText value={sale.realized} bare className="font-semibold" />
                      </p>
                    )}
                    <p className="mt-0.5 flex flex-wrap gap-1">
                      {t.correctsId && <Badge tone="info">{tl('معدّلة')}</Badge>}
                      {t.reversedAt && <Badge tone="neutral">{tl('محذوفة: {0}', [t.reversalReason])}</Badge>}
                    </p>
                    {t.notes && <p className="truncate text-xs text-slate-400">{t.notes}</p>}
                  </div>
                  {(!t.reversedAt || onHistory) && <ActionsMenu label={tl('إجراءات {0} {1}', [INVESTMENT_TX_LABELS[t.type], formatShortDate(t.tradeDate)])} actions={menu(t)} />}
                </li>
              );
            })}
          </ul>
          <Pager {...pager} className="mt-1" />
        </>
      )}
    </div>
  );
}

