/**
 * Calendar tasks (migration 0127): create, edit, complete, cancel, reopen and delete; upcoming / overdue / completed
 * lists; recurring tasks (daily, weekly, monthly — month ends kept, missed runs never piling up, the next occurrence
 * created once); dates and times in Egypt's timezone; the calendar showing tasks (and coming occurrences) as events
 * without money; reminders through the notifications; links to the account's own records; and isolation between
 * accounts (row-level security).
 */
import { addDays, nextTaskOccurrence, taskStateOf, today, upcomingTaskOccurrences } from '@pfm/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { generateReminders } from '../src/services/reminders.service';
import { type TestContext, createTestContext, createWallet, testPhone } from './helpers';

let ctx: TestContext | null = null;
afterEach(async () => {
  await ctx?.close();
  ctx = null;
});
const open = async () => (ctx = await createTestContext());
const T = () => today();
const create = async (body: Record<string, unknown>) => {
  const res = await ctx!.post('/api/tasks', { title: 'اتصل بالمحاسب', date: T(), ...body });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.data;
};
const list = async (view: string) => (await ctx!.get(`/api/tasks?view=${view}`)).body.data;

describe('rules (no database)', () => {
  it('overdue by the deadline, else the date — on the day itself once its time has passed (Cairo wall clock)', () => {
    const base = { status: 'not_started' as const, date: '2026-12-05', time: null, deadline: null };
    expect(taskStateOf(base, '2026-12-05', '09:00')).toBe('today');
    expect(taskStateOf({ ...base, time: '14:30' }, '2026-12-05', '14:29')).toBe('today');
    expect(taskStateOf({ ...base, time: '14:30' }, '2026-12-05', '14:31')).toBe('overdue');
    expect(taskStateOf(base, '2026-12-06', '00:00')).toBe('overdue');
    // A deadline ahead keeps a past-dated task open (not overdue), and the time no longer matters.
    expect(taskStateOf({ ...base, time: '08:00', deadline: '2026-12-08' }, '2026-12-07', '23:00')).toBe('today');
    expect(taskStateOf({ ...base, deadline: '2026-12-08' }, '2026-12-09', '00:00')).toBe('overdue');
    expect(taskStateOf({ ...base, date: '2026-12-09' }, '2026-12-05', '10:00')).toBe('soon');
    expect(taskStateOf({ ...base, date: '2026-12-20' }, '2026-12-05', '10:00')).toBe('scheduled');
    expect(taskStateOf({ ...base, status: 'completed' }, '2026-12-09', '10:00')).toBe('completed');
    expect(taskStateOf({ ...base, status: 'cancelled' }, '2026-12-09', '10:00')).toBe('cancelled');
  });

  it('“today” is Cairo’s date: 22:30 UTC on 4 December is already 5 December in Egypt', () => {
    expect(today(new Date('2026-12-04T22:30:00Z'))).toBe('2026-12-05');
    expect(today(new Date('2026-12-04T21:59:00Z'))).toBe('2026-12-04');
  });

  it('the next occurrence: from the series start (month ends kept), never before today, never past the end', () => {
    const monthly = { recurrence: 'monthly' as const, recurrenceUntil: null, seriesStart: '2026-01-31' };
    expect(nextTaskOccurrence(monthly, '2026-01-31', '2026-01-31')).toBe('2026-02-28');
    expect(nextTaskOccurrence(monthly, '2026-02-28', '2026-02-28')).toBe('2026-03-31');
    // A daily task missed for a week: the next one is today, not the day after the missed one.
    expect(nextTaskOccurrence({ recurrence: 'daily', recurrenceUntil: null, seriesStart: '2026-11-01' }, '2026-11-28', '2026-12-05')).toBe('2026-12-05');
    // Completed ahead of time: the one after it.
    expect(nextTaskOccurrence({ recurrence: 'weekly', recurrenceUntil: null, seriesStart: '2026-12-01' }, '2026-12-08', '2026-12-05')).toBe('2026-12-15');
    expect(nextTaskOccurrence({ recurrence: 'weekly', recurrenceUntil: '2026-12-10', seriesStart: '2026-12-01' }, '2026-12-08', '2026-12-05')).toBeNull();
    expect(nextTaskOccurrence({ recurrence: 'none', recurrenceUntil: null, seriesStart: '2026-12-01' }, '2026-12-01', '2026-12-01')).toBeNull();
    expect(upcomingTaskOccurrences({ recurrence: 'weekly', recurrenceUntil: null, seriesStart: '2026-12-01', date: '2026-12-01' }, '2026-12-01', '2026-12-31')).toEqual(['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  });
});

describe('create, edit, delete', () => {
  it('a task with every field; defaults for the rest; validation of dates, time and title', async () => {
    await open();
    const t = await create({ description: 'بخصوص الضرائب', time: '10:30', deadline: addDays(T(), 2), category: 'call', priority: 'high' });
    expect(t).toMatchObject({ title: 'اتصل بالمحاسب', description: 'بخصوص الضرائب', date: T(), time: '10:30', deadline: addDays(T(), 2), category: 'call', priority: 'high', status: 'not_started', recurrence: 'none', link: null, remind: true });
    expect(t.seriesId).toBe(t.id);
    const plain = await create({ title: 'شراء هدية', date: addDays(T(), 10) });
    expect(plain).toMatchObject({ category: 'other', priority: 'medium', time: null, deadline: null, state: 'scheduled' });

    for (const bad of [{ deadline: addDays(T(), -1) }, { time: '25:00' }, { time: '9:5' }, { title: '   ' }, { date: '2026-02-30' }, { recurrenceUntil: addDays(T(), 5) }, { category: 'party' }, { priority: 'urgent' }]) {
      expect((await ctx!.post('/api/tasks', { title: 'x', date: T(), ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it('edit any field; a completed task must be reopened before editing; delete', async () => {
    await open();
    const t = await create({});
    const edited = await ctx!.patch(`/api/tasks/${t.id}`, { title: 'اجتماع الفريق', category: 'meeting', time: '18:00', date: addDays(T(), 1), status: 'in_progress' });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data).toMatchObject({ title: 'اجتماع الفريق', category: 'meeting', time: '18:00', date: addDays(T(), 1), status: 'in_progress' });
    // A deadline before the stored date is refused even when only the deadline is sent.
    expect((await ctx!.patch(`/api/tasks/${t.id}`, { deadline: T() })).status).toBe(422);
    await ctx!.post(`/api/tasks/${t.id}/complete`, {});
    expect((await ctx!.patch(`/api/tasks/${t.id}`, { title: 'x' })).status).toBe(422);
    expect((await ctx!.del(`/api/tasks/${t.id}`)).status).toBe(204);
    expect((await ctx!.get(`/api/tasks/${t.id}`)).status).toBe(404);
    expect((await ctx!.del(`/api/tasks/${t.id}`)).status).toBe(404);
  });
});

describe('status and lists', () => {
  it('upcoming, overdue and completed lists with their counts; complete, cancel, reopen', async () => {
    await open();
    const late = await create({ title: 'متابعة العميل', date: addDays(T(), -3) });
    const soon = await create({ title: 'دفع الإيجار', date: addDays(T(), 2), category: 'payment' });
    const cancelled = await create({ title: 'موعد طبيب', date: addDays(T(), 4) });
    expect(late.state).toBe('overdue');

    let up = await list('upcoming');
    expect(up.tasks.map((x: { title: string }) => x.title)).toEqual(['دفع الإيجار', 'موعد طبيب']);
    expect(up.counts).toEqual({ upcoming: 2, overdue: 1, completed: 0 });
    expect((await list('overdue')).tasks.map((x: { id: number }) => x.id)).toEqual([late.id]);

    const done = (await ctx!.post(`/api/tasks/${late.id}/complete`, {})).body.data;
    expect(done).toMatchObject({ status: 'completed', state: 'completed' });
    expect(done.completedAt).toEqual(expect.any(String));
    // Completing twice changes nothing.
    expect((await ctx!.post(`/api/tasks/${late.id}/complete`, {})).body.data.completedAt).toBe(done.completedAt);
    expect((await ctx!.post(`/api/tasks/${cancelled.id}/cancel`, {})).body.data).toMatchObject({ status: 'cancelled', state: 'cancelled' });
    // A cancelled task can't be completed without reopening it.
    expect((await ctx!.post(`/api/tasks/${cancelled.id}/complete`, {})).status).toBe(409);

    up = await list('upcoming');
    expect(up.counts).toEqual({ upcoming: 1, overdue: 0, completed: 1 });
    expect((await list('completed')).tasks.map((x: { id: number }) => x.id)).toEqual([late.id]);
    expect((await list('all')).tasks).toHaveLength(3);

    const reopened = (await ctx!.post(`/api/tasks/${late.id}/reopen`, {})).body.data;
    expect(reopened).toMatchObject({ status: 'not_started', state: 'overdue', completedAt: null });
    expect(soon.id).toBeGreaterThan(0);
  });
});

describe('recurring tasks', () => {
  it('completing the current occurrence creates the next one once (retries and concurrent requests included); reopening removes it again', async () => {
    await open();
    const t = await create({ title: 'مراجعة المصروفات', date: T(), recurrence: 'weekly', time: '20:00', deadline: addDays(T(), 1), priority: 'high' });
    const [a, b] = await Promise.all([ctx!.post(`/api/tasks/${t.id}/complete`, {}), ctx!.post(`/api/tasks/${t.id}/complete`, {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await ctx!.post(`/api/tasks/${t.id}/complete`, {});
    const series = (await ctx!.rawDb.query<{ id: number; date: string; deadline: string; status: string; series_id: number; time: string; priority: string }>(
      `SELECT id, date::text, deadline::text, status, series_id, to_char(time, 'HH24:MI') AS time, priority FROM calendar_tasks ORDER BY date`,
    )).rows;
    expect(series).toHaveLength(2);
    expect(series[1]).toMatchObject({ date: addDays(T(), 7), deadline: addDays(T(), 8), status: 'not_started', series_id: t.id, time: '20:00', priority: 'high' });

    // Reopening the completed one removes the untouched next occurrence.
    await ctx!.post(`/api/tasks/${t.id}/reopen`, {});
    expect((await ctx!.rawDb.query('SELECT id FROM calendar_tasks')).rows).toHaveLength(1);

    // Once the next occurrence has been worked on, reopening is refused (the series moved on).
    await ctx!.post(`/api/tasks/${t.id}/complete`, {});
    const next = series[1]!.date;
    const nextId = (await ctx!.rawDb.query<{ id: number }>('SELECT id FROM calendar_tasks WHERE date = $1', [next])).rows[0]!.id;
    await ctx!.patch(`/api/tasks/${nextId}`, { status: 'in_progress' });
    expect((await ctx!.post(`/api/tasks/${t.id}/reopen`, {})).status).toBe(422);
  });

  it('cancelling an occurrence also moves on; the series ends at its end date; deleting the current occurrence ends it', async () => {
    await open();
    const t = await create({ title: 'تمرين', date: T(), recurrence: 'daily', recurrenceUntil: addDays(T(), 1) });
    await ctx!.post(`/api/tasks/${t.id}/cancel`, {});
    const second = (await ctx!.rawDb.query<{ id: number; date: string }>('SELECT id, date::text FROM calendar_tasks WHERE id <> $1', [t.id])).rows;
    expect(second.map((r) => r.date)).toEqual([addDays(T(), 1)]);
    await ctx!.post(`/api/tasks/${second[0]!.id}/complete`, {});
    // The end date reached: no third occurrence.
    expect((await ctx!.rawDb.query('SELECT 1 FROM calendar_tasks')).rows).toHaveLength(2);
  });

  it('a missed daily task does not pile up: completing an old occurrence creates today’s', async () => {
    await open();
    const t = await create({ title: 'تسجيل المصروفات', date: addDays(T(), -5), recurrence: 'daily' });
    await ctx!.post(`/api/tasks/${t.id}/complete`, {});
    const dates = (await ctx!.rawDb.query<{ date: string }>('SELECT date::text FROM calendar_tasks ORDER BY date')).rows.map((r) => r.date);
    expect(dates).toEqual([addDays(T(), -5), T()]);
  });
});

describe('in the calendar', () => {
  it('tasks are events of type «tasks» with their own state, no amount and no wallet; coming occurrences are shown; totals unchanged', async () => {
    await open();
    const once = await create({ title: 'تجديد الرخصة', date: addDays(T(), 3), category: 'errand' });
    const weekly = await create({ title: 'متابعة المشروع', date: T(), recurrence: 'weekly', category: 'follow_up' });
    const late = await create({ title: 'رد على البريد', date: addDays(T(), -2) });
    await create({ title: 'مكتملة', date: addDays(T(), 1) }).then((x) => ctx!.post(`/api/tasks/${x.id}/complete`, {}));
    const cal = (await ctx!.get(`/api/calendar?from=${T()}&to=${addDays(T(), 20)}&types=tasks`)).body.data;
    const ev = (name: string) => cal.events.filter((e: { name: string }) => e.name === name);
    expect(ev('تجديد الرخصة')).toEqual([expect.objectContaining({ type: 'tasks', source: 'task', flow: 'neutral', amount: null, walletId: null, status: 'soon', url: `/calendar?task=${once.id}` })]);
    expect(ev('متابعة المشروع').map((e: { date: string }) => e.date)).toEqual([T(), addDays(T(), 7), addDays(T(), 14)]);
    expect(ev('متابعة المشروع').every((e: { url: string }) => e.url === `/calendar?task=${weekly.id}`)).toBe(true);
    expect(ev('مكتملة')[0].status).toBe('done');
    expect(cal.overdueBefore.map((e: { name: string }) => e.name)).toEqual(['رد على البريد']);
    expect(late.id).toBeGreaterThan(0);
    // No money: nothing is added to the expected income or expenses.
    expect(cal.summary.every((s: { income: string; expense: string }) => s.income === '0.00' && s.expense === '0.00')).toBe(true);
    // The status filter works on tasks too.
    const overdue = (await ctx!.get(`/api/calendar?from=${T()}&to=${addDays(T(), 20)}&types=tasks&status=overdue`)).body.data;
    expect(overdue.events).toEqual([]);
  });
});

describe('links, reminders and isolation', () => {
  it('a task may point to one of the account’s records (shown with its current name), never to another account’s', async () => {
    await open();
    const w = await createWallet(ctx!, 'محفظة المهام', '1000', '2026-01-01');
    const assoc = (await ctx!.post('/api/associations', { name: 'جمعية العائلة', installmentAmount: '1000', installmentsCount: 10, startDate: '2026-10-01', defaultWalletId: w })).body.data.id;
    const t = await create({ title: 'ادفع قسط الجمعية', category: 'payment', link: { type: 'association', id: assoc } });
    expect(t.link).toEqual({ type: 'association', id: assoc, name: 'جمعية العائلة', url: `/associations?association=${assoc}` });

    const b = await ctx!.registerUser('tasks.b@example.com', testPhone());
    const asB = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) => ctx!.request(method, url, body, b.cookie);
    expect((await asB('POST', '/api/tasks', { title: 'x', date: T(), link: { type: 'association', id: assoc } })).status).toBe(422);
    for (const [m, u] of [['GET', `/api/tasks/${t.id}`], ['PATCH', `/api/tasks/${t.id}`], ['POST', `/api/tasks/${t.id}/complete`], ['POST', `/api/tasks/${t.id}/cancel`], ['POST', `/api/tasks/${t.id}/reopen`], ['DELETE', `/api/tasks/${t.id}`]] as const) {
      expect((await asB(m, u, m === 'PATCH' ? { title: 'hijack' } : m === 'POST' ? {} : undefined)).status, `${m} ${u}`).toBe(404);
    }
    expect((await asB('GET', '/api/tasks?view=all')).body.data.tasks).toEqual([]);
    expect((await asB('GET', `/api/calendar?from=${T()}&to=${addDays(T(), 5)}`)).body.data.events.filter((e: { source: string }) => e.source === 'task')).toEqual([]);
    // A's task is untouched.
    expect((await ctx!.get(`/api/tasks/${t.id}`)).body.data).toMatchObject({ title: 'ادفع قسط الجمعية', status: 'not_started' });
    // Without a session: nothing.
    expect((await ctx!.app.inject({ method: 'GET', url: '/api/tasks' })).statusCode).toBe(401);
  });

  it('reminders: the day before, on the day (with the time), once when overdue; never for completed tasks or those without reminders', async () => {
    await open();
    await create({ title: 'اجتماع البنك', date: T(), time: '11:00', category: 'meeting' });
    await create({ title: 'مكالمة غداً', date: addDays(T(), 1) });
    await create({ title: 'متأخرة', date: addDays(T(), -2) });
    await create({ title: 'بدون تذكير', date: T(), remind: false });
    const done = await create({ title: 'خلصت', date: T() });
    await ctx!.post(`/api/tasks/${done.id}/complete`, {});

    await generateReminders(ctx!.rawDb, T(), ctx!.user.id);
    await generateReminders(ctx!.rawDb, T(), ctx!.user.id);
    const { rows } = await ctx!.rawDb.query<{ type: string; title: string; message: string; action_url: string; category: string }>(
      `SELECT type, title, message, action_url, category FROM notifications WHERE type LIKE 'task_%' ORDER BY id`,
    );
    expect(rows.map((r) => r.title).sort()).toEqual(['مهمة اليوم', 'مهمة غداً', 'مهمة متأخرة'].sort());
    expect(rows.find((r) => r.title === 'مهمة اليوم')!.message).toContain('الساعة 11:00');
    expect(rows.every((r) => r.category === 'system' && r.action_url.startsWith('/calendar?task='))).toBe(true);
  });
});
