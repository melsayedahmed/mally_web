/**
 * User management & support: browse one user's records, find inconsistencies
 * and run a fixed set of repair actions, for administrators.
 *
 * - Everything runs as the target user (asTenantWithin: row-level security +
 *   the restricted role), so a request can only ever reach that user's rows,
 *   whatever ids it sends.
 * - Reads, previews and diagnostics run in transactions that are always rolled
 *   back (nothing an administrator looks at is saved; a preview
 *   is a dry run of the real operation in such a transaction,
 *   so it reports exactly what the app's own rules would say).
 * - Actions call the same services the user's own screens call (wallet and
 *   credit-card rules: archive only at zero, delete only when unused, cards
 *   with history keep it…); nothing here writes a financial row directly.
 * - Never an amount, balance, weight or description: yes/no facts only, and
 *   money-like numbers are removed from the services' messages.
 * - Not on one's own account nor on another administrator's.
 * - Permanent card deletion (card.purge): the primary administrator only — the
 *   app's original owner account (users.is_legacy_owner, set by the
 *   migrations, never by a request) with the admin role — checked on every
 *   section, preview and execute, and again inside the transaction that runs it.
 * - Every attempt (succeeded or failed) goes to the append-only admin_actions
 *   audit with its reason; a success also notifies the user.
 */
import { createHash } from 'node:crypto';
import {
  type IsoDate,
  Money,
  type SupportAction,
  type SupportActionResult,
  type SupportAuditEntry,
  type SupportEntityType,
  type SupportExecuteInput,
  type SupportField,
  type SupportIssue,
  type SupportPreview,
  type SupportPreviewInput,
  type SupportRecord,
  type SupportSection,
  type SupportSectionPage,
  type SupportTone,
  SUPPORT_ACTIONS,
  WALLET_TYPE_LABELS,
  type WalletType,
  walletUpdateSchema,
  today,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { asTenantWithin } from '../db/tenant';
import { verifyPassword } from '../lib/auth';
import { HttpError, NotFoundError } from '../lib/errors';
import { logSecurityEvent } from '../lib/security-log';
import { type CardPurgeScope, purgeBlockers, purgeCard, purgeScope } from './credit-card-purge.service';
import * as cards from './credit-card.service';
import { notify } from './notifications.service';
import * as wallets from './wallet.service';

export const SUPPORT_PAGE_SIZE = 25;

export interface Actor {
  userId: number;
  client?: string;
  requestId?: string;
}

// ---------------------------------------------------------------- access

/** The account support works on: exists, isn't the administrator's own, isn't another administrator's. */
async function targetAccount(q: Queryable, actorId: number, userId: number): Promise<{ id: number; email: string }> {
  const { rows } = await q.query<{ id: number; email: string; role: string }>('SELECT id, email, role FROM users WHERE id = $1', [userId]);
  const user = rows[0];
  if (!user) throw new HttpError(404, 'NOT_FOUND', 'المستخدم غير موجود');
  if (user.id === actorId) throw new HttpError(403, 'FORBIDDEN', 'أدوات الدعم لا تعمل على حسابك أنت — استخدم صفحات التطبيق العادية');
  if (user.role === 'admin') throw new HttpError(403, 'FORBIDDEN', 'أدوات الدعم لا تعمل على حساب مسؤول آخر');
  return { id: user.id, email: user.email };
}

/** The primary administrator: the app's original owner account, still an active administrator. */
export async function isPrimaryAdmin(q: Queryable, actorId: number): Promise<boolean> {
  const { rows } = await q.query<{ ok: boolean }>("SELECT (role = 'admin' AND is_legacy_owner AND status = 'active') AS ok FROM users WHERE id = $1", [actorId]);
  return rows[0]?.ok === true;
}

const PRIMARY_ONLY = 'هذا الإجراء متاح للمسؤول الرئيسي فقط';
async function assertAllowedFor(q: Queryable, actorId: number, action: SupportAction): Promise<void> {
  if (SUPPORT_ACTIONS[action].primaryOnly && !(await isPrimaryAdmin(q, actorId))) throw new HttpError(403, 'FORBIDDEN', PRIMARY_ONLY);
}

/**
 * As the user, in a transaction that is always rolled back: reading a card
 * brings its statements up to date (a write the user's own visit would make),
 * and an administrator looking must leave no trace in the user's data.
 */
function readAsUser<T>(db: Database, actorId: number, userId: number, fn: (t: Database, target: { id: number; email: string }) => Promise<T>): Promise<T> {
  return rolledBack(db, async (tx) => {
    const target = await targetAccount(tx, actorId, userId);
    return asTenantWithin(tx, userId, (t) => fn(t, target));
  });
}

/** A transaction that is always rolled back (reads, previews): `fn`'s result is carried out by the error. */
class RolledBack<T> extends Error {
  constructor(readonly value: T) {
    super('rolled back');
  }
}
async function rolledBack<T>(db: Database, fn: (tx: Queryable) => Promise<T>): Promise<T> {
  try {
    await db.transaction(async (tx) => {
      throw new RolledBack(await fn(tx));
    });
  } catch (err) {
    if (err instanceof RolledBack) return err.value as T;
    throw err;
  }
  throw new Error('unreachable');
}

/**
 * A service's refusal, without money: numbers with decimals or thousands
 * separators, and runs of 4+ digits (amounts, also dates) become "…". Small
 * counts stay ("linked to 3 transactions").
 */
export function withoutAmounts(message: string): string {
  return message.replace(/[-−]?[\d٠-٩][\d٠-٩,٬]*(?:[.٫][\d٠-٩]+)?/g, (n) => (/[.٫,٬]/.test(n) || n.replace(/\D/g, '').length >= 4 ? '…' : n));
}

const errorCode = (err: unknown): string => {
  const e = err as { code?: unknown; status?: unknown };
  if (typeof e?.code === 'string' && /^[A-Z_]{1,40}$/.test(e.code)) return e.code;
  return 'FAILED';
};

// ---------------------------------------------------------------- labels

const STATUS: Record<string, { label: string; tone: SupportTone }> = {
  active: { label: 'نشط', tone: 'success' },
  archived: { label: 'مؤرشف', tone: 'neutral' },
  disabled: { label: 'موقوف مؤقتاً', tone: 'warning' },
  deleted: { label: 'محذوف (السجل محفوظ)', tone: 'danger' },
  settled: { label: 'مسدَّد', tone: 'neutral' },
  partially_settled: { label: 'مسدَّد جزئياً', tone: 'info' },
  open: { label: 'مفتوح', tone: 'info' },
  completed: { label: 'مكتمل', tone: 'neutral' },
  cancelled: { label: 'ملغى', tone: 'neutral' },
  paused: { label: 'متوقف', tone: 'warning' },
  ended: { label: 'منتهٍ', tone: 'neutral' },
  pending: { label: 'قيد المراجعة', tone: 'info' },
  approved: { label: 'مقبول', tone: 'success' },
  rejected: { label: 'مرفوض', tone: 'danger' },
  revoked: { label: 'مسحوب', tone: 'danger' },
  locked: { label: 'مقفل', tone: 'info' },
  matured: { label: 'مستحق', tone: 'info' },
  redeemed: { label: 'مسترد', tone: 'neutral' },
  recorded: { label: 'مسجَّل', tone: 'neutral' },
};
const status = (s: string) => STATUS[s] ?? { label: s, tone: 'neutral' as SupportTone };

const iso = (v: Date | string | null | undefined): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));
const field = (label: string, value: SupportField['value'], kind: SupportField['kind'] = 'text'): SupportField => ({ label, value, kind });
const date = (label: string, v: Date | string | null | undefined) => field(label, iso(v), 'date');
const n = (label: string, v: number) => field(label, v, 'count');

