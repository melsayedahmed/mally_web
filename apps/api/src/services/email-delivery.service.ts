/**
 * Notification emails. Notifications are created in the app as before; this
 * sends the ones that should also go by email, from the platform's sender
 * account, to the address of the account that owns each notification.
 *
 * What is emailed (each account's own email preferences decide):
 * - security notices (new sign-in, password changed or reset, phone changed): "تنبيهات الأمان بالبريد" (on by default)
 * - certificate reminders: "تذكيرات الشهادات بالبريد"
 * - the monthly summary: "الملخصات المالية بالبريد"
 * - the welcome message, and admin announcements sent with email: true
 * Everything else (progress, other reminders, schedule notices) stays in the app.
 *
 * Runs with the server's rights. Each run claims rows with SKIP LOCKED, so two
 * runs at once never send the same email twice; a notification older than
 * EMAIL_MAX_AGE_HOURS is skipped rather than sent late. A daily cap keeps the
 * sender within its provider's limit (Gmail: about 500 recipients a day).
 */
import type { AppLanguage, NotificationCategory } from '@pfm/shared';
import type { Queryable } from '../db/client';
import type { Mailer } from '../lib/mailer';

export const EMAIL_MAX_AGE_HOURS = 72;
/** A run that stopped mid-way leaves rows in 'sending'; they are retried after this long. */
const STALE_CLAIM_MINUTES = 15;
const ANNOUNCEMENT_TYPES = new Set(['announcement', 'maintenance', 'product_update']);

export interface EmailRunResult {
  enabled: boolean;
  sent: number;
  skipped: number;
  failed: number;
}

interface Claimed {
  id: number;
  user_id: number;
  category: NotificationCategory;
  type: string;
  title: string;
  message: string;
  action_url: string | null;
  metadata: Record<string, unknown> | null;
}

interface Recipient {
  id: number;
  email: string;
  active: boolean;
  email_security: boolean | null;
  email_certificates: boolean | null;
  email_summaries: boolean | null;
  /** The account's interface language: each email is written in it. */
  language: AppLanguage | null;
}

/** Whether this notification goes by email to this account (null preferences = the defaults). */
export function shouldEmail(n: Pick<Claimed, 'category' | 'type' | 'metadata'>, r: Omit<Recipient, 'id' | 'email' | 'active' | 'language'>): boolean {
  switch (n.category) {
    case 'security':
      return r.email_security ?? true;
    case 'certificates':
      return r.email_certificates ?? false;
    case 'financial':
      return n.type === 'monthly_summary' && (r.email_summaries ?? false);
    case 'system':
      return n.type === 'welcome' || (ANNOUNCEMENT_TYPES.has(n.type) && n.metadata?.email === true);
    default:
      return false;
  }
}

/**
 * Send pending notification emails: all accounts (daily job) or one account
 * (right after its own security action). Never throws for a single failed
 * email; the row is marked 'failed' and the run continues.
 */
