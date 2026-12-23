import { INSTRUMENT_KIND_LABELS, Money } from '@pfm/shared';
import { Lock, Pencil, Tag as TagIcon, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import type { TagRef } from '@pfm/shared';
import { RecordTagsDialog } from '../tags/RecordTagsDialog';
import { TagList } from '../tags/ui';
import { Button } from '../../components/ui/Button';
import { MoneyText } from '../../components/ui/Card';
import { MoneyCurrency } from '../../lib/currency';
import { Modal } from '../../components/ui/Modal';
import { formatDate, formatTimestamp, formatWeekday } from '../../lib/format';
import { TX_CONFIG, type TxKind, type TxRow, refOf } from './config';
import { t } from '@pfm/shared';
import { orDash } from '../../lib/display';
import { cn } from '../../lib/cn';
import { DESKTOP_QUERY, useMediaQuery } from '../../lib/media';
import { ExpenseRefundsSection } from '../refunds/ExpenseRefunds';

const LINK_TEXT: Record<'association' | 'certificate' | 'freelance' | 'transfer' | 'expense_fee' | 'installment_plan' | 'debt' | 'asset', string> = {
  expense_fee: t('هذه رسوم عملية على مصروف وتُدار مع المصروف الأصلي: تتغير أو تُحذف معه.'),
  association: t('هذا المصروف ناتج عن قسط جمعية ويُدار من شاشة الجمعيات.'),
  transfer: t('هذا المصروف رسوم تحويل ويُدار من شاشة التحويلات: يتغير أو يُحذف مع التحويل.'),
  certificate: t('هذا الدخل ناتج عن عائد شهادة بنكية ويُدار من شاشة الشهادات.'),
  freelance: t('هذا الدخل تحصيل من مشروع فريلانس ويُدار من شاشة الفريلانس: التراجع عن التحصيل يحذفه.'),
  installment_plan: t('هذا المصروف جزء من خطة تقسيط على بطاقة ائتمان ويُدار من صفحة الخطة في البطاقات.'),
  debt: t('هذا المصروف فوائد ورسوم دفعة على قرض بالتقسيط ويُدار من صفحة الديون: يتغير أو يُحذف مع الدفعة.'),
  asset: t('هذا المصروف صيانة أو رسوم سداد على أصل ويُدار من صفحة الأصل: يُلغى مع السداد.'),
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <dt className="text-sm text-slate-500">{label}</dt>
      <dd className="text-end text-sm font-medium text-slate-800 dark:text-slate-100">{orDash(children)}</dd>
    </div>
  );
}

