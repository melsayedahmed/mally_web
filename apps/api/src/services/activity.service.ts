/**
 * Activity log (see @pfm/shared activity.ts). Three sources, merged newest
 * first and paged by position (time, key):
 * - added: each tracked record's created_at (imported rows are left out —
 *   an import adds hundreds at once and has its own history);
 * - edited / deleted: audit_log, the row-change log the database writes —
 *   edits that only the app makes (timestamps, a schedule moving to its next
 *   date) are left out;
 * - account: the account's own security events (a short list of kinds).
 * The first two run on the account's row-level-security connection; the third
 * reads the platform security log for this account's id only. Rows are read
 * whole on the server, but only a fixed short description of each — kind,
 * name or number, amount, date, a link — is returned.
 */
import { ACTIVITY_ACCOUNT_EVENTS, type ActivityAccountEvent, type ActivityEntry, type ActivityPage, type ActivityQuery, type ActivitySubject } from '@pfm/shared';
import type { Queryable } from '../db/client';

interface Tracked {
  subject: ActivitySubject;
  /** Has import_batch_id (imported rows are not listed one by one). */
  imported?: boolean;
  /** The record's own name, number or description (first non-empty). */
  label: string[];
  amount: string | null;
  /** Wallet whose currency the amount is in. */
  wallet?: string;
  /** A parent record whose name labels this one (a payment → its association). */
  parent?: { table: string; key: string; name: string };
  url: (id: number) => string;
}

type Row = Record<string, unknown>;

const TRACKED: Record<string, Tracked> = {
  income_transactions: { subject: 'income', imported: true, label: ['description'], amount: 'amount', wallet: 'wallet_id', url: (id) => `/income?open=${id}` },
  expense_transactions: { subject: 'expense', imported: true, label: ['description'], amount: 'amount', wallet: 'wallet_id', url: (id) => `/expenses?open=${id}` },
  wallet_transfers: { subject: 'transfer', imported: true, label: ['notes'], amount: 'amount', wallet: 'from_wallet_id', url: () => '/transfers' },
  wallets: { subject: 'wallet', imported: true, label: ['name'], amount: null, url: () => '/wallets' },
  bank_certificates: { subject: 'certificate', imported: true, label: ['name', 'certificate_number'], amount: 'principal', wallet: 'wallet_id', url: () => '/certificates' },
  associations: { subject: 'association', label: ['name'], amount: null, url: () => '/associations' },
  association_payments: { subject: 'association', label: [], amount: 'amount', wallet: 'wallet_id', parent: { table: 'associations', key: 'association_id', name: 'name' }, url: () => '/associations' },
  association_payouts: { subject: 'association', label: [], amount: 'amount', wallet: 'wallet_id', parent: { table: 'associations', key: 'association_id', name: 'name' }, url: () => '/associations' },
  loans: { subject: 'loan', label: ['borrower_name'], amount: 'principal', wallet: 'wallet_id', url: () => '/loans' },
  loan_repayments: { subject: 'loan', label: [], amount: 'amount', wallet: 'wallet_id', parent: { table: 'loans', key: 'loan_id', name: 'borrower_name' }, url: () => '/loans' },
  debts: { subject: 'debt', label: ['lender_name'], amount: 'principal', wallet: 'wallet_id', url: () => '/debts' },
  debt_repayments: { subject: 'debt', label: [], amount: 'amount', wallet: 'wallet_id', parent: { table: 'debts', key: 'debt_id', name: 'lender_name' }, url: () => '/debts' },
  gold_transactions: { subject: 'gold', imported: true, label: ['description'], amount: 'purchase_price', wallet: 'wallet_id', url: () => '/gold' },
  credit_cards: { subject: 'card', label: ['name'], amount: null, url: (id) => `/credit-cards/${id}` },
  credit_card_installment_plans: { subject: 'installment', label: ['description'], amount: 'purchase_amount', url: (id) => `/credit-cards/installments/${id}` },
  budgets: { subject: 'budget', label: [], amount: 'amount', parent: { table: 'expense_categories', key: 'category_id', name: 'name' }, url: () => '/budget' },
  recurring_transactions: { subject: 'recurring', label: ['name'], amount: 'amount', wallet: 'wallet_id', url: () => '/recurring-transactions' },
  assets: { subject: 'asset', label: ['name'], amount: 'purchase_price', url: () => '/assets' },
  investment_portfolios: { subject: 'portfolio', label: ['name'], amount: null, url: (id) => `/investments/${id}` },
};
const TABLES = Object.keys(TRACKED);

