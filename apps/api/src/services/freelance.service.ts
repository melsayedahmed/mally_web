/**
 * Freelance management: clients, projects, their own stages, payment
 * obligations and receipts. All reads and writes are the signed-in user's
 * (Row Level Security); every rule is enforced here, never trusted to the UI.
 *
 * Money rules:
 * - Clients, projects, stages and obligations never move money. An
 *   obligation is an expectation, not income; contract value is not cash.
 * - A receipt is an actual collection, by the method chosen for it:
 *   'no_wallet' — recorded only (freelance collections), no wallet, no
 *   income; 'wallet' — one income transaction in the chosen wallet through
 *   the existing income service (wallet balance and income reports count it
 *   once, as income), linked one-to-one to the receipt.
 * - A receipt never exceeds what its obligation still owes (no overpayment);
 *   a cancelled obligation takes none; a retried request returns the first
 *   receipt; the project row is locked, so concurrent receipts run one at a
 *   time. Everything is one transaction: a failed income rolls the receipt back.
 * - A receipt is reversed, never edited or deleted: it stays (reason, time);
 *   a wallet receipt's income is removed (money back out of the wallet).
 * - Status is derived (engine): stage completion never triggers a payment;
 *   a project's status never decides its payments.
 */
import {
  FREELANCE_DEADLINE_SOON_DAYS,
  FREELANCE_PROJECT_STATUS_LABELS,
  FREELANCE_STAGE_STATUS_LABELS,
  FinancialRuleError,
  type FreelanceClient,
  type FreelanceClientDeletion,
  type FreelanceClientDetail,
  type FreelanceClientInput,
  type FreelanceEvent,
  type FreelanceMoneySummary,
  type FreelanceObligation,
  type FreelanceObligationDetail,
  type FreelanceObligationInput,
  type FreelanceObligationsQuery,
  type FreelanceOverview,
  type FreelancePriority,
  type FreelanceProjectDetail,
  type FreelanceProjectInput,
  type FreelanceProjectStatus,
  type FreelanceProjectSummary,
  type FreelanceReceipt,
  type FreelanceReceiptInput,
  type FreelanceStageInput,
  type FreelanceStageStatus,
  type FreelanceTag,
  type FreelanceTagInput,
  type IsoDate,
  Money,
  type ObligationState,
  addMonths,
  daysBetween,
  formatMoney,
  obligationState,
  projectFigures,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { HttpError, NotFoundError } from '../lib/errors';
import * as repo from '../repositories/freelance.repo';
import { requireIncomeSource, requireWallet } from './guards';
import { createIncome } from './income.service';

/** Statuses whose contract value is agreed (counted in contract totals). */
const AGREED: readonly string[] = ['active', 'on_hold', 'completed'];

const notFound = (what: string) => new NotFoundError(`${what} غير موجود`);

// ---------------------------------------------------------------- the book (every figure from the rows)

interface Book {
  projects: repo.ProjectRow[];
  stages: repo.StageRow[];
  obligations: repo.ObligationRow[];
  receipts: repo.ReceiptRow[];
  states: Map<number, ObligationState>;
  tags: Map<number, FreelanceSummaryTags>;
}
type FreelanceSummaryTags = FreelanceProjectSummary['tags'];

async function loadBook(q: Queryable, today: IsoDate, clientId?: number): Promise<Book> {
  const projects = await repo.listProjects(q, clientId);
  const ids = projects.map((p) => p.id);
  const [stages, obligations, receipts, tags] = await Promise.all([repo.stagesOf(q, ids), repo.obligationsOf(q, ids), repo.receiptsOf(q, ids), repo.tagsOf(q, 'project', ids)]);
  const collected = new Map<number, Money>();
  for (const r of receipts) if (!r.reversedAt && r.obligationId !== null) collected.set(r.obligationId, (collected.get(r.obligationId) ?? Money.zero()).plus(r.amount));
  const states = new Map(
    obligations.map((o) => [o.id, obligationState({ amount: o.amount, dueDate: o.dueDate, cancelled: o.cancelledAt !== null, collected: (collected.get(o.id) ?? Money.zero()).toString() }, today)]),
  );
  return { projects, stages, obligations, receipts, states, tags };
}

function receiptView(r: repo.ReceiptRow): FreelanceReceipt {
  return {
    id: r.id,
    projectId: r.projectId,
    obligationId: r.obligationId,
    amount: Money.of(r.amount).toString(),
    date: r.date,
    method: r.method,
    walletId: r.walletId,
    walletName: r.walletName,
    incomeSourceId: r.incomeSourceId,
    incomeSourceName: r.incomeSourceName,
    incomeTransactionId: r.incomeTransactionId,
    notes: r.notes,
    reversedAt: r.reversedAt,
    reversalReason: r.reversalReason,
    createdAt: r.createdAt,
  };
}

function obligationView(b: Book, o: repo.ObligationRow): FreelanceObligation {
  const p = b.projects.find((x) => x.id === o.projectId)!;
  const st = b.states.get(o.id)!;
  return {
    id: o.id,
    projectId: o.projectId,
    projectName: p.name,
    clientId: p.clientId,
    clientName: p.clientName,
    stageId: o.stageId,
    stageName: o.stageId === null ? null : (b.stages.find((s) => s.id === o.stageId)?.name ?? null),
    description: o.description,
    amount: Money.of(o.amount).toString(),
    dueDate: o.dueDate,
    notes: o.notes,
    cancelledAt: o.cancelledAt,
    cancelReason: o.cancelReason,
    ...st,
  };
}

function projectSummary(b: Book, p: repo.ProjectRow, today: IsoDate): FreelanceProjectSummary {
  const obligations = b.obligations.filter((o) => o.projectId === p.id);
  const states = obligations.map((o) => b.states.get(o.id)!);
  const receipts = b.receipts.filter((r) => r.projectId === p.id);
  const figures = projectFigures(
    p.agreedAmount,
    states,
    receipts.map((r) => ({ amount: r.amount, method: r.method, reversed: r.reversedAt !== null, obligationId: r.obligationId })),
    obligations.filter((o) => o.cancelledAt === null).map((o) => o.amount),
  );
  const stages = b.stages.filter((s) => s.projectId === p.id && s.status !== 'cancelled');
  const done = stages.filter((s) => s.status === 'done').length;
  const next = obligations
    .filter((o) => {
      const s = b.states.get(o.id)!;
      return s.status !== 'cancelled' && s.status !== 'paid';
    })
    .sort((a, c) => (a.dueDate < c.dueDate ? -1 : a.dueDate > c.dueDate ? 1 : a.id - c.id))[0];
  return {
    id: p.id,
    clientId: p.clientId,
    clientName: p.clientName,
    name: p.name,
    description: p.description,
    serviceType: p.serviceType,
    agreedAmount: Money.of(p.agreedAmount).toString(),
    currency: p.currency,
    status: p.status as FreelanceProjectStatus,
    priority: p.priority as FreelancePriority,
    startDate: p.startDate,
    deadline: p.deadline,
    daysToDeadline: p.deadline ? daysBetween(today, p.deadline) : null,
    notes: p.notes,
    archivedAt: p.archivedAt,
    tags: b.tags.get(p.id) ?? [],
    figures,
    stages: { total: stages.length, done },
    progress: stages.length ? Math.floor((done * 100) / stages.length) : null,
    nextDue: next ? { obligationId: next.id, dueDate: next.dueDate, remaining: b.states.get(next.id)!.remaining } : null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function moneySummary(list: readonly FreelanceProjectSummary[]): FreelanceMoneySummary {
  const sum = (pick: (p: FreelanceProjectSummary) => string, only: (p: FreelanceProjectSummary) => boolean = () => true) => Money.sum(list.filter(only).map(pick)).toString();
  return {
    contractValue: sum((p) => p.figures.contractValue, (p) => AGREED.includes(p.status)),
    collected: sum((p) => p.figures.collected),
    collectedToWallet: sum((p) => p.figures.collectedToWallet),
    collectedOffWallet: sum((p) => p.figures.collectedOffWallet),
    outstanding: sum((p) => p.figures.outstanding),
    overdue: sum((p) => p.figures.overdue),
  };
}

const eventView = (r: Record<string, unknown>): FreelanceEvent => ({
  id: r.id as number,
  projectId: r.project_id as number,
  projectName: r.project_name as string,
  kind: r.kind as FreelanceEvent['kind'],
  detail: r.detail as Record<string, unknown>,
  createdAt: new Date(r.created_at as string).toISOString(),
});

// ---------------------------------------------------------------- tags

export async function listTags(q: Queryable): Promise<FreelanceTag[]> {
  return repo.listTags(q);
}

async function assertTagName(q: Queryable, name: string, exceptId?: number) {
  if (await repo.findTagByName(q, name, exceptId)) throw new FinancialRuleError('DUPLICATE', `يوجد وسم بنفس الاسم: ${name}`, { field: 'name' });
}

export function createTag(db: Database, input: FreelanceTagInput): Promise<FreelanceTag[]> {
  return db.transaction(async (tx) => {
    await assertTagName(tx, input.name);
    await repo.insertTag(tx, input);
    return repo.listTags(tx);
  });
}

export function updateTag(db: Database, id: number, input: FreelanceTagInput): Promise<FreelanceTag[]> {
  return db.transaction(async (tx) => {
    if (!(await repo.getTag(tx, id))) throw notFound('الوسم');
    await assertTagName(tx, input.name, id);
    await repo.updateTag(tx, id, input);
    return repo.listTags(tx);
  });
}

/** A tag is only a label: deleting it removes it from its clients and projects, nothing else. */
export function deleteTag(db: Database, id: number): Promise<FreelanceTag[]> {
  return db.transaction(async (tx) => {
    if (!(await repo.getTag(tx, id))) throw notFound('الوسم');
    await repo.deleteTag(tx, id);
    return repo.listTags(tx);
  });
}

async function checkTags(q: Queryable, ids: readonly number[]) {
  const found = await repo.existingTagIds(q, [...new Set(ids)]);
  if (found.length !== new Set(ids).size) throw new FinancialRuleError('INVALID_REFERENCE', 'وسم غير موجود', { field: 'tagIds' });
}

// ---------------------------------------------------------------- clients

function clientView(c: repo.ClientRow, tags: FreelanceClient['tags'], projects: readonly FreelanceProjectSummary[], b: Book): FreelanceClient {
  const mine = projects.filter((p) => p.clientId === c.id);
  const ids = new Set(mine.map((p) => p.id));
  return {
    ...c,
    tags,
    projectCount: mine.length,
    activeProjects: mine.filter((p) => p.status === 'active' && !p.archivedAt).length,
    overdueCount: b.obligations.filter((o) => ids.has(o.projectId) && b.states.get(o.id)!.status === 'overdue').length,
    figures: moneySummary(mine),
  };
}

export async function listClients(q: Queryable, today: IsoDate): Promise<FreelanceClient[]> {
  const [clients, b] = await Promise.all([repo.listClients(q), loadBook(q, today)]);
  const tags = await repo.tagsOf(
    q,
    'client',
    clients.map((c) => c.id),
  );
  const projects = b.projects.map((p) => projectSummary(b, p, today));
  return clients.map((c) => clientView(c, tags.get(c.id) ?? [], projects, b));
}

export async function getClient(q: Queryable, id: number, today: IsoDate): Promise<FreelanceClientDetail> {
  const c = await repo.getClient(q, id);
  if (!c) throw notFound('العميل');
  const b = await loadBook(q, today, id);
  const tags = await repo.tagsOf(q, 'client', [id]);
  const projects = b.projects.map((p) => projectSummary(b, p, today));
  return { ...clientView(c, tags.get(id) ?? [], projects, b), projects };
}

const clientValues = (i: FreelanceClientInput) => ({ name: i.name, company: i.company, email: i.email, phone: i.phone, notes: i.notes });

export function createClient(db: Database, input: FreelanceClientInput, today: IsoDate): Promise<FreelanceClientDetail> {
  return db.transaction(async (tx) => {
    await checkTags(tx, input.tagIds);
    const id = await repo.insertClient(tx, clientValues(input));
    await repo.setTags(tx, 'client', id, input.tagIds);
    return getClient(tx, id, today);
  });
}

export function updateClient(db: Database, id: number, input: FreelanceClientInput, today: IsoDate): Promise<FreelanceClientDetail> {
  return db.transaction(async (tx) => {
    if (!(await repo.getClient(tx, id, true))) throw notFound('العميل');
    await checkTags(tx, input.tagIds);
    await repo.updateClient(tx, id, clientValues(input));
    await repo.setTags(tx, 'client', id, input.tagIds);
    return getClient(tx, id, today);
  });
}

/** Archive / restore a client: hidden from new projects; its projects and their money stay as they are. */
export function setClientArchived(db: Database, id: number, archived: boolean, today: IsoDate): Promise<FreelanceClientDetail> {
  return db.transaction(async (tx) => {
    if (!(await repo.getClient(tx, id, true))) throw notFound('العميل');
    await tx.query(`UPDATE freelance_clients SET archived_at = ${archived ? 'COALESCE(archived_at, now())' : 'NULL'} WHERE id = $1`, [id]);
    return getClient(tx, id, today);
  });
}

/**
 * What deleting the client would remove (nothing is changed): its projects and everything under them, and the
 * income of its wallet collections, per wallet.
 */
export async function clientDeletion(q: Queryable, id: number): Promise<FreelanceClientDeletion> {
  const c = await repo.getClient(q, id);
  if (!c) throw notFound('العميل');
  const { rows } = await q.query<{ projects: number; stages: number; obligations: number; receipts: number }>(
    `SELECT count(*)::int AS projects,
            (SELECT count(*)::int FROM freelance_stages s JOIN freelance_projects p ON p.id = s.project_id WHERE p.client_id = $1) AS stages,
            (SELECT count(*)::int FROM freelance_obligations o JOIN freelance_projects p ON p.id = o.project_id WHERE p.client_id = $1) AS obligations,
            (SELECT count(*)::int FROM freelance_receipts r JOIN freelance_projects p ON p.id = r.project_id WHERE p.client_id = $1) AS receipts
       FROM freelance_projects WHERE client_id = $1`,
    [id],
  );
  const income = await q.query<{ wallet_id: number; wallet_name: string; currency: string; amount: string; count: number }>(
    `SELECT w.id AS wallet_id, w.name AS wallet_name, w.currency, sum(i.amount)::numeric(20,2)::text AS amount, count(*)::int AS count
       FROM freelance_receipts r
       JOIN freelance_projects p ON p.id = r.project_id
       JOIN income_transactions i ON i.id = r.income_transaction_id
       JOIN wallets w ON w.id = i.wallet_id
      WHERE p.client_id = $1
      GROUP BY w.id, w.name, w.currency
      ORDER BY w.name, w.id`,
    [id],
  );
  return {
    clientId: id,
    name: c.name,
    ...rows[0]!,
    walletIncome: income.rows.map((r) => ({ walletId: r.wallet_id, walletName: r.wallet_name, currency: r.currency, amount: Money.of(r.amount).toString(), count: r.count })),
  };
}

/**
 * Deletes the client and everything under it, in one transaction: collections (and the income records of wallet
 * collections — the wallets go down by those amounts, as a reversal does), history, obligations, stages,
 * projects, then the client. The client and its projects are locked first, so a collection or edit running at
 * the same time either finishes before (and is deleted too) or fails after. Returns what was removed.
 */
export function deleteClient(db: Database, id: number): Promise<FreelanceClientDeletion> {
  return db.transaction(async (tx) => {
    if (!(await repo.getClient(tx, id, true))) throw notFound('العميل');
    const projects = (await tx.query<{ id: number }>('SELECT id FROM freelance_projects WHERE client_id = $1 ORDER BY id FOR UPDATE', [id])).rows.map((r) => r.id);
    const removed = await clientDeletion(tx, id);
    if (projects.length > 0) {
      const receipts = await tx.query<{ income_transaction_id: number | null }>(
        'DELETE FROM freelance_receipts WHERE project_id = ANY($1::int[]) RETURNING income_transaction_id',
        [projects],
      );
      const incomeIds = receipts.rows.map((r) => r.income_transaction_id).filter((v): v is number => v !== null);
      if (incomeIds.length > 0) await tx.query('DELETE FROM income_transactions WHERE id = ANY($1::int[])', [incomeIds]);
      await tx.query('DELETE FROM freelance_events WHERE project_id = ANY($1::int[])', [projects]);
      await tx.query('DELETE FROM freelance_obligations WHERE project_id = ANY($1::int[])', [projects]);
      await tx.query('DELETE FROM freelance_stages WHERE project_id = ANY($1::int[])', [projects]);
      await tx.query('DELETE FROM freelance_projects WHERE id = ANY($1::int[])', [projects]);
    }
    await tx.query('DELETE FROM freelance_clients WHERE id = $1', [id]);
    return removed;
  });
}

// ---------------------------------------------------------------- projects

export async function listProjects(q: Queryable, today: IsoDate): Promise<FreelanceProjectSummary[]> {
  const b = await loadBook(q, today);
  return b.projects.map((p) => projectSummary(b, p, today));
}

export async function getProject(q: Queryable, id: number, today: IsoDate): Promise<FreelanceProjectDetail> {
  const p = await repo.getProject(q, id);
  if (!p) throw notFound('المشروع');
  const b = await loadBook(q, today, p.clientId);
  const row = b.projects.find((x) => x.id === id)!;
  const events = await repo.eventsOf(q, id, 200);
  return {
    ...projectSummary(b, row, today),
    stagesList: b.stages
      .filter((s) => s.projectId === id)
      .map((s) => ({ ...s, status: s.status as FreelanceStageStatus, obligationIds: b.obligations.filter((o) => o.stageId === s.id).map((o) => o.id) })),
    obligations: b.obligations.filter((o) => o.projectId === id).map((o) => obligationView(b, o)),
    receipts: b.receipts
      .filter((r) => r.projectId === id)
      .map(receiptView)
      .reverse(),
    events: events.map(eventView),
  };
}

async function requireActiveClient(q: Queryable, clientId: number) {
  const c = await repo.getClient(q, clientId);
  if (!c) throw new FinancialRuleError('INVALID_REFERENCE', 'العميل غير موجود', { field: 'clientId' });
  if (c.archivedAt) throw new FinancialRuleError('INVALID_STATE', `العميل «${c.name}» مؤرشف — استعده أولاً`, { field: 'clientId' });
}

const projectValues = (i: FreelanceProjectInput) => ({
  clientId: i.clientId,
  name: i.name,
  description: i.description,
  serviceType: i.serviceType,
  agreedAmount: i.agreedAmount,
  currency: i.currency,
  status: i.status,
  priority: i.priority,
  startDate: i.startDate,
  deadline: i.deadline,
  notes: i.notes,
});

export function createProject(db: Database, input: FreelanceProjectInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    await requireActiveClient(tx, input.clientId);
    await checkTags(tx, input.tagIds);
    const id = await repo.insertProject(tx, projectValues(input));
    await repo.setTags(tx, 'project', id, input.tagIds);
    for (const [i, name] of (input.stages ?? []).entries()) await repo.insertStage(tx, { projectId: id, name, position: i + 1 });
    await repo.insertEvent(tx, id, 'created', { name: input.name, agreedAmount: input.agreedAmount, status: input.status, stages: input.stages?.length ?? 0 });
    return getProject(tx, id, today);
  });
}

async function lockProject(q: Queryable, id: number): Promise<repo.ProjectRow> {
  const p = await repo.getProject(q, id, true);
  if (!p) throw notFound('المشروع');
  return p;
}

const lockOpenProject = async (q: Queryable, id: number) => {
  const p = await lockProject(q, id);
  if (p.archivedAt) throw new FinancialRuleError('INVALID_STATE', 'المشروع مؤرشف — استعده أولاً');
  return p;
};

export function updateProject(db: Database, id: number, input: FreelanceProjectInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const before = await lockOpenProject(tx, id);
    if (input.clientId !== before.clientId) await requireActiveClient(tx, input.clientId);
    await checkTags(tx, input.tagIds);
    const values = projectValues(input);
    await repo.updateProject(tx, id, values);
    await repo.setTags(tx, 'project', id, input.tagIds);
    const was = before as unknown as Record<string, unknown>;
    const changed = (Object.keys(values) as (keyof typeof values)[]).filter((f) =>
      f === 'status' ? false : f === 'agreedAmount' ? !Money.of(before.agreedAmount).eq(values.agreedAmount) : String(values[f] ?? '') !== String(was[f] ?? ''),
    );
    if (changed.length) await repo.insertEvent(tx, id, 'edited', { fields: changed, ...(changed.includes('agreedAmount') ? { agreedFrom: before.agreedAmount, agreedTo: input.agreedAmount } : {}) });
    if (before.status !== input.status) await repo.insertEvent(tx, id, 'status_changed', { from: before.status, to: input.status, fromLabel: FREELANCE_PROJECT_STATUS_LABELS[before.status as FreelanceProjectStatus], toLabel: FREELANCE_PROJECT_STATUS_LABELS[input.status] });
    return getProject(tx, id, today);
  });
}

