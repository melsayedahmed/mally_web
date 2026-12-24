/**
 * Free / Pro plans with manual payments. Everything that decides money or
 * access is computed here, on the server: prices and discounts from
 * billing_settings and coupons (never from the request), the plan from the
 * active Pro periods, and the Free limits from what the account already has.
 *
 * - An account is Pro while an active period covers now (plus the grace
 *   period, for paid and granted time). Nothing renews by itself and nothing
 *   is deleted when Pro ends: over the Free limits, existing records stay and
 *   only new ones beyond the limit are refused.
 * - A payment request is approved once: the request row is locked, and one
 *   period per request (unique index), so a retried approval adds nothing.
 * - Coupon limits are checked under a lock on the coupon row; a redemption is
 *   held from submission and released if the request is rejected or cancelled.
 */
import { randomBytes } from 'node:crypto';
import {
  type PageQuery,
  type Paged,
  pageBounds,
  type AdminPaymentRequest,
  type BillingPeriod,
  type BillingSettings,
  type BillingStats,
  type Coupon,
  type CouponRedemption,
  DEFAULT_FREE_LIMITS,
  FinancialRuleError,
  MAX_PROOF_BYTES,
  Money,
  type MyBilling,
  PAYMENT_METHODS,
  PLAN_LIMIT_KEYS,
  PLAN_LIMIT_LABELS,
  PRO_LIMITS,
  type PaymentRequest,
  type PlanLimitKey,
  type PlanLimits,
  type PlanPeriod,
  type ProofType,
  type Quote,
  type Subscriber,
  type billingSettingsSchema,
  couponDiscount,
  type couponEditSchema,
  type couponSchema,
  type paymentRequestSchema,
  NO_PERIOD_FEES,
  isPaymentLink,
  isTelegramLink,
  payableAmount,
  periodFee,
  t,
} from '@pfm/shared';
import type { z } from 'zod';
import type { Database, Queryable } from '../db/client';
import { NotFoundError, ValidationError } from '../lib/errors';
import { DOCUMENT_IMAGE, checkPdf, sanitizeImage, sniffType } from '../lib/image-upload';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';
import * as referrals from './referrals.service';

type Row = Record<string, unknown>;

// ---------------------------------------------------------------- settings

export async function getSettings(q: Queryable): Promise<BillingSettings> {
  const { rows } = await q.query<Row>(
    `SELECT pro_monthly_price, pro_annual_price, trial_enabled, trial_days, grace_days, free_limits, pro_features, payment_methods, period_fees, telegram_url, updated_at FROM billing_settings`,
  );
  const s = mapRow<BillingSettings>(rows[0]!);
  // A limit added later keeps its default until an administrator sets it.
  return { ...s, freeLimits: { ...DEFAULT_FREE_LIMITS, ...s.freeLimits }, periodFees: { ...NO_PERIOD_FEES, ...s.periodFees } };
}

export async function updateSettings(db: Database, adminId: number, input: z.infer<typeof billingSettingsSchema>): Promise<BillingSettings> {
  await db.query(
    `UPDATE billing_settings SET pro_monthly_price = $1, pro_annual_price = $2, trial_enabled = $3, trial_days = $4, grace_days = $5,
            free_limits = $6::jsonb, pro_features = $7::jsonb, payment_methods = $8::jsonb, period_fees = $10::jsonb, telegram_url = $11, updated_by = $9, updated_at = now()`,
    [input.proMonthlyPrice, input.proAnnualPrice, input.trialEnabled, input.trialDays, input.graceDays, JSON.stringify(input.freeLimits), JSON.stringify(input.proFeatures), JSON.stringify(input.paymentMethods), adminId, JSON.stringify(input.periodFees), input.telegramUrl],
  );
  return getSettings(db);
}

// ---------------------------------------------------------------- plan

/** An active period that covers now; paid and granted time get the grace period, a trial does not. */
const COVERS_NOW = `p.status = 'active' AND p.starts_at <= now()
  AND p.ends_at + CASE WHEN p.source = 'trial' THEN interval '0' ELSE make_interval(days => (SELECT grace_days FROM billing_settings)) END > now()`;

/**
 * The plan of the account `u` now, in SQL, by the same rule as planState: 'pro' or 'trial' while a
 * period covers now (the one ending last decides, as planState's onTrial), otherwise 'free'.
 */
export const CURRENT_PLAN_SQL = `coalesce((SELECT CASE WHEN p.source = 'trial' THEN 'trial' ELSE 'pro' END FROM user_plans p
  WHERE p.user_id = u.id AND ${COVERS_NOW} ORDER BY p.ends_at DESC LIMIT 1), 'free')`;

export interface PlanState {
  pro: boolean;
  proUntil: string | null;
  inGrace: boolean;
  onTrial: boolean;
}

