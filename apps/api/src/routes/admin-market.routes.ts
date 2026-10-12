/**
 * Admin: stock exchange / البورصة. Every route is `admin: true` (the role is
 * read from the database per request, never from the client) and runs on
 * global reference data only. Changes are recorded in security_events
 * (who, what — no secrets). Provider credentials stay in the environment and
 * never appear in a response.
 */
import { marketExchangeSchema, marketSecuritiesQuerySchema, marketSecuritySchema, marketSettingsSchema, marketStatusChangeSchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import { type MarketData, NO_MARKET_DATA } from '../market-data/provider';
import * as market from '../services/admin-market.service';

const ADMIN = { config: { tenant: false, admin: true } } as const;
const codeParam = z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,10}$/) });
const idParam = z.object({ id: z.coerce.number().int().positive() });
const runsQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(30) });

export function adminMarketRoutes(app: FastifyInstance, { db, marketData = NO_MARKET_DATA }: { db: Database; marketData?: MarketData }) {
  const audit = (req: FastifyRequest, detail: Record<string, unknown>) =>
    logSecurityEvent(db, { kind: 'admin_market_change', userId: req.auth!.userId, client: req.ip, detail }, (err) => req.log.error({ err }, 'Security log failed'));

  app.get('/api/admin/market/overview', ADMIN, async () => ({ data: await market.overview(db, marketData) }));
  app.get('/api/admin/market/runs', ADMIN, async (req) => ({ data: await market.runs(db, validate(runsQuery, req.query).limit) }));

  app.put('/api/admin/market/settings', ADMIN, async (req) => {
    const input = validate(marketSettingsSchema, req.body);
    const data = await market.updateSettings(db, input);
    await audit(req, { entity: 'settings', action: 'update', autoRefresh: input.autoRefresh, symbolsRefreshDays: input.symbolsRefreshDays });
    return { data };
  });
  app.post('/api/admin/market/sync', ADMIN, async (req) => {
    const data = await market.sync(db, marketData);
    await audit(req, { entity: 'sync', action: 'run', provider: marketData.providerId });
    return { data };
  });

  app.get('/api/admin/market/exchanges', ADMIN, async () => ({ data: await market.listExchanges(db) }));
  app.post('/api/admin/market/exchanges', ADMIN, async (req, reply) => {
    const input = validate(marketExchangeSchema, req.body);
    await market.createExchange(db, input);
    await audit(req, { entity: 'exchange', action: 'create', code: input.code });
    return reply.status(201).send({ data: await market.listExchanges(db) });
  });
  app.put('/api/admin/market/exchanges/:code', ADMIN, async (req) => {
    const { code } = validate(codeParam, req.params);
    await market.updateExchange(db, code, validate(marketExchangeSchema, req.body));
    await audit(req, { entity: 'exchange', action: 'update', code });
    return { data: await market.listExchanges(db) };
  });
  app.post('/api/admin/market/exchanges/:code/status', ADMIN, async (req) => {
    const { code } = validate(codeParam, req.params);
    const { status } = validate(marketStatusChangeSchema, req.body);
    await market.setExchangeStatus(db, code, status);
    await audit(req, { entity: 'exchange', action: status === 'archived' ? 'archive' : 'restore', code });
    return { data: await market.listExchanges(db) };
  });

  app.get('/api/admin/market/securities', ADMIN, async (req) => ({ data: await market.listSecurities(db, validate(marketSecuritiesQuerySchema, req.query)) }));
  app.post('/api/admin/market/securities', ADMIN, async (req, reply) => {
    const input = validate(marketSecuritySchema, req.body);
    const id = await market.createSecurity(db, input);
    await audit(req, { entity: 'security', action: 'create', id, exchange: input.exchange, symbol: input.symbol });
    return reply.status(201).send({ data: { id } });
  });
  app.put('/api/admin/market/securities/:id', ADMIN, async (req) => {
    const { id } = validate(idParam, req.params);
    const input = validate(marketSecuritySchema, req.body);
    await market.updateSecurity(db, id, input);
    await audit(req, { entity: 'security', action: 'update', id, symbol: input.symbol });
    return { data: { id } };
  });
  app.post('/api/admin/market/securities/:id/status', ADMIN, async (req) => {
    const { id } = validate(idParam, req.params);
    const { status } = validate(marketStatusChangeSchema, req.body);
    const r = await market.setSecurityStatus(db, id, status);
    await audit(req, { entity: 'security', action: status === 'archived' ? 'archive' : 'restore', id });
    return { data: { id, ...r } };
  });
}