// ---------------------------------------------------------------- sections

type Loaded = { records: SupportRecord[]; total: number };
type Loader = (t: Database, offset: number) => Promise<Loaded>;
const LIMIT = `LIMIT ${SUPPORT_PAGE_SIZE} OFFSET $1`;
const total = async (t: Queryable, sql: string) => (await t.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) x`)).rows[0]!.n;

/** Which wallets have a zero balance (a yes/no fact; the balance itself never leaves). */
async function zeroBalances(t: Queryable): Promise<Map<number, boolean>> {
  const list = await wallets.listWalletsWithBalances(t);
  return new Map(list.map((w) => [w.id, Money.of(w.balance.balance).isZero()]));
}
async function cardHasBalance(t: Queryable, id: number): Promise<boolean> {
  const { summary } = await cards.load(t, await cards.cardRow(t, id), today());
  return Money.of(summary.figures.outstanding).isPositive() || Money.of(summary.figures.creditBalance).isPositive();
}
const cardWalletStatus = (cardStatus: string) => (cardStatus === 'archived' ? 'archived' : 'active');

const WALLETS_SQL = `
  SELECT w.id, w.name, w.type, w.status, btrim(w.currency) AS currency, w.opening_date::text AS opening_date, w.created_at, w.updated_at, c.id AS card_id, c.name AS card_name,
         (SELECT count(*)::int FROM wallet_movements m WHERE m.wallet_id = w.id) AS movements,
         (SELECT count(*)::int FROM recurring_transactions r WHERE (r.wallet_id = w.id OR r.to_wallet_id = w.id) AND r.status = 'active') AS recurring
    FROM wallets w LEFT JOIN credit_cards c ON c.wallet_id = w.id`;

const walletsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ id: number; name: string; type: WalletType; status: string; currency: string; opening_date: string; created_at: Date; updated_at: Date; card_id: number | null; card_name: string | null; movements: number; recurring: number }>(
    `${WALLETS_SQL} ORDER BY w.status, w.id ${LIMIT}`,
    [offset],
  );
  const zero = await zeroBalances(t);
  return {
    total: await total(t, 'SELECT 1 FROM wallets'),
    records: rows.map((w) => ({
      id: w.id,
      entity: 'wallet',
      kind: WALLET_TYPE_LABELS[w.type] ?? w.type,
      title: w.name,
      status: status(w.status),
      fields: [
        field('العملة', w.currency),
        date('تاريخ الرصيد الافتتاحي', w.opening_date),
        date('أُنشئت', w.created_at),
        date('آخر تعديل', w.updated_at),
        n('حركات مسجلة', w.movements),
        n('معاملات متكررة نشطة', w.recurring),
        field('الرصيد صفر', zero.get(w.id) ?? null, 'flag'),
        field('بطاقة ائتمان مرتبطة', w.card_id ? `#${w.card_id} ${w.card_name}` : null),
      ],
      // A card's wallet is managed through the card (its name and status follow the card).
      actions: w.card_id ? [] : w.status === 'archived' ? ['wallet.rename', 'wallet.restore', 'wallet.delete'] : ['wallet.rename', 'wallet.archive', 'wallet.delete'],
    })),
  };
};

const CARDS_SQL = `
  SELECT c.id, c.name, c.issuer, c.last_four, c.status, c.deleted_at, c.created_at, c.updated_at, c.wallet_id, w.status AS wallet_status,
         (SELECT count(*)::int FROM wallet_movements m WHERE m.wallet_id = c.wallet_id) AS movements,
         (SELECT count(*)::int FROM credit_card_statements s WHERE s.card_id = c.id) AS statements,
         (SELECT count(*)::int FROM credit_card_installment_plans p WHERE p.card_id = c.id) AS plans,
         (SELECT count(*)::int FROM credit_card_installment_plans p WHERE p.card_id = c.id AND p.status = 'active') AS active_plans
    FROM credit_cards c JOIN wallets w ON w.id = c.wallet_id`;
type CardSql = { id: number; name: string; issuer: string | null; last_four: string | null; status: string; deleted_at: Date | null; created_at: Date; updated_at: Date; wallet_id: number; wallet_status: string; movements: number; statements: number; plans: number; active_plans: number };

function cardActions(c: Pick<CardSql, 'status' | 'deleted_at' | 'wallet_status'>): SupportAction[] {
  if (c.deleted_at) return ['card.restore'];
  const list: SupportAction[] = c.status === 'active' ? ['card.disable', 'card.archive'] : c.status === 'disabled' ? ['card.activate', 'card.archive'] : ['card.activate'];
  list.push('card.delete');
  if (c.wallet_status !== cardWalletStatus(c.status)) list.push('card.sync_wallet');
  return list;
}

const cardsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<CardSql>(`${CARDS_SQL} ORDER BY c.deleted_at NULLS FIRST, c.id ${LIMIT}`, [offset]);
  const records: SupportRecord[] = [];
  for (const c of rows) {
    records.push({
      id: c.id,
      entity: 'credit_card',
      kind: 'بطاقة ائتمان',
      title: c.name,
      status: status(c.deleted_at ? 'deleted' : c.status),
      fields: [
        field('آخر 4 أرقام', c.last_four ? `•••• ${c.last_four}` : null),
        field('جهة الإصدار', c.issuer),
        field('محفظة البطاقة', c.wallet_id, 'id'),
        field('حالة محفظة البطاقة', status(c.wallet_status).label, 'label'),
        field('حالة المحفظة تطابق البطاقة', c.wallet_status === cardWalletStatus(c.status), 'flag'),
        date('أُضيفت', c.created_at),
        date('حُذفت', c.deleted_at),
        n('حركات', c.movements),
        n('كشوف حساب', c.statements),
        n('خطط تقسيط', c.plans),
        n('خطط تقسيط نشطة', c.active_plans),
        field('عليها مستحق أو رصيد دائن', await cardHasBalance(t, c.id), 'flag'),
      ],
      actions: cardActions(c),
    });
  }
  return { total: await total(t, 'SELECT 1 FROM credit_cards'), records };
};

const TRANSACTIONS_SQL = `
  SELECT 'income' AS kind, i.id, i.date::text AS date, i.created_at, i.wallet_id, NULL::int AS to_wallet_id, i.import_batch_id, NULL::int AS transfer_id FROM income_transactions i
  UNION ALL SELECT 'expense', e.id, e.date::text, e.created_at, e.wallet_id, NULL, e.import_batch_id, e.transfer_id FROM expense_transactions e
  UNION ALL SELECT 'transfer', x.id, x.date::text, x.created_at, x.from_wallet_id, x.to_wallet_id, x.import_batch_id, NULL FROM wallet_transfers x`;
const TX_KIND: Record<string, string> = { income: 'دخل', expense: 'مصروف', transfer: 'تحويل بين المحافظ' };

const transactionsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ kind: string; id: number; date: string; created_at: Date; wallet: string | null; to_wallet: string | null; import_batch_id: number | null; transfer_id: number | null }>(
    `SELECT x.kind, x.id, x.date, x.created_at, w.name AS wallet, tw.name AS to_wallet, x.import_batch_id, x.transfer_id
       FROM (${TRANSACTIONS_SQL}) x LEFT JOIN wallets w ON w.id = x.wallet_id LEFT JOIN wallets tw ON tw.id = x.to_wallet_id
      ORDER BY x.date DESC, x.created_at DESC, x.kind, x.id DESC ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, TRANSACTIONS_SQL),
    records: rows.map((r) => ({
      id: r.id,
      entity: null,
      kind: TX_KIND[r.kind]!,
      title: null,
      status: status('recorded'),
      fields: [
        date('التاريخ', r.date),
        field(r.kind === 'transfer' ? 'من محفظة' : 'المحفظة', r.wallet),
        ...(r.kind === 'transfer' ? [field('إلى محفظة', r.to_wallet)] : []),
        ...(r.transfer_id ? [field('رسوم التحويل رقم', r.transfer_id, 'id')] : []),
        field('مستوردة من ملف', r.import_batch_id !== null, 'flag'),
        date('سُجّلت', r.created_at),
      ],
      actions: [],
    })),
  };
};

const INSTALLMENTS_SQL = `
  SELECT 'card_plan' AS kind, p.id, c.name AS title, p.status, p.purchase_date::text AS date, p.first_due_date::text AS due, p.created_at, p.installment_count AS lines,
         (SELECT count(*)::int FROM credit_card_installment_payments x JOIN credit_card_installments l ON l.id = x.line_id WHERE l.plan_id = p.id AND x.reversed_at IS NULL) AS payments
    FROM credit_card_installment_plans p JOIN credit_cards c ON c.id = p.card_id
  UNION ALL
  SELECT 'debt', d.id, NULL, d.status, d.date::text, d.due_date::text, d.created_at,
         (SELECT count(*)::int FROM debt_installments i WHERE i.debt_id = d.id), (SELECT count(*)::int FROM debt_repayments r WHERE r.debt_id = d.id)
    FROM debts d
  UNION ALL
  SELECT 'loan', l.id, NULL, l.status, l.date::text, l.due_date::text, l.created_at, 0, (SELECT count(*)::int FROM loan_repayments r WHERE r.loan_id = l.id)
    FROM loans l`;
const INSTALLMENT_KIND: Record<string, string> = { card_plan: 'خطة تقسيط على بطاقة', debt: 'دين', loan: 'سلفة' };

const installmentsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ kind: string; id: number; title: string | null; status: string; date: string; due: string | null; created_at: Date; lines: number; payments: number }>(
    `SELECT * FROM (${INSTALLMENTS_SQL}) x ORDER BY x.created_at DESC, x.kind, x.id DESC ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, INSTALLMENTS_SQL),
    records: rows.map((r) => ({
      id: r.id,
      entity: null,
      kind: INSTALLMENT_KIND[r.kind]!,
      // A debt's or loan's other party is a third person: never shown.
      title: r.kind === 'card_plan' ? r.title : null,
      status: status(r.status),
      fields: [
        date('التاريخ', r.date),
        date(r.kind === 'card_plan' ? 'أول استحقاق' : 'تاريخ الاستحقاق', r.due),
        ...(r.kind === 'loan' ? [] : [n('عدد الأقساط', r.lines)]),
        n(r.kind === 'card_plan' ? 'أقساط مدفوعة' : 'سدادات مسجلة', r.payments),
        date('سُجّل', r.created_at),
      ],
      actions: [],
    })),
  };
};

const ASSOCIATIONS_SQL = 'SELECT 1 FROM associations';
const associationsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ id: number; name: string; status: string; start_date: string; installments_count: number; created_at: Date; updated_at: Date; wallet: string | null; payments: number; reversed: number; payouts: number }>(
    `SELECT a.id, a.name, a.status, a.start_date::text AS start_date, a.installments_count, a.created_at, a.updated_at, w.name AS wallet,
            (SELECT count(*)::int FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NULL) AS payments,
            (SELECT count(*)::int FROM association_payments p WHERE p.association_id = a.id AND p.reversed_at IS NOT NULL) AS reversed,
            (SELECT count(*)::int FROM association_payouts o WHERE o.association_id = a.id) AS payouts
       FROM associations a LEFT JOIN wallets w ON w.id = a.default_wallet_id
      ORDER BY a.created_at DESC, a.id DESC ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, ASSOCIATIONS_SQL),
    records: rows.map((a) => ({
      id: a.id,
      entity: null,
      kind: 'جمعية',
      title: a.name,
      status: status(a.status),
      fields: [
        date('تاريخ البداية', a.start_date),
        n('عدد الأقساط', a.installments_count),
        n('أقساط مدفوعة', a.payments),
        n('مدفوعات ملغاة', a.reversed),
        n('مرات القبض', a.payouts),
        field('المحفظة الافتراضية', a.wallet),
        date('آخر تعديل', a.updated_at),
      ],
      actions: [],
    })),
  };
};

const METALS_SQL = 'SELECT 1 FROM gold_transactions';
const METAL_KIND: Record<string, string> = { 'buy:gold': 'شراء ذهب', 'sell:gold': 'بيع ذهب', 'buy:silver': 'شراء فضة', 'sell:silver': 'بيع فضة' };
const metalsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ id: number; date: string; type: string; metal: string; karat: number; wallet: string | null; source_purchase_id: number | null; created_at: Date }>(
    `SELECT g.id, g.date::text AS date, g.type, g.metal, g.karat, w.name AS wallet, g.source_purchase_id, g.created_at
       FROM gold_transactions g LEFT JOIN wallets w ON w.id = g.wallet_id ORDER BY g.date DESC, g.id DESC ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, METALS_SQL),
    records: rows.map((g) => ({
      id: g.id,
      entity: null,
      kind: METAL_KIND[`${g.type}:${g.metal}`] ?? 'ذهب',
      title: null,
      status: status('recorded'),
      fields: [date('التاريخ', g.date), field('العيار', g.karat, 'count'), field('المحفظة', g.wallet), ...(g.source_purchase_id ? [field('من عملية الشراء رقم', g.source_purchase_id, 'id')] : []), date('سُجّلت', g.created_at)],
      actions: [],
    })),
  };
};

