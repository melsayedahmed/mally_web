/**
 * Accounts: registration, sign-in, sessions, password reset and change.
 *
 * Runs with the API's own database rights (the auth tables are not reachable
 * from user requests). A new account's starter data is created inside the
 * same transaction, as that user, so registration is all-or-nothing.
 *
 * Anti-enumeration: sign-in failures and password-reset requests answer the
 * same way whether or not the email exists (and take similar time).
 * Rate limits (per client address, per email, per user — lib/rate-limit.ts)
 * are stored in the database so all serverless instances share them; blocks
 * are always temporary. Security-relevant events go to security_events
 * (lib/security-log.ts) without passwords, tokens or raw addresses.
 */
import type { AccountProfile, AccountSession, MoneyDisplay, UserRole } from '@pfm/shared';
import { displayOf } from '../lib/display';
import type { Database, Queryable } from '../db/client';
import { TENANT_ROLE } from '../db/tenant';
import {
  RESET_TOKEN_TTL_MINUTES,
  SESSION_TTL_SECONDS,
  burnPasswordCheck,
  hashPassword,
  hashToken,
  needsRehash,
  newToken,
  verifyPassword,
} from '../lib/auth';
import { createHash } from 'node:crypto';
import { type AppLanguage, tIn, today } from '@pfm/shared';
import type { ClientContext } from '../lib/device';
import { HttpError } from '../lib/errors';
import { describeMailError } from '../lib/mailer';
import { DEFAULT_RATE_LIMITS, type RateLimits, RateLimitError, clearHits, consume, pruneHits, release, reserve } from '../lib/rate-limit';
import { logSecurityEvent } from '../lib/security-log';
import { notify } from './notifications.service';
import * as referrals from './referrals.service';
import { processDueForUser } from './recurring.service';
import { creditCardReminders } from './credit-card.service';
import { generateReminders } from './reminders.service';
import type { Mailer } from '../lib/mailer';

export interface AuthDeps {
  db: Database;
  mailer: Mailer;
  /** Public web origin for reset links, e.g. https://app.example.com */
  appUrl: string;
  /** Pause after a failed sign-in (ms). */
  failureDelayMs?: number;
  /** Rate limits (defaults: lib/rate-limit.ts). */
  rateLimits?: RateLimits;
  /** A session not used for this many days expires (in addition to its 30-day lifetime). */
  sessionIdleDays?: number;
  /** Notification emails per 24 hours (MAIL_DAILY_LIMIT). */
  mailDailyLimit?: number;
}

const limitsOf = (deps: { rateLimits?: RateLimits }) => deps.rateLimits ?? DEFAULT_RATE_LIMITS;
export const DEFAULT_SESSION_IDLE_DAYS = 14;
export const EMAIL_VERIFICATION_TTL_HOURS = 48;
/** A new verification link can be asked for this long after the previous one (on top of the hourly limit). */
export const EMAIL_VERIFICATION_COOLDOWN_SECONDS = 60;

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
  email_verified_at: Date | null;
  /** When the profile photo last changed (null: no photo). */
  avatar_at: Date | null;
  /** From the account's settings (null before they exist: EGP, Arabic). */
  currency_code: string | null;
  language: string | null;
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

/**
 * A new account in another language: its starter wallets, categories and
 * income sources (just seeded, Arabic) are named in that language. The
 * system records (is_system, looked up by their Arabic name) keep it.
 */
