/**
 * Shared pieces of the subscriptions area: status badges (application,
 * payment, allocation, refund, offering, verification), figure tiles that
 * say whether a value is actual, pending or an estimate, and the terms of an
 * offering. Every figure comes from the server; nothing is computed here
 * except the display.
 */
import {
  ALLOCATION_STATUS_LABELS,
  APPLICATION_STATE_GROUPS,
  APPLICATION_STATE_LABELS,
  type AllocationStatus,
  type ApplicationState,
  ELIGIBILITY_STATUS_LABELS,
  ENTITLEMENT_ROUNDING_LABELS,
  type EligibilityStatus,
  OFFERING_STATE_LABELS,
  OFFERING_TYPE_LABELS,
  OFFERING_VERIFICATION_LABELS,
  type OfferingState,
  type OfferingTerms,
  type OfferingType,
  type OfferingVerification,
  PAYMENT_STATUS_LABELS,
  type PaymentStatus,
  REFUND_STATUS_LABELS,
  type RefundStatus,
  formatNumber,
} from '@pfm/shared';
import { BadgeCheck, CircleDashed, ExternalLink, ShieldAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, type BadgeTone, MoneyText } from '../../../components/ui/Card';
import { cn } from '../../../lib/cn';
import { formatShortDate } from '../../../lib/format';
import { PriceText } from '../ui';
import { t } from '@pfm/shared';
import { orDash } from '../../../lib/display';

export const panel = 'rounded-2xl bg-white shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-900 dark:ring-slate-800';
/** A quantity without trailing zeros ("300.0000" → "300"). */
/** A quantity or ratio up to 4 decimals, grouped, trailing zeros dropped (display only). */
export const q4 = (v: string | null | undefined) => (v ? formatNumber(v, { maximumFractionDigits: 4 }) : '—');
export const dateText = (d: string | null | undefined) => (d ? formatShortDate(d) : '—');

const APP_TONES: Record<ApplicationState, BadgeTone> = {
  draft: 'neutral',
  awaiting_payment: 'warning',
  partially_paid: 'warning',
  paid: 'info',
  awaiting_allocation: 'info',
  partially_allocated: 'brand',
  fully_allocated: 'brand',
  zero_allocated: 'warning',
  rejected: 'danger',
  cancelled: 'neutral',
  refunded: 'success',
  completed: 'success',
};
export const ApplicationStateBadge = ({ state }: { state: ApplicationState }) => <Badge tone={APP_TONES[state]}>{APPLICATION_STATE_LABELS[state]}</Badge>;
export const applicationGroupOf = (s: ApplicationState) => APPLICATION_STATE_GROUPS[s];

const OFFERING_TONES: Record<OfferingState, BadgeTone> = {
  unscheduled: 'neutral',
  upcoming: 'info',
  open: 'success',
  awaiting_allocation: 'warning',
  allocation_announced: 'brand',
  completed: 'neutral',
  cancelled: 'danger',
};
export const OfferingStateBadge = ({ state }: { state: OfferingState }) => <Badge tone={OFFERING_TONES[state]}>{OFFERING_STATE_LABELS[state]}</Badge>;
export const OfferingTypeBadge = ({ type }: { type: OfferingType }) => (
  <Badge tone="neutral" dot={false}>
    {OFFERING_TYPE_LABELS[type]}
  </Badge>
);

/** Official / checked by you / unverified — with an icon, never colour alone. */
export function VerificationBadge({ v }: { v: OfferingVerification | 'unverified' | 'user_verified' }) {
  const Icon = v === 'unverified' ? ShieldAlert : BadgeCheck;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
        v === 'official' && 'bg-emerald-50 text-emerald-700 ring-emerald-200/70 dark:bg-emerald-500/10 dark:text-emerald-300 dark:ring-emerald-500/20',
        v === 'user_verified' && 'bg-sky-50 text-sky-700 ring-sky-200/70 dark:bg-sky-500/10 dark:text-sky-300 dark:ring-sky-500/20',
        v === 'unverified' && 'bg-amber-50 text-amber-800 ring-amber-200/70 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/20',
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {OFFERING_VERIFICATION_LABELS[v]}
    </span>
  );
}

