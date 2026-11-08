import {
  experimentCompareQuerySchema,
  experimentRunSchema,
  experimentUpdateSchema,
  idParamSchema,
  priceImportConfirmSchema,
  priceImportPreviewQuerySchema,
  priceSourceInputSchema,
  priceSourceUpdateSchema,
  strategyArchiveSchema,
  strategySaveSchema,
  today,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as lab from '../services/strategy-lab.service';

const FILE_LIMIT = 5 * 1024 * 1024 + 64 * 1024;
/** A confirm carries the file as base64 (about 4/3 of its size). */
const CONFIRM_LIMIT = 8 * 1024 * 1024;
const seriesQuery = z.object({ sourceId: z.coerce.number().int().positive() });

/**
 * Strategy Lab (Step G): signed-in only, in the user's Row Level Security
 * scope. Imports write only the Strategy Lab's own tables; nothing here
 * records an interaction, a notification or XP.
 */
export function strategyLabRoutes(app: FastifyInstance, db: Database) {
  // ---------------------------------------------------------- sources
  app.get('/api/strategy-lab/sources', async () => ({ data: await lab.listSources(db) }));
  app.post('/api/strategy-lab/sources', async (req, reply) => reply.status(201).send({ data: await lab.createSource(db, validate(priceSourceInputSchema, req.body)) }));
  app.put('/api/strategy-lab/sources/:id', async (req) => ({ data: await lab.updateSource(db, validate(idParamSchema, req.params).id, validate(priceSourceUpdateSchema, req.body)) }));
  app.delete('/api/strategy-lab/sources/:id', async (req, reply) => {
    await lab.deleteSource(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------- instruments and series
  app.get('/api/strategy-lab/instruments', async () => ({ data: await lab.listInstruments(db) }));
  app.delete('/api/strategy-lab/instruments/:id', async (req, reply) => {
    await lab.deleteInstrument(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  app.get('/api/strategy-lab/instruments/:id/series', async (req) => ({
    data: await lab.seriesView(db, validate(idParamSchema, req.params).id, validate(seriesQuery, req.query).sourceId),
  }));

  // ---------------------------------------------------------- imports
  /** Reads and checks the file (its bytes, application/octet-stream); writes nothing. */
  app.post('/api/strategy-lab/imports/preview', { bodyLimit: FILE_LIMIT, config: { rateLimit: 'imports' } }, async (req) => {
    const opts = validate(priceImportPreviewQuerySchema, req.query);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'VALIDATION_ERROR', 'أرسل الملف نفسه (application/octet-stream)');
    return { data: await lab.previewImport(db, req.body, opts, today()) };
  });
  /** Re-reads the file and stores the accepted rows in one transaction. */
  app.post('/api/strategy-lab/imports', { bodyLimit: CONFIRM_LIMIT, config: { rateLimit: 'imports' } }, async (req, reply) => {
    const result = await lab.confirmImport(db, validate(priceImportConfirmSchema, req.body), today());
    return reply.status(result.repeated ? 200 : 201).send({ data: result });
  });
  app.get('/api/strategy-lab/imports', async () => ({ data: await lab.listImports(db) }));
  app.post('/api/strategy-lab/imports/:id/undo', async (req) => {
    await lab.undoPriceImport(db, validate(idParamSchema, req.params).id);
    return { data: { undone: true } };
  });

  // ---------------------------------------------------------- strategies
  app.get('/api/strategy-lab/strategies', async () => ({ data: await lab.listStrategies(db) }));
  app.post('/api/strategy-lab/strategies', async (req, reply) => reply.status(201).send({ data: await lab.createStrategy(db, validate(strategySaveSchema, req.body)) }));
  app.put('/api/strategy-lab/strategies/:id', async (req) => ({ data: await lab.updateStrategy(db, validate(idParamSchema, req.params).id, validate(strategySaveSchema, req.body)) }));
  app.post('/api/strategy-lab/strategies/:id/archive', async (req) => ({
    data: await lab.archiveStrategy(db, validate(idParamSchema, req.params).id, validate(strategyArchiveSchema, req.body).archived),
  }));
  app.delete('/api/strategy-lab/strategies/:id', async (req, reply) => {
    await lab.deleteStrategy(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  // ---------------------------------------------------------- experiments
  /** Runs a backtest on imported prices and saves it; too little data saves nothing and says why. */
  app.post('/api/strategy-lab/experiments', async (req, reply) => {
    const result = await lab.runExperiment(db, validate(experimentRunSchema, req.body));
    return reply.status(result.status === 'completed' ? 201 : 200).send({ data: result });
  });
  app.get('/api/strategy-lab/experiments', async () => ({ data: await lab.listExperiments(db) }));
  app.get('/api/strategy-lab/experiments/compare', async (req) => ({ data: await lab.compareExperiments(db, validate(experimentCompareQuerySchema, req.query).ids) }));
  app.get('/api/strategy-lab/experiments/:id', async (req) => ({ data: await lab.getExperiment(db, validate(idParamSchema, req.params).id) }));
  app.patch('/api/strategy-lab/experiments/:id', async (req) => ({ data: await lab.updateExperiment(db, validate(idParamSchema, req.params).id, validate(experimentUpdateSchema, req.body)) }));
  app.delete('/api/strategy-lab/experiments/:id', async (req, reply) => {
    await lab.deleteExperiment(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });
  /** Re-runs on the stored inputs and compares the seals; changes nothing. */
  app.post('/api/strategy-lab/experiments/:id/verify', async (req) => ({ data: await lab.verifyExperiment(db, validate(idParamSchema, req.params).id) }));
}