async function nameStarterData(q: Queryable, language: AppLanguage) {
  for (const table of ['wallets', 'expense_categories', 'income_sources']) {
    const system = table === 'wallets' ? '' : ' AND NOT is_system';
    const { rows } = await q.query<{ id: number; name: string }>(`SELECT id, name FROM ${table} WHERE true${system}`);
    for (const row of rows) {
      const name = tIn(language, row.name);
      if (name !== row.name) await q.query(`UPDATE ${table} SET name = $1 WHERE id = $2`, [name, row.id]);
    }
  }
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
  verifyInvalid: 'رابط التحقق غير صالح أو تم استخدامه من قبل. اطلب رابطاً جديداً.',
  verifyExpired: 'انتهت صلاحية رابط التحقق. اطلب رابطاً جديداً.',
  alreadyVerified: 'تم التحقق من بريدك الإلكتروني بالفعل.',
  emailUnavailable: 'إرسال البريد الإلكتروني غير مفعّل على هذا الخادم حالياً.',
  emailSendFailed: 'تعذر إرسال رسالة التأكيد الآن. حاول مرة أخرى بعد قليل، وإن تكرر ذلك فتواصل مع الدعم.',
  verifyCooldown: 'أُرسل إليك رابط تأكيد للتو. يمكنك طلب رابط جديد بعد دقيقة.',
  wrongPassword: 'كلمة المرور غير صحيحة',
  lastAdmin: 'لا يمكن حذف حساب المدير الوحيد للمنصة. عيّن مديراً آخر أولاً.',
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
  emailVerified: u.email_verified_at !== null,
  avatarVersion: u.avatar_at ? String(new Date(u.avatar_at).getTime()) : null,
  ...(() => {
    const d = displayOf(u);
    return { currencyCode: d.currency, language: d.lang };
  })(),
});

const USER_COLUMNS =
  'id, email, phone, password_hash, role, status, created_at, password_changed_at, full_name, display_name, onboarding_step, onboarding_completed_at, email_verified_at, ' +
  // The account's currency and language (to_jsonb: a database before migration 0068 has no language column).
  '(SELECT st.currency_code FROM settings st WHERE st.user_id = users.id) AS currency_code, ' +
  "(SELECT to_jsonb(st) ->> 'language' FROM settings st WHERE st.user_id = users.id) AS language, " +
  '(SELECT av.updated_at FROM user_avatars av WHERE av.user_id = users.id) AS avatar_at';

// ---------------------------------------------------------------- sessions

