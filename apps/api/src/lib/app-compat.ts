/**
 * Installed phone apps that predate a wallet movement kind (P1·S12).
 *
 * The Android/iPhone builds released before P1 («Mally/1.0 …» user agent) read every movement's kind strictly: one
 * kind they don't know (a merge's consolidation adjustment, an expense refund) fails the whole home page, the month's
 * movements and the wallet statement. Those builds are sent only the movements they know; every balance, running
 * balance and total is still the server's own, unchanged, so nothing they show is wrong — a merge adjustment or a
 * refund line is simply not listed until the app is updated. Newer builds read unknown kinds safely and announce
 * themselves with another version, so they (and the web) get every movement.
 */
import type { FastifyRequest } from 'fastify';
import type { WalletMovementKind } from '@pfm/shared';

/** The kinds the «Mally/1.0» builds know (their MovementKind before P1·S8). Never add to this list. */
export const KINDS_KNOWN_TO_APP_1_0: ReadonlySet<string> = new Set<WalletMovementKind>([
  'income',
  'expense',
  'transfer_in',
  'transfer_out',
  'loan_given',
  'loan_repayment_received',
  'debt_received',
  'debt_repayment',
  'gold_purchase',
  'gold_sale',
  'certificate_purchase',
  'certificate_redemption',
  'association_payout',
  'investment_funding',
  'investment_return',
  'cloud_funding',
  'cloud_return',
  'card_external_payment',
  'asset_payment',
]);

/** A phone app build released before P1 (it fails on a movement kind it doesn't know). */
export function isApp1_0(req: Pick<FastifyRequest, 'headers'>): boolean {
  const ua = req.headers['user-agent'];
  return typeof ua === 'string' && ua.startsWith('Mally/1.0 ');
}

/** The movements such a build can read; everyone else gets them all. */
export function movementsFor<T extends { kind: string }>(req: Pick<FastifyRequest, 'headers'>, rows: T[]): T[] {
  return isApp1_0(req) ? rows.filter((r) => KINDS_KNOWN_TO_APP_1_0.has(r.kind)) : rows;
}
