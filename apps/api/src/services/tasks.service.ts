/**
 * Calendar tasks («المهام», packages/shared/src/tasks.ts has the rules). Every query runs in the request's own
 * row-level-security scope (calendar_tasks.tenant_isolation): a task id of another account is simply not found,
 * and a link may only point to a record the account can see. Dates and times are the application timezone's.
 *
 * Recurring tasks are one row per occurrence: completing or cancelling the current one creates the next (once —
 * uq_calendar_tasks_occurrence), from the series' first date; reopening it removes that next occurrence again while
 * it is untouched.
 */
import {
  type CalendarTask,
  type IsoDate,
  type TaskCreate,
  type TaskLinkType,
  type TaskListResponse,
  type TaskState,
  type TaskStatus,
  type TaskUpdate,
  type TaskView,
  FinancialRuleError,
  addDays,
  daysBetween,
  isOpenTask,
  nextTaskOccurrence,
  taskLinkUrl,
  taskStateOf,
  upcomingTaskOccurrences,
} from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { HttpError, NotFoundError } from '../lib/errors';

const NOT_FOUND = 'المهمة غير موجودة';

interface Row {
  id: number;
  title: string;
  description: string | null;
  date: string;
  time: string | null;
  deadline: string | null;
  category: CalendarTask['category'];
  priority: CalendarTask['priority'];
  status: TaskStatus;
  recurrence: CalendarTask['recurrence'];
  recurrence_until: string | null;
  series_id: number | null;
  series_start: string;
  link_type: TaskLinkType | null;
  link_id: number | null;
  link_name: string | null;
  remind: boolean;
  completed_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/** The linked record's current name, read under the account's own row-level security (a deleted one is null). */
const LINK_NAME = `CASE t.link_type
    WHEN 'association' THEN (SELECT name FROM associations WHERE id = t.link_id)
    WHEN 'debt' THEN (SELECT lender_name FROM debts WHERE id = t.link_id)
    WHEN 'card' THEN (SELECT name FROM credit_cards WHERE id = t.link_id)
    WHEN 'certificate' THEN (SELECT certificate_number FROM bank_certificates WHERE id = t.link_id)
    WHEN 'asset' THEN (SELECT name FROM assets WHERE id = t.link_id)
  END`;
const SELECT = `SELECT t.id, t.title, t.description, t.date::text AS date, to_char(t.time, 'HH24:MI') AS time, t.deadline::text AS deadline,
       t.category, t.priority, t.status, t.recurrence, t.recurrence_until::text AS recurrence_until, t.series_id,
       t.series_start::text AS series_start, t.link_type, t.link_id, ${LINK_NAME} AS link_name, t.remind,
       t.completed_at, t.cancelled_at, t.created_at, t.updated_at
  FROM calendar_tasks t`;
const ORDER = 'ORDER BY t.date, t.time NULLS LAST, t.id';

function toTask(r: Row, today: IsoDate, now: string): CalendarTask {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    date: r.date,
    time: r.time,
    deadline: r.deadline,
    category: r.category,
    priority: r.priority,
    status: r.status,
    state: taskStateOf({ status: r.status, date: r.date, time: r.time, deadline: r.deadline }, today, now),
    recurrence: r.recurrence,
    recurrenceUntil: r.recurrence_until,
    seriesId: r.series_id ?? r.id,
    link: r.link_type && r.link_id ? { type: r.link_type, id: r.link_id, name: r.link_name, url: taskLinkUrl(r.link_type, r.link_id) } : null,
    remind: r.remind,
    completedAt: r.completed_at?.toISOString() ?? null,
    cancelledAt: r.cancelled_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

async function row(q: Queryable, id: number, lock = false): Promise<Row> {
  const { rows } = await q.query<Row>(`${SELECT} WHERE t.id = $1${lock ? ' FOR UPDATE OF t' : ''}`, [id]);
  if (!rows[0]) throw new NotFoundError(NOT_FOUND);
  return rows[0];
}

export async function getTask(q: Queryable, id: number, today: IsoDate, now: string): Promise<CalendarTask> {
  return toTask(await row(q, id), today, now);
}

const COMPLETED_SHOWN = 200;
const OPEN_SHOWN = 1000;

/** Upcoming (open, not overdue), overdue, completed (newest first) or all — with the three counts for the tabs. */
export async function listTasks(q: Queryable, view: TaskView, today: IsoDate, now: string): Promise<TaskListResponse> {
  const [{ rows: open }, { rows: done }, { rows: counted }] = await Promise.all([
    q.query<Row>(`${SELECT} WHERE t.status IN ('not_started', 'in_progress') ${ORDER} LIMIT ${OPEN_SHOWN}`),
    view === 'completed' || view === 'all'
      ? q.query<Row>(`${SELECT} WHERE t.status ${view === 'all' ? "IN ('completed', 'cancelled')" : "= 'completed'"} ORDER BY coalesce(t.completed_at, t.cancelled_at) DESC, t.id DESC LIMIT ${COMPLETED_SHOWN}`)
      : Promise.resolve({ rows: [] as Row[] }),
    q.query<{ n: number }>("SELECT count(*)::int AS n FROM calendar_tasks WHERE status = 'completed'"),
  ]);
  const openTasks = open.map((r) => toTask(r, today, now));
  const overdue = openTasks.filter((x) => x.state === 'overdue');
  const upcoming = openTasks.filter((x) => x.state !== 'overdue');
  const tasks = view === 'upcoming' ? upcoming : view === 'overdue' ? overdue : view === 'completed' ? done.map((r) => toTask(r, today, now)) : [...openTasks, ...done.map((r) => toTask(r, today, now))];
  return { tasks, counts: { upcoming: upcoming.length, overdue: overdue.length, completed: counted[0]!.n } };
}

const LINK_TABLES: Record<TaskLinkType, { table: string; name: string }> = {
  association: { table: 'associations', name: 'name' },
  debt: { table: 'debts', name: 'lender_name' },
  card: { table: 'credit_cards', name: 'name' },
  certificate: { table: 'bank_certificates', name: 'certificate_number' },
  asset: { table: 'assets', name: 'name' },
};

/** The account's records a task may point to, of one kind (for the form's picker). */
export async function linkOptions(q: Queryable, type: TaskLinkType): Promise<{ id: number; name: string }[]> {
  const { table, name } = LINK_TABLES[type];
  const { rows } = await q.query<{ id: number; name: string }>(`SELECT id, ${name} AS name FROM ${table} ORDER BY ${name}, id LIMIT 500`);
  return rows;
}

/** A link must point to a record of this account (row-level security hides everyone else's). */
async function assertLink(q: Queryable, link: { type: TaskLinkType; id: number } | null): Promise<void> {
  if (!link) return;
  const { rows } = await q.query(`SELECT 1 FROM ${LINK_TABLES[link.type].table} WHERE id = $1`, [link.id]);
  if (!rows[0]) throw new FinancialRuleError('INVALID_INPUT', 'السجل المرتبط بالمهمة غير موجود', { field: 'link' });
}

export async function createTask(db: Database, input: TaskCreate, today: IsoDate, now: string): Promise<CalendarTask> {
  return db.transaction(async (tx) => {
    await assertLink(tx, input.link);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO calendar_tasks (title, description, date, time, deadline, category, priority, status, recurrence, recurrence_until, series_start, link_type, link_id, remind)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $3, $11, $12, $13) RETURNING id`,
      [input.title, input.description, input.date, input.time, input.deadline, input.category, input.priority, input.status, input.recurrence, input.recurrenceUntil, input.link?.type ?? null, input.link?.id ?? null, input.remind],
    );
    const id = rows[0]!.id;
    // A recurring task is the first occurrence of its own series.
    if (input.recurrence !== 'none') await tx.query('UPDATE calendar_tasks SET series_id = id WHERE id = $1', [id]);
    return getTask(tx, id, today, now);
  });
}

export async function updateTask(db: Database, id: number, patch: TaskUpdate, today: IsoDate, now: string): Promise<CalendarTask> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (!isOpenTask(r.status)) throw new FinancialRuleError('INVALID_STATE', 'المهمة مكتملة أو ملغاة؛ أعد فتحها أولاً لتعديلها');
    const date = patch.date ?? r.date;
    const deadline = patch.deadline !== undefined ? patch.deadline : r.deadline;
    const recurrence = patch.recurrence ?? r.recurrence;
    const until = recurrence === 'none' ? null : patch.recurrenceUntil !== undefined ? patch.recurrenceUntil : r.recurrence_until;
    // The checks the schema makes on one request, against what is stored.
    if (deadline && deadline < date) throw new FinancialRuleError('INVALID_INPUT', 'الموعد النهائي لا يسبق تاريخ المهمة', { field: 'deadline' });
    if (until && until < date) throw new FinancialRuleError('INVALID_INPUT', 'نهاية التكرار لا تسبق تاريخ المهمة', { field: 'recurrenceUntil' });
    if (patch.link !== undefined) await assertLink(tx, patch.link);
    // Turning repetition on makes this occurrence the start of a series; a new date before the series start moves it.
    const seriesId = recurrence === 'none' ? r.series_id : (r.series_id ?? r.id);
    const seriesStart = recurrence !== r.recurrence || date < r.series_start ? date : r.series_start;
    const link = patch.link !== undefined ? patch.link : r.link_type && r.link_id ? { type: r.link_type, id: r.link_id } : null;
    await tx.query(
      `UPDATE calendar_tasks SET title = $2, description = $3, date = $4, time = $5, deadline = $6, category = $7, priority = $8, status = $9,
              recurrence = $10, recurrence_until = $11, series_id = $12, series_start = $13, link_type = $14, link_id = $15, remind = $16
        WHERE id = $1`,
      [
        id,
        patch.title ?? r.title,
        patch.description !== undefined ? patch.description : r.description,
        date,
        patch.time !== undefined ? patch.time : r.time,
        deadline,
        patch.category ?? r.category,
        patch.priority ?? r.priority,
        patch.status ?? r.status,
        recurrence,
        until,
        seriesId,
        seriesStart,
        link?.type ?? null,
        link?.id ?? null,
        patch.remind ?? r.remind,
      ],
    );
    return getTask(tx, id, today, now);
  });
}

/** The next occurrence of a recurring task, created once (a retry or a second request finds it already there). */
async function rollForward(q: Queryable, r: Row, today: IsoDate): Promise<void> {
  const next = nextTaskOccurrence({ recurrence: r.recurrence, recurrenceUntil: r.recurrence_until, seriesStart: r.series_start }, r.date, today);
  if (!next) return;
  // The deadline keeps its distance from the date.
  const deadline = r.deadline ? addDays(next, daysBetween(r.date, r.deadline)) : null;
  await q.query(
    `INSERT INTO calendar_tasks (title, description, date, time, deadline, category, priority, recurrence, recurrence_until, series_id, series_start, link_type, link_id, remind)
     SELECT title, description, $2, time, $3, category, priority, recurrence, recurrence_until, coalesce(series_id, id), series_start, link_type, link_id, remind
       FROM calendar_tasks WHERE id = $1
     ON CONFLICT (user_id, series_id, date) WHERE series_id IS NOT NULL DO NOTHING`,
    [r.id, next, deadline],
  );
}

/** Complete or cancel: the task keeps its history; a recurring one gets its next occurrence. */
export async function closeTask(db: Database, id: number, to: 'completed' | 'cancelled', today: IsoDate, now: string): Promise<CalendarTask> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (r.status === to) return toTask(r, today, now);
    if (!isOpenTask(r.status)) throw new HttpError(409, 'CONFLICT', to === 'completed' ? 'المهمة ملغاة؛ أعد فتحها أولاً' : 'المهمة مكتملة؛ أعد فتحها أولاً');
    await tx.query(
      `UPDATE calendar_tasks SET status = $2, completed_at = CASE WHEN $2 = 'completed' THEN now() END, cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() END WHERE id = $1`,
      [id, to],
    );
    if (r.recurrence !== 'none') await rollForward(tx, r, today);
    return getTask(tx, id, today, now);
  });
}

/**
 * Reopen a completed or cancelled task. For a recurring one, the next occurrence it created is removed again while
 * it is untouched (not started, never edited); once worked on, the series already moved on and reopening is refused.
 */
export async function reopenTask(db: Database, id: number, today: IsoDate, now: string): Promise<CalendarTask> {
  return db.transaction(async (tx) => {
    const r = await row(tx, id, true);
    if (isOpenTask(r.status)) return toTask(r, today, now);
    if (r.recurrence !== 'none') {
      const { rows: later } = await tx.query<{ id: number; status: TaskStatus; untouched: boolean }>(
        `SELECT id, status, updated_at = created_at AS untouched FROM calendar_tasks
          WHERE series_id = $1 AND date > $2 ORDER BY date FOR UPDATE`,
        [r.series_id ?? r.id, r.date],
      );
      if (later.some((x) => x.status !== 'not_started' || !x.untouched) || later.length > 1) {
        throw new FinancialRuleError('INVALID_STATE', 'بدأ العمل على الموعد التالي لهذه المهمة المتكررة؛ لا يمكن إعادة فتح هذا الموعد');
      }
      if (later[0]) await tx.query('DELETE FROM calendar_tasks WHERE id = $1', [later[0].id]);
    }
    await tx.query("UPDATE calendar_tasks SET status = 'not_started', completed_at = NULL, cancelled_at = NULL WHERE id = $1", [id]);
    return getTask(tx, id, today, now);
  });
}

/** Delete one task (one occurrence of a recurring series: the series ends there; its history stays). */
export async function deleteTask(db: Database, id: number): Promise<void> {
  const { rows } = await db.query('DELETE FROM calendar_tasks WHERE id = $1 RETURNING id', [id]);
  if (!rows[0]) throw new NotFoundError(NOT_FOUND);
}

// ---------------------------------------------------------------- the calendar

/** What the calendar shows for a task's state. */
const CALENDAR_STATUS: Record<TaskState, 'done' | 'skipped' | 'overdue' | 'today' | 'soon' | 'scheduled'> = {
  completed: 'done',
  cancelled: 'skipped',
  overdue: 'overdue',
  today: 'today',
  soon: 'soon',
  scheduled: 'scheduled',
};

export interface TaskCalendarItem {
  record: number;
  date: IsoDate;
  name: string;
  url: string;
  status: (typeof CALENDAR_STATUS)[TaskState];
}

/** Tasks dated in [from, to], and the coming occurrences of open recurring tasks (from today on) in it. */
export async function taskCalendarItems(q: Queryable, from: IsoDate, to: IsoDate, today: IsoDate, now: string): Promise<TaskCalendarItem[]> {
  const { rows } = await q.query<Row>(
    `${SELECT} WHERE (t.date BETWEEN $1 AND $2) OR (t.recurrence <> 'none' AND t.status IN ('not_started', 'in_progress') AND t.date <= $2) ${ORDER}`,
    [from, to],
  );
  const out: TaskCalendarItem[] = [];
  for (const r of rows) {
    const task = toTask(r, today, now);
    const url = `/calendar?task=${r.id}`;
    if (r.date >= from && r.date <= to) out.push({ record: r.id, date: r.date, name: r.title, url, status: CALENDAR_STATUS[task.state] });
    if (isOpenTask(r.status) && r.recurrence !== 'none') {
      const start = from > today ? from : today;
      for (const d of upcomingTaskOccurrences({ recurrence: r.recurrence, recurrenceUntil: r.recurrence_until, seriesStart: r.series_start, date: r.date }, start, to)) {
        out.push({ record: r.id, date: d, name: r.title, url, status: d === today ? 'today' : CALENDAR_STATUS[taskStateOf({ status: 'not_started', date: d, time: null, deadline: null }, today, now)] });
      }
    }
  }
  return out;
}
