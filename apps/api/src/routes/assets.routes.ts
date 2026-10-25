import { assetCreateSchema, assetRevalueSchema, assetSellSchema, assetStatusSchema, assetUpdateSchema, idParamSchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as assets from '../services/assets.service';

/** Assets & properties: the signed-in user's own (each request runs as that user). */
export function assetRoutes(app: FastifyInstance, db: Database) {
  /** Every asset with its figures, the totals that count in net worth and the value history. */
  app.get('/api/assets', async () => ({ data: await assets.overview(db) }));
  app.get('/api/assets/:id', async (req) => ({ data: await assets.getAsset(db, validate(idParamSchema, req.params).id) }));
  app.post('/api/assets', async (req, reply) => reply.status(201).send({ data: await assets.createAsset(db, validate(assetCreateSchema, req.body)) }));
  app.put('/api/assets/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await assets.updateAsset(db, id, validate(assetUpdateSchema, req.body)) };
  });
  /** A new estimate of the value (history only — never a transaction). */
  app.post('/api/assets/:id/valuations', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await assets.revalueAsset(db, id, validate(assetRevalueSchema, req.body)) };
  });
  /** Record a sale (date and price) / undo it. No wallet transaction is created. */
  app.post('/api/assets/:id/sell', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await assets.sellAsset(db, id, validate(assetSellSchema, req.body)) };
  });
  app.delete('/api/assets/:id/sell', async (req) => ({ data: await assets.unsellAsset(db, validate(idParamSchema, req.params).id) }));
  /** Archive / restore. */
  app.put('/api/assets/:id/status', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await assets.setAssetStatus(db, id, validate(assetStatusSchema, req.body).status) };
  });
}
