/**
 * Two-factor sign-in (security audit 2026-11-29, H4; migration 0125). Runs with the API's own database rights (auth
 * tables), like auth.service.ts.
 *
 * - The authenticator secret is created on the server, shown once for enrolment, and stored only encrypted
 *   (lib/secret-box.ts, bound to its account). Enrolment needs the password again, then a first code.
 * - A code works once (the step it belongs to must be newer than the last one accepted) and only within ±30 s.
 * - Recovery codes: 10 random codes, stored as SHA-256, each usable once; new ones replace all old ones.
 * - Wrong codes are limited per account (and per challenge, and per address on the public sign-in step), so a known
 *   password does not open the way to guessing codes.
 * - Turning it on signs out every other session, widget link and AI connection (they never proved the second factor).
 *   Turning it off or renewing codes needs the password AND a second factor. Every change is in the security log and
 *   the account's security notices.
 */
import type { MfaRecoveryCodes, MfaSetup, MfaStatus } from '@pfm/shared';
import { createHash, randomBytes } from 'node:crypto';
import type { Database, Queryable } from '../db/client';
import { hashToken, newToken, verifyPassword } from '../lib/auth';
import { HttpError } from '../lib/errors';
import { DEFAULT_RATE_LIMITS, type RateLimits, RateLimitError, release, reserve } from '../lib/rate-limit';
import { open, seal, sealedWithCurrentKey } from '../lib/secret-box';
import { logSecurityEvent } from '../lib/security-log';
import { base32Encode, matchTotp, newTotpSecret, otpauthUri } from '../lib/totp';
import { notify } from './notifications.service';

export const RECOVERY_CODE_COUNT = 10;
export const MFA_CHALLENGE_TTL_MINUTES = 5;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
/** Administrators' sensitive actions need a second factor proved within this long. */
export const MFA_STEP_UP_SECONDS = 15 * 60;

const MSG = {
  wrongPassword: 'كلمة المرور غير صحيحة',
  wrongCode: 'رمز التحقق غير صحيح أو انتهت صلاحيته',
  alreadyOn: 'التحقق بخطوتين مفعّل بالفعل على هذا الحساب.',
  notStarted: 'ابدأ تفعيل التحقق بخطوتين من جديد.',
  notOn: 'التحقق بخطوتين غير مفعّل على هذا الحساب.',
  challengeGone: 'انتهت خطوة التحقق، سجّل الدخول مرة أخرى.',
  tooMany: 'محاولات كثيرة لرمز التحقق، حاول مرة أخرى بعد قليل',
} as const;

export interface SecondFactor {
  code?: string;
  recoveryCode?: string;
}

const aadOf = (userId: number) => `user_mfa:${userId}`;
const codeHash = (code: string) => createHash('sha256').update(`mally-recovery:${code.toUpperCase().replace(/[\s-]/g, '')}`).digest('hex');
const limitsOf = (l?: RateLimits) => l ?? DEFAULT_RATE_LIMITS;

/** 10 new recovery codes ("XXXXX-XXXXX", 50 random bits each) replace every earlier one; returns them (shown once). */
async function newRecoveryCodes(q: Queryable, userId: number): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, () => base32Encode(randomBytes(8)).slice(0, 10));
  await q.query('DELETE FROM user_mfa_recovery_codes WHERE user_id = $1', [userId]);
  for (const c of codes) await q.query('INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)', [userId, codeHash(c)]);
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}

async function checkPassword(db: Database, userId: number, password: string, limits?: RateLimits): Promise<void> {
  const hit = await reserve(db, 'passwordChange', `user:${userId}`, limitsOf(limits).passwordChange);
  const { rows } = await db.query<{ password_hash: string | null }>('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!rows[0]?.password_hash || !(await verifyPassword(password, rows[0].password_hash))) {
    throw new HttpError(400, 'INVALID_PASSWORD', MSG.wrongPassword, { password: MSG.wrongPassword });
  }
  await release(db, hit);
}

