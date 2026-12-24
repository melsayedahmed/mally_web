/**
 * In-app notifications.
 *
 * Creating (notify / announcements) runs with the API's own rights, because
 * reminders and security notices are produced by the server, not by the user.
 * Each notification belongs to one user; an optional dedupe_key makes an event
 * happen once per user however many times a job runs (unique index +
 * ON CONFLICT DO NOTHING — safe across concurrent servers).
 *
 * Reading, marking read, deleting and preferences run inside the user's own
 * request scope (Row Level Security): a user can only ever touch their own rows.
 */
import { type NotificationCategory, type NotificationItem, type NotificationPage, type NotificationPreferences, type NotificationSummary, REMINDER_FEATURES, REMINDER_FEATURE_TYPES, type ReminderFeature } from '@pfm/shared';
import type { Queryable } from '../db/client';
import { requestLanguage } from '../lib/display';
import { HttpError } from '../lib/errors';

export interface NewNotification {
  category: NotificationCategory;
  type: string;
  title: string;
  message: string;
  actionUrl?: string | null;
  metadata?: Record<string, unknown>;
  /** Same key for the same user = created once. */
  dedupeKey?: string | null;
  /** This kind has its own switch, already read by the caller (the evening expense reminder): the category's doesn't apply. */
  ownSwitch?: boolean;
}

/**
 * Create a notification for `userId` unless their in-app preference for the
 * category is off (security notices are always delivered). Returns whether a
 * row was created (false: duplicate or switched off).
 */
export async function notify(q: Queryable, userId: number, n: NewNotification): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key)
     SELECT $1, $2, $3, $4, $5, $6, $7::jsonb, $8
      WHERE $2 = 'security' OR $9::boolean
         OR NOT EXISTS (
              SELECT 1 FROM notification_preferences p
               WHERE p.user_id = $1
                 AND NOT CASE $2 WHEN 'certificates' THEN p.in_app_certificates
                                 WHEN 'financial' THEN p.in_app_financial
                                 WHEN 'progress' THEN p.in_app_progress
                                 ELSE p.in_app_general END)
     ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [userId, n.category, n.type, n.title, n.message, n.actionUrl ?? null, JSON.stringify(n.metadata ?? {}), n.dedupeKey ?? null, n.ownSwitch ?? false],
  );
  return rows.length > 0;
}

// ---------------------------------------------------------------- the user's own notifications (RLS scope)

type Row = {
  id: number;
  category: NotificationCategory;
  type: string;
  title: string;
  message: string;
  action_url: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
  read_at: Date | null;
};

const COLUMNS = 'id::int AS id, category, type, title, message, action_url, metadata, created_at, read_at';

const toItem = (r: Row): NotificationItem => ({
  id: r.id,
  category: r.category,
  type: r.type,
  title: r.title,
  message: r.message,
  actionUrl: r.action_url,
  metadata: r.metadata ?? {},
  createdAt: new Date(r.created_at).toISOString(),
  readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
});

async function unreadCount(q: Queryable): Promise<number> {
  const { rows } = await q.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications WHERE read_at IS NULL');
  return rows[0]!.n;
}

export interface ListQuery {
  status: 'all' | 'unread' | 'read';
  category?: NotificationCategory;
  feature?: ReminderFeature | 'reminders';
  search?: string;
  before?: number;
  limit: number;
}

/** Newest first, keyset-paged by id (no OFFSET scans). */
/** The notification types a feature filter stands for (null: no filter). */
const typesOf = (feature: ListQuery['feature']) =>
  !feature ? null : feature === 'reminders' ? REMINDER_FEATURES.flatMap((x) => REMINDER_FEATURE_TYPES[x]) : [...REMINDER_FEATURE_TYPES[feature]];

