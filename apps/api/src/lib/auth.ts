/**
 * Credentials and session primitives.
 *
 * - Passwords: scrypt (memory-hard) with a per-password random salt; the
 *   parameters are stored with the hash so they can be raised later.
 *   Plain-text passwords are never stored or logged.
 * - Session and reset tokens: 256-bit random values. The browser/email gets
 *   the token; the database stores only its SHA-256 hash, so a leaked
 *   database row can't be used to sign in or reset a password.
 * - Session cookie: HttpOnly (no JavaScript access), SameSite=Strict (not sent
 *   on cross-site requests), Secure in production, scoped to /api.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'pfm_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
export const RESET_TOKEN_TTL_MINUTES = 60;

// OWASP Password Storage: scrypt N=2^15 (32 MiB), r=8, p=3 — equivalent to N=2^17, r=8, p=1 at a
// quarter of the memory per attempt (security audit SEC-14; was p=1). Older hashes keep working
// and are upgraded on the next successful sign-in (needsRehash).
export const SCRYPT = { N: 1 << 15, r: 8, p: 3, keylen: 64, maxmem: 96 * 1024 * 1024 } as const;

function scryptAsync(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, keylen, { N, r, p, maxmem: SCRYPT.maxmem }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** "scrypt$N$r$p$salt$hash" (base64url). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split('$');
  if (algo !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64url'), Number(n), Number(r), Number(p), expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A stored hash made with weaker (or different) parameters than today's: re-hash it at the next sign-in. */
export function needsRehash(stored: string): boolean {
  const [algo, n, r, p] = stored.split('$');
  return algo !== 'scrypt' || Number(n) < SCRYPT.N || Number(r) < SCRYPT.r || Number(p) < SCRYPT.p;
}

let dummyHash: Promise<string> | undefined;
/**
 * Check a password against a throwaway hash. Used when the email is unknown so
 * a failed sign-in takes as long as a real one (no account enumeration by timing).
 */
export async function burnPasswordCheck(password: string): Promise<false> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummyHash);
  return false;
}

/** A new random token (sent to the browser / email) and the hash stored in the database. */
export function newToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Value of one cookie from a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return undefined;
}

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? '; Secure' : ''}`;
}

/**
 * The "known device" cookie (migration 0121): a random token left by a successful sign-in, sent back only to
 * /api/auth (never to data routes, never readable by JavaScript). It lets this device sign in while strangers'
 * failures have throttled the account's email (lib/rate-limit.ts, loginEmail).
 */
export const KNOWN_DEVICE_COOKIE = 'pfm_device';
export const KNOWN_DEVICE_TTL_SECONDS = 365 * 24 * 60 * 60;

export function knownDeviceCookie(token: string, secure: boolean): string {
  return `${KNOWN_DEVICE_COOKIE}=${token}; Path=/api/auth; HttpOnly; SameSite=Strict; Max-Age=${KNOWN_DEVICE_TTL_SECONDS}${secure ? '; Secure' : ''}`;
}

export function clearedSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}
