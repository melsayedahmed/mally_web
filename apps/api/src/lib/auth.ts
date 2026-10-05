/**
 * Single-owner password protection for a hosted deployment.
 *
 * Signing in with APP_PASSWORD sets an HttpOnly, SameSite=Strict session
 * cookie holding an expiry and an HMAC signature (SESSION_SECRET). Nothing is
 * stored server-side, so it works across serverless instances. The signature
 * also covers a fingerprint of the password: changing APP_PASSWORD (or
 * SESSION_SECRET) signs every existing session out.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'pfm_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

const sha256 = (value: string) => createHash('sha256').update(value).digest();

function signature(secret: string, password: string, expiresAt: number): string {
  return createHmac('sha256', secret).update(`v1.${expiresAt}.`).update(sha256(password)).digest('base64url');
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Constant-time password comparison (hashing first equalizes lengths). */
export function passwordMatches(candidate: string, password: string): boolean {
  return safeEqual(sha256(candidate), sha256(password));
}

export function createSessionToken(secret: string, password: string, now = Date.now()): string {
  const expiresAt = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
  return `v1.${expiresAt}.${signature(secret, password, expiresAt)}`;
}

export function isValidSessionToken(token: string | undefined, secret: string, password: string, now = Date.now()): boolean {
  const match = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token ?? '');
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (expiresAt * 1000 <= now) return false;
  return safeEqual(Buffer.from(match[2]!), Buffer.from(signature(secret, password, expiresAt)));
}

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

export function clearedSessionCookie(secure: boolean): string {
  return `${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}
