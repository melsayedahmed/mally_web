/**
 * Offerings, subscription applications and allocation results: SQL only.
 * User tables run in the signed-in user's Row Level Security scope (another
 * account's rows are not found); the official calendar (market_offerings) is
 * read-only reference data for the app role. Changes are kept in audit_log
 * by trigger.
 */
import type {
  AllocationRecord,
  AllocationResultInput,
  ApplicationInput,
  ApplicationUpdateInput,
  CatalogOffering,
  CatalogOfferingInput,
  InvestmentOffering,
  OfferingInput,
  OfferingPhase,
  SubscriptionApplication,
} from '@pfm/shared';
import type { Queryable } from '../db/client';
import { mapRow, mapRows } from '../lib/rows';

/** Offering term columns (the same in both tables). */
const TERMS = [
  'offering_type',
  'exchange',
  'company_name',
  'symbol',
  'phase',
  'announcement_date',
  'subscription_start',
  'subscription_end',
  'record_date',
  'ex_date',
  'payment_deadline',
  'expected_allocation_date',
  'expected_listing_date',
  'offer_price',
  'min_quantity',
  'max_quantity',
  'quantity_step',
  'min_amount',
  'ratio_new',
  'ratio_base',
  'entitlement_rounding',
  'excess_allowed',
  'rights_tradable',
  'rights_symbol',
  'rights_trading_start',
  'rights_trading_end',
  'prospectus_url',
  'source_name',
  'verified_on',
  'terms',
  'notes',
  'cancel_reason',
  'created_at',
  'updated_at',
] as const;
const cols = (alias: string) => TERMS.map((c) => `${alias}.${c}`).join(', ');

/** Exact ratios without trailing zeros (NUMERIC text keeps the scale). */
const trimRatio = <T extends { ratioNew: string | null; ratioBase: string | null }>(r: T): T => ({
  ...r,
  ratioNew: r.ratioNew?.includes('.') ? r.ratioNew.replace(/\.?0+$/, '') : r.ratioNew,
  ratioBase: r.ratioBase?.includes('.') ? r.ratioBase.replace(/\.?0+$/, '') : r.ratioBase,
});

const termValues = (v: OfferingInput | CatalogOfferingInput) => ({
  offering_type: v.offeringType,
  exchange: v.exchange,
  company_name: v.companyName,
  symbol: v.symbol,
  announcement_date: v.announcementDate,
  subscription_start: v.subscriptionStart,
  subscription_end: v.subscriptionEnd,
  record_date: v.recordDate,
  ex_date: v.exDate,
  payment_deadline: v.paymentDeadline,
  expected_allocation_date: v.expectedAllocationDate,
  expected_listing_date: v.expectedListingDate,
  offer_price: v.offerPrice,
  min_quantity: v.minQuantity,
  max_quantity: v.maxQuantity,
  quantity_step: v.quantityStep,
  min_amount: v.minAmount,
  ratio_new: v.ratioNew,
  ratio_base: v.ratioBase,
  entitlement_rounding: v.entitlementRounding,
  excess_allowed: v.excessAllowed,
  rights_tradable: v.rightsTradable,
  rights_symbol: v.rightsSymbol,
  rights_trading_start: v.rightsTradingStart,
  rights_trading_end: v.rightsTradingEnd,
  prospectus_url: v.prospectusUrl,
  source_name: v.sourceName,
  verified_on: v.verifiedOn,
  terms: v.terms,
  notes: v.notes,
});

async function insertRow(q: Queryable, table: string, values: Record<string, unknown>): Promise<number> {
  const keys = Object.keys(values);
  const { rows } = await q.query<{ id: number }>(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(values));
  return rows[0]!.id;
}
async function updateRow(q: Queryable, table: string, id: number, values: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(values);
  await q.query(`UPDATE ${table} SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(', ')} WHERE id = $${keys.length + 1}`, [...Object.values(values), id]);
}

// ---------------------------------------------------------------- official calendar (read by users, written by admins)

