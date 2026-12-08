/**
 * Merging a wallet into an account (P1·S8) — preview, confirm, undo. See @pfm/shared wallet-consolidations for the
 * rules. The preview reads only (it is the same computation the confirmation repeats under lock); nothing is written
 * while a blocker is listed, and a confirmation whose preview no longer matches the data is refused.
 *
 * Every column that points at a wallet is classified below (WALLET_REFERENCES): history stays on the old wallet,
 * settings for the future move to the account, and a wallet's own settings stay with it. A test reads every foreign
 * key to wallets from the database and fails when one is not classified here.
 */
import { createHash } from 'node:crypto';
import {
  CONSOLIDATION_TREATMENT_MESSAGES,
  type ConsolidationBlocker,
  type ConsolidationConfirm,
  type ConsolidationNotMoving,
  type ConsolidationPreview,
  type ConsolidationRequest,
  type ConsolidationSettingItem,
  type ConsolidationSettingKey,
  type ConsolidationUndoResult,
  FinancialRuleError,
  type IsoDate,
  Money,
  type WalletConsolidation,
  consolidatedWalletName,
  consolidationOutcome,
  consolidationTreatmentProblem,
  formatMoney,
  today as todayOf,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { mapRow } from '../lib/rows';
import * as ref from '../repositories/reference.repo';
import { getWalletWithBalance } from './wallet.service';

interface SettingColumn {
  key: ConsolidationSettingKey;
  table: string;
  column: string;
  /** Only the rows still used for the future ($2 = the merge day). */
  where?: string;
  /** The row's name as shown in the preview. */
  name: string;
  /** A transfer-like setting: its other side must not be the account itself. */
  otherSide?: string;
}

const CERTIFICATE_NAME = `x.bank_name || ' - ' || x.name`;

/** Settings for the future: moved to the account (and back on undo, when still pointing at it). */
export const SETTING_COLUMNS: readonly SettingColumn[] = [
  { key: 'recurring', table: 'recurring_transactions', column: 'wallet_id', name: 'x.name', otherSide: 'to_wallet_id' },
  { key: 'recurring', table: 'recurring_transactions', column: 'to_wallet_id', name: 'x.name', otherSide: 'wallet_id' },
  { key: 'salary_schedule', table: 'salary_schedules', column: 'wallet_id', name: `''` },
  { key: 'salary_deduction', table: 'salary_deductions', column: 'wallet_id', name: 'x.name', otherSide: 'to_wallet_id' },
  { key: 'salary_deduction', table: 'salary_deductions', column: 'to_wallet_id', name: 'x.name', otherSide: 'wallet_id' },
  { key: 'association', table: 'associations', column: 'default_wallet_id', name: 'x.name' },
  { key: 'certificate_return_wallet', table: 'bank_certificates', column: 'return_wallet_id', where: 'x.redeemed_date IS NULL', name: CERTIFICATE_NAME },
  { key: 'certificate_maturity_wallet', table: 'bank_certificates', column: 'maturity_wallet_id', where: 'x.redeemed_date IS NULL', name: CERTIFICATE_NAME },
  {
    key: 'certificate_return',
    table: 'certificate_returns',
    column: 'destination_wallet_id',
    where: `x.status = 'expected'`,
    name: `(SELECT c.bank_name || ' - ' || c.name FROM bank_certificates c WHERE c.id = x.certificate_id) || ' — ' || x.due_date::text`,
  },
  { key: 'debt_repayment_wallet', table: 'debts', column: 'repayment_wallet_id', name: 'x.lender_name' },
  { key: 'goal', table: 'financial_goals', column: 'wallet_id', name: 'x.name' },
  { key: 'life_event', table: 'life_events', column: 'wallet_id', name: 'x.name' },
  { key: 'payday_item', table: 'payday_plan_items', column: 'wallet_id', where: '(SELECT p.payday_date FROM payday_plans p WHERE p.id = x.payday_plan_id) >= $2', name: 'x.title' },
  { key: 'instrument', table: 'payment_instruments', column: 'wallet_id', where: `x.status <> 'archived'`, name: 'x.name' },
];

/**
 * Every column pointing at a wallet, by what a merge does with it. History stays where it was recorded (the old
 * wallet's statement is never rewritten); settings move (SETTING_COLUMNS, plus rows a `where` leaves out, which are
 * history: a received return, a redeemed certificate, a past payday); a wallet's own settings stay with it.
 */
export const WALLET_REFERENCES = {
  history: [
    'asset_payments.wallet_id',
    'association_payments.wallet_id',
    'association_payouts.wallet_id',
    'bank_certificates.wallet_id',
    'bank_certificates.redemption_wallet_id',
    'debt_repayments.wallet_id',
    'debts.wallet_id',
    'expense_refunds.wallet_id',
    'expense_transactions.wallet_id',
    'freelance_receipts.wallet_id',
    'gold_transactions.wallet_id',
    'income_transactions.wallet_id',
    'investment_cloud_transactions.wallet_id',
    'investment_transactions.wallet_id',
    'loan_repayments.wallet_id',
    'loans.wallet_id',
    'wallet_transfers.from_wallet_id',
    'wallet_transfers.to_wallet_id',
    'wallet_transfers.rate_wallet_id',
  ],
  settings: [...new Set(SETTING_COLUMNS.map((s) => `${s.table}.${s.column}`))],
  wallet: ['credit_cards.wallet_id', 'wallet_conversion_settings.wallet_id'],
  merge: ['wallet_consolidations.source_wallet_id', 'wallet_consolidations.target_wallet_id'],
} as const;

interface Repointed extends ConsolidationSettingItem {
  table: string;
  column: string;
  from: number;
  to: number;
}

const block = (code: string, message: string, field?: string): ConsolidationBlocker => ({ code, message, ...(field ? { field } : {}) });

async function settingsOf(q: Queryable, walletId: number, date: IsoDate): Promise<(ConsolidationSettingItem & { column: SettingColumn; other: number | null })[]> {
  const items: (ConsolidationSettingItem & { column: SettingColumn; other: number | null })[] = [];
  for (const s of SETTING_COLUMNS) {
    const { rows } = await q.query<{ id: number; name: string | null; other: number | null }>(
      `SELECT x.id, ${s.name} AS name, ${s.otherSide ? `x.${s.otherSide}` : 'NULL::int'} AS other
         FROM ${s.table} x WHERE x.${s.column} = $1 AND $2::date IS NOT NULL ${s.where ? `AND ${s.where}` : ''} ORDER BY x.id`,
      [walletId, date],
    );
    for (const r of rows) items.push({ key: s.key, rowId: r.id, name: r.name ?? '', column: s, other: r.other });
  }
  return items;
}

interface Computed {
  preview: ConsolidationPreview;
  settings: Awaited<ReturnType<typeof settingsOf>>;
  source: Awaited<ReturnType<typeof getWalletWithBalance>>;
  target: Awaited<ReturnType<typeof getWalletWithBalance>>;
}

/** The preview: everything a confirmation would do, read only. */
async function compute(q: Queryable, input: ConsolidationRequest): Promise<Computed> {
  const [source, target] = await Promise.all([getWalletWithBalance(q, input.sourceWalletId), getWalletWithBalance(q, input.targetWalletId)]);
  const blockers: ConsolidationBlocker[] = [];
  const money = (v: string) => formatMoney(Money.of(v).toString(), { currency: source.currency });

  if (source.id === target.id) blockers.push(block('same_wallet', 'اختار محفظة قديمة وحساب أساسي مختلفين', 'targetWalletId'));
  if (source.isCreditCard || target.isCreditCard) {
    blockers.push(block('credit_card', 'البطاقة الائتمانية حساب التزام مستقل ولا تُدمج، ولا يُدمج فيها', source.isCreditCard ? 'sourceWalletId' : 'targetWalletId'));
  }
  if (source.currency !== target.currency) blockers.push(block('currency', `عملة «${source.name}» (${source.currency}) غير عملة «${target.name}» (${target.currency})`, 'targetWalletId'));
  if (target.status !== 'active') blockers.push(block('target_inactive', `الحساب الأساسي «${target.name}» غير نشط`, 'targetWalletId'));
  const { rows: live } = await q.query<{ id: number; target: string }>(
    `SELECT c.id, w.name AS target FROM wallet_consolidations c JOIN wallets w ON w.id = c.target_wallet_id WHERE c.source_wallet_id = $1 AND c.undone_at IS NULL`,
    [source.id],
  );
  if (live[0]) blockers.push(block('already_merged', `«${source.name}» مدموجة بالفعل في «${live[0].target}»`, 'sourceWalletId'));
  else if (source.status === 'archived') blockers.push(block('source_archived', `«${source.name}» مؤرشفة؛ أعد تفعيلها أولًا لو عايز تدمجها`, 'sourceWalletId'));

  const balance = Money.of(source.balance.balance);
  if (balance.isNegative()) blockers.push(block('negative_balance', `رصيد «${source.name}» ${money(balance.toString())} أقل من صفر؛ غالبًا دي بطاقة ائتمان متسجلة يدويًا. صفّرها بتحويل عادي أولًا أو اتركها كما هي`, 'sourceWalletId'));

  const { rows: span } = await q.query<{ n: number; first: string | null; last: string | null }>(
    'SELECT count(*)::int AS n, min(date)::text AS first, max(date)::text AS last FROM wallet_movements WHERE wallet_id = $1',
    [source.id],
  );
  const { n: movements, first: firstDate, last: lastDate } = span[0]!;
  if (input.date > todayOf()) blockers.push(block('future_date', 'تاريخ الدمج لا يكون في المستقبل', 'date'));
  if (lastDate && lastDate > input.date) {
    blockers.push(block('later_movements', `على «${source.name}» عمليات بتاريخ بعد يوم الدمج (آخرها ${lastDate}) — عدّلها أو اختار تاريخ دمج بعدها`, 'date'));
  }
  if (input.date < source.openingDate || input.date < target.openingDate) {
    blockers.push(block('before_opening', `تاريخ الدمج قبل تاريخ افتتاح ${input.date < source.openingDate ? `«${source.name}»` : `«${target.name}»`}`, 'date'));
  }

  // The new instrument and the old wallet's own instruments join the account: their names must be free there.
  const instrumentName = (input.instrument.name || source.name).slice(0, 60);
  const settings = await settingsOf(q, source.id, input.date);
  const names = [instrumentName, ...settings.filter((s) => s.key === 'instrument').map((s) => s.name)];
  const { rows: taken } = await q.query<{ name: string }>(
    `SELECT name FROM payment_instruments WHERE wallet_id = $1 AND status <> 'archived' AND normalize_name(name) = ANY (SELECT normalize_name(n) FROM unnest($2::text[]) n)`,
    [target.id, names],
  );
  const { rows: dupNames } = await q.query<{ n: string }>('SELECT normalize_name(n) AS n FROM unnest($1::text[]) n GROUP BY 1 HAVING count(*) > 1', [names]);
  if (taken.length || dupNames.length) {
    const name = taken[0]?.name ?? instrumentName;
    blockers.push(block('instrument_name', `على «${target.name}» وسيلة دفع بنفس الاسم «${name}» — اختار اسم تاني للوسيلة الجديدة أو غيّر اسم الوسيلة الموجودة`, 'instrument.name'));
  }
  for (const s of settings) {
    if (s.other !== null && s.other === target.id) {
      blockers.push(block('self_transfer_setting', `«${s.name}» بتحوّل بين «${source.name}» و«${target.name}»؛ بعد الدمج هتبقى تحويل من الحساب لنفسه. عدّلها أو أوقفها أولًا`, 'sourceWalletId'));
    }
  }
  const renameTo = input.renameSource ? consolidatedWalletName(source.name) : null;
  if (renameTo && (await ref.findNameConflict(q, 'wallets', renameTo, { excludeId: source.id, includeArchived: true }))) {
    blockers.push(block('rename_conflict', `يوجد محفظة أخرى باسم «${renameTo}»`, 'renameSource'));
  }

  // Where the balance came from: the opening balance, net transfers with the account, and everything else.
  const { rows: tr } = await q.query<{ net: string }>(
    `SELECT coalesce(sum(CASE WHEN m.kind = 'transfer_in' THEN m.amount ELSE -m.amount END), 0)::numeric(20,2)::text AS net
       FROM wallet_movements m JOIN wallet_transfers t ON t.id = m.source_id
      WHERE m.wallet_id = $1 AND m.kind IN ('transfer_in', 'transfer_out')
        AND (CASE WHEN m.kind = 'transfer_in' THEN t.from_wallet_id ELSE t.to_wallet_id END) = $2`,
    [source.id, target.id],
  );
  const opening = Money.of(source.openingBalance);
  const withTarget = Money.of(tr[0]!.net);

  // Same amount and kind within a day on both wallets: for information only (never merged automatically).
  const { rows: dups } = await q.query<{ kind: 'income' | 'expense'; date: string; amount: string; s: string | null; t: string | null }>(
    `SELECT a.kind, a.date::text, a.amount::text, a.description AS s, b.description AS t
       FROM wallet_movements a JOIN wallet_movements b ON b.kind = a.kind AND b.amount = a.amount AND abs(b.date - a.date) <= 1
      WHERE a.wallet_id = $1 AND b.wallet_id = $2 AND a.kind IN ('income', 'expense')
      ORDER BY a.date DESC, a.source_id LIMIT 20`,
    [source.id, target.id],
  );

  const problem = consolidationTreatmentProblem(balance.toString(), input.transferAmount, input.adjustmentAmount);
  const after = consolidationOutcome({ sourceBalance: balance.toString(), targetBalance: target.balance.balance, transferAmount: input.transferAmount, adjustmentAmount: input.adjustmentAmount });
  const notMoving: ConsolidationNotMoving[] = [];
  if (source.transferFeeEnabled) notMoving.push('fee_rule');
  if ((await q.query('SELECT 1 FROM wallet_conversion_settings WHERE wallet_id = $1 LIMIT 1', [source.id])).rows.length) notMoving.push('conversion_settings');
  if (source.isSavings) notMoving.push('savings_flag');

  // What the confirmation must find unchanged: both balances, the old wallet's records, the settings, the choices.
  const { rows: stamp } = await q.query<{ stamp: string | null }>(
    `SELECT max(created_at)::text AS stamp FROM wallet_movements WHERE wallet_id = ANY($1::int[])`,
    [[source.id, target.id]],
  );
  const { bankBalance: _bank, ...choices } = input;
  const previewHash = createHash('sha256')
    .update(
      JSON.stringify({
        choices,
        source: [source.balance.balance, source.status, source.name, movements, lastDate],
        target: [target.balance.balance, target.status],
        stamp: stamp[0]?.stamp ?? null,
        settings: settings.map((s) => [s.column.table, s.column.column, s.rowId]),
        blockers: blockers.map((b) => b.code),
      }),
    )
    .digest('hex');

  const preview: ConsolidationPreview = {
    source: {
      id: source.id,
      name: source.name,
      currency: source.currency,
      status: source.status,
      balance: balance.toString(),
      openingDate: source.openingDate,
      movements,
      firstDate,
      lastDate,
      instruments: settings.filter((s) => s.key === 'instrument').length,
    },
    target: { id: target.id, name: target.name, currency: target.currency, status: target.status, balance: target.balance.balance, openingDate: target.openingDate },
    breakdown: { opening: opening.toString(), transfersWithTarget: withTarget.toString(), other: balance.minus(opening).minus(withTarget).toString() },
    possibleDuplicates: dups.map((d) => ({ kind: d.kind, date: d.date, amount: Money.of(d.amount).toString(), sourceDescription: d.s, targetDescription: d.t })),
    treatment: { transferAmount: input.transferAmount, adjustmentAmount: input.adjustmentAmount, problem },
    after,
    bankCheck: input.bankBalance === null ? null : { bankBalance: Money.of(input.bankBalance).toString(), difference: Money.of(input.bankBalance).minus(after.targetBalance).toString() },
    settings: settings.map(({ key, rowId, name }) => ({ key, rowId, name })),
    goalWarning: settings.some((s) => s.key === 'goal'),
    notMoving,
    instrument: { kind: input.instrument.kind, name: instrumentName, lastFour: input.instrument.lastFour },
    renameTo,
    blockers,
    previewHash,
  };
  return { preview, settings, source, target };
}

export function previewConsolidation(db: Database, input: ConsolidationRequest): Promise<ConsolidationPreview> {
  // Read inside a transaction that writes nothing (one consistent view of the data).
  return db.transaction(async (tx) => (await compute(tx, input)).preview);
}

const SELECT = `SELECT c.*, sw.name AS source_wallet_name, tw.name AS target_wallet_name, tw.currency, pi.name AS instrument_name,
  (SELECT t.id FROM wallet_transfers t WHERE t.consolidation_id = c.id) AS transfer_id
  FROM wallet_consolidations c
  JOIN wallets sw ON sw.id = c.source_wallet_id
  JOIN wallets tw ON tw.id = c.target_wallet_id
  JOIN payment_instruments pi ON pi.id = c.instrument_id`;

function toConsolidation(row: Record<string, unknown>): WalletConsolidation {
  const c = mapRow<WalletConsolidation & { repointed: Repointed[]; currency: string }>(row);
  return {
    id: c.id,
    sourceWalletId: c.sourceWalletId,
    sourceWalletName: c.sourceWalletName,
    targetWalletId: c.targetWalletId,
    targetWalletName: c.targetWalletName,
    instrumentId: c.instrumentId,
    instrumentName: c.instrumentName,
    date: c.date,
    transferId: c.transferId ?? null,
    transferAmount: Money.of(c.transferAmount).toString(),
    adjustmentAmount: Money.of(c.adjustmentAmount).toString(),
    currency: c.currency.trim(),
    settings: c.repointed.map(({ key, rowId, name }) => ({ key, rowId, name })),
    renamedFrom: c.renamedFrom ?? null,
    createdAt: c.createdAt,
    undoneAt: c.undoneAt ?? null,
  };
}

export async function getConsolidation(q: Queryable, id: number): Promise<WalletConsolidation> {
  const { rows } = await q.query(`${SELECT} WHERE c.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError('عملية الدمج غير موجودة');
  return toConsolidation(rows[0]);
}

/** Merges of a wallet (either side), newest first; every merge of the account without one. */
export async function listConsolidations(q: Queryable, walletId?: number): Promise<WalletConsolidation[]> {
  const { rows } = await q.query(`${SELECT} WHERE ($1::int IS NULL OR c.source_wallet_id = $1 OR c.target_wallet_id = $1) ORDER BY c.created_at DESC, c.id DESC`, [walletId ?? null]);
  return rows.map(toConsolidation);
}

export function confirmConsolidation(db: Database, input: ConsolidationConfirm): Promise<WalletConsolidation> {
  return db.transaction(async (tx) => {
    // A repeated confirmation returns the merge the first one made.
    const { rows: done } = await tx.query<{ id: number }>('SELECT id FROM wallet_consolidations WHERE request_id = $1', [input.requestId]);
    if (done[0]) return getConsolidation(tx, done[0].id);
    // Both wallets locked (in id order) for the rest of the transaction, then the preview is worked out again.
    await tx.query('SELECT id FROM wallets WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [[input.sourceWalletId, input.targetWalletId]]);
    const { previewHash, requestId, ...request } = input;
    const { preview, settings, source, target } = await compute(tx, request);
    const first = preview.blockers[0];
    if (first) throw new FinancialRuleError('INVALID_STATE', first.message, { field: first.field, blocker: first.code });
    if (preview.treatment.problem) throw new FinancialRuleError('INVALID_INPUT', CONSOLIDATION_TREATMENT_MESSAGES[preview.treatment.problem], { field: 'transferAmount' });
    if (preview.previewHash !== previewHash) throw new FinancialRuleError('INVALID_STATE', 'البيانات اتغيرت من وقت المعاينة، راجع المعاينة تاني', { field: 'previewHash' });

    const { rows: made } = await tx.query<{ id: number }>(
      `INSERT INTO payment_instruments (wallet_id, kind, name, last_four, notes) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [target.id, preview.instrument.kind, preview.instrument.name, preview.instrument.lastFour, `من دمج «${source.name}»`],
    );
    const instrumentId = made[0]!.id;
    const repointed: Repointed[] = settings.map((s) => ({ key: s.key, rowId: s.rowId, name: s.name, table: s.column.table, column: s.column.column, from: source.id, to: target.id }));
    const { rows: row } = await tx.query<{ id: number }>(
      `INSERT INTO wallet_consolidations (source_wallet_id, target_wallet_id, instrument_id, date, transfer_amount, adjustment_amount, repointed, renamed_from, source_status, request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10) RETURNING id`,
      [source.id, target.id, instrumentId, request.date, request.transferAmount, request.adjustmentAmount, JSON.stringify(repointed), preview.renameTo ? source.name : null, source.status, requestId],
    );
    const id = row[0]!.id;
    if (Money.of(request.transferAmount).isPositive()) {
      await tx.query(
        `INSERT INTO wallet_transfers (date, amount, from_wallet_id, to_wallet_id, notes, fee_amount, apply_fee, consolidation_id) VALUES ($1, $2, $3, $4, $5, 0, false, $6)`,
        [request.date, request.transferAmount, source.id, target.id, `دمج «${source.name}» في «${target.name}»`, id],
      );
    }
    for (const r of repointed) {
      await tx.query(`UPDATE ${r.table} SET ${r.column} = $1 WHERE id = $2 AND ${r.column} = $3`, [r.to, r.rowId, r.from]);
    }
    await tx.query(`UPDATE wallets SET status = 'archived', name = $2 WHERE id = $1`, [source.id, preview.renameTo ?? source.name]);
    // The old wallet is closed exactly: nothing left on it, nothing active drawing on it.
    const closed = await getWalletWithBalance(tx, source.id);
    if (!Money.of(closed.balance.balance).isZero()) throw new Error(`consolidation left ${closed.balance.balance} on wallet ${source.id}`);
    return getConsolidation(tx, id);
  });
}