/** Archive / restore a project: hidden from active lists; obligations, receipts and income stay untouched. */
export function setProjectArchived(db: Database, id: number, archived: boolean, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const p = await lockProject(tx, id);
    if (archived === (p.archivedAt !== null)) return getProject(tx, id, today);
    await tx.query(`UPDATE freelance_projects SET archived_at = ${archived ? 'now()' : 'NULL'} WHERE id = $1`, [id]);
    await repo.insertEvent(tx, id, archived ? 'archived' : 'restored', {});
    return getProject(tx, id, today);
  });
}

// ---------------------------------------------------------------- stages

const stageValues = (i: FreelanceStageInput, today: IsoDate) => ({
  name: i.name,
  description: i.description,
  status: i.status,
  startDate: i.startDate,
  dueDate: i.dueDate,
  // Done without a date: completed today. Otherwise the date given (kept as history).
  completedAt: i.status === 'done' ? (i.completedAt ?? today) : i.completedAt,
  notes: i.notes,
});

export function addStage(db: Database, projectId: number, input: FreelanceStageInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, projectId);
    const position = await repo.nextStagePosition(tx, projectId);
    await repo.insertStage(tx, { projectId, position, ...stageValues(input, today) });
    await repo.insertEvent(tx, projectId, 'stage_added', { name: input.name, position });
    return getProject(tx, projectId, today);
  });
}