export async function planState(q: Queryable, userId: number): Promise<PlanState> {
  const { rows } = await q.query<{ source: string; ends_at: Date; in_grace: boolean }>(
    `SELECT p.source, p.ends_at, p.ends_at <= now() AS in_grace FROM user_plans p WHERE p.user_id = $1 AND ${COVERS_NOW} ORDER BY p.ends_at DESC LIMIT 1`,
    [userId],
  );
  const p = rows[0];
  if (!p) return { pro: false, proUntil: null, inGrace: false, onTrial: false };
  // Pro until the end of the unbroken run of active time from now: a period paid or earned in
  // advance starts where the current one ends (NEXT_START), so it extends the date shown.
  const later = await q.query<{ starts_at: Date; ends_at: Date }>(
    'SELECT starts_at, ends_at FROM user_plans WHERE user_id = $1 AND status = $2 AND ends_at > $3 ORDER BY starts_at, id',
    [userId, 'active', p.ends_at],
  );
  let until = new Date(p.ends_at);
  for (const x of later.rows) if (new Date(x.starts_at) <= until && new Date(x.ends_at) > until) until = new Date(x.ends_at);
  return { pro: true, proUntil: until.toISOString(), inGrace: p.in_grace && until.getTime() <= Date.now(), onTrial: p.source === 'trial' };
}

/** False only on a database the billing migration (0080) has not reached yet: nothing is limited there. */
async function billingReady(q: Queryable): Promise<boolean> {
  const { rows } = await q.query<{ ready: boolean }>(`SELECT to_regclass('billing_settings') IS NOT NULL AS ready`);
  return rows[0]!.ready;
}

export async function effectiveLimits(q: Queryable, userId: number): Promise<PlanLimits> {
  if (!(await billingReady(q))) return PRO_LIMITS;
  return (await planState(q, userId)).pro ? PRO_LIMITS : (await getSettings(q)).freeLimits;
}

/** The assistant's questions a day this account's plan allows: null = no limit of its own, 0 = the assistant is for Pro. */
export const assistantPlanLimit = async (q: Queryable, userId: number): Promise<number | null> => (await effectiveLimits(q, userId)).aiPerDay;

// ---------------------------------------------------------------- limits

/** How much of a limit the account uses now (the same counts the limits are checked against). */
const USAGE_SQL: Record<PlanLimitKey, string> = {
  // Credit cards have their own limit (their wallet is not counted here); archived wallets are not counted.
  wallets: `SELECT count(*)::int AS n FROM wallets w WHERE w.user_id = $1 AND w.status <> 'archived' AND NOT EXISTS (SELECT 1 FROM credit_cards c WHERE c.wallet_id = w.id)`,
  // Records created this month (application time zone), whatever their date; a transfer's fee is part of its transfer.
  transactionsPerMonth: `SELECT ((SELECT count(*) FROM income_transactions WHERE user_id = $1 AND created_at >= date_trunc('month', now()))
     + (SELECT count(*) FROM expense_transactions WHERE user_id = $1 AND transfer_id IS NULL AND created_at >= date_trunc('month', now()))
     + (SELECT count(*) FROM wallet_transfers WHERE user_id = $1 AND created_at >= date_trunc('month', now())))::int AS n`,
  // Categories with a budget this month: a default budget or one for this month.
  activeBudgets: `SELECT count(*)::int AS n FROM (
       SELECT id FROM expense_categories WHERE user_id = $1 AND monthly_budget IS NOT NULL AND status <> 'archived'
       UNION SELECT category_id FROM budgets WHERE user_id = $1 AND year = extract(year FROM now())::int AND month = extract(month FROM now())::int) b`,
  associations: `SELECT count(*)::int AS n FROM associations WHERE user_id = $1 AND status = 'active'`,
  creditCards: `SELECT count(*)::int AS n FROM credit_cards WHERE user_id = $1 AND deleted_at IS NULL`,
  metalRecords: `SELECT count(*)::int AS n FROM gold_transactions WHERE user_id = $1 AND type = 'purchase'`,
  // Answered questions today, from the usage log (deleting a conversation doesn't give the questions back).
  aiPerDay: `SELECT count(*)::int AS n FROM ai_usage WHERE user_id = $1 AND answered AND created_at >= date_trunc('day', now())`,
  exportsPerMonth: `SELECT count(*)::int AS n FROM usage_events WHERE user_id = $1 AND kind = 'export' AND created_at >= date_trunc('month', now())`,
};

export async function usage(q: Queryable, userId: number, key: PlanLimitKey): Promise<number> {
  return (await q.query<{ n: number }>(USAGE_SQL[key], [userId])).rows[0]!.n;
}

/** Any constant: one limit check at a time per account (with the request's transaction), so two requests can't both pass at the edge. */
/** Serializes an account's limit checks and Pro-time writes (shared with referral rewards). */
export const LIMIT_LOCK = 7_340_300;

export function limitMessage(key: PlanLimitKey, limit: number): string {
  return t('وصلت إلى حد الخطة المجانية: {0} ({1}). اشترك في Pro للمزيد — ما سجّلته يبقى كما هو.', [PLAN_LIMIT_LABELS[key], limit]);
}

/**
 * Refuse an action that would take the account past a Free limit (`adding`
 * more of `key`). Call inside the request's transaction, before writing. On
 * Pro, or with no limit set, everything is allowed.
 */