/** Columns only the app itself changes: an edit touching nothing else is not the user's. */
const SYSTEM_COLUMNS = ['updated_at', 'next_index', 'next_date', 'last_run_at', 'last_error'];

const tablesOf = (subject: ActivitySubject | undefined) => (subject ? TABLES.filter((t) => TRACKED[t]!.subject === subject) : TABLES);

interface EventRow {
  at: Date;
  key: string;
  action: 'created' | 'updated' | 'deleted';
  tbl: string;
  row_id: number;
  d: Row;
}

interface AccountRow {
  at: Date;
  key: string;
  kind: ActivityAccountEvent;
  device: string | null;
}

/** Runs work in the account's row-level-security scope. */
type InScope = <T>(fn: (data: Queryable) => Promise<T>) => Promise<T>;

function parseCursor(cursor: string | undefined): { at: string; key: string } | null {
  if (!cursor) return null;
  const i = cursor.indexOf('|');
  return { at: cursor.slice(0, i), key: cursor.slice(i + 1) };
}

/** The account's activity, newest first. */
export async function list(inScope: InScope, root: Queryable, userId: number, q: ActivityQuery): Promise<ActivityPage> {
  const cursor = parseCursor(q.cursor);
  const limit = q.limit;
  const wantRecords = q.subject !== 'account' && q.action !== 'security';
  const wantAccount = (!q.subject || q.subject === 'account') && (!q.action || q.action === 'security');

  const account = wantAccount ? await accountEvents(root, userId, q, cursor, limit + 1) : [];
  return inScope(async (data) => {
    const records = wantRecords ? await recordEvents(data, q, cursor, limit + 1) : [];
    type Item = { at: Date; key: string } & ({ kind: 'record'; r: EventRow } | { kind: 'account'; a: AccountRow });
    // Newest first, ties by key in byte order (as the queries page them).
    const merged: Item[] = [
      ...records.map((r): Item => ({ at: r.at, key: r.key, kind: 'record', r })),
      ...account.map((a): Item => ({ at: a.at, key: a.key, kind: 'account', a })),
    ].sort((x, y) => y.at.getTime() - x.at.getTime() || (y.key < x.key ? -1 : y.key > x.key ? 1 : 0));
    const page = merged.slice(0, limit);
    const described = await describe(
      data,
      page.flatMap((p) => (p.kind === 'record' ? [p.r] : [])),
    );
    const entries: ActivityEntry[] = page.map((p) => (p.kind === 'record' ? described.get(p.key)! : accountEntry(p.a)));
    const last = page.at(-1);
    return { entries, next: merged.length > limit && last ? `${last.at.toISOString()}|${last.key}` : null };
  });
}

