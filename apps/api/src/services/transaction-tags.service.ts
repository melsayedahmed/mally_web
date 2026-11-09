/**
 * Transaction colour tags (see @pfm/shared transaction-tags.ts): the
 * account's tags and which income / expense records carry them. Organising
 * only — nothing here reads or writes an amount, wallet, category, date,
 * budget or XP. Every query runs under the account's Row Level Security, and
 * the composite keys only allow a link between a tag and a record of the
 * same account; a record or tag of another account is simply "not found".
 */
import {
  FinancialRuleError,
  MAX_TAGS_PER_ACCOUNT,
  SUGGESTED_TAGS,
  type TagRef,
  type TaggableKind,
  type TransactionTag,
  type TransactionTagInput,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { mapRows } from '../lib/rows';

const RECORD_TABLE: Record<TaggableKind, string> = { income: 'income_transactions', expense: 'expense_transactions' };
const LINK_TABLE: Record<TaggableKind, string> = { income: 'income_transaction_tags', expense: 'expense_transaction_tags' };

export async function listTags(q: Queryable): Promise<TransactionTag[]> {
  const { rows } = await q.query<Record<string, unknown>>(
    `SELECT g.id, g.name, g.color,
            (SELECT count(*) FROM income_transaction_tags l WHERE l.tag_id = g.id)::int AS income_count,
            (SELECT count(*) FROM expense_transaction_tags l WHERE l.tag_id = g.id)::int AS expense_count
       FROM transaction_tags g
      ORDER BY normalize_name(g.name), g.id`,
  );
  return mapRows<Omit<TransactionTag, 'usageCount'>>(rows).map((r) => ({ ...r, usageCount: r.incomeCount + r.expenseCount }));
}

async function assertNameFree(q: Queryable, name: string, exceptId?: number) {
  const { rows } = await q.query<{ name: string }>('SELECT name FROM transaction_tags WHERE normalize_name(name) = normalize_name($1) AND id IS DISTINCT FROM $2', [name, exceptId ?? null]);
  if (rows[0]) throw new FinancialRuleError('DUPLICATE', `يوجد وسم بنفس الاسم: ${rows[0].name}`, { field: 'name' });
}

async function assertRoom(q: Queryable, adding: number) {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM transaction_tags');
  if (rows[0]!.n + adding > MAX_TAGS_PER_ACCOUNT) throw new FinancialRuleError('INVALID_INPUT', `يمكن إنشاء ${MAX_TAGS_PER_ACCOUNT} وسماً على الأكثر`, { field: 'name' });
}

async function assertTag(q: Queryable, id: number) {
  const { rows } = await q.query('SELECT 1 FROM transaction_tags WHERE id = $1', [id]);
  if (!rows[0]) throw new NotFoundError('الوسم غير موجود');
}

export function createTag(db: Database, input: TransactionTagInput): Promise<TransactionTag[]> {
  return db.transaction(async (tx) => {
    await assertRoom(tx, 1);
    await assertNameFree(tx, input.name);
    await tx.query('INSERT INTO transaction_tags (name, color) VALUES ($1, $2)', [input.name, input.color]);
    return listTags(tx);
  });
}

export function updateTag(db: Database, id: number, input: TransactionTagInput): Promise<TransactionTag[]> {
  return db.transaction(async (tx) => {
    await assertTag(tx, id);
    await assertNameFree(tx, input.name, id);
    await tx.query('UPDATE transaction_tags SET name = $2, color = $3 WHERE id = $1', [id, input.name, input.color]);
    return listTags(tx);
  });
}

/** A tag is only a label: deleting it removes it from its records (the links), nothing else. */
export function deleteTag(db: Database, id: number): Promise<TransactionTag[]> {
  return db.transaction(async (tx) => {
    await assertTag(tx, id);
    await tx.query('DELETE FROM transaction_tags WHERE id = $1', [id]);
    return listTags(tx);
  });
}

/** Add the suggested tags the account doesn't have yet (by name, in `language`), within the limit. */
export function addSuggestedTags(db: Database, language: 'ar' | 'en'): Promise<TransactionTag[]> {
  return db.transaction(async (tx) => {
    const existing = new Set((await tx.query<{ n: string }>('SELECT normalize_name(name) AS n FROM transaction_tags')).rows.map((r) => r.n));
    const names = SUGGESTED_TAGS.map((s) => s[language]);
    const { rows } = await tx.query<{ n: string }>('SELECT normalize_name(x) AS n FROM unnest($1::text[]) AS x', [names]);
    const missing = SUGGESTED_TAGS.map((s, i) => ({ name: names[i]!, color: s.color })).filter((_, i) => !existing.has(rows[i]!.n));
    const room = Math.max(0, MAX_TAGS_PER_ACCOUNT - existing.size);
    for (const s of missing.slice(0, room)) await tx.query('INSERT INTO transaction_tags (name, color) VALUES ($1, $2)', [s.name, s.color]);
    return listTags(tx);
  });
}

/** The tags on one record, by name. */
export async function tagsOf(q: Queryable, kind: TaggableKind, transactionId: number): Promise<TagRef[]> {
  const { rows } = await q.query<TagRef>(
    `SELECT g.id, g.name, g.color FROM ${LINK_TABLE[kind]} l JOIN transaction_tags g ON g.id = l.tag_id
      WHERE l.transaction_id = $1 ORDER BY normalize_name(g.name), g.id`,
    [transactionId],
  );
  return rows;
}

/**
 * Replace the tags on one record with `tagIds`. The record and every tag
 * must be the account's own (others are "not found"). Only links change:
 * the record itself is never written.
 */
export function setTransactionTags(db: Database, kind: TaggableKind, transactionId: number, tagIds: readonly number[]): Promise<TagRef[]> {
  const ids = [...new Set(tagIds)];
  return db.transaction(async (tx) => {
    const record = await tx.query(`SELECT 1 FROM ${RECORD_TABLE[kind]} WHERE id = $1`, [transactionId]);
    if (!record.rows[0]) throw new NotFoundError(kind === 'income' ? 'عملية الدخل غير موجودة' : 'المصروف غير موجود');
    const found = await tx.query<{ id: number }>('SELECT id FROM transaction_tags WHERE id = ANY($1::int[])', [ids]);
    if (found.rows.length !== ids.length) throw new FinancialRuleError('INVALID_REFERENCE', 'وسم غير موجود', { field: 'tagIds' });
    await tx.query(`DELETE FROM ${LINK_TABLE[kind]} WHERE transaction_id = $1 AND NOT (tag_id = ANY($2::int[]))`, [transactionId, ids]);
    if (ids.length) {
      await tx.query(
        `INSERT INTO ${LINK_TABLE[kind]} (transaction_id, tag_id) SELECT $1, x FROM unnest($2::int[]) AS x ON CONFLICT DO NOTHING`,
        [transactionId, ids],
      );
    }
    return tagsOf(tx, kind, transactionId);
  });
}
