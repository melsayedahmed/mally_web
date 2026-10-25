import { appUpdateCreateSchema, appUpdateEditSchema, idParamSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as updates from '../services/updates.service';

const ADMIN = { config: { tenant: false, admin: true } } as const;

/**
 * Latest updates: every account reads the published ones (through its own
 * scoped connection — `data`); administrators write drafts and publish them
 * (with the API's own rights — `db`; every change is in the security log).
 */
export function updatesRoutes(app: FastifyInstance, db: Database, data: Database) {
  app.get('/api/updates', async () => ({ data: await updates.listPublished(data) }));
  app.get('/api/updates/unread', async () => ({ data: { count: await updates.unreadCount(data) } }));
  app.post('/api/updates/seen', async (_req, reply) => {
    await updates.markSeen(data);
    return reply.status(204).send();
  });

  const audit = (req: { auth?: { userId: number } | null; ip: string }, action: string, id: number) =>
    logSecurityEvent(db, { kind: 'admin_update', userId: req.auth!.userId, client: req.ip, detail: { action, id } });

  app.get('/api/admin/updates', ADMIN, async () => ({ data: await updates.listAll(db) }));
  app.post('/api/admin/updates', ADMIN, async (req, reply) => {
    const u = await updates.create(db, req.auth!.userId, validate(appUpdateCreateSchema, req.body));
    await audit(req, u.status === 'published' ? 'created_published' : 'created_draft', u.id);
    return reply.status(201).send({ data: u });
  });
  app.patch('/api/admin/updates/:id', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const u = await updates.edit(db, id, validate(appUpdateEditSchema, req.body));
    await audit(req, 'edited', id);
    return { data: u };
  });
  app.post('/api/admin/updates/:id/publish', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const u = await updates.publish(db, id);
    await audit(req, 'published', id);
    return { data: u };
  });
  app.post('/api/admin/updates/:id/unpublish', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const u = await updates.unpublish(db, id);
    await audit(req, 'unpublished', id);
    return { data: u };
  });
  app.delete('/api/admin/updates/:id', ADMIN, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    await updates.remove(db, id);
    await audit(req, 'deleted', id);
    return reply.status(204).send();
  });
}
