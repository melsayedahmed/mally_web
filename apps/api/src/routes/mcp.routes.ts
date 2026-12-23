/**
 * Remote MCP server (Pro) and its OAuth 2.1 authorization server.
 *
 * AI clients (bearer only — no cookie is ever read here):
 *   POST /api/mcp                                   MCP, Streamable HTTP (stateless, JSON responses)
 *   GET  /.well-known/oauth-protected-resource[/api/mcp]   RFC 9728 metadata
 *   GET  /.well-known/oauth-authorization-server    RFC 8414 metadata (also served as openid-configuration)
 *   POST /api/oauth/register                        RFC 7591 dynamic client registration (public clients)
 *   POST /api/oauth/token                           authorization_code (PKCE S256) / refresh_token
 *   POST /api/oauth/revoke                          RFC 7009
 * The signed-in app (session cookie):
 *   GET  /api/oauth/authorize/info                  what the consent page shows (/oauth/authorize)
 *   POST /api/oauth/authorize                       approve / deny → where to send the browser
 *   GET  /api/account/mcp                           status, endpoint and connections
 *   POST /api/account/mcp/tokens                    a personal access token, shown once
 *   PATCH/DELETE /api/account/mcp/connections/:id   allow writes / disconnect
 *   DELETE /api/account/mcp/connections             disconnect every client
 */
import { idParamSchema, MCP_PATH, MCP_SCOPES, type McpAuthorizeInfo, type McpStatus, mcpAuthorizeSchema, mcpConnectionUpdateSchema, mcpTokenCreateSchema, FinancialRuleError, today, t } from '@pfm/shared';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { IncomingMessage } from 'node:http';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { type RateLimits, consume } from '../lib/rate-limit';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import type { MarketData } from '../market-data/provider';
import * as auth from '../mcp/auth';
import { registerTools } from '../mcp/tools';
import { planState } from '../services/billing.service';
import { bearerToken } from '../services/devices.service';

export interface McpRouteOptions {
  db: Database;
  /** The app's public origin: the OAuth issuer and the resource's origin. */
  appUrl: string;
  rateLimits: RateLimits;
  marketData: MarketData;
}

const PRO_REQUIRED = 'خادم MCP متاح لمشتركي Pro فقط. اشترك في Pro من صفحة «الاشتراك» لربط حسابك بعملاء الذكاء الاصطناعي.';

const INSTRUCTIONS = [
  "This server is the user's own personal-finance account (the app «مالي»). Every tool works only on that account.",
  'Read tools are safe to call. Amounts are strings with two decimals in the currency given; never add amounts of different currencies together.',
  'Writing is two steps: a prepare_* tool checks the request with the app\'s rules and returns a preview and a confirmation_id — nothing is saved.',
  'Show the preview to the user and call confirm_action only after the user explicitly approves it in this conversation; otherwise call cancel_action. Never confirm on your own initiative.',
  'If a tool answers needs_more_information, ask the user the question (with the options) instead of guessing.',
  'Stocks: get_portfolio, get_stock_report and get_market_intelligence read the user\'s portfolios, reports and market data — information, not investment advice. Prepare a trade, price or dividend only when the user says it happened (or gives the price); never suggest or record trades on your own.',
].join('\n');