/** Edit / rename a stage, or move it on (cancelled stages stay, with their obligations). Never moves money. */
export function updateStage(db: Database, stageId: number, input: FreelanceStageInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const s = await repo.getStage(tx, stageId);
    if (!s) throw notFound('المرحلة');
    await lockOpenProject(tx, s.projectId);
    await repo.updateStage(tx, stageId, stageValues(input, today));
    if (s.status !== input.status) {
      await repo.insertEvent(tx, s.projectId, 'stage_status', {
        stageId,
        name: input.name,
        from: s.status,
        to: input.status,
        fromLabel: FREELANCE_STAGE_STATUS_LABELS[s.status as FreelanceStageStatus],
        toLabel: FREELANCE_STAGE_STATUS_LABELS[input.status],
      });
    }
    if (s.name !== input.name || (s.description ?? '') !== (input.description ?? '') || s.dueDate !== input.dueDate || s.startDate !== input.startDate) {
      await repo.insertEvent(tx, s.projectId, 'stage_edited', { stageId, from: s.name, to: input.name });
    }
    return getProject(tx, s.projectId, today);
  });
}

export function reorderStages(db: Database, projectId: number, stageIds: readonly number[], today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, projectId);
    const current = (await repo.stagesOf(tx, [projectId])).map((s) => s.id);
    if (stageIds.length !== current.length || new Set(stageIds).size !== stageIds.length || !stageIds.every((id) => current.includes(id))) {
      throw new FinancialRuleError('INVALID_INPUT', 'رتّب كل مراحل المشروع، كل مرحلة مرة واحدة', { field: 'stageIds' });
    }
    for (const [i, id] of stageIds.entries()) await repo.updateStage(tx, id, { position: i + 1 });
    await repo.insertEvent(tx, projectId, 'stages_reordered', { order: stageIds });
    return getProject(tx, projectId, today);
  });
}

