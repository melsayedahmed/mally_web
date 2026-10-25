/**
 * Linked devices and quick entry (the native home-screen widget).
 *
 * Signed in with the session cookie (the app itself, on that phone):
 *   POST   /api/account/devices        link this phone → its token, shown once
 *   GET    /api/account/devices        the account's linked phones (never tokens)
 *   DELETE /api/account/devices/:id    unlink one
 * With the device's token (Authorization: Bearer — `device: true` routes only):
 *   GET    /api/quick-entry            wallets, categories, income sources, today's / the month's figures
 *   POST   /api/quick-entry            add one expense or income (requestId required)
 *   DELETE /api/quick-entry/device     the widget signs itself out
 */
import { deviceLinkSchema, idParamSchema, quickEntrySchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../db/client';
import { HttpError } from '../lib/errors';
import { validate } from '../lib/validate';
import * as devices from '../services/devices.service';
import * as quickEntry from '../services/quick-entry.service';
import { enforceLimit } from '../services/billing.service';

function requireUser(req: FastifyRequest) {
  if (!req.auth) throw new HttpError(401, 'UNAUTHORIZED', 'انتهت الجلسة، سجّل الدخول مرة أخرى');
  return req.auth;
}

/** db: the API's own rights (account tables); data: the signed-in account's scoped data (tenantDb). */
export function deviceRoutes(app: FastifyInstance, db: Database, data: Database) {
  const client = (req: FastifyRequest) => req.ip || 'unknown';

  app.post('/api/account/devices', { config: { tenant: false, rateLimit: 'sessions' } }, async (req, reply) => {
    const result = await devices.linkDevice(db, requireUser(req).userId, validate(deviceLinkSchema, req.body), client(req));
    // The token must not stay in any cache.
    reply.header('Cache-Control', 'no-store');
    return reply.status(201).send({ data: result });
  });
  app.get('/api/account/devices', { config: { tenant: false } }, async (req) => ({ data: await devices.listDevices(db, requireUser(req).userId) }));
  app.delete('/api/account/devices/:id', { config: { tenant: false, rateLimit: 'sessions' } }, async (req, reply) => {
    await devices.revokeDevice(db, requireUser(req).userId, validate(idParamSchema, req.params).id, client(req));
    return reply.status(204).send();
  });

  app.get('/api/quick-entry', { config: { device: true } }, async () => ({ data: await quickEntry.getContext(data) }));
  app.post('/api/quick-entry', { config: { device: true, rateLimit: 'quickEntry' } }, async (req, reply) => {
    const input = validate(quickEntrySchema, req.body);
    await enforceLimit(data, req.auth!.userId, 'transactionsPerMonth');
    return reply.status(201).send({ data: await quickEntry.addEntry(data, input) });
  });
  app.delete('/api/quick-entry/device', { config: { device: true, tenant: false } }, async (req, reply) => {
    const auth = requireUser(req);
    await devices.revokeDevice(db, auth.userId, auth.deviceId!, client(req));
    return reply.status(204).send();
  });
}
