import { aiAskSchema, aiConsentSchema, aiSettingsSchema, idParamSchema, today } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildSnapshot } from '../ai/snapshot';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as ai from '../services/ai.service';
import { enforceLimit } from '../services/billing.service';

/** Signed in, outside the request transaction (the provider call must not hold a database connection). */
const ACCOUNT = { config: { tenant: false } } as const;

function userId(req: FastifyRequest): number {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth.userId;
}

export function aiRoutes(app: FastifyInstance, deps: ai.AiDeps, tenantDb: Database) {
  app.get('/api/ai/status', ACCOUNT, async (req) => ({ data: await ai.getStatus(deps, userId(req)) }));

  /** Opt in (or out) of sending a summary of the account's own figures to the AI provider. Opting out is never refused. */
  app.post('/api/ai/consent', ACCOUNT, async (req) => {
    validate(aiConsentSchema, req.body);
    await ai.requirePlan(deps.db, userId(req));
    await ai.setConsent(deps.db, userId(req), true);
    return { data: await ai.getStatus(deps, userId(req)) };
  });
  app.delete('/api/ai/consent', ACCOUNT, async (req) => {
    await ai.setConsent(deps.db, userId(req), false);
    return { data: await ai.getStatus(deps, userId(req)) };
  });

  /** Direct execution of complete, low-risk commands — the account's own choice (off by default). */
  app.put('/api/ai/settings', ACCOUNT, async (req) => {
    const input = validate(aiSettingsSchema, req.body);
    await ai.setDirectExecution(deps.db, userId(req), input.directExecution);
    return { data: await ai.getStatus(deps, userId(req)) };
  });

  /**
   * Confirm or cancel an operation the assistant prepared. Each runs in its
   * own committed transaction (user scope) before the reply is sent, so a
   * success is reported only once it is in the database.
   */
  app.post('/api/ai/actions/:id/confirm', ACCOUNT, async (req) => ({
    data: await ai.confirmAction(deps.db, userId(req), validate(idParamSchema, req.params).id, today()),
  }));
  app.post('/api/ai/actions/:id/cancel', ACCOUNT, async (req) => ({
    data: await ai.cancelAction(deps.db, userId(req), validate(idParamSchema, req.params).id),
  }));

  /** Ask a question. Rate limited per account (per minute and per day). */
  app.post('/api/ai/ask', { config: { tenant: false, rateLimit: ['aiMinute', 'aiDay'] }, bodyLimit: 16 * 1024 }, async (req) => {
    const input = validate(aiAskSchema, req.body);
    // The plan: the assistant is for Pro, then the plan's own daily questions (before the provider is called).
    await ai.requirePlan(deps.db, userId(req));
    await enforceLimit(deps.db, userId(req), 'aiPerDay');
    return { data: await ai.ask(deps, userId(req), input, today()) };
  });

  // The account's own data (request transaction, Row Level Security).
  /** The figures the assistant works from — calculated by the server, no AI involved. */
  app.get('/api/ai/snapshot', async () => ({ data: await buildSnapshot(tenantDb, today(), deps.marketData) }));
  app.get('/api/ai/conversations', async () => ({ data: await ai.listConversations(tenantDb) }));
  app.get('/api/ai/conversations/:id', async (req) => ({ data: await ai.getConversation(tenantDb, validate(idParamSchema, req.params).id) }));
  app.delete('/api/ai/conversations/:id', async (req, reply) => {
    await ai.deleteConversation(tenantDb, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  app.delete('/api/ai/conversations', async () => ({ data: await ai.deleteAllConversations(tenantDb) }));
}