// ---------------------------------------------------------------- obligations

async function checkStage(q: Queryable, projectId: number, stageId: number | null) {
  if (stageId === null) return;
  const s = await repo.getStage(q, stageId);
  if (!s || s.projectId !== projectId) throw new FinancialRuleError('INVALID_REFERENCE', 'المرحلة ليست من هذا المشروع', { field: 'stageId' });
}

const obligationValues = (i: FreelanceObligationInput) => ({ stageId: i.stageId, description: i.description, amount: i.amount, dueDate: i.dueDate, notes: i.notes });

/** An expected payment: no wallet, no income — until it is actually collected. */
export function addObligation(db: Database, projectId: number, input: FreelanceObligationInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    await lockOpenProject(tx, projectId);
    await checkStage(tx, projectId, input.stageId);
    const id = await repo.insertObligation(tx, { projectId, ...obligationValues(input) });
    await repo.insertEvent(tx, projectId, 'obligation_added', { obligationId: id, description: input.description, amount: input.amount, dueDate: input.dueDate });
    return getProject(tx, projectId, today);
  });
}

async function lockObligation(q: Queryable, id: number) {
  const o = await repo.getObligation(q, id);
  if (!o) throw notFound('الدفعة');
  const p = await lockProject(q, o.projectId); // project first, then the obligation: one lock order everywhere
  const locked = (await repo.getObligation(q, id, true))!;
  return { o: locked, p };
}

