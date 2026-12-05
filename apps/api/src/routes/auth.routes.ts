/**
 * Account routes. Public: register, login, logout, session, forgot/reset
 * password. Signed-in (own account only — the id comes from the session):
 * GET/PATCH /api/account, PATCH /api/account/name, POST /api/account/change-password.
 */
import {
  avatarUploadSchema,
  changePasswordSchema,
  deleteAccountSchema,
  idParamSchema,
  loginMfaSchema,
  mfaDisableSchema,
  mfaEnableSchema,
  mfaRecoveryCodesSchema,
  mfaSetupSchema,
  mfaVerifySchema,
  verifyEmailSchema,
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
import { KNOWN_DEVICE_COOKIE, SESSION_COOKIE, clearedSessionCookie, knownDeviceCookie, readCookie, sessionCookie } from '../lib/auth';
import { HttpError } from '../lib/errors';
import { clientContext } from '../lib/device';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as auth from '../services/auth.service';
import * as avatar from '../services/avatar.service';
import * as mfa from '../services/mfa.service';
import { EXTENSION, uploadHeaders } from '../lib/image-upload';
import { deliverEmails } from '../services/email-delivery.service';

/** Route config flags read by the authentication hook in app.ts. */
export const PUBLIC = { config: { public: true } } as const;
/** Signed-in, but works on the account itself (auth tables), not inside the user's data scope. */
export const ACCOUNT = { config: { tenant: false } } as const;

export interface AuthRouteDeps extends auth.AuthDeps {
  secureCookies: boolean;
  /** Administrators must use two-factor sign-in (shown on the account's two-factor card). */
  adminMfaRequired?: boolean;
}

/** Rate-limited public route (keyed by client address). */
const limited = (bucket: 'resetSubmit' | 'verifyEmailSubmit' | 'mfaSubmit') => ({ config: { public: true, rateLimit: bucket } }) as const;

const signedOut: SessionState = { authenticated: false, user: null };

function requireUser(req: FastifyRequest) {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth;
}

export function authRoutes(app: FastifyInstance, deps: AuthRouteDeps) {
  const { db, secureCookies } = deps;
  // The session cookie first (tests and clients read it as the first Set-Cookie), then this device's sign-in cookie.
  const setSession = (reply: FastifyReply, token: string, deviceToken: string) =>
    reply.header('Set-Cookie', [sessionCookie(token, secureCookies), knownDeviceCookie(deviceToken, secureCookies)]);
  const client = (req: FastifyRequest) => req.ip || 'unknown';
  /**
   * Email this account's new notices (welcome, security) right away, to its own
   * address only. A failure never fails the request; the daily job retries
   * anything still pending.
   */
  const emailNow = async (req: FastifyRequest, userId: number) => {
    const onError = (err: unknown) => req.log.error({ err }, 'Notification email failed');
    await deliverEmails(db, deps.mailer, deps.appUrl, { userId, limit: 5, dailyLimit: deps.mailDailyLimit, timeBudgetMs: 8_000, onError }).catch(onError);
  };

  /** Who is signed in (never fails: a missing or expired session is simply "signed out"). */
  app.get('/api/auth/session', PUBLIC, async (req): Promise<{ data: SessionState }> => {
    const session = await auth.resolveSession(db, readCookie(req.headers.cookie, SESSION_COOKIE), deps.sessionIdleDays);
    if (!session) return { data: signedOut };
    return { data: { authenticated: true, user: await auth.getProfile(db, session.userId) } };
  });

  app.post('/api/auth/register', PUBLIC, async (req, reply) => {
    const input = validate(registerSchema, req.body);
    const { user, token, deviceToken } = await auth.register(deps, input, client(req), clientContext(req));
    await emailNow(req, user.id);
    setSession(reply, token, deviceToken);
    return reply.status(201).send({ data: { authenticated: true, user } satisfies SessionState });
  });

  app.post('/api/auth/login', PUBLIC, async (req, reply) => {
    const input = validate(loginSchema, req.body);
    const result = await auth.login(deps, input, client(req), clientContext(req), readCookie(req.headers.cookie, KNOWN_DEVICE_COOKIE));
    // Two-factor sign-in: the password was right, but no session exists until the code is given (POST /api/auth/mfa).
    if (result.kind === 'mfa') return { data: { authenticated: false, user: null, mfaChallenge: result.challenge } satisfies SessionState };
    const { user, token, deviceToken } = result;
    await emailNow(req, user.id);
    setSession(reply, token, deviceToken);
    return { data: { authenticated: true, user } satisfies SessionState };
  });

  /** The sign-in's second step (two-factor accounts): the challenge and the authenticator's code or a recovery code. */
  app.post('/api/auth/mfa', limited('mfaSubmit'), async (req, reply) => {
    const input = validate(loginMfaSchema, req.body);
    const { user, token, deviceToken } = await auth.completeMfaSignIn(deps, input, client(req), clientContext(req), readCookie(req.headers.cookie, KNOWN_DEVICE_COOKIE));
    await logSecurityEvent(db, { kind: 'mfa_login_succeeded', userId: user.id, client: client(req), detail: { recovery: !!input.recoveryCode } });
    await emailNow(req, user.id);
    setSession(reply, token, deviceToken);
    return { data: { authenticated: true, user } satisfies SessionState };
  });

  app.post('/api/auth/logout', PUBLIC, async (req, reply) => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE);
    const session = await auth.resolveSession(db, token, deps.sessionIdleDays);
    await auth.endSession(db, token);
    if (session) await logSecurityEvent(db, { kind: 'logout', userId: session.userId, client: client(req) });
    reply.header('Set-Cookie', clearedSessionCookie(secureCookies));
    return { data: signedOut };
  });

  /** Same answer whether or not the email has an account. */
  app.post('/api/auth/forgot-password', PUBLIC, async (req) => {
    const { email } = validate(forgotPasswordSchema, req.body);
    await auth.requestPasswordReset(deps, email, client(req), (err) => req.log.error({ err }, 'Password reset email failed'));
    return { data: { sent: true } };
  });

  app.post('/api/auth/reset-password/check', limited('resetSubmit'), async (req) => {
    const { token } = validate(z.object({ token: resetTokenField }), req.body);
    await auth.checkResetToken(deps, token);
    return { data: { valid: true } };
  });

  app.post('/api/auth/reset-password', limited('resetSubmit'), async (req) => {
    const { token, password } = validate(resetPasswordSchema, req.body);
    const { userId } = await auth.resetPassword(deps, token, password);
    await emailNow(req, userId);
    return { data: { reset: true } };
  });

  /** Confirm an email from the link (token in the body; it travelled in the URL fragment). */
  app.post('/api/auth/verify-email', limited('verifyEmailSubmit'), async (req) => {
    const { token } = validate(verifyEmailSchema, req.body);
    return { data: await auth.verifyEmail(deps, token, client(req)) };
  });

  // ---------------------------------------------------------------- the signed-in account

  app.get('/api/account', ACCOUNT, async (req) => ({ data: await auth.getProfile(db, requireUser(req).userId) }));

  app.patch('/api/account', ACCOUNT, async (req) => {
    const { phone, currentPassword } = validate(profileUpdateSchema, req.body);
    const { userId } = requireUser(req);
    const data = await auth.updatePhone(deps, userId, phone, currentPassword);
    await emailNow(req, userId);
    return { data };
  });

  // ---------------------------------------------------------------- profile photo

  /**
   * The account's own photo (never cached, like every API response). The ?v= in the URL is the
   * profile's avatarVersion, so an image element shows a new photo as soon as it is uploaded.
   */
  app.get('/api/account/avatar', ACCOUNT, async (req, reply) => {
    const photo = await avatar.getAvatar(db, requireUser(req).userId);
    return reply.headers(uploadHeaders(photo.type, `avatar.${EXTENSION[photo.type]}`)).send(photo.data);
  });
  /**
   * Another member's photo, for the leaderboards: by the photo's random public key (a new one on every
   * upload), to signed-in members only — never by user id, and never anything but the photo.
   */
  app.get('/api/avatars/:key', ACCOUNT, async (req, reply) => {
    requireUser(req);
    const photo = await avatar.getPublicAvatar(db, String((req.params as { key: string }).key));
    return reply.headers(uploadHeaders(photo.type, `avatar.${EXTENSION[photo.type]}`)).send(photo.data);
  });
  app.put('/api/account/avatar', { ...ACCOUNT, bodyLimit: 512 * 1024 }, async (req) => {
    const { userId } = requireUser(req);
    await avatar.setAvatar(db, userId, validate(avatarUploadSchema, req.body));
    return { data: await auth.getProfile(db, userId) };
  });
  app.delete('/api/account/avatar', ACCOUNT, async (req) => {
    const { userId } = requireUser(req);
    await avatar.deleteAvatar(db, userId);
    return { data: await auth.getProfile(db, userId) };
  });

  /** Name (the user comes from the session; nothing else can be changed here). */
  app.patch('/api/account/name', ACCOUNT, async (req) => ({
    data: await auth.updateName(db, requireUser(req).userId, validate(nameUpdateSchema, req.body)),
  }));

  app.post('/api/account/change-password', ACCOUNT, async (req) => {
    const { userId, tokenHash } = requireUser(req);
    const input = validate(changePasswordSchema, req.body);
    const data = await auth.changePassword(deps, userId, tokenHash, input);
    await emailNow(req, userId);
    return { data };
  });

  /** Send (or resend) the verification link for the account's email. */
  app.post('/api/account/email-verification', ACCOUNT, async (req) => ({
    data: await auth.sendEmailVerification(deps, requireUser(req).userId, client(req)),
  }));

  /** Active sessions of this account (device, place, last use — never tokens). */
  app.get('/api/account/sessions', ACCOUNT, async (req) => {
    const { userId, tokenHash } = requireUser(req);
    return { data: await auth.listSessions(db, userId, tokenHash, deps.sessionIdleDays) };
  });

  /** Sign out one of this account's sessions (another account's session id is simply not found). */
  app.delete('/api/account/sessions/:id', { config: { tenant: false, rateLimit: 'sessions' } }, async (req, reply) => {
    const { userId, tokenHash } = requireUser(req);
    const { current } = await auth.revokeSession(db, userId, validate(idParamSchema, req.params).id, tokenHash, client(req));
    if (current) reply.header('Set-Cookie', clearedSessionCookie(secureCookies));
    return { data: { revoked: true, signedOut: current } };
  });

  /** Sign out every other device. */
  app.post('/api/account/sessions/revoke-others', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    const { userId, tokenHash } = requireUser(req);
    return { data: await auth.revokeOtherSessions(db, userId, tokenHash, client(req)) };
  });

  // ---------------------------------------------------------------- two-factor sign-in (migration 0125)

  app.get('/api/account/mfa', ACCOUNT, async (req) => {
    const me = requireUser(req);
    return { data: await mfa.status(db, me.userId, !!deps.adminMfaRequired && me.role === 'admin') };
  });
  /** Enrolment, step 1 (the password again): the secret for the authenticator app. */
  app.post('/api/account/mfa/setup', ACCOUNT, async (req) => {
    const me = requireUser(req);
    const { password } = validate(mfaSetupSchema, req.body);
    return { data: await mfa.setup(db, me.userId, me.email, password, deps.rateLimits) };
  });
  /** Enrolment, step 2: a first code; answers with the recovery codes (shown once). Other sessions are signed out. */
  app.post('/api/account/mfa/enable', ACCOUNT, async (req) => {
    const me = requireUser(req);
    const { code } = validate(mfaEnableSchema, req.body);
    const data = await mfa.enable(db, me.userId, me.tokenHash, code, client(req), deps.rateLimits);
    await emailNow(req, me.userId);
    return { data };
  });
  app.post('/api/account/mfa/disable', ACCOUNT, async (req) => {
    const me = requireUser(req);
    const { password, ...factor } = validate(mfaDisableSchema, req.body);
    await mfa.disable(db, me.userId, password, factor, client(req), deps.rateLimits);
    await emailNow(req, me.userId);
    return { data: await mfa.status(db, me.userId, !!deps.adminMfaRequired && me.role === 'admin') };
  });
  app.post('/api/account/mfa/recovery-codes', ACCOUNT, async (req) => {
    const me = requireUser(req);
    const { password, ...factor } = validate(mfaRecoveryCodesSchema, req.body);
    return { data: await mfa.renewRecoveryCodes(db, me.userId, password, factor, client(req), deps.rateLimits) };
  });
  /** Re-check the second factor for this session (administrators' sensitive actions ask for it). */
  app.post('/api/account/mfa/verify', ACCOUNT, async (req) => {
    const me = requireUser(req);
    return { data: await mfa.verifySession(db, me.userId, me.tokenHash, validate(mfaVerifySchema, req.body), client(req), deps.rateLimits) };
  });

  /** Permanently delete this account and all of its data (password + typed confirmation). */
  app.post('/api/account/delete', ACCOUNT, async (req, reply) => {
    const { password } = validate(deleteAccountSchema, req.body);
    await auth.deleteAccount(deps, requireUser(req).userId, password, client(req));
    reply.header('Set-Cookie', clearedSessionCookie(secureCookies));
    return { data: signedOut };
  });
}