export async function isEnabled(q: Queryable, userId: number): Promise<boolean> {
  // (A database before migration 0125 — tests of earlier migrations — has no two-factor tables: nobody uses it.)
  const { rows: t } = await q.query<{ t: string | null }>(`SELECT to_regclass('user_mfa')::text AS t`);
  if (!t[0]?.t) return false;
  const { rows } = await q.query('SELECT 1 FROM user_mfa WHERE user_id = $1 AND enabled_at IS NOT NULL', [userId]);
  return rows.length > 0;
}

export async function status(q: Queryable, userId: number, required: boolean): Promise<MfaStatus> {
  const { rows } = await q.query<{ enabled_at: Date | null; left: number }>(
    `SELECT m.enabled_at, (SELECT count(*)::int FROM user_mfa_recovery_codes r WHERE r.user_id = $1 AND r.used_at IS NULL) AS left
       FROM user_mfa m WHERE m.user_id = $1 AND m.enabled_at IS NOT NULL`,
    [userId],
  );
  const r = rows[0];
  return { enabled: !!r, enabledAt: r?.enabled_at ? new Date(r.enabled_at).toISOString() : null, recoveryCodesLeft: r?.left ?? 0, required };
}

/** Enrolment step 1 (password again): a new secret, pending until a first code confirms it. */
export async function setup(db: Database, userId: number, email: string, password: string, limits?: RateLimits): Promise<MfaSetup> {
  await checkPassword(db, userId, password, limits);
  if (await isEnabled(db, userId)) throw new HttpError(409, 'CONFLICT', MSG.alreadyOn);
  const secret = newTotpSecret();
  await db.query(
    `INSERT INTO user_mfa (user_id, secret_enc) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET secret_enc = EXCLUDED.secret_enc, enabled_at = NULL, last_step = NULL, created_at = now()`,
    [userId, seal(secret, aadOf(userId))],
  );
  return { secret, otpauthUri: otpauthUri(secret, email) };
}

/**
 * The account's second factor, checked (and used up): a code of a newer step than the last accepted one, or an
 * unused recovery code. Wrong ones count against the account's limit. Returns how it was proved.
 */
export async function useSecondFactor(db: Database, userId: number, f: SecondFactor, limits?: RateLimits, opts: { pending?: boolean } = {}): Promise<'code' | 'recovery'> {
  const hit = await reserve(db, 'mfa', `user:${userId}`, limitsOf(limits).mfa, MSG.tooMany);
  const ok = await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ secret_enc: string; last_step: string | number | null }>(
      `SELECT secret_enc, last_step FROM user_mfa WHERE user_id = $1 AND (enabled_at IS ${opts.pending ? '' : 'NOT '}NULL) FOR UPDATE`,
      [userId],
    );
    const row = rows[0];
    if (!row) return null;
    if (f.code) {
      const secret = open(row.secret_enc, aadOf(userId));
      const step = matchTotp(secret, f.code);
      if (step === null || (row.last_step !== null && step <= Number(row.last_step))) return null;
      // A secret sealed with a replaced key is sealed again with the current one.
      const resealed = sealedWithCurrentKey(row.secret_enc) ? row.secret_enc : seal(secret, aadOf(userId));
      await tx.query('UPDATE user_mfa SET last_step = $2, secret_enc = $3 WHERE user_id = $1', [userId, step, resealed]);
      return 'code' as const;
    }
    if (f.recoveryCode && !opts.pending) {
      const { rows: used } = await tx.query(
        'UPDATE user_mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL RETURNING id',
        [userId, codeHash(f.recoveryCode)],
      );
      return used.length ? ('recovery' as const) : null;
    }
    return null;
  });
  if (!ok) {
    await logSecurityEvent(db, { kind: 'mfa_failed', userId });
    throw new HttpError(400, 'INVALID_MFA_CODE', MSG.wrongCode, { code: MSG.wrongCode });
  }
  await release(db, hit);
  if (ok === 'recovery') {
    await logSecurityEvent(db, { kind: 'mfa_recovery_code_used', userId });
    await notify(db, userId, {
      category: 'security',
      type: 'mfa_recovery_code_used',
      title: 'تم استخدام رمز استرداد',
      message: 'تم استخدام أحد رموز الاسترداد لحسابك. إذا لم تكن أنت، غيّر كلمة المرور وأنشئ رموزاً جديدة فوراً.',
      actionUrl: '/settings/account',
    });
  }
  return ok;
}

