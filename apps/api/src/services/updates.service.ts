/**
 * Latest updates (آخر التحديثات). Accounts read published updates through
 * their own scoped connection, where row level security shows published rows
 * only; administrators manage drafts and publishing with the API's own rights
 * (admin routes). A publication time is the server's clock at the moment of
 * publishing, never a value sent in a request.
 */
import { type AdminAppUpdate, type AppUpdate, type AppUpdateCreate, type AppUpdateEdit, type AppUpdatesList, FinancialRuleError } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { NotFoundError } from '../lib/errors';
import { buildUpdate, mapRow, mapRows } from '../lib/rows';

const NOT_FOUND = 'التحديث غير موجود';
type Row = Record<string, unknown>;

/**
 * Published updates, newest first, each marked new when published after the
 * account last opened the list (before the first visit: after the account
 * was created, so a new account doesn't start with a backlog of "new"). Edited
 * means changed after it was both written and published (a release note is
 * written after its deployment time, which is not an edit).
 */
export async function listPublished(q: Queryable, limit = 200): Promise<AppUpdatesList> {
  const { rows } = await q.query<Row>(
    `SELECT u.id, u.title, u.body, u.title_en, u.body_en, u.title_ar, u.body_ar, u.category, u.version, u.published_at,
            CASE WHEN u.updated_at > greatest(u.published_at, u.created_at) THEN u.updated_at END AS edited_at,
            u.published_at > coalesce(s.updates_seen_at, s.created_at) AS unread
       FROM app_updates u CROSS JOIN settings s
      WHERE u.status = 'published'
      ORDER BY u.published_at DESC, u.id DESC
      LIMIT $1`,
    [limit],
  );
  const updates = mapRows<AppUpdate>(rows);
  return { updates, unreadCount: updates.filter((u) => u.unread).length };
}

export async function unreadCount(q: Queryable): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM app_updates u CROSS JOIN settings s
      WHERE u.status = 'published' AND u.published_at > coalesce(s.updates_seen_at, s.created_at)`,
  );
  return rows[0]?.n ?? 0;
}

/** The account opened the list: what is published by now is no longer new. */
export async function markSeen(q: Queryable): Promise<void> {
  await q.query('UPDATE settings SET updates_seen_at = now()');
}

// ---------------------------------------------------------------- administration

const ADMIN_SELECT = `SELECT a.id, a.title, a.body, a.title_en, a.body_en, a.title_ar, a.body_ar, a.category, a.version, a.status, a.published_at, a.created_at, a.updated_at, u.email AS created_by,
           a.release_id IS NOT NULL AS automatic
    FROM app_updates a LEFT JOIN users u ON u.id = a.created_by`;

export async function listAll(db: Queryable): Promise<AdminAppUpdate[]> {
  const { rows } = await db.query<Row>(`${ADMIN_SELECT} ORDER BY a.status = 'published', coalesce(a.published_at, a.created_at) DESC, a.id DESC`);
  return mapRows<AdminAppUpdate>(rows);
}

async function getOne(q: Queryable, id: number): Promise<AdminAppUpdate> {
  const { rows } = await q.query<Row>(`${ADMIN_SELECT} WHERE a.id = $1`, [id]);
  if (!rows[0]) throw new NotFoundError(NOT_FOUND);
  return mapRow<AdminAppUpdate>(rows[0]);
}

/** The same title and version twice is one update (a unique index; explained here). */
async function guardDuplicate<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string }).code === '23505' && String((e as { constraint?: string }).constraint ?? (e as Error).message).includes('uq_app_updates_title_version')) {
      throw new FinancialRuleError('DUPLICATE', 'يوجد تحديث بنفس العنوان ورقم الإصدار بالفعل', { field: 'title' });
    }
    throw e;
  }
}

/** A draft, or published at once. A retried request (same request id) returns the first update. */
export function create(db: Database, userId: number, input: AppUpdateCreate): Promise<AdminAppUpdate> {
  return db.transaction(async (tx) => {
    if (input.requestId) {
      const { rows } = await tx.query<{ id: number }>('SELECT id FROM app_updates WHERE request_id = $1', [input.requestId]);
      if (rows[0]) return getOne(tx, rows[0].id);
    }
    const { rows } = await guardDuplicate(() =>
      tx.query<{ id: number }>(
        `INSERT INTO app_updates (title, body, category, version, status, published_at, request_id, created_by, title_en, body_en, title_ar, body_ar)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'published' THEN now() END, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [input.title, input.body, input.category, input.version, input.publish ? 'published' : 'draft', input.requestId ?? null, userId, input.titleEn, input.bodyEn, input.titleAr, input.bodyAr],
      ),
    );
    return getOne(tx, rows[0]!.id);
  });
}

/** Edit the text; a published update keeps its publication time (it shows as edited). */
export async function edit(db: Database, id: number, patch: AppUpdateEdit): Promise<AdminAppUpdate> {
  await getOne(db, id);
  const stmt = buildUpdate('app_updates', id, { ...patch });
  if (stmt) await guardDuplicate(() => db.query(stmt.sql, stmt.params));
  return getOne(db, id);
}

/** Publish a draft now. Publishing one that is already published changes nothing. */
export async function publish(db: Database, id: number): Promise<AdminAppUpdate> {
  await getOne(db, id);
  await db.query(`UPDATE app_updates SET status = 'published', published_at = now() WHERE id = $1 AND status = 'draft'`, [id]);
  return getOne(db, id);
}

/** Back to draft: hidden from everyone; publishing again records the new time. */
export async function unpublish(db: Database, id: number): Promise<AdminAppUpdate> {
  await getOne(db, id);
  await db.query(`UPDATE app_updates SET status = 'draft', published_at = NULL WHERE id = $1 AND status = 'published'`, [id]);
  return getOne(db, id);
}

/** Only a draft is deleted; a published update is first taken back to draft. */
export async function remove(db: Database, id: number): Promise<void> {
  const u = await getOne(db, id);
  if (u.status === 'published') throw new FinancialRuleError('INVALID_STATE', 'التحديث منشور؛ أعده إلى مسودة أولاً ثم احذفه');
  await db.query('DELETE FROM app_updates WHERE id = $1', [id]);
}
