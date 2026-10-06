/**
 * The signed-in user's notifications and preferences. These are ordinary data
 * routes: they run in the user's row-level security scope, so every query sees
 * and changes only that user's rows (another user's id behaves like a missing one).
 */
import { idParamSchema, notificationListQuerySchema, notificationPreferencesSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as notifications from '../services/notifications.service';

export function notificationRoutes(app: FastifyInstance, db: Database, { emailAvailable, pushAvailable = false }: { emailAvailable: boolean; pushAvailable?: boolean }) {
  app.get('/api/notifications', async (req) => ({ data: await notifications.list(db, validate(notificationListQuerySchema, req.query)) }));

  /** Header bell: unread count + the latest few (never the whole history). */
  app.get('/api/notifications/summary', async () => ({ data: await notifications.summary(db) }));

  app.post('/api/notifications/read-all', async () => ({ data: await notifications.markAllRead(db) }));

  app.post('/api/notifications/:id/read', async (req) => ({
    data: await notifications.markRead(db, validate(idParamSchema, req.params).id),
  }));

  app.delete('/api/notifications/:id', async (req, reply) => {
    await notifications.remove(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  app.get('/api/notifications/preferences', async () => ({ data: await notifications.getPreferences(db, emailAvailable, pushAvailable) }));

  app.put('/api/notifications/preferences', async (req) => ({
    data: await notifications.savePreferences(db, validate(notificationPreferencesSchema, req.body), emailAvailable, pushAvailable),
  }));
}