const ELIGIBILITY_TONES: Record<EligibilityStatus, BadgeTone> = { unverified: 'warning', theoretical: 'info', confirmed: 'success' };
export const EligibilityBadge = ({ status }: { status: EligibilityStatus }) => <Badge tone={ELIGIBILITY_TONES[status]}>{ELIGIBILITY_STATUS_LABELS[status]}</Badge>;

const PAYMENT_TONES: Record<PaymentStatus, BadgeTone> = { unpaid: 'warning', partially_paid: 'warning', paid: 'success', covered: 'info' };
const ALLOCATION_TONES: Record<AllocationStatus, BadgeTone> = { not_announced: 'neutral', in_progress: 'info', none: 'warning', partial: 'brand', full: 'success' };
const REFUND_TONES: Record<RefundStatus, BadgeTone> = { not_applicable: 'neutral', pending: 'warning', partially_received: 'warning', received: 'success' };
export const PaymentBadge = ({ s }: { s: PaymentStatus }) => <Badge tone={PAYMENT_TONES[s]}>{PAYMENT_STATUS_LABELS[s]}</Badge>;
export const AllocationBadge = ({ s }: { s: AllocationStatus }) => <Badge tone={ALLOCATION_TONES[s]}>{ALLOCATION_STATUS_LABELS[s]}</Badge>;
export const RefundBadge = ({ s }: { s: RefundStatus }) => <Badge tone={REFUND_TONES[s]}>{REFUND_STATUS_LABELS[s]}</Badge>;

export type FigureKind = 'actual' | 'pending' | 'estimate';
const KIND_LABELS: Record<FigureKind, string> = { actual: t('فعلي'), pending: t('معلّق — ليس نقداً بعد'), estimate: t('تقديري') };

/** A labelled figure that says whether it is recorded money, pending, or an estimate. */
export function Figure({ label, kind = 'actual', children, note, className }: { label: string; kind?: FigureKind; children: ReactNode; note?: ReactNode; className?: string }) {
  return (
    <div className={cn('min-w-0 rounded-xl border px-3 py-2.5', kind === 'actual' ? 'border-slate-200/80 dark:border-slate-800' : 'border-dashed border-slate-300 bg-slate-50/70 dark:border-slate-700 dark:bg-slate-800/30', className)}>
      <dt className="flex items-center gap-1 text-[11px] font-medium text-slate-500">
        {kind !== 'actual' && <CircleDashed className="size-3 shrink-0" aria-hidden />}
        <span className="truncate">{label}</span>
        {kind !== 'actual' && <span className="sr-only">({KIND_LABELS[kind]})</span>}
      </dt>
      <dd className="mt-0.5 text-base font-bold text-slate-900 dark:text-white">{children}</dd>
      {note && <dd className="mt-0.5 text-[11px] leading-4 text-slate-500">{note}</dd>}
    </div>
  );
}
export const MoneyOrDash = ({ value }: { value: string | null | undefined }) => (value === null || value === undefined ? <span className="text-slate-400">—</span> : <MoneyText value={value} />);
export const Qty = ({ value, unit = t('سهم') }: { value: string | null | undefined; unit?: string }) =>
  value === null || value === undefined ? (
    <span className="text-slate-400">—</span>
  ) : (
    <span>
      <span className="num">{q4(value)}</span> <span className="text-[0.72em] font-medium opacity-60">{unit}</span>
    </span>
  );

/** The legend of the dashed (not actual) tiles. */
export const FigureLegend = () => (
  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
    <span className="inline-flex items-center gap-1">
      <span className="inline-block h-3 w-5 rounded border border-slate-300 dark:border-slate-700" aria-hidden />{' '}{t('مبالغ وأسهم مسجلة فعلاً')}
    </span>
    <span className="inline-flex items-center gap-1">
      <CircleDashed className="size-3" aria-hidden />{' '}{t('معلّقة أو تقديرية — لا تدخل في النقدية ولا في القيمة السوقية')}
    </span>
  </p>
);

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 py-1.5 last:border-0 dark:border-slate-800">
      <dt className="text-xs text-slate-500">{label}</dt>
      <dd className="text-end text-sm font-medium text-slate-800 dark:text-slate-100">{orDash(children)}</dd>
    </div>
  );
}