export async function enforceLimit(q: Queryable, userId: number, key: PlanLimitKey, adding = 1): Promise<void> {
  await q.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, userId]);
  const limit = (await effectiveLimits(q, userId))[key];
  if (limit === null) return;
  const used = await usage(q, userId, key);
  if (used + adding > limit) throw new FinancialRuleError('PLAN_LIMIT', limitMessage(key, limit), { key, limit, used });
}

/**
 * Bulk work (imports): run `fn`, then refuse — undoing it with the request's
 * transaction — if it took the account past a Free limit it was within (an
 * account already over a limit after leaving Pro may still add what doesn't
 * count against it).
 */
export async function withinLimits<T>(q: Queryable, userId: number, keys: PlanLimitKey[], fn: () => Promise<T>): Promise<T> {
  await q.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, userId]);
  const limits = await effectiveLimits(q, userId);
  const checked = keys.filter((k) => limits[k] !== null);
  const before = await Promise.all(checked.map((k) => usage(q, userId, k)));
  const result = await fn();
  for (const [i, k] of checked.entries()) {
    const after = await usage(q, userId, k);
    if (after > limits[k]! && after > before[i]!) throw new FinancialRuleError('PLAN_LIMIT', limitMessage(k, limits[k]!), { key: k, limit: limits[k], used: after });
  }
  return result;
}

