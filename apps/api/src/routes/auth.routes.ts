/**
 * Account routes. Public: register, login, logout, session, forgot/reset
 * password. Signed-in (own account only — the id comes from the session):
 * GET/PATCH /api/account, PATCH /api/account/name, POST /api/account/change-password.
 */
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  nameUpdateSchema,
  profileUpdateSchema,
  registerSchema,
  resetPasswordSchema,
  resetTokenField,
  type SessionState,
} from '@pfm/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SESSION_COOKIE, clearedSessionCookie, readCookie, sessionCookie } from '../lib/auth';
import { HttpError } from '../lib/errors';
import { clientContext } from '../lib/device';
import { validate } from '../lib/validate';
import * as auth from '../services/auth.service';

/** Route config flags read by the authentication hook in app.ts. */
export const PUBLIC = { config: { public: true } } as const;
/** Signed-in, but works on the account itself (auth tables), not inside the user's data scope. */
export const ACCOUNT = { config: { tenant: false } } as const;

export interface AuthRouteDeps extends auth.AuthDeps {
  secureCookies: boolean;
}

const signedOut: SessionState = { authenticated: false, user: null };

function requireUser(req: FastifyRequest) {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth;
}

export function authRoutes(app: FastifyInstance, deps: AuthRouteDeps) {
  const { db, secureCookies } = deps;
  const setSession = (reply: FastifyReply, token: string) => reply.header('Set-Cookie', sessionCookie(token, secureCookies));
  const client = (req: FastifyRequest) => req.ip || 'unknown';

  /** Who is signed in (never fails: a missing or expired session is simply "signed out"). */
  app.get('/api/auth/session', PUBLIC, async (req): Promise<{ data: SessionState }> => {
    const session = await auth.resolveSession(db, readCookie(req.headers.cookie, SESSION_COOKIE));
    if (!session) return { data: signedOut };
    return { data: { authenticated: true, user: await auth.getProfile(db, session.userId) } };
  });

  app.post('/api/auth/register', PUBLIC, async (req, reply) => {
    const input = validate(registerSchema, req.body);
    const { user, token } = await auth.register(deps, input, client(req));
    setSession(reply, token);
    return reply.status(201).send({ data: { authenticated: true, user } satisfies SessionState });
  });

  app.post('/api/auth/login', PUBLIC, async (req, reply) => {
    const input = validate(loginSchema, req.body);
    const { user, token } = await auth.login(deps, input, client(req), clientContext(req));
    setSession(reply, token);
    return { data: { authenticated: true, user } satisfies SessionState };
  });

  app.post('/api/auth/logout', PUBLIC, async (req, reply) => {
    await auth.endSession(db, readCookie(req.headers.cookie, SESSION_COOKIE));
    reply.header('Set-Cookie', clearedSessionCookie(secureCookies));
    return { data: signedOut };
  });

  /** Same answer whether or not the email has an account. */
  app.post('/api/auth/forgot-password', PUBLIC, async (req) => {
    const { email } = validate(forgotPasswordSchema, req.body);
    await auth.requestPasswordReset(deps, email, client(req), (err) => req.log.error({ err }, 'Password reset email failed'));
    return { data: { sent: true } };
  });

  app.post('/api/auth/reset-password/check', PUBLIC, async (req) => {
    const { token } = validate(z.object({ token: resetTokenField }), req.body);
    await auth.checkResetToken(deps, token);
    return { data: { valid: true } };
  });

  app.post('/api/auth/reset-password', PUBLIC, async (req) => {
    const { token, password } = validate(resetPasswordSchema, req.body);
    await auth.resetPassword(deps, token, password);
    return { data: { reset: true } };
  });

  // ---------------------------------------------------------------- the signed-in account

  app.get('/api/account', ACCOUNT, async (req) => ({ data: await auth.getProfile(db, requireUser(req).userId) }));

  app.patch('/api/account', ACCOUNT, async (req) => {
    const { phone } = validate(profileUpdateSchema, req.body);
    return { data: await auth.updatePhone(db, requireUser(req).userId, phone) };
  });

  /** Name (the user comes from the session; nothing else can be changed here). */
  app.patch('/api/account/name', ACCOUNT, async (req) => ({
    data: await auth.updateName(db, requireUser(req).userId, validate(nameUpdateSchema, req.body)),
  }));

  app.post('/api/account/change-password', ACCOUNT, async (req) => {
    const { userId, tokenHash } = requireUser(req);
    const input = validate(changePasswordSchema, req.body);
    return { data: await auth.changePassword(deps, userId, tokenHash, input) };
  });
}