export function TransactionDetailsModal({
  kind,
  row,
  onClose,
  onEdit,
  onDelete,
}: {
  kind: TxKind;
  row: TxRow;
  onClose: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const cfg = TX_CONFIG[kind];
  const ref = refOf(row);
  const desktop = useMediaQuery(DESKTOP_QUERY);
  // The record's tags (kept here so a change shows at once) and the quick tags menu.
  const [tags, setTags] = useState<TagRef[]>(row.tags);
  const [tagging, setTagging] = useState(false);
  // A transfer fee: the operation it belongs to (transfer + fee); only the fee is an expense.
  const fee = 'transferAmount' in row && row.transferAmount !== null ? row : null;
  // An expense with its fee (the fee is its own linked expense row).
  const withFee = 'feeAmount' in row && Money.of(row.feeAmount).isPositive() ? row : null;
  // Every amount of the record is in its wallet's currency.
  return (
    <MoneyCurrency currency={row.currency}>
      <Modal
        open
        onClose={onClose}
        title={kind === 'income' ? t('تفاصيل الدخل') : t('تفاصيل المصروف')}
        size="sm"
        footer={
          row.linkedTo ? undefined : (
            <>
              <Button variant="secondary" icon={<Trash2 className="size-4" />} onClick={onDelete}>
                {t('حذف')}
              </Button>
              <Button icon={<Pencil className="size-4" />} onClick={onEdit}>
                {t('تعديل')}
              </Button>
            </>
          )
        }
      >
        <div className="mb-2 rounded-xl bg-slate-50 px-4 py-4 text-center dark:bg-slate-800/50">
          {!desktop && (
            // Phones and tablets (Claude Design): what it is, then the amount.
            <div className="mb-2 flex flex-col items-center gap-1.5">
              <span
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold',
                  kind === 'income' ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-400' : 'bg-rose-500/12 text-rose-700 dark:text-rose-400',
                )}
              >
                <span className={cn('size-1.5 rounded-full', kind === 'income' ? 'bg-emerald-500' : 'bg-rose-500')} aria-hidden />
                {kind === 'income' ? t('دخل') : t('مصروف')}
              </span>
              <p className="flex items-center gap-2 text-base font-extrabold text-slate-900 dark:text-white">
                {ref.color && <span className="size-2.5 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
                {ref.label}
              </p>
            </div>
          )}
          <MoneyText value={fee?.outgoingTotal ?? row.amount} className="text-2xl font-bold text-slate-900 dark:text-white" />
          {fee?.outgoingTotal && <p className="mt-0.5 text-xs text-slate-500">{t('إجمالي ما خرج من المحفظة')}</p>}
          {withFee && <p className="mt-0.5 text-xs text-slate-500">{t('مبلغ المصروف (بدون الرسوم)')}</p>}
          {'linkedTo' in row && row.linkedTo === 'expense_fee' && 'parentAmount' in row && row.parentAmount && (
            <p className="mt-0.5 text-xs text-slate-500">
              {t('رسوم على مصروف')}{' '}<MoneyText value={row.parentAmount} />
            </p>
          )}
          <p className="mt-1 text-xs text-slate-500">
            {formatWeekday(row.date)} · {formatDate(row.date)}
          </p>
          {!desktop && (
            <p className="mt-2 text-xs font-semibold text-slate-600 dark:text-slate-300">
              {kind === 'income' ? t('يزيد رصيد «{0}»', [row.walletName]) : t('يقلل رصيد «{0}»', [row.walletName])}
            </p>
          )}
        </div>
        {withFee && (
          <dl className="mb-2 divide-y divide-slate-100 rounded-xl border border-slate-100 px-3 dark:divide-slate-800 dark:border-slate-800">
            <Row label={t('مبلغ المصروف')}>
              <MoneyText value={withFee.amount} />
            </Row>
            <Row label={t('رسوم العملية (مصروف منفصل)')}>
              <MoneyText value={withFee.feeAmount} className="font-semibold" />
            </Row>
            <Row label={t('إجمالي الخصم من المحفظة')}>
              <MoneyText value={Money.of(withFee.amount).plus(withFee.feeAmount).toString()} className="font-semibold" />
            </Row>
          </dl>
        )}
        {fee && (
          <dl className="mb-2 divide-y divide-slate-100 rounded-xl border border-slate-100 px-3 dark:divide-slate-800 dark:border-slate-800">
            <Row label={t('مبلغ التحويل')}>
              <MoneyText value={fee.transferAmount!} />
            </Row>
            <Row label={t('رسوم التحويل (المصروف المحتسب)')}>
              <MoneyText value={row.amount} className="font-semibold" />
            </Row>
            {fee.outgoingTotal && (
              <Row label={t('إجمالي الخارج')}>
                <MoneyText value={fee.outgoingTotal} className="font-semibold" />
              </Row>
            )}
          </dl>
        )}
        <dl className="divide-y divide-slate-100 dark:divide-slate-800">
          <Row label={cfg.refLabel}>
            <span className="inline-flex items-center gap-2">
              {ref.color && <span className="size-2.5 rounded-full" style={{ backgroundColor: ref.color }} aria-hidden />}
              {ref.label}
            </span>
          </Row>
          <Row label={t('المحفظة')}>{row.walletName}</Row>
          {/* Paid in another currency (0142): what was paid and the bank's rate; the amount above is the wallet's. */}
          {'originalAmount' in row && row.originalAmount && row.originalCurrency && (
            <Row label={t('المبلغ الأصلي')}>
              <span dir="ltr" className="inline-flex items-center gap-1">
                <MoneyCurrency currency={row.originalCurrency}>
                  <MoneyText value={row.originalAmount} />
                </MoneyCurrency>
                <span className="font-normal text-slate-500">× {row.originalRate}</span>
              </span>
            </Row>
          )}
          {/* How it was paid or received: a record made without one (every older record) says so. */}
          <Row label={t('وسيلة الدفع')}>
            {row.instrumentName ? (
              <span>
                {row.instrumentName}
                {row.instrumentKind && <span className="font-normal text-slate-500"> · {INSTRUMENT_KIND_LABELS[row.instrumentKind]}</span>}
              </span>
            ) : (
              <span className="font-normal text-slate-400">{t('بدون وسيلة دفع')}</span>
            )}
          </Row>
          <Row label={t('الوسوم')}>
            <span className="flex flex-wrap items-center justify-end gap-1.5">
              {tags.length ? <TagList tags={tags} max={10} className="justify-end" /> : <span className="text-slate-400">{t('بدون وسوم')}</span>}
              <Button size="sm" variant="ghost" icon={<TagIcon className="size-3.5" />} onClick={() => setTagging(true)}>
                {tags.length ? t('تعديل') : t('إضافة')}
              </Button>
            </span>
          </Row>
          <Row label={t('ملاحظات')}>{row.notes ?? row.description ?? <span className="text-slate-400">—</span>}</Row>
          <Row label={t('تاريخ التسجيل')}>
            <span className="num text-xs">{formatTimestamp(row.createdAt)}</span>
          </Row>
          {row.updatedAt !== row.createdAt && (
            <Row label={t('آخر تعديل')}>
              <span className="num text-xs">{formatTimestamp(row.updatedAt)}</span>
            </Row>
          )}
        </dl>
        {/* Refunds of an ordinary expense (P1·S11): what came back, and recording one. */}
        {kind === 'expense' && !row.linkedTo && <ExpenseRefundsSection expense={{ id: row.id, date: row.date, currency: row.currency, walletId: row.walletId, categoryName: ref.name }} />}
        {row.linkedTo && (
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
            <Lock className="mt-0.5 size-3.5 shrink-0" />
            {kind === 'income' && row.linkedTo === 'association' ? t('هذا الدخل استلام من جمعية ويُدار من شاشة الجمعيات: حذف الاستلام يحذفه.') : LINK_TEXT[row.linkedTo]}
          </p>
        )}
      </Modal>
      {tagging && <RecordTagsDialog kind={kind} record={{ id: row.id, tags }} onClose={() => setTagging(false)} onChange={setTags} />}
    </MoneyCurrency>
  );
}