/** Budgets: setting one on a category that has none this month counts as a new budget; changing an existing one doesn't. */
export async function enforceBudgetLimit(q: Queryable, userId: number, categoryId: number, year: number, month: number): Promise<void> {
  const { rows } = await q.query<{ has: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM expense_categories WHERE id = $2 AND user_id = $1 AND monthly_budget IS NOT NULL)
         OR EXISTS (SELECT 1 FROM budgets WHERE user_id = $1 AND category_id = $2 AND year = $3 AND month = $4) AS has`,
    [userId, categoryId, year, month],
  );
  if (!rows[0]!.has) await enforceLimit(q, userId, 'activeBudgets');
}

/** Exports: checked, then counted. */
export async function recordExport(q: Queryable, userId: number): Promise<void> {
  if (!(await billingReady(q))) return;
  await enforceLimit(q, userId, 'exportsPerMonth');
  await q.query(`INSERT INTO usage_events (user_id, kind) VALUES ($1, 'export')`, [userId]);
}

// ---------------------------------------------------------------- trial

export async function startTrial(db: Database, userId: number): Promise<PlanState> {
  return db.transaction(async (tx) => {
    await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, userId]);
    const s = await getSettings(tx);
    if (!s.trialEnabled) throw new FinancialRuleError('INVALID_STATE', 'التجربة المجانية غير متاحة حالياً');
    if ((await planState(tx, userId)).pro) throw new FinancialRuleError('INVALID_STATE', 'حسابك على Pro بالفعل');
    const { rows } = await tx.query(
      `INSERT INTO user_plans (user_id, source, starts_at, ends_at) VALUES ($1, 'trial', now(), now() + make_interval(days => $2))
       ON CONFLICT (user_id) WHERE source = 'trial' DO NOTHING RETURNING id`,
      [userId, s.trialDays],
    );
    if (!rows.length) throw new FinancialRuleError('INVALID_STATE', 'استخدمت التجربة المجانية من قبل');
    return planState(tx, userId);
  });
}

async function trialUsed(q: Queryable, userId: number): Promise<boolean> {
  return (await q.query(`SELECT 1 FROM user_plans WHERE user_id = $1 AND source = 'trial'`, [userId])).rows.length > 0;
}

// ---------------------------------------------------------------- prices and coupons

const priceOf = (s: BillingSettings, period: BillingPeriod) => (period === 'monthly' ? s.proMonthlyPrice : s.proAnnualPrice);
const INVALID_COUPON = 'الكوبون غير صالح أو انتهت صلاحيته';

interface CouponRow {
  id: number;
  kind: 'percent' | 'fixed';
  value: string;
  starts_at: Date | null;
  ends_at: Date | null;
  max_redemptions: number | null;
  per_user_limit: number;
  periods: BillingPeriod[];
  min_amount: string | null;
  active: boolean;
}

/** The discount a coupon gives this account on this price, or a refusal. With `lock`, the coupon row is locked until the transaction ends. */
async function checkCoupon(q: Queryable, userId: number, code: string, period: BillingPeriod, listPrice: string, lock: boolean): Promise<{ id: number; discount: string }> {
  const { rows } = await q.query<CouponRow>(
    `SELECT id, kind, value, starts_at, ends_at, max_redemptions, per_user_limit, periods, min_amount, active FROM coupons WHERE code = $1${lock ? ' FOR UPDATE' : ''}`,
    [code],
  );
  const c = rows[0];
  const now = Date.now();
  if (!c || !c.active || (c.starts_at && new Date(c.starts_at).getTime() > now) || (c.ends_at && new Date(c.ends_at).getTime() <= now)) {
    throw new FinancialRuleError('INVALID_INPUT', INVALID_COUPON, { field: 'couponCode' });
  }
  if (!c.periods.includes(period)) throw new FinancialRuleError('INVALID_INPUT', 'الكوبون لا ينطبق على هذه المدة', { field: 'couponCode' });
  if (c.min_amount && Money.of(listPrice).lt(c.min_amount)) throw new FinancialRuleError('INVALID_INPUT', 'المبلغ أقل من الحد الأدنى لهذا الكوبون', { field: 'couponCode' });
  const { rows: used } = await q.query<{ total: number; mine: number }>(
    `SELECT count(*)::int AS total, count(*) FILTER (WHERE user_id = $2)::int AS mine FROM coupon_redemptions WHERE coupon_id = $1 AND released_at IS NULL`,
    [c.id, userId],
  );
  if (c.max_redemptions !== null && used[0]!.total >= c.max_redemptions) throw new FinancialRuleError('INVALID_INPUT', 'نفدت مرات استخدام هذا الكوبون', { field: 'couponCode' });
  if (used[0]!.mine >= c.per_user_limit) throw new FinancialRuleError('INVALID_INPUT', 'استخدمت هذا الكوبون بالحد المسموح', { field: 'couponCode' });
  return { id: c.id, discount: couponDiscount(listPrice, { kind: c.kind, value: c.value }) };
}

/**
 * The price, discount, fee and amount of a payment — the one computation for
 * quotes and requests. Order: the period's price; the coupon's discount on
 * that price; the period's fee on that same price (never discounted);
 * amount = price − discount + fee.
 */
async function price(q: Queryable, userId: number, s: BillingSettings, input: { billingPeriod: BillingPeriod; couponCode?: string | null }, lock: boolean) {
  const listPrice = priceOf(s, input.billingPeriod);
  const coupon = input.couponCode ? await checkCoupon(q, userId, input.couponCode, input.billingPeriod, listPrice, lock) : null;
  const discount = coupon?.discount ?? '0.00';
  const fee = periodFee(s.periodFees, input.billingPeriod, listPrice);
  const feeAmount = fee?.amount ?? '0.00';
  return { coupon, listPrice, discount, fee, feeAmount, amount: payableAmount(listPrice, discount, feeAmount) };
}

export async function quote(db: Database, userId: number, input: { billingPeriod: BillingPeriod; couponCode?: string | null }): Promise<Quote> {
  const p = await price(db, userId, await getSettings(db), input, false);
  return { billingPeriod: input.billingPeriod, listPrice: p.listPrice, discount: p.discount, feeAmount: p.feeAmount, fee: p.fee, amount: p.amount, couponCode: input.couponCode ?? null };
}

// ---------------------------------------------------------------- payment requests

/** What a file is, by its first bytes (the declared type is not trusted). */
export const detectProofType = (b: Buffer): ProofType | null => sniffType(b);

/** The proof as stored: an image decoded and re-encoded (no metadata or hidden content), or a PDF that can't run anything. */
async function decodeProof(proof: { type: ProofType; data: string }): Promise<{ bytes: Buffer; type: ProofType }> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(proof.data)) throw new ValidationError({ proof: t('ملف الإثبات تالف') });
  const bytes = Buffer.from(proof.data, 'base64');
  if (!bytes.length) throw new ValidationError({ proof: t('أرفق إثبات الدفع') });
  if (bytes.length > MAX_PROOF_BYTES) throw new ValidationError({ proof: t('حجم الإثبات 3 ميجابايت على الأكثر') });
  const type = detectProofType(bytes);
  if (!type || type !== proof.type) throw new ValidationError({ proof: t('الإثبات صورة (PNG أو JPG أو WEBP) أو PDF') });
  if (type === 'application/pdf') {
    checkPdf(bytes, 'proof');
    return { bytes, type };
  }
  const image = await sanitizeImage(bytes, type, DOCUMENT_IMAGE, 'proof');
  if (image.bytes.length > MAX_PROOF_BYTES) throw new ValidationError({ proof: t('حجم الإثبات 3 ميجابايت على الأكثر') });
  return { bytes: image.bytes, type: image.type };
}

const REQUEST_COLUMNS = `r.id, r.reference, r.billing_period, r.method, r.list_price, r.discount, r.fee_amount, r.fee, r.amount, c.code AS coupon_code, r.payer_reference,
  r.proof_type IS NOT NULL AS has_proof, r.proof_type, r.status, r.rejection_reason, r.created_at, r.reviewed_at`;
const REQUEST_FROM = 'payment_requests r LEFT JOIN coupons c ON c.id = r.coupon_id';

async function requestById(q: Queryable, id: number): Promise<PaymentRequest> {
  const { rows } = await q.query<Row>(`SELECT ${REQUEST_COLUMNS} FROM ${REQUEST_FROM} WHERE r.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الطلب غير موجود');
  return mapRow<PaymentRequest>(rows[0]);
}

const newReference = () => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `PRO-${Array.from(randomBytes(8), (b) => alphabet[b % alphabet.length]).join('')}`;
};

/**
 * Submit a payment request: the price and discount are computed here; the
 * proof is checked by its content. A retried submission (same request id)
 * returns the first request. One pending request per account.
 */
