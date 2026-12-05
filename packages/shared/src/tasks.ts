/**
 * Calendar tasks («المهام»): anything to do on a day — a call, a meeting, a project follow-up, a personal errand,
 * a payment to make — shown in the financial calendar beside the money events, with lists of what is upcoming,
 * overdue and completed.
 *
 * - A task has a title, an optional description, a date, an optional time (Cairo wall clock, "HH:MM") and an
 *   optional deadline (on or after its date), a category, a priority and a status.
 * - Overdue: not completed or cancelled, and its deadline (else its date) has passed — on that very day once its
 *   time has passed. All in the application timezone (Africa/Cairo), never the server's or UTC.
 * - Recurring (daily / weekly / monthly, optionally until a date): one row per occurrence. Completing or cancelling
 *   the current occurrence creates the next one (from the series' first date, so "every 31st" stays on month ends);
 *   the calendar also shows the coming occurrences ahead of time. A missed run never piles up: the next occurrence
 *   is the first one not before today.
 * - A task may point to a record of the account (an association, a debt, a credit card, a certificate or an asset).
 */
import { z } from 'zod';
import { type IsoDate, addDays, daysBetween } from './dates';
import { t } from './i18n';
import { type RecurrenceRule, firstIndexOnOrAfter, occurrenceDate } from './recurring';
import { MSG, isoDate, optionalIsoDate, optionalText, requiredText } from './validation/primitives';

export const TASK_CATEGORIES = ['call', 'meeting', 'follow_up', 'personal', 'payment', 'errand', 'other'] as const;
export type TaskCategory = (typeof TASK_CATEGORIES)[number];
export const TASK_CATEGORY_LABELS: Record<TaskCategory, () => string> = {
  call: () => t('مكالمة'),
  meeting: () => t('اجتماع'),
  follow_up: () => t('متابعة مشروع'),
  personal: () => t('مهمة شخصية'),
  payment: () => t('دفعة أو التزام مالي'),
  errand: () => t('مشوار'),
  other: () => t('أخرى'),
};

export const TASK_PRIORITIES = ['low', 'medium', 'high'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export const TASK_PRIORITY_LABELS: Record<TaskPriority, () => string> = { low: () => t('منخفضة'), medium: () => t('متوسطة'), high: () => t('عالية') };

export const TASK_STATUSES = ['not_started', 'in_progress', 'completed', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABELS: Record<TaskStatus, () => string> = {
  not_started: () => t('لم تبدأ'),
  in_progress: () => t('قيد التنفيذ'),
  completed: () => t('مكتملة'),
  cancelled: () => t('ملغاة'),
};
export const isOpenTask = (status: TaskStatus) => status === 'not_started' || status === 'in_progress';

export const TASK_RECURRENCES = ['none', 'daily', 'weekly', 'monthly'] as const;
export type TaskRecurrence = (typeof TASK_RECURRENCES)[number];
export const TASK_RECURRENCE_LABELS: Record<TaskRecurrence, () => string> = { none: () => t('مرة واحدة'), daily: () => t('يومياً'), weekly: () => t('أسبوعياً'), monthly: () => t('شهرياً') };

export const TASK_LINK_TYPES = ['association', 'debt', 'card', 'certificate', 'asset'] as const;
export type TaskLinkType = (typeof TASK_LINK_TYPES)[number];
export const TASK_LINK_LABELS: Record<TaskLinkType, () => string> = {
  association: () => t('جمعية'),
  debt: () => t('قرض أو دين'),
  card: () => t('بطاقة ائتمان'),
  certificate: () => t('شهادة'),
  asset: () => t('أصل'),
};
/** Where a linked record opens in the app. */
export const taskLinkUrl = (type: TaskLinkType, id: number): string =>
  ({ association: `/associations?association=${id}`, debt: `/debts?id=${id}`, card: `/credit-cards/${id}`, certificate: `/certificates?certificate=${id}`, asset: `/assets/${id}` })[type];

/** The state shown for a task: open ones by their date, the rest by their status. */
export const TASK_STATES = ['overdue', 'today', 'soon', 'scheduled', 'completed', 'cancelled'] as const;
export type TaskState = (typeof TASK_STATES)[number];
export const TASK_SOON_DAYS = 7;

export const TASK_LIMITS = { title: 200, description: 2000, recurringOccurrencesShown: 62 } as const;

const time = z
  .string({ error: MSG.invalid })
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: t('الوقت بصيغة ساعة:دقيقة (مثل 14:30)') })
  .nullish()
  .transform((v) => v ?? null);

const link = z
  .object({ type: z.enum(TASK_LINK_TYPES, { error: MSG.invalid }), id: z.number().int().positive({ error: MSG.id }) })
  .nullish()
  .transform((v) => v ?? null);

const fields = {
  title: requiredText(TASK_LIMITS.title),
  description: optionalText(TASK_LIMITS.description),
  date: isoDate,
  time,
  deadline: optionalIsoDate,
  category: z.enum(TASK_CATEGORIES, { error: MSG.invalid }).default('other'),
  priority: z.enum(TASK_PRIORITIES, { error: MSG.invalid }).default('medium'),
  recurrence: z.enum(TASK_RECURRENCES, { error: MSG.invalid }).default('none'),
  recurrenceUntil: optionalIsoDate,
  link,
  /** A notification on the day (and the day before) and once when it becomes overdue. */
  remind: z.boolean().default(true),
};