const INVESTMENTS_SQL = 'SELECT 1 FROM investment_portfolios';
const investmentsSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ id: number; name: string; status: string; created_at: Date; updated_at: Date; assets: number; transactions: number; reversed: number; dividends: number; clouds: number }>(
    `SELECT p.id, p.name, p.status, p.created_at, p.updated_at,
            (SELECT count(*)::int FROM investment_assets a WHERE a.portfolio_id = p.id) AS assets,
            (SELECT count(*)::int FROM investment_transactions x WHERE x.portfolio_id = p.id AND x.reversed_at IS NULL) AS transactions,
            (SELECT count(*)::int FROM investment_transactions x WHERE x.portfolio_id = p.id AND x.reversed_at IS NOT NULL) AS reversed,
            (SELECT count(*)::int FROM investment_dividends d JOIN investment_assets a ON a.id = d.asset_id WHERE a.portfolio_id = p.id) AS dividends,
            (SELECT count(*)::int FROM investment_clouds c WHERE c.portfolio_id = p.id) AS clouds
       FROM investment_portfolios p ORDER BY p.id ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, INVESTMENTS_SQL),
    records: rows.map((p) => ({
      id: p.id,
      entity: null,
      kind: 'محفظة استثمار',
      title: p.name,
      status: status(p.status),
      fields: [n('أسهم وأصول', p.assets), n('عمليات', p.transactions), n('عمليات ملغاة', p.reversed), n('توزيعات أرباح', p.dividends), n('سحابات ادخار', p.clouds), date('أُنشئت', p.created_at), date('آخر تعديل', p.updated_at)],
      actions: [],
    })),
  };
};

const CERTIFICATES_SQL = 'SELECT 1 FROM bank_certificates';
const certificatesSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ id: number; bank_name: string; name: string | null; start_date: string; maturity_date: string; redeemed_date: string | null; wallet: string | null; expected: number; received: number; created_at: Date }>(
    `SELECT b.id, b.bank_name, b.name, b.start_date::text AS start_date, b.maturity_date::text AS maturity_date, b.redeemed_date::text AS redeemed_date, w.name AS wallet, b.created_at,
            (SELECT count(*)::int FROM certificate_returns r WHERE r.certificate_id = b.id AND r.status = 'expected') AS expected,
            (SELECT count(*)::int FROM certificate_returns r WHERE r.certificate_id = b.id AND r.status = 'received') AS received
       FROM bank_certificates b LEFT JOIN wallets w ON w.id = b.wallet_id ORDER BY b.start_date DESC, b.id DESC ${LIMIT}`,
    [offset],
  );
  const now: IsoDate = today();
  return {
    total: await total(t, CERTIFICATES_SQL),
    records: rows.map((b) => ({
      id: b.id,
      entity: null,
      kind: 'شهادة بنكية',
      title: b.name ? `${b.bank_name} · ${b.name}` : b.bank_name,
      status: status(b.redeemed_date ? 'redeemed' : b.maturity_date <= now ? 'matured' : 'active'),
      fields: [date('تاريخ البداية', b.start_date), date('تاريخ الاستحقاق', b.maturity_date), date('تاريخ الاسترداد', b.redeemed_date), field('المحفظة', b.wallet), n('عوائد منتظرة', b.expected), n('عوائد مستلمة', b.received)],
      actions: [],
    })),
  };
};

const RECURRING_SQL = `
  SELECT 'recurring' AS kind, r.id, r.name AS title, r.status, r.next_date::text AS date, r.last_run_at, r.created_at,
         (SELECT count(*)::int FROM recurring_occurrences o WHERE o.recurring_id = r.id AND o.status = 'failed') AS failed, r.last_error IS NOT NULL AS has_error
    FROM recurring_transactions r
  UNION ALL
  SELECT 'budget', b.id, c.name, 'active', make_date(b.year, b.month, 1)::text, NULL, b.created_at, 0, false
    FROM budgets b LEFT JOIN expense_categories c ON c.id = b.category_id`;
const recurringSection: Loader = async (t, offset) => {
  const { rows } = await t.query<{ kind: string; id: number; title: string | null; status: string; date: string | null; last_run_at: Date | null; created_at: Date; failed: number; has_error: boolean }>(
    `SELECT * FROM (${RECURRING_SQL}) x ORDER BY x.kind DESC, x.created_at DESC, x.id DESC ${LIMIT}`,
    [offset],
  );
  return {
    total: await total(t, RECURRING_SQL),
    records: rows.map((r) => ({
      id: r.id,
      entity: null,
      kind: r.kind === 'recurring' ? 'معاملة متكررة' : 'ميزانية شهرية',
      title: r.title,
      status: status(r.status),
      fields:
        r.kind === 'recurring'
          ? [date('الموعد القادم', r.date), date('آخر تشغيل', r.last_run_at), n('مرات فشل', r.failed), field('آخر تشغيل انتهى بخطأ', r.has_error, 'flag'), date('أُنشئت', r.created_at)]
          : [date('الشهر', r.date), date('أُنشئت', r.created_at)],
      actions: [],
    })),
  };
};

/**
 * Billing and referral records are read the way the billing pages read them:
 * with the API's rights (payment requests and referrals aren't readable as
 * the user), always filtered to the one account.
 */
const SUBSCRIPTION_SQL = `
  SELECT 'plan' AS kind, p.id, p.plan AS title, p.status, p.starts_at AS t1, p.ends_at AS t2, p.created_at, p.source AS sub FROM user_plans p WHERE p.user_id = $1
  UNION ALL
  SELECT 'payment', r.id, r.reference, r.status, r.created_at, r.reviewed_at, r.created_at, r.billing_period FROM payment_requests r WHERE r.user_id = $1`;
const PLAN_SOURCE: Record<string, string> = { payment: 'دفع', trial: 'تجربة مجانية', admin: 'منحة من الإدارة', referral: 'مكافأة إحالة' };
async function subscriptionSection(q: Queryable, userId: number, offset: number): Promise<Loaded> {
  const { rows } = await q.query<{ kind: string; id: number; title: string; status: string; t1: Date; t2: Date | null; created_at: Date; sub: string }>(
    `SELECT * FROM (${SUBSCRIPTION_SQL}) x ORDER BY x.created_at DESC, x.kind, x.id DESC LIMIT ${SUPPORT_PAGE_SIZE} OFFSET $2`,
    [userId, offset],
  );
  const records: SupportRecord[] = rows.map((r) =>
    r.kind === 'plan'
      ? { id: r.id, entity: null, kind: 'فترة Pro', title: null, status: status(r.status), fields: [field('المصدر', PLAN_SOURCE[r.sub] ?? r.sub, 'label'), date('من', r.t1), date('إلى', r.t2)], actions: [] }
      : { id: r.id, entity: null, kind: 'طلب دفع', title: r.title, status: status(r.status), fields: [field('المدة', r.sub === 'annual' ? 'سنوي' : 'شهري', 'label'), date('أُرسل', r.t1), date('روجع', r.t2)], actions: [] },
  );
  if (offset === 0) {
    const { rows: r } = await q.query<{ referred: number; qualified: number; paid: number; rewards: number }>(
      `SELECT (SELECT count(*)::int FROM referrals WHERE referrer_id = $1) AS referred,
              (SELECT count(*)::int FROM referrals WHERE referrer_id = $1 AND qualified_at IS NOT NULL) AS qualified,
              (SELECT count(*)::int FROM referrals WHERE referrer_id = $1 AND paid_at IS NOT NULL) AS paid,
              (SELECT count(*)::int FROM referral_rewards WHERE user_id = $1) AS rewards`,
      [userId],
    );
    const x = r[0]!;
    records.unshift({ id: 0, entity: null, kind: 'الإحالات', title: null, status: status('active'), fields: [n('حسابات سجّلت برابطه', x.referred), n('أكّدت بريدها', x.qualified), n('اشتركت بالدفع', x.paid), n('مكافآت ممنوحة', x.rewards)], actions: [] });
  }
  const { rows: totalRows } = await q.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${SUBSCRIPTION_SQL}) x`, [userId]);
  return { total: totalRows[0]!.n, records };
}

const LOADERS: Record<Exclude<SupportSection, 'subscription'>, Loader> = {
  wallets: walletsSection,
  cards: cardsSection,
  transactions: transactionsSection,
  installments: installmentsSection,
  associations: associationsSection,
  metals: metalsSection,
  investments: investmentsSection,
  certificates: certificatesSection,
  recurring: recurringSection,
};