export function submitRequest(db: Database, userId: number, input: z.infer<typeof paymentRequestSchema>): Promise<PaymentRequest> {
  return db.transaction(async (tx) => {
    const again = await tx.query<{ id: number }>('SELECT id FROM payment_requests WHERE user_id = $1 AND request_id = $2', [userId, input.requestId]);
    if (again.rows[0]) return requestById(tx, again.rows[0].id);
    const pending = await tx.query('SELECT 1 FROM payment_requests WHERE user_id = $1 AND status = $2', [userId, 'pending']);
    if (pending.rows.length) throw new FinancialRuleError('DUPLICATE', 'لديك طلب قيد المراجعة بالفعل؛ انتظر نتيجته أو ألغه أولاً', { field: 'method' });
    const s = await getSettings(tx);
    const method = s.paymentMethods[input.method];
    if (!PAYMENT_METHODS.includes(input.method) || !method?.enabled) throw new FinancialRuleError('INVALID_INPUT', 'طريقة الدفع هذه غير متاحة حالياً', { field: 'method' });
    // Price, discount and fee from the settings now — never from the client — and kept on the request as they are.
    const { coupon, listPrice, discount, fee, feeAmount, amount } = await price(tx, userId, s, input, true);
    const proof = input.proof ? await decodeProof(input.proof) : null;
    if (Money.of(amount).isPositive() && !proof) throw new ValidationError({ proof: t('أرفق إثبات الدفع') });
    let id: number | undefined;
    for (let attempt = 0; id === undefined; attempt++) {
      try {
        const { rows } = await tx.query<{ id: number }>(
          `INSERT INTO payment_requests (user_id, reference, billing_period, method, list_price, discount, fee_amount, fee, amount, coupon_id, payer_reference, proof, proof_type, proof_size, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, $14, $15::jsonb, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
          [userId, newReference(), input.billingPeriod, input.method, listPrice, discount, amount, coupon?.id ?? null, input.payerReference, proof?.bytes ?? null, proof?.type ?? null, proof?.bytes.length ?? null, input.requestId, feeAmount, fee ? JSON.stringify(fee) : null],
        );
        id = rows[0]!.id;
      } catch (e) {
        // A reference already taken (1 in 10^12): another one. Anything else is a real error.
        if ((e as { code?: string }).code !== '23505' || !String((e as Error).message).includes('reference') || attempt > 2) throw e;
      }
    }
    if (coupon) await tx.query('INSERT INTO coupon_redemptions (coupon_id, user_id, payment_request_id, amount_off) VALUES ($1, $2, $3, $4)', [coupon.id, userId, id, discount]);
    return requestById(tx, id);
  });
}

/** The account withdraws its pending request; the coupon is released. */
export function cancelRequest(db: Database, userId: number, id: number): Promise<PaymentRequest> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ status: string }>('SELECT status FROM payment_requests WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, userId]);
    if (!rows[0]) throw new NotFoundError('الطلب غير موجود');
    if (rows[0].status === 'cancelled') return requestById(tx, id);
    if (rows[0].status !== 'pending') throw new FinancialRuleError('INVALID_STATE', 'لا يمكن إلغاء طلب تمت مراجعته');
    await tx.query(`UPDATE payment_requests SET status = 'cancelled' WHERE id = $1`, [id]);
    await tx.query('UPDATE coupon_redemptions SET released_at = now() WHERE payment_request_id = $1 AND released_at IS NULL', [id]);
    return requestById(tx, id);
  });
}

/** A request's proof: for its owner (userId) or for administrators (userId null). */
export async function proofOf(db: Database, id: number, userId: number | null): Promise<{ type: ProofType; data: Buffer }> {
  const { rows } = await db.query<{ proof: Buffer | Uint8Array | null; proof_type: ProofType | null }>(
    `SELECT proof, proof_type FROM payment_requests WHERE id = $1 AND ($2::int IS NULL OR user_id = $2)`,
    [id, userId],
  );
  const r = rows[0];
  if (!r?.proof || !r.proof_type) throw new NotFoundError('لا يوجد إثبات لهذا الطلب');
  return { type: r.proof_type, data: Buffer.from(r.proof) };
}

// ---------------------------------------------------------------- the account's page

const PERIOD_COLUMNS = `p.id, p.source, p.billing_period, p.starts_at, p.ends_at, p.status, r.reference, p.note, p.created_at`;

/**
 * The account's plan page. `aiPerDay` is the assistant's own daily allowance, the same for every account whatever its
 * plan (null while the assistant is off): the page never promises more questions than the assistant answers.
 */
export async function myBilling(db: Database, userId: number, aiPerDay: number | null = null): Promise<MyBilling> {
  const shown = (l: PlanLimits): PlanLimits => (aiPerDay === null ? l : { ...l, aiPerDay: Math.min(l.aiPerDay ?? aiPerDay, aiPerDay) });
  const [state, s, used] = await Promise.all([planState(db, userId), getSettings(db), trialUsed(db, userId)]);
  const usageEntries = await Promise.all(PLAN_LIMIT_KEYS.map(async (k) => [k, await usage(db, userId, k)] as const));
  const periods = await db.query<Row>(`SELECT ${PERIOD_COLUMNS} FROM user_plans p LEFT JOIN payment_requests r ON r.id = p.payment_request_id WHERE p.user_id = $1 ORDER BY p.starts_at DESC, p.id DESC`, [userId]);
  const requests = await db.query<Row>(`SELECT ${REQUEST_COLUMNS} FROM ${REQUEST_FROM} WHERE r.user_id = $1 ORDER BY r.created_at DESC, r.id DESC LIMIT 50`, [userId]);
  return {
    plan: state.pro ? 'pro' : 'free',
    proUntil: state.proUntil,
    inGrace: state.inGrace,
    onTrial: state.onTrial,
    trialAvailable: s.trialEnabled && !used && !state.pro,
    trialDays: s.trialDays,
    limits: shown(state.pro ? PRO_LIMITS : s.freeLimits),
    freeLimits: shown(s.freeLimits),
    proLimits: shown(PRO_LIMITS),
    usage: Object.fromEntries(usageEntries) as MyBilling['usage'],
    prices: { monthly: s.proMonthlyPrice, annual: s.proAnnualPrice },
    methods: PAYMENT_METHODS.filter((m) => s.paymentMethods[m]?.enabled).map((m) => {
      const link = s.paymentMethods[m].link;
      return { method: m, account: s.paymentMethods[m].account, instructions: s.paymentMethods[m].instructions, link: m === 'instapay' && link && isPaymentLink(link) ? link : null };
    }),
    fees: { monthly: s.periodFees.monthly?.enabled ? s.periodFees.monthly : null, annual: s.periodFees.annual?.enabled ? s.periodFees.annual : null },
    telegramUrl: s.telegramUrl && isTelegramLink(s.telegramUrl) ? s.telegramUrl : null,
    proFeatures: s.proFeatures,
    periods: mapRows<PlanPeriod>(periods.rows),
    requests: mapRows<PaymentRequest>(requests.rows),
  };
}

// ---------------------------------------------------------------- administration: requests

/** Payment requests, pending first then newest — a page of them (the order is stable: it ends with the id). */
export async function listRequests(db: Queryable, status: string | null, page: PageQuery = { page: 1, pageSize: 25 }): Promise<Paged<AdminPaymentRequest>> {
  const { limit, offset } = pageBounds(page);
  const [{ rows }, count] = await Promise.all([
    db.query<Row>(
      `SELECT ${REQUEST_COLUMNS}, r.user_id, u.email, r.proof_size, rv.email AS reviewed_by
         FROM ${REQUEST_FROM} JOIN users u ON u.id = r.user_id LEFT JOIN users rv ON rv.id = r.reviewed_by
        WHERE ($1::text IS NULL OR r.status = $1)
        ORDER BY r.status = 'pending' DESC, r.created_at DESC, r.id DESC LIMIT $2 OFFSET $3`,
      [status, limit, offset],
    ),
    db.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_requests r WHERE ($1::text IS NULL OR r.status = $1)', [status]),
  ]);
  return { items: mapRows<AdminPaymentRequest>(rows), total: count.rows[0]!.n, page: page.page, pageSize: page.pageSize };
}

/** Pro time is added after the account's latest active time (so paying early extends rather than overlaps). */
export const NEXT_START = `greatest(now(), coalesce((SELECT max(ends_at) FROM user_plans WHERE user_id = $1 AND status = 'active'), now()))`;

/**
 * Approve a pending request: the account gets one period of Pro, starting
 * now or when its current Pro time ends. Approving again changes nothing.
 */
export function approveRequest(db: Database, adminId: number, id: number): Promise<{ request: AdminPaymentRequest; changed: boolean }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ user_id: number; status: string; billing_period: BillingPeriod }>('SELECT user_id, status, billing_period FROM payment_requests WHERE id = $1 FOR UPDATE', [id]);
    const r = rows[0];
    if (!r) throw new NotFoundError('الطلب غير موجود');
    if (r.status === 'approved') return { request: await adminRequest(tx, id), changed: false };
    if (r.status !== 'pending') throw new FinancialRuleError('INVALID_STATE', 'الطلب ليس قيد المراجعة');
    await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, r.user_id]);
    await tx.query(
      `INSERT INTO user_plans (user_id, source, billing_period, starts_at, ends_at, payment_request_id, created_by)
       SELECT $1, 'payment', $2, s, s + CASE WHEN $2 = 'annual' THEN interval '1 year' ELSE interval '1 month' END, $3, $4 FROM (SELECT ${NEXT_START} AS s) x
       ON CONFLICT (payment_request_id) DO NOTHING`,
      [r.user_id, r.billing_period, id, adminId],
    );
    await tx.query(`UPDATE payment_requests SET status = 'approved', reviewed_by = $2, reviewed_at = now() WHERE id = $1`, [id, adminId]);
    // A referred account's first paid approval counts for its referrer (and may grant a reward).
    await referrals.onPaymentApproved(tx, r.user_id, id);
    return { request: await adminRequest(tx, id), changed: true };
  });
}

/** Reject a pending request with a reason: no Pro, and its coupon is released. Rejecting again changes nothing. */
export function rejectRequest(db: Database, adminId: number, id: number, reason: string): Promise<{ request: AdminPaymentRequest; changed: boolean }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ status: string }>('SELECT status FROM payment_requests WHERE id = $1 FOR UPDATE', [id]);
    if (!rows[0]) throw new NotFoundError('الطلب غير موجود');
    if (rows[0].status === 'rejected') return { request: await adminRequest(tx, id), changed: false };
    if (rows[0].status !== 'pending') throw new FinancialRuleError('INVALID_STATE', 'الطلب ليس قيد المراجعة');
    await tx.query(`UPDATE payment_requests SET status = 'rejected', rejection_reason = $2, reviewed_by = $3, reviewed_at = now() WHERE id = $1`, [id, reason, adminId]);
    await tx.query('UPDATE coupon_redemptions SET released_at = now() WHERE payment_request_id = $1 AND released_at IS NULL', [id]);
    return { request: await adminRequest(tx, id), changed: true };
  });
}

async function adminRequest(q: Queryable, id: number): Promise<AdminPaymentRequest> {
  const { rows } = await q.query<Row>(
    `SELECT ${REQUEST_COLUMNS}, r.user_id, u.email, r.proof_size, rv.email AS reviewed_by
       FROM ${REQUEST_FROM} JOIN users u ON u.id = r.user_id LEFT JOIN users rv ON rv.id = r.reviewed_by WHERE r.id = $1`,
    [id],
  );
  return mapRow<AdminPaymentRequest>(rows[0]!);
}

// ---------------------------------------------------------------- administration: coupons

const COUPON_SELECT = `SELECT c.id, c.code, c.kind, c.value, c.starts_at, c.ends_at, c.max_redemptions, c.per_user_limit, c.periods, c.min_amount, c.active, c.created_at,
    (SELECT count(*)::int FROM coupon_redemptions x WHERE x.coupon_id = c.id AND x.released_at IS NULL) AS redeemed
  FROM coupons c`;

export async function listCoupons(db: Queryable): Promise<Coupon[]> {
  return mapRows<Coupon>((await db.query<Row>(`${COUPON_SELECT} ORDER BY c.active DESC, c.created_at DESC`)).rows);
}

async function couponById(db: Queryable, id: number): Promise<Coupon> {
  const { rows } = await db.query<Row>(`${COUPON_SELECT} WHERE c.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('الكوبون غير موجود');
  return mapRow<Coupon>(rows[0]);
}

async function duplicateCode<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new FinancialRuleError('DUPLICATE', 'يوجد كوبون بنفس الكود', { field: 'code' });
    throw e;
  }
}

export async function createCoupon(db: Database, adminId: number, input: z.infer<typeof couponSchema>): Promise<Coupon> {
  const { rows } = await duplicateCode(() =>
    db.query<{ id: number }>(
      `INSERT INTO coupons (code, kind, value, starts_at, ends_at, max_redemptions, per_user_limit, periods, min_amount, active, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [input.code, input.kind, input.value, input.startsAt, input.endsAt, input.maxRedemptions, input.perUserLimit, input.periods, input.minAmount, input.active, adminId],
    ),
  );
  return couponById(db, rows[0]!.id);
}

export async function editCoupon(db: Database, id: number, patch: z.infer<typeof couponEditSchema>): Promise<Coupon> {
  await couponById(db, id);
  const stmt = buildUpdate('coupons', id, { ...patch });
  if (stmt) await duplicateCode(() => db.query(stmt.sql, stmt.params));
  return couponById(db, id);
}

export async function couponUsage(db: Queryable, id: number): Promise<CouponRedemption[]> {
  await couponById(db, id);
  const { rows } = await db.query<Row>(
    `SELECT x.id, u.email, r.reference, r.status, x.amount_off, x.released_at, x.created_at
       FROM coupon_redemptions x JOIN users u ON u.id = x.user_id JOIN payment_requests r ON r.id = x.payment_request_id
      WHERE x.coupon_id = $1 ORDER BY x.created_at DESC LIMIT 500`,
    [id],
  );
  return mapRows<CouponRedemption>(rows);
}

// ---------------------------------------------------------------- administration: subscribers

/** Accounts that have or had Pro, or (with a search) any account matching the e-mail. */
/** Accounts with Pro time (or matching the search) — a page of them, current Pro first. */
export async function listSubscribers(db: Queryable, search: string | null, page: PageQuery = { page: 1, pageSize: 25 }): Promise<Paged<Subscriber>> {
  const { limit, offset } = pageBounds(page);
  const where = `CASE WHEN $1::text IS NULL THEN EXISTS (SELECT 1 FROM user_plans x WHERE x.user_id = u.id) ELSE u.email ILIKE '%' || $1 || '%' END`;
  const [{ rows }, count] = await Promise.all([
    db.query<Row>(
      `SELECT u.id AS user_id, u.email,
              cur.ends_at AS pro_until, cur.source,
              (SELECT count(*)::int FROM user_plans x WHERE x.user_id = u.id) AS periods
         FROM users u
         LEFT JOIN LATERAL (SELECT p.ends_at, p.source FROM user_plans p WHERE p.user_id = u.id AND ${COVERS_NOW} ORDER BY p.ends_at DESC LIMIT 1) cur ON true
        WHERE ${where}
        ORDER BY cur.ends_at DESC NULLS LAST, u.id DESC LIMIT $2 OFFSET $3`,
      [search, limit, offset],
    ),
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM users u WHERE ${where}`, [search]),
  ]);
  return { items: rows.map((r) => ({ ...mapRow<Subscriber>(r), plan: r.pro_until ? 'pro' : 'free' })), total: count.rows[0]!.n, page: page.page, pageSize: page.pageSize };
}

export async function userPeriods(db: Queryable, userId: number): Promise<PlanPeriod[]> {
  const { rows } = await db.query<Row>(`SELECT ${PERIOD_COLUMNS} FROM user_plans p LEFT JOIN payment_requests r ON r.id = p.payment_request_id WHERE p.user_id = $1 ORDER BY p.starts_at DESC, p.id DESC`, [userId]);
  return mapRows<PlanPeriod>(rows);
}

async function userExists(q: Queryable, userId: number) {
  if (!(await q.query('SELECT 1 FROM users WHERE id = $1', [userId])).rows.length) throw new NotFoundError('الحساب غير موجود');
}

/** Give Pro time: from now, or from the end of the current Pro time (extend). */
export function grantPro(db: Database, adminId: number, userId: number, days: number, note: string | null): Promise<PlanPeriod[]> {
  return db.transaction(async (tx) => {
    await userExists(tx, userId);
    await tx.query('SELECT pg_advisory_xact_lock($1, $2)', [LIMIT_LOCK, userId]);
    await tx.query(
      `INSERT INTO user_plans (user_id, source, starts_at, ends_at, note, created_by)
       SELECT $1, 'admin', s, s + make_interval(days => $2), $3, $4 FROM (SELECT ${NEXT_START} AS s) x`,
      [userId, days, note, adminId],
    );
    return userPeriods(tx, userId);
  });
}

/** End Pro now: every active period is cancelled (or revoked); the history stays. */
export function endPro(db: Database, userId: number, status: 'cancelled' | 'revoked', note: string | null): Promise<{ periods: PlanPeriod[]; ended: number }> {
  return db.transaction(async (tx) => {
    await userExists(tx, userId);
    const { rows } = await tx.query(
      `UPDATE user_plans SET status = $2, ended_at = now(), note = coalesce($3, note) WHERE user_id = $1 AND status = 'active' AND ends_at > now() RETURNING id`,
      [userId, status, note],
    );
    return { periods: await userPeriods(tx, userId), ended: rows.length };
  });
}

// ---------------------------------------------------------------- administration: numbers

/** Revenue counts approved payments reviewed after the baseline (none set = all of them). */
const AFTER_BASELINE = `(b.revenue_since IS NULL OR r.reviewed_at > b.revenue_since)`;

export async function stats(db: Queryable): Promise<BillingStats> {
  const { rows } = await db.query<Row>(
    `WITH b AS (SELECT revenue_since FROM billing_settings)
     SELECT (SELECT count(DISTINCT p.user_id)::int FROM user_plans p WHERE ${COVERS_NOW} AND p.source <> 'trial') AS pro_accounts,
            (SELECT count(DISTINCT p.user_id)::int FROM user_plans p WHERE ${COVERS_NOW} AND p.source = 'trial') AS trial_accounts,
            (SELECT count(*)::int FROM payment_requests WHERE status = 'pending') AS pending_requests,
            (SELECT count(*)::int FROM payment_requests WHERE status = 'approved' AND reviewed_at >= date_trunc('month', now())) AS approved_this_month,
            (SELECT coalesce(sum(r.amount), 0) FROM payment_requests r, b WHERE r.status = 'approved' AND r.reviewed_at >= date_trunc('month', now()) AND ${AFTER_BASELINE}) AS revenue_this_month,
            (SELECT coalesce(sum(r.amount), 0) FROM payment_requests r, b WHERE r.status = 'approved' AND ${AFTER_BASELINE}) AS revenue_total,
            (SELECT revenue_since FROM b) AS revenue_since,
            (SELECT count(*)::int FROM coupon_redemptions WHERE released_at IS NULL) AS coupon_redemptions`,
  );
  const s = mapRow<BillingStats>(rows[0]!);
  return {
    ...s,
    revenueThisMonth: Money.of(s.revenueThisMonth).toString(),
    revenueTotal: Money.of(s.revenueTotal).toString(),
    revenueSince: s.revenueSince ? new Date(s.revenueSince).toISOString() : null,
  };
}

/**
 * «تصفير الإيرادات»: revenue counts from now. Moves the reporting baseline
 * only — no payment request, plan, coupon or account is changed or deleted.
 * Returns the figures as they were (for the audit log) and after.
 */
export async function resetRevenue(db: Database): Promise<{ before: BillingStats; after: BillingStats }> {
  return db.transaction(async (tx) => {
    const before = await stats(tx);
    await tx.query('UPDATE billing_settings SET revenue_since = now()');
    return { before, after: await stats(tx) };
  });
}
