/**
 * Rate limits for sensitive and expensive operations.
 *
 * Counted in the database (table login_attempts: kind = bucket, client = key)
 * so limits hold across every serverless instance. Each bucket is a maximum
 * number of hits per sliding window. Blocks are always temporary: nothing
 * here locks an account permanently.
 *
 * Defaults below; override any of them with the RATE_LIMITS environment
 * variable (JSON), e.g. RATE_LIMITS='{"login":{"max":5,"windowSec":900}}'.
 * Limits can later be chosen per subscription plan by passing a different
 * table to the app.
 */
import type { Database, Queryable } from '../db/client';
import { HttpError } from './errors';

export interface RateRule {
  max: number;
  windowSec: number;
}

export const DEFAULT_RATE_LIMITS = {
  /**
   * Failed sign-ins (successful ones don't count), security audit 2026-11-29 M6:
   * - login       per client address (generous: one office or mobile carrier NAT can share an address);
   * - loginPair   per email AND address: one source guessing one account is stopped first;
   * - loginEmail  per email from every address together — applied only to devices NOT known to that account
   *               (no device cookie of a previous sign-in), so strangers' failures can never lock the member's
   *               own devices out. A password reset clears it.
   * A known device of the account skips the address limit too (a neighbour on the same NAT can't block it).
   */
  login: { max: 30, windowSec: 15 * 60 },
  loginPair: { max: 10, windowSec: 15 * 60 },
  loginEmail: { max: 20, windowSec: 15 * 60 },
  register: { max: 10, windowSec: 15 * 60 },
  /** Password-reset requests per client / per email. */
  reset: { max: 5, windowSec: 15 * 60 },
  resetEmail: { max: 3, windowSec: 15 * 60 },
  /** Submitting or checking a reset link, per client. */
  resetSubmit: { max: 20, windowSec: 15 * 60 },
  /** Wrong two-factor codes, per user (any step: sign-in, re-check, turning it off); sign-in second steps per address. */
  mfa: { max: 10, windowSec: 15 * 60 },
  mfaSubmit: { max: 30, windowSec: 15 * 60 },
  /** Wrong current password when changing it, per user. */
  passwordChange: { max: 10, windowSec: 15 * 60 },
  /** Verification emails sent, per user; link submissions per client. */
  verifyEmailSend: { max: 3, windowSec: 60 * 60 },
  verifyEmailSubmit: { max: 20, windowSec: 15 * 60 },
  /** Account deletion attempts (wrong password), per user. */
  accountDelete: { max: 5, windowSec: 15 * 60 },
  /** Session management actions, per user. */
  sessions: { max: 30, windowSec: 15 * 60 },
  /** Entries from the home-screen widget, per user. */
  quickEntry: { max: 60, windowSec: 10 * 60 },
  /** Generating exports, per user. */
  exports: { max: 20, windowSec: 10 * 60 },
  /** Import analysis / preview / commit / reports, per user. */
  imports: { max: 60, windowSec: 10 * 60 },
  /** Plan quotes, trials and payment requests, per user. */
  billing: { max: 30, windowSec: 15 * 60 },
  /** AI assistant questions, per user. */
  aiMinute: { max: 6, windowSec: 60 },
  aiDay: { max: 50, windowSec: 24 * 60 * 60 },
  /** MCP requests from AI clients, per user; prepared and confirmed writes, per user. */
  mcp: { max: 120, windowSec: 60 },
  mcpWrite: { max: 30, windowSec: 10 * 60 },
  /** OAuth client registration and authorization requests, per client address; token requests per client address. */
  oauth: { max: 30, windowSec: 15 * 60 },
  oauthToken: { max: 60, windowSec: 15 * 60 },
} as const satisfies Record<string, RateRule>;

export type RateBucket = keyof typeof DEFAULT_RATE_LIMITS;
export type RateLimits = Record<RateBucket, RateRule>;

/** Defaults merged with a JSON override (invalid entries are ignored with a clear error). */
export function rateLimitsFrom(json: string | undefined): RateLimits {
  const limits: RateLimits = { ...DEFAULT_RATE_LIMITS };
  if (!json?.trim()) return limits;
  const parsed = JSON.parse(json) as Record<string, Partial<RateRule>>;
  for (const [bucket, rule] of Object.entries(parsed)) {
    if (!(bucket in limits)) throw new Error(`RATE_LIMITS: unknown bucket "${bucket}"`);
    const max = Number(rule.max ?? limits[bucket as RateBucket].max);
    const windowSec = Number(rule.windowSec ?? limits[bucket as RateBucket].windowSec);
    if (!Number.isInteger(max) || max < 1 || !Number.isInteger(windowSec) || windowSec < 1) throw new Error(`RATE_LIMITS: invalid rule for "${bucket}"`);
    limits[bucket as RateBucket] = { max, windowSec };
  }
  return limits;
}