const CATALOG = `${cols('m')}, m.id, m.security_id, m.status`;

export async function listCatalog(q: Queryable, f: { includeArchived?: boolean } = {}): Promise<CatalogOffering[]> {
  const { rows } = await q.query(`SELECT ${CATALOG} FROM market_offerings m ${f.includeArchived ? '' : `WHERE m.status = 'published'`} ORDER BY COALESCE(m.subscription_start, m.announcement_date) DESC NULLS FIRST, m.id DESC`);
  return mapRows<CatalogOffering>(rows).map(trimRatio);
}

export async function getCatalog(q: Queryable, id: number): Promise<CatalogOffering | null> {
  const { rows } = await q.query(`SELECT ${CATALOG} FROM market_offerings m WHERE m.id = $1`, [id]);
  return rows[0] ? trimRatio(mapRow<CatalogOffering>(rows[0])) : null;
}

export async function insertCatalog(q: Queryable, v: CatalogOfferingInput): Promise<number> {
  return insertRow(q, 'market_offerings', { ...termValues(v), security_id: v.securityId });
}
export async function updateCatalog(q: Queryable, id: number, v: CatalogOfferingInput): Promise<void> {
  await updateRow(q, 'market_offerings', id, { ...termValues(v), security_id: v.securityId });
}
export async function setCatalogPhase(q: Queryable, id: number, phase: OfferingPhase, reason: string | null): Promise<void> {
  await q.query('UPDATE market_offerings SET phase = $1, cancel_reason = $2 WHERE id = $3', [phase, phase === 'cancelled' ? reason : null, id]);
}
export async function setCatalogStatus(q: Queryable, id: number, status: 'published' | 'archived'): Promise<void> {
  await q.query('UPDATE market_offerings SET status = $1 WHERE id = $2', [status, id]);
}
/** How many accounts follow each calendar offering (counts only). */
export async function catalogFollowers(q: Queryable): Promise<Map<number, number>> {
  const { rows } = await q.query<{ catalog_id: number; n: number }>('SELECT catalog_id, count(*)::int AS n FROM investment_offerings WHERE catalog_id IS NOT NULL GROUP BY catalog_id');
  return new Map(rows.map((r) => [r.catalog_id, r.n]));
}

// ---------------------------------------------------------------- your offerings

const OFFERING = `${cols('o')}, o.id, o.catalog_id, o.catalog_version, o.verification`;

export async function listOfferings(q: Queryable): Promise<InvestmentOffering[]> {
  const { rows } = await q.query(`SELECT ${OFFERING} FROM investment_offerings o ORDER BY COALESCE(o.subscription_start, o.announcement_date) DESC NULLS FIRST, o.id DESC`);
  return mapRows<InvestmentOffering>(rows).map(trimRatio);
}