export function mcpRoutes(app: FastifyInstance, { db, appUrl, rateLimits, marketData }: McpRouteOptions) {
  const origin = appUrl.replace(/\/+$/, '');
  const resource = `${origin}${MCP_PATH}`;
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
  const client = (req: FastifyRequest) => req.ip || 'unknown';

  // OAuth sends application/x-www-form-urlencoded bodies.
  if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 16 * 1024 }, (_req, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(body as string)));
    });
  }

  const oauthError = (reply: FastifyReply, err: unknown) => {
    if (err instanceof auth.OAuthError) return reply.status(err.status).header('Cache-Control', 'no-store').send({ error: err.error, error_description: err.description });
    throw err;
  };
  const body = (req: FastifyRequest) => (req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {});

  // ------------------------------------------------------------------ discovery

  const protectedResource = () => ({
    resource,
    authorization_servers: [origin],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Mally — personal finance',
  });
  const authorizationServer = () => ({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/api/oauth/token`,
    registration_endpoint: `${origin}/api/oauth/register`,
    revocation_endpoint: `${origin}/api/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [...MCP_SCOPES],
  });
  for (const path of ['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${MCP_PATH}`]) {
    app.get(path, { config: { public: true } }, async () => protectedResource());
  }
  for (const path of ['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
    app.get(path, { config: { public: true } }, async () => authorizationServer());
  }

  // ------------------------------------------------------------------ OAuth endpoints for clients

  app.post('/api/oauth/register', { config: { public: true, bearer: true, rateLimit: 'oauth' } }, async (req, reply) => {
    try {
      return reply.status(201).header('Cache-Control', 'no-store').send(await auth.registerClient(db, req.body, client(req)));
    } catch (err) {
      return oauthError(reply, err);
    }
  });

  app.post('/api/oauth/token', { config: { public: true, bearer: true, rateLimit: 'oauthToken' } }, async (req, reply) => {
    const p = body(req);
    try {
      if (p.grant_type === 'authorization_code') return reply.header('Cache-Control', 'no-store').send(await auth.exchangeCode(db, p, client(req)));
      if (p.grant_type === 'refresh_token') return reply.header('Cache-Control', 'no-store').send(await auth.refreshTokens(db, p));
      throw new auth.OAuthError('unsupported_grant_type', 'Supported: authorization_code, refresh_token');
    } catch (err) {
      return oauthError(reply, err);
    }
  });

  app.post('/api/oauth/revoke', { config: { public: true, bearer: true, rateLimit: 'oauthToken' } }, async (req, reply) => {
    await auth.revokeByToken(db, body(req).token, client(req));
    return reply.status(200).send({});
  });

  // ------------------------------------------------------------------ consent (the signed-in app)

  /** The authorization request, checked before anything is shown or a browser is sent anywhere. */
  async function checkRequest(p: Record<string, unknown>) {
    const c = await auth.getClient(db, p.client_id);
    if (!c) throw new HttpError(400, 'VALIDATION_ERROR', t('تطبيق الذكاء الاصطناعي غير مسجل — أعد إضافة الخادم من التطبيق'));
    if (typeof p.redirect_uri !== 'string' || !auth.redirectMatches(c, p.redirect_uri)) throw new HttpError(400, 'VALIDATION_ERROR', t('عنوان الرجوع غير مسجل لهذا التطبيق'));
    if (p.response_type !== 'code') throw new HttpError(400, 'VALIDATION_ERROR', t('طلب الربط غير مدعوم (response_type)'));
    if (p.code_challenge_method !== 'S256' || typeof p.code_challenge !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(p.code_challenge)) {
      throw new HttpError(400, 'VALIDATION_ERROR', t('طلب الربط يجب أن يستخدم PKCE (S256)'));
    }
    if (p.resource !== undefined && p.resource !== '' && String(p.resource).replace(/\/+$/, '') !== resource && String(p.resource).replace(/\/+$/, '') !== origin) {
      throw new HttpError(400, 'VALIDATION_ERROR', t('طلب الربط لخادم آخر'));
    }
    const scopes = typeof p.scope === 'string' ? p.scope.split(/\s+/).filter(Boolean) : [];
    return { client: c, redirectUri: p.redirect_uri, codeChallenge: p.code_challenge, resource: typeof p.resource === 'string' && p.resource ? p.resource : null, wantsWrite: scopes.includes('finance:write') };
  }

  const requireUser = (req: FastifyRequest) => {
    if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
    return req.auth;
  };

  app.get('/api/oauth/authorize/info', { config: { tenant: false, rateLimit: 'oauth' } }, async (req): Promise<{ data: McpAuthorizeInfo }> => {
    const user = requireUser(req);
    const r = await checkRequest((req.query ?? {}) as Record<string, unknown>);
    return {
      data: {
        clientName: r.client.name,
        clientUri: r.client.clientUri,
        redirectHost: new URL(r.redirectUri).host || new URL(r.redirectUri).protocol,
        wantsWrite: r.wantsWrite,
        pro: (await planState(db, user.userId)).pro,
      },
    };
  });

  app.post('/api/oauth/authorize', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    const user = requireUser(req);
    const input = validate(mcpAuthorizeSchema, req.body);
    const r = await checkRequest(input);
    const back = new URL(r.redirectUri);
    if (input.state !== undefined) back.searchParams.set('state', input.state);
    back.searchParams.set('iss', origin);
    if (!input.approve) {
      back.searchParams.set('error', 'access_denied');
      return { data: { redirect: back.toString() } };
    }
    if (!(await planState(db, user.userId)).pro) throw new FinancialRuleError('PLAN_LIMIT', PRO_REQUIRED);
    const code = await auth.issueCode(db, user.userId, { clientId: r.client.clientId, redirectUri: r.redirectUri, codeChallenge: r.codeChallenge, canWrite: input.allowWrite, resource: r.resource });
    back.searchParams.set('code', code);
    return { data: { redirect: back.toString() } };
  });

  // ------------------------------------------------------------------ the app's MCP page

  app.get('/api/account/mcp', { config: { tenant: false } }, async (req): Promise<{ data: McpStatus }> => {
    const user = requireUser(req);
    const [plan, connections] = await Promise.all([planState(db, user.userId), auth.listConnections(db, user.userId)]);
    return { data: { pro: plan.pro, endpoint: resource, connections } };
  });

  app.post('/api/account/mcp/tokens', { config: { tenant: false, rateLimit: 'sessions' } }, async (req, reply) => {
    const user = requireUser(req);
    const input = validate(mcpTokenCreateSchema, req.body);
    if (!(await planState(db, user.userId)).pro) throw new FinancialRuleError('PLAN_LIMIT', PRO_REQUIRED);
    reply.header('Cache-Control', 'no-store');
    return reply.status(201).send({ data: await auth.createPersonalToken(db, user.userId, input, client(req)) });
  });

  app.patch('/api/account/mcp/connections/:id', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => {
    const user = requireUser(req);
    const { canWrite } = validate(mcpConnectionUpdateSchema, req.body);
    return { data: await auth.setWrite(db, user.userId, validate(idParamSchema, req.params).id, canWrite, client(req)) };
  });

  app.delete('/api/account/mcp/connections/:id', { config: { tenant: false, rateLimit: 'sessions' } }, async (req, reply) => {
    await auth.revokeConnection(db, requireUser(req).userId, validate(idParamSchema, req.params).id, client(req));
    return reply.status(204).send();
  });

  app.delete('/api/account/mcp/connections', { config: { tenant: false, rateLimit: 'sessions' } }, async (req) => ({
    data: { revoked: await auth.revokeAll(db, requireUser(req).userId, client(req)) },
  }));

  // ------------------------------------------------------------------ the MCP endpoint

  const unauthorized = (reply: FastifyReply, error?: 'invalid_token') =>
    reply
      .status(401)
      .header('WWW-Authenticate', `Bearer realm="mcp", resource_metadata="${metadataUrl}"${error ? `, error="${error}"` : ''}`)
      .header('Cache-Control', 'no-store')
      .send({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: connect this client to your account (OAuth) or send a valid access token.' }, id: null });

  app.post(MCP_PATH, { config: { public: true, bearer: true } }, async (req, reply) => {
    const token = bearerToken(req.headers.authorization);
    const found = await auth.resolveAccessToken(db, token);
    if (!found.ok) {
      if (found.reason !== 'missing') await logSecurityEvent(db, { kind: 'mcp_auth_failed', client: client(req), detail: { reason: found.reason } });
      return unauthorized(reply, found.reason === 'missing' ? undefined : 'invalid_token');
    }
    const caller = found.caller;
    if (!(await planState(db, caller.userId)).pro) {
      await logSecurityEvent(db, { kind: 'mcp_pro_required', userId: caller.userId, client: client(req), detail: { connectionId: caller.connectionId } });
      return reply.status(403).header('Cache-Control', 'no-store').send({ jsonrpc: '2.0', error: { code: -32003, message: 'This account no longer has an active Pro plan: the MCP server is a Pro feature. Renew Pro in the app to continue.' }, id: null });
    }
    // Throws RateLimitError → 429 with Retry-After (the app's error handler).
    await consume(db, 'mcp', `user:${caller.userId}`, rateLimits.mcp);

    const server = new McpServer({ name: 'mally-finance', title: 'Mally — personal finance', version: '1.0.0' }, { instructions: INSTRUCTIONS, capabilities: { tools: {} } });
    registerTools(server, {
      db,
      caller,
      market: marketData,
      today: () => today(),
      beforeWrite: () => consume(db, 'mcpWrite', `user:${caller.userId}`, rateLimits.mcpWrite),
      onWrite: (tool, outcome) => {
        // The account changed (an AI client's write): its kept answers go (lib/user-cache.ts). This route answers
        // outside the usual hooks (reply.hijack), so it says so itself, here and once the answer is out.
        app.userCache?.bump(caller.userId);
        return logSecurityEvent(db, { kind: 'mcp_write', userId: caller.userId, client: client(req), detail: { connectionId: caller.connectionId, tool, outcome } });
      },
    });
    // Stateless: a fresh server and transport per request (any serverless instance can answer), plain JSON responses.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    reply.hijack();
    const raw = reply.raw;
    raw.setHeader('Cache-Control', 'no-store');
    raw.setHeader('X-Content-Type-Options', 'nosniff');
    raw.on('close', () => {
      if (caller.canWrite) app.userCache?.bump(caller.userId);
      void transport.close();
      void server.close();
    });
    const request = req.raw as IncomingMessage & { auth?: AuthInfo };
    request.auth = { token: '[redacted]', clientId: String(caller.connectionId), scopes: caller.canWrite ? [...MCP_SCOPES] : ['finance:read'] };
    try {
      await transport.handleRequest(request, raw, req.body);
    } catch (err) {
      req.log.error({ err }, 'MCP request failed');
      if (!raw.headersSent) {
        raw.statusCode = 500;
        raw.setHeader('Content-Type', 'application/json');
        raw.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null }));
      }
    }
  });

  // Stateless server: no SSE stream to open and no session to end.
  const notAllowed = async (_req: FastifyRequest, reply: FastifyReply) =>
    reply.status(405).header('Allow', 'POST').send({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed: send MCP messages with POST.' }, id: null });
  app.get(MCP_PATH, { config: { public: true, bearer: true } }, notAllowed);
  app.delete(MCP_PATH, { config: { public: true, bearer: true } }, notAllowed);
}
