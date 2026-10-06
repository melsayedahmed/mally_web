/**
 * Accounts: registration, sign-in, sessions, password reset and change.
 *
 * Runs with the API's own database rights (the auth tables are not reachable
 * from user requests). A new account's starter data is created inside the
 * same transaction, as that user, so registration is all-or-nothing.
 *
 * Anti-enumeration: sign-in failures and password-reset requests answer the
 * same way whether or not the email exists (and take similar time).
 * Throttling (per client address and per email) is stored in the database so
 * all serverless instances share it.
 */
import type { AccountProfile, UserRole } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { TENANT_ROLE } from '../db/tenant';
import {
  RESET_TOKEN_TTL_MINUTES,
  SESSION_TTL_SECONDS,
  burnPasswordCheck,
  hashPassword,
  hashToken,
  newToken,
  verifyPassword,
} from '../lib/auth';
import { createHash } from 'node:crypto';
import { today } from '@pfm/shared';
import type { ClientContext } from '../lib/device';
import { HttpError } from '../lib/errors';
import { notify } from './notifications.service';
import { generateReminders } from './reminders.service';
import type { Mailer } from '../lib/mailer';

export interface AuthDeps {
  db: Database;
  mailer: Mailer;
  /** Public web origin for reset links, e.g. https://app.example.com */
  appUrl: string;
  /** Pause after a failed sign-in (ms). */
  failureDelayMs?: number;
}

interface UserRow {
  id: number;
  email: string;
  phone: string | null;
  password_hash: string | null;
  role: UserRole;
  status: 'active' | 'suspended';
  created_at: Date;
  password_changed_at: Date | null;
  full_name: string | null;
  display_name: string | null;
  onboarding_step: number;
  onboarding_completed_at: Date | null;
}

export type ActivityKind = 'account_created' | 'login' | 'password_changed' | 'password_reset' | 'profile_updated';

const whenAndWhere = (ctx?: ClientContext) => {
  const parts = [ctx?.device, ctx?.location].filter(Boolean);
  return parts.length ? ` (${parts.join(' · ')})` : '';
};

/** Account events for platform analytics: the action only, never credentials or financial values. */
async function logEvent(q: Queryable, userId: number, kind: ActivityKind) {
  await q.query('INSERT INTO activity_events (user_id, kind) VALUES ($1, $2)', [userId, kind]);
}

const MSG = {
  emailTaken: 'هذا البريد الإلكتروني مسجل بالفعل',
  phoneTaken: 'رقم الموبايل هذا مسجل بالفعل',
  invalidCredentials: 'البريد الإلكتروني أو كلمة المرور غير صحيحة',
  tooMany: 'محاولات كثيرة، حاول مرة أخرى بعد قليل',
  resetInvalid: 'رابط إعادة التعيين غير صالح أو تم استخدامه من قبل. اطلب رابطاً جديداً.',
  resetExpired: 'انتهت صلاحية رابط إعادة التعيين. اطلب رابطاً جديداً.',
  wrongCurrent: 'كلمة المرور الحالية غير صحيحة',
  suspended: 'تم إيقاف هذا الحساب. تواصل مع إدارة المنصة.',
} as const;

/** Limits per window (15 minutes unless noted). */
const LIMITS = {
  login: { perClient: 10, perEmail: 20 },
  register: { perClient: 10 },
  reset: { perClient: 5, perEmail: 3 },
  change: { perUser: 10 },
} as const;

export const toProfile = (u: UserRow): AccountProfile => ({
  id: u.id,
  email: u.email,
  phone: u.phone,
  role: u.role,
  createdAt: new Date(u.created_at).toISOString(),
  passwordChangedAt: u.password_changed_at ? new Date(u.password_changed_at).toISOString() : null,
  fullName: u.full_name,
  displayName: u.display_name,
  onboarding: { completed: u.onboarding_completed_at !== null, step: u.onboarding_step },
});

const USER_COLUMNS =
  'id, email, phone, password_hash, role, status, created_at, password_changed_at, full_name, display_name, onboarding_step, onboarding_completed_at';

// ---------------------------------------------------------------- throttling