/** Edit an obligation; its amount never goes below what is already collected (receipts are never touched). */
export function updateObligation(db: Database, id: number, input: FreelanceObligationInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const { o, p } = await lockObligation(tx, id);
    if (p.archivedAt) throw new FinancialRuleError('INVALID_STATE', 'المشروع مؤرشف — استعده أولاً');
    if (o.cancelledAt) throw new FinancialRuleError('INVALID_STATE', 'الدفعة ملغاة — أعد فتحها أولاً');
    await checkStage(tx, o.projectId, input.stageId);
    const collected = await repo.validCollected(tx, id);
    if (Money.of(input.amount).lt(collected)) {
      throw new FinancialRuleError('INVALID_INPUT', `حُصِّل من هذه الدفعة ${formatMoney(collected)} — لا يقل مبلغها عن ذلك (تراجع عن تحصيل أولاً إن كان خطأ)`, { field: 'amount' });
    }
    await repo.updateObligation(tx, id, obligationValues(input));
    await repo.insertEvent(tx, o.projectId, 'obligation_edited', {
      obligationId: id,
      description: input.description,
      ...(Money.of(o.amount).eq(input.amount) ? {} : { amountFrom: Money.of(o.amount).toString(), amountTo: Money.of(input.amount).toString() }),
      ...(o.dueDate === input.dueDate ? {} : { dueFrom: o.dueDate, dueTo: input.dueDate }),
    });
    return getProject(tx, o.projectId, today);
  });
}