export function undoConsolidation(db: Database, id: number): Promise<ConsolidationUndoResult> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ source_wallet_id: number; target_wallet_id: number; instrument_id: number; repointed: Repointed[]; renamed_from: string | null; source_status: string; undone_at: string | null }>(
      'SELECT * FROM wallet_consolidations WHERE id = $1 FOR UPDATE',
      [id],
    );
    const c = rows[0];
    if (!c) throw new NotFoundError('عملية الدمج غير موجودة');
    if (c.undone_at) throw new FinancialRuleError('INVALID_STATE', 'تم التراجع عن هذا الدمج بالفعل');
    await tx.query('SELECT id FROM wallets WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE', [[c.source_wallet_id, c.target_wallet_id]]);
    // The account was itself merged afterwards: that merge closed it with this one's money in it — undone first.
    const { rows: later } = await tx.query<{ name: string }>(
      `SELECT w.name FROM wallet_consolidations l JOIN wallets w ON w.id = l.target_wallet_id WHERE l.source_wallet_id = $1 AND l.undone_at IS NULL`,
      [c.target_wallet_id],
    );
    if (later[0]) throw new FinancialRuleError('INVALID_STATE', `الحساب الأساسي اتدمج بعد كده في «${later[0].name}» — تراجع عن الدمج ده الأول`);

    await tx.query('DELETE FROM wallet_transfers WHERE consolidation_id = $1', [id]);
    const kept: ConsolidationSettingItem[] = [];
    for (const r of c.repointed) {
      const res = await tx.query(`UPDATE ${r.table} SET ${r.column} = $1 WHERE id = $2 AND ${r.column} = $3 RETURNING id`, [r.from, r.rowId, r.to]);
      if (!res.rows.length) kept.push({ key: r.key, rowId: r.rowId, name: r.name });
    }
    const nameKept = c.renamed_from !== null && (await ref.findNameConflict(tx, 'wallets', c.renamed_from, { excludeId: c.source_wallet_id, includeArchived: true })) !== null;
    await tx.query(`UPDATE wallets SET status = $2, name = CASE WHEN $3::text IS NULL THEN name ELSE $3 END WHERE id = $1`, [
      c.source_wallet_id,
      c.source_status,
      c.renamed_from !== null && !nameKept ? c.renamed_from : null,
    ]);
    await tx.query(`UPDATE payment_instruments SET status = 'archived' WHERE id = $1 AND status <> 'archived'`, [c.instrument_id]);
    await tx.query('UPDATE wallet_consolidations SET undone_at = now() WHERE id = $1', [id]);
    return { consolidation: await getConsolidation(tx, id), kept, nameKept };
  });
}