async function recentAttempts(q: Queryable, kind: string, client: string): Promise<number> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM login_attempts WHERE kind = $1 AND client = $2 AND attempted_at > now() - interval '15 minutes'`,
    [kind, client],
  );
  return rows[0]?.n ?? 0;
}

async function recordAttempt(q: Queryable, kind: string, client: string) {
  await q.query('INSERT INTO login_attempts (kind, client) VALUES ($1, $2)', [kind, client]);
}

async function throttle(q: Queryable, checks: [kind: string, client: string, max: number][]) {
  await q.query(`DELETE FROM login_attempts WHERE attempted_at < now() - interval '1 day'`);
  for (const [kind, client, max] of checks) {
    if ((await recentAttempts(q, kind, client)) >= max) throw new HttpError(429, 'TOO_MANY_ATTEMPTS', MSG.tooMany);
  }
}

// ---------------------------------------------------------------- sessions

async function createSession(q: Queryable, userId: number): Promise<string> {
  const { token, hash } = newToken();
  await q.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(secs => $3))`, [
    hash,
    userId,
    SESSION_TTL_SECONDS,
  ]);
  return token;
}

export interface ResolvedSession {
  userId: number;
  tokenHash: string;
  /** Read from the database on every request — never from the client. */
  role: UserRole;
  /** Account email and name (for documents the user generates, e.g. export reports). */
  email: string;
  name: string | null;
}

/**
 * The user behind a session token, or null when missing, expired or the
 * account is suspended. Refreshes last-seen / last-active at most hourly.
 */
export async function resolveSession(db: Database, token: string | undefined): Promise<ResolvedSession | null> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = hashToken(token);
  const { rows } = await db.query<{ user_id: number; role: UserRole; status: string; stale: boolean; email: string; name: string | null }>(
    `SELECT s.user_id, u.role, u.status, u.email, coalesce(u.full_name, u.display_name) AS name, s.last_seen_at < now() - interval '1 hour' AS stale
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  const row = rows[0];
  if (!row || row.status !== 'active') return null;
  if (row.stale) {
    await db.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [tokenHash]);
    await db.query('UPDATE users SET last_active_at = now() WHERE id = $1', [row.user_id]);
  }
  return { userId: row.user_id, tokenHash, role: row.role, email: row.email, name: row.name };
}

export async function endSession(db: Database, token: string | undefined) {
  if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

// ---------------------------------------------------------------- registration & sign-in

export async function register(
  { db }: AuthDeps,
  input: { email: string; phone: string; password: string },
  client: string,
): Promise<{ user: AccountProfile; token: string }> {
  await throttle(db, [['register', client, LIMITS.register.perClient]]);
  await recordAttempt(db, 'register', client);

  const taken = await db.query<{ email_taken: boolean; phone_taken: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM users WHERE email = $1) AS email_taken, EXISTS (SELECT 1 FROM users WHERE phone = $2) AS phone_taken`,
    [input.email, input.phone],
  );
  const fields: Record<string, string> = {};
  if (taken.rows[0]?.email_taken) fields.email = MSG.emailTaken;
  if (taken.rows[0]?.phone_taken) fields.phone = MSG.phoneTaken;
  if (Object.keys(fields).length) throw new HttpError(409, 'CONFLICT', Object.values(fields)[0]!, fields);

  const passwordHash = await hashPassword(input.password);
  try {
    return await db.transaction(async (tx) => {
      const { rows } = await tx.query<UserRow>(
        // New accounts are always role 'user' (the column default); no input can choose a role.
        `INSERT INTO users (email, phone, password_hash, password_changed_at, last_login_at, last_active_at)
         VALUES ($1, $2, $3, now(), now(), now()) RETURNING ${USER_COLUMNS}`,
        [input.email, input.phone, passwordHash],
      );
      const user = rows[0]!;
      const token = await createSession(tx, user.id);
      await logEvent(tx, user.id, 'account_created');
      await notify(tx, user.id, {
        category: 'system',
        type: 'welcome',
        title: 'أهلاً بك في مالي',
        message: 'مساحتك المالية الخاصة جاهزة. أكمل الإعداد السريع لتبدأ.',
        actionUrl: '/onboarding',
        dedupeKey: 'welcome',
      });
      // The new account's private starter data, created as that user.
      await tx.query(`SELECT set_config('app.user_id', $1, true)`, [String(user.id)]);
      await tx.exec(`SET LOCAL ROLE ${TENANT_ROLE}`);
      await tx.query('SELECT seed_workspace()');
      return { user: toProfile(user), token };
    });
  } catch (err) {
    // Two registrations racing for the same email/phone.
    const constraint = (err as { constraint?: string }).constraint;
    if (constraint === 'uq_users_email') throw new HttpError(409, 'CONFLICT', MSG.emailTaken, { email: MSG.emailTaken });
    if (constraint === 'uq_users_phone') throw new HttpError(409, 'CONFLICT', MSG.phoneTaken, { phone: MSG.phoneTaken });
    throw err;
  }
}

