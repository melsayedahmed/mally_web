/**
 * Pending orders: buy / sell orders you placed with your broker that are not executed yet, so they can be followed in
 * the app — stock, quantity, target (limit) price, order date and optional expiry, with their status and an alert
 * when the market price comes near the target.
 *
 * The app records the orders only: it is not connected to a broker, it does not send, change, cancel or execute an
 * order, and it never learns by itself that one was executed. You mark it (optionally linking the purchase / sale you
 * recorded); an order past its expiry is marked expired.
 */
import { z } from 'zod';
import type { IsoDate } from '../dates';
import { FinanceDecimal } from '../money';
import { t } from '../i18n';
import { entityId, isoDate, optionalText } from '../validation/primitives';
import { sharePrice, shareQuantity } from './schemas';

export const PENDING_ORDER_SIDES = ['buy', 'sell'] as const;
export type PendingOrderSide = (typeof PENDING_ORDER_SIDES)[number];
export const PENDING_ORDER_STATUSES = ['pending', 'executed', 'cancelled', 'expired'] as const;
export type PendingOrderStatus = (typeof PENDING_ORDER_STATUSES)[number];
export const PENDING_ORDER_STATUS_LABELS: Readonly<Record<PendingOrderStatus, string>> = {
  pending: t('معلق'),
  executed: t('تم التنفيذ'),
  cancelled: t('ملغي'),
  expired: t('منتهي'),
};
/** The default distance (in %) at which "the price is near your target" is announced. */
export const PENDING_ORDER_DEFAULT_ALERT_PERCENT = '2';

const alertPercent = z
  .union([z.string(), z.number()], { error: t('نسبة التنبيه من 0 إلى 50') })
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,2}(\.\d{1,2})?$/.test(v) && Number(v) >= 0 && Number(v) <= 50, { error: t('نسبة التنبيه من 0 إلى 50') });
const optionalDate = z.preprocess((v) => (v === '' || v === undefined ? null : v), isoDate.nullable());
const requestId = z.preprocess((v) => (v === '' || v === undefined ? null : v), z.uuid().nullable()).optional().transform((v) => v ?? null);

/** A new pending order. */
export const pendingOrderSchema = z
  .object({
    assetId: entityId,
    side: z.enum(PENDING_ORDER_SIDES, { error: t('اختر شراء أو بيع') }),
    quantity: shareQuantity,
    targetPrice: sharePrice,
    orderDate: isoDate,
    expiresOn: optionalDate.optional().transform((v) => v ?? null),
    alertPercent: alertPercent.default(PENDING_ORDER_DEFAULT_ALERT_PERCENT),
    note: optionalText(300),
    requestId,
  })
  .superRefine((v, ctx) => {
    if (v.expiresOn && v.expiresOn < v.orderDate) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: t('تاريخ الانتهاء بعد تاريخ الأمر') });
  });
export type PendingOrderInput = z.output<typeof pendingOrderSchema>;

/** Change an order's terms (its stock and side stay). A new target or threshold re-arms its alert. */
export const pendingOrderUpdateSchema = z
  .object({
    quantity: shareQuantity,
    targetPrice: sharePrice,
    orderDate: isoDate,
    expiresOn: optionalDate.optional().transform((v) => v ?? null),
    alertPercent: alertPercent.default(PENDING_ORDER_DEFAULT_ALERT_PERCENT),
    note: optionalText(300),
  })
  .superRefine((v, ctx) => {
    if (v.expiresOn && v.expiresOn < v.orderDate) ctx.addIssue({ code: 'custom', path: ['expiresOn'], message: t('تاريخ الانتهاء بعد تاريخ الأمر') });
  });
export type PendingOrderUpdate = z.output<typeof pendingOrderUpdateSchema>;

/** Mark an order executed (optionally with the purchase / sale it became), cancelled, expired — or pending again. */
export const pendingOrderStatusSchema = z.object({
  status: z.enum(PENDING_ORDER_STATUSES, { error: t('حالة غير صالحة') }),
  transactionId: z.preprocess((v) => (v === '' || v === undefined ? null : v), entityId.nullable()).optional().transform((v) => v ?? null),
  date: optionalDate.optional().transform((v) => v ?? null),
});
export type PendingOrderStatusInput = z.output<typeof pendingOrderStatusSchema>;

export interface PendingOrder {
  id: number;
  portfolioId: number;
  portfolioName: string;
  assetId: number;
  assetName: string;
  symbol: string | null;
  side: PendingOrderSide;
  quantity: string;
  targetPrice: string;
  orderDate: IsoDate;
  expiresOn: IsoDate | null;
  status: PendingOrderStatus;
  statusDate: IsoDate | null;
  executedTransactionId: number | null;
  alertPercent: string;
  alertedAt: string | null;
  alertedPrice: string | null;
  alertedPriceDate: IsoDate | null;
  note: string | null;
  createdAt: string;
  /** The stock's current price (your latest, or the provider's) and how far it is from the target, in %. */
  current: { price: string; date: IsoDate; time: string | null; source: 'manual' | 'provider'; stale: boolean } | null;
  distancePercent: string | null;
  /** Pending and the current price is within the alert distance (or past the target, in the order's favour). */
  near: boolean;
  /** Quantity × target: what the order would cost / bring before fees. */
  value: string;
  /** A recorded purchase / sale of this stock and side since the order date that is not linked to an order yet. */
  suggestedTransactionId: number | null;
}

/**
 * The price is "near" a pending order's target: a buy is near when the price is at most `percent` % above the target
 * (or already at / below it); a sell when it is at most `percent` % below it (or already at / above it).
 */
export function pendingOrderNear(side: PendingOrderSide, target: string, price: string, percent: string): boolean {
  const p = new FinanceDecimal(price);
  const band = new FinanceDecimal(target).times(new FinanceDecimal(percent).dividedBy(100));
  return side === 'buy' ? p.lte(new FinanceDecimal(target).plus(band)) : p.gte(new FinanceDecimal(target).minus(band));
}

/** (price − target) ÷ target, percent with 2 decimals. */
export function pendingOrderDistance(target: string, price: string): string {
  return new FinanceDecimal(price).minus(target).dividedBy(target).times(100).toDecimalPlaces(2, FinanceDecimal.ROUND_HALF_UP).toFixed(2);
}
