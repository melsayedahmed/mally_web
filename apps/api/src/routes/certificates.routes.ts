import {
  certificateCreateSchema,
  certificateRateChangeCreateSchema,
  certificateRedeemSchema,
  certificateReturnReceiveSchema,
  certificateUpdateSchema,
  idParamSchema,
} from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { validate } from '../lib/validate';
import * as certificates from '../services/certificates.service';

const returnParams = z.object({ id: z.coerce.number().int().positive(), returnId: z.coerce.number().int().positive() });
const rateChangeParams = z.object({ id: z.coerce.number().int().positive(), changeId: z.coerce.number().int().positive() });

export function certificateRoutes(app: FastifyInstance, db: Database) {
  /** All certificates with derived figures/status, summary and upcoming returns. */
  app.get('/api/certificates', async () => ({ data: await certificates.getOverview(db) }));
  app.get('/api/certificates/:id', async (req) => ({
    data: await certificates.getCertificate(db, validate(idParamSchema, req.params).id),
  }));
  app.post('/api/certificates', async (req, reply) =>
    reply.status(201).send({ data: await certificates.createCertificate(db, validate(certificateCreateSchema, req.body)) }),
  );
  app.patch('/api/certificates/:id', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await certificates.updateCertificate(db, id, validate(certificateUpdateSchema, req.body)) };
  });
  app.delete('/api/certificates/:id', async (req, reply) => {
    await certificates.deleteCertificate(db, validate(idParamSchema, req.params).id);
    return reply.status(204).send();
  });

  /** Mark a return received (creates income under "عائد شهادات") / undo it. */
  app.post('/api/certificates/:id/returns/:returnId/receive', async (req) => {
    const { id, returnId } = validate(returnParams, req.params);
    return { data: await certificates.receiveReturn(db, id, returnId, validate(certificateReturnReceiveSchema, req.body)) };
  });
  app.delete('/api/certificates/:id/returns/:returnId/receive', async (req) => {
    const { id, returnId } = validate(returnParams, req.params);
    return { data: await certificates.unreceiveReturn(db, id, returnId) };
  });

  /** Rate changes of a variable or floating certificate: the returns not yet received are re-priced. */
  app.post('/api/certificates/:id/rate-changes', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await certificates.addRateChange(db, id, validate(certificateRateChangeCreateSchema, req.body)) };
  });
  app.delete('/api/certificates/:id/rate-changes/:changeId', async (req) => {
    const { id, changeId } = validate(rateChangeParams, req.params);
    return { data: await certificates.removeRateChange(db, id, changeId) };
  });

  /** Principal returned to a wallet / undo. */
  app.post('/api/certificates/:id/redeem', async (req) => {
    const { id } = validate(idParamSchema, req.params);
    return { data: await certificates.redeemCertificate(db, id, validate(certificateRedeemSchema, req.body)) };
  });
  app.delete('/api/certificates/:id/redeem', async (req) => ({
    data: await certificates.undoRedemption(db, validate(idParamSchema, req.params).id),
  }));
}
