/**
 * Security event log (table security_events). Records what happened to an
 * account — never a password, token, reset link or raw IP address:
 * - the client is a truncated keyed hash of its address (enough to correlate
 *   repeated attempts, not to identify a person);
 * - an email that doesn't belong to an account is stored only as a hash.
 * Writing never fails the request that triggered it.
 */
import { createHmac } from 'node:crypto';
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
  | 'admin_monitoring_change'
  | 'admin_user_suspended'
  | 'admin_user_reactivated'
  | 'admin_support_viewed'
  | 'admin_support_change';

const SALT = process.env.SECURITY_LOG_SECRET ?? 'pfm-security-log';

/** Pseudonymous, stable hash (16 hex chars) of a client address or an email. */
export const pseudonym = (value: string) => createHmac('sha256', SALT).update(value.trim().toLowerCase()).digest('hex').slice(0, 16);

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

export async function logSecurityEvent(q: Queryable, e: SecurityEvent, onError?: (err: unknown) => void): Promise<void> {
  try {
    await q.query('INSERT INTO security_events (user_id, kind, subject_hash, client_hash, detail) VALUES ($1, $2, $3, $4, $5::jsonb)', [
      e.userId ?? null,
      e.kind,
      e.subject ? pseudonym(e.subject) : null,
      e.client ? pseudonym(e.client) : null,
      JSON.stringify(e.detail ?? {}),
    ]);
  } catch (err) {
    onError?.(err);
  }
}