/** Cancel what is no longer expected. An obligation with receipts is reduced to what was collected instead (or its receipts reversed). */
export function cancelObligation(db: Database, id: number, reason: string, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const { o } = await lockObligation(tx, id);
    if (o.cancelledAt) throw new HttpError(409, 'CONFLICT', 'الدفعة ملغاة بالفعل');
    const collected = await repo.validCollected(tx, id);
    if (Money.of(collected).isPositive()) {
      throw new FinancialRuleError('LINKED_RECORD', `حُصِّل من هذه الدفعة ${formatMoney(collected)} — خفّض مبلغها إلى المحصّل بدلاً من الإلغاء، أو تراجع عن التحصيل أولاً`);
    }
    await repo.updateObligation(tx, id, { cancelledAt: new Date(), cancelReason: reason });
    await repo.insertEvent(tx, o.projectId, 'obligation_cancelled', { obligationId: id, description: o.description, amount: Money.of(o.amount).toString(), reason });
    return getProject(tx, o.projectId, today);
  });
}

/** Re-open a cancelled obligation (the deliberate way back to receiving on it). */
export function reopenObligation(db: Database, id: number, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const { o } = await lockObligation(tx, id);
    if (!o.cancelledAt) throw new FinancialRuleError('INVALID_STATE', 'الدفعة ليست ملغاة');
    await repo.updateObligation(tx, id, { cancelledAt: null, cancelReason: null });
    await repo.insertEvent(tx, o.projectId, 'obligation_reopened', { obligationId: id, description: o.description });
    return getProject(tx, o.projectId, today);
  });
}

