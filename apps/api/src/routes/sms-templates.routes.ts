/**
 * Bank message templates (P2). Every signed-in phone reads the active ones (`GET /api/sms-templates`, the app role's
 * read-only view); the administrator previews, adds, edits and removes them (`/api/admin/sms-templates`, the role
 * read from the database per request). A preview stores nothing; a template never holds the pasted message. Each
 * change is in security_events (who, what — never a message).
 */
import { idParamSchema, smsTemplateCreateSchema, smsTemplatePreviewSchema, smsTemplateUpdateSchema } from '@pfm/shared';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Database } from '../db/client';
import { logSecurityEvent } from '../lib/security-log';
import { validate } from '../lib/validate';
import * as templates from '../services/sms-templates.service';

const ADMIN = { config: { tenant: false, admin: true } } as const;

export function smsTemplatesRoutes(app: FastifyInstance, db: Database, data: Database) {
  app.get('/api/sms-templates', async () => ({ data: await templates.listTemplates(data, { activeOnly: true }) }));

  const audit = (req: FastifyRequest, action: string, t: { id: number; sender: string }) =>
    logSecurityEvent(db, { kind: 'admin_sms_template_change', userId: req.auth!.userId, client: req.ip, detail: { action, id: t.id, sender: t.sender } }, (err) =>
      req.log.error({ err }, 'Security log failed'),
    );

  app.get('/api/admin/sms-templates', ADMIN, async () => ({ data: await templates.listTemplates(db) }));
  app.post('/api/admin/sms-templates/preview', ADMIN, async (req) => ({ data: templates.previewTemplate(validate(smsTemplatePreviewSchema, req.body)) }));
  app.post('/api/admin/sms-templates', ADMIN, async (req, reply) => {
    const t = await templates.createTemplate(db, validate(smsTemplateCreateSchema, req.body), req.auth!.userId);
    await audit(req, 'create', t);
    return reply.status(201).send({ data: t });
  });
  app.patch('/api/admin/sms-templates/:id', ADMIN, async (req) => {
    const { id } = validate(idParamSchema, req.params);
    const t = await templates.updateTemplate(db, id, validate(smsTemplateUpdateSchema, req.body));
    await audit(req, 'update', t);
    return { data: t };
  });
  app.delete('/api/admin/sms-templates/:id', ADMIN, async (req, reply) => {
    const { id } = validate(idParamSchema, req.params);
    const t = await templates.deleteTemplate(db, id);
    await audit(req, 'delete', t);
    return reply.status(204).send();
  });
}