export async function section(db: Database, actorId: number, userId: number, name: SupportSection, page: number): Promise<SupportSectionPage> {
  return rolledBack(db, async (tx) => {
    await targetAccount(tx, actorId, userId);
    const offset = (page - 1) * SUPPORT_PAGE_SIZE;
    const loaded = name === 'subscription' ? await subscriptionSection(tx, userId, offset) : await asTenantWithin(tx, userId, (t) => LOADERS[name](t, offset));
    // Permanent deletion is offered to the primary administrator only (and refused to anyone else by preview and execute).
    if (name === 'cards' && (await isPrimaryAdmin(tx, actorId))) for (const r of loaded.records) if (r.entity === 'credit_card') r.actions.push('card.purge');
    return { section: name, records: loaded.records, total: loaded.total, page, pageSize: SUPPORT_PAGE_SIZE };
  });
}

// ---------------------------------------------------------------- diagnostics

/** Read-only checks against the app's own rules; nothing is changed or suggested for deletion. */
export function diagnostics(db: Database, actorId: number, userId: number): Promise<SupportIssue[]> {
  return readAsUser(db, actorId, userId, async (t) => {
    const issues: SupportIssue[] = [];
    const { rows: mismatched } = await t.query<{ id: number; name: string; status: string; deleted_at: Date | null }>(
      `SELECT c.id, c.name, c.status, c.deleted_at FROM credit_cards c JOIN wallets w ON w.id = c.wallet_id
        WHERE w.status <> CASE WHEN c.status = 'archived' THEN 'archived' ELSE 'active' END ORDER BY c.id`,
    );
    for (const c of mismatched) {
      issues.push({
        code: 'card_wallet_status',
        severity: 'warning',
        title: 'حالة محفظة البطاقة لا تطابق حالة البطاقة',
        detail: c.deleted_at
          ? 'البطاقة محذوفة؛ استعدها أولاً إن كان صاحبها يحتاجها، ثم أصلح الحالة.'
          : 'قد تظهر البطاقة في مكان ولا تظهر في آخر، أو تُرفض عمليات عليها. الإصلاح يعيد ضبط حالة المحفظة كما تحددها البطاقة، دون تغيير أي عملية.',
        record: { type: 'credit_card', id: c.id, title: c.name },
        action: c.deleted_at ? null : 'card.sync_wallet',
      });
    }
    const zero = await zeroBalances(t);
    const { rows: archived } = await t.query<{ id: number; name: string; card_id: number | null }>(
      `SELECT w.id, w.name, c.id AS card_id FROM wallets w LEFT JOIN credit_cards c ON c.wallet_id = w.id WHERE w.status = 'archived' ORDER BY w.id`,
    );
    for (const w of archived.filter((w) => zero.get(w.id) === false)) {
      issues.push({
        code: 'archived_wallet_balance',
        severity: 'warning',
        title: 'محفظة مؤرشفة رصيدها ليس صفراً',
        detail: 'قواعد التطبيق لا تسمح بأرشفة محفظة لها رصيد. استعادتها تُظهرها لصاحبها ليحوّل الرصيد أو يصححه بنفسه؛ لا يُغيَّر أي رصيد تلقائياً.',
        record: { type: 'wallet', id: w.id, title: w.name },
        action: w.card_id ? null : 'wallet.restore',
      });
    }
    const { rows: early } = await t.query<{ id: number; name: string; n: number }>(
      `SELECT w.id, w.name, count(*)::int AS n FROM wallets w JOIN wallet_movements m ON m.wallet_id = w.id AND m.date < w.opening_date GROUP BY w.id, w.name ORDER BY w.id`,
    );
    for (const w of early) {
      issues.push({
        code: 'movements_before_opening',
        severity: 'info',
        title: 'عمليات قبل تاريخ الرصيد الافتتاحي',
        detail: `للمحفظة ${w.n} عملية بتاريخ أسبق من تاريخ رصيدها الافتتاحي. لا يوجد إصلاح تلقائي: صاحب الحساب يصحح التاريخ المناسب من صفحاته.`,
        record: { type: 'wallet', id: w.id, title: w.name },
        action: null,
      });
    }
    const { rows: recurring } = await t.query<{ id: number; name: string; unusable: boolean; has_error: boolean; failed: number }>(
      `SELECT r.id, r.name,
              EXISTS (SELECT 1 FROM wallets w WHERE w.id IN (r.wallet_id, r.to_wallet_id) AND w.status = 'archived') AS unusable,
              r.last_error IS NOT NULL AS has_error,
              (SELECT count(*)::int FROM recurring_occurrences o WHERE o.recurring_id = r.id AND o.status = 'failed') AS failed
         FROM recurring_transactions r WHERE r.status = 'active' ORDER BY r.id`,
    );
    for (const r of recurring) {
      if (r.unusable) {
        issues.push({
          code: 'recurring_unusable_wallet',
          severity: 'warning',
          title: 'معاملة متكررة نشطة على محفظة مؤرشفة',
          detail: 'لن تُسجَّل مواعيدها القادمة. صاحب الحساب يغيّر المحفظة أو يوقف المعاملة من صفحة المعاملات المتكررة.',
          record: { type: 'recurring', id: r.id, title: r.name },
          action: null,
        });
      } else if (r.has_error) {
        issues.push({
          code: 'recurring_failing',
          severity: 'info',
          title: 'معاملة متكررة انتهى آخر تشغيل لها بخطأ',
          detail: `مرات الفشل المسجلة: ${r.failed}. السبب يظهر لصاحب الحساب في صفحة المعاملات المتكررة.`,
          record: { type: 'recurring', id: r.id, title: r.name },
          action: null,
        });
      }
    }
    return issues;
  });
}

// ---------------------------------------------------------------- actions

interface Snapshot {
  type: SupportEntityType;
  id: number;
  title: string;
  status: string;
  /** Safe facts that decide the action (also hashed into the fingerprint). */
  facts: Record<string, string | number | boolean | null>;
  related: { label: string; count: number }[];
}

async function walletSnapshot(t: Queryable, id: number, lock = false): Promise<Snapshot> {
  if (lock) await t.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [id]);
  const { rows } = await t.query<{ id: number; name: string; type: string; status: string; opening_date: string; updated_at: Date; card_id: number | null; card_name: string | null; movements: number; recurring: number }>(
    `${WALLETS_SQL} WHERE w.id = $1`,
    [id],
  );
  const w = rows[0];
  if (!w) throw new NotFoundError('المحفظة غير موجودة في حساب هذا المستخدم');
  const zero = Money.of((await wallets.getWalletWithBalance(t, id)).balance.balance).isZero();
  return {
    type: 'wallet',
    id: w.id,
    title: w.name,
    status: w.status,
    facts: { name: w.name, type: w.type, status: w.status, openingDate: w.opening_date, updatedAt: iso(w.updated_at), cardId: w.card_id, cardName: w.card_name, movements: w.movements, recurring: w.recurring, zeroBalance: zero },
    related: [
      { label: 'حركات مسجلة على المحفظة', count: w.movements },
      { label: 'معاملات متكررة نشطة تستخدمها', count: w.recurring },
    ],
  };
}

