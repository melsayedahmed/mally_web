/**
 * Freelance persistence (the signed-in user's rows only: Row Level Security).
 * No business rules here — see services/freelance.service.ts.
 */
import type { FreelanceEventKind, FreelanceTagRef } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { buildInsert, buildUpdate, mapRow, mapRows } from '../lib/rows';

type Row = Record<string, unknown>;

export interface ClientRow {
  id: number;
  name: string;
  company: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRow {
  id: number;
  clientId: number;
  clientName: string;
  name: string;
  description: string | null;
  serviceType: string | null;
  agreedAmount: string;
  currency: string;
  status: string;
  priority: string;
  startDate: string | null;
  deadline: string | null;
  notes: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StageRow {
  id: number;
  projectId: number;
  name: string;
  description: string | null;
  position: number;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  completedAt: string | null;
  notes: string | null;
}

export interface ObligationRow {
  id: number;
  projectId: number;
  stageId: number | null;
  description: string;
  amount: string;
  dueDate: string;
  notes: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
}

export interface ReceiptRow {
  id: number;
  projectId: number;
  obligationId: number | null;
  amount: string;
  date: string;
  method: 'wallet' | 'no_wallet';
  walletId: number | null;
  walletName: string | null;
  incomeSourceId: number | null;
  incomeSourceName: string | null;
  incomeTransactionId: number | null;
  notes: string | null;
  requestId: string | null;
  reversedAt: string | null;
  reversalReason: string | null;
  createdAt: string;
}

// ---------------------------------------------------------------- tags

export async function listTags(q: Queryable): Promise<(FreelanceTagRef & { clientCount: number; projectCount: number })[]> {
  const { rows } = await q.query<Row>(
    `SELECT t.id, t.name, t.color,
            (SELECT count(*)::int FROM freelance_client_tags c WHERE c.tag_id = t.id) AS client_count,
            (SELECT count(*)::int FROM freelance_project_tags p WHERE p.tag_id = t.id) AS project_count
       FROM freelance_tags t ORDER BY normalize_name(t.name)`,
  );
  return mapRows(rows);
}

export async function getTag(q: Queryable, id: number): Promise<FreelanceTagRef | null> {
  const { rows } = await q.query<Row>('SELECT id, name, color FROM freelance_tags WHERE id = $1', [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function findTagByName(q: Queryable, name: string, exceptId?: number): Promise<number | null> {
  const { rows } = await q.query<{ id: number }>('SELECT id FROM freelance_tags WHERE normalize_name(name) = normalize_name($1) AND id IS DISTINCT FROM $2', [name, exceptId ?? null]);
  return rows[0]?.id ?? null;
}

export async function insertTag(q: Queryable, v: { name: string; color: string | null }): Promise<number> {
  const { rows } = await q.query<{ id: number }>('INSERT INTO freelance_tags (name, color) VALUES ($1, $2) RETURNING id', [v.name, v.color]);
  return rows[0]!.id;
}

export async function updateTag(q: Queryable, id: number, v: { name: string; color: string | null }): Promise<void> {
  await q.query('UPDATE freelance_tags SET name = $2, color = $3 WHERE id = $1', [id, v.name, v.color]);
}

export async function deleteTag(q: Queryable, id: number): Promise<void> {
  await q.query('DELETE FROM freelance_tags WHERE id = $1', [id]);
}

export async function existingTagIds(q: Queryable, ids: readonly number[]): Promise<number[]> {
  if (!ids.length) return [];
  const { rows } = await q.query<{ id: number }>('SELECT id FROM freelance_tags WHERE id = ANY($1::int[])', [ids]);
  return rows.map((r) => r.id);
}

export async function setTags(q: Queryable, kind: 'client' | 'project', ownerId: number, tagIds: readonly number[]): Promise<void> {
  const table = kind === 'client' ? 'freelance_client_tags' : 'freelance_project_tags';
  const col = kind === 'client' ? 'client_id' : 'project_id';
  await q.query(`DELETE FROM ${table} WHERE ${col} = $1`, [ownerId]);
  for (const t of new Set(tagIds)) await q.query(`INSERT INTO ${table} (${col}, tag_id) VALUES ($1, $2)`, [ownerId, t]);
}

export async function tagsOf(q: Queryable, kind: 'client' | 'project', ownerIds: readonly number[]): Promise<Map<number, FreelanceTagRef[]>> {
  const out = new Map<number, FreelanceTagRef[]>();
  if (!ownerIds.length) return out;
  const table = kind === 'client' ? 'freelance_client_tags' : 'freelance_project_tags';
  const col = kind === 'client' ? 'client_id' : 'project_id';
  const { rows } = await q.query<{ owner: number; id: number; name: string; color: string | null }>(
    `SELECT l.${col} AS owner, t.id, t.name, t.color FROM ${table} l JOIN freelance_tags t ON t.id = l.tag_id
      WHERE l.${col} = ANY($1::int[]) ORDER BY normalize_name(t.name)`,
    [ownerIds],
  );
  for (const r of rows) out.set(r.owner, [...(out.get(r.owner) ?? []), { id: r.id, name: r.name, color: r.color }]);
  return out;
}

// ---------------------------------------------------------------- clients

export async function listClients(q: Queryable): Promise<ClientRow[]> {
  const { rows } = await q.query<Row>('SELECT id, name, company, email, phone, notes, archived_at, created_at, updated_at FROM freelance_clients ORDER BY normalize_name(name), id');
  return mapRows(rows);
}

export async function getClient(q: Queryable, id: number, lock = false): Promise<ClientRow | null> {
  const { rows } = await q.query<Row>(`SELECT id, name, company, email, phone, notes, archived_at, created_at, updated_at FROM freelance_clients WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertClient(q: Queryable, v: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('freelance_clients', v);
  return ((await q.query<{ id: number }>(sql, params)).rows[0]!).id;
}

export async function updateClient(q: Queryable, id: number, v: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('freelance_clients', id, v);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

// ---------------------------------------------------------------- projects

const PROJECT_SELECT = `SELECT p.id, p.client_id, c.name AS client_name, p.name, p.description, p.service_type, p.agreed_amount, p.currency, p.status, p.priority,
         p.start_date, p.deadline, p.notes, p.archived_at, p.created_at, p.updated_at
    FROM freelance_projects p JOIN freelance_clients c ON c.id = p.client_id`;

export async function listProjects(q: Queryable, clientId?: number): Promise<ProjectRow[]> {
  const { rows } = await q.query<Row>(`${PROJECT_SELECT} WHERE ($1::int IS NULL OR p.client_id = $1) ORDER BY p.created_at DESC, p.id DESC`, [clientId ?? null]);
  return mapRows(rows);
}

export async function getProject(q: Queryable, id: number, lock = false): Promise<ProjectRow | null> {
  const { rows } = await q.query<Row>(`${PROJECT_SELECT} WHERE p.id = $1${lock ? ' FOR UPDATE OF p' : ''}`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertProject(q: Queryable, v: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('freelance_projects', v);
  return ((await q.query<{ id: number }>(sql, params)).rows[0]!).id;
}

export async function updateProject(q: Queryable, id: number, v: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('freelance_projects', id, v);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

// ---------------------------------------------------------------- stages

const STAGE_SELECT = 'SELECT id, project_id, name, description, position, status, start_date, due_date, completed_at, notes FROM freelance_stages';

export async function stagesOf(q: Queryable, projectIds: readonly number[]): Promise<StageRow[]> {
  if (!projectIds.length) return [];
  const { rows } = await q.query<Row>(`${STAGE_SELECT} WHERE project_id = ANY($1::int[]) ORDER BY project_id, position, id`, [projectIds]);
  return mapRows(rows);
}

export async function getStage(q: Queryable, id: number): Promise<StageRow | null> {
  const { rows } = await q.query<Row>(`${STAGE_SELECT} WHERE id = $1`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertStage(q: Queryable, v: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('freelance_stages', v);
  return ((await q.query<{ id: number }>(sql, params)).rows[0]!).id;
}

export async function updateStage(q: Queryable, id: number, v: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('freelance_stages', id, v);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

export async function nextStagePosition(q: Queryable, projectId: number): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT COALESCE(max(position), 0)::int + 1 AS n FROM freelance_stages WHERE project_id = $1', [projectId]);
  return rows[0]!.n;
}

// ---------------------------------------------------------------- obligations

const OBLIGATION_SELECT = 'SELECT id, project_id, stage_id, description, amount, due_date, notes, cancelled_at, cancel_reason FROM freelance_obligations';

export async function obligationsOf(q: Queryable, projectIds: readonly number[] | 'all'): Promise<ObligationRow[]> {
  const { rows } =
    projectIds === 'all'
      ? await q.query<Row>(`${OBLIGATION_SELECT} ORDER BY due_date, id`)
      : projectIds.length
        ? await q.query<Row>(`${OBLIGATION_SELECT} WHERE project_id = ANY($1::int[]) ORDER BY due_date, id`, [projectIds])
        : { rows: [] };
  return mapRows(rows);
}

export async function getObligation(q: Queryable, id: number, lock = false): Promise<ObligationRow | null> {
  const { rows } = await q.query<Row>(`${OBLIGATION_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertObligation(q: Queryable, v: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('freelance_obligations', v);
  return ((await q.query<{ id: number }>(sql, params)).rows[0]!).id;
}

export async function updateObligation(q: Queryable, id: number, v: Record<string, unknown>): Promise<void> {
  const stmt = buildUpdate('freelance_obligations', id, v);
  if (stmt) await q.query(stmt.sql, stmt.params);
}

// ---------------------------------------------------------------- receipts

const RECEIPT_SELECT = `SELECT r.id, r.project_id, r.obligation_id, r.amount, r.date, r.method, r.wallet_id, w.name AS wallet_name, r.income_source_id, s.name AS income_source_name,
         r.income_transaction_id, r.notes, r.request_id, r.reversed_at, r.reversal_reason, r.created_at
    FROM freelance_receipts r
    LEFT JOIN wallets w ON w.id = r.wallet_id
    LEFT JOIN income_sources s ON s.id = r.income_source_id`;

export async function receiptsOf(q: Queryable, projectIds: readonly number[] | 'all'): Promise<ReceiptRow[]> {
  const { rows } =
    projectIds === 'all'
      ? await q.query<Row>(`${RECEIPT_SELECT} ORDER BY r.date, r.id`)
      : projectIds.length
        ? await q.query<Row>(`${RECEIPT_SELECT} WHERE r.project_id = ANY($1::int[]) ORDER BY r.date, r.id`, [projectIds])
        : { rows: [] };
  return mapRows(rows);
}

export async function getReceipt(q: Queryable, id: number, lock = false): Promise<ReceiptRow | null> {
  const { rows } = await q.query<Row>(`${RECEIPT_SELECT} WHERE r.id = $1${lock ? ' FOR UPDATE OF r' : ''}`, [id]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function receiptByRequest(q: Queryable, requestId: string): Promise<ReceiptRow | null> {
  const { rows } = await q.query<Row>(`${RECEIPT_SELECT} WHERE r.request_id = $1`, [requestId]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function validCollected(q: Queryable, obligationId: number): Promise<string> {
  const { rows } = await q.query<{ s: string }>('SELECT COALESCE(sum(amount), 0)::text AS s FROM freelance_receipts WHERE obligation_id = $1 AND reversed_at IS NULL', [obligationId]);
  return rows[0]!.s;
}

export async function insertReceipt(q: Queryable, v: Record<string, unknown>): Promise<number> {
  const { sql, params } = buildInsert('freelance_receipts', v);
  return ((await q.query<{ id: number }>(sql, params)).rows[0]!).id;
}

export async function markReceiptReversed(q: Queryable, id: number, reason: string, incomeId: number | null): Promise<void> {
  await q.query(
    'UPDATE freelance_receipts SET reversed_at = now(), reversal_reason = $2, income_transaction_id = NULL, reversed_income_transaction_id = $3 WHERE id = $1 AND reversed_at IS NULL',
    [id, reason, incomeId],
  );
}

// ---------------------------------------------------------------- events

export async function insertEvent(q: Queryable, projectId: number, kind: FreelanceEventKind, detail: Record<string, unknown>): Promise<void> {
  await q.query('INSERT INTO freelance_events (project_id, kind, detail) VALUES ($1, $2, $3::jsonb)', [projectId, kind, JSON.stringify(detail)]);
}

export async function eventsOf(q: Queryable, projectId: number | null, limit: number): Promise<Row[]> {
  const { rows } = await q.query<Row>(
    `SELECT e.id, e.project_id, p.name AS project_name, e.kind, e.detail, e.created_at
       FROM freelance_events e JOIN freelance_projects p ON p.id = e.project_id
      WHERE ($1::int IS NULL OR e.project_id = $1) ORDER BY e.id DESC LIMIT $2`,
    [projectId, limit],
  );
  return rows;
}