/** Enrolment step 2: the first code confirms the app; returns the recovery codes. Other sign-ins end. */
export async function enable(db: Database, userId: number, currentSessionHash: string, code: string, client: string, limits?: RateLimits): Promise<MfaRecoveryCodes> {
  if (await isEnabled(db, userId)) throw new HttpError(409, 'CONFLICT', MSG.alreadyOn);
  const pending = await db.query('SELECT 1 FROM user_mfa WHERE user_id = $1 AND enabled_at IS NULL', [userId]);
  if (!pending.rows.length) throw new HttpError(409, 'CONFLICT', MSG.notStarted);
  await useSecondFactor(db, userId, { code }, limits, { pending: true });
  return db.transaction(async (tx) => {
    await tx.query('UPDATE user_mfa SET enabled_at = now() WHERE user_id = $1', [userId]);
    const recoveryCodes = await newRecoveryCodes(tx, userId);
    // Every other way in was opened with the password alone.
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, currentSessionHash]);
    await tx.query('UPDATE sessions SET mfa_at = now() WHERE token_hash = $1', [currentSessionHash]);
    await tx.query('DELETE FROM device_tokens WHERE user_id = $1', [userId]);
    await tx.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
    await tx.query('DELETE FROM mfa_challenges WHERE user_id = $1', [userId]);
    await logSecurityEvent(tx, { kind: 'mfa_enabled', userId, client, detail: { otherSessionsRevoked: true } });
    await notify(tx, userId, {
      category: 'security',
      type: 'mfa_enabled',
      title: 'تم تفعيل التحقق بخطوتين',
      message: 'أصبح تسجيل الدخول إلى حسابك يحتاج رمزاً من تطبيق المصادقة، وتم تسجيل الخروج من الأجهزة الأخرى. إذا لم تكن أنت، تواصل مع الدعم فوراً.',
      actionUrl: '/settings/account',
    });
    return { recoveryCodes };
  });
}

/** Turn it off: the password and a second factor. */
export async function disable(db: Database, userId: number, password: string, f: SecondFactor, client: string, limits?: RateLimits): Promise<void> {
  await checkPassword(db, userId, password, limits);
  if (!(await isEnabled(db, userId))) throw new HttpError(409, 'CONFLICT', MSG.notOn);
  await useSecondFactor(db, userId, f, limits);
  await db.transaction(async (tx) => {
    await removeAll(tx, userId);
    await logSecurityEvent(tx, { kind: 'mfa_disabled', userId, client });
    await notify(tx, userId, {
      category: 'security',
      type: 'mfa_disabled',
      title: 'تم إيقاف التحقق بخطوتين',
      message: 'لم يعد تسجيل الدخول إلى حسابك يحتاج رمزاً من تطبيق المصادقة. إذا لم تكن أنت، غيّر كلمة المرور وفعّله من جديد فوراً.',
      actionUrl: '/settings/account',
    });
  });
}

async function removeAll(q: Queryable, userId: number): Promise<void> {
  await q.query('DELETE FROM user_mfa_recovery_codes WHERE user_id = $1', [userId]);
  await q.query('DELETE FROM mfa_challenges WHERE user_id = $1', [userId]);
  await q.query('DELETE FROM user_mfa WHERE user_id = $1', [userId]);
  await q.query('UPDATE sessions SET mfa_at = NULL WHERE user_id = $1', [userId]);
}

/** New recovery codes (every old one stops working): the password and a second factor. */
export async function renewRecoveryCodes(db: Database, userId: number, password: string, f: SecondFactor, client: string, limits?: RateLimits): Promise<MfaRecoveryCodes> {
  await checkPassword(db, userId, password, limits);
  if (!(await isEnabled(db, userId))) throw new HttpError(409, 'CONFLICT', MSG.notOn);
  await useSecondFactor(db, userId, f, limits);
  return db.transaction(async (tx) => {
    const recoveryCodes = await newRecoveryCodes(tx, userId);
    await logSecurityEvent(tx, { kind: 'mfa_recovery_codes_renewed', userId, client });
    return { recoveryCodes };
  });
}