export async function login(
  { db, failureDelayMs = 600 }: AuthDeps,
  input: { email: string; password: string },
  client: string,
  ctx?: ClientContext,
): Promise<{ user: AccountProfile; token: string }> {
  await throttle(db, [
    ['login', client, LIMITS.login.perClient],
    ['login-email', input.email, LIMITS.login.perEmail],
  ]);
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE email = $1`, [input.email]);
  const user = rows[0];
  const ok = user?.password_hash ? await verifyPassword(input.password, user.password_hash) : await burnPasswordCheck(input.password);
  if (!user || !ok) {
    await recordAttempt(db, 'login', client);
    await recordAttempt(db, 'login-email', input.email);
    if (failureDelayMs > 0) await new Promise((r) => setTimeout(r, failureDelayMs));
    throw new HttpError(401, 'INVALID_CREDENTIALS', MSG.invalidCredentials);
  }
  await db.query(`DELETE FROM login_attempts WHERE (kind = 'login' AND client = $1) OR (kind = 'login-email' AND client = $2)`, [client, input.email]);
  // Only after the right password, so a suspended state reveals nothing to a guesser.
  if (user.status !== 'active') throw new HttpError(403, 'FORBIDDEN', MSG.suspended);
  const token = await createSession(db, user.id);
  await db.query('UPDATE users SET last_login_at = now(), last_active_at = now() WHERE id = $1', [user.id]);
  await logEvent(db, user.id, 'login');
  // Security notice once per device per day; the device is described, never fingerprinted by IP.
  const fingerprint = createHash('sha256').update(`${ctx?.device ?? ''}|${ctx?.location ?? ''}`).digest('hex').slice(0, 16);
  await notify(db, user.id, {
    category: 'security',
    type: 'new_login',
    title: 'تسجيل دخول جديد إلى حسابك',
    message: `تم تسجيل الدخول إلى حسابك${whenAndWhere(ctx)}. إذا لم تكن أنت، غيّر كلمة المرور فوراً.`,
    actionUrl: '/settings/account',
    metadata: { device: ctx?.device ?? null, location: ctx?.location ?? null },
    dedupeKey: `login:${fingerprint}:${today()}`,
  });
  // Bring this user's reminders up to date (the daily job does it for everyone).
  await generateReminders(db, today(), user.id);
  return { user: toProfile(user), token };
}

// ---------------------------------------------------------------- password reset

/** Always resolves the same way; an email is sent only when the account exists. */
export async function requestPasswordReset({ db, mailer, appUrl }: AuthDeps, email: string, client: string, log: (err: unknown) => void) {
  await throttle(db, [
    ['reset', client, LIMITS.reset.perClient],
    ['reset-email', email, LIMITS.reset.perEmail],
  ]);
  await recordAttempt(db, 'reset', client);
  await recordAttempt(db, 'reset-email', email);

  const { rows } = await db.query<{ id: number }>('SELECT id FROM users WHERE email = $1', [email]);
  const user = rows[0];
  if (!user) {
    await burnPasswordCheck('reset-timing');
    return;
  }
  const { token, hash } = newToken();
  await db.transaction(async (tx) => {
    // Only the newest link works.
    await tx.query('DELETE FROM password_resets WHERE user_id = $1', [user.id]);
    await tx.query(
      `INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(mins => $3))`,
      [hash, user.id, RESET_TOKEN_TTL_MINUTES],
    );
  });
  // The token travels in the URL fragment: browsers never send it to any server or log.
  const link = `${appUrl}/reset-password#token=${token}`;
  try {
    await mailer.sendPasswordReset({ to: email, link, expiresInMinutes: RESET_TOKEN_TTL_MINUTES });
  } catch (err) {
    log(err); // The answer stays the same: never reveal whether the email exists.
  }
}

type ResetStatus = 'valid' | 'invalid' | 'expired';

async function resetStatus(q: Queryable, token: string, lock = false): Promise<{ status: ResetStatus; userId?: number }> {
  const { rows } = await q.query<{ user_id: number; expired: boolean; used: boolean }>(
    `SELECT user_id, expires_at <= now() AS expired, used_at IS NOT NULL AS used FROM password_resets WHERE token_hash = $1${lock ? ' FOR UPDATE' : ''}`,
    [hashToken(token)],
  );
  const row = rows[0];
  if (!row || row.used) return { status: 'invalid' };
  if (row.expired) return { status: 'expired' };
  return { status: 'valid', userId: row.user_id };
}

const resetError = (status: ResetStatus) =>
  status === 'expired' ? new HttpError(410, 'RESET_LINK_EXPIRED', MSG.resetExpired) : new HttpError(400, 'RESET_LINK_INVALID', MSG.resetInvalid);

