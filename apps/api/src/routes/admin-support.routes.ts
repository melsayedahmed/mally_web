import { SUPPORT_SECTIONS, supportExecuteSchema, supportPreviewSchema, supportSectionQuerySchema } from '@pfm/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as support from '../services/admin-support.service';

const ADMIN = { config: { tenant: false, admin: true } } as const;

const userParam = z.object({ id: z.coerce.number().int().positive() });
const sectionParam = userParam.extend({ section: z.enum(SUPPORT_SECTIONS) });
const auditQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

/**
 * User management & support (administrators only; the role is checked on
 * every request by the authentication hook). The account id comes from the
 * path; everything is then read and changed as that account, so no other
 * account's record can be reached. Viewing a section is logged in the
 * security log; every action attempt in the append-only admin audit.
 */
export function adminSupportRoutes(app: FastifyInstance, db: Database) {
  const actor = (req: { auth?: { userId: number } | null; ip: string; id: string }): support.Actor => ({ userId: req.auth!.userId, client: req.ip, requestId: String(req.id) });

  app.get('/api/admin/support/users/:id/sections/:section', ADMIN, async (req) => {
    const { id, section } = validate(sectionParam, req.params);
    const { page } = validate(supportSectionQuerySchema, req.query);
    const data = await support.section(db, req.auth!.userId, id, section, page);
    await logSecurityEvent(db, { kind: 'admin_support_viewed', userId: req.auth!.userId, client: req.ip, detail: { targetUserId: id, section } });
    return { data };
  });

  app.get('/api/admin/support/users/:id/diagnostics', ADMIN, async (req) => {
    const { id } = validate(userParam, req.params);
    const data = await support.diagnostics(db, req.auth!.userId, id);
    await logSecurityEvent(db, { kind: 'admin_support_viewed', userId: req.auth!.userId, client: req.ip, detail: { targetUserId: id, section: 'diagnostics' } });
    return { data };
  });

  app.post('/api/admin/support/users/:id/preview', ADMIN, async (req) => {
    const { id } = validate(userParam, req.params);
    return { data: await support.preview(db, actor(req), id, validate(supportPreviewSchema, req.body)) };
  });

  app.post('/api/admin/support/users/:id/actions', ADMIN, async (req) => {
    const { id } = validate(userParam, req.params);
    return { data: await support.execute(db, actor(req), id, validate(supportExecuteSchema, req.body)) };
  });

  app.get('/api/admin/support/users/:id/audit', ADMIN, async (req) => {
    const { id } = validate(userParam, req.params);
    const q = validate(auditQuery, req.query);
    return { data: await support.auditLog(db, { userId: id, before: q.before, limit: q.limit }) };
  });

  app.get('/api/admin/support/audit', ADMIN, async (req) => {
    const q = validate(auditQuery, req.query);
    return { data: await support.auditLog(db, { before: q.before, limit: q.limit }) };
  });
}