/** Re-check the second factor for this session (administrators' sensitive actions). */
export async function verifySession(db: Database, userId: number, sessionHash: string, f: SecondFactor, client: string, limits?: RateLimits): Promise<{ verifiedAt: string }> {
  if (!(await isEnabled(db, userId))) throw new HttpError(409, 'CONFLICT', MSG.notOn);
  await useSecondFactor(db, userId, f, limits);
  const { rows } = await db.query<{ mfa_at: Date }>('UPDATE sessions SET mfa_at = now() WHERE token_hash = $1 AND user_id = $2 RETURNING mfa_at', [sessionHash, userId]);
  await logSecurityEvent(db, { kind: 'mfa_step_up', userId, client });
  return { verifiedAt: new Date(rows[0]!.mfa_at).toISOString() };
}

// ---------------------------------------------------------------- the sign-in's second step

/** After the right password: a short-lived challenge (no session yet). */
export async function createChallenge(db: Database, userId: number, ctx?: { device?: string | null; location?: string | null }): Promise<string> {
  const { token, hash } = newToken();
  await db.query('DELETE FROM mfa_challenges WHERE expires_at < now()');
  await db.query(
    `INSERT INTO mfa_challenges (token_hash, user_id, device, location, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
    [hash, userId, ctx?.device?.slice(0, 120) ?? null, ctx?.location?.slice(0, 120) ?? null, MFA_CHALLENGE_TTL_MINUTES],
  );
  return token;
}

/**
 * The second step: the challenge's account, once its second factor is right (the challenge is then used up).
 * A challenge allows a few attempts and lasts minutes; the account's own limit applies too.
 */
export async function completeChallenge(db: Database, token: string, f: SecondFactor, limits?: RateLimits): Promise<number> {
  // Counted before the check (committed on its own), so failed attempts add up even though the request fails.
  const { rows } = await db.query<{ user_id: number; attempts: number; expired: boolean }>(
    `UPDATE mfa_challenges SET attempts = attempts + 1 WHERE token_hash = $1 RETURNING user_id, attempts, expires_at <= now() AS expired`,
    [hashToken(token)],
  );
  const c = rows[0];
  if (!c || c.expired || c.attempts > MFA_CHALLENGE_MAX_ATTEMPTS) {
    if (c) await db.query('DELETE FROM mfa_challenges WHERE token_hash = $1', [hashToken(token)]);
    throw new HttpError(401, 'MFA_CHALLENGE_INVALID', MSG.challengeGone);
  }
  try {
    await useSecondFactor(db, c.user_id, f, limits);
  } catch (err) {
    if (err instanceof RateLimitError) await db.query('DELETE FROM mfa_challenges WHERE token_hash = $1', [hashToken(token)]);
    throw err;
  }
  await db.query('DELETE FROM mfa_challenges WHERE token_hash = $1', [hashToken(token)]);
  return c.user_id;
}

/**
 * The server operator's way back in (a lost phone AND lost recovery codes): removes the account's two-factor sign-in
 * and signs it out everywhere. Run on the server only (db/mfa-reset-cli.ts); logged and notified.
 */
export async function operatorReset(db: Database, email: string): Promise<{ userId: number } | null> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number }>('SELECT id FROM users WHERE email = $1', [email.trim().toLowerCase()]);
    const user = rows[0];
    if (!user) return null;
    await removeAll(tx, user.id);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await logSecurityEvent(tx, { kind: 'mfa_reset_by_operator', userId: user.id, detail: { sessionsRevoked: 'all' } });
    await notify(tx, user.id, {
      category: 'security',
      type: 'mfa_reset',
      title: 'تمت إزالة التحقق بخطوتين',
      message: 'أزالت إدارة المنصة التحقق بخطوتين من حسابك بناءً على طلب استرداد، وتم تسجيل الخروج من كل الأجهزة. فعّله من جديد بعد تسجيل الدخول.',
      actionUrl: '/settings/account',
    });
    return { userId: user.id };
  });
}
