/**
 * How a certificate's receipt state reads on screen (display only — the figures come from the API).
 * "Redeemed" is about the principal: a redeemed certificate may still be owed returns due on or before its
 * redemption date (shown as pending), while returns due after an early redemption are not paid
 * («لا يُصرف — استرداد مبكر») — unless the bank did pay one, which can still be recorded as an
 * exceptional receipt, the same receipt as any other.
 */
import { type CertificateListItem, type CertificateReturnItem, type IsoDate, certificateReturnOutstanding, t, today } from '@pfm/shared';
import { Badge, type BadgeTone } from '../../components/ui/Card';
import { StatusBadge } from '../settings/components';

type Counts = Pick<CertificateListItem, 'status' | 'outstandingCount' | 'receivedCount'>;

/** A return not received that will not be paid: due after an early redemption. */
export function isUnpaidAfterRedemption(r: Pick<CertificateReturnItem, 'status' | 'dueDate'>, redeemedDate: IsoDate | null): boolean {
  return r.status === 'expected' && redeemedDate !== null && !certificateReturnOutstanding(r, redeemedDate);
}

/** A return can be received once its due date has come (today or before): «استلام» shows only then. */
export const isReturnDue = (dueDate: IsoDate, on: IsoDate = today()) => dueDate <= on;

/** The returns that are (or were) to be received: received + still owed (the unpaid ones after an early redemption left out). */
export const returnsToReceive = (c: Counts) => c.receivedCount + c.outstandingCount;

/** A redeemed certificate's label: still owed a return, or fully settled. */
export function redeemedLabel(c: Counts): { label: string; tone: BadgeTone } {
  return c.outstandingCount > 0 ? { label: t('مستردة — عائد معلّق'), tone: 'warning' } : { label: t('مستردة بالكامل'), tone: 'neutral' };
}

export function CertificateStatusBadge({ c }: { c: Counts }) {
  if (c.status !== 'redeemed') return <StatusBadge domain="certificate" value={c.status} />;
  const { label, tone } = redeemedLabel(c);
  return <Badge tone={tone}>{label}</Badge>;
}
