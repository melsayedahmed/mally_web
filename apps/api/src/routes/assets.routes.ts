import {
  assetCreateSchema,
  assetDocumentUploadSchema,
  assetLineRescheduleSchema,
  assetPaymentCorrectSchema,
  assetPaymentLineSchema,
  assetPaymentReverseSchema,
  assetPaymentSchema,
  assetPaymentSeriesSchema,
  assetRevalueSchema,
  assetSellSchema,
  assetStatusSchema,
  assetUpdateNoteSchema,
  assetUpdateSchema,
  idParamSchema,
  timeShareYearSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as plans from '../services/asset-plans.service';
import { EXTENSION, uploadHeaders } from '../lib/image-upload';
import * as assets from '../services/assets.service';

const childParams = (name: string) => z.object({ id: z.coerce.number().int().positive(), [name]: z.coerce.number().int().positive() });
const lineParams = childParams('lineId');
const seriesParams = childParams('seriesId');
const paymentParams = childParams('paymentId');
const documentParams = childParams('documentId');
const updateParams = childParams('updateId');
const yearParams = z.object({ id: z.coerce.number().int().positive(), year: z.coerce.number().int().min(1990).max(2200) });
const asNumbers = (p: Record<string, unknown>) => p as Record<string, number>;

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

  // ---- payment plan (schedule, payments, documents, updates) — every write returns the whole plan view
  const assetId = (req: { params: unknown }) => validate(idParamSchema, req.params).id;
  app.get('/api/assets/:id/plan', async (req) => ({ data: await plans.planView(db, assetId(req)) }));
  app.post('/api/assets/:id/plan/lines', async (req) => ({ data: await plans.addLine(db, assetId(req), validate(assetPaymentLineSchema, req.body)) }));
  app.put('/api/assets/:id/plan/lines/:lineId', async (req) => {
    const p = asNumbers(validate(lineParams, req.params));
    return { data: await plans.updateLine(db, p.id!, p.lineId!, validate(assetPaymentLineSchema, req.body)) };
  });
  app.post('/api/assets/:id/plan/lines/:lineId/reschedule', async (req) => {
    const p = asNumbers(validate(lineParams, req.params));
    return { data: await plans.rescheduleLine(db, p.id!, p.lineId!, validate(assetLineRescheduleSchema, req.body)) };
  });
  app.delete('/api/assets/:id/plan/lines/:lineId', async (req) => {
    const p = asNumbers(validate(lineParams, req.params));
    return { data: await plans.deleteLine(db, p.id!, p.lineId!) };
  });
  app.post('/api/assets/:id/plan/series', async (req) => ({ data: await plans.addSeries(db, assetId(req), validate(assetPaymentSeriesSchema, req.body)) }));
  app.delete('/api/assets/:id/plan/series/:seriesId', async (req) => {
    const p = asNumbers(validate(seriesParams, req.params));
    return { data: await plans.deleteSeries(db, p.id!, p.seriesId!) };
  });
  /** Pay (to one line or the earliest unpaid): from a wallet or outside the wallets. A retried request returns the first one. */
  app.post('/api/assets/:id/payments', async (req) => ({ data: await plans.pay(db, assetId(req), validate(assetPaymentSchema, req.body)) }));
  app.post('/api/assets/:id/payments/:paymentId/reverse', async (req) => {
    const p = asNumbers(validate(paymentParams, req.params));
    return { data: await plans.reversePayment(db, p.id!, p.paymentId!, validate(assetPaymentReverseSchema, req.body).reason) };
  });
  app.post('/api/assets/:id/payments/:paymentId/correct', async (req) => {
    const p = asNumbers(validate(paymentParams, req.params));
    return { data: await plans.correctPayment(db, p.id!, p.paymentId!, validate(assetPaymentCorrectSchema, req.body)) };
  });
  app.post('/api/assets/:id/documents', { bodyLimit: 3 * 1024 * 1024 }, async (req) => ({ data: await plans.addDocument(db, assetId(req), validate(assetDocumentUploadSchema, req.body)) }));
  app.get('/api/assets/:id/documents/:documentId', async (req, reply) => {
    const p = asNumbers(validate(documentParams, req.params));
    const doc = await plans.getDocument(db, p.id!, p.documentId!);
    // Served under a name the server chooses (the stored name is a label), never sniffed or cached, sandboxed.
    return reply.headers(uploadHeaders(doc.type, `asset-${p.id}-document-${p.documentId}.${EXTENSION[doc.type] ?? 'bin'}`)).send(doc.data);
  });
  app.delete('/api/assets/:id/documents/:documentId', async (req) => {
    const p = asNumbers(validate(documentParams, req.params));
    return { data: await plans.deleteDocument(db, p.id!, p.documentId!) };
  });
  /** Time Share: one year's maintenance (use / not used / by hand), and removing an unpaid year. */
  app.put('/api/assets/:id/timeshare/years', async (req) => ({ data: await plans.setTimeShareYear(db, assetId(req), validate(timeShareYearSchema, req.body)) }));
  app.delete('/api/assets/:id/timeshare/years/:year', async (req) => {
    const p = validate(yearParams, req.params);
    return { data: await plans.deleteTimeShareYear(db, p.id, p.year) };
  });
  app.post('/api/assets/:id/updates', async (req) => ({ data: await plans.addUpdate(db, assetId(req), validate(assetUpdateNoteSchema, req.body)) }));
  app.delete('/api/assets/:id/updates/:updateId', async (req) => {
    const p = asNumbers(validate(updateParams, req.params));
    return { data: await plans.deleteUpdate(db, p.id!, p.updateId!) };
  });
}
