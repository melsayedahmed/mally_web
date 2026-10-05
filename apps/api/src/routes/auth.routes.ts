import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthConfig } from '../config';
import type { Database } from '../db/client';
import {
  SESSION_COOKIE,
  clearedSessionCookie,
  createSessionToken,
  isValidSessionToken,
  passwordMatches,
  readCookie,
  sessionCookie,
} from '../lib/auth';
import { validate } from '../lib/validate';

/** Failed attempts allowed per client address within 15 minutes before sign-in is refused. */
export const MAX_FAILED_LOGINS = 10;

const loginSchema = z.object({ password: z.string().min(1, 'أدخل كلمة المرور').max(512) });

/** Routes reachable without a session. */
export const PUBLIC_API_PATHS: ReadonlySet<string> = new Set(['/api/health', '/api/auth/session', '/api/auth/login', '/api/auth/logout']);

export interface AuthRouteOptions {
  /** Pause after a wrong password, slowing down guessing (ms). */
  failureDelayMs?: number;
}

export function isAuthenticated(req: FastifyRequest, auth: AuthConfig): boolean {
  return isValidSessionToken(readCookie(req.headers.cookie, SESSION_COOKIE), auth.secret, auth.password);
}

/** onRequest guard: every API path except the public ones needs a valid session. */
export function requireSession(auth: AuthConfig) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/api/') || PUBLIC_API_PATHS.has(path)) return;
    if (!isAuthenticated(req, auth)) {
      return reply.status(401).send({ error: { code: 'UNAUTHORIZED', message: 'انتهت الجلسة، سجّل الدخول مرة أخرى' } });
    }
  };
}

export function authRoutes(app: FastifyInstance, db: Database, auth: AuthConfig | null, { failureDelayMs = 800 }: AuthRouteOptions = {}) {
  /** Whether a password is required and whether this browser is signed in. */
  app.get('/api/auth/session', async (req) => ({
    data: { required: auth !== null, authenticated: auth === null || isAuthenticated(req, auth) },
  }));

  app.post('/api/auth/login', async (req, reply) => {
    if (!auth) return { data: { required: false, authenticated: true } };
    const { password } = validate(loginSchema, req.body);
    const client = req.ip || 'unknown';

    await db.query(`DELETE FROM login_attempts WHERE attempted_at < now() - interval '1 day'`);
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM login_attempts WHERE client = $1 AND attempted_at > now() - interval '15 minutes'`,
      [client],
    );
    if ((rows[0]?.n ?? 0) >= MAX_FAILED_LOGINS) {
      return reply.status(429).send({ error: { code: 'TOO_MANY_ATTEMPTS', message: 'محاولات خاطئة كثيرة، حاول مرة أخرى بعد ١٥ دقيقة' } });
    }

    if (!passwordMatches(password, auth.password)) {
      await db.query('INSERT INTO login_attempts (client) VALUES ($1)', [client]);
      if (failureDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, failureDelayMs));
      const message = 'كلمة المرور غير صحيحة';
      return reply.status(401).send({ error: { code: 'INVALID_PASSWORD', message, fields: { password: message } } });
    }

    await db.query('DELETE FROM login_attempts WHERE client = $1', [client]);
    reply.header('Set-Cookie', sessionCookie(createSessionToken(auth.secret, auth.password), auth.secureCookies));
    return { data: { required: true, authenticated: true } };
  });

  app.post('/api/auth/logout', async (_req, reply) => {
    reply.header('Set-Cookie', clearedSessionCookie(auth?.secureCookies ?? false));
    return { data: { required: auth !== null, authenticated: auth === null } };
  });
}
