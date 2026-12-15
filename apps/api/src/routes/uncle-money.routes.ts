import { uncleMoneyUpdateSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as uncle from '../services/uncle-money.service';

/** «عم فلوس»: the account's on/off switch and tone. Runs as the signed-in user under row-level security. */
export function uncleMoneyRoutes(app: FastifyInstance, db: Database) {
  app.get('/api/uncle-money', async () => ({ data: await uncle.getSettings(db) }));
  app.put('/api/uncle-money', async (req) => ({ data: await uncle.updateSettings(db, validate(uncleMoneyUpdateSchema, req.body)) }));
}
