import { requestToday } from '../lib/clock';
import {
  freelanceClientSchema,
  freelanceObligationSchema,
  freelanceObligationsQuerySchema,
  freelanceProjectSchema,
  freelanceReasonSchema,
  freelanceReceiptSchema,
  freelanceStageOrderSchema,
  freelanceStageSchema,
  freelanceTagSchema,
  idParamSchema,
  isoDate,
} from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as freelance from '../services/freelance.service';

const dateQuery = z.object({ date: isoDate.optional() }).passthrough();

/** Freelance management (the signed-in user's own data). `?date=` sets "today" (due / overdue). */
export function freelanceRoutes(app: FastifyInstance, db: Database) {
  const todayOf = (req: FastifyRequest) => requestToday(req, validate(dateQuery, req.query).date);
  const id = (req: FastifyRequest) => validate(idParamSchema, req.params).id;

  app.get('/api/freelance/overview', async (req) => ({ data: await freelance.getOverview(db, todayOf(req)) }));

  // Tags
  app.get('/api/freelance/tags', async () => ({ data: await freelance.listTags(db) }));
  app.post('/api/freelance/tags', async (req, reply) => reply.status(201).send({ data: await freelance.createTag(db, validate(freelanceTagSchema, req.body)) }));
  app.put('/api/freelance/tags/:id', async (req) => ({ data: await freelance.updateTag(db, id(req), validate(freelanceTagSchema, req.body)) }));
  app.delete('/api/freelance/tags/:id', async (req) => ({ data: await freelance.deleteTag(db, id(req)) }));

  // Clients
  app.get('/api/freelance/clients', async (req) => ({ data: await freelance.listClients(db, todayOf(req)) }));
  app.get('/api/freelance/clients/:id', async (req) => ({ data: await freelance.getClient(db, id(req), todayOf(req)) }));
  app.post('/api/freelance/clients', async (req, reply) => reply.status(201).send({ data: await freelance.createClient(db, validate(freelanceClientSchema, req.body), todayOf(req)) }));
  app.put('/api/freelance/clients/:id', async (req) => ({ data: await freelance.updateClient(db, id(req), validate(freelanceClientSchema, req.body), todayOf(req)) }));
  app.post('/api/freelance/clients/:id/archive', async (req) => ({ data: await freelance.setClientArchived(db, id(req), true, todayOf(req)) }));
  app.post('/api/freelance/clients/:id/restore', async (req) => ({ data: await freelance.setClientArchived(db, id(req), false, todayOf(req)) }));
  // What deleting would remove (nothing changes), then the deletion itself.
  app.get('/api/freelance/clients/:id/deletion', async (req) => ({ data: await freelance.clientDeletion(db, id(req)) }));
  app.delete('/api/freelance/clients/:id', async (req) => ({ data: await freelance.deleteClient(db, id(req)) }));

  // Projects
  app.get('/api/freelance/projects', async (req) => ({ data: await freelance.listProjects(db, todayOf(req)) }));
  app.get('/api/freelance/projects/:id', async (req) => ({ data: await freelance.getProject(db, id(req), todayOf(req)) }));
  app.post('/api/freelance/projects', async (req, reply) => reply.status(201).send({ data: await freelance.createProject(db, validate(freelanceProjectSchema, req.body), todayOf(req)) }));
  app.put('/api/freelance/projects/:id', async (req) => ({ data: await freelance.updateProject(db, id(req), validate(freelanceProjectSchema, req.body), todayOf(req)) }));
  app.post('/api/freelance/projects/:id/archive', async (req) => ({ data: await freelance.setProjectArchived(db, id(req), true, todayOf(req)) }));
  app.post('/api/freelance/projects/:id/restore', async (req) => ({ data: await freelance.setProjectArchived(db, id(req), false, todayOf(req)) }));

  // Stages (each project's own)
  app.post('/api/freelance/projects/:id/stages', async (req, reply) => reply.status(201).send({ data: await freelance.addStage(db, id(req), validate(freelanceStageSchema, req.body), todayOf(req)) }));
  app.put('/api/freelance/projects/:id/stages/order', async (req) => ({ data: await freelance.reorderStages(db, id(req), validate(freelanceStageOrderSchema, req.body).stageIds, todayOf(req)) }));
  app.put('/api/freelance/stages/:id', async (req) => ({ data: await freelance.updateStage(db, id(req), validate(freelanceStageSchema, req.body), todayOf(req)) }));

  // Payment obligations
  app.get('/api/freelance/obligations', async (req) => ({ data: await freelance.listObligations(db, validate(freelanceObligationsQuerySchema, req.query), todayOf(req)) }));
  app.get('/api/freelance/obligations/:id', async (req) => ({ data: await freelance.getObligation(db, id(req), todayOf(req)) }));
  app.post('/api/freelance/projects/:id/obligations', async (req, reply) =>
    reply.status(201).send({ data: await freelance.addObligation(db, id(req), validate(freelanceObligationSchema, req.body), todayOf(req)) }),
  );
  app.put('/api/freelance/obligations/:id', async (req) => ({ data: await freelance.updateObligation(db, id(req), validate(freelanceObligationSchema, req.body), todayOf(req)) }));
  app.post('/api/freelance/obligations/:id/cancel', async (req) => ({ data: await freelance.cancelObligation(db, id(req), validate(freelanceReasonSchema, req.body).reason, todayOf(req)) }));
  app.post('/api/freelance/obligations/:id/reopen', async (req) => ({ data: await freelance.reopenObligation(db, id(req), todayOf(req)) }));

  // Receipts (actual collections)
  app.post('/api/freelance/projects/:id/receipts', async (req, reply) =>
    reply.status(201).send({ data: await freelance.recordReceipt(db, id(req), validate(freelanceReceiptSchema, req.body), todayOf(req)) }),
  );
  app.post('/api/freelance/receipts/:id/reverse', async (req) => ({ data: await freelance.reverseReceipt(db, id(req), validate(freelanceReasonSchema, req.body).reason, todayOf(req)) }));
}