const datesInOrder = <T extends { date?: IsoDate; deadline?: IsoDate | null; recurrence?: TaskRecurrence; recurrenceUntil?: IsoDate | null }>(v: T, ctx: z.RefinementCtx) => {
  if (v.date && v.deadline && v.deadline < v.date) ctx.addIssue({ code: 'custom', path: ['deadline'], message: t('الموعد النهائي لا يسبق تاريخ المهمة') });
  if (v.date && v.recurrenceUntil && v.recurrenceUntil < v.date) ctx.addIssue({ code: 'custom', path: ['recurrenceUntil'], message: t('نهاية التكرار لا تسبق تاريخ المهمة') });
  if (v.recurrence === 'none' && v.recurrenceUntil) ctx.addIssue({ code: 'custom', path: ['recurrenceUntil'], message: t('نهاية التكرار لمهمة متكررة فقط') });
};

export const taskCreateSchema = z.object({ ...fields, status: z.enum(['not_started', 'in_progress'], { error: MSG.invalid }).default('not_started') }).superRefine(datesInOrder);
export type TaskCreate = z.output<typeof taskCreateSchema>;

/** Every field optional; a status change goes through its own action (complete / cancel / reopen) except to and from "in progress". */
export const taskUpdateSchema = z
  .object({
    title: fields.title.optional(),
    description: optionalText(TASK_LIMITS.description).optional(),
    date: isoDate.optional(),
    time: time.optional(),
    deadline: optionalIsoDate.optional(),
    category: z.enum(TASK_CATEGORIES, { error: MSG.invalid }).optional(),
    priority: z.enum(TASK_PRIORITIES, { error: MSG.invalid }).optional(),
    recurrence: z.enum(TASK_RECURRENCES, { error: MSG.invalid }).optional(),
    recurrenceUntil: optionalIsoDate.optional(),
    link: link.optional(),
    remind: z.boolean().optional(),
    status: z.enum(['not_started', 'in_progress'], { error: MSG.invalid }).optional(),
  })
  .superRefine(datesInOrder);
export type TaskUpdate = z.output<typeof taskUpdateSchema>;

export const TASK_VIEWS = ['upcoming', 'overdue', 'completed', 'all'] as const;
export type TaskView = (typeof TASK_VIEWS)[number];
export const taskListQuerySchema = z.object({ view: z.enum(TASK_VIEWS).default('upcoming') });

export interface TaskLink {
  type: TaskLinkType;
  id: number;
  /** The record's name now (null: it was deleted since). */
  name: string | null;
  url: string;
}

export interface CalendarTask {
  id: number;
  title: string;
  description: string | null;
  date: IsoDate;
  time: string | null;
  deadline: IsoDate | null;
  category: TaskCategory;
  priority: TaskPriority;
  status: TaskStatus;
  state: TaskState;
  recurrence: TaskRecurrence;
  recurrenceUntil: IsoDate | null;
  /** The first occurrence of its series (itself for a one-off task). */
  seriesId: number;
  link: TaskLink | null;
  remind: boolean;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskListResponse {
  tasks: CalendarTask[];
  counts: { upcoming: number; overdue: number; completed: number };
}

/**
 * The state of a task on `today` at `now` ("HH:MM", both in the application timezone). Open tasks are overdue once
 * their deadline (else their date) has passed — on the day itself only after its time, when it has one.
 */
export function taskStateOf(task: { status: TaskStatus; date: IsoDate; time: string | null; deadline: IsoDate | null }, today: IsoDate, now: string): TaskState {
  if (task.status === 'completed') return 'completed';
  if (task.status === 'cancelled') return 'cancelled';
  const due = task.deadline ?? task.date;
  if (due < today) return 'overdue';
  if (due === today && !task.deadline && task.time && task.time < now) return 'overdue';
  const d = daysBetween(today, task.date);
  return d <= 0 ? 'today' : d <= TASK_SOON_DAYS ? 'soon' : 'scheduled';
}

const ruleOf = (r: Exclude<TaskRecurrence, 'none'>, seriesStart: IsoDate): RecurrenceRule => ({ startDate: seriesStart, frequency: r, interval: 1 });

/**
 * The next occurrence after the one on `current`: the first date of the series after it that is not before `today`
 * (a missed run never piles up), or null when the series ends before it.
 */
export function nextTaskOccurrence(
  task: { recurrence: TaskRecurrence; recurrenceUntil: IsoDate | null; seriesStart: IsoDate },
  current: IsoDate,
  today: IsoDate,
): IsoDate | null {
  if (task.recurrence === 'none') return null;
  const rule = ruleOf(task.recurrence, task.seriesStart);
  const after = addDays(current >= today ? current : addDays(today, -1), 1);
  const next = occurrenceDate(rule, firstIndexOnOrAfter(rule, after));
  return task.recurrenceUntil && next > task.recurrenceUntil ? null : next;
}

/** The coming occurrences of an open recurring task after its current one, within [from, to] (for the calendar). */
export function upcomingTaskOccurrences(
  task: { recurrence: TaskRecurrence; recurrenceUntil: IsoDate | null; seriesStart: IsoDate; date: IsoDate },
  from: IsoDate,
  to: IsoDate,
): IsoDate[] {
  if (task.recurrence === 'none') return [];
  const rule = ruleOf(task.recurrence, task.seriesStart);
  const out: IsoDate[] = [];
  const start = addDays(task.date >= from ? task.date : addDays(from, -1), 1);
  for (let i = firstIndexOnOrAfter(rule, start); out.length < TASK_LIMITS.recurringOccurrencesShown; i++) {
    const d = occurrenceDate(rule, i);
    if (d > to || (task.recurrenceUntil && d > task.recurrenceUntil)) break;
    out.push(d);
  }
  return out;
}