async function createSession(q: Queryable, userId: number, ctx?: ClientContext): Promise<string> {
  const { token, hash } = newToken();
  await q.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, device, location) VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)`,
    [hash, userId, SESSION_TTL_SECONDS, ctx?.device?.slice(0, 120) ?? null, ctx?.location?.slice(0, 120) ?? null],
  );
  return token;
}

export interface ResolvedSession {
  userId: number;
  /** Public id of this session (for the sessions list; never the token). */
  sessionId: number;
  tokenHash: string;
  /** Read from the database on every request — never from the client. */
  role: UserRole;
  /** Account email and name (for documents the user generates, e.g. export reports). */
  email: string;
  name: string | null;
  /** The account's ledger currency and interface language (settings), for the request's formatting and messages. */
  display: MoneyDisplay;
}

/**
 * The user behind a session token, or null when missing, expired or the
 * account is suspended. Refreshes last-seen / last-active at most hourly.
 */
export async function resolveSession(db: Database, token: string | undefined, idleDays = DEFAULT_SESSION_IDLE_DAYS): Promise<ResolvedSession | null> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const tokenHash = hashToken(token);
  const { rows } = await db.query<{
    session_id: number | string;
    user_id: number;
    role: UserRole;
    status: string;
    stale: boolean;
    email: string;
    name: string | null;
    currency_code: string | null;
    language: string | null;
  }>(
    `SELECT s.id AS session_id, s.user_id, u.role, u.status, u.email, coalesce(u.full_name, u.display_name) AS name, s.last_seen_at < now() - interval '1 hour' AS stale,
            st.currency_code, to_jsonb(st) ->> 'language' AS language -- (a database before migration 0068 has no language: Arabic)
       FROM sessions s JOIN users u ON u.id = s.user_id
       LEFT JOIN settings st ON st.user_id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND s.last_seen_at > now() - make_interval(days => $2)`,
    [tokenHash, idleDays],
  );
  const row = rows[0];
  if (!row || row.status !== 'active') return null;
  if (row.stale) {
    await db.query('UPDATE sessions SET last_seen_at = now() WHERE token_hash = $1', [tokenHash]);
    await db.query('UPDATE users SET last_active_at = now() WHERE id = $1', [row.user_id]);
  }
  return { userId: row.user_id, sessionId: Number(row.session_id), tokenHash, role: row.role, email: row.email, name: row.name, display: displayOf(row) };
}

export async function endSession(db: Database, token: string | undefined) {
  if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

// ---------------------------------------------------------------- registration & sign-in

export async function register(
  deps: AuthDeps,
  input: { email: string; phone: string; password: string; language?: 'ar' | 'en'; referralCode?: string },
  client: string,
  ctx?: ClientContext,
): Promise<{ user: AccountProfile; token: string }> {
  const { db } = deps;
  await pruneHits(db, limitsOf(deps));
  await consume(db, 'register', client, limitsOf(deps).register);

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
      const token = await createSession(tx, user.id, ctx);
      await logEvent(tx, user.id, 'account_created');
      // Its own referral code, and its referrer when it came with another account's valid code (set once, here).
      await referrals.onRegistered(tx, user.id, input.referralCode);
      await logSecurityEvent(tx, { kind: 'registered', userId: user.id, client, detail: { device: ctx?.device ?? null } });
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
      // The language chosen on the sign-up screen (Arabic otherwise).
      const language = input.language ?? 'ar';
      if (language !== 'ar') {
        await tx.query('UPDATE settings SET language = $1', [language]);
        await nameStarterData(tx, language);
      }
      return { user: { ...toProfile(user), language }, token };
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
  { db, failureDelayMs = 600, rateLimits }: AuthDeps,
  input: { email: string; password: string },
  client: string,
  ctx?: ClientContext,
): Promise<{ user: AccountProfile; token: string }> {
  const limits = limitsOf({ rateLimits });
  await pruneHits(db, limits);
  // Each attempt takes its slots before the password is checked, so parallel guesses can't exceed the limits.
  const ipHit = await reserve(db, 'login', client, limits.login);
  try {
    await reserve(db, 'loginEmail', input.email, limits.loginEmail);
  } catch (err) {
    await release(db, ipHit); // refused before any check: not an attempt
    throw err;
  }
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE email = $1`, [input.email]);
  const user = rows[0];
  const ok = user?.password_hash ? await verifyPassword(input.password, user.password_hash) : await burnPasswordCheck(input.password);
  if (!user || !ok) {
    await logSecurityEvent(db, { kind: 'login_failed', userId: user?.id ?? null, subject: user ? null : input.email, client, detail: { device: ctx?.device ?? null } });
    if (failureDelayMs > 0) await new Promise((r) => setTimeout(r, failureDelayMs));
    throw new HttpError(401, 'INVALID_CREDENTIALS', MSG.invalidCredentials);
  }
  // Successful sign-ins don't count.
  await release(db, ipHit);
  // A password stored with older, weaker hashing parameters is upgraded now (the password itself is unchanged).
  if (needsRehash(user.password_hash!)) {
    await db.query('UPDATE users SET password_hash = $1 WHERE id = $2 AND password_hash = $3', [await hashPassword(input.password), user.id, user.password_hash]);
  }
  await clearHits(db, 'loginEmail', input.email);
  // Only after the right password, so a suspended state reveals nothing to a guesser.
  if (user.status !== 'active') throw new HttpError(403, 'FORBIDDEN', MSG.suspended);
  const token = await createSession(db, user.id, ctx);
  await db.query('UPDATE users SET last_login_at = now(), last_active_at = now() WHERE id = $1', [user.id]);
  await logSecurityEvent(db, { kind: 'login_succeeded', userId: user.id, client, detail: { device: ctx?.device ?? null, location: ctx?.location ?? null } });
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
  // Bring this user's recurring transactions and reminders up to date (the daily job does it for everyone).
  // A schedule problem must never block signing in.
  await processDueForUser(db, user.id, today()).catch(() => undefined);
  await generateReminders(db, today(), user.id);
  await creditCardReminders(db, today(), user.id).catch(() => undefined);
  return { user: toProfile(user), token };
}

// ---------------------------------------------------------------- password reset