export async function listObligations(q: Queryable, f: FreelanceObligationsQuery, today: IsoDate): Promise<FreelanceObligation[]> {
  const b = await loadBook(q, today);
  return b.obligations
    .map((o) => obligationView(b, o))
    .filter((o) => (f.projectId === undefined || o.projectId === f.projectId) && (f.clientId === undefined || o.clientId === f.clientId))
    .filter((o) => !f.status || (f.status === 'open' ? o.status !== 'paid' && o.status !== 'cancelled' : o.status === f.status));
}

export async function getObligation(q: Queryable, id: number, today: IsoDate): Promise<FreelanceObligationDetail> {
  const row = await repo.getObligation(q, id);
  if (!row) throw notFound('الدفعة');
  const p = (await repo.getProject(q, row.projectId))!;
  const b = await loadBook(q, today, p.clientId);
  return {
    ...obligationView(b, b.obligations.find((o) => o.id === id)!),
    receipts: b.receipts
      .filter((r) => r.obligationId === id)
      .map(receiptView)
      .reverse(),
  };
}

// ---------------------------------------------------------------- receipts

/**
 * Record one actual collection on a project (of an obligation, or an advance
 * without one), by the method chosen for it. One transaction: the project
 * (and obligation) locked, the remaining amount checked, the wallet's income
 * created through the income service (wallet method), the receipt linked to
 * it. Any failure rolls all of it back.
 */
export function recordReceipt(db: Database, projectId: number, input: FreelanceReceiptInput, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const p = await lockOpenProject(tx, projectId);
    if (input.requestId) {
      const first = await repo.receiptByRequest(tx, input.requestId);
      if (first) {
        if (first.projectId !== projectId) throw new FinancialRuleError('INVALID_INPUT', 'قيمة غير صالحة', { field: 'requestId' });
        return getProject(tx, projectId, today);
      }
    }
    if (input.date > today) throw new FinancialRuleError('INVALID_INPUT', 'التحصيل يُسجَّل بعد استلامه فعلاً — التاريخ لا يكون في المستقبل', { field: 'date' });
    let label = `دفعة مقدمة — ${p.name}`;
    if (input.obligationId !== null) {
      const o = await repo.getObligation(tx, input.obligationId, true);
      if (!o || o.projectId !== projectId) throw new FinancialRuleError('INVALID_REFERENCE', 'الدفعة ليست من هذا المشروع', { field: 'obligationId' });
      if (o.cancelledAt) throw new FinancialRuleError('INVALID_STATE', 'الدفعة ملغاة — أعد فتحها أولاً لتسجيل تحصيل عليها', { field: 'obligationId' });
      const remaining = Money.of(o.amount).minus(await repo.validCollected(tx, o.id));
      if (!remaining.isPositive()) throw new FinancialRuleError('DUPLICATE', 'هذه الدفعة محصّلة بالكامل', { field: 'amount' });
      if (Money.of(input.amount).gt(remaining)) {
        throw new FinancialRuleError('INVALID_INPUT', `المبلغ أكبر من المتبقي على الدفعة (${formatMoney(remaining)}) — لا يُسجَّل تحصيل زائد`, { field: 'amount' });
      }
      label = `${o.description} — ${p.name}`;
    }
    let incomeTransactionId: number | null = null;
    if (input.method === 'wallet') {
      await requireWallet(tx, input.walletId!, input.date);
      await requireIncomeSource(tx, input.incomeSourceId!);
      const income = await createIncome(db, {
        date: input.date,
        amount: input.amount,
        walletId: input.walletId!,
        incomeSourceId: input.incomeSourceId!,
        description: `تحصيل فريلانس: ${label}`.slice(0, 200),
        notes: input.notes,
      });
      incomeTransactionId = income.id;
    }
    const id = await repo.insertReceipt(tx, {
      projectId,
      obligationId: input.obligationId,
      amount: input.amount,
      date: input.date,
      method: input.method,
      walletId: input.method === 'wallet' ? input.walletId : null,
      incomeSourceId: input.method === 'wallet' ? input.incomeSourceId : null,
      incomeTransactionId,
      notes: input.notes,
      requestId: input.requestId ?? null,
    });
    await repo.insertEvent(tx, projectId, 'receipt_recorded', {
      receiptId: id,
      obligationId: input.obligationId,
      amount: Money.of(input.amount).toString(),
      date: input.date,
      method: input.method,
      walletId: input.method === 'wallet' ? input.walletId : null,
    });
    return getProject(tx, projectId, today);
  });
}