export async function checkResetToken({ db }: AuthDeps, token: string) {
  const { status } = await resetStatus(db, token);
  if (status !== 'valid') throw resetError(status);
}

/** Sets the new password, burns the link and signs the account out everywhere. */
export async function resetPassword({ db }: AuthDeps, token: string, password: string) {
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    const { status, userId } = await resetStatus(tx, token, true);
    if (status !== 'valid' || !userId) throw resetError(status);
    await tx.query('UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2', [passwordHash, userId]);
    await tx.query('UPDATE password_resets SET used_at = now() WHERE token_hash = $1', [hashToken(token)]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    await logEvent(tx, userId, 'password_reset');
    await notify(tx, userId, {
      category: 'security',
      type: 'password_reset',
      title: 'تمت إعادة تعيين كلمة المرور',
      message: 'تمت إعادة تعيين كلمة مرور حسابك عبر رابط البريد، وتم تسجيل الخروج من كل الأجهزة. إذا لم تكن أنت، تواصل مع الدعم فوراً.',
      actionUrl: '/settings/account',
    });
  });
}

// ---------------------------------------------------------------- the signed-in account

export async function getProfile(db: Queryable, userId: number): Promise<AccountProfile> {
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  if (!rows[0]) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return toProfile(rows[0]);
}

/** Changes the password and signs out every other session; the current one stays signed in. */
export async function changePassword(
  { db }: AuthDeps,
  userId: number,
  currentSessionHash: string,
  input: { currentPassword: string; password: string },
): Promise<AccountProfile> {
  const key = `user:${userId}`;
  await throttle(db, [['change', key, LIMITS.change.perUser]]);
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  const user = rows[0];
  if (!user?.password_hash || !(await verifyPassword(input.currentPassword, user.password_hash))) {
    await recordAttempt(db, 'change', key);
    throw new HttpError(400, 'INVALID_PASSWORD', MSG.wrongCurrent, { currentPassword: MSG.wrongCurrent });
  }
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const updated = await tx.query<UserRow>(
      `UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2 RETURNING ${USER_COLUMNS}`,
      [passwordHash, userId],
    );
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, currentSessionHash]);
    await tx.query('DELETE FROM password_resets WHERE user_id = $1', [userId]);
    await logEvent(tx, userId, 'password_changed');
    await notify(tx, userId, {
      category: 'security',
      type: 'password_changed',
      title: 'تم تغيير كلمة المرور',
      message: 'تم تغيير كلمة مرور حسابك وتسجيل الخروج من الأجهزة الأخرى. إذا لم تكن أنت، أعد تعيينها فوراً.',
      actionUrl: '/settings/account',
    });
    return toProfile(updated.rows[0]!);
  });
}

/** Full name and display name of the signed-in account (null clears a field; undefined leaves it). */
export async function updateName(db: Database, userId: number, input: { fullName?: string | null; displayName?: string | null }): Promise<AccountProfile> {
  const { rows } = await db.query<UserRow>(
    `UPDATE users SET full_name = CASE WHEN $2 THEN $3 ELSE full_name END, display_name = CASE WHEN $4 THEN $5 ELSE display_name END
      WHERE id = $1 RETURNING ${USER_COLUMNS}`,
    [userId, input.fullName !== undefined, input.fullName ?? null, input.displayName !== undefined, input.displayName ?? null],
  );
  await logEvent(db, userId, 'profile_updated');
  return toProfile(rows[0]!);
}

export async function updatePhone(db: Database, userId: number, phone: string): Promise<AccountProfile> {
  try {
    const { rows } = await db.query<UserRow>(`UPDATE users SET phone = $1 WHERE id = $2 RETURNING ${USER_COLUMNS}`, [phone, userId]);
    await logEvent(db, userId, 'profile_updated');
    await notify(db, userId, {
      category: 'security',
      type: 'phone_changed',
      title: 'تم تغيير رقم الموبايل',
      message: `تم تغيير رقم الموبايل المرتبط بحسابك إلى ${phone.slice(0, 4)}•••••${phone.slice(-3)}. إذا لم تكن أنت، غيّر كلمة المرور فوراً.`,
      actionUrl: '/settings/account',
    });
    return toProfile(rows[0]!);
  } catch (err) {
    if ((err as { constraint?: string }).constraint === 'uq_users_phone') {
      throw new HttpError(409, 'CONFLICT', MSG.phoneTaken, { phone: MSG.phoneTaken });
    }
    throw err;
  }
}