/** Always resolves the same way; an email is sent only when the account exists. */
export async function requestPasswordReset(deps: AuthDeps, email: string, client: string, log: (err: unknown) => void) {
  const { db, mailer, appUrl } = deps;
  const limits = limitsOf(deps);
  await consume(db, 'reset', client, limits.reset);
  await consume(db, 'resetEmail', email, limits.resetEmail);

  const { rows } = await db.query<{ id: number; language: AppLanguage | null }>(
    'SELECT u.id, s.language FROM users u LEFT JOIN settings s ON s.user_id = u.id WHERE u.email = $1',
    [email],
  );
  const user = rows[0];
  await logSecurityEvent(db, { kind: 'password_reset_requested', userId: user?.id ?? null, subject: user ? null : email, client });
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
    await mailer.sendPasswordReset({ to: email, link, expiresInMinutes: RESET_TOKEN_TTL_MINUTES, lang: user.language ?? 'ar' });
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
export async function resetPassword({ db }: AuthDeps, token: string, password: string): Promise<{ userId: number }> {
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    const { status, userId } = await resetStatus(tx, token, true);
    if (status !== 'valid' || !userId) throw resetError(status);
    await tx.query('UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2', [passwordHash, userId]);
    await tx.query('UPDATE password_resets SET used_at = now() WHERE token_hash = $1', [hashToken(token)]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    await tx.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);
    // AI clients (MCP) connected to the account stop working too.
    await tx.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await logEvent(tx, userId, 'password_reset');
    await logSecurityEvent(tx, { kind: 'password_reset_completed', userId, detail: { sessionsRevoked: 'all' } });
    await notify(tx, userId, {
      category: 'security',
      type: 'password_reset',
      title: 'تمت إعادة تعيين كلمة المرور',
      message: 'تمت إعادة تعيين كلمة مرور حسابك عبر رابط البريد، وتم تسجيل الخروج من كل الأجهزة. إذا لم تكن أنت، تواصل مع الدعم فوراً.',
      actionUrl: '/settings/account',
    });
    return { userId };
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
  deps: AuthDeps,
  userId: number,
  currentSessionHash: string,
  input: { currentPassword: string; password: string },
): Promise<AccountProfile> {
  const { db } = deps;
  const key = `user:${userId}`;
  const hit = await reserve(db, 'passwordChange', key, limitsOf(deps).passwordChange);
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  const user = rows[0];
  if (!user?.password_hash || !(await verifyPassword(input.currentPassword, user.password_hash))) {
    throw new HttpError(400, 'INVALID_PASSWORD', MSG.wrongCurrent, { currentPassword: MSG.wrongCurrent });
  }
  await release(db, hit);
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    const updated = await tx.query<UserRow>(
      `UPDATE users SET password_hash = $1, password_changed_at = now() WHERE id = $2 RETURNING ${USER_COLUMNS}`,
      [passwordHash, userId],
    );
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, currentSessionHash]);
    await tx.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);
    // AI clients (MCP) connected to the account stop working too.
    await tx.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await tx.query('DELETE FROM password_resets WHERE user_id = $1', [userId]);
    await logEvent(tx, userId, 'password_changed');
    await logSecurityEvent(tx, { kind: 'password_changed', userId, detail: { otherSessionsRevoked: true } });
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

/** Changes the phone number after checking the current password (same limit as a password change). */
export async function updatePhone(deps: AuthDeps, userId: number, phone: string, currentPassword: string): Promise<AccountProfile> {
  const { db } = deps;
  const hit = await reserve(db, 'passwordChange', `user:${userId}`, limitsOf(deps).passwordChange);
  const { rows: found } = await db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!found[0]?.password_hash || !(await verifyPassword(currentPassword, found[0].password_hash))) {
    throw new HttpError(400, 'INVALID_PASSWORD', MSG.wrongCurrent, { currentPassword: MSG.wrongCurrent });
  }
  await release(db, hit);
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

// ---------------------------------------------------------------- sessions of the signed-in account


