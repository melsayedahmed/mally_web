import { aiAskSchema, aiConsentSchema, idParamSchema, today } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { buildSnapshot } from '../ai/snapshot';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as ai from '../services/ai.service';

/** Signed in, outside the request transaction (the provider call must not hold a database connection). */
const ACCOUNT = { config: { tenant: false } } as const;

function userId(req: FastifyRequest): number {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth.userId;
}

export function aiRoutes(app: FastifyInstance, deps: ai.AiDeps, tenantDb: Database) {
  app.get('/api/ai/status', ACCOUNT, async (req) => ({ data: await ai.getStatus(deps, userId(req)) }));

  /** Opt in (or out) of sending a summary of the account's own figures to the AI provider. */
  app.post('/api/ai/consent', ACCOUNT, async (req) => {
    validate(aiConsentSchema, req.body);
    await ai.setConsent(deps.db, userId(req), true);
    return { data: await ai.getStatus(deps, userId(req)) };
  });
  app.delete('/api/ai/consent', ACCOUNT, async (req) => {
    await ai.setConsent(deps.db, userId(req), false);
    return { data: await ai.getStatus(deps, userId(req)) };
  });

  /** Ask a question. Rate limited per account (per minute and per day). */
  app.post('/api/ai/ask', { config: { tenant: false, rateLimit: ['aiMinute', 'aiDay'] }, bodyLimit: 16 * 1024 }, async (req) => ({
    data: await ai.ask(deps, userId(req), validate(aiAskSchema, req.body), today()),
  }));

  // The account's own data (request transaction, Row Level Security).
  /** The figures the assistant works from — calculated by the server, no AI involved. */
  app.get('/api/ai/snapshot', async () => ({ data: await buildSnapshot(tenantDb, today()) }));
  app.get('/api/ai/conversations', async () => ({ data: await ai.listConversations(tenantDb) }));
  app.get('/api/ai/conversations/:id', async (req) => ({ data: await ai.getConversation(tenantDb, validate(idParamSchema, req.params).id) }));
  app.delete('/api/ai/conversations/:id', async (req, reply) => {
    await ai.deleteConversation(tenantDb, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  app.delete('/api/ai/conversations', async () => ({ data: await ai.deleteAllConversations(tenantDb) }));
}