export async function getOffering(q: Queryable, id: number, forUpdate = false): Promise<InvestmentOffering | null> {
  const { rows } = await q.query(`SELECT ${OFFERING} FROM investment_offerings o WHERE o.id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? trimRatio(mapRow<InvestmentOffering>(rows[0])) : null;
}

export async function findOfferingByRequest(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_offerings WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}
export async function findOfferingByCatalog(q: Queryable, catalogId: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_offerings WHERE catalog_id = $1', [catalogId]);
  return rows[0]?.id ?? null;
}
/** A live offering of the same company, type and date (the unique index's rule). */
export async function findSameOffering(q: Queryable, v: { offeringType: string; companyName: string; date: string | null }, exceptId = 0): Promise<number | null> {
  if (!v.date) return null;
  const { rows } = await q.query<{ id: number }>(
    `SELECT id FROM investment_offerings
      WHERE offering_type = $1 AND lower(btrim(company_name)) = lower(btrim($2)) AND COALESCE(subscription_start, subscription_end, announcement_date) = $3::date AND phase <> 'cancelled' AND id <> $4`,
    [v.offeringType, v.companyName, v.date, exceptId],
  );
  return rows[0]?.id ?? null;
}

export async function insertOffering(q: Queryable, v: OfferingInput): Promise<number> {
  return insertRow(q, 'investment_offerings', { ...termValues(v), verification: v.verification, request_id: v.requestId ?? null });
}
/** A copy of a calendar offering ("official" while unchanged). */
export async function insertOfferingFromCatalog(q: Queryable, c: CatalogOffering): Promise<number> {
  const values: Record<string, unknown> = { catalog_id: c.id, catalog_version: c.updatedAt, verification: 'official', phase: c.phase, cancel_reason: c.cancelReason };
  for (const k of TERMS) if (k !== 'created_at' && k !== 'updated_at' && k !== 'phase' && k !== 'cancel_reason') values[k] = (c as unknown as Record<string, unknown>)[k.replace(/_([a-z])/g, (_, x: string) => x.toUpperCase())];
  return insertRow(q, 'investment_offerings', values);
}
/** Refresh a copy from the calendar (terms, phase; "official" again). */
export async function syncOfferingFromCatalog(q: Queryable, id: number, c: CatalogOffering): Promise<void> {
  const values: Record<string, unknown> = { catalog_version: c.updatedAt, verification: 'official', phase: c.phase, cancel_reason: c.cancelReason };
  for (const k of TERMS) if (k !== 'created_at' && k !== 'updated_at' && k !== 'phase' && k !== 'cancel_reason') values[k] = (c as unknown as Record<string, unknown>)[k.replace(/_([a-z])/g, (_, x: string) => x.toUpperCase())];
  await updateRow(q, 'investment_offerings', id, values);
}
export async function updateOffering(q: Queryable, id: number, v: OfferingInput): Promise<void> {
  await updateRow(q, 'investment_offerings', id, { ...termValues(v), verification: v.verification });
}
export async function setOfferingPhase(q: Queryable, id: number, phase: OfferingPhase, reason: string | null): Promise<void> {
  await q.query('UPDATE investment_offerings SET phase = $1, cancel_reason = $2 WHERE id = $3', [phase, phase === 'cancelled' ? reason : null, id]);
}
export async function deleteOffering(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_offerings WHERE id = $1', [id]);
}
export async function offeringInUse(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query(
    `SELECT 1 FROM investment_subscription_applications WHERE offering_id = $1
     UNION ALL SELECT 1 FROM investment_corporate_actions WHERE offering_id = $1 LIMIT 1`,
    [id],
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------- applications

const APPLICATION = `s.id, s.portfolio_id, p.name AS portfolio_name, s.offering_id, s.rights_action_id, s.asset_id, a.name AS asset_name, s.application_date,
  s.requested_quantity, s.rights_quantity, s.subscription_price, s.gross_amount, s.expected_fees, s.status, s.submitted_at, s.reference_number, s.document_url,
  s.notes, s.allocation_final_on, s.allocation_final_at, s.allocation_reference, s.expected_delivery_date, s.closed_reason, s.closed_at, s.completed_at,
  s.outcome_review, s.reviewed_at, s.historical, s.verification, s.created_at, s.updated_at`;
const APPLICATION_FROM = `investment_subscription_applications s
  JOIN investment_portfolios p ON p.id = s.portfolio_id AND p.user_id = s.user_id
  LEFT JOIN investment_assets a ON a.id = s.asset_id AND a.user_id = s.user_id`;

export async function listApplications(q: Queryable, f: { offeringId?: number; portfolioId?: number } = {}): Promise<SubscriptionApplication[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.offeringId) where.push(`s.offering_id = $${params.push(f.offeringId)}`);
  if (f.portfolioId) where.push(`s.portfolio_id = $${params.push(f.portfolioId)}`);
  const { rows } = await q.query(`SELECT ${APPLICATION} FROM ${APPLICATION_FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.application_date DESC, s.id DESC`, params);
  return mapRows<SubscriptionApplication>(rows);
}

export async function getApplication(q: Queryable, id: number, forUpdate = false): Promise<SubscriptionApplication | null> {
  const { rows } = await q.query(`SELECT ${APPLICATION} FROM ${APPLICATION_FROM} WHERE s.id = $1${forUpdate ? ' FOR UPDATE OF s' : ''}`, [id]);
  return rows[0] ? mapRow<SubscriptionApplication>(rows[0]) : null;
}

export async function findApplicationByRequest(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_subscription_applications WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}

export async function insertApplication(q: Queryable, v: ApplicationInput & { subscriptionPrice: string; grossAmount: string; assetId: number | null }): Promise<number> {
  return insertRow(q, 'investment_subscription_applications', {
    portfolio_id: v.portfolioId,
    offering_id: v.offeringId,
    rights_action_id: v.rightsActionId,
    rights_quantity: v.rightsQuantity,
    asset_id: v.assetId,
    application_date: v.applicationDate,
    requested_quantity: v.requestedQuantity,
    subscription_price: v.subscriptionPrice,
    gross_amount: v.grossAmount,
    expected_fees: v.expectedFees,
    reference_number: v.referenceNumber,
    document_url: v.documentUrl,
    notes: v.notes,
    historical: v.historical,
    verification: v.verification,
    request_id: v.requestId ?? null,
  });
}

/** A draft's terms and everything descriptive (the service decides what may change per status). */
export async function updateApplication(q: Queryable, id: number, v: ApplicationUpdateInput & { subscriptionPrice: string; grossAmount: string }): Promise<void> {
  await updateRow(q, 'investment_subscription_applications', id, {
    application_date: v.applicationDate,
    requested_quantity: v.requestedQuantity,
    rights_action_id: v.rightsActionId,
    rights_quantity: v.rightsQuantity,
    subscription_price: v.subscriptionPrice,
    gross_amount: v.grossAmount,
    expected_fees: v.expectedFees,
    reference_number: v.referenceNumber,
    document_url: v.documentUrl,
    notes: v.notes,
    verification: v.verification,
  });
}
export async function updateApplicationInfo(q: Queryable, id: number, v: Pick<ApplicationUpdateInput, 'expectedFees' | 'referenceNumber' | 'documentUrl' | 'notes' | 'verification'>): Promise<void> {
  await updateRow(q, 'investment_subscription_applications', id, {
    expected_fees: v.expectedFees,
    reference_number: v.referenceNumber,
    document_url: v.documentUrl,
    notes: v.notes,
    verification: v.verification,
  });
}

/** Atomic status change: only from the expected status (a repeated or concurrent request changes nothing). */
export async function setApplicationStatus(
  q: Queryable,
  id: number,
  from: string,
  to: 'submitted' | 'rejected' | 'cancelled' | 'completed',
  extra: { referenceNumber?: string | null; reason?: string | null } = {},
): Promise<boolean> {
  const params: unknown[] = [to, id, from];
  let set = '';
  if (to === 'submitted') set = `, submitted_at = now(), reference_number = COALESCE($${params.push(extra.referenceNumber ?? null)}::text, reference_number)`;
  else if (to === 'completed') set = ', completed_at = now()';
  else set = `, closed_at = now(), closed_reason = $${params.push(extra.reason ?? null)}::text`;
  const { rows } = await q.query(`UPDATE investment_subscription_applications SET status = $1${set} WHERE id = $2 AND status = $3 RETURNING id`, params);
  return rows.length > 0;
}
/** Back to submitted (undo a completion): the reconciliation is open again. */
export async function reopenApplication(q: Queryable, id: number): Promise<boolean> {
  const { rows } = await q.query(`UPDATE investment_subscription_applications SET status = 'submitted', completed_at = NULL WHERE id = $1 AND status = 'completed' RETURNING id`, [id]);
  return rows.length > 0;
}
export async function setAllocationFinal(q: Queryable, id: number, v: { date: string; reference: string | null } | null): Promise<void> {
  if (v) await q.query('UPDATE investment_subscription_applications SET allocation_final_on = $1, allocation_final_at = now(), allocation_reference = COALESCE($2, allocation_reference) WHERE id = $3', [v.date, v.reference, id]);
  else await q.query('UPDATE investment_subscription_applications SET allocation_final_on = NULL, allocation_final_at = NULL WHERE id = $1', [id]);
}
export async function setApplicationAsset(q: Queryable, id: number, assetId: number): Promise<void> {
  await q.query('UPDATE investment_subscription_applications SET asset_id = $1 WHERE id = $2', [assetId, id]);
}
export async function setApplicationReview(q: Queryable, id: number, review: string): Promise<void> {
  await q.query('UPDATE investment_subscription_applications SET outcome_review = $1, reviewed_at = now() WHERE id = $2', [review, id]);
}
export async function deleteApplication(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM investment_subscription_applications WHERE id = $1', [id]);
}
export async function assetHasApplications(q: Queryable, assetId: number): Promise<boolean> {
  const { rows } = await q.query('SELECT 1 FROM investment_subscription_applications WHERE asset_id = $1 LIMIT 1', [assetId]);
  return rows.length > 0;
}

// ---------------------------------------------------------------- allocation results

const ALLOCATION = `l.id, l.application_id, l.result_date, l.quantity, l.unit_price, l.gross_amount, l.fees, l.taxes, (l.gross_amount + l.fees + l.taxes)::numeric(14,2) AS cost,
  l.reference, l.expected_delivery_date, l.delivered_on, l.transaction_id, l.linked_existing, l.voided_at, l.void_reason, l.created_at`;

export async function listAllocations(q: Queryable, applicationIds?: readonly number[]): Promise<AllocationRecord[]> {
  const { rows } = await q.query(
    `SELECT ${ALLOCATION} FROM investment_subscription_allocations l ${applicationIds ? 'WHERE l.application_id = ANY($1::int[])' : ''} ORDER BY l.result_date, l.id`,
    applicationIds ? [applicationIds] : [],
  );
  return mapRows<AllocationRecord>(rows);
}
export async function getAllocation(q: Queryable, id: number, forUpdate = false): Promise<AllocationRecord | null> {
  const { rows } = await q.query(`SELECT ${ALLOCATION} FROM investment_subscription_allocations l WHERE l.id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? mapRow<AllocationRecord>(rows[0]) : null;
}
export async function findAllocationByRequest(q: Queryable, requestId: string): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM investment_subscription_allocations WHERE request_id = $1', [requestId]);
  return rows[0]?.id ?? null;
}
export async function insertAllocation(q: Queryable, applicationId: number, v: AllocationResultInput & { unitPrice: string; grossAmount: string }): Promise<number> {
  return insertRow(q, 'investment_subscription_allocations', {
    application_id: applicationId,
    result_date: v.resultDate,
    quantity: v.quantity,
    unit_price: v.unitPrice,
    gross_amount: v.grossAmount,
    fees: v.fees,
    taxes: v.taxes,
    reference: v.reference,
    expected_delivery_date: v.expectedDeliveryDate,
    request_id: v.requestId ?? null,
  });
}
/** Mark delivered — once (a repeated request finds it already delivered). */
export async function setDelivered(q: Queryable, id: number, transactionId: number, date: string, linkedExisting: boolean): Promise<boolean> {
  const { rows } = await q.query(
    'UPDATE investment_subscription_allocations SET transaction_id = $1, delivered_on = $2, linked_existing = $3 WHERE id = $4 AND transaction_id IS NULL AND voided_at IS NULL RETURNING id',
    [transactionId, date, linkedExisting, id],
  );
  return rows.length > 0;
}
export async function clearDelivery(q: Queryable, id: number): Promise<void> {
  await q.query('UPDATE investment_subscription_allocations SET transaction_id = NULL, delivered_on = NULL, linked_existing = false WHERE id = $1', [id]);
}
export async function voidAllocation(q: Queryable, id: number, reason: string): Promise<boolean> {
  const { rows } = await q.query('UPDATE investment_subscription_allocations SET voided_at = now(), void_reason = $1 WHERE id = $2 AND voided_at IS NULL AND transaction_id IS NULL RETURNING id', [reason, id]);
  return rows.length > 0;
}
export async function allocationForTransaction(q: Queryable, transactionId: number): Promise<{ id: number; applicationId: number; linkedExisting: boolean } | null> {
  const { rows } = await q.query<{ id: number; application_id: number; linked_existing: boolean }>('SELECT id, application_id, linked_existing FROM investment_subscription_allocations WHERE transaction_id = $1', [transactionId]);
  return rows[0] ? { id: rows[0].id, applicationId: rows[0].application_id, linkedExisting: rows[0].linked_existing } : null;
}

// ---------------------------------------------------------------- audit

export async function auditOf(q: Queryable, table: 'investment_offerings' | 'investment_subscription_applications', id: number): Promise<{ action: string; changedAt: string; oldData: unknown; newData: unknown }[]> {
  const { rows } = await q.query(`SELECT action, old_data, new_data, changed_at FROM audit_log WHERE table_name = $1 AND row_id = $2 ORDER BY changed_at DESC, id DESC LIMIT 50`, [table, id]);
  return mapRows(rows);
}

// ---------------------------------------------------------------- money of applications

/** Every transaction of these applications (reversed ones included, for the record). */
export async function cashOf(q: Queryable, applicationIds: readonly number[]) {
  if (applicationIds.length === 0) return [];
  const { rows } = await q.query(
    `SELECT t.id, t.subscription_id, t.type, t.trade_date, t.net_amount, t.quantity, t.unit_price, t.external_reference, t.wallet_id, w.name AS wallet_name, t.notes,
            t.reversed_at, t.reversal_reason, t.created_at
       FROM investment_transactions t LEFT JOIN wallets w ON w.id = t.wallet_id AND w.user_id = t.user_id
      WHERE t.subscription_id = ANY($1::int[]) ORDER BY t.trade_date, t.id`,
    [applicationIds],
  );
  return mapRows<{
    id: number;
    subscriptionId: number;
    type: 'subscription_payment' | 'subscription_refund' | 'buy' | 'fee' | 'deposit' | 'withdrawal';
    tradeDate: string;
    netAmount: string;
    quantity: string | null;
    unitPrice: string | null;
    externalReference: string | null;
    walletId: number | null;
    walletName: string | null;
    notes: string | null;
    reversedAt: string | null;
    reversalReason: string | null;
    createdAt: string;
  }>(rows);
}

/** Live purchases of a portfolio's holding that no allocation / rights exercise uses yet, around a date (possible duplicates of a delivery). */
export async function purchasesNear(q: Queryable, portfolioId: number, assetId: number | null, from: string, to: string) {
  const { rows } = await q.query(
    `SELECT t.id AS transaction_id, t.asset_id, a.name AS asset_name, t.trade_date, t.quantity, t.unit_price, t.net_amount,
            (EXISTS (SELECT 1 FROM investment_subscription_allocations l WHERE l.transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM investment_rights_movements m WHERE m.transaction_id = t.id)
             OR EXISTS (SELECT 1 FROM investment_corporate_actions c WHERE c.exercise_transaction_id = t.id)
             OR t.subscription_id IS NOT NULL) AS linked
       FROM investment_transactions t JOIN investment_assets a ON a.id = t.asset_id AND a.user_id = t.user_id
      WHERE t.portfolio_id = $1 AND t.type = 'buy' AND t.reversed_at IS NULL AND t.trade_date BETWEEN $2 AND $3 AND ($4::int IS NULL OR t.asset_id = $4)
      ORDER BY t.trade_date, t.id`,
    [portfolioId, from, to, assetId],
  );
  return mapRows<{ transactionId: number; assetId: number; assetName: string; tradeDate: string; quantity: string; unitPrice: string; netAmount: string; linked: boolean }>(rows);
}