/** The account's active sessions (never their tokens). */
export async function listSessions(db: Queryable, userId: number, currentHash: string, idleDays = DEFAULT_SESSION_IDLE_DAYS): Promise<AccountSession[]> {
  const { rows } = await db.query<{ id: number | string; device: string | null; location: string | null; created_at: Date; last_seen_at: Date; current: boolean }>(
    `SELECT id, device, location, created_at, last_seen_at, token_hash = $2 AS current FROM sessions
      WHERE user_id = $1 AND expires_at > now() AND last_seen_at > now() - make_interval(days => $3)
      ORDER BY (token_hash = $2) DESC, last_seen_at DESC`,
    [userId, currentHash, idleDays],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    device: r.device,
    location: r.location,
    createdAt: new Date(r.created_at).toISOString(),
    lastSeenAt: new Date(r.last_seen_at).toISOString(),
    current: r.current,
  }));
}

/** Sign out one of the account's own sessions. Another user's session id simply isn't found. */
export async function revokeSession(db: Queryable, userId: number, sessionId: number, currentHash: string, client: string): Promise<{ current: boolean }> {
  const { rows } = await db.query<{ current: boolean }>('DELETE FROM sessions WHERE user_id = $1 AND id = $2 RETURNING token_hash = $3 AS current', [
    userId,
    sessionId,
    currentHash,
  ]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'الجلسة غير موجودة');
  await logSecurityEvent(db, { kind: 'session_revoked', userId, client, detail: { sessionId } });
  return { current: rows[0].current };
}

/** Sign out everywhere except this session. */
export async function revokeOtherSessions(db: Queryable, userId: number, currentHash: string, client: string): Promise<{ revoked: number }> {
  const { rows } = await db.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2 RETURNING 1', [userId, currentHash]);
  await db.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);
  await db.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await logSecurityEvent(db, { kind: 'other_sessions_revoked', userId, client, detail: { revoked: rows.length } });
  return { revoked: rows.length };
}

// ---------------------------------------------------------------- email verification

/**
 * Send a verification link for the account's current email (not required to
 * sign in). Asking never verifies anything: only opening the link does.
 *
 * - One request a minute (the previous link must be at least a minute old),
 *   and at most a few an hour.
 * - The new link is stored, sent, and only then replaces the older ones, so a
 *   failed send leaves the previous link working and stores nothing new.
 * - A provider failure answers with a clear message (never the provider's
 *   error or the link); the server log gets a safe description (error code,
 *   SMTP response code — no address, password or token).
 */
export async function sendEmailVerification(deps: AuthDeps, userId: number, client: string): Promise<{ sent: true; email: string; expiresInHours: number; resendAfterSeconds: number }> {
  const { db, mailer, appUrl } = deps;
  if (!mailer.enabled) throw new HttpError(503, 'SERVICE_UNAVAILABLE', MSG.emailUnavailable);
  const { rows } = await db.query<{ email: string; verified: boolean; language: AppLanguage | null; last_age: number | null }>(
    `SELECT u.email, u.email_verified_at IS NOT NULL AS verified, s.language,
            (SELECT extract(epoch FROM now() - max(v.created_at))::float8 FROM email_verifications v WHERE v.user_id = u.id) AS last_age
       FROM users u LEFT JOIN settings s ON s.user_id = u.id WHERE u.id = $1`,
    [userId],
  );
  const user = rows[0];
  if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  if (user.verified) throw new HttpError(409, 'CONFLICT', MSG.alreadyVerified);
  if (user.last_age !== null && user.last_age < EMAIL_VERIFICATION_COOLDOWN_SECONDS) {
    throw new RateLimitError('verifyEmailCooldown', Math.ceil(EMAIL_VERIFICATION_COOLDOWN_SECONDS - user.last_age), MSG.verifyCooldown);
  }
  await consume(db, 'verifyEmailSend', `user:${userId}`, limitsOf(deps).verifyEmailSend);
  const { token, hash } = newToken();
  await db.query(`INSERT INTO email_verifications (token_hash, user_id, email, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))`, [
    hash,
    userId,
    user.email,
    EMAIL_VERIFICATION_TTL_HOURS,
  ]);
  try {
    // The token travels in the URL fragment, like reset links: never sent to a server log.
    await mailer.sendEmailVerification({
      to: user.email,
      link: `${appUrl}/verify-email#token=${token}`,
      expiresInHours: EMAIL_VERIFICATION_TTL_HOURS,
      lang: user.language ?? 'ar',
    });
  } catch (err) {
    // Not sent: the new link must not exist (the previous one, if any, still works).
    await db.query('DELETE FROM email_verifications WHERE token_hash = $1', [hash]);
    console.error(JSON.stringify({ msg: 'Verification email could not be sent', userId, ...describeMailError(err) }));
    await logSecurityEvent(db, { kind: 'email_verification_failed', userId, client });
    throw new HttpError(502, 'EMAIL_SEND_FAILED', MSG.emailSendFailed);
  }
  // Sent: only the newest link works.
  await db.query('DELETE FROM email_verifications WHERE user_id = $1 AND token_hash <> $2', [userId, hash]);
  await logSecurityEvent(db, { kind: 'email_verification_sent', userId, client });
  return { sent: true, email: user.email, expiresInHours: EMAIL_VERIFICATION_TTL_HOURS, resendAfterSeconds: EMAIL_VERIFICATION_COOLDOWN_SECONDS };
}