const yesNo = (v: boolean | null) => (v === null ? t('غير محدد في الشروط') : v ? t('نعم') : t('لا'));

/** The offering's terms as entered / published (empty terms say "not set", never a guess). */
export function OfferingTermsView({ o }: { o: OfferingTerms }) {
  const rights = o.offeringType === 'rights';
  return (
    <div className="grid gap-x-8 gap-y-1 md:grid-cols-2">
      <dl>
        <Row label={t('سعر الطرح للسهم')}>{o.offerPrice ? <PriceText value={o.offerPrice} /> : t('غير محدد')}</Row>
        <Row label={t('الحد الأدنى / الأقصى للكمية')}>
          {o.minQuantity || o.maxQuantity ? (
            <span className="num">
              {q4(o.minQuantity)} – {q4(o.maxQuantity)}
            </span>
          ) : (
            t('غير محدد')
          )}
        </Row>
        <Row label={t('مضاعف الكمية')}>{o.quantityStep ? <span className="num">{q4(o.quantityStep)}</span> : t('غير محدد')}</Row>
        <Row label={t('الحد الأدنى لقيمة الاكتتاب')}>{o.minAmount ? <MoneyText value={o.minAmount} /> : t('غير محدد')}</Row>
        {rights && (
          <>
            <Row label={t('نسبة الاكتتاب')}>{o.ratioNew && o.ratioBase ? <span className="num">{t('{0} سهم لكل {1}', [q4(o.ratioNew), q4(o.ratioBase)])}</span> : t('غير محددة')}</Row>
            <Row label={t('كسور الأسهم')}>{o.entitlementRounding ? ENTITLEMENT_ROUNDING_LABELS[o.entitlementRounding] : t('غير محددة في الشروط')}</Row>
            <Row label={t('أسهم إضافية (فائض)')}>{yesNo(o.excessAllowed)}</Row>
            <Row label={t('تداول الحقوق')}>
              {yesNo(o.rightsTradable)}
              {o.rightsSymbol && (
                <span className="num ms-1 text-xs text-slate-500" dir="ltr">
                  {o.rightsSymbol}
                </span>
              )}
            </Row>
            {(o.rightsTradingStart || o.rightsTradingEnd) && (
              <Row label={t('فترة تداول الحقوق')}>
                {dateText(o.rightsTradingStart)} – {dateText(o.rightsTradingEnd)}
              </Row>
            )}
          </>
        )}
      </dl>
      <dl>
        <Row label={t('الإعلان')}>{dateText(o.announcementDate)}</Row>
        {(o.exDate || o.recordDate || rights) && (
          <Row label={t('تاريخ الاستحقاق / القيد')}>
            {dateText(o.exDate)} / {dateText(o.recordDate)}
          </Row>
        )}
        <Row label={t('فترة الاكتتاب')}>
          {dateText(o.subscriptionStart)} – {dateText(o.subscriptionEnd)}
        </Row>
        <Row label={t('آخر موعد للدفع')}>{dateText(o.paymentDeadline)}</Row>
        <Row label={t('التخصيص المتوقع')}>{dateText(o.expectedAllocationDate)}</Row>
        <Row label={t('القيد / التداول المتوقع')}>{dateText(o.expectedListingDate)}</Row>
        <Row label={t('المصدر')}>
          {o.prospectusUrl ? (
            <a href={o.prospectusUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-brand-700 underline-offset-2 hover:underline dark:text-brand-300">
              {o.sourceName ?? t('الإعلان / نشرة الاكتتاب')}
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          ) : (
            (o.sourceName ?? t('لا يوجد مصدر مسجل'))
          )}
        </Row>
        <Row label={t('آخر تحقق')}>{dateText(o.verifiedOn)}</Row>
      </dl>
    </div>
  );
}
