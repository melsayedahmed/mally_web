/**
 * Credentials of the remote MCP server: OAuth 2.1 (authorization code + PKCE,
 * dynamic client registration, rotating refresh tokens) and personal access
 * tokens — one table of connections either way.
 *
 * - Every token is random (256 bits), prefixed by kind (pfmm_ access, pfmr_
 *   refresh, pfmc_ authorization code) and stored only as its SHA-256 hash.
 * - The account behind a request comes only from its token. Each request
 *   also requires an active account and an active Pro plan (checked by the
 *   caller with `planState`), so a lapsed plan stops every client at once.
 * - Public clients only (no client secret): PKCE S256 is required, the
 *   redirect URI must match one registered exactly (a loopback http address
 *   may use any port, RFC 8252), codes are single-use and last minutes.
 * - Revoking a connection (from the app, RFC 7009, a password change, a
 *   reset, "sign out other devices", a suspension) stops it at once.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MCP_MAX_CONNECTIONS, type McpConnection, type McpTokenCreate, type McpTokenCreated } from '@pfm/shared';
import type { Database, Queryable } from '../db/client';
import { hashToken } from '../lib/auth';
import { displayOf } from '../lib/display';
import { HttpError } from '../lib/errors';
import { logSecurityEvent } from '../lib/security-log';
import type { ResolvedSession } from '../services/auth.service';

export const ACCESS_PREFIX = 'pfmm_';
export const REFRESH_PREFIX = 'pfmr_';
const CODE_PREFIX = 'pfmc_';
const CLIENT_PREFIX = 'mcpc_';
export const ACCESS_TTL_SECONDS = 60 * 60;
export const REFRESH_TTL_DAYS = 60;
export const CODE_TTL_MINUTES = 10;

const random = (prefix: string) => prefix + randomBytes(32).toString('base64url');
const TOKEN = (prefix: string) => new RegExp(`^${prefix}[A-Za-z0-9_-]{43}$`);
const ACCESS_TOKEN = TOKEN(ACCESS_PREFIX);
const REFRESH_TOKEN = TOKEN(REFRESH_PREFIX);
const CODE = TOKEN(CODE_PREFIX);

/** An OAuth error (RFC 6749 §5.2): sent as { error, error_description }. */
export class OAuthError extends Error {
  constructor(
    readonly error: 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client' | 'unsupported_grant_type' | 'invalid_scope' | 'invalid_redirect_uri' | 'invalid_client_metadata' | 'access_denied',
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

// ---------------------------------------------------------------- clients (RFC 7591)

export interface McpClient {
  clientId: string;
  name: string;
  redirectUris: string[];
  clientUri: string | null;
}

const isLoopback = (u: URL) => u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';

/** A redirect URI a client may register: https, loopback http, or a private-use scheme (cursor://…) — never javascript:, data:, file:… */
export function acceptableRedirect(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return isLoopback(u);
  return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol) && !['javascript:', 'data:', 'file:', 'blob:', 'about:', 'vbscript:', 'ftp:', 'ws:', 'wss:'].includes(u.protocol);
}

/** Exact match with a registered URI; a loopback http URI may differ by port only (RFC 8252 §7.3). */
export function redirectMatches(client: McpClient, raw: string): boolean {
  if (client.redirectUris.includes(raw)) return true;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' || !isLoopback(u)) return false;
  return client.redirectUris.some((r) => {
    try {
      const v = new URL(r);
      return v.protocol === 'http:' && v.hostname === u.hostname && v.pathname === u.pathname && v.search === u.search;
    } catch {
      return false;
    }
  });
}

export async function registerClient(db: Database, body: unknown, client: string) {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris : [];
  if (!uris.length || uris.length > 10 || !uris.every((u) => typeof u === 'string' && u.length <= 500 && acceptableRedirect(u))) {
    throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be 1–10 https, loopback http or private-use scheme URIs');
  }
  const method = b.token_endpoint_auth_method ?? 'none';
  if (method !== 'none') throw new OAuthError('invalid_client_metadata', 'Only public clients are supported (token_endpoint_auth_method "none", with PKCE)');
  const grants = Array.isArray(b.grant_types) ? b.grant_types : ['authorization_code', 'refresh_token'];
  if (!grants.every((g) => g === 'authorization_code' || g === 'refresh_token')) throw new OAuthError('invalid_client_metadata', 'Supported grant types: authorization_code, refresh_token');
  const rawName = typeof b.client_name === 'string' ? b.client_name : 'MCP client';
  // eslint-disable-next-line no-control-regex
  const name = rawName.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) || 'MCP client';
  const clientUri = typeof b.client_uri === 'string' && b.client_uri.length <= 300 && /^https:\/\//.test(b.client_uri) ? b.client_uri : null;
  const clientId = CLIENT_PREFIX + randomBytes(24).toString('base64url');
  await db.query('INSERT INTO mcp_clients (client_id, name, redirect_uris, client_uri) VALUES ($1, $2, $3::jsonb, $4)', [clientId, name, JSON.stringify(uris), clientUri]);
  await logSecurityEvent(db, { kind: 'mcp_client_registered', client, detail: { clientId } });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    ...(clientUri ? { client_uri: clientUri } : {}),
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

export async function getClient(q: Queryable, clientId: unknown): Promise<McpClient | null> {
  if (typeof clientId !== 'string' || !clientId.startsWith(CLIENT_PREFIX)) return null;
  const { rows } = await q.query<{ client_id: string; name: string; redirect_uris: string[]; client_uri: string | null }>(
    'SELECT client_id, name, redirect_uris, client_uri FROM mcp_clients WHERE client_id = $1',
    [clientId],
  );
  const r = rows[0];
  return r ? { clientId: r.client_id, name: r.name, redirectUris: r.redirect_uris, clientUri: r.client_uri } : null;
}

// ---------------------------------------------------------------- authorization codes

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  canWrite: boolean;
  resource: string | null;
}