/** Confirm an email from its link (works from any device; the email must still be the account's email). */
export async function verifyEmail({ db }: AuthDeps, token: string, client: string): Promise<{ verified: true; alreadyVerified?: true }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ user_id: number; email: string; expired: boolean; used: boolean; current_email: string; verified: boolean }>(
      `SELECT v.user_id, v.email, v.expires_at <= now() AS expired, v.used_at IS NOT NULL AS used, u.email AS current_email,
              u.email_verified_at IS NOT NULL AS verified
         FROM email_verifications v JOIN users u ON u.id = v.user_id WHERE v.token_hash = $1 FOR UPDATE OF v`,
      [hashToken(token)],
    );
    const row = rows[0];
    if (!row || row.email !== row.current_email) throw new HttpError(400, 'RESET_LINK_INVALID', MSG.verifyInvalid);
    // The same link opened again after it worked: the address is confirmed already (nothing changes).
    if (row.used && row.verified) return { verified: true as const, alreadyVerified: true as const };
    if (row.used) throw new HttpError(400, 'RESET_LINK_INVALID', MSG.verifyInvalid);
    if (row.expired) throw new HttpError(410, 'RESET_LINK_EXPIRED', MSG.verifyExpired);
    await tx.query('UPDATE email_verifications SET used_at = now() WHERE token_hash = $1', [hashToken(token)]);
    await tx.query('UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1', [row.user_id]);
    await logSecurityEvent(tx, { kind: 'email_verified', userId: row.user_id, client });
    // A referred account counts as a successful registration once its email is confirmed.
    await referrals.onEmailVerified(tx, row.user_id);
    return { verified: true as const };
  });
}

// ---------------------------------------------------------------- account deletion

/**
 * Permanently delete the signed-in account and every record it owns (the
 * retention policy: a deleted account's financial data is removed, not kept
 * or reassigned). Requires the current password. Sessions go with the
 * account. The security log keeps a pseudonymous record of the deletion.
 */
export async function deleteAccount(deps: AuthDeps, userId: number, password: string, client: string): Promise<void> {
  const { db } = deps;
  const key = `user:${userId}`;
  const hit = await reserve(db, 'accountDelete', key, limitsOf(deps).accountDelete);
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [userId]);
  const user = rows[0];
  if (!user?.password_hash || !(await verifyPassword(password, user.password_hash))) {
    await logSecurityEvent(db, { kind: 'account_delete_failed', userId, client });
    throw new HttpError(400, 'INVALID_PASSWORD', MSG.wrongPassword, { password: MSG.wrongPassword });
  }
  await release(db, hit);
  if (user.role === 'admin') {
    const { rows: admins } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM users WHERE role = 'admin' AND status = 'active' AND id <> $1", [userId]);
    if (admins[0]!.n === 0) throw new HttpError(409, 'CONFLICT', MSG.lastAdmin);
  }
  await db.transaction(async (tx) => {
    await logSecurityEvent(tx, { kind: 'account_deleted', userId, subject: user.email, client, detail: { role: user.role } });
    await tx.query('SELECT delete_user_account($1)', [userId]);
  });
}