export async function deliverEmails(
  db: Queryable,
  mailer: Mailer,
  appUrl: string,
  {
    userId = null,
    limit = 50,
    dailyLimit = 400,
    timeBudgetMs = 15_000,
    onError,
  }: { userId?: number | null; limit?: number; dailyLimit?: number; timeBudgetMs?: number; onError?: (err: unknown) => void } = {},
): Promise<EmailRunResult> {
  const result: EmailRunResult = { enabled: mailer.enabled, sent: 0, skipped: 0, failed: 0 };
  if (!mailer.enabled) return result;

  // Too old to be useful: never sent late.
  const expired = await db.query<{ n: number }>(
    `WITH x AS (
       UPDATE notifications SET email_state = 'skipped', email_at = now()
        WHERE email_state = 'pending' AND created_at < now() - make_interval(hours => $1) AND ($2::int IS NULL OR user_id = $2)
        RETURNING 1)
     SELECT count(*)::int AS n FROM x`,
    [EMAIL_MAX_AGE_HOURS, userId],
  );
  result.skipped += expired.rows[0]!.n;

  const { rows: used } = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM notifications WHERE email_state = 'sent' AND email_at > now() - interval '1 day'`,
  );
  let budget = Math.min(limit, Math.max(0, dailyLimit - used[0]!.n));
  const deadline = Date.now() + timeBudgetMs;

  // Small batches until the work, the daily cap or the time budget runs out; what is left waits for the next run.
  while (budget > 0 && Date.now() < deadline) {
    const { claimed, attempted } = await deliverBatch(db, mailer, appUrl, userId, Math.min(budget, BATCH_SIZE), result, onError);
    if (claimed === 0) break;
    budget -= attempted;
  }
  return result;
}

const BATCH_SIZE = 6;
/** Emails sent at once within a batch (the SMTP pool has this many connections). */
const PARALLEL = 3;

async function deliverBatch(
  db: Queryable,
  mailer: Mailer,
  appUrl: string,
  userId: number | null,
  size: number,
  result: EmailRunResult,
  onError?: (err: unknown) => void,
): Promise<{ claimed: number; attempted: number }> {
  const { rows: claimed } = await db.query<Claimed>(
    `UPDATE notifications SET email_state = 'sending', email_at = now()
      WHERE id IN (
        SELECT id FROM notifications
         WHERE (email_state = 'pending' OR (email_state = 'sending' AND email_at < now() - make_interval(mins => $3)))
           AND created_at >= now() - make_interval(hours => $4)
           AND ($1::int IS NULL OR user_id = $1)
         ORDER BY id
         LIMIT $2
         FOR UPDATE SKIP LOCKED)
      RETURNING id::int AS id, user_id, category, type, title, message, action_url, metadata`,
    [userId, size, STALE_CLAIM_MINUTES, EMAIL_MAX_AGE_HOURS],
  );
  if (!claimed.length) return { claimed: 0, attempted: 0 };

  const { rows: people } = await db.query<Recipient>(
    `SELECT u.id, u.email, u.status = 'active' AS active, p.email_security, p.email_certificates, p.email_summaries, s.language
       FROM users u LEFT JOIN notification_preferences p ON p.user_id = u.id LEFT JOIN settings s ON s.user_id = u.id
      WHERE u.id = ANY($1::int[])`,
    [[...new Set(claimed.map((c) => c.user_id))]],
  );
  const byId = new Map(people.map((p) => [p.id, p]));
  const mark = (id: number, state: 'sent' | 'skipped' | 'failed') =>
    db.query('UPDATE notifications SET email_state = $2, email_at = now() WHERE id = $1', [id, state]);

  const toSend: { n: Claimed; to: Recipient }[] = [];
  for (const n of claimed) {
    const to = byId.get(n.user_id);
    if (to && to.active && shouldEmail(n, to)) toSend.push({ n, to });
    else {
      await mark(n.id, 'skipped');
      result.skipped++;
    }
  }

  for (let i = 0; i < toSend.length; i += PARALLEL) {
    await Promise.all(
      toSend.slice(i, i + PARALLEL).map(async ({ n, to }) => {
        try {
          await mailer.sendNotification({
            to: to.email,
            title: n.title,
            message: n.message,
            // Only the app's own pages (action URLs are internal paths).
            link: n.action_url?.startsWith('/') && !n.action_url.startsWith('//') ? `${appUrl}${n.action_url}` : null,
            preferencesLink: `${appUrl}/settings/notifications`,
            category: n.category,
            type: n.type,
            lang: to.language ?? 'ar',
          });
          await mark(n.id, 'sent');
          result.sent++;
        } catch (err) {
          await mark(n.id, 'failed');
          result.failed++;
          onError?.(err);
        }
      }),
    );
  }
  return { claimed: claimed.length, attempted: toSend.length };
}