async function cardSnapshot(t: Queryable, id: number, lock = false): Promise<Snapshot> {
  if (lock) await cards.cardRow(t, id, true).catch(() => undefined);
  const { rows } = await t.query<CardSql>(`${CARDS_SQL} WHERE c.id = $1`, [id]);
  const c = rows[0];
  if (!c) throw new NotFoundError('البطاقة غير موجودة في حساب هذا المستخدم');
  if (lock) await t.query('SELECT id FROM wallets WHERE id = $1 FOR UPDATE', [c.wallet_id]);
  return {
    type: 'credit_card',
    id: c.id,
    title: c.name,
    status: c.deleted_at ? 'deleted' : c.status,
    facts: {
      name: c.name,
      status: c.status,
      deleted: c.deleted_at !== null,
      updatedAt: iso(c.updated_at),
      walletId: c.wallet_id,
      walletStatus: c.wallet_status,
      movements: c.movements,
      statements: c.statements,
      plans: c.plans,
      activePlans: c.active_plans,
      hasBalance: await cardHasBalance(t, c.id),
    },
    related: [
      { label: 'حركات (مشتريات وسداد)', count: c.movements },
      { label: 'كشوف حساب', count: c.statements },
      { label: 'خطط تقسيط', count: c.plans },
      { label: 'خطط تقسيط نشطة', count: c.active_plans },
    ],
  };
}

/** A card with what deleting it for good would remove, unlink and be blocked by (counts only). */
async function purgeSnapshot(t: Queryable, id: number, lock = false): Promise<Snapshot> {
  const s = await cardSnapshot(t, id, lock);
  const scope = await purgeScope(t, id);
  const d = scope.deletes;
  const prefixed = (prefix: string, o: Record<string, number>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [`${prefix}${k}`, v]));
  return {
    ...s,
    facts: { ...s.facts, ...prefixed('del_', d), ...prefixed('unlink_', scope.unlinks), ...prefixed('shared_', scope.shared) },
    related: [
      { label: 'مشتريات ورسوم وفوائد على البطاقة (تُحذف)', count: d.purchases },
      { label: 'استردادات ودخل على محفظة البطاقة (تُحذف)', count: d.incomes },
      { label: 'كشوف حساب (تُحذف)', count: d.statements },
      { label: 'خطط تقسيط (تُحذف)', count: d.plans },
      { label: 'أقساط في جداولها (تُحذف)', count: d.installments },
      { label: 'منها أقساط غير مدفوعة أو مجدولة', count: d.unpaidInstallments },
      { label: 'سدادات أقساط مسجلة (تُحذف)', count: d.installmentPayments },
      { label: 'سدادات متراجع عنها محفوظة (تُحذف)', count: d.reversedPayments },
      { label: 'معاملات متكررة على البطاقة (تُحذف)', count: d.recurring },
      { label: 'تذكيرات وتنبيهات البطاقة (تُحذف)', count: d.notifications },
      { label: 'إجراءات المساعد الذكي المعلقة (تُلغى)', count: d.pendingAiActions },
      { label: 'محفظة مفضلة لجمعية أو قرض (يُزال الربط فقط)', count: scope.unlinks.preferredWallet },
      { label: 'مدفوعات زكاة مرتبطة بمصروف على البطاقة (يُزال الربط فقط)', count: scope.unlinks.zakatPayments },
    ],
  };
}

/** The scope again, from a purge snapshot's facts. */
function scopeOf(s: Snapshot): CardPurgeScope {
  const pick = (prefix: string) => Object.fromEntries(Object.entries(s.facts).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), Number(v)]));
  return { cardId: s.id, walletId: Number(s.facts.walletId), deletes: pick('del_'), unlinks: pick('unlink_'), shared: pick('shared_') } as unknown as CardPurgeScope;
}

interface ActionDef {
  snapshot: (t: Queryable, id: number, lock?: boolean) => Promise<Snapshot>;
  /** A refusal decided before the service runs (wrong state, wrong place, missing input). */
  check?: (s: Snapshot, input: SupportPreviewInput) => string | null;
  /** Every refusal at once, when there can be several (each shown on its own line). */
  blockers?: (s: Snapshot) => string[];
  /** What the administrator must type to confirm. */
  confirmText?: (s: Snapshot) => string;
  changesHistory?: boolean;
  changesBalances?: boolean;
  run: (t: Database, s: Snapshot, input: SupportPreviewInput) => Promise<unknown>;
  effects: (s: Snapshot) => string[];
  reversible: (s: Snapshot) => boolean;
  reversal: string | null;
  /** The user's notice (fixed text, so it can be translated). */
  notice: string;
}

const CARD_WALLET = (s: Snapshot) => (s.facts.cardId ? `هذه محفظة البطاقة الائتمانية «${s.facts.cardName}» — استخدم إجراءات البطاقة` : null);
const CARD_DELETED = (s: Snapshot) => (s.facts.deleted ? 'البطاقة محذوفة — استعدها أولاً' : null);
const KEEPS_HISTORY = 'لا تتغير أي عملية أو رصيد أو كشف حساب أو تقرير.';