async function recordEvents(data: Queryable, q: ActivityQuery, cursor: { at: string; key: string } | null, n: number): Promise<EventRow[]> {
  const tables = tablesOf(q.subject);
  if (!tables.length) return [];
  const created = tables.map(
    (t) => `SELECT x.created_at AS at, 'c:${t}:' || x.id AS key, 'created'::text AS action, '${t}'::text AS tbl, x.id::int AS row_id, to_jsonb(x) AS d
              FROM ${t} x${TRACKED[t]!.imported ? ' WHERE x.import_batch_id IS NULL' : ''}`,
  );
  // A deleted record was also added once: its creation comes from the copy kept at deletion.
  const createdThenDeleted = `SELECT (a.old_data->>'created_at')::timestamptz, 'c:' || a.table_name || ':' || a.row_id, 'created', a.table_name, a.row_id, a.old_data
       FROM audit_log a
      WHERE a.action = 'DELETE' AND a.table_name = ANY($1::text[]) AND a.old_data ? 'created_at' AND coalesce(a.old_data->>'import_batch_id', '') = ''`;
  const changed = `SELECT a.changed_at, 'a:' || a.id, CASE a.action WHEN 'DELETE' THEN 'deleted' ELSE 'updated' END, a.table_name, a.row_id, coalesce(a.new_data, a.old_data)
       FROM audit_log a
      WHERE a.table_name = ANY($1::text[])
        AND (a.action = 'DELETE' OR EXISTS (
              SELECT 1 FROM jsonb_object_keys(a.new_data) k
               WHERE k <> ALL($2::text[]) AND a.new_data->k IS DISTINCT FROM a.old_data->k))`;
  const actions = q.action ? [q.action] : ['created', 'updated', 'deleted'];
  // Times to the millisecond (what a cursor carries) and keys in byte order, so pages never repeat or skip an entry.
  const sql = `SELECT at, key, action, tbl, row_id, d FROM (
      SELECT date_trunc('milliseconds', raw.at) AS at, raw.key, raw.action, raw.tbl, raw.row_id, raw.d FROM (
      ${[...created, createdThenDeleted, changed].join('\n      UNION ALL\n      ')}
      ) raw
    ) ev
    WHERE ev.at IS NOT NULL
      AND ev.action = ANY($3::text[])
      AND ($4::date IS NULL OR ev.at >= $4::date)
      AND ($5::date IS NULL OR ev.at < $5::date + 1)
      AND ($6::timestamptz IS NULL OR ev.at < $6::timestamptz OR (ev.at = $6::timestamptz AND ev.key COLLATE "C" < $7::text COLLATE "C"))
    ORDER BY ev.at DESC, ev.key COLLATE "C" DESC
    LIMIT ${n}`;
  const { rows } = await data.query<EventRow>(sql, [tables, SYSTEM_COLUMNS, actions, q.from ?? null, q.to ?? null, cursor?.at ?? null, cursor?.key ?? null]);
  return rows;
}

async function accountEvents(root: Queryable, userId: number, q: ActivityQuery, cursor: { at: string; key: string } | null, n: number): Promise<AccountRow[]> {
  const { rows } = await root.query<AccountRow>(
    `SELECT at, key, kind, device FROM (
       SELECT date_trunc('milliseconds', created_at) AS at, 's:' || id AS key, kind, nullif(detail->>'device', '') AS device
         FROM security_events
        WHERE user_id = $1 AND kind = ANY($2::text[])
          AND ($3::date IS NULL OR created_at >= $3::date)
          AND ($4::date IS NULL OR created_at < $4::date + 1)) e
      WHERE $5::timestamptz IS NULL OR e.at < $5::timestamptz OR (e.at = $5::timestamptz AND e.key COLLATE "C" < $6::text COLLATE "C")
      ORDER BY e.at DESC, e.key COLLATE "C" DESC
      LIMIT ${n}`,
    [userId, ACTIVITY_ACCOUNT_EVENTS, q.from ?? null, q.to ?? null, cursor?.at ?? null, cursor?.key ?? null],
  );
  return rows;
}

const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** An amount as the API writes money: at least two decimals (a stored row copy keeps JSON numbers, e.g. 60). */
const num = (v: unknown) => {
  if (!(typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)))) return null;
  const [whole, frac = ''] = String(v).split('.');
  return `${whole}.${frac.padEnd(2, '0')}`;
};
const id = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

