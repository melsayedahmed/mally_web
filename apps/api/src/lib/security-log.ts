/**
 * Security event log (table security_events). Records what happened to an
 * account — never a password, token, reset link or raw IP address:
 * - the client is a truncated keyed hash of its address (enough to correlate
 *   repeated attempts, not to identify a person);
 * - an email that doesn't belong to an account is stored only as a hash.
 * Writing never fails the request that triggered it.
 */
import { createHash, createHmac } from 'node:crypto';
import type { Queryable } from '../db/client';

export type SecurityEventKind =
  | 'login_succeeded'
  | 'login_failed'
  | 'logout'
  | 'registered'
  | 'password_changed'
  | 'password_reset_requested'
  | 'password_reset_completed'
  | 'email_verification_sent'
  | 'email_verification_failed'
  | 'email_verified'
  | 'session_revoked'
  | 'other_sessions_revoked'
  | 'device_linked'
  | 'device_revoked'
  | 'mcp_client_registered'
  | 'mcp_connected'
  | 'mcp_token_created'
  | 'mcp_permission_changed'
  | 'mcp_revoked'
  | 'mcp_auth_failed'
  | 'mcp_pro_required'
  | 'mcp_write'
  | 'account_deleted'
  | 'account_delete_failed'
  | 'rate_limited'
  | 'request_rejected'
  | 'admin_user_viewed'
  | 'admin_announcement'
  | 'admin_update'
  | 'admin_billing'
  | 'admin_market_change'
  | 'admin_sms_template_change'
  | 'admin_app_banner_change'
  | 'admin_monitoring_change'
  | 'admin_user_suspended'
  | 'admin_user_reactivated'
  | 'admin_support_viewed'
  | 'admin_support_change'
  | 'mfa_challenge_issued'
  | 'mfa_login_succeeded'
  | 'mfa_failed'
  | 'mfa_enabled'
  | 'mfa_disabled'
  | 'mfa_recovery_code_used'
  | 'mfa_recovery_codes_renewed'
  | 'mfa_step_up'
  | 'mfa_reset_by_operator'
  | 'mfa_required_refused';

/**
 * The key of the pseudonyms (HMAC-SHA256). Production requires SECURITY_LOG_SECRET (config.ts, audit 2026-11-29 M3):
 * with a key anyone knows, an address's hash could be reversed by trying every IPv4 address. Development and tests
 * keep the old built-in key, which is also what every row written before migration 0122 used ("legacy").
 * Each row records which key made its hashes (hash_key), so hashes of different keys are never compared by mistake,
 * and `pseudonymsFor` gives a value's hash under every key in use, so earlier records stay searchable.
 */
export const LEGACY_SECURITY_LOG_KEY = 'pfm-security-log';
let configured: { secret: string; previous: string | null } | null = null;

/** Set at startup from the configuration (bootstrap.ts); scripts without it read SECURITY_LOG_SECRET themselves. */
export function configureSecurityLog(o: { secret?: string | null; previous?: string | null }): void {
  configured = { secret: o.secret?.trim() || LEGACY_SECURITY_LOG_KEY, previous: o.previous?.trim() || null };
}
const currentSecret = () => configured?.secret ?? (process.env.SECURITY_LOG_SECRET?.trim() || LEGACY_SECURITY_LOG_KEY);
const previousSecret = () => (configured ? configured.previous : process.env.SECURITY_LOG_SECRET_PREVIOUS?.trim() || null);

/** A short public name of a key (never the key): "legacy", or "k" + 8 hex of a hash of it. */
export const keyIdOf = (secret: string) =>
  secret === LEGACY_SECURITY_LOG_KEY ? 'legacy' : 'k' + createHash('sha256').update(`mally-security-log-key:${secret}`).digest('hex').slice(0, 8);
const hmac = (secret: string, value: string) => createHmac('sha256', secret).update(value.trim().toLowerCase()).digest('hex').slice(0, 16);

/** Pseudonymous, stable hash (16 hex chars) of a client address or an email, with the current key. */
export const pseudonym = (value: string) => hmac(currentSecret(), value);
/** The key id new rows are written with. */
export const currentHashKey = () => keyIdOf(currentSecret());

/** A value's pseudonym under every key that wrote rows (current, previous, legacy), to search the whole log for it. */
export function pseudonymsFor(value: string): { hashKey: string; hash: string }[] {
  const keys = [currentSecret(), previousSecret(), LEGACY_SECURITY_LOG_KEY].filter((k, i, a): k is string => !!k && a.indexOf(k) === i);
  return keys.map((k) => ({ hashKey: keyIdOf(k), hash: hmac(k, value) }));
}

export interface SecurityEvent {
  kind: SecurityEventKind;
  userId?: number | null;
  /** The email (or other identifier) the event was about, when there is no user id. Stored hashed. */
  subject?: string | null;
  /** Client address. Stored hashed. */
  client?: string | null;
  /** Non-secret context only (device, bucket, target id…). */
  detail?: Record<string, unknown>;
}

const hasHashKey = async (q: Queryable) =>
  (await q.query<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'security_events'::regclass AND attname = 'hash_key' AND NOT attisdropped) AS ok`)).rows[0]?.ok === true;

export async function logSecurityEvent(q: Queryable, e: SecurityEvent, onError?: (err: unknown) => void): Promise<void> {
  try {
    // hash_key since migration 0122 (an older database — tests of earlier migrations — has no such column).
    const keyed = await hasHashKey(q);
    await q.query(
      `INSERT INTO security_events (user_id, kind, subject_hash, client_hash, detail${keyed ? ', hash_key' : ''})
       SELECT $1, $2, $3, $4, $5::jsonb${keyed ? ', $6' : ' WHERE $6::text IS NOT NULL'}`,
      [e.userId ?? null, e.kind, e.subject ? pseudonym(e.subject) : null, e.client ? pseudonym(e.client) : null, JSON.stringify(e.detail ?? {}), currentHashKey()],
    );
  } catch (err) {
    onError?.(err);
  }
}