/** Reverse a receipt: it stays (reason, time); a wallet receipt's income is removed — the wallet gives the money back once. */
export function reverseReceipt(db: Database, receiptId: number, reason: string, today: IsoDate): Promise<FreelanceProjectDetail> {
  return db.transaction(async (tx) => {
    const first = await repo.getReceipt(tx, receiptId);
    if (!first) throw notFound('التحصيل');
    await lockProject(tx, first.projectId);
    const r = (await repo.getReceipt(tx, receiptId, true))!;
    if (r.reversedAt) throw new HttpError(409, 'CONFLICT', 'تم التراجع عن هذا التحصيل من قبل');
    const incomeId = r.incomeTransactionId;
    await repo.markReceiptReversed(tx, receiptId, reason, incomeId);
    if (incomeId !== null) await tx.query('DELETE FROM income_transactions WHERE id = $1', [incomeId]);
    await repo.insertEvent(tx, r.projectId, 'receipt_reversed', {
      receiptId,
      obligationId: r.obligationId,
      amount: Money.of(r.amount).toString(),
      date: r.date,
      method: r.method,
      walletName: r.walletName,
      reason,
    });
    return getProject(tx, r.projectId, today);
  });
}

// ---------------------------------------------------------------- overview

export async function getOverview(q: Queryable, today: IsoDate): Promise<FreelanceOverview> {
  const b = await loadBook(q, today);
  const projects = b.projects.map((p) => projectSummary(b, p, today));
  const live = projects.filter((p) => !p.archivedAt);
  const obligations = b.obligations.map((o) => obligationView(b, o)).filter((o) => live.some((p) => p.id === o.projectId));
  const months: string[] = [];
  for (let i = 11; i >= 0; i--) months.push(addMonths(`${today.slice(0, 7)}-01` as IsoDate, -i).slice(0, 7));
  const monthly = months.map((m) => {
    const valid = b.receipts.filter((r) => !r.reversedAt && r.date.startsWith(m));
    const toWallet = Money.sum(valid.filter((r) => r.method === 'wallet').map((r) => r.amount));
    const all = Money.sum(valid.map((r) => r.amount));
    return { month: m, collected: all.toString(), toWallet: toWallet.toString(), offWallet: all.minus(toWallet).toString() };
  });
  const horizon = addMonths(today, 1);
  const sorted = (list: FreelanceObligation[]) => list.sort((a, c) => (a.dueDate < c.dueDate ? -1 : a.dueDate > c.dueDate ? 1 : a.id - c.id));
  return {
    kpis: {
      ...moneySummary(projects),
      activeProjects: live.filter((p) => p.status === 'active').length,
      overdueCount: obligations.filter((o) => o.status === 'overdue').length,
      unscheduled: Money.sum(live.filter((p) => AGREED.includes(p.status)).map((p) => p.figures.unscheduled)).toString(),
    },
    monthly,
    overdue: sorted(obligations.filter((o) => o.status === 'overdue')),
    upcoming: sorted(obligations.filter((o) => ['scheduled', 'due', 'partially_paid'].includes(o.status) && o.dueDate <= horizon)).slice(0, 10),
    deadlines: live
      .filter((p) => !['completed', 'cancelled'].includes(p.status) && p.daysToDeadline !== null && p.daysToDeadline <= FREELANCE_DEADLINE_SOON_DAYS)
      .sort((a, c) => a.daysToDeadline! - c.daysToDeadline!),
    recent: (await repo.eventsOf(q, null, 15)).map(eventView),
  };
}