/** The short description of each record event (names of parents and wallet currencies looked up in the account's own rows). */
async function describe(data: Queryable, events: EventRow[]): Promise<Map<string, ActivityEntry>> {
  // An addition shows what was added: the record as it was before its first edit, when it was edited since.
  const added = events.filter((e) => e.action === 'created');
  if (added.length) {
    const { rows } = await data.query<{ tbl: string; row_id: number; d: Row }>(
      `SELECT DISTINCT ON (a.table_name, a.row_id) a.table_name AS tbl, a.row_id, a.old_data AS d
         FROM audit_log a
        WHERE a.action = 'UPDATE' AND (a.table_name, a.row_id) IN (SELECT * FROM unnest($1::text[], $2::int[]))
        ORDER BY a.table_name, a.row_id, a.id`,
      [added.map((e) => e.tbl), added.map((e) => e.row_id)],
    );
    const original = new Map(rows.map((r) => [`${r.tbl}:${r.row_id}`, r.d]));
    for (const e of added) e.d = original.get(`${e.tbl}:${e.row_id}`) ?? e.d;
  }
  const walletIds = new Set<number>();
  const parents = new Map<string, Set<number>>();
  for (const e of events) {
    const spec = TRACKED[e.tbl]!;
    const w = spec.wallet ? id(e.d[spec.wallet]) : null;
    if (w) walletIds.add(w);
    if (spec.parent) {
      const p = id(e.d[spec.parent.key]);
      if (p) parents.set(spec.parent.table, (parents.get(spec.parent.table) ?? new Set()).add(p));
    }
  }
  const currencies = new Map<number, string>();
  if (walletIds.size) {
    const { rows } = await data.query<{ id: number; currency: string }>('SELECT id, currency::text AS currency FROM wallets WHERE id = ANY($1::int[])', [[...walletIds]]);
    for (const r of rows) currencies.set(r.id, r.currency);
  }
  const names = new Map<string, string>();
  for (const [table, ids] of parents) {
    const nameCol = Object.values(TRACKED).find((s) => s.parent?.table === table)!.parent!.name;
    const { rows } = await data.query<{ id: number; name: string }>(`SELECT id, ${nameCol} AS name FROM ${table} WHERE id = ANY($1::int[])`, [[...ids]]);
    for (const r of rows) names.set(`${table}:${r.id}`, r.name);
  }

  const out = new Map<string, ActivityEntry>();
  for (const e of events) {
    const spec = TRACKED[e.tbl]!;
    const own = spec.label.map((c) => text(e.d[c])).find((v) => v !== null) ?? null;
    const parentId = spec.parent ? id(e.d[spec.parent.key]) : null;
    const parentName = spec.parent && parentId ? (names.get(`${spec.parent.table}:${parentId}`) ?? null) : null;
    const walletId = spec.wallet ? id(e.d[spec.wallet]) : null;
    const currency = e.tbl === 'wallets' ? text(e.d.currency) : walletId ? (currencies.get(walletId) ?? null) : null;
    out.set(e.key, {
      key: e.key,
      at: e.at.toISOString(),
      action: e.action,
      subject: spec.subject,
      recordId: e.action === 'deleted' ? null : e.row_id,
      label: own ?? parentName,
      amount: spec.amount ? num(e.d[spec.amount]) : null,
      currency,
      event: null,
      device: null,
      url: e.action === 'deleted' ? null : spec.url(e.row_id),
    });
  }
  return out;
}

function accountEntry(a: AccountRow): ActivityEntry {
  return {
    key: a.key,
    at: a.at.toISOString(),
    action: 'security',
    subject: 'account',
    recordId: null,
    label: null,
    amount: null,
    currency: null,
    event: a.kind,
    device: a.device,
    url: a.kind === 'session_revoked' || a.kind === 'other_sessions_revoked' || a.kind === 'login_succeeded' ? '/settings/account' : null,
  };
}