export async function list(q: Queryable, f: ListQuery): Promise<NotificationPage> {
  const term = f.search ? `%${f.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const { rows } = await q.query<Row>(
    `SELECT ${COLUMNS} FROM notifications
      WHERE ($1::text = 'all' OR ($1 = 'unread' AND read_at IS NULL) OR ($1 = 'read' AND read_at IS NOT NULL))
        AND ($2::text IS NULL OR category = $2)
        AND ($3::text IS NULL OR title ILIKE $3 ESCAPE '\\' OR message ILIKE $3 ESCAPE '\\')
        AND ($4::bigint IS NULL OR id < $4)
        AND ($6::text[] IS NULL OR type = ANY($6::text[]))
      ORDER BY id DESC
      LIMIT $5`,
    [f.status, f.category ?? null, term, f.before ?? null, f.limit + 1, typesOf(f.feature)],
  );
  const more = rows.length > f.limit;
  const items = rows.slice(0, f.limit).map(toItem);
  return { items, nextCursor: more ? items[items.length - 1]!.id : null, unreadCount: await unreadCount(q) };
}

export async function summary(q: Queryable, limit = 8): Promise<NotificationSummary> {
  const { rows } = await q.query<Row>(`SELECT ${COLUMNS} FROM notifications ORDER BY id DESC LIMIT $1`, [limit]);
  // language: the device notification (service worker) is written in the account's language.
  return { unreadCount: await unreadCount(q), latest: rows.map(toItem), language: requestLanguage() };
}

const notFound = () => new HttpError(404, 'NOT_FOUND', 'الإشعار غير موجود');

export async function markRead(q: Queryable, id: number): Promise<NotificationItem> {
  const { rows } = await q.query<Row>(
    `UPDATE notifications SET read_at = coalesce(read_at, now()) WHERE id = $1 RETURNING ${COLUMNS}`,
    [id],
  );
  if (!rows[0]) throw notFound(); // another user's id looks exactly like a missing one
  return toItem(rows[0]);
}

export async function markAllRead(q: Queryable): Promise<{ updated: number }> {
  const { rows } = await q.query<{ n: number }>(
    `WITH u AS (UPDATE notifications SET read_at = now() WHERE read_at IS NULL RETURNING 1) SELECT count(*)::int AS n FROM u`,
  );
  return { updated: rows[0]!.n };
}

export async function remove(q: Queryable, id: number): Promise<void> {
  const { rows } = await q.query<{ id: number }>('DELETE FROM notifications WHERE id = $1 RETURNING id::int AS id', [id]);
  if (!rows[0]) throw notFound();
}

// ---------------------------------------------------------------- preferences (RLS scope)

type PrefRow = {
  in_app_certificates: boolean;
  in_app_financial: boolean;
  in_app_general: boolean;
  in_app_progress: boolean;
  in_app_budget: boolean;
  in_app_expense_reminder: boolean;
  email_security: boolean;
  email_certificates: boolean;
  email_summaries: boolean;
  push_enabled: boolean;
};

const DEFAULT_PREFS: PrefRow = {
  in_app_certificates: true,
  in_app_financial: true,
  in_app_general: true,
  in_app_progress: true,
  in_app_budget: true,
  in_app_expense_reminder: true,
  email_security: true,
  email_certificates: false,
  email_summaries: false,
  push_enabled: false,
};

const toPrefs = (r: PrefRow, emailAvailable: boolean, pushAvailable: boolean): NotificationPreferences => ({
  inAppCertificates: r.in_app_certificates,
  inAppFinancial: r.in_app_financial,
  inAppGeneral: r.in_app_general,
  inAppProgress: r.in_app_progress,
  inAppBudget: r.in_app_budget ?? true,
  inAppExpenseReminder: r.in_app_expense_reminder ?? true,
  emailSecurity: r.email_security,
  emailCertificates: r.email_certificates,
  emailSummaries: r.email_summaries,
  pushEnabled: r.push_enabled,
  channels: { inApp: true, email: emailAvailable, push: pushAvailable },
});

export async function getPreferences(q: Queryable, emailAvailable: boolean, pushAvailable = false): Promise<NotificationPreferences> {
  const { rows } = await q.query<PrefRow>('SELECT * FROM notification_preferences');
  return toPrefs(rows[0] ?? DEFAULT_PREFS, emailAvailable, pushAvailable);
}

export async function savePreferences(
  q: Queryable,
  // Without the expense reminder's switch (an app version that doesn't know it), the saved choice stays.
  p: Omit<NotificationPreferences, 'channels' | 'inAppExpenseReminder'> & { inAppExpenseReminder?: boolean },
  emailAvailable: boolean,
  pushAvailable = false,
): Promise<NotificationPreferences> {
  const { rows } = await q.query<PrefRow>(
    `INSERT INTO notification_preferences
       (in_app_certificates, in_app_financial, in_app_general, email_security, email_certificates, email_summaries, push_enabled, in_app_progress, in_app_budget, in_app_expense_reminder)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, coalesce($10::boolean, true))
     ON CONFLICT (user_id) DO UPDATE SET
       in_app_certificates = EXCLUDED.in_app_certificates, in_app_financial = EXCLUDED.in_app_financial,
       in_app_general = EXCLUDED.in_app_general, email_security = EXCLUDED.email_security,
       email_certificates = EXCLUDED.email_certificates, email_summaries = EXCLUDED.email_summaries,
       push_enabled = EXCLUDED.push_enabled, in_app_progress = EXCLUDED.in_app_progress,
       in_app_budget = EXCLUDED.in_app_budget,
       in_app_expense_reminder = coalesce($10::boolean, notification_preferences.in_app_expense_reminder)
     RETURNING *`,
    [p.inAppCertificates, p.inAppFinancial, p.inAppGeneral, p.emailSecurity, p.emailCertificates, p.emailSummaries, p.pushEnabled, p.inAppProgress, p.inAppBudget, p.inAppExpenseReminder ?? null],
  );
  return toPrefs(rows[0]!, emailAvailable, pushAvailable);
}

// ---------------------------------------------------------------- announcements (admin → everyone)

const ANNOUNCEMENT_TYPES = { announcement: 'announcement', maintenance: 'maintenance', product_update: 'product_update' } as const;

/**
 * Store an announcement and deliver it to every active account in one
 * statement. Maintenance notices reach everyone; other kinds respect the
 * "general" in-app preference. Returns how many accounts received it.
 */
export async function announce(
  q: Queryable,
  adminId: number,
  a: { kind: keyof typeof ANNOUNCEMENT_TYPES; title: string; message: string; actionUrl?: string | null; email?: boolean },
): Promise<{ id: number; delivered: number }> {
  const { rows } = await q.query<{ id: number }>(
    'INSERT INTO announcements (kind, title, message, action_url, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [a.kind, a.title, a.message, a.actionUrl ?? null, adminId],
  );
  const id = rows[0]!.id;
  const { rows: sent } = await q.query<{ n: number }>(
    `WITH ins AS (
       INSERT INTO notifications (user_id, category, type, title, message, action_url, metadata, dedupe_key, announcement_id)
       SELECT u.id, 'system', $2, $3, $4, $5, jsonb_build_object('announcementId', $1::int, 'email', $6::boolean), 'announcement:' || $1::text, $1
         FROM users u
         LEFT JOIN notification_preferences p ON p.user_id = u.id
        WHERE u.status = 'active' AND ($2 = 'maintenance' OR coalesce(p.in_app_general, true))
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING 1)
     SELECT count(*)::int AS n FROM ins`,
    [id, ANNOUNCEMENT_TYPES[a.kind], a.title, a.message, a.actionUrl ?? null, a.email ?? false],
  );
  return { id, delivered: sent[0]!.n };
}
