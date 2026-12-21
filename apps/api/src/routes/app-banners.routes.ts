/**
 * App banners and «ملخص السنة». Every signed-in phone asks which banner to show (`GET /api/app-banner`, the
 * account's own connection: the banner table is read only to it) and reads its own year's story
 * (`GET /api/year-review/:year`). The administrator manages the banners (`/api/admin/app-banners`, the role read
 * from the database per request); each change is in security_events (who, which banner, what was done).
 */
import { appBannerCreateSchema, appBannerUpdateSchema, idParamSchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as banners from '../services/app-banners.service';

const ADMIN = { config: { tenant: false, admin: true } } as const;
const yearParam = z.object({ year: z.coerce.number().int().min(2020).max(2100) });

export function appBannersRoutes(app: FastifyInstance, db: Database, data: Database) {
  app.get('/api/app-banner', async () => ({ data: await banners.currentBanner(data) }));
  app.get('/api/year-review/:year', async (req) => ({ data: await banners.yearReview(data, validate(yearParam, req.params).year) }));

  const audit = (req: FastifyRequest, action: string, b: { id: number; title: string }) =>
    logSecurityEvent(db, { kind: 'admin_app_banner_change', userId: req.auth!.userId, client: req.ip, detail: { action, id: b.id, title: b.title } }, (err) =>
      req.log.error({ err }, 'Security log failed'),
    );

  app.get('/api/admin/app-banners', ADMIN, async () => ({ data: await banners.listBanners(db) }));
  app.post('/api/admin/app-banners', ADMIN, async (req, reply) => {
    const b = await banners.createBanner(db, validate(appBannerCreateSchema, req.body), req.auth!.userId);
    await audit(req, 'create', b);
    return reply.status(201).send({ data: b });
  });
  app.patch('/api/admin/app-banners/:id', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const b = await banners.updateBanner(db, id, validate(appBannerUpdateSchema, req.body));
    await audit(req, 'update', b);
    return { data: b };
  });
  app.delete('/api/admin/app-banners/:id', ADMIN, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const b = await banners.deleteBanner(db, id);
    await audit(req, 'delete', b);
    return reply.status(204).send();
  });
}