const ACTIONS: Record<SupportAction, ActionDef> = {
  'wallet.rename': {
    snapshot: walletSnapshot,
    check: (s, input) => CARD_WALLET(s) ?? (!input.name ? 'اكتب الاسم الجديد' : input.name === s.title ? 'الاسم الجديد مطابق للحالي' : null),
    run: (t, s, input) => wallets.updateWallet(t, s.id, walletUpdateSchema.parse({ name: input.name })),
    effects: () => ['يتغير اسم المحفظة فقط؛ العمليات مرتبطة بها برقمها فتبقى كما هي.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'إعادة التسمية بالاسم السابق',
    notice: 'غيّر فريق الدعم اسم إحدى محافظك بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'wallet.archive': {
    snapshot: walletSnapshot,
    check: (s) => CARD_WALLET(s) ?? (s.status === 'archived' ? 'المحفظة مؤرشفة بالفعل' : null),
    run: (t, s) => wallets.updateWallet(t, s.id, walletUpdateSchema.parse({ status: 'archived' })),
    effects: () => ['تختفي المحفظة من الاختيار في العمليات الجديدة، وتبقى عملياتها السابقة في السجل والتقارير.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'استعادة المحفظة من الأرشيف',
    notice: 'أرشف فريق الدعم إحدى محافظك بناءً على طلب دعم. لم تتغير أي عملية أو رصيد، ويمكن استعادتها.',
  },
  'wallet.restore': {
    snapshot: walletSnapshot,
    check: (s) => CARD_WALLET(s) ?? (s.status !== 'archived' ? 'المحفظة ليست مؤرشفة' : null),
    run: (t, s) => wallets.updateWallet(t, s.id, walletUpdateSchema.parse({ status: 'active' })),
    effects: () => ['تعود المحفظة نشطة ويمكن استخدامها في العمليات الجديدة.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'أرشفة المحفظة مرة أخرى',
    notice: 'استعاد فريق الدعم إحدى محافظك من الأرشيف بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'wallet.delete': {
    snapshot: walletSnapshot,
    check: CARD_WALLET,
    run: (t, s) => wallets.deleteWallet(t, s.id),
    effects: () => ['تُحذف المحفظة نهائياً. يُسمح بذلك فقط إن لم ترتبط بأي عملية مالية؛ وإلا يُرفض ويمكن أرشفتها بدلاً من ذلك.', KEEPS_HISTORY],
    reversible: () => false,
    reversal: null,
    notice: 'حذف فريق الدعم محفظة غير مستخدمة من حسابك بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'card.disable': {
    snapshot: cardSnapshot,
    check: (s) => CARD_DELETED(s) ?? (s.status === 'disabled' ? 'البطاقة موقوفة بالفعل' : null),
    run: (t, s) => cards.setCardStatus(t, s.id, 'disabled', today()),
    effects: () => ['لا تُقبل مشتريات جديدة على البطاقة، ويظل السداد ممكناً وتبقى مستحقاتها وتذكيراتها.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'تفعيل البطاقة',
    notice: 'أوقف فريق الدعم إحدى بطاقاتك الائتمانية مؤقتاً بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'card.activate': {
    snapshot: cardSnapshot,
    check: (s) => CARD_DELETED(s) ?? (s.status === 'active' ? 'البطاقة نشطة بالفعل' : null),
    run: (t, s) => cards.setCardStatus(t, s.id, 'active', today()),
    effects: () => ['تعود البطاقة نشطة وتُقبل عليها المشتريات.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'إيقاف البطاقة أو أرشفتها',
    notice: 'فعّل فريق الدعم إحدى بطاقاتك الائتمانية بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'card.archive': {
    snapshot: cardSnapshot,
    check: (s) => CARD_DELETED(s) ?? (s.status === 'archived' ? 'البطاقة مؤرشفة بالفعل' : null),
    run: (t, s) => cards.setCardStatus(t, s.id, 'archived', today()),
    effects: () => ['تُؤرشف البطاقة ومحفظتها: لا عمليات جديدة، ويبقى سجلها كاملاً. لا يُسمح بذلك إن كان عليها مستحق أو رصيد دائن.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'تفعيل البطاقة',
    notice: 'أرشف فريق الدعم إحدى بطاقاتك الائتمانية بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'card.delete': {
    snapshot: cardSnapshot,
    check: CARD_DELETED,
    run: (t, s) => cards.deleteCard(t, s.id, today()),
    effects: (s) => {
      const hasRecords = Number(s.facts.movements) > 0 || Number(s.facts.statements) > 0 || Number(s.facts.plans) > 0;
      if (!hasRecords) return ['لا توجد للبطاقة أي سجلات، فتُحذف هي ومحفظتها نهائياً.', KEEPS_HISTORY];
      return [
        'للبطاقة سجلات، فلا يُحذف شيء منها: تُعلَّم البطاقة محذوفة وتختفي من قائمة البطاقات، وتبقى كل مشترياتها وسداداتها وكشوفها وأقساطها كما هي.',
        s.facts.hasBalance ? 'عليها مستحق أو رصيد دائن، فتبقى موقوفة ومحفظتها نشطة حتى يُسدَّد: يظل السداد ممكناً وتبقى مستحقاتها وتذكيراتها.' : 'لا مستحق عليها، فتُؤرشف هي ومحفظتها.',
        KEEPS_HISTORY,
      ];
    },
    reversible: (s) => Number(s.facts.movements) > 0 || Number(s.facts.statements) > 0 || Number(s.facts.plans) > 0,
    reversal: 'استعادة البطاقة المحذوفة (متاحة فقط إن حُفظ سجلها)',
    notice: 'حذف فريق الدعم إحدى بطاقاتك الائتمانية بناءً على طلب دعم، مع الاحتفاظ بكل سجلاتها. لم تتغير أي عملية أو رصيد.',
  },
  'card.restore': {
    snapshot: cardSnapshot,
    check: (s) => (!s.facts.deleted ? 'البطاقة ليست محذوفة' : null),
    run: (t, s) => cards.restoreCard(t, s.id, today()),
    effects: () => ['تعود البطاقة إلى قائمة البطاقات نشطة، ومحفظتها نشطة. سجلاتها لم تتغير أصلاً.', KEEPS_HISTORY],
    reversible: () => true,
    reversal: 'حذف البطاقة مرة أخرى',
    notice: 'استعاد فريق الدعم إحدى بطاقاتك الائتمانية المحذوفة بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
  'card.purge': {
    snapshot: purgeSnapshot,
    blockers: (s) => purgeBlockers(scopeOf(s)),
    confirmText: (s) => s.title,
    run: (t, s) => purgeCard(t, s.id),
    changesHistory: true,
    changesBalances: true,
    effects: (s) => [
      'تُحذف البطاقة ومحفظتها وكل ما يخصها وحدها نهائياً من بيانات التطبيق، كأنها لم تُضف أبداً: مشترياتها ورسومها وفوائدها واستردادتها، وكشوفها، وخطط التقسيط بكل أقساطها (المدفوعة وغير المدفوعة والمجدولة) وسداداتها، ومعاملاتها المتكررة، وتذكيراتها.',
      s.facts.hasBalance
        ? 'عليها مستحق أو رصيد دائن: يختفي مع البطاقة من الالتزامات والمستحقات القادمة وصافي الثروة. لا يُسجَّل سداد ولا استرداد ولا أي عملية بديلة.'
        : 'لا مستحق عليها ولا رصيد دائن. لا يُسجَّل سداد ولا استرداد ولا أي عملية بديلة.',
      'أرصدة المحافظ الأخرى لا تتغير: يُرفض الحذف إن وُجد أي سجل مشترك مع محفظة أو قسم آخر.',
      'تختفي البطاقة من قائمة البطاقات والمحذوفات ولا يمكن استعادتها من التطبيق. تحتفظ سجلات التدقيق والنسخ الاحتياطية بنسخ تاريخية حسب سياسة الاحتفاظ.',
    ],
    reversible: () => false,
    reversal: null,
    notice: 'حذف فريق الدعم إحدى بطاقاتك الائتمانية نهائياً مع كل سجلاتها بناءً على طلب دعم. لم تتغير أرصدة محافظك الأخرى.',
  },
  'card.sync_wallet': {
    snapshot: cardSnapshot,
    check: (s) =>
      CARD_DELETED(s) ?? (s.facts.walletStatus === cardWalletStatus(String(s.facts.status)) ? 'حالة المحفظة تطابق البطاقة بالفعل — لا يوجد ما يُصلح' : null),
    // The card's own status, applied again by the card service: it sets the wallet's status to match.
    run: (t, s) => cards.setCardStatus(t, s.id, s.facts.status as 'active' | 'disabled' | 'archived', today()),
    effects: (s) => [`تُضبط حالة محفظة البطاقة لتطابق حالة البطاقة (${status(cardWalletStatus(String(s.facts.status))).label}).`, KEEPS_HISTORY],
    reversible: () => false,
    reversal: null,
    notice: 'أصلح فريق الدعم حالة محفظة إحدى بطاقاتك الائتمانية بناءً على طلب دعم. لم تتغير أي عملية أو رصيد.',
  },
};

function fingerprintOf(s: Snapshot, input: SupportPreviewInput): string {
  return createHash('sha256').update(JSON.stringify({ action: input.action, name: input.name ?? null, type: s.type, id: s.id, facts: s.facts })).digest('hex');
}

/** What the action would do and whether the app's rules allow it: a dry run, always rolled back. */
export async function preview(db: Database, actor: Actor, userId: number, input: SupportPreviewInput): Promise<SupportPreview> {
  const def = ACTIONS[input.action];
  return rolledBack(db, async (tx) => {
    await assertAllowedFor(tx, actor.userId, input.action);
    const target = await targetAccount(tx, actor.userId, userId);
    return asTenantWithin(tx, userId, async (t) => {
      const s = await def.snapshot(t, input.entityId);
      const expected = SUPPORT_ACTIONS[input.action].entity;
      if (s.type !== expected) throw new NotFoundError('السجل غير موجود');
      const fingerprint = fingerprintOf(s, input);
      const blockers: string[] = [];
      const refused = def.check?.(s, input);
      if (refused) blockers.push(refused);
      blockers.push(...(def.blockers?.(s) ?? []));
      if (!blockers.length) {
        try {
          await def.run(t, s, input);
        } catch (err) {
          if (err instanceof Error && !(err instanceof RolledBack)) blockers.push(withoutAmounts(err.message));
          else throw err;
        }
      }
      return {
        action: input.action,
        target: { userId: target.id, email: target.email },
        record: { type: s.type, id: s.id, title: s.title, status: s.status },
        allowed: blockers.length === 0,
        blockers,
        effects: def.effects(s),
        related: s.related,
        changesHistory: def.changesHistory ?? false,
        changesBalances: def.changesBalances ?? false,
        reversible: def.reversible(s),
        reversal: def.reversible(s) ? def.reversal : null,
        sensitive: SUPPORT_ACTIONS[input.action].sensitive,
        confirmText: def.confirmText?.(s) ?? null,
        fingerprint,
      };
    });
  });
}

async function writeAudit(
  q: Queryable,
  a: { adminId: number; userId: number; type: SupportEntityType; entityId: number; action: SupportAction; reason: string; errorCode: string | null; summary: object; requestId?: string },
): Promise<number> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO admin_actions (admin_id, target_user_id, entity_type, entity_id, action, reason, outcome, error_code, summary, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10) RETURNING id`,
    [a.adminId, a.userId, a.type, a.entityId, a.action, a.reason, a.errorCode ? 'failed' : 'succeeded', a.errorCode, JSON.stringify(a.summary), a.requestId?.slice(0, 100) ?? null],
  );
  return Number(rows[0]!.id);
}

/** The safe part of a record's state for the audit: status and name, never an amount. */
const auditState = (s: Snapshot | null) => (s ? { title: s.title, status: s.status, ...(s.type === 'credit_card' ? { walletStatus: s.facts.walletStatus } : {}) } : { removed: true });

/**
 * Run an action: password (sensitive ones), then in one transaction — target
 * checks, the record locked, the preview's fingerprint compared (refused if
 * the record changed since), the service run as the user, the audit row, the
 * security log and the user's notice. Any failure rolls everything back and
 * is then audited as failed (with its error code only).
 */
export async function execute(db: Database, actor: Actor, userId: number, input: SupportExecuteInput): Promise<SupportActionResult> {
  const def = ACTIONS[input.action];
  const type = SUPPORT_ACTIONS[input.action].entity;
  const base = { adminId: actor.userId, userId, type, entityId: input.entityId, action: input.action, reason: input.reason, requestId: actor.requestId };
  try {
    await assertAllowedFor(db, actor.userId, input.action);
    if (SUPPORT_ACTIONS[input.action].sensitive) {
      const { rows } = await db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [actor.userId]);
      if (!input.password || !rows[0]?.password_hash || !(await verifyPassword(input.password, rows[0].password_hash))) {
        throw new HttpError(400, 'INVALID_PASSWORD', 'كلمة المرور غير صحيحة', { password: 'كلمة المرور غير صحيحة' });
      }
    }
    return await db.transaction(async (tx) => {
      // Again inside the transaction: the administrator's role may have changed since the request started.
      await assertAllowedFor(tx, actor.userId, input.action);
      await targetAccount(tx, actor.userId, userId);
      const { before, after } = await asTenantWithin(tx, userId, async (t) => {
        const s = await def.snapshot(t, input.entityId, true);
        if (s.type !== type) throw new NotFoundError('السجل غير موجود');
        if (fingerprintOf(s, input) !== input.fingerprint) {
          throw new HttpError(409, 'CONFLICT', 'تغيّر السجل منذ المعاينة — راجع المعاينة الجديدة ثم أكّد مرة أخرى');
        }
        const refused = def.check?.(s, input) ?? def.blockers?.(s)[0];
        if (refused) throw new HttpError(422, 'BUSINESS_RULE', refused);
        const confirmText = def.confirmText?.(s);
        if (confirmText !== undefined && input.confirmText?.trim() !== confirmText.trim()) {
          throw new HttpError(400, 'VALIDATION_ERROR', 'اكتب اسم البطاقة كما هو للتأكيد', { confirmText: 'اكتب اسم البطاقة كما هو للتأكيد' });
        }
        await def.run(t, s, input);
        return { before: s, after: await def.snapshot(t, input.entityId).catch(() => null) };
      });
      // A permanent deletion also records what it removed (counts only — never an amount).
      const purged = input.action === 'card.purge' ? scopeOf(before) : null;
      const summary = { before: auditState(before), after: auditState(after), ...(purged ? { removed: purged.deletes, unlinked: purged.unlinks, hadBalance: before.facts.hasBalance } : {}) };
      const auditId = await writeAudit(tx, { ...base, errorCode: null, summary });
      await logSecurityEvent(tx, { kind: 'admin_support_change', userId: actor.userId, client: actor.client, detail: { targetUserId: userId, action: input.action, entity: type, entityId: input.entityId, auditId } });
      await notify(tx, userId, { category: 'security', type: 'support_change', title: 'تعديل من فريق الدعم على حسابك', message: def.notice, metadata: { action: input.action } });
      return {
        auditId,
        record: after ? { type: after.type, id: after.id, title: after.title, status: after.status } : null,
        message: after ? 'تم تنفيذ الإجراء وتسجيله في سجل الإدارة' : 'تم الحذف وتسجيله في سجل الإدارة',
      };
    });
  } catch (err) {
    await writeAudit(db, { ...base, errorCode: errorCode(err), summary: {} }).catch(() => undefined);
    if (err instanceof Error && !(err instanceof HttpError)) err.message = withoutAmounts(err.message);
    throw err;
  }
}

// ---------------------------------------------------------------- audit

/** The admin audit (newest first): for one account, or for all. Administrators only (the routes). */
export async function auditLog(q: Queryable, f: { userId?: number; before?: number; limit: number }): Promise<SupportAuditEntry[]> {
  const { rows } = await q.query<{
    id: string;
    admin_id: number;
    admin_email: string | null;
    target_user_id: number;
    target_email: string | null;
    entity_type: SupportEntityType;
    entity_id: number;
    action: string;
    reason: string;
    outcome: 'succeeded' | 'failed';
    error_code: string | null;
    summary: SupportAuditEntry['summary'];
    request_id: string | null;
    created_at: Date;
  }>(
    `SELECT a.id, a.admin_id, ad.email AS admin_email, a.target_user_id, tu.email AS target_email, a.entity_type, a.entity_id, a.action, a.reason,
            a.outcome, a.error_code, a.summary, a.request_id, a.created_at
       FROM admin_actions a LEFT JOIN users ad ON ad.id = a.admin_id LEFT JOIN users tu ON tu.id = a.target_user_id
      WHERE ($1::int IS NULL OR a.target_user_id = $1) AND ($2::bigint IS NULL OR a.id < $2)
      ORDER BY a.id DESC LIMIT $3`,
    [f.userId ?? null, f.before ?? null, f.limit],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    admin: { id: r.admin_id, email: r.admin_email },
    targetUserId: r.target_user_id,
    targetEmail: r.target_email,
    entityType: r.entity_type,
    entityId: r.entity_id,
    action: r.action,
    reason: r.reason,
    outcome: r.outcome,
    errorCode: r.error_code,
    summary: r.summary,
    requestId: r.request_id,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}