export async function issueCode(db: Database, userId: number, r: AuthorizeRequest): Promise<string> {
  const code = random(CODE_PREFIX);
  await db.query('DELETE FROM mcp_auth_codes WHERE expires_at < now()');
  await db.query(
    `INSERT INTO mcp_auth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, can_write, resource, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(mins => $8))`,
    [hashToken(code), r.clientId, userId, r.redirectUri, r.codeChallenge, r.canWrite, r.resource, CODE_TTL_MINUTES],
  );
  return code;
}

const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');
const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const scopeOf = (canWrite: boolean) => (canWrite ? 'finance:read finance:write' : 'finance:read');

async function assertRoom(q: Queryable, userId: number): Promise<void> {
  const { rows } = await q.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM mcp_connections WHERE user_id = $1 AND revoked_at IS NULL AND coalesce(refresh_expires_at, access_expires_at) > now()`,
    [userId],
  );
  if (rows[0]!.n >= MCP_MAX_CONNECTIONS) {
    throw new HttpError(409, 'CONFLICT', `لا يمكن ربط أكثر من ${MCP_MAX_CONNECTIONS} اتصالاً. ألغِ اتصالاً من صفحة «عملاء الذكاء الاصطناعي» أولاً.`);
  }
}

/** authorization_code grant: one use, the same client and redirect URI, PKCE S256, the same resource. */
export async function exchangeCode(db: Database, p: Record<string, unknown>, client: string): Promise<TokenResponse> {
  const code = typeof p.code === 'string' ? p.code : '';
  const verifier = typeof p.code_verifier === 'string' ? p.code_verifier : '';
  if (!CODE.test(code)) throw new OAuthError('invalid_grant', 'Invalid authorization code');
  // Single use: the code is deleted (committed on its own) before anything is checked, so a failed attempt uses it up too.
  const { rows } = await db.query<{ client_id: string; user_id: number; redirect_uri: string; code_challenge: string; can_write: boolean; resource: string | null; expired: boolean }>(
      'DELETE FROM mcp_auth_codes WHERE code_hash = $1 RETURNING client_id, user_id, redirect_uri, code_challenge, can_write, resource, expires_at <= now() AS expired',
    [hashToken(code)],
  );
  const c = rows[0];
  if (!c || c.expired) throw new OAuthError('invalid_grant', 'The authorization code is invalid or has expired');
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new OAuthError('invalid_request', 'code_verifier is required (43–128 characters)');
  return db.transaction(async (tx) => {
    if (p.client_id !== c.client_id) throw new OAuthError('invalid_grant', 'The code was issued to another client');
    if (p.redirect_uri !== undefined && p.redirect_uri !== c.redirect_uri) throw new OAuthError('invalid_grant', 'redirect_uri does not match the authorization request');
    if (!sameText(s256(verifier), c.code_challenge)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    if (p.resource !== undefined && c.resource !== null && p.resource !== c.resource) throw new OAuthError('invalid_grant', 'resource does not match the authorization request');
    const owner = await tx.query<{ status: string }>('SELECT status FROM users WHERE id = $1', [c.user_id]);
    if (owner.rows[0]?.status !== 'active') throw new OAuthError('invalid_grant', 'The account is not active');
    await assertRoom(tx, c.user_id);
    const cl = await getClient(tx, c.client_id);
    const access = random(ACCESS_PREFIX);
    const refresh = random(REFRESH_PREFIX);
    const { rows: conn } = await tx.query<{ id: number }>(
      `INSERT INTO mcp_connections (user_id, kind, client_id, name, can_write, access_hash, access_expires_at, refresh_hash, refresh_expires_at)
       VALUES ($1, 'oauth', $2, $3, $4, $5, now() + make_interval(secs => $6), $7, now() + make_interval(days => $8)) RETURNING id`,
      [c.user_id, c.client_id, cl?.name ?? 'MCP client', c.can_write, hashToken(access), ACCESS_TTL_SECONDS, hashToken(refresh), REFRESH_TTL_DAYS],
    );
    await logSecurityEvent(tx, { kind: 'mcp_connected', userId: c.user_id, client, detail: { connectionId: conn[0]!.id, clientId: c.client_id, write: c.can_write } });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scopeOf(c.can_write) };
  });
}

/** refresh_token grant: the refresh token rotates (the old one stops working); a revoked connection can't be renewed. */
export function refreshTokens(db: Database, p: Record<string, unknown>): Promise<TokenResponse> {
  return db.transaction(async (tx) => {
    const token = typeof p.refresh_token === 'string' ? p.refresh_token : '';
    if (!REFRESH_TOKEN.test(token)) throw new OAuthError('invalid_grant', 'Invalid refresh token');
    const { rows } = await tx.query<{ id: number; client_id: string; can_write: boolean; status: string }>(
      `SELECT c.id, c.client_id, c.can_write, u.status FROM mcp_connections c JOIN users u ON u.id = c.user_id
        WHERE c.refresh_hash = $1 AND c.revoked_at IS NULL AND c.refresh_expires_at > now() FOR UPDATE OF c`,
      [hashToken(token)],
    );
    const c = rows[0];
    if (!c || c.status !== 'active') throw new OAuthError('invalid_grant', 'The refresh token is invalid, expired or revoked');
    if (p.client_id !== undefined && p.client_id !== c.client_id) throw new OAuthError('invalid_grant', 'The refresh token was issued to another client');
    const access = random(ACCESS_PREFIX);
    const refresh = random(REFRESH_PREFIX);
    await tx.query(
      `UPDATE mcp_connections SET access_hash = $2, access_expires_at = now() + make_interval(secs => $3), refresh_hash = $4, refresh_expires_at = now() + make_interval(days => $5)
        WHERE id = $1`,
      [c.id, hashToken(access), ACCESS_TTL_SECONDS, hashToken(refresh), REFRESH_TTL_DAYS],
    );
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope: scopeOf(c.can_write) };
  });
}

/** RFC 7009: an access or refresh token's connection is revoked; an unknown token is not an error. */
export async function revokeByToken(db: Database, token: unknown, client: string): Promise<void> {
  if (typeof token !== 'string' || !(ACCESS_TOKEN.test(token) || REFRESH_TOKEN.test(token))) return;
  const h = hashToken(token);
  const { rows } = await db.query<{ id: number; user_id: number }>(
    'UPDATE mcp_connections SET revoked_at = now() WHERE (access_hash = $1 OR refresh_hash = $1) AND revoked_at IS NULL RETURNING id, user_id',
    [h],
  );
  if (rows[0]) await logSecurityEvent(db, { kind: 'mcp_revoked', userId: rows[0].user_id, client, detail: { connectionId: rows[0].id, by: 'client' } });
}

// ---------------------------------------------------------------- connections (the app's page)

interface ConnectionRow {
  id: number;
  kind: 'oauth' | 'token';
  name: string;
  can_write: boolean;
  created_at: Date;
  last_used_at: Date | null;
  expires_at: Date;
}

const toConnection = (r: ConnectionRow): McpConnection => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  canWrite: r.can_write,
  createdAt: new Date(r.created_at).toISOString(),
  lastUsedAt: r.last_used_at ? new Date(r.last_used_at).toISOString() : null,
  expiresAt: new Date(r.expires_at).toISOString(),
});

const CONNECTION_COLUMNS = 'id, kind, name, can_write, created_at, last_used_at, coalesce(refresh_expires_at, access_expires_at) AS expires_at';

/** The account's working connections, newest first (never a token). */
export async function listConnections(q: Queryable, userId: number): Promise<McpConnection[]> {
  const { rows } = await q.query<ConnectionRow>(
    `SELECT ${CONNECTION_COLUMNS} FROM mcp_connections
      WHERE user_id = $1 AND revoked_at IS NULL AND coalesce(refresh_expires_at, access_expires_at) > now() ORDER BY created_at DESC, id DESC`,
    [userId],
  );
  return rows.map(toConnection);
}

/** A personal access token for a client that takes an Authorization header — shown once. */
export function createPersonalToken(db: Database, userId: number, input: McpTokenCreate, client: string): Promise<McpTokenCreated> {
  return db.transaction(async (tx) => {
    // Serialises concurrent creations of one account, so the limit holds.
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    await assertRoom(tx, userId);
    const token = random(ACCESS_PREFIX);
    const { rows } = await tx.query<ConnectionRow>(
      `INSERT INTO mcp_connections (user_id, kind, name, can_write, access_hash, access_expires_at)
       VALUES ($1, 'token', $2, $3, $4, now() + make_interval(days => $5)) RETURNING ${CONNECTION_COLUMNS}`,
      [userId, input.name, input.canWrite, hashToken(token), input.days],
    );
    const connection = toConnection(rows[0]!);
    await logSecurityEvent(tx, { kind: 'mcp_token_created', userId, client, detail: { connectionId: connection.id, write: input.canWrite, days: input.days } });
    return { connection, token };
  });
}

export async function setWrite(q: Queryable, userId: number, id: number, canWrite: boolean, client: string): Promise<McpConnection> {
  const { rows } = await q.query<ConnectionRow>(
    `UPDATE mcp_connections SET can_write = $3 WHERE user_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING ${CONNECTION_COLUMNS}`,
    [userId, id, canWrite],
  );
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'الاتصال غير موجود');
  await logSecurityEvent(q, { kind: 'mcp_permission_changed', userId, client, detail: { connectionId: id, write: canWrite } });
  return toConnection(rows[0]);
}

/** Disconnect one of the account's clients. Another account's connection simply isn't found. */
export async function revokeConnection(q: Queryable, userId: number, id: number, client: string): Promise<void> {
  const { rows } = await q.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING 1', [userId, id]);
  if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'الاتصال غير موجود');
  await logSecurityEvent(q, { kind: 'mcp_revoked', userId, client, detail: { connectionId: id, by: 'user' } });
}

export async function revokeAll(q: Queryable, userId: number, client: string): Promise<number> {
  const { rows } = await q.query('UPDATE mcp_connections SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING 1', [userId]);
  if (rows.length) await logSecurityEvent(q, { kind: 'mcp_revoked', userId, client, detail: { count: rows.length, by: 'user' } });
  return rows.length;
}

// ---------------------------------------------------------------- requests

export interface McpCaller extends ResolvedSession {
  connectionId: number;
  canWrite: boolean;
  clientName: string;
}

export type ResolveResult = { ok: true; caller: McpCaller } | { ok: false; reason: 'missing' | 'invalid' | 'expired' | 'revoked' | 'inactive' };

/**
 * The account behind an access token. Refuses a missing, malformed, unknown,
 * expired or revoked token and a suspended account; last use is refreshed at
 * most every few minutes. (The Pro plan is checked by the caller.)
 */
export async function resolveAccessToken(db: Database, token: string | undefined): Promise<ResolveResult> {
  if (!token) return { ok: false, reason: 'missing' };
  if (!ACCESS_TOKEN.test(token)) return { ok: false, reason: 'invalid' };
  const h = hashToken(token);
  const { rows } = await db.query<{
    id: number;
    user_id: number;
    name: string;
    can_write: boolean;
    expired: boolean;
    revoked: boolean;
    stale: boolean;
    role: ResolvedSession['role'];
    status: string;
    email: string;
    full_name: string | null;
    currency_code: string | null;
    language: string | null;
  }>(
    `SELECT c.id, c.user_id, c.name, c.can_write, c.access_expires_at <= now() AS expired, c.revoked_at IS NOT NULL AS revoked,
            c.last_used_at IS NULL OR c.last_used_at < now() - interval '5 minutes' AS stale,
            u.role, u.status, u.email, coalesce(u.full_name, u.display_name) AS full_name, st.currency_code, to_jsonb(st) ->> 'language' AS language
       FROM mcp_connections c JOIN users u ON u.id = c.user_id LEFT JOIN settings st ON st.user_id = c.user_id
      WHERE c.access_hash = $1`,
    [h],
  );
  const r = rows[0];
  if (!r) return { ok: false, reason: 'invalid' };
  if (r.revoked) return { ok: false, reason: 'revoked' };
  if (r.expired) return { ok: false, reason: 'expired' };
  if (r.status !== 'active') return { ok: false, reason: 'inactive' };
  if (r.stale) await db.query('UPDATE mcp_connections SET last_used_at = now() WHERE id = $1', [r.id]);
  return {
    ok: true,
    caller: {
      userId: r.user_id,
      sessionId: 0,
      tokenHash: h,
      // A token of an AI client never reaches admin routes; it proves no second factor.
      mfaAt: null,
      role: r.role,
      email: r.email,
      name: r.full_name,
      display: displayOf(r),
      connectionId: r.id,
      canWrite: r.can_write,
      clientName: r.name,
    },
  };
}