const TOO_MANY = 'محاولات كثيرة، حاول مرة أخرى بعد قليل';

/** Hits in the window and, when full, seconds until the oldest one leaves it. */
async function usage(q: Queryable, bucket: string, key: string, rule: RateRule): Promise<{ count: number; retryAfter: number }> {
  const { rows } = await q.query<{ n: number; retry: number | null }>(
    `SELECT count(*)::int AS n,
            ceil(extract(epoch FROM (min(attempted_at) + make_interval(secs => $3) - now())))::int AS retry
       FROM login_attempts WHERE kind = $1 AND client = $2 AND attempted_at > now() - make_interval(secs => $3)`,
    [bucket, key, rule.windowSec],
  );
  return { count: rows[0]?.n ?? 0, retryAfter: Math.max(1, rows[0]?.retry ?? 1) };
}

export class RateLimitError extends HttpError {
  constructor(
    readonly bucket: string,
    readonly retryAfter: number,
    message: string = TOO_MANY,
  ) {
    super(429, 'TOO_MANY_ATTEMPTS', message);
  }
}

/** How many hits a bucket's key has in its window right now (e.g. to slow down repeated failures). */
export async function hitCount(q: Queryable, bucket: RateBucket, key: string, rule: RateRule): Promise<number> {
  return (await usage(q, bucket, key, rule)).count;
}

/** Throws RateLimitError when the bucket is full (does not count this request). */
export async function checkLimit(q: Queryable, bucket: RateBucket, key: string, rule: RateRule): Promise<void> {
  const u = await usage(q, bucket, key, rule);
  if (u.count >= rule.max) throw new RateLimitError(bucket, u.retryAfter);
}

/** Records one hit (e.g. a failed attempt). */
export async function recordHit(q: Queryable, bucket: RateBucket, key: string): Promise<void> {
  await q.query('INSERT INTO login_attempts (kind, client) VALUES ($1, $2)', [bucket, key]);
}

/**
 * Concurrent requests for the same bucket and key queue up here (transaction-scoped advisory lock),
 * so a burst of parallel requests can't all pass the check before any of them is counted (SEC-18).
 */
async function lockKey(tx: Queryable, bucket: RateBucket, key: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rate:${bucket}:${key}`]);
}

/** Check, then count this request — atomically. */
export async function consume(db: Database, bucket: RateBucket, key: string, rule: RateRule): Promise<void> {
  await db.transaction(async (tx) => {
    await lockKey(tx, bucket, key);
    await checkLimit(tx, bucket, key, rule);
    await recordHit(tx, bucket, key);
  });
}

/**
 * Count an attempt BEFORE its outcome is known (a sign-in, a password check), atomically; returns
 * the hit's id so a successful attempt can give its slot back with `release` (successful attempts
 * don't count). Throws RateLimitError when the bucket is already full.
 */
export async function reserve(db: Database, bucket: RateBucket, key: string, rule: RateRule, message?: string): Promise<string> {
  return db.transaction(async (tx) => {
    await lockKey(tx, bucket, key);
    const u = await usage(tx, bucket, key, rule);
    if (u.count >= rule.max) throw new RateLimitError(bucket, u.retryAfter, message);
    const { rows } = await tx.query<{ id: string }>('INSERT INTO login_attempts (kind, client) VALUES ($1, $2) RETURNING id::text', [bucket, key]);
    return rows[0]!.id;
  });
}

/** Give back a reserved slot (the attempt succeeded). */
export async function release(q: Queryable, hitId: string): Promise<void> {
  await q.query('DELETE FROM login_attempts WHERE id = $1::bigint', [hitId]);
}

/** Forget a key's hits (e.g. failed sign-ins after a successful one). */
export async function clearHits(q: Queryable, bucket: RateBucket, key: string): Promise<void> {
  await q.query('DELETE FROM login_attempts WHERE kind = $1 AND client = $2', [bucket, key]);
}

/** Drop hits older than the longest window (called opportunistically). */
export async function pruneHits(q: Queryable, limits: RateLimits): Promise<void> {
  const longest = Math.max(...Object.values(limits).map((r) => r.windowSec));
  await q.query('DELETE FROM login_attempts WHERE attempted_at < now() - make_interval(secs => $1)', [longest]);
}
